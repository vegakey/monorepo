const WALLET_SETUP_TIMEOUT_MS = 30_000;
const setupSignals = new WeakSet<AbortSignal>();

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
	const timer = setTimeout(
		() => budget.abort(new AccountWalletSetupTimeoutError()),
		WALLET_SETUP_TIMEOUT_MS,
	);
	const signal = AbortSignal.any([callerSignal, budget.signal]);
	setupSignals.add(signal);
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
