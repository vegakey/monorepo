import type { VegakeyEmailUser } from "@vegakey/widget";
import type { ProgramGrantsResult, ProgramGrantsService } from "./program-grants-service";

const MAX_ACCOUNTS_PER_SERVICE = 4;
const SNAPSHOT_TTL_MS = 5 * 60 * 1_000;

interface Snapshot {
	readonly result: ProgramGrantsResult;
	readonly savedAt: number;
}

let snapshots = new WeakMap<ProgramGrantsService, Map<string, Snapshot>>();

function identityKey(user: VegakeyEmailUser): string | undefined {
	// Stable IDs follow sameVegakeyAccount semantics without its legacy email fallback.
	if (!user.id?.trim()) return undefined;
	const email = user.email === null ? null : user.email.trim().toLowerCase();
	if (email === "") return undefined;
	return JSON.stringify([user.id, email]);
}

function prune(accounts: Map<string, Snapshot>, now: number): void {
	for (const [key, snapshot] of accounts) {
		const age = now - snapshot.savedAt;
		if (age < 0 || age >= SNAPSHOT_TTL_MS) accounts.delete(key);
	}
}

/** Display only. A hit never confirms a session or authorizes an action. Refresh on every visit. */
export function getProgramGrantsSnapshot(
	service: ProgramGrantsService,
	user: VegakeyEmailUser,
): ProgramGrantsResult | undefined {
	const key = identityKey(user);
	const accounts = snapshots.get(service);
	if (key === undefined || !accounts) return undefined;
	prune(accounts, Date.now());
	return accounts.get(key)?.result;
}

/**
 * Retain an immutable display reference from a validated, successful service load.
 * Callers must discard aborted completions before calling and must not mutate results.
 * Failed reads have no cache representation and leave the last display available.
 */
export function cacheProgramGrantsSnapshot(
	service: ProgramGrantsService,
	user: VegakeyEmailUser,
	result: ProgramGrantsResult,
): void {
	const key = identityKey(user);
	if (key === undefined || result.accountId !== user.id) return;
	const now = Date.now();
	let accounts = snapshots.get(service);
	if (accounts) prune(accounts, now);
	if (result.state === "pending" || result.state === "unbound") {
		accounts?.delete(key);
		return;
	}
	if (result.state !== "available") return;
	if (!accounts) {
		accounts = new Map();
		snapshots.set(service, accounts);
	}
	// Refresh replaces the reference and makes this the most recently saved account.
	accounts.delete(key);
	accounts.set(key, { result, savedAt: now });
	if (accounts.size > MAX_ACCOUNTS_PER_SERVICE) {
		const oldest = accounts.keys().next().value;
		if (oldest !== undefined) accounts.delete(oldest);
	}
}

/** Drop every display snapshot after sign-out or a confirmed account/session change. */
export function clearProgramGrantsSnapshots(): void {
	snapshots = new WeakMap();
}
