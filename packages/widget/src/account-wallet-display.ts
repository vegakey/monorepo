import type { VegakeyDevnetWallet } from "./accounts-devnet-wallet";

export interface AccountWalletDisplaySnapshot {
	readonly balance: bigint | null;
	readonly error: string | null;
	readonly refreshing: boolean;
	readonly observedAt: number | null;
}

interface WalletDisplay {
	snapshot: AccountWalletDisplaySnapshot;
	listeners: Set<() => void>;
	request?: Promise<void> | undefined;
	revision: number;
	invalidated: boolean;
}

// A display value belongs to the trusted adapter instance, never just its address.
const displays = new WeakMap<VegakeyDevnetWallet, WalletDisplay>();

function displayFor(wallet: VegakeyDevnetWallet): WalletDisplay {
	let display = displays.get(wallet);
	if (!display) {
		display = {
			snapshot: Object.freeze({ balance: null, error: null, refreshing: false, observedAt: null }),
			listeners: new Set(),
			revision: 0,
			invalidated: false,
		};
		displays.set(wallet, display);
	}
	return display;
}

function publish(display: WalletDisplay, snapshot: AccountWalletDisplaySnapshot) {
	const previous = display.snapshot;
	if (
		previous.balance === snapshot.balance &&
		previous.error === snapshot.error &&
		previous.refreshing === snapshot.refreshing &&
		previous.observedAt === snapshot.observedAt
	)
		return;
	display.snapshot = Object.freeze(snapshot);
	for (const listener of display.listeners) listener();
}

/** Stable last-known display data. This cache grants no spending authority. */
export function getAccountWalletDisplaySnapshot(
	wallet: VegakeyDevnetWallet,
): AccountWalletDisplaySnapshot {
	return displayFor(wallet).snapshot;
}

export function subscribeAccountWalletDisplay(wallet: VegakeyDevnetWallet, listener: () => void) {
	const display = displayFor(wallet);
	display.listeners.add(listener);
	return () => {
		display.listeners.delete(listener);
	};
}

/** Retire pre-mutation reads. Clear private display data when retiring an account adapter. */
export function invalidateAccountWalletDisplay(
	wallet: VegakeyDevnetWallet,
	{ clear = false }: { clear?: boolean } = {},
): void {
	const display = displayFor(wallet);
	display.revision++;
	display.invalidated = true;
	display.request = undefined;
	publish(display, {
		balance: clear ? null : display.snapshot.balance,
		observedAt: clear ? null : display.snapshot.observedAt,
		error: null,
		refreshing: false,
	});
}

/** Seed a new adapter with trusted host display data without replacing a fresher read. */
export function seedAccountWalletDisplay(
	wallet: VegakeyDevnetWallet,
	balance: bigint,
	observedAt?: number,
): void {
	const display = displayFor(wallet);
	if (observedAt !== undefined && (!Number.isFinite(observedAt) || observedAt < 0)) return;
	if (
		display.snapshot.balance !== null &&
		(observedAt === undefined || observedAt <= (display.snapshot.observedAt ?? 0))
	)
		return;
	publish(display, {
		...display.snapshot,
		balance,
		error: null,
		observedAt: observedAt ?? Date.now(),
	});
	display.invalidated = false;
}

/** Refresh display data, coalescing concurrent reads. Failures are retained in the snapshot. */
export function preloadAccountWalletDisplay(
	wallet: VegakeyDevnetWallet,
	{ maxAgeMs = 0 }: { maxAgeMs?: number } = {},
): Promise<void> {
	const display = displayFor(wallet);
	if (display.request) return display.request;
	const age = Date.now() - (display.snapshot.observedAt ?? 0);
	if (
		!display.invalidated &&
		display.snapshot.balance !== null &&
		display.snapshot.error === null &&
		age >= 0 &&
		age < maxAgeMs
	)
		return Promise.resolve();
	const revision = display.revision;
	let complete!: () => void;
	const request = new Promise<void>((resolve) => {
		complete = resolve;
	});
	display.request = request;
	const startedAt = Date.now();
	publish(display, { ...display.snapshot, refreshing: true });
	void (async () => {
		let next: AccountWalletDisplaySnapshot;
		try {
			const balance = await wallet.getBalance();
			next =
				(display.snapshot.observedAt ?? 0) > startedAt
					? { ...display.snapshot, refreshing: false }
					: { balance, error: null, refreshing: false, observedAt: startedAt };
		} catch (error) {
			next =
				(display.snapshot.observedAt ?? 0) > startedAt
					? { ...display.snapshot, refreshing: false }
					: {
							balance: display.snapshot.balance,
							error: error instanceof Error ? error.message : String(error),
							refreshing: false,
							observedAt: display.snapshot.observedAt,
						};
		}
		// An account clear or mutation owns a newer generation. Its reads must win.
		if (display.revision !== revision) {
			complete();
			return;
		}
		display.request = undefined;
		display.invalidated = false;
		publish(display, next);
		complete();
	})();
	return request;
}
