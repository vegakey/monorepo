import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";
import { AccountPasskeyWalletPendingError } from "@vegakey/widget";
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
		if (path === "wallet/connect-options") {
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
		if (path === "wallet/connect") {
			ready = true;
			return Response.json({ status: "ready", wallet: binding });
		}
		if (path.startsWith("wallet/balance?"))
			return Response.json({ address: binding.address, network: binding.network, lamports: "0" });
		throw new Error(`Unexpected account request ${path}`);
	});
	return {
		auth: createPlaygroundEmailAuth(fetcher),
		create,
		get,
		fetcher,
		setReady: () => {
			ready = true;
		},
	};
}

beforeEach(() => setPlaygroundSignIn(null));
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

async function timeOutWalletSession(f: ReturnType<typeof setup>) {
	await f.auth.verify({ email: user.email, otp: "123456" });
	vi.useFakeTimers();
	const original = f.fetcher.getMockImplementation()!;
	let committed = false;
	let holdSessions = true;
	const heldSessions: ((value: Response) => void)[] = [];
	f.fetcher.mockImplementation((url, init) => {
		if (url.endsWith("/registration-verify")) committed = true;
		if (committed && holdSessions && url.endsWith("/session"))
			// Model a fetcher that ignores AbortSignal, even after the setup deadline.
			return new Promise<Response>((resolve) => heldSessions.push(resolve));
		return original(url, init);
	});
	let error: unknown;
	const enrollment = f.auth.createPasskey!({
		signal: new AbortController().signal,
		expectedIdentity: user,
	});
	const result = enrollment.catch((cause: unknown) => {
		error = cause;
	});
	await vi.waitFor(() => expect(heldSessions).toHaveLength(1));
	await vi.advanceTimersByTimeAsync(30_000);
	// Assert settlement before awaiting: a recovery session read must not extend
	// the setup deadline, even if that read also ignores cancellation.
	expect(error).toBeInstanceOf(AccountPasskeyWalletPendingError);
	await result;
	if (!(error instanceof AccountPasskeyWalletPendingError)) throw error;
	expect(error.message).toContain("timed out");
	expect(heldSessions).toHaveLength(1);
	return {
		error,
		allowSessions: () => {
			holdSessions = false;
		},
		releaseSession: () => {
			for (const resolve of heldSessions)
				resolve(Response.json({ expiresAt: Date.UTC(2099, 0, 1), user }));
		},
	};
}

it("returns a timed-out enrollment promptly and resumes its credential after confirming the cookie", async () => {
	const f = setup();
	const pending = await timeOutWalletSession(f);
	expect(f.auth.getSessionSnapshot!()).toBeUndefined();
	expect(() => f.auth.completeIdentitySignIn(user)).toThrow("Your account changed");
	expect(getPlaygroundSignIn()).toBeNull();
	pending.allowSessions();
	await expect(pending.error.resume({ signal: new AbortController().signal })).resolves.toEqual({
		...user,
		sessionExpiresAt: Date.UTC(2099, 0, 1),
	});
	pending.releaseSession();
	await vi.advanceTimersByTimeAsync(0);
	expect(f.auth.getSessionSnapshot!()?.id).toBe(user.id);
	expect(f.create).toHaveBeenCalledOnce();
	expect(f.get).toHaveBeenCalledOnce();
	expect(getPlaygroundSignIn()).toBeNull();
});

it("signs out after a setup timeout and ignores its late session response and retained retry", async () => {
	const f = setup();
	const pending = await timeOutWalletSession(f);
	pending.allowSessions();
	await f.auth.signOut();
	pending.releaseSession();
	await vi.advanceTimersByTimeAsync(0);
	expect(f.auth.getSessionSnapshot!()).toBeNull();
	await expect(
		pending.error.resume({ signal: new AbortController().signal }),
	).rejects.toBeInstanceOf(AccountPasskeyWalletPendingError);
	expect(f.auth.getSessionSnapshot!()).toBeUndefined();
	expect(() => f.auth.completeIdentitySignIn(user)).toThrow("Your account changed");
	expect(getPlaygroundSignIn()).toBeNull();
	expect(f.create).toHaveBeenCalledOnce();
	expect(f.get).not.toHaveBeenCalled();
});

