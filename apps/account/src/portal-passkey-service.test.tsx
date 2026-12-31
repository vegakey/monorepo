import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPortalPasskeyService } from "./portal-passkey-service";
import { accountNetwork } from "./account-network";

const json = (value: unknown, status = 200) =>
	new Response(
		JSON.stringify(
			value && typeof value === "object" && "user" in value
				? { expiresAt: value.user === null ? null : Date.UTC(2099, 0, 1), ...value }
				: value,
		),
		{ status },
	);
const user = { id: "account-person", email: "person@example.test", name: "Person" };
const readyWallet = (accountId: string, network = "devnet") => ({
	status: "ready",
	wallet: {
		accountId,
		passkeyId: "root-passkey",
		credentialId: "existing-root",
		programAddress: "program",
		walletAddress: "wallet",
		address: "address",
		genesisHash: "genesis",
		network,
		origins: ["https://example.test"],
		rpId: "example.test",
	},
});
const options = { challenge: "challenge", rpId: "example.test" };
const removalOptions = { ...options, allowCredentials: [{ id: "key", type: "public-key" }] };
const removed = {
	status: true,
	revocation: {
		confirmed: true,
		commitment: "finalized",
		programId: "program",
		genesisHash: "genesis",
		walletAddress: "wallet",
		credentialRecord: "record",
		operationId: "operation",
		enrollmentVersion: "version",
		transactionId: "transaction",
	},
};
const assertion = { id: "key", type: "public-key", response: { signature: "signed" } };
class BrowserCredential {
	static parseRequestOptionsFromJSON = vi.fn(() => ({ challenge: new Uint8Array([1]) }));
	static parseCreationOptionsFromJSON = vi.fn(() => ({ challenge: new Uint8Array([2]) }));
	toJSON() {
		return assertion;
	}
}
const get = vi.fn();
const create = vi.fn();
beforeEach(() => {
	vi.stubGlobal("isSecureContext", true);
	vi.stubGlobal("PublicKeyCredential", BrowserCredential);
	vi.stubGlobal("navigator", { credentials: { get, create } });
	get.mockReset().mockResolvedValue(new BrowserCredential());
	create.mockReset().mockResolvedValue(new BrowserCredential());
	BrowserCredential.parseRequestOptionsFromJSON
		.mockReset()
		.mockReturnValue({ challenge: new Uint8Array([1]) });
});
afterEach(() => vi.unstubAllGlobals());

function replies(...values: unknown[]) {
	const fetcher = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
	for (const value of values) fetcher.mockResolvedValueOnce(json(value));
	return fetcher;
}

