import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createVegakeyAccountClient,
	type VegakeyAccountClient,
	type VegakeySolanaAccount,
} from "../src/accounts";
import { createMockAccountAdapters } from "../src/testing";

const NOW = 1_800_000_000_000;
const clients: VegakeyAccountClient[] = [];
const clientFor = (adapters: ReturnType<typeof createMockAccountAdapters>) => {
	const client = createVegakeyAccountClient(adapters);
	clients.push(client);
	return client;
};
beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(NOW);
});
afterEach(() => {
	for (const client of clients.splice(0)) client.close();
	vi.useRealTimers();
});

describe("mock account adapters", () => {
	it("runs account creation, restore, grant review, revocation and sign-out through the actual client", async () => {
		const adapters = createMockAccountAdapters();
		const client = clientFor(adapters);
		expect(client.getState().status).toBe("signed-out");
		expect(await client.restore()).toBeNull();
		const session = await client.createAccount();
		expect(session.account).toEqual({
			id: "mock-account",
			address: "11111111111111111111111111111111",
			chain: "solana:devnet",
		});
		expect(session.expiresAt).toBe(NOW + 3_600_000);
		const grant = await client.grantAgentAccess({
			agentId: "agent",
			scopes: ["account:read"],
			expiresAt: NOW + 30_000,
		});
		expect(grant.scopes).toEqual(["account:read"]);
		expect(await client.listAgentGrants()).toEqual([grant]);
		const restored = clientFor(adapters);
		expect(await restored.restore()).toEqual(session);
		expect(await restored.revokeAgentAccess(grant.id)).toEqual({ ...grant, revokedAt: NOW });
		expect((await client.listAgentGrants())[0]?.revokedAt).toBe(NOW);
		await restored.signOut();
		await expect(client.listAgentGrants()).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
		expect(await client.restore()).toBeNull();
		const next = await client.signIn();
		expect(next.id).not.toBe(session.id);
		expect(await client.listAgentGrants()).toEqual([]);
		await expect(client.revokeAgentAccess(grant.id)).rejects.toMatchObject({
			code: "PROVIDER_ERROR",
		});
	});

	it("expires sessions and preserves expired grants as review history without renewal", async () => {
		const adapters = createMockAccountAdapters({ sessionDurationMs: 1_000, now: () => Date.now() });
		const client = clientFor(adapters);
		const session = await client.signIn();
		const grant = await client.grantAgentAccess({
			agentId: "agent",
			scopes: ["transactions:prepare"],
			expiresAt: NOW + 100,
		});
		await vi.advanceTimersByTimeAsync(100);
		expect(await client.restore()).toEqual(session);
		expect(await client.listAgentGrants()).toEqual([grant]);
		await vi.advanceTimersByTimeAsync(900);
		expect(client.getState().status).toBe("signed-out");
		expect(await client.restore()).toBeNull();
		await expect(adapters.provider.listAgentGrants!({ session })).rejects.toMatchObject({
			code: "SESSION_REQUIRED",
		});
	});

	it("rejects expired, mismatched, fabricated and replayed challenge responses", async () => {
		const { provider, passkeys } = createMockAccountAdapters({ challengeDurationMs: 100 });
		const first = await provider.beginPasskey({ mode: "create" });
		expect(first.expiresAt).toBe(NOW + 100);
		await expect(passkeys.get(first)).rejects.toThrow();
		const credential = await passkeys.create(first);
		const second = await provider.beginPasskey({ mode: "create" });
		await expect(
			provider.completePasskey({ challengeId: second.id, credential }),
		).rejects.toThrow();
		await provider.completePasskey({ challengeId: first.id, credential });
		await expect(provider.completePasskey({ challengeId: first.id, credential })).rejects.toThrow();
		const fabricated = await provider.beginPasskey({ mode: "sign-in" });
		await expect(
			provider.completePasskey({
				challengeId: fabricated.id,
				credential: { challengeId: fabricated.id, mode: "sign-in" },
			}),
		).rejects.toThrow();
		const expired = await provider.beginPasskey({ mode: "sign-in" });
		const response = await passkeys.get(expired);
		vi.setSystemTime(NOW + 100);
		await expect(
			provider.completePasskey({ challengeId: expired.id, credential: response }),
		).rejects.toThrow();
		await expect(passkeys.get(expired)).rejects.toThrow();
	});

	it("isolates adapters and requires every session field for grant and sign-out operations", async () => {
		const a = createMockAccountAdapters();
		const b = createMockAccountAdapters();
		const first = clientFor(a);
		const second = clientFor(b);
		const session = await first.signIn();
		const other = await second.signIn();
		const input = { agentId: "agent", scopes: ["account:read"] as const, expiresAt: NOW + 100 };
		const grant = await first.grantAgentAccess(input);
		await expect(b.provider.grantAgentAccess!({ ...input, session })).rejects.toThrow();
		await expect(
			b.provider.revokeAgentAccess!({ session: other, grantId: grant.id }),
		).rejects.toThrow();
		for (const changed of [
			{ ...session, expiresAt: session.expiresAt + 1 },
			{ ...session, account: { ...session.account, id: "different" } },
			{ ...session, account: { ...session.account, chain: "solana:testnet" as const } },
			{ ...session, account: { ...session.account, address: "different" } },
		]) {
			await expect(a.provider.listAgentGrants!({ session: changed })).rejects.toThrow();
			await expect(a.provider.signOut({ session: changed })).rejects.toThrow();
		}
		expect(await first.restore()).toEqual(session);
		const challenge = await a.provider.beginPasskey({ mode: "create" });
		await expect(b.passkeys.create(challenge)).rejects.toThrow();
		await first.signOut();
		const successor = await first.signIn();
		await expect(a.provider.signOut({ session })).rejects.toThrow();
		expect(await first.restore()).toEqual(successor);
		expect(await second.listAgentGrants()).toEqual([]);
	});

	it("copies configured identity and returned state without widening scopes or expiry", async () => {
		const account: VegakeySolanaAccount = {
			id: "custom",
			address: "11111111111111111111111111111111",
			chain: "solana:testnet",
		};
		const adapters = createMockAccountAdapters({ account });
		Object.assign(account, { id: "mutated" });
		const client = clientFor(adapters);
		const session = await client.signIn();
		expect(session.account.id).toBe("custom");
		const scopes = ["account:read"] as const;
		const grant = await adapters.provider.grantAgentAccess!({
			session,
			agentId: "agent",
			scopes,
			expiresAt: NOW + 500,
		});
		const restored = await adapters.provider.restoreSession!();
		expect(Reflect.set(restored!.account, "id", "mutated")).toBe(false);
		expect(Reflect.set(restored!, "expiresAt", NOW + 9_000_000)).toBe(false);
		expect(Reflect.set(grant.scopes, "0", "transactions:send")).toBe(false);
		expect((await client.listAgentGrants())[0]).toEqual(grant);
		for (const patch of [
			{ scopes: ["unsupported"] },
			{ scopes: [] },
			{ scopes: ["account:read", "account:read"] },
			{ expiresAt: NOW },
			{ expiresAt: session.expiresAt + 1 },
			{ agentId: " bad " },
		]) {
			await expect(
				adapters.provider.grantAgentAccess!({
					session,
					agentId: "agent",
					scopes,
					expiresAt: NOW + 100,
					...patch,
				} as never),
			).rejects.toThrow();
		}
		expect(await client.listAgentGrants()).toEqual([grant]);
	});

	it("restores after client closure without extending identity or grants", async () => {
		const adapters = createMockAccountAdapters({ sessionDurationMs: 1_000 });
		const first = clientFor(adapters);
		const session = await first.signIn();
		const grant = await first.grantAgentAccess({
			agentId: "agent",
			scopes: ["account:read"],
			expiresAt: NOW + 500,
		});
		first.close();
		vi.setSystemTime(NOW + 100);
		const second = clientFor(adapters);
		expect(await second.restore()).toEqual(session);
		expect(await second.listAgentGrants()).toEqual([grant]);
		vi.setSystemTime(NOW + 1_000);
		await expect(adapters.provider.listAgentGrants!({ session })).rejects.toMatchObject({
			code: "SESSION_EXPIRED",
		});
		expect(await second.restore()).toBeNull();
	});

	it("validates mock configuration before issuing challenges", () => {
		for (const value of [0, -1, Infinity, NaN, 1.5]) {
			expect(() => createMockAccountAdapters({ sessionDurationMs: value })).toThrow();
			expect(() => createMockAccountAdapters({ challengeDurationMs: value })).toThrow();
			expect(() => createMockAccountAdapters({ now: () => value })).toThrow();
		}
		expect(() =>
			createMockAccountAdapters({ sessionDurationMs: Number.MAX_SAFE_INTEGER }),
		).toThrow();
		expect(() =>
			createMockAccountAdapters({
				account: { id: "test", address: "fake", chain: "solana:devnet" },
			}),
		).toThrow();
	});
});