it("keeps a timed-out enrollment provisional when its retry finds another cookie account", async () => {
	const f = setup();
	const pending = await timeOutWalletSession(f);
	pending.allowSessions();
	const original = f.fetcher.getMockImplementation()!;
	f.fetcher.mockImplementation((url, init) =>
		url.endsWith("/session")
			? Promise.resolve(
					Response.json({
						expiresAt: Date.UTC(2099, 0, 1),
						user: { ...user, id: "other-account" },
					}),
				)
			: original(url, init),
	);
	await expect(
		pending.error.resume({ signal: new AbortController().signal }),
	).rejects.toBeInstanceOf(AccountPasskeyWalletPendingError);
	pending.releaseSession();
	await vi.advanceTimersByTimeAsync(0);
	expect(f.auth.getSessionSnapshot!()).toBeUndefined();
	expect(getPlaygroundSignIn()).toBeNull();
	expect(f.create).toHaveBeenCalledOnce();
	expect(f.get).not.toHaveBeenCalled();
});

it("activates the exact new email credential before completing identity sign-in", async () => {
	const { auth, create, get, fetcher } = setup();
	const signal = new AbortController().signal;
	await auth.verify({ email: user.email, otp: "123456" });
	await auth.createPasskey!({ signal, expectedIdentity: user });
	expect(create).toHaveBeenCalledOnce();
	expect(get).toHaveBeenCalledOnce();
	expect(fetcher.mock.calls.some(([url]) => url.endsWith("/wallet/connect"))).toBe(true);
	expect(getPlaygroundSignIn()).toBeNull();
	await auth.prepareSignIn!({ signal, expectedIdentity: user });
	expect(get).toHaveBeenCalledOnce();
	expect(create).toHaveBeenCalledOnce();
	await expect(
		auth.completeSignIn({ expectedIdentity: user, expectedNetwork: "localnet", signal }),
	).resolves.toEqual(binding);
	expect(create).toHaveBeenCalledOnce();
	expect(get).toHaveBeenCalledTimes(2);
	expect(getPlaygroundSignIn()).toBe("email");
});

it("signs in once on a fresh login and asserts separately only after Approve", async () => {
	const { auth, create, get, setReady } = setup();
	setReady();
	const signal = new AbortController().signal;
	await expect(auth.signInWithPasskey!({ signal })).resolves.toEqual({
		...user,
		sessionExpiresAt: Date.UTC(2099, 0, 1),
	});
	expect(get).toHaveBeenCalledOnce();
	expect(create).not.toHaveBeenCalled();
	expect(getPlaygroundSignIn()).toBeNull();
	await auth.completeSignIn({ expectedIdentity: user, expectedNetwork: "localnet", signal });
	expect(get).toHaveBeenCalledTimes(2);
	expect(
		get.mock.calls.map(([options]) => (options as CredentialRequestOptions).publicKey!.challenge),
	).toEqual(["sign-in", "approve-connection"]);
	expect(getPlaygroundSignIn()).toBe("email");
});

it("resumes cancelled initial wallet activation without enrolling another email passkey", async () => {
	const { auth, create, get } = setup();
	const signal = new AbortController().signal;
	await auth.verify({ email: user.email, otp: "123456" });
	get.mockRejectedValueOnce(new DOMException("Cancelled", "NotAllowedError"));
	const error = await auth.createPasskey!({ signal, expectedIdentity: user }).catch(
		(cause: unknown) => cause,
	);
	expect(error).toBeInstanceOf(AccountPasskeyWalletPendingError);
	if (!(error instanceof AccountPasskeyWalletPendingError)) throw error;
	expect(getPlaygroundSignIn()).toBeNull();
	await error.resume({ signal });
	await auth.prepareSignIn!({ signal, expectedIdentity: user });
	auth.completeIdentitySignIn((await auth.getSession())!);
	expect(create).toHaveBeenCalledOnce();
	expect(get).toHaveBeenCalledTimes(2);
	expect(getPlaygroundSignIn()).toBe("email");
});

it("drains committed email enrollment before sign-out without opening a wallet prompt", async () => {
	const { auth, create, get, fetcher } = setup();
	await auth.verify({ email: user.email, otp: "123456" });
	let finish!: () => void;
	const committed = new Promise<void>((resolve) => {
		finish = resolve;
	});
	const original = fetcher.getMockImplementation()!;
	fetcher.mockImplementation(async (url, init) => {
		if (url.endsWith("/registration-verify")) await committed;
		return original(url, init);
	});
	const enrollment = auth.createPasskey!({
		signal: new AbortController().signal,
		expectedIdentity: user,
	});
	const rejected = expect(enrollment).rejects.toThrow();
	await vi.waitFor(() =>
		expect(fetcher.mock.calls.some(([url]) => url.endsWith("/registration-verify"))).toBe(true),
	);
	const signOut = auth.signOut();
	expect(fetcher.mock.calls.some(([url]) => url.endsWith("/sign-out"))).toBe(false);
	finish();
	await rejected;
	await signOut;
	expect(create).toHaveBeenCalledOnce();
	expect(get).not.toHaveBeenCalled();
	expect(getPlaygroundSignIn()).toBeNull();
	expect(fetcher.mock.calls.slice(-2).map(([url]) => url)).toEqual([
		"/api/v1/account/sign-out",
		"/api/v1/account/session",
	]);
});