describe("portal email-account passkeys", () => {
	it.each(["signIn", "signInWithPhone"] as const)(
		"%s requires UV and waits for the cookie session",
		async (method) => {
			let confirm!: (response: Response) => void;
			const fetcher = replies({ user: null }, options, { verified: true }).mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						confirm = resolve;
					}),
			);
			const signal = new AbortController().signal;
			let done = false;
			const result = createPortalPasskeyService(fetcher)[method]!({ signal }).then(() => {
				done = true;
			});
			await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(4));
			expect(done).toBe(false);
			expect(get).toHaveBeenCalledWith({
				publicKey: {
					challenge: new Uint8Array([1]),
					userVerification: "required",
					...(method === "signInWithPhone" ? { hints: ["hybrid"] } : {}),
				},
				signal,
				mediation: "required",
			});
			expect(BrowserCredential.parseRequestOptionsFromJSON).toHaveBeenCalledWith(options);
			expect(fetcher).toHaveBeenNthCalledWith(
				3,
				"/api/v1/account/passkey/authentication-verify",
				expect.objectContaining({
					credentials: "include",
					referrerPolicy: "same-origin",
					method: "POST",
					body: JSON.stringify({ response: assertion }),
				}),
			);
			expect(fetcher.mock.calls[2]?.[1]?.signal).toBeUndefined();
			confirm(json({ user }));
			await result;
			expect(done).toBe(true);
		},
	);

	it.each([null, {}, { email: "", name: "Person" }])(
		"rejects an unconfirmed sign-in session %j",
		async (confirmed) => {
			const fetcher = replies({ user: null }, options, { verified: true }, { user: confirmed });
			await expect(createPortalPasskeyService(fetcher).signIn()).rejects.toThrow(
				"could not be confirmed",
			);
		},
	);

	it.each([{}, { verified: false }, { verified: "true" }])(
		"rejects invalid verification %j",
		async (value) => {
			const fetcher = replies({ user: null }, options, value);
			await expect(createPortalPasskeyService(fetcher).signIn()).rejects.toThrow("did not confirm");
			expect(fetcher).toHaveBeenCalledTimes(3);
		},
	);

	it("rejects invalid options without opening a native prompt", async () => {
		await expect(createPortalPasskeyService(replies({ user: null }, [])).signIn()).rejects.toThrow(
			"invalid passkey options",
		);
		expect(get).not.toHaveBeenCalled();
	});

	it.each(["signIn", "signInWithPhone"] as const)(
		"%s does not verify, create or confirm after browser cancellation",
		async (method) => {
			get.mockRejectedValue(new DOMException("User cancelled", "NotAllowedError"));
			const fetcher = replies({ user: null }, options);
			await expect(createPortalPasskeyService(fetcher)[method]!()).rejects.toThrow(
				"User cancelled",
			);
			expect(fetcher).toHaveBeenCalledTimes(2);
			expect(create).not.toHaveBeenCalled();
		},
	);

	it.each([null, {}])("rejects a missing or invalid browser credential %j", async (credential) => {
		get.mockResolvedValue(credential);
		const fetcher = replies({ user: null }, options);
		await expect(createPortalPasskeyService(fetcher).signIn()).rejects.toThrow("did not complete");
		expect(fetcher).toHaveBeenCalledTimes(2);
	});

	it.each(["signIn", "signInWithPhone"] as const)(
		"%s never posts a credential after cancellation even if the browser resolves late",
		async (method) => {
			const controller = new AbortController();
			get.mockImplementation(async () => {
				controller.abort();
				return new BrowserCredential();
			});
			const fetcher = replies({ user: null }, options);
			await expect(
				createPortalPasskeyService(fetcher)[method]!({ signal: controller.signal }),
			).rejects.toThrow();
			expect(fetcher).toHaveBeenCalledTimes(2);
		},
	);

	it("lists using fresh cookie requests and exact session checks", async () => {
		const keys = [{ id: "key", name: "Device", createdAt: 1700000000000 }];
		const fetcher = replies({ user }, keys, { user });
		await expect(createPortalPasskeyService(fetcher).list()).resolves.toEqual(keys);
		expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
			"/api/v1/account/session",
			"/api/v1/account/passkeys",
			"/api/v1/account/session",
		]);
		for (const [, init] of fetcher.mock.calls) expect(init?.credentials).toBe("include");
		expect(fetcher.mock.calls[1]?.[1]).toMatchObject({ cache: "no-store", method: "GET" });
	});

	it("retains server metadata and unknown history without inventing dates", async () => {
		const keys = [
			{
				id: "known",
				name: "Work passkey",
				createdAt: 1700000000000,
				lastUsedAt: 1700000100000,
				lastVerifiedAt: 1700000200000,
				isMain: true,
				isCurrent: false,
				canManage: true,
				authenticatorName: "iCloud Keychain",
				aaguid: "dd4ec289-e01d-41c9-bb89-70fa845d4bf2",
				deviceType: "multiDevice",
				backedUp: true,
				transports: ["internal", "hybrid"],
			},
			{
				id: "legacy",
				name: "Older passkey",
				createdAt: 1600000000000,
				lastUsedAt: null,
				lastVerifiedAt: null,
				isMain: false,
				isCurrent: true,
				canManage: false,
				authenticatorName: null,
				aaguid: null,
				deviceType: null,
				backedUp: null,
				transports: [],
			},
		];
		await expect(
			createPortalPasskeyService(replies({ user }, keys, { user })).list(),
		).resolves.toEqual(keys);
	});

	it.each([
		{ lastUsedAt: "today" },
		{ lastUsedAt: -1 },
		{ lastUsedAt: 9e15 },
		{ lastVerifiedAt: "today" },
		{ lastVerifiedAt: -1 },
		{ lastVerifiedAt: 9e15 },
		{ isMain: null },
		{ isMain: "true" },
		{ isCurrent: null },
		{ isCurrent: 1 },
		{ canManage: null },
		{ canManage: "false" },
		{ authenticatorName: 42 },
		{ authenticatorName: " " },
		{ aaguid: false },
		{ deviceType: "MacBook" },
		{ backedUp: "yes" },
		{ transports: "internal" },
		{ transports: [42] },
		{ removable: "true" },
		{ removable: null },
		{ removable: 1 },
	])("rejects malformed optional metadata %j", async (metadata) => {
		const keys = [{ id: "key", name: "Device", createdAt: 1700000000000, ...metadata }];
		await expect(createPortalPasskeyService(replies({ user }, keys)).list()).rejects.toThrow(
			"invalid passkey list",
		);
	});

	it.each(["injected", "default"])(
		"registers through the %s transport and confirms the same account",
		async (transport) => {
			const fetcher = replies(
				{ user },
				{ user },
				{ challenge: "registration" },
				{ user },
				{ user },
				{ verified: true },
				{ user },
				readyWallet(user.id, transport === "default" ? accountNetwork : "devnet"),
				{ user },
			);
			if (transport === "default") vi.stubGlobal("fetch", fetcher);
			await expect(
				createPortalPasskeyService(transport === "default" ? undefined : fetcher).create(),
			).resolves.toBeUndefined();
			expect(create).toHaveBeenCalledTimes(1);
			expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
				"/api/v1/account/session",
				"/api/v1/account/session",
				"/api/v1/account/passkey/registration-options",
				"/api/v1/account/session",
				"/api/v1/account/session",
				"/api/v1/account/passkey/registration-verify",
				"/api/v1/account/session",
				`/api/v1/account/wallet?expectedAccountId=${user.id}${transport === "default" ? `&network=${accountNetwork}` : ""}`,
				"/api/v1/account/session",
			]);
		},
	);

	it.each(["list", "create", "remove"] as const)("requires a session before %s", async (method) => {
		const fetcher = replies({ user: null });
		const service = createPortalPasskeyService(fetcher);
		await expect(method === "remove" ? service.remove("key") : service[method]()).rejects.toThrow(
			"Sign in before",
		);
		expect(fetcher).toHaveBeenCalledTimes(1);
	});

	it.each(["list", "create", "remove"] as const)(
		"rejects an exact account mismatch after %s",
		async (method) => {
			const changed = { ...user, id: "different-account" };
			const values =
				method === "create"
					? [{ user }, { challenge: "registration" }, { user }, { user }, { verified: true }]
					: method === "list"
						? [[]]
						: [removalOptions, { user }, { user }, removed];
			const fetcher = replies({ user }, ...values, { user: changed });
			const service = createPortalPasskeyService(fetcher);
			const operation = method === "remove" ? service.remove("key") : service[method]();
			if (method === "create")
				await expect(operation).rejects.toMatchObject({
					name: "AccountPasskeyWalletPendingError",
					cause: expect.objectContaining({ message: expect.stringContaining("account changed") }),
				});
			else await expect(operation).rejects.toThrow("account changed");
		},
	);

	it.each(["list", "create", "remove"] as const)(
		"rejects a switched cookie before %s touches credentials",
		async (method) => {
			const fetcher = replies({ user: { ...user, email: "other@example.test" } });
			const service = createPortalPasskeyService(fetcher);
			const input = { expectedEmail: user.email };
			await expect(
				method === "remove" ? service.remove("key", input) : service[method](input),
			).rejects.toThrow("account changed");
			expect(fetcher).toHaveBeenCalledTimes(1);
			expect(create).not.toHaveBeenCalled();
		},
	);

	it.each([
		{},
		[{ id: "key", name: "Device", createdAt: "yesterday" }],
		[{ id: "key", name: "Device", createdAt: 9e15 }],
	])("rejects invalid passkey lists %j", async (value) => {
		await expect(createPortalPasskeyService(replies({ user }, value)).list()).rejects.toThrow(
			"invalid passkey list",
		);
	});

	it("rejects HTTP errors and static HTML replies", async () => {
		const fetcher = replies({ user: null }).mockResolvedValueOnce(json({}, 503));
		await expect(createPortalPasskeyService(fetcher).signIn()).rejects.toThrow(
			"could not complete",
		);
		fetcher
			.mockResolvedValueOnce(new Response("<html>fallback</html>"))
			.mockResolvedValueOnce(json(options));
		await expect(createPortalPasskeyService(fetcher).signIn()).rejects.toThrow(
			"could not be confirmed",
		);
	});

	it.each([
		[{ code: "PASSKEY_NOT_FOUND" }, "This passkey is not registered to an account"],
		[{ code: "AUTHENTICATION_FAILED" }, "could not be verified"],
		[{ code: "CHALLENGE_NOT_FOUND" }, "could not be verified"],
		[{ error: { code: "passkey_origin_not_allowed" } }, "unavailable on this address"],
	])("explains a rejected sign-in %j", async (body, message) => {
		const fetcher = replies({ user: null }, options).mockResolvedValueOnce(json(body, 401));
		await expect(createPortalPasskeyService(fetcher).signIn()).rejects.toThrow(message);
		expect(fetcher).toHaveBeenCalledTimes(3);
	});
});

