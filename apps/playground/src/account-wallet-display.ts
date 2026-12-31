import {
	getAccountWalletDisplaySnapshot,
	isActiveVegakeyEmailUser,
	watchAccountSessionExpiry,
	invalidateAccountWalletDisplay,
	preloadAccountReceive,
	preloadAccountWalletDisplay,
	seedAccountWalletDisplay,
	subscribeAccountWalletDisplay,
	type VegakeyDevnetWallet,
	type VegakeyEmailUser,
	type VegakeyProgramWallet,
} from "@vegakey/widget";
import { getPlaygroundSignInRevision } from "./playground-sign-in";

export type AccountWalletDisplay = {
	readonly identity: VegakeyEmailUser;
	readonly binding: VegakeyProgramWallet;
	readonly wallet: VegakeyDevnetWallet;
};
type Handoff = Omit<AccountWalletDisplay, "wallet"> & {
	readonly balance: bigint | null;
	readonly observedAt?: number | null;
};
type DisplayWindow = Window & {
	vegakeyWalletDisplay?: () => Handoff | null;
	vegakeyWalletDisplayUpdate?: (value: Handoff) => void;
};

function sameBinding(left: VegakeyProgramWallet, right: VegakeyProgramWallet) {
	const fields = [
		"accountId",
		"passkeyId",
		"credentialId",
		"programAddress",
		"walletAddress",
		"address",
		"genesisHash",
		"network",
		"rpId",
	] as const;
	return (
		fields.every((field) => left[field] === right[field]) &&
		left.origins.length === right.origins.length &&
		left.origins.every((origin, index) => origin === right.origins[index])
	);
}

/** Informational metadata only. Every wallet action still confirms the cookie account. */
export function createAccountWalletDisplay(
	asWallet: (binding: VegakeyProgramWallet, identity: VegakeyEmailUser) => VegakeyDevnetWallet,
) {
	let display: AccountWalletDisplay | null = null;
	let cancelExpiry: (() => void) | undefined;
	let revision = getPlaygroundSignInRevision();
	const listeners = new Set<() => void>();
	function clear(notify = true) {
		cancelExpiry?.();
		const previous = display;
		display = null;
		revision = getPlaygroundSignInRevision();
		if (previous) invalidateAccountWalletDisplay(previous.wallet, { clear: true });
		if (previous && notify) for (const listener of listeners) listener();
	}
	function get() {
		if (
			revision !== getPlaygroundSignInRevision() ||
			(display && !isActiveVegakeyEmailUser(display.identity))
		)
			clear(false);
		return display;
	}
	function remember(binding: VegakeyProgramWallet, identity: VegakeyEmailUser) {
		if (!isActiveVegakeyEmailUser(identity))
			throw new Error("Your account expired. Sign in again.");
		const current = get();
		// Include every immutable binding field, so a replacement never inherits display state.
		if (
			current &&
			sameBinding(current.binding, binding) &&
			current.identity.id === identity.id &&
			current.identity.sessionExpiresAt === identity.sessionExpiresAt
		)
			return current;
		const priorBalance =
			current && sameBinding(current.binding, binding) && current.identity.id === identity.id
				? getAccountWalletDisplaySnapshot(current.wallet)
				: null;
		if (current) clear(false);
		const immutableBinding = Object.freeze({
			...binding,
			origins: Object.freeze([...binding.origins]),
		});
		const immutableIdentity = Object.freeze({ ...identity });
		const wallet = asWallet(immutableBinding, immutableIdentity);
		display = { binding: immutableBinding, identity: immutableIdentity, wallet };
		revision = getPlaygroundSignInRevision();
		cancelExpiry = watchAccountSessionExpiry(immutableIdentity, () => clear());
		if (priorBalance?.balance != null)
			seedAccountWalletDisplay(wallet, priorBalance.balance, priorBalance.observedAt ?? undefined);
		preloadAccountReceive(binding.address);
		for (const listener of listeners) listener();
		return display;
	}
	function refresh() {
		const current = get();
		if (current)
			void preloadAccountWalletDisplay(current.wallet, { maxAgeMs: 15_000 }).catch(() => {});
	}
	function handoff(): Handoff | null {
		const current = get();
		const snapshot = current ? getAccountWalletDisplaySnapshot(current.wallet) : null;
		return current && snapshot
			? {
					identity: current.identity,
					binding: current.binding,
					balance: snapshot.balance,
					observedAt: snapshot.observedAt,
				}
			: null;
	}
	function inherit(value: Handoff | null) {
		if (!value || !isActiveVegakeyEmailUser(value.identity)) return;
		const current = remember(value.binding, value.identity);
		if (value.balance !== null)
			seedAccountWalletDisplay(current.wallet, value.balance, value.observedAt ?? undefined);
	}
	function accept(value: Handoff) {
		const current = get();
		if (
			!current ||
			current.identity.id !== value.identity.id ||
			!sameBinding(current.binding, value.binding) ||
			value.balance === null ||
			value.observedAt == null
		)
			return;
		seedAccountWalletDisplay(current.wallet, value.balance, value.observedAt);
	}
	function subscribe(listener: () => void) {
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	}
	return { get, clear, remember, refresh, handoff, inherit, subscribe, accept };
}

/** Popups copy display data, then create their own adapter and native ceremony owner. */
export function connectWalletDisplayWindow(store: ReturnType<typeof createAccountWalletDisplay>) {
	if (typeof window === "undefined") return;
	(window as DisplayWindow).vegakeyWalletDisplay = store.handoff;
	(window as DisplayWindow).vegakeyWalletDisplayUpdate = store.accept;
	try {
		const opener = window.opener as DisplayWindow | null;
		if (opener && opener.location.origin === window.location.origin)
			store.inherit(opener.vegakeyWalletDisplay?.() ?? null);
	} catch {
		// A missing or cross-origin opener has no shared display.
	}
	let unsubscribe: (() => void) | undefined;
	const share = () => {
		try {
			const value = store.handoff();
			const opener = window.opener as DisplayWindow | null;
			if (value && opener && opener.location.origin === window.location.origin)
				opener.vegakeyWalletDisplayUpdate?.(value);
		} catch {
			/* The opener may have closed or navigated. */
		}
	};
	const watch = () => {
		unsubscribe?.();
		const current = store.get();
		unsubscribe = current ? subscribeAccountWalletDisplay(current.wallet, share) : undefined;
	};
	store.subscribe(watch);
	watch();
}
