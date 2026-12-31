// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentListResult, AgentListService } from "./agent-list-service";

const STORAGE_KEY = "vegakey.agent-list-display.v1";
const TTL = 5 * 60 * 1_000;
const user = { id: "account-1", email: "person@example.test", name: "Person" };
const row = {
	publicKey: "agent-key",
	policyAddress: "policy",
	mode: "direct-transfers",
	status: "active",
	validUntil: 123456789n,
};
const result = (accountId = user.id, empty = false): AgentListResult =>
	({
		state: "available",
		accountId,
		checkedAt: Date.now(),
		agents: empty
			? []
			: [
					{
						publicKey: row.publicKey,
						name: null,
						grant: {
							policyAddress: row.policyAddress,
							status: row.status,
							policy: { mode: row.mode, validUntil: row.validUntil, authority: "secret-policy" },
							policyBase64: "full-policy",
							walletNonce: "nonce",
						},
					},
				],
	}) as unknown as AgentListResult;
const injected = (): AgentListService => ({ load: vi.fn() });
async function load() {
	return {
		cache: await import("./agent-list-cache"),
		service: (await import("./agent-list-service")).agentListService,
	};
}
async function reload() {
	vi.resetModules();
	return load();
}
let stored: Map<string, string>;
beforeEach(() => {
	vi.resetModules();
	stored = new Map();
	vi.stubGlobal("sessionStorage", {
		getItem: (key: string) => stored.get(key) ?? null,
		setItem: (key: string, value: string) => stored.set(key, value),
		removeItem: (key: string) => stored.delete(key),
	});
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it("restores display-only rows synchronously after reload with decimal bigint serialization", async () => {
	const fetch = vi.fn();
	vi.stubGlobal("fetch", fetch);
	let { cache, service } = await load();
	cache.cacheAgentListSnapshot(service, user, result(), cache.agentListCacheGeneration());
	expect(cache.getAgentListSnapshot(service, user)).toEqual({ accountId: user.id, agents: [row] });
	const storageWrite = vi.spyOn(sessionStorage, "setItem");
	cache.getAgentListSnapshot(service, user);
	cache.getAgentListSnapshot(service, user);
	expect(storageWrite).not.toHaveBeenCalled();
	const raw = stored.get(STORAGE_KEY)!;
	expect(raw).toContain('"validUntil":"123456789"');
	for (const forbidden of [
		"secret-policy",
		"full-policy",
		"nonce",
		"wallet",
		"checkedAt",
		"authority",
	])
		expect(raw).not.toContain(forbidden);
	({ cache, service } = await reload());
	const snapshot = cache.getAgentListSnapshot(service, user)!;
	expect(snapshot).toEqual({ accountId: user.id, agents: [row] });
	expect(Object.isFrozen(snapshot.agents[0])).toBe(true);
	expect(Object.isFrozen(snapshot.agents)).toBe(true);
	expect(fetch).not.toHaveBeenCalled();
});

it("isolates stable IDs, normalized email or null and injected service instances", async () => {
	const { cache, service } = await load();
	const other = injected();
	cache.cacheAgentListSnapshot(service, user, result(), 0);
	expect(
		cache.getAgentListSnapshot(service, {
			...user,
			email: " PERSON@EXAMPLE.TEST ",
			name: "Changed",
		}),
	).toBeDefined();
	for (const identity of [
		{ ...user, id: "other" },
		{ ...user, id: " " },
		{ ...user, email: " " },
		{ ...user, email: null },
		{ ...user, email: "other@test" },
	])
		expect(cache.getAgentListSnapshot(service, identity)).toBeUndefined();
	expect(cache.getAgentListSnapshot(other, user)).toBeUndefined();
	const persisted = stored.get(STORAGE_KEY);
	cache.cacheAgentListSnapshot(other, { ...user, email: null }, result(), 0);
	expect(cache.getAgentListSnapshot(other, { ...user, email: null })).toBeDefined();
	expect(cache.getAgentListSnapshot(injected(), { ...user, email: null })).toBeUndefined();
	expect(stored.get(STORAGE_KEY)).toBe(persisted);
	cache.cacheAgentListSnapshot(other, user, result("different"), 0);
	expect(cache.getAgentListSnapshot(other, user)).toBeUndefined();
	const reloaded = await reload();
	expect(reloaded.cache.getAgentListSnapshot(other, { ...user, email: null })).toBeUndefined();
});

it("caches successful empty arrays through reload", async () => {
	let { cache, service } = await load();
	cache.cacheAgentListSnapshot(service, user, result(user.id, true), 0);
	({ cache, service } = await reload());
	expect(cache.getAgentListSnapshot(service, user)).toEqual({ accountId: user.id, agents: [] });
});

it.each(["memory", "reload"])(
	"expires snapshots at five minutes and rejects future timestamps in %s",
	async (mode) => {
		let { cache, service } = await load();
		cache.cacheAgentListSnapshot(service, user, result(), 0);
		vi.advanceTimersByTime(TTL - 1);
		if (mode === "reload") ({ cache, service } = await reload());
		expect(cache.getAgentListSnapshot(service, user)).toBeDefined();
		vi.advanceTimersByTime(1);
		expect(cache.getAgentListSnapshot(service, user)).toBeUndefined();
		cache.cacheAgentListSnapshot(service, user, result(), 0);
		vi.setSystemTime(Date.now() - 1);
		if (mode === "reload") ({ cache, service } = await reload());
		expect(cache.getAgentListSnapshot(service, user)).toBeUndefined();
		expect(stored.has(STORAGE_KEY)).toBe(false);
	},
);

it.each(["pending", "unbound"] as const)(
	"invalidates only the confirmed %s identity through reload",
	async (state) => {
		let { cache, service } = await load();
		const other = { ...user, id: "other" };
		cache.cacheAgentListSnapshot(service, user, result(), 0);
		cache.cacheAgentListSnapshot(service, other, result(other.id), 0);
		cache.cacheAgentListSnapshot(service, user, { state, accountId: "mismatch", checkedAt: 0 }, 0);
		expect(cache.getAgentListSnapshot(service, user)).toBeDefined();
		cache.cacheAgentListSnapshot(service, user, { state, accountId: user.id, checkedAt: 0 }, 0);
		({ cache, service } = await reload());
		expect(cache.getAgentListSnapshot(service, user)).toBeUndefined();
		expect(cache.getAgentListSnapshot(service, other)).toBeDefined();
	},
);

it("clears before hydration, drops all services and rejects late read completions", async () => {
	let { cache, service } = await load();
	cache.cacheAgentListSnapshot(service, user, result(), 0);
	({ cache, service } = await reload());
	const custom = injected();
	cache.cacheAgentListSnapshot(custom, user, result(), 0);
	const generation = cache.agentListCacheGeneration();
	cache.clearAgentListSnapshots();
	expect(cache.agentListCacheGeneration()).toBe(generation + 1);
	for (const reader of [service, custom]) {
		cache.cacheAgentListSnapshot(reader, user, result(), generation);
		expect(cache.getAgentListSnapshot(reader, user)).toBeUndefined();
	}
	expect(stored.has(STORAGE_KEY)).toBe(false);
	({ cache, service } = await reload());
	expect(cache.getAgentListSnapshot(service, user)).toBeUndefined();
	cache.cacheAgentListSnapshot(service, user, result(), cache.agentListCacheGeneration());
	expect(cache.getAgentListSnapshot(service, user)).toBeDefined();
});

interface PersistedInput {
	version: number;
	entries: {
		key: string;
		savedAt: unknown;
		display: {
			accountId: string;
			agents: {
				publicKey: string;
				policyAddress: string;
				mode: string;
				status: string;
				validUntil: string;
			}[];
		};
	}[];
}

it.each([
	(raw: PersistedInput) => {
		raw.version = 2;
	},
	(raw: PersistedInput) => {
		raw.entries.push(raw.entries[0]!);
	},
	(raw: PersistedInput) => {
		raw.entries[0]!.display.accountId = "other";
	},
	(raw: PersistedInput) => {
		raw.entries[0]!.key = JSON.stringify([user.id, "PERSON@EXAMPLE.TEST"]);
	},
	(raw: PersistedInput) => {
		raw.entries[0]!.display.agents[0]!.status = "invented";
	},
	(raw: PersistedInput) => {
		raw.entries[0]!.display.agents[0]!.mode = "invented";
	},
	(raw: PersistedInput) => {
		raw.entries[0]!.display.agents[0]!.validUntil = "01";
	},
	(raw: PersistedInput) => {
		raw.entries[0]!.display.agents[0]!.validUntil = "18446744073709551616";
	},
	(raw: PersistedInput) => {
		raw.entries[0]!.display.agents[0]!.validUntil = "-1";
	},
	(raw: PersistedInput) => {
		raw.entries[0]!.display.agents.push(raw.entries[0]!.display.agents[0]!);
	},
	(raw: PersistedInput) => {
		raw.entries[0]!.display.agents[0]!.publicKey = "x".repeat(513);
	},
	(raw: PersistedInput) => {
		raw.entries[0]!.display.agents = Array(129).fill(raw.entries[0]!.display.agents[0]!);
	},
	(raw: PersistedInput) => {
		raw.entries[0]!.savedAt = "now";
	},
])("rejects invalid persisted schema atomically (%#)", async (mutate) => {
	let { cache, service } = await load();
	cache.cacheAgentListSnapshot(service, user, result(), 0);
	const raw = JSON.parse(stored.get(STORAGE_KEY)!);
	mutate(raw);
	stored.set(STORAGE_KEY, JSON.stringify(raw));
	({ cache, service } = await reload());
	expect(cache.getAgentListSnapshot(service, user)).toBeUndefined();
	expect(stored.has(STORAGE_KEY)).toBe(false);
	cache.cacheAgentListSnapshot(service, user, result(), 0);
	expect(cache.getAgentListSnapshot(service, user)).toBeDefined();
});

it.each(["{", "x".repeat(131_073)])("ignores malformed or oversized storage (%#)", async (raw) => {
	stored.set(STORAGE_KEY, raw);
	const { cache, service } = await load();
	expect(cache.getAgentListSnapshot(service, user)).toBeUndefined();
	cache.cacheAgentListSnapshot(service, user, result(), 0);
	expect(cache.getAgentListSnapshot(service, user)).toBeDefined();
});
it.each(["missing", "blocked"])("works in memory with %s storage", async (mode) => {
	vi.stubGlobal(
		"sessionStorage",
		mode === "missing"
			? undefined
			: {
					getItem: () => {
						throw new Error("Denied");
					},
					setItem: () => {
						throw new Error("Denied");
					},
					removeItem: () => {
						throw new Error("Denied");
					},
				},
	);
	const { cache, service } = await load();
	expect(() => cache.cacheAgentListSnapshot(service, user, result(), 0)).not.toThrow();
	expect(cache.getAgentListSnapshot(service, user)).toBeDefined();
	expect(() => cache.clearAgentListSnapshots()).not.toThrow();
});

it("bounds each service to four most recently saved accounts, including across reload", async () => {
	let { cache, service } = await load();
	const custom = injected();
	const users = Array.from({ length: 5 }, (_, index) => ({ ...user, id: `account-${index}` }));
	for (const reader of [service, custom]) {
		for (const identity of users.slice(0, 4))
			cache.cacheAgentListSnapshot(reader, identity, result(identity.id), 0);
		cache.cacheAgentListSnapshot(reader, users[0]!, result(users[0]!.id), 0);
		cache.cacheAgentListSnapshot(reader, users[4]!, result(users[4]!.id), 0);
		expect(cache.getAgentListSnapshot(reader, users[1]!)).toBeUndefined();
		expect(cache.getAgentListSnapshot(reader, users[0]!)).toBeDefined();
	}
	({ cache, service } = await reload());
	expect(cache.getAgentListSnapshot(service, users[1]!)).toBeUndefined();
	for (const identity of [users[0]!, ...users.slice(2)])
		expect(cache.getAgentListSnapshot(service, identity)).toBeDefined();
	expect(stored.get(STORAGE_KEY)!.length).toBeLessThanOrEqual(131_072);
});