describe("portal stable account management", () => {
	const passkeyUser = { id: "passkey-account", email: null, name: "Your account" };
	it("lists, adds and removes credentials for an account without email", async () => {
		const fetcher = replies(
			{ user: passkeyUser },
			[],
			{ user: passkeyUser },
			{ user: passkeyUser },
			{ user: passkeyUser },
			options,
			{ user: passkeyUser },
			{ user: passkeyUser },
			{ verified: true },
			{ user: passkeyUser },
			readyWallet(passkeyUser.id),
			{ user: passkeyUser },
			{ user: passkeyUser },
			removalOptions,
			{ user: passkeyUser },
			{ user: passkeyUser },
			removed,
			{ user: passkeyUser },
		);
		const service = createPortalPasskeyService(fetcher);
		const input = { expectedIdentity: passkeyUser };
		await expect(service.list(input)).resolves.toEqual([]);
		await expect(service.create(input)).resolves.toBeUndefined();
		await expect(service.remove("key", input)).resolves.toBeUndefined();
		expect(create).toHaveBeenCalledOnce();
	});

	it.each(["list", "create", "remove"] as const)(
		"rejects a different account id before %s, even with the same email",
		async (method) => {
			const fetcher = replies({ user: { ...user, id: "other-account" } });
			const service = createPortalPasskeyService(fetcher);
			const input = { expectedIdentity: user };
			await expect(
				method === "remove" ? service.remove("key", input) : service[method](input),
			).rejects.toThrow("account changed");
			expect(fetcher).toHaveBeenCalledOnce();
			expect(create).not.toHaveBeenCalled();
		},
	);

	it.each(["before ceremony", "after ceremony", "after verification"])(
		"rejects an id switch %s without reporting success",
		async (stage) => {
			const changed = { user: { ...passkeyUser, id: "other-account" } };
			const same = { user: passkeyUser };
			const fetcher =
				stage === "before ceremony"
					? replies(same, changed)
					: stage === "after ceremony"
						? replies(same, same, options, same, changed)
						: replies(same, same, options, same, same, { verified: true }, changed);
			const operation = createPortalPasskeyService(fetcher).create({
				expectedIdentity: passkeyUser,
			});
			if (stage === "after verification")
				await expect(operation).rejects.toMatchObject({
					name: "AccountPasskeyWalletPendingError",
					cause: expect.objectContaining({ message: expect.stringContaining("account changed") }),
				});
			else await expect(operation).rejects.toThrow("account changed");
			if (stage === "before ceremony") expect(create).not.toHaveBeenCalled();
			if (stage !== "after verification")
				expect(
					fetcher.mock.calls.some(([url]) => String(url).endsWith("registration-verify")),
				).toBe(false);
		},
	);

	it("does not open native creation when the cookie changes while options load", async () => {
		let cookieUser = passkeyUser;
		let finishOptions!: (response: Response) => void;
		const fetcher = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
			(url) => {
				if (url === "/api/v1/account/passkey/registration-options")
					return new Promise((resolve) => {
						finishOptions = resolve;
					});
				if (url === "/api/v1/account/session") return Promise.resolve(json({ user: cookieUser }));
				throw new Error(`Unexpected request: ${String(url)}`);
			},
		);
		const result = createPortalPasskeyService(fetcher).create({ expectedIdentity: passkeyUser });
		await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
		expect(create).not.toHaveBeenCalled();
		cookieUser = { ...passkeyUser, id: "other-account" };
		finishOptions(json(options));
		await expect(result).rejects.toThrow("account changed");
		expect(create).not.toHaveBeenCalled();
		expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
			"/api/v1/account/session",
			"/api/v1/account/session",
			"/api/v1/account/passkey/registration-options",
			"/api/v1/account/session",
		]);
	});

	it.each([
		{ email: "legacy@example.test", name: "Legacy" },
		{ id: " ", email: null, name: "Invalid" },
	])("requires a nonempty built-in session id %j", async (invalid) => {
		await expect(createPortalPasskeyService(replies({ user: invalid })).list()).rejects.toThrow(
			"could not be confirmed",
		);
	});

	it.each(["injected", "default"])(
		"returns the confirmed no-email identity from explicit native signup through the %s transport",
		async (transport) => {
			const signupOptions = { ...options, user: { id: btoa(passkeyUser.id) } };
			const fetcher = replies(
				signupOptions,
				{ verified: true },
				{ user: passkeyUser },
				readyWallet(passkeyUser.id, transport === "default" ? accountNetwork : "devnet"),
				{ user: passkeyUser },
			);
			if (transport === "default") vi.stubGlobal("fetch", fetcher);
			await expect(
				createPortalPasskeyService(transport === "default" ? undefined : fetcher).createAccount!(),
			).resolves.toEqual({
				...passkeyUser,
				sessionExpiresAt: Date.UTC(2099, 0, 1),
			});
			expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
				"/api/v1/account/passkey/signup-options",
				"/api/v1/account/passkey/signup-verify",
				"/api/v1/account/session",
				`/api/v1/account/wallet?expectedAccountId=${passkeyUser.id}${transport === "default" ? `&network=${accountNetwork}` : ""}`,
			]);
			expect(create).toHaveBeenCalledOnce();
			expect(get).not.toHaveBeenCalled();
		},
	);
});

