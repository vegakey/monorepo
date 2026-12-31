import type { VegakeyEmailUser, VegakeyProgramWallet } from "@vegakey/widget";

const TTL_MS = 5 * 60 * 1_000;
const MAX_ACCOUNTS = 4;
const STORAGE_KEY = "vegakey.account-wallet-display.v1";
const MAX_STORAGE_LENGTH = 16_384;
const MAX_FIELD_LENGTH = 512;

export type AccountWalletDisplay = Pick<
	VegakeyProgramWallet,
	"accountId" | "passkeyId" | "address"
>;

interface Snapshot {
	readonly wallet: AccountWalletDisplay | null;
	readonly savedAt: number;
	readonly passkeyName?: string;
}
const snapshots = new Map<string, Snapshot>();
let generation = 0;
let hydrated = false;

export function walletIdentityKey(user: VegakeyEmailUser): string {
	return JSON.stringify([user.id, user.email?.trim().toLowerCase() ?? null]);
}

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function field(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0 && value.length <= MAX_FIELD_LENGTH;
}

function display(value: unknown): AccountWalletDisplay | undefined {
	if (!record(value) || !field(value.accountId) || !field(value.passkeyId) || !field(value.address))
		return undefined;
	return Object.freeze({
		accountId: value.accountId,
		passkeyId: value.passkeyId,
		address: value.address,
	});
}

function validKey(key: unknown, accountId: string): key is string {
	if (typeof key !== "string" || key.length > 2_048) return false;
	try {
		const identity: unknown = JSON.parse(key);
		return (
			Array.isArray(identity) &&
			identity.length === 2 &&
			identity[0] === accountId &&
			(identity[1] === null ||
				(typeof identity[1] === "string" && identity[1] === identity[1].trim().toLowerCase())) &&
			JSON.stringify(identity) === key
		);
	} catch {
		return false;
	}
}

function removePersisted(): void {
	try {
		sessionStorage.removeItem(STORAGE_KEY);
	} catch {
		// Storage may be unavailable. The in-memory cache still works.
	}
}

function hydrate(): void {
	if (hydrated) return;
	hydrated = true;
	try {
		const raw = sessionStorage.getItem(STORAGE_KEY);
		if (raw === null) return;
		if (raw.length > MAX_STORAGE_LENGTH) throw new Error("Oversized wallet display cache");
		const data: unknown = JSON.parse(raw);
		if (
			!record(data) ||
			data.version !== 1 ||
			!Array.isArray(data.entries) ||
			data.entries.length > MAX_ACCOUNTS
		)
			throw new Error("Invalid wallet display cache");
		const restored = new Map<string, Snapshot>();
		for (const entry of data.entries) {
			if (!record(entry)) throw new Error("Invalid wallet display entry");
			const wallet = display(entry.wallet);
			if (
				!wallet ||
				!validKey(entry.key, wallet.accountId) ||
				restored.has(entry.key) ||
				typeof entry.savedAt !== "number" ||
				!Number.isFinite(entry.savedAt) ||
				entry.savedAt < 0 ||
				(entry.passkeyName !== undefined && !field(entry.passkeyName))
			)
				throw new Error("Invalid wallet display entry");
			restored.set(
				entry.key,
				Object.freeze({
					wallet,
					savedAt: entry.savedAt,
					...(entry.passkeyName === undefined ? {} : { passkeyName: entry.passkeyName as string }),
				}),
			);
		}
		for (const [key, snapshot] of restored) snapshots.set(key, snapshot);
	} catch {
		removePersisted();
	}
}

function persist(): void {
	const entries = Array.from(snapshots, ([key, snapshot]) => ({ key, ...snapshot })).filter(
		(entry) => entry.wallet !== null,
	);
	if (!entries.length) {
		removePersisted();
		return;
	}
	const raw = JSON.stringify({ version: 1, entries });
	try {
		if (raw.length > MAX_STORAGE_LENGTH) {
			removePersisted();
			return;
		}
		sessionStorage.setItem(STORAGE_KEY, raw);
	} catch {
		removePersisted();
	}
}

function sameWallet(
	left: AccountWalletDisplay | null | undefined,
	right: AccountWalletDisplay,
): boolean {
	return (
		left?.accountId === right.accountId &&
		left.passkeyId === right.passkeyId &&
		left.address === right.address
	);
}

/** Display only. Call only after confirming the current cookie identity with the service. */
export function getAccountWalletSnapshot(user: VegakeyEmailUser): Snapshot | undefined {
	if (!user.id?.trim()) return undefined;
	hydrate();
	const now = Date.now();
	for (const [key, snapshot] of snapshots) {
		if (snapshot.wallet === null && (now < snapshot.savedAt || now - snapshot.savedAt >= TTL_MS))
			snapshots.delete(key);
	}
	return snapshots.get(walletIdentityKey(user));
}

export function accountWalletCacheGeneration(): number {
	return generation;
}

export function cacheAccountWalletSnapshot(
	user: VegakeyEmailUser,
	wallet: AccountWalletDisplay | null,
	expectedGeneration: number,
): void {
	if (expectedGeneration !== generation || !user.id?.trim()) return;
	const ready = wallet === null ? null : display(wallet);
	const key = walletIdentityKey(user);
	if (ready === undefined || (ready && ready.accountId !== user.id) || !validKey(key, user.id))
		return;
	hydrate();
	const previous = snapshots.get(key);
	const passkeyName =
		ready && sameWallet(previous?.wallet, ready) ? previous?.passkeyName : undefined;
	snapshots.delete(key);
	snapshots.set(
		key,
		Object.freeze({
			wallet: ready,
			savedAt: Date.now(),
			...(passkeyName === undefined ? {} : { passkeyName }),
		}),
	);
	if (snapshots.size > MAX_ACCOUNTS) snapshots.delete(snapshots.keys().next().value!);
	persist();
}

/** Refresh optional metadata only for the exact retained binding, without refreshing its timestamp. */
export function cacheAccountWalletPasskeyName(
	user: VegakeyEmailUser,
	wallet: AccountWalletDisplay,
	name: string | undefined,
	expectedGeneration: number,
): void {
	if (expectedGeneration !== generation || !user.id?.trim() || wallet.accountId !== user.id) return;
	const snapshot = getAccountWalletSnapshot(user);
	if (!snapshot || !sameWallet(snapshot.wallet, wallet)) return;
	const passkeyName = field(name) ? name : undefined;
	snapshots.set(
		walletIdentityKey(user),
		Object.freeze({
			wallet: snapshot.wallet,
			savedAt: snapshot.savedAt,
			...(passkeyName === undefined ? {} : { passkeyName }),
		}),
	);
	persist();
}

export function clearAccountWalletSnapshots(): void {
	generation += 1;
	hydrated = true;
	snapshots.clear();
	removePersisted();
}
