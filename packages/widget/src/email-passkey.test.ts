type TestFetch = (url: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	AccountPasskeyWalletPendingError,
	createEmailAccountPasskey,
	finishAccountPasskeyWallet,
	registerEmailAccountPasskey,
} from "./email-passkey";
import {
	AccountWalletSetupTimeoutError,
	withAccountWalletSetupTimeout,
} from "./account-wallet-setup";
import { rememberAccountPasskey } from "./account-passkey-hint";

vi.mock("./account-passkey-hint", () => ({ rememberAccountPasskey: vi.fn() }));

const wallet = vi.hoisted(() => ({ getWallet: vi.fn(), connect: vi.fn() }));
vi.mock("./account-wallet", () => ({ createAccountWalletService: () => wallet }));
const sessionExpiresAt = 4_000_000_000_000;
const user = { id: "account", email: "person@example.test", name: "Person" };
const options = {
	challenge: "challenge",
	rp: { id: "example.test", name: "Account" },
	user: { id: btoa(user.id), name: user.email, displayName: user.name },
	pubKeyCredParams: [{ type: "public-key", alg: -7 }],
};
const attestation = {
	id: "exact-new-credential",
	type: "public-key",
	response: { attestationObject: "signed" },
};
class BrowserCredential {
	static parseCreationOptionsFromJSON = vi.fn((value) => value);
	toJSON() {
		return attestation;
	}
}
const create = vi.fn();
const get = vi.fn();
let currentUser: typeof user | null;
let verified: unknown;
let enrollmentOptions: unknown;
let verifyAction: (() => void) | undefined;
function fetcher() {
	return vi.fn<TestFetch>(async (url) => {
		if (String(url).endsWith("/session"))
			return Response.json({ expiresAt: sessionExpiresAt, user: currentUser });
		if (String(url).includes("registration-options")) return Response.json(enrollmentOptions);
		if (String(url).endsWith("registration-verify")) {
			verifyAction?.();
			return Response.json(verified);
		}
		throw new Error(`Unexpected request ${url}`);
	});
}
beforeEach(() => {
	vi.resetAllMocks();
	currentUser = user;
	verified = { verified: true };
	enrollmentOptions = options;
	verifyAction = undefined;
	vi.stubGlobal("isSecureContext", true);
	vi.stubGlobal("PublicKeyCredential", BrowserCredential);
	vi.stubGlobal("navigator", { credentials: { create, get } });
	create.mockResolvedValue(new BrowserCredential());
	BrowserCredential.parseCreationOptionsFromJSON.mockImplementation((value) => value);
	wallet.getWallet.mockResolvedValue(null);
	wallet.connect.mockResolvedValue({ credentialId: attestation.id });
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it("registers the verified email account key for review without wallet work or assertion", async () => {
	const fetch = fetcher();
	const signal = new AbortController().signal;
	await expect(
		registerEmailAccountPasskey({ signal, expectedIdentity: user }, fetch),
	).resolves.toEqual({ user: { ...user, sessionExpiresAt }, credentialId: attestation.id });
	expect(create).toHaveBeenCalledExactlyOnceWith({
		publicKey: { ...options, extensions: { prf: {} } },
		signal,
	});
	expect(rememberAccountPasskey).toHaveBeenCalledOnce();
	expect(fetch.mock.calls.map(([url]) => url)).toEqual([
		"/api/v1/account/session",
		"/api/v1/account/passkey/registration-options",
		"/api/v1/account/session",
		"/api/v1/account/session",
		"/api/v1/account/passkey/registration-verify",
		"/api/v1/account/session",
	]);
	expect(fetch.mock.calls.at(-1)?.[1]).toMatchObject({
		credentials: "include",
		cache: "no-store",
		method: "GET",
		signal,
	});
	expect(wallet.getWallet).not.toHaveBeenCalled();
	expect(wallet.connect).not.toHaveBeenCalled();
	expect(get).not.toHaveBeenCalled();
});

it("enables PRF without evaluating a secret and preserves other registration extensions", async () => {
	enrollmentOptions = {
		...options,
		extensions: { credProps: true, prf: { eval: { first: "server-supplied-input" } } },
	};
	const fetch = fetcher();
	const signal = new AbortController().signal;
	await registerEmailAccountPasskey({ signal, expectedIdentity: user }, fetch);
	expect(create).toHaveBeenCalledExactlyOnceWith({
		publicKey: { ...options, extensions: { credProps: true, prf: {} } },
		signal,
	});
	const commit = fetch.mock.calls.find(([url]) => String(url).endsWith("registration-verify"));
	expect(JSON.parse(String(commit?.[1]?.body)).response).toEqual(attestation);
});

it.each([null, { ...user, id: "other-account" }])(
	"retains the exact registration after a changed post-commit account %j",
	async (changedUser) => {
		verifyAction = () => {
			currentUser = changedUser;
		};
		const fetch = fetcher();
		const error = await registerEmailAccountPasskey(
			{ signal: new AbortController().signal, expectedIdentity: user },
			fetch,
		).catch((cause) => cause);
		expect(error).toBeInstanceOf(AccountPasskeyWalletPendingError);
		expect(error.credentialId).toBe(attestation.id);
		expect(error.expectedIdentity).toEqual({ ...user, sessionExpiresAt });
		const retry = await error
			.resume({ signal: new AbortController().signal })
			.catch((cause: unknown) => cause);
		expect(retry).toBeInstanceOf(AccountPasskeyWalletPendingError);
		expect(retry.credentialId).toBe(attestation.id);
		expect(retry.expectedIdentity).toEqual({ ...user, sessionExpiresAt });
		currentUser = user;
		const requestsBeforeResume = fetch.mock.calls.length;
		await expect(retry.resume({ signal: new AbortController().signal })).resolves.toEqual({
			...user,
			sessionExpiresAt,
		});
		expect(fetch.mock.calls.slice(requestsBeforeResume).map(([url]) => url)).toEqual([
			"/api/v1/account/session",
		]);
		expect(create).toHaveBeenCalledOnce();
		expect(
			fetch.mock.calls.filter(([url]) => String(url).endsWith("registration-verify")),
		).toHaveLength(1);
		expect(wallet.getWallet).not.toHaveBeenCalled();
		expect(wallet.connect).not.toHaveBeenCalled();
		expect(get).not.toHaveBeenCalled();
	},
);

it.each(["registration-verify", "session"])(
	"retains email enrollment when cancelled during %s and resumes confirmation only",
	async (pendingPath) => {
		const controller = new AbortController();
		let finish!: (response: Response) => void;
		const fetch = fetcher();
		let committed = false;
		verifyAction = () => {
			committed = true;
		};
		const originalFetch = fetch.getMockImplementation()!;
		fetch.mockImplementation((url, init) =>
			String(url).endsWith(pendingPath) && (pendingPath === "registration-verify" || committed)
				? new Promise((resolve) => {
						finish = resolve;
					})
				: originalFetch(url, init),
		);
		const result = registerEmailAccountPasskey({ signal: controller.signal }, fetch).catch(
			(cause) => cause,
		);
		await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
		controller.abort();
		finish(
			Response.json(
				pendingPath === "registration-verify"
					? { verified: true }
					: { expiresAt: sessionExpiresAt, user },
			),
		);
		const error = await result;
		fetch.mockImplementation(originalFetch);
		expect(error).toBeInstanceOf(AccountPasskeyWalletPendingError);
		expect(error.credentialId).toBe(attestation.id);
		expect(error.expectedIdentity).toEqual({ ...user, sessionExpiresAt });
		expect(
			fetch.mock.calls.find(([url]) => String(url).endsWith("registration-verify"))?.[1],
		).not.toHaveProperty("signal");
		await expect(error.resume({ signal: new AbortController().signal })).resolves.toEqual({
			...user,
			sessionExpiresAt,
		});
		expect(create).toHaveBeenCalledOnce();
		expect(
			fetch.mock.calls.filter(([url]) => String(url).endsWith("registration-verify")),
		).toHaveLength(1);
		expect(wallet.getWallet).not.toHaveBeenCalled();
		expect(wallet.connect).not.toHaveBeenCalled();
		expect(get).not.toHaveBeenCalled();
	},
);

it("retains email confirmation recovery when the post-commit session read fails", async () => {
	const cause = new Error("Session unavailable");
	const fetch = fetcher();
	verifyAction = () => {
		fetch.mockRejectedValueOnce(cause);
	};
	const error = await registerEmailAccountPasskey(
		{ signal: new AbortController().signal },
		fetch,
	).catch((failure) => failure);
	expect(error).toBeInstanceOf(AccountPasskeyWalletPendingError);
	expect(error.cause).toBe(cause);
	const cancelledRetry = new AbortController();
	cancelledRetry.abort();
	const requestCount = fetch.mock.calls.length;
	await expect(error.resume({ signal: cancelledRetry.signal })).rejects.toBeInstanceOf(
		AccountPasskeyWalletPendingError,
	);
	expect(fetch).toHaveBeenCalledTimes(requestCount);
	await expect(error.resume({ signal: new AbortController().signal })).resolves.toEqual({
		...user,
		sessionExpiresAt,
	});
	expect(create).toHaveBeenCalledOnce();
	expect(
		fetch.mock.calls.filter(([url]) => String(url).endsWith("registration-verify")),
	).toHaveLength(1);
	expect(wallet.getWallet).not.toHaveBeenCalled();
	expect(wallet.connect).not.toHaveBeenCalled();
	expect(get).not.toHaveBeenCalled();
});

it("does not enroll an email key when native creation is cancelled", async () => {
	create.mockRejectedValueOnce(new DOMException("cancelled", "NotAllowedError"));
	const fetch = fetcher();
	await expect(
		registerEmailAccountPasskey({ signal: new AbortController().signal }, fetch),
	).rejects.toThrow("cancelled");
	expect(fetch.mock.calls.some(([url]) => String(url).endsWith("registration-verify"))).toBe(false);
	expect(wallet.getWallet).not.toHaveBeenCalled();
	expect(wallet.connect).not.toHaveBeenCalled();
	expect(get).not.toHaveBeenCalled();
});

it("enrolls with the server device options before opening the exact same key's wallet", async () => {
	const fetch = fetcher();
	const signal = new AbortController().signal;
	await expect(
		createEmailAccountPasskey({ signal, expectedIdentity: user }, fetch),
	).resolves.toBeUndefined();
	expect(rememberAccountPasskey).toHaveBeenCalledOnce();
	expect(create).toHaveBeenCalledExactlyOnceWith({
		publicKey: { ...options, extensions: { prf: {} } },
		signal,
	});
	const commit = fetch.mock.calls.find(([url]) => String(url).endsWith("registration-verify"));
	expect(commit?.[1]).toMatchObject({
		credentials: "include",
		method: "POST",
		body: JSON.stringify({ response: attestation }),
	});
	expect(commit?.[1]).not.toHaveProperty("signal");
	expect(wallet.connect).toHaveBeenCalledExactlyOnceWith({
		expectedIdentity: { ...user, sessionExpiresAt },
		credentialId: attestation.id,
		signal: wallet.getWallet.mock.calls[0]![0].signal,
	});
	expect(wallet.connect.mock.invocationCallOrder[0]).toBeGreaterThan(
		create.mock.invocationCallOrder[0]!,
	);
});

it.each(["failure", "cancellation", "pending"])(
	"resumes %s with the persisted key without creating another credential",
	async (failure) => {
		const cause =
			failure === "cancellation"
				? new DOMException("Cancelled", "NotAllowedError")
				: new Error(failure);
		wallet.connect.mockRejectedValueOnce(cause);
		const fetch = fetcher();
		const error = await createEmailAccountPasskey(
			{ signal: new AbortController().signal },
			fetch,
		).catch((rejection) => rejection);
		expect(error).toBeInstanceOf(AccountPasskeyWalletPendingError);
		expect(rememberAccountPasskey).toHaveBeenCalledOnce();
		expect(error.credentialId).toBe(attestation.id);
		expect(error.cause).toBe(cause);
		expect(error.message).toContain("passkey was created");
		const signal = new AbortController().signal;
		await expect(error.resume({ signal })).resolves.toEqual({ ...user, sessionExpiresAt });
		expect(wallet.connect).toHaveBeenLastCalledWith({
			expectedIdentity: { ...user, sessionExpiresAt },
			credentialId: attestation.id,
			signal: wallet.getWallet.mock.calls.at(-1)![0].signal,
		});
		expect(create).toHaveBeenCalledOnce();
		expect(
			fetch.mock.calls.filter(([url]) => String(url).endsWith("registration-verify")),
		).toHaveLength(1);
	},
);

it("adds a secondary passkey without replacing or asserting the immutable ready root", async () => {
	wallet.getWallet.mockResolvedValue({ credentialId: "original-root" });
	await createEmailAccountPasskey({ signal: new AbortController().signal }, fetcher());
	expect(create).toHaveBeenCalledOnce();
	expect(wallet.connect).not.toHaveBeenCalled();
});

it.each(["session", "wallet-read", "connect"])(
	"times out Finish wallet setup during %s and retains same-key recovery",
	async (stage) => {
		vi.useFakeTimers();
		const fetch = fetcher();
		const original = fetch.getMockImplementation()!;
		let hangingSignal: AbortSignal | undefined;
		let finishLate!: (value: unknown) => void;
		const hang = (signal: AbortSignal) => {
			hangingSignal = signal;
			return new Promise((resolve) => {
				finishLate = resolve;
			});
		};
		if (stage === "session")
			fetch.mockImplementation((_, init) => hang(init!.signal as AbortSignal) as Promise<Response>);
		else if (stage === "wallet-read")
			wallet.getWallet.mockImplementation(({ signal }) => hang(signal));
		else wallet.connect.mockImplementation(({ signal }) => hang(signal));
		const attempt = finishAccountPasskeyWallet(
			{ options, credentialId: attestation.id, expectedIdentity: user },
			new AbortController().signal,
			fetch,
		).catch((cause) => cause);
		await vi.advanceTimersByTimeAsync(30_000);
		const error = await attempt;
		expect(error).toBeInstanceOf(AccountPasskeyWalletPendingError);
		expect(error.message).toContain("setup timed out. Try again with the same passkey");
		expect(error.credentialId).toBe(attestation.id);
		expect(error.expectedIdentity).toEqual(user);
		expect(hangingSignal?.aborted).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
		const calls = wallet.connect.mock.calls.length;
		finishLate(stage === "session" ? Response.json({ expiresAt: sessionExpiresAt, user }) : null);
		await vi.advanceTimersByTimeAsync(0);
		expect(wallet.connect).toHaveBeenCalledTimes(calls);
		fetch.mockImplementation(original);
		wallet.getWallet.mockResolvedValue(null);
		wallet.connect.mockResolvedValue({ credentialId: attestation.id });
		await expect(error.resume({ signal: new AbortController().signal })).resolves.toEqual({
			...user,
			sessionExpiresAt,
		});
		expect(wallet.connect).toHaveBeenLastCalledWith(
			expect.objectContaining({
				credentialId: attestation.id,
				expectedIdentity: { ...user, sessionExpiresAt },
			}),
		);
		expect(fetch.mock.calls.every(([url]) => String(url).endsWith("/session"))).toBe(true);
		expect(create).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	},
);

it("shares one deadline between Finish wallet setup reads and nested connect", async () => {
	vi.useFakeTimers();
	wallet.getWallet.mockImplementation(
		() =>
			new Promise((resolve) => {
				setTimeout(() => resolve(null), 20_000);
			}),
	);
	wallet.connect.mockImplementation(({ signal }) =>
		withAccountWalletSetupTimeout(signal, async () => new Promise(() => {})),
	);
	const attempt = finishAccountPasskeyWallet(
		{ options, credentialId: attestation.id, expectedIdentity: user },
		new AbortController().signal,
		fetcher(),
	).catch((cause) => cause);
	await vi.advanceTimersByTimeAsync(20_000);
	expect(wallet.connect).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(1);
	await vi.advanceTimersByTimeAsync(10_000);
	const error = await attempt;
	expect(error).toBeInstanceOf(AccountPasskeyWalletPendingError);
	expect(error.message).toContain("setup timed out");
	expect(vi.getTimerCount()).toBe(0);
});

it("retains the caller cancellation reason in Finish wallet setup recovery", async () => {
	vi.useFakeTimers();
	const controller = new AbortController();
	const cause = new Error("Caller cancelled setup");
	const fetch = fetcher().mockReturnValue(new Promise(() => {}));
	const attempt = finishAccountPasskeyWallet(
		{ options, credentialId: attestation.id, expectedIdentity: user },
		controller.signal,
		fetch,
	).catch((error) => error);
	controller.abort(cause);
	const error = await attempt;
	expect(error).toBeInstanceOf(AccountPasskeyWalletPendingError);
	expect(error.cause).toBe(cause);
	expect(error.credentialId).toBe(attestation.id);
	expect(vi.getTimerCount()).toBe(0);
});

it("preserves the timeout message and recovery through an application error wrapper", async () => {
	const resume = vi.fn(async () => user);
	const timeout = new AccountWalletSetupTimeoutError();
	const inner = new AccountPasskeyWalletPendingError(attestation.id, user, resume, timeout);
	const outer = new AccountPasskeyWalletPendingError(
		attestation.id,
		user,
		(input) => inner.resume(input),
		inner,
	);
	expect(outer.message).toBe(timeout.message);
	expect(outer.credentialId).toBe(attestation.id);
	await expect(outer.resume({ signal: new AbortController().signal })).resolves.toEqual(user);
	expect(resume).toHaveBeenCalledOnce();
});

it("keeps recovery bound to the original identity after enrollment and across retries", async () => {
	verifyAction = () => {
		currentUser = { ...user, id: "another-account" };
	};
	const error = await createEmailAccountPasskey(
		{ signal: new AbortController().signal },
		fetcher(),
	).catch((rejection) => rejection);
	expect(error).toBeInstanceOf(AccountPasskeyWalletPendingError);
	await expect(error.resume({ signal: new AbortController().signal })).rejects.toBeInstanceOf(
		AccountPasskeyWalletPendingError,
	);
	expect(wallet.getWallet).not.toHaveBeenCalled();
	expect(wallet.connect).not.toHaveBeenCalled();
	currentUser = user;
	await expect(error.resume({ signal: new AbortController().signal })).resolves.toEqual({
		...user,
		sessionExpiresAt,
	});
	expect(create).toHaveBeenCalledOnce();
});

it("retains recovery if cancellation arrives after verified enrollment", async () => {
	const controller = new AbortController();
	verifyAction = () => controller.abort();
	const error = await createEmailAccountPasskey({ signal: controller.signal }, fetcher()).catch(
		(rejection) => rejection,
	);
	expect(rememberAccountPasskey).not.toHaveBeenCalled();
	expect(error).toBeInstanceOf(AccountPasskeyWalletPendingError);
	await error.resume({ signal: new AbortController().signal });
	expect(create).toHaveBeenCalledOnce();
});

it.each([null, {}, { verified: false }, { verified: "true" }])(
	"never starts wallet setup for unconfirmed enrollment %j",
	async (value) => {
		verified = value;
		await expect(
			createEmailAccountPasskey({ signal: new AbortController().signal }, fetcher()),
		).rejects.toThrow("did not confirm");
		expect(wallet.connect).not.toHaveBeenCalled();
		expect(rememberAccountPasskey).not.toHaveBeenCalled();
	},
);

it.each(["NotAllowedError", "AbortError", "InvalidStateError"])(
	"does not submit a cancelled/excluded native ceremony %s",
	async (name) => {
		create.mockRejectedValueOnce(new DOMException("cancelled", name));
		const fetch = fetcher();
		await expect(
			createEmailAccountPasskey({ signal: new AbortController().signal }, fetch),
		).rejects.toThrow();
		expect(fetch.mock.calls.some(([url]) => String(url).endsWith("registration-verify"))).toBe(
			false,
		);
		expect(wallet.connect).not.toHaveBeenCalled();
		expect(rememberAccountPasskey).not.toHaveBeenCalled();
	},
);

it("stops before native creation when the cookie identity changes while loading options", async () => {
	const fetch = fetcher();
	fetch
		.mockImplementationOnce(async () => Response.json({ expiresAt: sessionExpiresAt, user }))
		.mockImplementationOnce(async () => {
			currentUser = { ...user, id: "other" };
			return Response.json(options);
		});
	await expect(
		createEmailAccountPasskey(
			{ signal: new AbortController().signal, expectedIdentity: user },
			fetch,
		),
	).rejects.toThrow("account changed");
	expect(create).not.toHaveBeenCalled();
	expect(rememberAccountPasskey).not.toHaveBeenCalled();
});

it.each([null, [], "invalid"])(
	"rejects invalid options %j before creating a key",
	async (value) => {
		enrollmentOptions = value;
		await expect(
			createEmailAccountPasskey({ signal: new AbortController().signal }, fetcher()),
		).rejects.toThrow("invalid passkey options");
		expect(create).not.toHaveBeenCalled();
		expect(rememberAccountPasskey).not.toHaveBeenCalled();
	},
);

it("passes explicit phone selection through while keeping server ceremony parameters", async () => {
	const fetch = fetcher();
	const signal = new AbortController().signal;
	await createEmailAccountPasskey({ signal, authenticator: "hybrid" }, fetch);
	expect(
		fetch.mock.calls.some(([url]) =>
			String(url).endsWith("registration-options?authenticator=hybrid"),
		),
	).toBe(true);
	expect(create).toHaveBeenCalledWith({
		publicKey: { ...options, extensions: { prf: {} } },
		signal,
	});
});

it("checks a pending on-chain setup again without creating or replacing the saved root", async () => {
	wallet.getWallet
		.mockRejectedValueOnce(new Error("Wallet is pending"))
		.mockResolvedValueOnce({ credentialId: attestation.id });
	const error = await createEmailAccountPasskey(
		{ signal: new AbortController().signal },
		fetcher(),
	).catch((rejection) => rejection);
	expect(error).toBeInstanceOf(AccountPasskeyWalletPendingError);
	await expect(error.resume({ signal: new AbortController().signal })).resolves.toEqual({
		...user,
		sessionExpiresAt,
	});
	expect(create).toHaveBeenCalledOnce();
	expect(wallet.connect).not.toHaveBeenCalled();
});