describe("portal targeted passkey verification", () => {
	const verified = { verified: true, id: "database-key" };
	function verificationReplies(result: unknown = verified) {
		return replies({ user }, removalOptions, { user }, { user }, result, { user });
	}
	it("requires a signed-in cookie before requesting verification options", async () => {
		const fetcher = replies({ user: null });
		await expect(createPortalPasskeyService(fetcher).verify!("database-key")).rejects.toThrow(
			"Sign in before",
		);
		expect(fetcher).toHaveBeenCalledOnce();
		expect(get).not.toHaveBeenCalled();
	});
	it("verifies a passkey-only account without requiring email", async () => {
		const identity = { ...user, email: null };
		const same = { user: identity };
		const fetcher = replies(same, removalOptions, same, same, verified, same);
		await expect(
			createPortalPasskeyService(fetcher).verify!("database-key", { expectedIdentity: identity }),
		).resolves.toBeUndefined();
	});
	it("verifies the selected credential with required UV in the same cookie account", async () => {
		const fetcher = verificationReplies();
		const signal = new AbortController().signal;
		await expect(
			createPortalPasskeyService(fetcher).verify!("database-key", {
				signal,
				expectedIdentity: user,
				expectedEmail: user.email,
			}),
		).resolves.toBeUndefined();
		expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
			"/api/v1/account/session",
			"/api/v1/account/passkey/verification-options",
			"/api/v1/account/session",
			"/api/v1/account/session",
			"/api/v1/account/passkey/verification-verify",
			"/api/v1/account/session",
		]);
		expect(BrowserCredential.parseRequestOptionsFromJSON).toHaveBeenCalledExactlyOnceWith(
			removalOptions,
		);
		expect(get).toHaveBeenCalledExactlyOnceWith({
			publicKey: { challenge: new Uint8Array([1]), userVerification: "required" },
			signal,
		});
		expect(fetcher.mock.calls[1]?.[1]).toMatchObject({
			method: "POST",
			body: JSON.stringify({ id: "database-key", expectedAccountId: user.id }),
		});
		expect(fetcher.mock.calls[4]?.[1]).toMatchObject({
			method: "POST",
			signal,
			body: JSON.stringify({ id: "database-key", expectedAccountId: user.id, response: assertion }),
		});
		for (const [, init] of fetcher.mock.calls) expect(init?.credentials).toBe("include");
		expect(create).not.toHaveBeenCalled();
	});
	it.each([
		{},
		{ ...removalOptions, challenge: " " },
		{ ...removalOptions, allowCredentials: [] },
		{
			...removalOptions,
			allowCredentials: [...removalOptions.allowCredentials, ...removalOptions.allowCredentials],
		},
		{ ...removalOptions, allowCredentials: [{ id: " ", type: "public-key" }] },
		{ ...removalOptions, allowCredentials: [{ id: "key", type: "password" }] },
	])("rejects invalid targeted options %j", async (value) => {
		const fetcher = replies({ user }, value);
		await expect(createPortalPasskeyService(fetcher).verify!("database-key")).rejects.toThrow(
			"invalid passkey verification options",
		);
		expect(get).not.toHaveBeenCalled();
		expect(fetcher).toHaveBeenCalledTimes(2);
	});
	it("does not submit after browser cancellation", async () => {
		get.mockRejectedValue(new DOMException("User canceled", "NotAllowedError"));
		const fetcher = verificationReplies();
		await expect(createPortalPasskeyService(fetcher).verify!("database-key")).rejects.toThrow(
			"User canceled",
		);
		expect(fetcher).toHaveBeenCalledTimes(3);
	});
	it("does not submit an aborted prompt that resolves late", async () => {
		const controller = new AbortController();
		get.mockImplementation(async () => {
			controller.abort();
			return new BrowserCredential();
		});
		const fetcher = verificationReplies();
		await expect(
			createPortalPasskeyService(fetcher).verify!("database-key", { signal: controller.signal }),
		).rejects.toThrow();
		expect(fetcher).toHaveBeenCalledTimes(3);
	});
	it("does not request options for an already canceled operation", async () => {
		const controller = new AbortController();
		controller.abort();
		const fetcher = replies();
		await expect(
			createPortalPasskeyService(fetcher).verify!("database-key", { signal: controller.signal }),
		).rejects.toThrow();
		expect(fetcher).not.toHaveBeenCalled();
	});
	it.each([null, {}])("rejects missing native credentials %j", async (credential) => {
		get.mockResolvedValue(credential);
		const fetcher = verificationReplies();
		await expect(createPortalPasskeyService(fetcher).verify!("database-key")).rejects.toThrow(
			"did not complete",
		);
		expect(fetcher).toHaveBeenCalledTimes(3);
	});
	it.each([{ id: "other" }, { type: "password" }])(
		"rejects a mismatched credential %j before submission",
		async (mismatch) => {
			class WrongCredential extends BrowserCredential {
				override toJSON() {
					return { ...assertion, ...mismatch };
				}
			}
			get.mockResolvedValue(new WrongCredential());
			const fetcher = verificationReplies();
			await expect(createPortalPasskeyService(fetcher).verify!("database-key")).rejects.toThrow(
				"did not complete this verification",
			);
			expect(fetcher).toHaveBeenCalledTimes(3);
		},
	);
	it.each([
		{},
		{ verified: false, id: "database-key" },
		{ verified: "true", id: "database-key" },
		{ verified: true },
		{ verified: true, id: "other" },
	])("rejects malformed verification results %j", async (result) => {
		const fetcher = verificationReplies(result);
		await expect(createPortalPasskeyService(fetcher).verify!("database-key")).rejects.toThrow(
			"did not confirm passkey verification",
		);
		expect(fetcher).toHaveBeenCalledTimes(5);
	});
	it.each(["before native", "before submission", "after submission"])(
		"rejects an account change %s",
		async (stage) => {
			const same = { user };
			const changed = { user: { ...user, id: "other-account" } };
			const fetcher =
				stage === "before native"
					? replies(same, removalOptions, changed)
					: stage === "before submission"
						? replies(same, removalOptions, same, changed)
						: replies(same, removalOptions, same, same, verified, changed);
			await expect(createPortalPasskeyService(fetcher).verify!("database-key")).rejects.toThrow(
				"account changed",
			);
			if (stage === "before native") expect(get).not.toHaveBeenCalled();
			if (stage !== "after submission")
				expect(fetcher).toHaveBeenCalledTimes(stage === "before native" ? 3 : 4);
		},
	);
	it.each([
		{ expectedIdentity: { ...user, id: "other-account" } },
		{ expectedEmail: "other@example.test" },
	])("rejects the wrong expected identity %j before requesting options", async (input) => {
		const fetcher = replies({ user });
		await expect(
			createPortalPasskeyService(fetcher).verify!("database-key", input),
		).rejects.toThrow("account changed");
		expect(fetcher).toHaveBeenCalledOnce();
		expect(get).not.toHaveBeenCalled();
	});
});

