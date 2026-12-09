import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createVegakeyAccountClient,
	createBrowserPasskeyAdapter,
	type VegakeyAccountClient,
	type VegakeyAccountProvider,
	type VegakeyAccountSession,
	type VegakeyAgentGrant,
	type VegakeyPasskeyAdapter,
} from "../src/accounts";

const NOW = 1_800_000_000_000;
const ADDRESS = "11111111111111111111111111111111";
const clients: VegakeyAccountClient[] = [];

function fixture() {
	vi.useFakeTimers();
	vi.setSystemTime(NOW);
	const session: VegakeyAccountSession = {
		id: "session-1",
		account: { id: "account-1", address: ADDRESS, chain: "solana:devnet" },
		expiresAt: NOW + 60_000,
	};
	const grant: VegakeyAgentGrant = {
		id: "grant-1",
		sessionId: session.id,
		accountId: session.account.id,
		agentId: "agent-1",
		scopes: ["account:read"],
		createdAt: NOW,
		expiresAt: NOW + 30_000,
	};
	const provider = {
		beginPasskey: vi.fn<VegakeyAccountProvider["beginPasskey"]>(async ({ mode }) => ({
			id: "challenge-1",
			mode,
			expiresAt: NOW + 10_000,
			options: { challenge: "provider-options" },
		})),
		completePasskey: vi.fn<VegakeyAccountProvider["completePasskey"]>(async () => session),
		signOut: vi.fn<VegakeyAccountProvider["signOut"]>(async () => undefined),
		grantAgentAccess: vi.fn<NonNullable<VegakeyAccountProvider["grantAgentAccess"]>>(
			async () => grant,
		),
		listAgentGrants: vi.fn<NonNullable<VegakeyAccountProvider["listAgentGrants"]>>(async () => [
			grant,
		]),
		revokeAgentAccess: vi.fn<NonNullable<VegakeyAccountProvider["revokeAgentAccess"]>>(
			async () => ({
				...grant,
				revokedAt: NOW,
			}),
		),
	};
	const passkeys = {
		create: vi.fn<VegakeyPasskeyAdapter["create"]>(async () => ({ attestation: "credential" })),
		get: vi.fn<VegakeyPasskeyAdapter["get"]>(async () => ({ assertion: "credential" })),
	};
	const client = createVegakeyAccountClient({ provider, passkeys });
	clients.push(client);
	return { client, provider, passkeys, session, grant };
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

function restoreFixture() {
	const original = fixture();
	const restoreSession = vi.fn<NonNullable<VegakeyAccountProvider["restoreSession"]>>(
		async () => original.session,
	);
	const provider = { ...original.provider, restoreSession };
	const client = createVegakeyAccountClient({ provider, passkeys: original.passkeys });
	clients.push(client);
	return { ...original, client, provider };
}

afterEach(() => {
	for (const client of clients.splice(0)) client.close();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("provider-backed accounts", () => {
	it("requires explicit complete adapters", () => {
		expect(() => createVegakeyAccountClient({} as never)).toThrow("trusted account provider");
	});

	it.each(["signIn", "createAccount"] as const)(
		"%s routes a fresh challenge to the matching passkey ceremony",
		async (method) => {
			const { client, provider, passkeys, session } = fixture();
			const result = await client[method]();
			expect(provider.beginPasskey).toHaveBeenCalledWith({
				mode: method === "signIn" ? "sign-in" : "create",
			});
			const adapter = method === "signIn" ? passkeys.get : passkeys.create;
			expect(adapter).toHaveBeenCalledWith(expect.objectContaining({ id: "challenge-1" }));
			expect(provider.completePasskey).toHaveBeenCalledWith({
				challengeId: "challenge-1",
				credential: await adapter.mock.results[0]!.value,
			});
			expect(result).toEqual(session);
			expect(Object.isFrozen(result.account)).toBe(true);
			expect(client.getState()).toEqual({ status: "signed-in", session });
		},
	);

	it("does not continue after an expired or mismatched challenge", async () => {
		const { client, provider, passkeys } = fixture();
		provider.beginPasskey.mockResolvedValueOnce({
			id: "expired",
			mode: "sign-in",
			expiresAt: NOW,
			options: {},
		});
		await expect(client.signIn()).rejects.toMatchObject({ code: "CHALLENGE_EXPIRED" });
		provider.beginPasskey.mockResolvedValueOnce({
			id: "wrong",
			mode: "create",
			expiresAt: NOW + 100,
			options: {},
		});
		await expect(client.signIn()).rejects.toMatchObject({ code: "INVALID_PROVIDER_RESPONSE" });
		expect(passkeys.get).not.toHaveBeenCalled();
		expect(provider.completePasskey).not.toHaveBeenCalled();
	});

	it("rechecks the challenge after the user completes the passkey prompt", async () => {
		const { client, provider, passkeys } = fixture();
		passkeys.get.mockImplementation(async () => {
			vi.setSystemTime(NOW + 10_001);
			return {};
		});
		await expect(client.signIn()).rejects.toMatchObject({ code: "CHALLENGE_EXPIRED" });
		expect(provider.completePasskey).not.toHaveBeenCalled();
		expect(client.getState().session).toBeNull();
	});

	it("preserves provider and browser failure causes without creating a session", async () => {
		const { client, provider, passkeys } = fixture();
		const offline = new Error("service unavailable");
		provider.beginPasskey.mockRejectedValueOnce(offline);
		await expect(client.signIn()).rejects.toMatchObject({ code: "PROVIDER_ERROR", cause: offline });
		const canceled = new DOMException("Canceled", "NotAllowedError");
		passkeys.get.mockRejectedValueOnce(canceled);
		await expect(client.signIn()).rejects.toMatchObject({ code: "PASSKEY_ERROR", cause: canceled });
		provider.completePasskey.mockRejectedValueOnce(offline);
		await expect(client.signIn()).rejects.toMatchObject({ code: "PROVIDER_ERROR", cause: offline });
		expect(client.getState().session).toBeNull();
	});

	it("rejects empty credentials before calling completion", async () => {
		const { client, passkeys, provider } = fixture();
		passkeys.get.mockResolvedValue(null);
		await expect(client.signIn()).rejects.toMatchObject({ code: "PASSKEY_ERROR" });
		expect(provider.completePasskey).not.toHaveBeenCalled();
	});

	it.each([
		{ expiresAt: NOW },
		{ account: { id: "a", address: "fake-wallet", chain: "solana:devnet" } },
		{ account: { id: "a", address: ADDRESS, chain: "eip155:1" } },
	])("rejects invalid provider sessions: %j", async (patch) => {
		const { client, provider, session } = fixture();
		provider.completePasskey.mockResolvedValue({ ...session, ...patch } as VegakeyAccountSession);
		await expect(client.signIn()).rejects.toMatchObject({ code: "INVALID_PROVIDER_RESPONSE" });
		expect(client.getState().session).toBeNull();
	});

	it("rejects overlapping ceremonies and account switches without sign-out", async () => {
		const { client, passkeys, session } = fixture();
		const pending = deferred<unknown>();
		passkeys.get.mockReturnValueOnce(pending.promise);
		const signingIn = client.signIn();
		await expect(client.createAccount()).rejects.toMatchObject({ code: "OPERATION_IN_PROGRESS" });
		pending.resolve({});
		await expect(signingIn).resolves.toEqual(session);
		await expect(client.signIn()).rejects.toMatchObject({ code: "INVALID_INPUT" });
	});

	it("rejects stale completion after sign-out and never restores the session", async () => {
		const { client, provider, session } = fixture();
		const pending = deferred<VegakeyAccountSession>();
		provider.completePasskey.mockReturnValueOnce(pending.promise);
		const signingIn = client.signIn();
		await vi.waitFor(() => expect(provider.completePasskey).toHaveBeenCalled());
		await client.signOut();
		pending.resolve(session);
		await expect(signingIn).rejects.toMatchObject({ code: "STALE_OPERATION" });
		expect(client.getState().session).toBeNull();
	});

	it("closes during a browser prompt without submitting its late credential", async () => {
		const { client, provider, passkeys } = fixture();
		const pending = deferred<unknown>();
		passkeys.get.mockReturnValueOnce(pending.promise);
		const signingIn = client.signIn();
		await vi.waitFor(() => expect(passkeys.get).toHaveBeenCalled());
		client.close();
		pending.resolve({});
		await expect(signingIn).rejects.toMatchObject({ code: "CLIENT_CLOSED" });
		expect(provider.completePasskey).not.toHaveBeenCalled();
		expect(client.getState()).toEqual({ status: "closed", session: null });
		await expect(client.signIn()).rejects.toMatchObject({ code: "CLIENT_CLOSED" });
	});

	it("clears expired sessions and notifies observers", async () => {
		const { client } = fixture();
		const listener = vi.fn();
		client.subscribe(listener);
		await client.signIn();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(client.getState()).toMatchObject({ status: "signed-out", session: null });
		expect(listener).toHaveBeenCalledTimes(4);
		await expect(client.listAgentGrants()).rejects.toMatchObject({ code: "SESSION_REQUIRED" });
	});

	it("rejects a session invalidated synchronously by an observer", async () => {
		const { client } = fixture();
		client.subscribe(() => {
			if (client.getState().status === "signed-in") client.close();
		});
		await expect(client.signIn()).rejects.toMatchObject({ code: "CLIENT_CLOSED" });
		expect(client.getState().session).toBeNull();
	});

	it("clears local state even if provider sign-out fails", async () => {
		const { client, provider, session } = fixture();
		await client.signIn();
		provider.signOut.mockRejectedValueOnce(new Error("offline"));
		await expect(client.signOut()).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
		expect(provider.signOut).toHaveBeenCalledWith({ session });
		expect(client.getState().session).toBeNull();
	});
});

describe("provider-backed session restoration", () => {
	it("restores across new clients using provider durability without browser credentials", async () => {
		const { client, provider, passkeys, session } = restoreFixture();
		expect(provider.restoreSession).not.toHaveBeenCalled();
		await client.signIn();
		client.close();
		const returning = createVegakeyAccountClient({ provider, passkeys });
		clients.push(returning);
		provider.beginPasskey.mockClear();
		passkeys.get.mockClear();
		expect(await returning.restore()).toEqual(session);
		expect(returning.getState()).toEqual({ status: "signed-in", session });
		expect(provider.restoreSession).toHaveBeenCalledOnce();
		expect(provider.beginPasskey).not.toHaveBeenCalled();
		expect(passkeys.get).not.toHaveBeenCalled();
		expect(passkeys.create).not.toHaveBeenCalled();
	});

	it("exposes stable pending state and coalesces concurrent restores", async () => {
		const { client, provider, session } = restoreFixture();
		const pending = deferred<VegakeyAccountSession | null>();
		provider.restoreSession.mockReturnValueOnce(pending.promise);
		const listener = vi.fn();
		client.subscribe(listener);
		const restoring = client.restore();
		expect(client.restore()).toBe(restoring);
		const snapshot = client.getState();
		expect(snapshot).toEqual({
			status: "signed-out",
			session: null,
			isRestoring: true,
			pendingOperations: ["restore"],
		});
		expect(client.getState()).toBe(snapshot);
		await expect(client.signIn()).rejects.toMatchObject({ code: "OPERATION_IN_PROGRESS" });
		await expect(client.createAccount()).rejects.toMatchObject({ code: "OPERATION_IN_PROGRESS" });
		expect(provider.restoreSession).toHaveBeenCalledOnce();
		pending.resolve(session);
		await expect(restoring).resolves.toEqual(session);
		expect(listener).toHaveBeenCalledTimes(8);
	});

	it("blocks restore during a passkey ceremony", async () => {
		const { client, provider, passkeys, session } = restoreFixture();
		const pending = deferred<unknown>();
		passkeys.get.mockReturnValueOnce(pending.promise);
		const signingIn = client.signIn();
		await expect(client.restore()).rejects.toMatchObject({ code: "OPERATION_IN_PROGRESS" });
		expect(provider.restoreSession).not.toHaveBeenCalled();
		pending.resolve({});
		await expect(signingIn).resolves.toEqual(session);
	});

	it("preserves live sessions for providers without restoration and returns null after expiry without prompting", async () => {
		const nonRestoring = fixture();
		expect(await nonRestoring.client.restore()).toBeNull();
		expect(nonRestoring.client.getState()).toEqual({ status: "signed-out", session: null });
		expect(nonRestoring.provider.beginPasskey).not.toHaveBeenCalled();
		const session = await nonRestoring.client.signIn();
		const snapshot = nonRestoring.client.getState();
		const pendingGrants = deferred<readonly VegakeyAgentGrant[]>();
		nonRestoring.provider.listAgentGrants.mockReturnValueOnce(pendingGrants.promise);
		const listing = nonRestoring.client.listAgentGrants();
		expect(await nonRestoring.client.restore()).toBe(session);
		expect(nonRestoring.client.getState()).toMatchObject({
			...snapshot,
			pendingOperations: ["listAgentGrants"],
		});
		pendingGrants.resolve([nonRestoring.grant]);
		await expect(listing).resolves.toEqual([nonRestoring.grant]);
		expect(nonRestoring.provider.beginPasskey).toHaveBeenCalledOnce();
		expect(nonRestoring.passkeys.get).toHaveBeenCalledOnce();
		expect(nonRestoring.passkeys.create).not.toHaveBeenCalled();
		vi.setSystemTime(session.expiresAt);
		expect(await nonRestoring.client.restore()).toBeNull();
		expect(nonRestoring.client.getState()).toEqual({ status: "signed-out", session: null });
		expect(nonRestoring.provider.beginPasskey).toHaveBeenCalledOnce();
	});

	it("returns confirmed sign-out without creating an account", async () => {
		const { client, provider, passkeys } = restoreFixture();
		await client.signIn();
		provider.restoreSession.mockResolvedValueOnce(null);
		expect(await client.restore()).toBeNull();
		expect(client.getState()).toMatchObject({ status: "signed-out", session: null });
		expect(passkeys.create).not.toHaveBeenCalled();
	});

	it("keeps auth blocked until a signed-out restore settles and never publishes its rejection", async () => {
		const { client, provider, session } = restoreFixture();
		const pending = deferred<VegakeyAccountSession | null>();
		provider.restoreSession.mockReturnValueOnce(pending.promise);
		const restoring = client.restore();
		await vi.waitFor(() => expect(provider.restoreSession).toHaveBeenCalled());
		await client.signOut();
		await expect(client.signIn()).rejects.toMatchObject({ code: "OPERATION_IN_PROGRESS" });
		pending.reject(new Error("late offline failure"));
		await expect(restoring).rejects.toMatchObject({ code: "STALE_OPERATION" });
		expect(client.getState()).toMatchObject({ status: "signed-out", session: null });
		await expect(client.signIn()).resolves.toEqual(session);
	});

	it("fails closed on provider rejection and allows an explicit retry", async () => {
		const { client, provider, session } = restoreFixture();
		await client.signIn();
		const offline = new Error("offline");
		provider.restoreSession.mockRejectedValueOnce(offline);
		await expect(client.restore()).rejects.toMatchObject({
			code: "PROVIDER_ERROR",
			cause: offline,
		});
		expect(client.getState()).toMatchObject({ status: "signed-out", session: null });
		expect(await client.restore()).toEqual(session);
	});

	it.each([
		undefined,
		{},
		{
			id: "session-2",
			expiresAt: NOW,
			account: { id: "a", address: ADDRESS, chain: "solana:devnet" },
		},
		{
			id: "session-2",
			expiresAt: NOW + 60_000,
			account: { id: "a", address: "invalid", chain: "solana:devnet" },
		},
	])("rejects malformed or expired restoration: %j", async (result) => {
		const { client, provider } = restoreFixture();
		provider.restoreSession.mockResolvedValueOnce(result as VegakeyAccountSession);
		await expect(client.restore()).rejects.toMatchObject({ code: "INVALID_PROVIDER_RESPONSE" });
		expect(client.getState()).toMatchObject({ status: "signed-out", session: null });
	});

	it.each(["signOut", "close"] as const)("discards late restoration after %s", async (method) => {
		const { client, provider, session } = restoreFixture();
		const pending = deferred<VegakeyAccountSession | null>();
		provider.restoreSession.mockReturnValueOnce(pending.promise);
		const restoring = client.restore();
		await vi.waitFor(() => expect(provider.restoreSession).toHaveBeenCalled());
		await client[method]();
		pending.resolve(session);
		await expect(restoring).rejects.toMatchObject({
			code: method === "close" ? "CLIENT_CLOSED" : "STALE_OPERATION",
		});
		expect(client.getState()).toEqual({
			status: method === "close" ? "closed" : "signed-out",
			session: null,
		});
	});

	it("revokes a known session when sign-out interrupts its provider recheck", async () => {
		const { client, provider, session } = restoreFixture();
		await client.signIn();
		const pending = deferred<VegakeyAccountSession | null>();
		provider.restoreSession.mockReturnValueOnce(pending.promise);
		const restoring = client.restore();
		await vi.waitFor(() => expect(provider.restoreSession).toHaveBeenCalled());
		await client.signOut();
		expect(provider.signOut).toHaveBeenCalledWith({ session });
		pending.resolve(session);
		await expect(restoring).rejects.toMatchObject({ code: "STALE_OPERATION" });
	});

	it("does not call the provider when an observer signs out during pending publication", async () => {
		const { client, provider } = restoreFixture();
		client.subscribe(() => {
			if (client.getState().isRestoring) void client.signOut();
		});
		await expect(client.restore()).rejects.toMatchObject({ code: "STALE_OPERATION" });
		expect(provider.restoreSession).not.toHaveBeenCalled();
		expect(client.getState().session).toBeNull();
	});

	it("rejects restored identity invalidated by an observer", async () => {
		const { client } = restoreFixture();
		client.subscribe(() => {
			if (client.getState().status === "signed-in") client.close();
		});
		await expect(client.restore()).rejects.toMatchObject({ code: "CLIENT_CLOSED" });
	});

	it("restores fresh identity after expiry and obtains grants only for that session", async () => {
		const { client, provider, session, grant } = restoreFixture();
		await client.signIn();
		const pendingGrants = deferred<readonly VegakeyAgentGrant[]>();
		provider.listAgentGrants.mockReturnValueOnce(pendingGrants.promise);
		const oldListing = client.listAgentGrants();
		vi.setSystemTime(session.expiresAt + 1);
		await expect(
			client.grantAgentAccess({
				agentId: grant.agentId,
				scopes: grant.scopes,
				expiresAt: NOW + 120_000,
			}),
		).rejects.toMatchObject({ code: "SESSION_EXPIRED" });
		expect(provider.grantAgentAccess).not.toHaveBeenCalled();
		const fresh = { ...session, id: "session-2", expiresAt: NOW + 120_000 };
		provider.restoreSession.mockResolvedValueOnce(fresh);
		expect(await client.restore()).toEqual(fresh);
		pendingGrants.resolve([grant]);
		await expect(oldListing).rejects.toMatchObject({ code: "STALE_OPERATION" });
		expect(provider.grantAgentAccess).not.toHaveBeenCalled();
		provider.listAgentGrants.mockResolvedValueOnce([grant]);
		await expect(client.listAgentGrants()).rejects.toMatchObject({
			code: "INVALID_PROVIDER_RESPONSE",
		});
		provider.listAgentGrants.mockResolvedValueOnce([]);
		expect(await client.listAgentGrants()).toEqual([]);
		expect(provider.listAgentGrants).toHaveBeenLastCalledWith({ session: fresh });
	});
});

describe("provider-backed agent grants", () => {
	it("requires a live session before calling grant endpoints", async () => {
		const { client, provider } = fixture();
		await expect(client.listAgentGrants()).rejects.toMatchObject({ code: "SESSION_REQUIRED" });
		expect(provider.listAgentGrants).not.toHaveBeenCalled();
	});

	it.each([
		{ scopes: [] },
		{ scopes: ["admin"] },
		{ scopes: ["account:read", "account:read"] },
		{ expiresAt: NOW },
		{ expiresAt: NOW + 60_001 },
		{ expiresAt: Infinity },
		{ agentId: " " },
	])("rejects invalid access before provider mutation: %j", async (patch) => {
		const { client, provider } = fixture();
		await client.signIn();
		await expect(
			client.grantAgentAccess({
				agentId: "agent-1",
				scopes: ["account:read"],
				expiresAt: NOW + 30_000,
				...patch,
			} as never),
		).rejects.toMatchObject({ code: "INVALID_INPUT" });
		expect(provider.grantAgentAccess).not.toHaveBeenCalled();
	});

	it("uses the provider for creation, listing and confirmed revocation", async () => {
		const { client, provider, session, grant } = fixture();
		await client.signIn();
		const request = {
			agentId: "agent-1",
			scopes: ["account:read"] as const,
			expiresAt: NOW + 30_000,
		};
		expect(await client.grantAgentAccess(request)).toEqual(grant);
		expect(provider.grantAgentAccess).toHaveBeenCalledWith({ ...request, session });
		expect(await client.listAgentGrants()).toEqual([grant]);
		expect(await client.revokeAgentAccess("grant-1")).toEqual({ ...grant, revokedAt: NOW });
		expect(provider.revokeAgentAccess).toHaveBeenCalledWith({ session, grantId: "grant-1" });
	});

	it.each([
		{ scopes: ["transactions:send"] },
		{ expiresAt: NOW + 40_000 },
		{ accountId: "other-account" },
		{ sessionId: "other-session" },
		{ agentId: "other-agent" },
		{ revokedAt: NOW },
	])("rejects provider expansion or mismatched grant: %j", async (patch) => {
		const { client, provider, grant } = fixture();
		await client.signIn();
		provider.grantAgentAccess.mockResolvedValueOnce({ ...grant, ...patch } as VegakeyAgentGrant);
		await expect(
			client.grantAgentAccess({
				agentId: "agent-1",
				scopes: ["account:read"],
				expiresAt: NOW + 30_000,
			}),
		).rejects.toMatchObject({ code: "INVALID_PROVIDER_RESPONSE" });
	});

	it("requires explicit provider confirmation of revocation", async () => {
		const { client, provider, grant } = fixture();
		await client.signIn();
		provider.revokeAgentAccess.mockResolvedValueOnce(grant);
		await expect(client.revokeAgentAccess(grant.id)).rejects.toMatchObject({
			code: "INVALID_PROVIDER_RESPONSE",
		});
	});

	it("does not invent local grants when the provider rejects a write", async () => {
		const { client, provider } = fixture();
		await client.signIn();
		provider.grantAgentAccess.mockRejectedValueOnce(new Error("denied"));
		await expect(
			client.grantAgentAccess({
				agentId: "agent-1",
				scopes: ["account:read"],
				expiresAt: NOW + 30_000,
			}),
		).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
		provider.listAgentGrants.mockResolvedValueOnce([]);
		expect(await client.listAgentGrants()).toEqual([]);
	});

	it("rejects an in-flight grant result after session sign-out", async () => {
		const { client, provider, grant } = fixture();
		await client.signIn();
		const pending = deferred<VegakeyAgentGrant>();
		provider.grantAgentAccess.mockReturnValueOnce(pending.promise);
		const granting = client.grantAgentAccess({
			agentId: "agent-1",
			scopes: ["account:read"],
			expiresAt: NOW + 30_000,
		});
		await client.signOut();
		pending.resolve(grant);
		await expect(granting).rejects.toMatchObject({ code: "STALE_OPERATION" });
	});

	it("rejects stale grant reads when the session expires without a timer tick", async () => {
		const { client, provider, grant } = fixture();
		await client.signIn();
		const pending = deferred<readonly VegakeyAgentGrant[]>();
		provider.listAgentGrants.mockReturnValueOnce(pending.promise);
		const listing = client.listAgentGrants();
		vi.setSystemTime(NOW + 60_001);
		pending.resolve([grant]);
		await expect(listing).rejects.toMatchObject({ code: "SESSION_EXPIRED" });
		expect(client.getState().session).toBeNull();
	});

	it("keeps provider mutations from modifying the local session or returned grant", async () => {
		const { client, session, grant } = fixture();
		const signedIn = await client.signIn();
		const result = await client.grantAgentAccess({
			agentId: "agent-1",
			scopes: ["account:read"],
			expiresAt: NOW + 30_000,
		});
		(session.account as { address: string }).address = "modified";
		(grant.scopes as string[]).push("transactions:send");
		expect(signedIn.account.address).toBe(ADDRESS);
		expect(result.scopes).toEqual(["account:read"]);
	});
});

function browser() {
	class Credential {
		static parseCreationOptionsFromJSON = vi.fn(() => ({
			challenge: new Uint8Array([1]),
			authenticatorSelection: { userVerification: "discouraged" },
		}));
		static parseRequestOptionsFromJSON = vi.fn(() => ({
			challenge: new Uint8Array([2]),
			userVerification: "discouraged",
		}));
		toJSON() {
			return { id: "credential", response: { clientDataJSON: "encoded" } };
		}
	}
	const create = vi.fn(async () => new Credential());
	const get = vi.fn(async () => new Credential());
	vi.stubGlobal("PublicKeyCredential", Credential);
	vi.stubGlobal("isSecureContext", true);
	vi.stubGlobal("navigator", { credentials: { create, get } });
	return { Credential, create, get };
}

describe("browser passkey adapter", () => {
	it("decodes provider JSON and serializes browser credentials with required user verification", async () => {
		const { Credential, create, get } = browser();
		const adapter = createBrowserPasskeyAdapter();
		const challenge = { id: "c", expiresAt: Date.now() + 10_000, options: { challenge: "AQ" } };
		expect(await adapter.create({ ...challenge, mode: "create" })).toEqual({
			id: "credential",
			response: { clientDataJSON: "encoded" },
		});
		expect(Credential.parseCreationOptionsFromJSON).toHaveBeenCalledWith(challenge.options);
		expect(create).toHaveBeenCalledWith({
			publicKey: {
				challenge: new Uint8Array([1]),
				authenticatorSelection: { userVerification: "required" },
			},
		});
		await adapter.get({ ...challenge, mode: "sign-in" });
		expect(Credential.parseRequestOptionsFromJSON).toHaveBeenCalledWith(challenge.options);
		expect(get).toHaveBeenCalledWith({
			publicKey: { challenge: new Uint8Array([2]), userVerification: "required" },
		});
	});

	it("rejects an insecure or unsupported browser before requesting credentials", async () => {
		const { get } = browser();
		const adapter = createBrowserPasskeyAdapter();
		const challenge = {
			id: "c",
			mode: "sign-in" as const,
			expiresAt: Date.now() + 10_000,
			options: {},
		};
		vi.stubGlobal("isSecureContext", false);
		await expect(adapter.get(challenge)).rejects.toMatchObject({ code: "PASSKEY_ERROR" });
		vi.stubGlobal("isSecureContext", true);
		vi.stubGlobal("PublicKeyCredential", undefined);
		await expect(adapter.get(challenge)).rejects.toMatchObject({ code: "PASSKEY_ERROR" });
		expect(get).not.toHaveBeenCalled();
	});

	it("does not serialize a missing browser credential", async () => {
		browser();
		vi.stubGlobal("navigator", { credentials: { get: async () => null } });
		const adapter = createBrowserPasskeyAdapter();
		await expect(
			adapter.get({ id: "c", mode: "sign-in", expiresAt: Date.now() + 10_000, options: {} }),
		).rejects.toMatchObject({ code: "PASSKEY_ERROR" });
	});
});

describe("account capability and operation snapshots", () => {
	it("supports identity-only providers and reports unsupported grant capabilities", async () => {
		const { provider, passkeys } = fixture();
		const {
			grantAgentAccess: _grant,
			listAgentGrants: _list,
			revokeAgentAccess: _revoke,
			...identity
		} = provider;
		const client = createVegakeyAccountClient({ provider: identity, passkeys });
		clients.push(client);
		await client.signIn();
		await expect(client.listAgentGrants()).rejects.toMatchObject({
			code: "UNSUPPORTED_CAPABILITY",
		});
		expect(client.getState().error).toMatchObject({ code: "UNSUPPORTED_CAPABILITY" });
		expect(client.getState().pendingOperations).toBeUndefined();
		client.resetError();
		expect(client.getState().error).toBeUndefined();
	});
	it("observes concurrent reads and never publishes late errors after close", async () => {
		const { client, provider } = fixture();
		await client.signIn();
		const pending = deferred<readonly VegakeyAgentGrant[]>();
		provider.listAgentGrants.mockReturnValue(pending.promise);
		const first = client.listAgentGrants();
		const second = client.listAgentGrants();
		expect(client.getState().pendingOperations).toEqual(["listAgentGrants", "listAgentGrants"]);
		client.close();
		pending.reject(new Error("late"));
		await expect(first).rejects.toMatchObject({ code: "CLIENT_CLOSED" });
		await expect(second).rejects.toMatchObject({ code: "CLIENT_CLOSED" });
		expect(client.getState()).toEqual({ status: "closed", session: null });
	});
});