it("retains the enrolled key through failed cookie confirmation and recovery", async () => {
	const { auth, create, get, fetcher } = setup();
	const signal = new AbortController().signal;
	await auth.verify({ email: user.email, otp: "123456" });
	const original = fetcher.getMockImplementation()!;
	let committed = false;
	let failConfirmation = true;
	fetcher.mockImplementation(async (url, init) => {
		if (url.endsWith("/registration-verify")) committed = true;
		if (committed && failConfirmation && url.endsWith("/session"))
			return Response.json({ expiresAt: null, user: null });
		return original(url, init);
	});
	const error = await auth.createPasskey!({ signal, expectedIdentity: user }).catch(
		(cause: unknown) => cause,
	);
	expect(error).toBeInstanceOf(AccountPasskeyWalletPendingError);
	if (!(error instanceof AccountPasskeyWalletPendingError)) throw error;
	failConfirmation = false;
	await expect(error.resume({ signal })).resolves.toEqual({
		...user,
		sessionExpiresAt: Date.UTC(2099, 0, 1),
	});
	expect(get).toHaveBeenCalledOnce();
	await auth.prepareSignIn!({ signal, expectedIdentity: user });
	await auth.completeSignIn({ expectedIdentity: user, expectedNetwork: "localnet", signal });
	expect(create).toHaveBeenCalledOnce();
	expect(get).toHaveBeenCalledTimes(2);
});

it("prepares an existing email wallet without another native prompt", async () => {
	const { auth, create, get, fetcher, setReady } = setup();
	setReady();
	const signal = new AbortController().signal;
	await auth.verify({ email: user.email, otp: "123456" });
	await auth.prepareSignIn!({ signal, expectedIdentity: user });
	auth.completeIdentitySignIn((await auth.getSession())!);
	expect(create).not.toHaveBeenCalled();
	expect(get).not.toHaveBeenCalled();
	expect(fetcher.mock.calls.some(([url]) => url.endsWith("/wallet/connect-options"))).toBe(false);
	expect(getPlaygroundSignIn()).toBe("email");
});

it("activates an existing email passkey's missing wallet without creating another key", async () => {
	const { auth, create, get, fetcher } = setup();
	const original = fetcher.getMockImplementation()!;
	fetcher.mockImplementation((url, init) =>
		url.endsWith("/passkeys")
			? Promise.resolve(
					Response.json([
						{
							id: binding.passkeyId,
							credentialId: binding.credentialId,
							algorithm: PasskeyWalletAlgorithm.Es256,
						},
					]),
				)
			: original(url, init),
	);
	const signal = new AbortController().signal;
	await auth.verify({ email: user.email, otp: "123456" });
	await auth.prepareSignIn!({ signal, expectedIdentity: user });
	auth.completeIdentitySignIn((await auth.getSession())!);
	expect(create).not.toHaveBeenCalled();
	expect(get).toHaveBeenCalledOnce();
	expect(fetcher.mock.calls.some(([url]) => url.endsWith("/wallet/connect"))).toBe(true);
	expect(getPlaygroundSignIn()).toBe("email");
});

it("does not restore email completion while initial wallet activation is pending", async () => {
	const { auth, create, fetcher } = setup();
	const original = fetcher.getMockImplementation()!;
	let release!: () => void;
	const pending = new Promise<void>((resolve) => {
		release = resolve;
	});
	fetcher.mockImplementation(async (url, init) => {
		if (url.endsWith("/wallet/connect")) await pending;
		return original(url, init);
	});
	const signal = new AbortController().signal;
	await auth.verify({ email: user.email, otp: "123456" });
	const enrollment = auth.createPasskey!({ signal, expectedIdentity: user });
	await vi.waitFor(() =>
		expect(fetcher.mock.calls.some(([url]) => url.endsWith("/wallet/connect"))).toBe(true),
	);
	await expect(auth.restoreSignIn({ expectedNetwork: "localnet", signal })).resolves.toBe(false);
	expect(getPlaygroundSignIn()).toBeNull();
	release();
	await enrollment;
	await auth.prepareSignIn!({ signal, expectedIdentity: user });
	auth.completeIdentitySignIn((await auth.getSession())!);
	expect(create).toHaveBeenCalledOnce();
	expect(getPlaygroundSignIn()).toBe("email");
});