describe("portal immediate native adapter", () => {
	function supportImmediate() {
		vi.stubGlobal(
			"PublicKeyCredential",
			class extends BrowserCredential {
				static getClientCapabilities = vi.fn(async () => ({ immediateGet: true }));
			},
		);
		vi.stubGlobal("navigator", {
			userActivation: { isActive: true },
			credentials: { get, create },
		});
		get.mockResolvedValue(new PublicKeyCredential());
	}
	it("forwards the immediate ceremony and returns only its confirmed cookie identity", async () => {
		supportImmediate();
		const fetcher = replies({ user: null }, options, { verified: true }, { user });
		const signal = new AbortController().signal;
		await expect(
			createPortalPasskeyService(fetcher).tryImmediateSignIn!({ signal }),
		).resolves.toEqual({
			status: "authenticated",
			user: { ...user, sessionExpiresAt: Date.UTC(2099, 0, 1) },
		});
		expect(get).toHaveBeenCalledExactlyOnceWith({
			publicKey: { challenge: new Uint8Array([1]), userVerification: "required" },
			uiMode: "immediate",
		});
		expect(get.mock.calls[0]?.[0]).not.toHaveProperty("signal");
		expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
			"/api/v1/account/session",
			"/api/v1/account/passkey/authentication-options",
			"/api/v1/account/passkey/authentication-verify",
			"/api/v1/account/session",
		]);
	});
	it("returns not-completed without creating or verifying after no credential is offered", async () => {
		supportImmediate();
		get.mockResolvedValue(null);
		const fetcher = replies({ user: null }, options);
		await expect(createPortalPasskeyService(fetcher).tryImmediateSignIn!()).resolves.toEqual({
			status: "not-completed",
		});
		expect(fetcher).toHaveBeenCalledTimes(2);
		expect(create).not.toHaveBeenCalled();
	});
	it("returns unsupported without server requests when immediate UI is unavailable", async () => {
		const fetcher = replies();
		await expect(createPortalPasskeyService(fetcher).tryImmediateSignIn!()).resolves.toEqual({
			status: "unsupported",
		});
		expect(fetcher).not.toHaveBeenCalled();
		expect(get).not.toHaveBeenCalled();
	});
});

