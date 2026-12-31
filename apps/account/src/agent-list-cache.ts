import type { VegakeyEmailUser } from "@vegakey/widget";
import {
	agentListService,
	type AgentListResult,
	type AgentListService,
} from "./agent-list-service";
import type { ProgramGrant } from "./program-grants-service";

const STORAGE_KEY = "vegakey.agent-list-display.v1";
const TTL_MS = 5 * 60 * 1_000;
const MAX_ACCOUNTS = 4;
const MAX_ROWS = 128;
const MAX_FIELD_LENGTH = 512;
const MAX_STORAGE_LENGTH = 131_072;
const U64_MAX = (1n << 64n) - 1n;
const MODES: readonly ProgramGrant["policy"]["mode"][] = [
	"direct-transfers",
	"trusted-programs",
	"full-execution",
];
const STATUSES: readonly ProgramGrant["status"][] = [
	"active",
	"pending",
	"not-started",
	"expired",
	"revoked",
	"exhausted",
	"unavailable",
];

export interface AgentListDisplay {
	accountId: string;
	agents: readonly {
		publicKey: string;
		policyAddress: string;
		mode: ProgramGrant["policy"]["mode"];
		status: ProgramGrant["status"];
		validUntil: bigint;
	}[];
}
interface Snapshot {
	readonly display: AgentListDisplay;
	readonly savedAt: number;
}
let snapshots = new WeakMap<AgentListService, Map<string, Snapshot>>();
let generation = 0;
let hydrated = false;

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function field(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0 && value.length <= MAX_FIELD_LENGTH;
}
function identityKey(user: VegakeyEmailUser): string | undefined {
	if (!field(user.id)) return undefined;
	const email = user.email === null ? null : user.email.trim().toLowerCase();
	if (email !== null && !field(email)) return undefined;
	return JSON.stringify([user.id, email]);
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
				(field(identity[1]) && identity[1] === identity[1].trim().toLowerCase())) &&
			JSON.stringify(identity) === key
		);
	} catch {
		return false;
	}
}
function display(value: unknown, persisted: boolean): AgentListDisplay | undefined {
	if (
		!record(value) ||
		!field(value.accountId) ||
		!Array.isArray(value.agents) ||
		value.agents.length > MAX_ROWS
	)
		return undefined;
	const agents: AgentListDisplay["agents"][number][] = [];
	const seen = new Set<string>();
	for (const row of value.agents) {
		if (
			!record(row) ||
			!field(row.publicKey) ||
			!field(row.policyAddress) ||
			seen.has(row.policyAddress) ||
			!MODES.includes(row.mode as ProgramGrant["policy"]["mode"]) ||
			!STATUSES.includes(row.status as ProgramGrant["status"])
		)
			return undefined;
		let expiry = row.validUntil;
		if (persisted) {
			if (typeof expiry !== "string" || !/^(0|[1-9]\d{0,19})$/.test(expiry)) return undefined;
			expiry = BigInt(expiry);
		}
		if (typeof expiry !== "bigint" || expiry < 0n || expiry > U64_MAX) return undefined;
		seen.add(row.policyAddress);
		agents.push(
			Object.freeze({
				publicKey: row.publicKey,
				policyAddress: row.policyAddress,
				mode: row.mode as ProgramGrant["policy"]["mode"],
				status: row.status as ProgramGrant["status"],
				validUntil: expiry,
			}),
		);
	}
	return Object.freeze({ accountId: value.accountId, agents: Object.freeze(agents) });
}
function removePersisted(): void {
	try {
		sessionStorage.removeItem(STORAGE_KEY);
	} catch {
		/* Storage is optional. */
	}
}
function prune(accounts: Map<string, Snapshot>): boolean {
	const previousSize = accounts.size;
	const now = Date.now();
	for (const [key, snapshot] of accounts) {
		const age = now - snapshot.savedAt;
		if (age < 0 || age >= TTL_MS) accounts.delete(key);
	}
	return accounts.size !== previousSize;
}
function hydrate(): void {
	if (hydrated) return;
	hydrated = true;
	try {
		const raw = sessionStorage.getItem(STORAGE_KEY);
		if (raw === null) return;
		if (raw.length > MAX_STORAGE_LENGTH) throw new Error("Oversized agent display cache");
		const data: unknown = JSON.parse(raw);
		if (
			!record(data) ||
			data.version !== 1 ||
			!Array.isArray(data.entries) ||
			data.entries.length > MAX_ACCOUNTS
		)
			throw new Error("Invalid agent display cache");
		const accounts = new Map<string, Snapshot>();
		for (const entry of data.entries) {
			if (!record(entry)) throw new Error("Invalid agent display entry");
			const restored = display(entry.display, true);
			if (
				!restored ||
				!validKey(entry.key, restored.accountId) ||
				accounts.has(entry.key) ||
				!Number.isSafeInteger(entry.savedAt) ||
				(entry.savedAt as number) < 0
			)
				throw new Error("Invalid agent display entry");
			accounts.set(entry.key, { display: restored, savedAt: entry.savedAt as number });
		}
		prune(accounts);
		snapshots.set(agentListService, accounts);
		persist(accounts);
	} catch {
		removePersisted();
	}
}
function persist(accounts: Map<string, Snapshot>): void {
	prune(accounts);
	if (!accounts.size) {
		removePersisted();
		return;
	}
	const entries = Array.from(accounts, ([key, snapshot]) => ({
		key,
		savedAt: snapshot.savedAt,
		display: {
			accountId: snapshot.display.accountId,
			agents: snapshot.display.agents.map((row) => ({
				...row,
				validUntil: row.validUntil.toString(),
			})),
		},
	}));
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

/** Display only. Confirm the cookie identity and refresh the service on every visit. */
export function getAgentListSnapshot(
	service: AgentListService,
	user: VegakeyEmailUser,
): AgentListDisplay | undefined {
	const key = identityKey(user);
	if (key === undefined) return undefined;
	if (service === agentListService) hydrate();
	const accounts = snapshots.get(service);
	if (!accounts) return undefined;
	const pruned = prune(accounts);
	if (pruned && service === agentListService) persist(accounts);
	return accounts.get(key)?.display;
}

/** Failed reads have no representation. Discard aborted completions before calling. */
export function cacheAgentListSnapshot(
	service: AgentListService,
	user: VegakeyEmailUser,
	result: AgentListResult,
	expectedGeneration: number,
): void {
	const key = identityKey(user);
	if (expectedGeneration !== generation || key === undefined || result.accountId !== user.id)
		return;
	if (service === agentListService) hydrate();
	let accounts = snapshots.get(service);
	if (accounts) prune(accounts);
	if (result.state === "pending" || result.state === "unbound") {
		accounts?.delete(key);
		if (service === agentListService && accounts) persist(accounts);
		return;
	}
	if (result.state !== "available") return;
	const normalized = display(
		{
			accountId: result.accountId,
			agents: result.agents.map(({ publicKey, grant }) => ({
				publicKey,
				policyAddress: grant.policyAddress,
				mode: grant.policy.mode,
				status: grant.status,
				validUntil: grant.policy.validUntil,
			})),
		},
		false,
	);
	if (!normalized) return;
	if (!accounts) {
		accounts = new Map();
		snapshots.set(service, accounts);
	}
	accounts.delete(key);
	accounts.set(key, { display: normalized, savedAt: Date.now() });
	if (accounts.size > MAX_ACCOUNTS) accounts.delete(accounts.keys().next().value!);
	if (service === agentListService) persist(accounts);
}
export function agentListCacheGeneration(): number {
	return generation;
}
export function clearAgentListSnapshots(): void {
	generation += 1;
	hydrated = true;
	snapshots = new WeakMap();
	removePersisted();
}
