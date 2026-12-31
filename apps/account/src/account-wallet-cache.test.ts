import { afterEach, beforeEach, expect, it, vi } from "vitest";

const STORAGE_KEY = "vegakey.account-wallet-display.v1";
const TTL = 5 * 60 * 1_000;
const user = { id: "account-1", email: "person@example.test", name: "Person" };
const wallet = { accountId: user.id, passkeyId: "owner", address: "wallet-address" };
const load = () => import("./account-wallet-cache");
const denied = () => {
	throw new DOMException("Denied", "SecurityError");
};
async function reload() {
	vi.resetModules();
	return load();
}

beforeEach(() => {
	vi.resetModules();
	sessionStorage.clear();
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
	sessionStorage.clear();
});

it("restores only ready display fields synchronously after a module reload, without a network read", async () => {
	const fetch = vi.fn();
	vi.stubGlobal("fetch", fetch);
	const cache = await load();
	const fullWallet = {
		...wallet,
		credentialId: "private-credential",
		programAddress: "program",
		genesisHash: "genesis",
		rpcUrl: "https://rpc.example.test",
		root: { authority: "root-config" },
	};
	cache.cacheAccountWalletSnapshot(user, fullWallet, cache.accountWalletCacheGeneration());
	const raw = sessionStorage.getItem(STORAGE_KEY)!;
	for (const forbidden of ["credential", "program", "genesis", "rpc", "root", "authority"])
		expect(raw).not.toContain(forbidden);
	vi.advanceTimersByTime(30 * 24 * 60 * 60 * 1_000);
	const restored = await reload();
	expect(restored.getAccountWalletSnapshot(user)?.wallet).toEqual(wallet);
	expect(restored.getAccountWalletSnapshot(user)?.wallet).not.toBe(fullWallet);
	expect(fetch).not.toHaveBeenCalled();
});

it("keeps unbound results only in memory for five minutes and removes a prior persisted ready result", async () => {
	const cache = await load();
	const generation = cache.accountWalletCacheGeneration();
	cache.cacheAccountWalletSnapshot(user, wallet, generation);
	cache.cacheAccountWalletSnapshot(user, null, generation);
	expect(cache.getAccountWalletSnapshot(user)?.wallet).toBeNull();
	expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
	vi.advanceTimersByTime(TTL - 1);
	expect(cache.getAccountWalletSnapshot(user)?.wallet).toBeNull();
	vi.advanceTimersByTime(1);
	expect(cache.getAccountWalletSnapshot(user)).toBeUndefined();
	cache.cacheAccountWalletSnapshot(user, null, generation);
	expect((await reload()).getAccountWalletSnapshot(user)).toBeUndefined();
});

it("clears persisted data even before hydration and rejects late wallet and label writes after sign-out", async () => {
	const first = await load();
	first.cacheAccountWalletSnapshot(user, wallet, first.accountWalletCacheGeneration());
	const cache = await reload();
	const generation = cache.accountWalletCacheGeneration();
	cache.clearAccountWalletSnapshots();
	cache.cacheAccountWalletSnapshot(user, wallet, generation);
	cache.cacheAccountWalletPasskeyName(user, wallet, "Late label", generation);
	expect(cache.getAccountWalletSnapshot(user)).toBeUndefined();
	expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
	expect((await reload()).getAccountWalletSnapshot(user)).toBeUndefined();
	cache.cacheAccountWalletSnapshot(user, wallet, cache.accountWalletCacheGeneration());
	expect(cache.getAccountWalletSnapshot(user)?.wallet).toEqual(wallet);
});

it("isolates normalized email identities and rejects cross-account writes before and after reload", async () => {
	let cache = await load();
	cache.cacheAccountWalletSnapshot(user, { ...wallet, accountId: "someone-else" }, 0);
	expect(cache.getAccountWalletSnapshot(user)).toBeUndefined();
	cache.cacheAccountWalletSnapshot(user, wallet, 0);
	cache = await reload();
	expect(
		cache.getAccountWalletSnapshot({ ...user, email: "  PERSON@EXAMPLE.TEST ", name: "Renamed" })
			?.wallet,
	).toEqual(wallet);
	for (const identity of [
		{ ...user, id: "other" },
		{ ...user, email: null },
		{ ...user, email: "other@example.test" },
		{ ...user, id: " " },
	])
		expect(cache.getAccountWalletSnapshot(identity)).toBeUndefined();
	const raw = JSON.parse(sessionStorage.getItem(STORAGE_KEY)!);
	raw.entries[0].wallet.accountId = "other";
	sessionStorage.setItem(STORAGE_KEY, JSON.stringify(raw));
	cache = await reload();
	expect(cache.getAccountWalletSnapshot(user)).toBeUndefined();
	expect(cache.getAccountWalletSnapshot({ ...user, id: "other" })).toBeUndefined();
});