describe("signed passkey removal", () => {
	function removalReplies(result: unknown = removed) {
		return replies({ user }, removalOptions, { user }, { user }, result, { user });
	}
	it("accepts explicit sign-in removal for the requested passkey with main-key approval", async () => {
		const result = {
			status: true,
			removal: { confirmed: true, kind: "sign-in", passkeyId: "secondary-key" },
		};
		const fetcher = removalReplies(result);
		await expect(
			createPortalPasskeyService(fetcher).remove("secondary-key"),
		).resolves.toBeUndefined();
		expect(fetcher.mock.calls[4]?.[1]?.body).toBe(
			JSON.stringify({
				id: "secondary-key",
				expectedAccountId: user.id,
				response: assertion,
			}),
		);
		expect(fetcher).toHaveBeenCalledTimes(6);
	});
	it.each([
		null,
		{},
		{ confirmed: false, kind: "sign-in", passkeyId: "key" },
		{ confirmed: "true", kind: "sign-in", passkeyId: "key" },
		{ confirmed: true, kind: "wallet", passkeyId: "key" },
		{ confirmed: true, kind: "sign-in" },
		{ confirmed: true, kind: "sign-in", passkeyId: "other" },
	])("rejects malformed sign-in removal receipts %j", async (removal) => {
		await expect(
			createPortalPasskeyService(removalReplies({ status: true, removal })).remove("key"),
		).rejects.toThrow("did not confirm");
	});
	it("rejects an ambiguous sign-in and onchain removal receipt", async () => {
		await expect(
			createPortalPasskeyService(
				removalReplies({
					...removed,
					removal: { confirmed: true, kind: "sign-in", passkeyId: "key" },
				}),
			).remove("key"),
		).rejects.toThrow("did not confirm");
	});
	it("uses a target assertion with required UV and submits action and stable identity", async () => {
		const publicKey = {
			challenge: new Uint8Array([1]),
			allowCredentials: [{ id: new Uint8Array([2]), type: "public-key" as const }],
		};
		BrowserCredential.parseRequestOptionsFromJSON.mockReturnValue(publicKey);
		const fetcher = removalReplies();
		const signal = new AbortController().signal;
		await expect(
			createPortalPasskeyService(fetcher).remove("database-key", { signal }),
		).resolves.toBeUndefined();
		expect(BrowserCredential.parseRequestOptionsFromJSON).toHaveBeenCalledExactlyOnceWith(
			removalOptions,
		);
		expect(get).toHaveBeenCalledExactlyOnceWith({
			publicKey: { ...publicKey, userVerification: "required" },
			signal,
		});
		expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
			"/api/v1/account/session",
			"/api/v1/account/passkey/removal-options",
			"/api/v1/account/session",
			"/api/v1/account/session",
			"/api/v1/account/passkey/remove",
			"/api/v1/account/session",
		]);
		expect(fetcher.mock.calls[1]?.[1]).toMatchObject({
			method: "POST",
			signal,
			body: JSON.stringify({ id: "database-key", expectedAccountId: user.id }),
		});
		expect(fetcher.mock.calls[4]?.[1]).toMatchObject({
			credentials: "include",
			referrerPolicy: "same-origin",
			method: "POST",
			body: JSON.stringify({ id: "database-key", expectedAccountId: user.id, response: assertion }),
		});
		expect(fetcher.mock.calls[4]?.[1]).not.toHaveProperty("signal");
		expect(create).not.toHaveBeenCalled();
	});
	it.each(["secure context", "native API", "JSON parser", "JSON serializer", "credentials API"])(
		"requires %s",
		async (capability) => {
			if (capability === "secure context") vi.stubGlobal("isSecureContext", false);
			if (capability === "native API") vi.stubGlobal("PublicKeyCredential", undefined);
			if (capability === "JSON parser")
				vi.stubGlobal(
					"PublicKeyCredential",
					class {
						toJSON() {}
					},
				);
			if (capability === "JSON serializer")
				vi.stubGlobal("PublicKeyCredential", { parseRequestOptionsFromJSON() {}, prototype: {} });
			if (capability === "credentials API") vi.stubGlobal("navigator", {});
			const fetcher = replies({ user });
			await expect(createPortalPasskeyService(fetcher).remove("key")).rejects.toThrow(
				"unavailable in this browser",
			);
			expect(fetcher).not.toHaveBeenCalled();
			expect(get).not.toHaveBeenCalled();
		},
	);
	it.each([
		{},
		{ ...options, allowCredentials: [] },
		{
			...options,
			allowCredentials: [
				{ id: "key", type: "public-key" },
				{ id: "other", type: "public-key" },
			],
		},
		{ ...options, allowCredentials: [{ id: "", type: "public-key" }] },
	])("rejects invalid target options %j", async (value) => {
		const fetcher = replies({ user }, value);
		await expect(createPortalPasskeyService(fetcher).remove("key")).rejects.toThrow(
			"invalid passkey removal options",
		);
		expect(get).not.toHaveBeenCalled();
		expect(fetcher).toHaveBeenCalledTimes(2);
	});
	it("does not submit after a canceled native prompt", async () => {
		get.mockRejectedValue(new DOMException("User canceled", "NotAllowedError"));
		const fetcher = removalReplies();
		await expect(createPortalPasskeyService(fetcher).remove("key")).rejects.toThrow(
			"User canceled",
		);
		expect(fetcher).toHaveBeenCalledTimes(3);
	});
	it.each([null, {}, { id: "other" }])(
		"rejects an absent or foreign native credential %j",
		async (credential) => {
			get.mockResolvedValue(credential);
			const fetcher = removalReplies();
			await expect(createPortalPasskeyService(fetcher).remove("key")).rejects.toThrow(
				"did not complete",
			);
			expect(fetcher).toHaveBeenCalledTimes(3);
		},
	);
	it("rejects an assertion from another allowed credential", async () => {
		class OtherCredential extends BrowserCredential {
			override toJSON() {
				return { ...assertion, id: "other" };
			}
		}
		get.mockResolvedValue(new OtherCredential());
		const fetcher = removalReplies();
		await expect(createPortalPasskeyService(fetcher).remove("key")).rejects.toThrow(
			"did not approve",
		);
		expect(fetcher).toHaveBeenCalledTimes(3);
	});
	it("does not submit when an aborted prompt resolves late", async () => {
		const controller = new AbortController();
		get.mockImplementation(async () => {
			controller.abort();
			return new BrowserCredential();
		});
		const fetcher = removalReplies();
		await expect(
			createPortalPasskeyService(fetcher).remove("key", { signal: controller.signal }),
		).rejects.toThrow();
		expect(fetcher).toHaveBeenCalledTimes(3);
	});
	it("does not start a request for an already aborted operation", async () => {
		const controller = new AbortController();
		controller.abort();
		const fetcher = replies();
		await expect(
			createPortalPasskeyService(fetcher).remove("key", { signal: controller.signal }),
		).rejects.toThrow();
		expect(fetcher).not.toHaveBeenCalled();
	});
	it.each(["before native", "before commit", "after commit"])(
		"rejects an account switch %s",
		async (stage) => {
			const same = { user };
			const changed = { user: { ...user, id: "other" } };
			const fetcher =
				stage === "before native"
					? replies(same, removalOptions, changed)
					: stage === "before commit"
						? replies(same, removalOptions, same, changed)
						: replies(same, removalOptions, same, same, removed, changed);
			await expect(createPortalPasskeyService(fetcher).remove("key")).rejects.toThrow(
				"account changed",
			);
			if (stage === "before native") expect(get).not.toHaveBeenCalled();
			if (stage !== "after commit")
				expect(fetcher.mock.calls.some(([url]) => String(url).endsWith("/remove"))).toBe(false);
		},
	);
	it.each([
		{},
		{ status: false },
		{ status: true },
		{ status: true, revocation: {} },
		{ status: true, revocation: { confirmed: "true" } },
		{ status: true, revocation: { confirmed: false } },
	])("requires explicit confirmed revocation %j", async (value) => {
		const fetcher = removalReplies(value);
		await expect(createPortalPasskeyService(fetcher).remove("key")).rejects.toThrow(
			"did not confirm",
		);
		expect(fetcher).toHaveBeenCalledTimes(5);
	});
	it.each([undefined, "confirmed", "processed", true])(
		"rejects non-finalized commitment %j",
		async (commitment) => {
			await expect(
				createPortalPasskeyService(
					removalReplies({ ...removed, revocation: { ...removed.revocation, commitment } }),
				).remove("key"),
			).rejects.toThrow("did not confirm");
		},
	);
	it.each([
		"programId",
		"genesisHash",
		"walletAddress",
		"credentialRecord",
		"operationId",
		"enrollmentVersion",
		"transactionId",
	])("requires receipt field %s", async (field) => {
		await expect(
			createPortalPasskeyService(
				removalReplies({ ...removed, revocation: { ...removed.revocation, [field]: " " } }),
			).remove("key"),
		).rejects.toThrow("did not confirm");
	});
	it("drains a submitted operation after cancellation and asks for a refresh", async () => {
		const controller = new AbortController();
		let finish!: (value: Response) => void;
		const fetcher = replies({ user }, removalOptions, { user }, { user }).mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		const result = createPortalPasskeyService(fetcher).remove("key", { signal: controller.signal });
		let settled = false;
		const observed = result.catch((error) => {
			settled = true;
			return error;
		});
		await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(5));
		controller.abort();
		await Promise.resolve();
		expect(settled).toBe(false);
		const response = json(removed);
		const read = vi.spyOn(response, "json");
		finish(response);
		expect(await observed).toHaveProperty(
			"message",
			expect.stringContaining("Reload your passkeys"),
		);
		expect(read).toHaveBeenCalledOnce();
		expect(fetcher.mock.calls[4]?.[1]).not.toHaveProperty("signal");
		expect(fetcher).toHaveBeenCalledTimes(5);
	});
	it("preserves a failed chain operation as a failure", async () => {
		const fetcher = replies({ user }, removalOptions, { user }, { user }).mockResolvedValueOnce(
			json({ error: { code: "passkey_revocation_failed" } }, 502),
		);
		await expect(createPortalPasskeyService(fetcher).remove("key")).rejects.toThrow(
			"could not complete",
		);
		expect(fetcher).toHaveBeenCalledTimes(5);
	});
	it("explains disabled revocation without a legacy removal fallback", async () => {
		const fetcher = replies({ user }).mockResolvedValueOnce(
			json({ error: { code: "passkey_removal_unavailable" } }, 503),
		);
		await expect(createPortalPasskeyService(fetcher).remove("key")).rejects.toThrow(
			"linked to a wallet",
		);
		expect(fetcher).toHaveBeenCalledTimes(2);
		expect(get).not.toHaveBeenCalled();
	});
	it.each([
		{ code: "main_verification_required" },
		{ error: { code: "main_verification_required" } },
	])("explains required main passkey verification %j", async (error) => {
		const fetcher = replies({ user }).mockResolvedValueOnce(json(error, 403));
		await expect(createPortalPasskeyService(fetcher).remove("secondary-key")).rejects.toThrow(
			"Verify your main passkey before managing your passkeys",
		);
		expect(fetcher).toHaveBeenCalledTimes(2);
		expect(get).not.toHaveBeenCalled();
	});
	it.each([true, false, undefined])(
		"retains strict optional removable metadata %j",
		async (removable) => {
			const keys = [
				{
					id: "key",
					name: "Device",
					createdAt: 1700000000000,
					...(removable === undefined ? {} : { removable }),
				},
			];
			await expect(
				createPortalPasskeyService(replies({ user }, keys, { user })).list(),
			).resolves.toEqual(keys);
		},
	);
});
