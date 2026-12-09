import { getWallets } from "@wallet-standard/app";
import type {
	Wallet,
	WindowAppReadyEvent,
	WindowAppReadyEventAPI,
	WindowRegisterWalletEvent,
	WindowRegisterWalletEventCallback,
} from "@wallet-standard/core";

/** Use the standard handshake across independently bundled app registries and retain cleanup. */
export function createWalletRegistration(wallet: Wallet): { start(): void; dispose(): void } {
	const registrations = new Map<WindowAppReadyEventAPI["register"], (() => void) | undefined>();
	let stopped = false;
	let started = false;
	let target: Window | undefined;
	const register: WindowRegisterWalletEventCallback = (api) => {
		if (stopped || typeof api?.register !== "function" || registrations.has(api.register)) return;
		const identity = api.register;
		// Reserve the identity before calling out: registration can dispatch another app-ready event.
		registrations.set(identity, undefined);
		try {
			const unregister = api.register(wallet);
			if (stopped) unregister();
			else registrations.set(identity, unregister);
		} catch {
			registrations.delete(identity);
			// A foreign app registry cannot prevent discovery in other registries.
		}
	};
	const onReady = (event: Event) => register((event as WindowAppReadyEvent).detail);
	return {
		start() {
			if (started || stopped) return;
			started = true;
			if (typeof window !== "undefined") {
				target = window;
				target.addEventListener("wallet-standard:app-ready", onReady);
			}
			register(getWallets());
			if (!stopped) target?.dispatchEvent(new RegisterWalletEvent(register));
		},
		dispose() {
			if (stopped) return;
			stopped = true;
			target?.removeEventListener("wallet-standard:app-ready", onReady);
			for (const unregister of registrations.values()) {
				try {
					unregister?.();
				} catch {
					/* Continue releasing the other registries. */
				}
			}
			registrations.clear();
		},
	};
}

class RegisterWalletEvent extends Event implements WindowRegisterWalletEvent {
	readonly detail: WindowRegisterWalletEventCallback;
	override get type() {
		return "wallet-standard:register-wallet" as const;
	}
	constructor(callback: WindowRegisterWalletEventCallback) {
		super("wallet-standard:register-wallet", {
			bubbles: false,
			cancelable: false,
			composed: false,
		});
		this.detail = callback;
	}
	override preventDefault(): never {
		throw new Error("preventDefault cannot be called");
	}
	override stopImmediatePropagation(): never {
		throw new Error("stopImmediatePropagation cannot be called");
	}
	override stopPropagation(): never {
		throw new Error("stopPropagation cannot be called");
	}
}
