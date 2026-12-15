type TestFetch = (url: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPasskeyAccount, registerPasskeyAccount } from "./passkey-account";
import { AccountPasskeyWalletPendingError } from "./email-passkey";
import { isVegakeyEmailUser, sameVegakeyAccount } from "./account-identity";
const wallet = vi.hoisted(() => ({ getWallet: vi.fn(), connect: vi.fn() }));
vi.mock("./account-wallet", () => ({ createAccountWalletService: () => wallet }));
const sessionExpiresAt = 4_000_000_000_000;
const user = { id: "new-account", email: null, name: "Your account" };
const options = {
	challenge: "challenge",
	user: { id: btoa(user.id), name: "Your account" },
	rp: { id: "example.test" },
};
const create = vi.fn();
class BrowserCredential {
	static parseCreationOptionsFromJSON = vi.fn((value) => value);
	toJSON() {
		return { id: "new-device-key", type: "public-key", response: { attestationObject: "signed" } };
	}
}
let currentUser: unknown;
let creationOptions: unknown;
function replies() {
	return vi.fn<TestFetch>(async (url) => {
		if (String(url).endsWith("signup-options")) return Response.json(creationOptions);
		if (String(url).endsWith("signup-verify")) return Response.json({ verified: true });
		if (String(url).endsWith("session"))
			return Response.json({ expiresAt: sessionExpiresAt, user: currentUser });
		throw new Error(`Unexpected request ${url}`);
	});
}
beforeEach(() => {
	vi.resetAllMocks();
	currentUser = user;
	creationOptions = options;
	vi.stubGlobal("isSecureContext", true);
	vi.stubGlobal("PublicKeyCredential", BrowserCredential);
	vi.stubGlobal("navigator", { credentials: { create } });
	create.mockResolvedValue(new BrowserCredential());
	BrowserCredential.parseCreationOptionsFromJSON.mockImplementation((value) => value);
	wallet.getWallet.mockResolvedValue(null);
	wallet.connect.mockResolvedValue({ credentialId: "new-device-key" });
});
afterEach(() => vi.unstubAllGlobals());

it("registers a confirmed identity for connection review without a wallet assertion", async () => {
	const fetcher = replies();
	await expect(
		registerPasskeyAccount({ signal: new AbortController().signal }, fetcher),
	).resolves.toEqual({ user: { ...user, sessionExpiresAt }, credentialId: "new-device-key" });
	expect(create).toHaveBeenCalledOnce();
	expect(wallet.getWallet).not.toHaveBeenCalled();
	expect(wallet.connect).not.toHaveBeenCalled();
});

it.each([null, { ...user, id: "another" }, { ...user, email: "invented@test.dev" }])(
	"rejects a changed registration cookie before connection review %j",
	async (confirmed) => {
		currentUser = confirmed;
		await expect(
			registerPasskeyAccount({ signal: new AbortController().signal }, replies()),
		).rejects.toBeInstanceOf(AccountPasskeyWalletPendingError);
		expect(wallet.connect).not.toHaveBeenCalled();
	},
);

it("resumes registration confirmation without enrolling or activating again", async () => {
	const fetcher = replies();
	currentUser = null;
	const error = await registerPasskeyAccount(
		{ signal: new AbortController().signal },
		fetcher,
	).catch((cause) => cause);
	expect(error).toBeInstanceOf(AccountPasskeyWalletPendingError);
	currentUser = user;
	await expect(error.resume({ signal: new AbortController().signal })).resolves.toEqual({
		...user,
		sessionExpiresAt,
	});
	expect(create).toHaveBeenCalledOnce();
	expect(wallet.connect).not.toHaveBeenCalled();
});

it("confirms the signup handle and cookie before opening the newly enrolled key wallet", async () => {
	const fetcher = replies();
	const signal = new AbortController().signal;
	await expect(createPasskeyAccount({ signal }, fetcher)).resolves.toEqual({
		...user,
		sessionExpiresAt,
	});
	expect(create).toHaveBeenCalledExactlyOnceWith({
		publicKey: { ...options, extensions: { prf: {} } },
		signal,
	});
	expect(wallet.connect).toHaveBeenCalledExactlyOnceWith({
		expectedIdentity: { ...user, sessionExpiresAt },
		credentialId: "new-device-key",
		signal: wallet.getWallet.mock.calls[0]![0].signal,
	});
	const commit = fetcher.mock.calls.find(([url]) => String(url).endsWith("signup-verify"));
	expect(commit?.[1]).not.toHaveProperty("signal");
});

