const WALLET_SETUP_TIMEOUT_MS = 30_000;
const WALLET_APPROVAL_TIMEOUT_MS = 120_000;
const setupSignals = new WeakMap<AbortSignal, (timeout: number) => void>();

/** Change the shared foreground deadline only when setup enters a new phase. */
export function setAccountWalletSetupPhase(
	signal: AbortSignal,
	phase: "request" | "approval" | "confirmation",
): void {
	signal.throwIfAborted();
	setupSignals.get(signal)?.(
		phase === "request" ? WALLET_SETUP_TIMEOUT_MS : WALLET_APPROVAL_TIMEOUT_MS,
	);
}

export class AccountWalletSetupTimeoutError extends Error {
	constructor() {
		super(
			"Your wallet setup timed out. Try again with the same passkey. Any pending setup will be checked first.",
		);
		this.name = "AccountWalletSetupTimeoutError";
	}
}

export async function withAccountWalletSetupTimeout<T>(
	callerSignal: AbortSignal,
	setup: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
	callerSignal.throwIfAborted();
	if (setupSignals.has(callerSignal)) return setup(callerSignal);
	const budget = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const resetDeadline = (timeout: number) => {
		clearTimeout(timer);
		timer = setTimeout(() => budget.abort(new AccountWalletSetupTimeoutError()), timeout);
	};
	resetDeadline(WALLET_SETUP_TIMEOUT_MS);
	const signal = AbortSignal.any([callerSignal, budget.signal]);
	setupSignals.set(signal, resetDeadline);
	let onAbort: (() => void) | undefined;
	try {
		const result = await new Promise<T>((resolve, reject) => {
			onAbort = () => reject(signal.reason);
			signal.addEventListener("abort", onAbort, { once: true });
			setup(signal).then(resolve, reject);
		});
		signal.throwIfAborted();
		return result;
	} catch (cause) {
		callerSignal.throwIfAborted();
		throw cause;
	} finally {
		clearTimeout(timer);
		if (onAbort) signal.removeEventListener("abort", onAbort);
		setupSignals.delete(signal);
	}
}