it.each([
	"{",
	JSON.stringify({ version: 2, entries: [] }),
	JSON.stringify({ version: 1, entries: [{ wallet: null }] }),
	"x".repeat(16_385),
])("ignores malformed, unsupported or oversized persisted input (%#)", async (raw) => {
	sessionStorage.setItem(STORAGE_KEY, raw);
	const cache = await load();
	expect(() => cache.getAccountWalletSnapshot(user)).not.toThrow();
	expect(cache.getAccountWalletSnapshot(user)).toBeUndefined();
	cache.cacheAccountWalletSnapshot(user, wallet, cache.accountWalletCacheGeneration());
	expect((await reload()).getAccountWalletSnapshot(user)?.wallet).toEqual(wallet);
});

it.each(["getter", "methods"])(
	"works in memory when session storage %s is denied",
	async (mode) => {
		if (mode === "getter") vi.spyOn(window, "sessionStorage", "get").mockImplementation(denied);
		else {
			vi.spyOn(Storage.prototype, "getItem").mockImplementation(denied);
			vi.spyOn(Storage.prototype, "setItem").mockImplementation(denied);
			vi.spyOn(Storage.prototype, "removeItem").mockImplementation(denied);
		}
		const cache = await load();
		cache.cacheAccountWalletSnapshot(user, wallet, cache.accountWalletCacheGeneration());
		expect(cache.getAccountWalletSnapshot(user)?.wallet).toEqual(wallet);
		cache.clearAccountWalletSnapshots();
		expect(cache.getAccountWalletSnapshot(user)).toBeUndefined();
	},
);

it("keeps only four most recently saved identities across reloads and rejects oversized writes", async () => {
	let cache = await load();
	const users = Array.from({ length: 5 }, (_, index) => ({ ...user, id: `account-${index}` }));
	for (const identity of users.slice(0, 4))
		cache.cacheAccountWalletSnapshot(identity, { ...wallet, accountId: identity.id }, 0);
	cache.cacheAccountWalletSnapshot(users[0]!, { ...wallet, accountId: users[0]!.id }, 0);
	cache.cacheAccountWalletSnapshot(users[4]!, { ...wallet, accountId: users[4]!.id }, 0);
	expect(sessionStorage.getItem(STORAGE_KEY)!.length).toBeLessThanOrEqual(16_384);
	cache = await reload();
	expect(cache.getAccountWalletSnapshot(users[1]!)).toBeUndefined();
	for (const identity of [users[0]!, ...users.slice(2)])
		expect(cache.getAccountWalletSnapshot(identity)?.wallet?.accountId).toBe(identity.id);
	cache.cacheAccountWalletSnapshot(user, { ...wallet, address: "a".repeat(16_385) }, 0);
	expect(cache.getAccountWalletSnapshot(user)).toBeUndefined();
	const raw = JSON.parse(sessionStorage.getItem(STORAGE_KEY)!);
	raw.entries.push(raw.entries[0]);
	sessionStorage.setItem(STORAGE_KEY, JSON.stringify(raw));
	expect((await reload()).getAccountWalletSnapshot(users[0]!)).toBeUndefined();
});

it("preserves labels only for the exact wallet tuple, updates or clears fresh metadata without changing the wallet timestamp", async () => {
	let cache = await load();
	cache.cacheAccountWalletSnapshot(user, wallet, 0);
	const savedAt = cache.getAccountWalletSnapshot(user)!.savedAt;
	vi.advanceTimersByTime(TTL);
	cache.cacheAccountWalletPasskeyName(user, wallet, "My passkey", 0);
	expect(cache.getAccountWalletSnapshot(user)?.savedAt).toBe(savedAt);
	cache = await reload();
	expect(cache.getAccountWalletSnapshot(user)?.passkeyName).toBe("My passkey");
	cache.cacheAccountWalletSnapshot(user, { ...wallet }, 0);
	expect(cache.getAccountWalletSnapshot(user)?.passkeyName).toBe("My passkey");
	cache.cacheAccountWalletPasskeyName(
		user,
		{ ...wallet, address: "stale-wallet" },
		"Stale label",
		0,
	);
	expect(cache.getAccountWalletSnapshot(user)?.passkeyName).toBe("My passkey");
	cache.cacheAccountWalletPasskeyName(user, wallet, "Renamed", 0);
	expect((await reload()).getAccountWalletSnapshot(user)?.passkeyName).toBe("Renamed");
	cache.cacheAccountWalletPasskeyName(user, wallet, undefined, 0);
	expect((await reload()).getAccountWalletSnapshot(user)?.passkeyName).toBeUndefined();
	for (const replacement of [
		{ ...wallet, passkeyId: "new-key" },
		{ ...wallet, address: "new-address" },
	]) {
		cache.cacheAccountWalletSnapshot(user, wallet, 0);
		cache.cacheAccountWalletPasskeyName(user, wallet, "Original", 0);
		cache.cacheAccountWalletSnapshot(user, replacement, 0);
		expect(cache.getAccountWalletSnapshot(user)?.passkeyName).toBeUndefined();
	}
});