it.each([null, { ...user, id: "another" }, { ...user, email: "invented@test.dev" }])(
	"never opens a wallet for a mismatched signup cookie %j",
	async (confirmed) => {
		currentUser = confirmed;
		const error = await createPasskeyAccount(
			{ signal: new AbortController().signal },
			replies(),
		).catch((rejection) => rejection);
		expect(error).toBeInstanceOf(AccountPasskeyWalletPendingError);
		expect(wallet.getWallet).not.toHaveBeenCalled();
		expect(wallet.connect).not.toHaveBeenCalled();
	},
);

it("resumes the same signup key after wallet failure without creating a second account", async () => {
	wallet.connect.mockRejectedValueOnce(new Error("RPC unavailable"));
	const fetcher = replies();
	const error = await createPasskeyAccount({ signal: new AbortController().signal }, fetcher).catch(
		(rejection) => rejection,
	);
	expect(error).toBeInstanceOf(AccountPasskeyWalletPendingError);
	const signal = new AbortController().signal;
	await expect(error.resume({ signal })).resolves.toEqual({ ...user, sessionExpiresAt });
	expect(create).toHaveBeenCalledOnce();
	expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith("signup-verify"))).toHaveLength(
		1,
	);
	expect(wallet.connect).toHaveBeenLastCalledWith({
		expectedIdentity: { ...user, sessionExpiresAt },
		credentialId: "new-device-key",
		signal: wallet.getWallet.mock.calls.at(-1)![0].signal,
	});
});

it("validates the signup account handle before creating a key or opening a wallet", async () => {
	creationOptions = { ...options, user: { ...options.user, id: "%%%" } };
	await expect(
		createPasskeyAccount({ signal: new AbortController().signal }, replies()),
	).rejects.toThrow("invalid account handle");
	expect(create).not.toHaveBeenCalled();
	expect(wallet.connect).not.toHaveBeenCalled();
});

it("does not enroll or open a wallet after native cancellation", async () => {
	create.mockRejectedValueOnce(new DOMException("cancelled", "NotAllowedError"));
	const fetcher = replies();
	await expect(
		createPasskeyAccount({ signal: new AbortController().signal }, fetcher),
	).rejects.toThrow("cancelled");
	expect(fetcher).toHaveBeenCalledTimes(1);
	expect(wallet.connect).not.toHaveBeenCalled();
});

it.each([createPasskeyAccount, registerPasskeyAccount])(
	"drains verified signup after cancellation and retains same-key recovery (%#)",
	async (signup) => {
		const controller = new AbortController();
		let finish!: (response: Response) => void;
		const fetcher = replies();
		fetcher
			.mockImplementationOnce(async () => Response.json(options))
			.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						finish = resolve;
					}),
			);
		const result = signup({ signal: controller.signal }, fetcher).catch((rejection) => rejection);
		await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
		controller.abort();
		finish(Response.json({ verified: true }));
		const error = await result;
		expect(error).toBeInstanceOf(AccountPasskeyWalletPendingError);
		expect(error.credentialId).toBe("new-device-key");
		expect(error.expectedIdentity).toEqual(user);
		await expect(error.resume({ signal: new AbortController().signal })).resolves.toEqual({
			...user,
			sessionExpiresAt,
		});
		expect(create).toHaveBeenCalledOnce();
		expect(
			fetcher.mock.calls.filter(([url]) => String(url).endsWith("signup-verify")),
		).toHaveLength(1);
		if (signup === registerPasskeyAccount) {
			expect(wallet.getWallet).not.toHaveBeenCalled();
			expect(wallet.connect).not.toHaveBeenCalled();
		}
	},
);

describe("account identity compatibility", () => {
	it("requires stable id for no-email identity and cookie parsers", () => {
		expect(isVegakeyEmailUser(user)).toBe(true);
		expect(isVegakeyEmailUser({ ...user, id: undefined })).toBe(false);
		expect(isVegakeyEmailUser({ email: "person@example.test", name: "Person" })).toBe(true);
		expect(isVegakeyEmailUser({ email: "person@example.test", name: "Person" }, true)).toBe(false);
	});
	it("uses stable ids and falls back to email only for two legacy email objects", () => {
		expect(sameVegakeyAccount(user, { ...user, id: "other" })).toBe(false);
		expect(
			sameVegakeyAccount(
				{ id: "one", email: "a@test.dev", name: "A" },
				{ id: "two", email: "a@test.dev", name: "A" },
			),
		).toBe(false);
		expect(
			sameVegakeyAccount({ email: "A@test.dev", name: "A" }, { email: "a@test.dev", name: "A" }),
		).toBe(true);
	});
});
