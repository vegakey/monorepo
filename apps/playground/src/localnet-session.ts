import { useEffect, useState } from "react";
import { playgroundNetwork } from "./localnet-config";
import {
	getPlaygroundSignIn,
	setPlaygroundSignIn,
	subscribeExternalPlaygroundSignIn,
} from "./playground-sign-in";
import { playgroundEmailAuth } from "./account-email-auth";
import { preloadAccountReceive, preloadAccountWalletDisplay } from "@vegakey/widget";
import { getPlaygroundWallet } from "./playground-wallet";

let revision = 0;
let revoking = false;

export function getLocalnetSessionRevision(): number {
	return revision;
}

export function canRestoreLocalnetSession(attempt: number): boolean {
	return !revoking && attempt === revision;
}

/** Restore the cookie account first, then the separate Localnet demo grant when applicable. */
export function useLocalnetSession({
	preloadWallet = true,
}: { preloadWallet?: boolean } = {}): boolean {
	const [restoring, setRestoring] = useState(() => getPlaygroundSignIn() === null);
	// Cleanup aborts each generation and every post-await state write checks that signal.
	// react-doctor-disable-next-line react-doctor/no-set-state-after-await-in-effect
	useEffect(() => {
		const controller = new AbortController();
		let reading = false;
		let queuedRefresh = false;
		async function refresh() {
			if (reading || revoking) return;
			reading = true;
			const attempt = revision;
			try {
				try {
					if (
						await playgroundEmailAuth.restoreSignIn({
							expectedNetwork: playgroundNetwork,
							signal: controller.signal,
							isCurrent: () => !revoking && attempt === revision,
						})
					)
						return;
				} catch {
					// A temporary account-service failure must not discard a confirmed display.
					if (getPlaygroundSignIn() === "email") return;
				}
				if (controller.signal.aborted || revoking || attempt !== revision) return;
				if (playgroundNetwork !== "localnet") {
					if (preloadWallet && playgroundNetwork !== "mainnet") {
						const wallet = await getPlaygroundWallet(playgroundNetwork);
						if (controller.signal.aborted || attempt !== revision) return;
						preloadAccountReceive(wallet.address);
						void preloadAccountWalletDisplay(wallet).catch(() => {});
					}
					return;
				}
				const { getPlaygroundLocalnetWallet } = await import("./localnet-wallet");
				const wallet = await getPlaygroundLocalnetWallet();
				// Register the already initialized software adapter for synchronous account reopening.
				await getPlaygroundWallet("localnet");
				if (controller.signal.aborted || attempt !== revision) return;
				if (preloadWallet) {
					preloadAccountReceive(wallet.address);
					void preloadAccountWalletDisplay(wallet).catch(() => {});
				}
				const restored = await wallet.restoreSession(controller.signal);
				if (controller.signal.aborted || revoking || attempt !== revision) return;
				if (getPlaygroundSignIn() === "email") return;
				const method = restored ? "passkey" : null;
				if (getPlaygroundSignIn() !== method) setPlaygroundSignIn(method);
			} catch {
				if (
					!controller.signal.aborted &&
					attempt === revision &&
					getPlaygroundSignIn() === "passkey"
				)
					setPlaygroundSignIn(null);
			} finally {
				reading = false;
				if (!controller.signal.aborted) {
					setRestoring(false);
					if (queuedRefresh) {
						queuedRefresh = false;
						void refresh();
					}
				}
			}
		}
		void refresh();
		const focus = () => void refresh();
		const unsubscribe = subscribeExternalPlaygroundSignIn(() => {
			revision++;
			if (reading) queuedRefresh = true;
			else void refresh();
		});
		const visible = () => {
			if (document.visibilityState === "visible") focus();
		};
		window.addEventListener("focus", focus);
		window.addEventListener("pageshow", focus);
		document.addEventListener("visibilitychange", visible);
		return () => {
			controller.abort();
			unsubscribe();
			window.removeEventListener("focus", focus);
			window.removeEventListener("pageshow", focus);
			document.removeEventListener("visibilitychange", visible);
		};
	}, [preloadWallet]);
	return restoring;
}

/** Prevent an older read from undoing a newly confirmed approval. */
export function markLocalnetApproval(): void {
	revision++;
	if (getPlaygroundSignIn() !== "email") setPlaygroundSignIn("passkey");
}

/** Do not clear the display or discard the delegate until revocation is confirmed. */
export async function revokeLocalnetSession(): Promise<void> {
	if (playgroundNetwork !== "localnet") return;
	if (revoking) throw new Error("A Localnet sign-out is already running.");
	revoking = true;
	revision++;
	try {
		const { getPlaygroundLocalnetWallet } = await import("./localnet-wallet");
		await (await getPlaygroundLocalnetWallet()).revokeSession();
	} finally {
		revoking = false;
		revision++;
	}
}
