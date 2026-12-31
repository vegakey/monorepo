import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";
import { createPlaygroundEmailAuth } from "./account-email-auth";
import { getPlaygroundSignIn, setPlaygroundSignIn } from "./playground-sign-in";

const user = { id: "new-email-account", email: "person@example.test", name: "Person" };
const binding = {
	accountId: user.id,
	passkeyId: "enrolled-root",
	credentialId: "new-device-key",
	programAddress: "program",
	walletAddress: "wallet",
	address: "vault",
	genesisHash: "genesis",
	network: "localnet" as const,
	rpId: "localhost",
	origins: ["http://localhost"],
};

function setup() {
	class BrowserCredential {
		static parseCreationOptionsFromJSON(value: unknown) {
			return value;
		}
		static parseRequestOptionsFromJSON(value: unknown) {
			return value;
		}
		toJSON() {
			return {
				id: binding.credentialId,
				type: "public-key",
				response: {
					attestationObject: "attestation",
					signature: "signature",
					authenticatorData: "data",
					clientDataJSON: "json",
				},
			};
		}
	}
	const create = vi.fn(async () => new BrowserCredential());
	const get = vi.fn(async (_options: CredentialRequestOptions) => new BrowserCredential());
	vi.stubGlobal("isSecureContext", true);
	vi.stubGlobal("PublicKeyCredential", BrowserCredential);
	vi.stubGlobal("navigator", { credentials: { create, get } });
	let cookieUser: typeof user | null = null;
	let ready = false;
	const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
		const path = url.replace("/api/v1/account/", "");
		if (path === "session")
			return Response.json({
				expiresAt: cookieUser ? Date.UTC(2099, 0, 1) : null,
				user: cookieUser,
			});
		if (path === "sign-out") {
			cookieUser = null;
			return Response.json({ status: true });
		}
		if (path === "verify" || path === "passkey/authentication-verify") {
			cookieUser = user;
			return Response.json({ status: true, verified: true });
		}
		if (path === "passkey/registration-options")
			return Response.json({
				expiresAt: Date.UTC(2099, 0, 1),
				challenge: "registration",
				user: { id: btoa(user.id) },
			});
		if (path === "passkey/registration-verify") return Response.json({ verified: true });
		if (path === "passkey/authentication-options")
			return Response.json({ challenge: "sign-in", rpId: binding.rpId });
		if (path.startsWith("wallet?"))
			return Response.json(ready ? { status: "ready", wallet: binding } : { status: "unbound" });
		if (path === "passkeys")
			return Response.json([
				{
					id: "other-key",
					credentialId: "other-credential",
					algorithm: PasskeyWalletAlgorithm.Es256,
				},
				{
					id: binding.passkeyId,
					credentialId: binding.credentialId,
					algorithm: PasskeyWalletAlgorithm.Es256,
				},
			]);
		if (path.split("?")[0] === "wallet/connect-options") {
			expect(JSON.parse(init!.body as string).passkeyId).toBe(binding.passkeyId);
			return Response.json({
				operationId: "approval",
				publicKey: {
					challenge: "approve-connection",
					rpId: binding.rpId,
					allowCredentials: [{ id: binding.credentialId, type: "public-key" }],
				},
			});
		}
		if (path.split("?")[0] === "wallet/connect") {
			ready = true;
			return Response.json({ status: "ready", wallet: binding });
		}
		if (path.startsWith("wallet/balance?"))
			return Response.json({ address: binding.address, network: binding.network, lamports: "0" });
		throw new Error(`Unexpected account request ${path}`);
	});
	return {
		auth: createPlaygroundEmailAuth(fetcher, false, "localnet"),
		create,
		get,
		fetcher,
		setCookieUser: (value: typeof user | null) => {
			cookieUser = value;
		},
	};
}

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((finish) => {
		resolve = finish;
	});
	return { promise, resolve };
}

async function holdCommittedCreation(
	f: ReturnType<typeof setup>,
	signal = new AbortController().signal,
) {
	await f.auth.verify({ email: user.email, otp: "123456" });
	const committed = deferred();
	const response = deferred();
	const original = f.fetcher.getMockImplementation()!;
	f.fetcher.mockImplementation(async (url, init) => {
		const value = await original(url, init);
		if (url.split("?")[0]!.endsWith("/wallet/connect")) {
			committed.resolve();
			await response.promise;
		}
		return value;
	});
	const creating = f.auth.createPasskey!({ signal, expectedIdentity: user });
	// Attach rejection handling before manipulating ownership during the held request.
	const result = creating.then(
		() => ({ ok: true as const }),
		(cause: unknown) => ({ ok: false as const, cause }),
	);
	await committed.promise;
	return { release: response.resolve, result };
}

async function restorePeer(f: ReturnType<typeof setup>) {
	// A second adapter has its own operation barrier, as the main window does.
	// Its display update models the notification received by the creating popup.
	const peer = createPlaygroundEmailAuth(f.fetcher, false, "localnet");
	await expect(
		peer.restoreSignIn({ expectedNetwork: "localnet", signal: new AbortController().signal }),
	).resolves.toBe(true);
	expect(getPlaygroundSignIn()).toBe("email");
}

beforeEach(() => setPlaygroundSignIn(null));
afterEach(() => vi.unstubAllGlobals());

it("reconfirms the same cookie account after peer restoration during committed wallet creation", async () => {
	const f = setup();
	const creating = await holdCommittedCreation(f);
	await restorePeer(f);
	// The peer's notification invalidates the old snapshot; it cannot confirm identity.
	expect(f.auth.getSessionSnapshot!()).toBeUndefined();
	const requestsBeforeConfirmation = f.fetcher.mock.calls.length;
	creating.release();
	await expect(creating.result).resolves.toEqual({ ok: true });
	expect(f.fetcher.mock.calls.slice(requestsBeforeConfirmation).map(([url]) => url)).toEqual([
		"/api/v1/account/session",
		"/api/v1/account/session",
	]);
	expect(f.create).toHaveBeenCalledOnce();
	expect(f.get).toHaveBeenCalledOnce();
	// Both cookie confirmations completed under the current revision. Identity is
	// available independently of opening a wallet display or preparing sign-in again.
	expect(f.auth.getSessionSnapshot!()).toEqual({
		...user,
		sessionExpiresAt: Date.UTC(2099, 0, 1),
	});
	expect(f.auth.getWalletDisplay("localnet")).toBeNull();
	await f.auth.prepareSignIn!({ signal: new AbortController().signal, expectedIdentity: user });
	f.auth.completeIdentitySignIn((await f.auth.getSession())!);
	expect(f.auth.getSessionSnapshot!()?.id).toBe(user.id);
	expect(f.create).toHaveBeenCalledOnce();
	expect(f.get).toHaveBeenCalledOnce();
});

it.each(["different", "signed-out"] as const)(
	"rejects a peer notification when the authoritative cookie is %s",
	async (account) => {
		const f = setup();
		const creating = await holdCommittedCreation(f);
		await restorePeer(f);
		const original = f.fetcher.getMockImplementation()!;
		let confirmations = 0;
		f.fetcher.mockImplementation((url, init) => {
			if (url.endsWith("/session") && ++confirmations === 2)
				f.setCookieUser(account === "different" ? { ...user, id: "other-account" } : null);
			return original(url, init);
		});
		creating.release();
		const result = await creating.result;
		expect(result.ok).toBe(false);
		if (result.ok) throw new Error("Changed cookie was accepted");
		expect(result.cause).toEqual(new Error("Your account changed. Sign in again."));
		expect(f.create).toHaveBeenCalledOnce();
	},
);

it("rejects a sign-out display notification even while the original cookie remains active", async () => {
	const f = setup();
	const creating = await holdCommittedCreation(f);
	await restorePeer(f);
	setPlaygroundSignIn(null);
	creating.release();
	const result = await creating.result;
	expect(result.ok).toBe(false);
	if (result.ok) throw new Error("Sign-out display was ignored");
	expect(result.cause).toEqual(new Error("Your account changed. Sign in again."));
	expect(getPlaygroundSignIn()).toBeNull();
	expect(f.create).toHaveBeenCalledOnce();
});

it.each(["sign-out", "abort", "display-change", "sign-out-display"] as const)(
	"rechecks %s ownership after awaiting authoritative cookie confirmation",
	async (change) => {
		const f = setup();
		const controller = new AbortController();
		const creating = await holdCommittedCreation(f, controller.signal);
		await restorePeer(f);
		const confirming = deferred();
		const response = deferred();
		const original = f.fetcher.getMockImplementation()!;
		let confirmations = 0;
		f.fetcher.mockImplementation(async (url, init) => {
			const value = await original(url, init);
			if (url.endsWith("/session") && ++confirmations === 2) {
				confirming.resolve();
				await response.promise;
			}
			return value;
		});
		creating.release();
		await confirming.promise;
		let signOut: Promise<void> | undefined;
		if (change === "sign-out") {
			signOut = f.auth.signOut();
			expect(f.fetcher.mock.calls.some(([url]) => url.endsWith("/sign-out"))).toBe(false);
		} else if (change === "abort") controller.abort();
		else setPlaygroundSignIn(change === "sign-out-display" ? null : "email");
		response.resolve();
		const result = await creating.result;
		expect(result.ok).toBe(false);
		if (result.ok) throw new Error("Invalidated operation was accepted");
		if (change === "display-change" || change === "sign-out-display")
			expect(result.cause).toEqual(new Error("Your account changed. Sign in again."));
		else expect(result.cause).toMatchObject({ name: "AbortError" });
		if (signOut) {
			await signOut;
			expect(getPlaygroundSignIn()).toBeNull();
			expect(f.auth.getSessionSnapshot!()).toBeNull();
		}
		expect(f.create).toHaveBeenCalledOnce();
		expect(f.get).toHaveBeenCalledOnce();
	},
);
