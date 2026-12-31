import { describe, expect, it, vi } from "vitest";
import { createAccountService } from "./account-service";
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

describe("hosted account service", () => {
	it("remembers confirmed account presence through expiry and sign-out", async () => {
		const fetcher = vi
			.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
			.mockResolvedValueOnce(json({ user }))
			.mockResolvedValueOnce(json({ user: null }))
			.mockResolvedValueOnce(json({ status: true }))
			.mockResolvedValueOnce(json({ user: null }));
		const service = createAccountService(fetcher);
		await service.getSession();
		expect(service.hasRememberedAccount?.()).toBe(true);
		await service.getSession();
		await service.signOut();
		expect(service.hasRememberedAccount?.()).toBe(true);
	});
	it("checks saved enrollment through the injected cookie service", async () => {
		const fetcher = vi.fn(async (url: string) =>
			json(url.endsWith("/passkeys") ? [{ id: "key" }] : { user }),
		);
		const signal = new AbortController().signal;
		await expect(
			createAccountService(fetcher).hasPasskey?.({ signal, expectedIdentity: user }),
		).resolves.toBe(true);
		expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
			"/api/v1/account/session",
			"/api/v1/account/passkeys",
			"/api/v1/account/session",
		]);
	});
	it("scopes wallet setup during default email-passkey enrollment while preserving identity routes", async () => {
		class BrowserCredential {
			static parseCreationOptionsFromJSON() {
				return { challenge: new Uint8Array([1]) };
			}
			toJSON() {
				return { id: "device-key", type: "public-key", response: { attestationObject: "signed" } };
			}
		}
		const create = vi.fn().mockResolvedValue(new BrowserCredential());
		const fetcher = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(json({ user }))
			.mockResolvedValueOnce(json({ challenge: "registration" }))
			.mockResolvedValueOnce(json({ user }))
			.mockResolvedValueOnce(json({ user }))
			.mockResolvedValueOnce(json({ verified: true }))
			.mockResolvedValueOnce(json({ user }))
			.mockResolvedValueOnce(
				json({
					status: "ready",
					wallet: {
						accountId: user.id,
						passkeyId: "root-passkey",
						credentialId: "device-key",
						programAddress: "program",
						walletAddress: "wallet",
						address: "address",
						genesisHash: "genesis",
						network: accountNetwork,
						origins: ["https://example.test"],
						rpId: "example.test",
					},
				}),
			);
		vi.stubGlobal("fetch", fetcher);
		vi.stubGlobal("isSecureContext", true);
		vi.stubGlobal("PublicKeyCredential", BrowserCredential);
		vi.stubGlobal("navigator", { credentials: { create } });
		try {
			await expect(
				createAccountService().createPasskey?.({
					signal: new AbortController().signal,
					expectedIdentity: user,
				}),
			).resolves.toBeUndefined();
			expect(create).toHaveBeenCalledOnce();
			expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
				"/api/v1/account/session",
				"/api/v1/account/passkey/registration-options",
				"/api/v1/account/session",
				"/api/v1/account/session",
				"/api/v1/account/passkey/registration-verify",
				"/api/v1/account/session",
				`/api/v1/account/wallet?expectedAccountId=${user.id}&network=${accountNetwork}`,
			]);
		} finally {
			vi.unstubAllGlobals();
		}
	});
	it("requests email-code sign-in and delegates enrollment to the injected service", async () => {
		const fetcher = vi
			.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
			.mockResolvedValueOnce(json({ next: "verification" }))
			.mockResolvedValueOnce(json({ user }))
			.mockResolvedValueOnce(json({}, 401));
		const auth = createAccountService(fetcher);
		expect(auth.verificationMode).toBe("sign-in");
		await auth.start({ email: "person@example.test" });
		expect(fetcher).toHaveBeenNthCalledWith(
			1,
			"/api/v1/account/start",
			expect.objectContaining({
				credentials: "include",
				method: "POST",
				body: JSON.stringify({ email: "person@example.test", method: "email-code" }),
			}),
		);
		class FakePublicKeyCredential {
			static parseCreationOptionsFromJSON() {}
			toJSON() {}
		}
		vi.stubGlobal("isSecureContext", true);
		vi.stubGlobal("PublicKeyCredential", FakePublicKeyCredential);
		vi.stubGlobal("navigator", { credentials: { create: vi.fn() } });
		try {
			const signal = new AbortController().signal;
			await expect(auth.createPasskey?.({ signal })).rejects.toThrow(
				"Sign in again before creating a passkey",
			);
			expect(fetcher).toHaveBeenNthCalledWith(
				2,
				"/api/v1/account/session",
				expect.objectContaining({ credentials: "include", method: "GET", signal }),
			);
			expect(fetcher).toHaveBeenNthCalledWith(
				3,
				"/api/v1/account/passkey/registration-options",
				expect.objectContaining({ credentials: "include", method: "GET", signal }),
			);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("uses the email endpoints with cookies and reads a fresh server session", async () => {
		const fetcher = vi
			.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
			.mockResolvedValueOnce(json({ next: "verification" }))
			.mockResolvedValueOnce(json({ token: "server-token" }))
			.mockResolvedValueOnce(json({ status: true }))
			.mockResolvedValueOnce(json({ user }));
		const service = createAccountService(fetcher);
		const email = user.email;
		expect(await service.start({ email })).toEqual({ next: "verification" });
		await service.verify({ email, otp: "123456" });
		await service.password({ email, password: "a-real-password", mode: "create" });
		expect(await service.getSession()).toEqual({ ...user, sessionExpiresAt: Date.UTC(2099, 0, 1) });
		expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
			"/api/v1/account/start",
			"/api/v1/account/verify",
			"/api/v1/account/password",
			"/api/v1/account/session",
		]);
		expect(fetcher).toHaveBeenNthCalledWith(
			2,
			"/api/v1/account/verify",
			expect.objectContaining({
				credentials: "include",
				method: "POST",
				body: JSON.stringify({ email, otp: "123456" }),
			}),
		);
		expect(fetcher).toHaveBeenLastCalledWith(
			"/api/v1/account/session",
			expect.objectContaining({ credentials: "include", method: "GET", cache: "no-store" }),
		);
	});

	it("recognizes only an explicit null user as signed out", async () => {
		const fetcher = vi
			.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
			.mockResolvedValue(json({ user: null }));
		expect(await createAccountService(fetcher).getSession()).toBeNull();
	});

	it.each([
		{},
		{ user: {} },
		{ user: { email: 123, name: "Person" } },
		{ user: { email: "  ", name: "Person" } },
		{ user: { email: user.email, name: null } },
	])("rejects a malformed session instead of signing out: %j", async (value) => {
		const fetcher = vi
			.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
			.mockResolvedValue(json(value));
		await expect(createAccountService(fetcher).getSession()).rejects.toThrow(
			"could not be confirmed",
		);
	});

	it("rejects unavailable and non-JSON sessions", async () => {
		const fetcher = vi
			.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
			.mockResolvedValueOnce(json({ error: { code: "auth_unavailable" } }, 503))
			.mockResolvedValueOnce(new Response("<html>Static fallback</html>"));
		const service = createAccountService(fetcher);
		await expect(service.getSession()).rejects.toThrow("temporarily unavailable");
		await expect(service.getSession()).rejects.toThrow("invalid response");
	});

	it("confirms sign-out with the server after posting to the existing endpoint", async () => {
		const fetcher = vi
			.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
			.mockResolvedValueOnce(json({ status: true }))
			.mockResolvedValueOnce(json({ user: null }));
		await expect(createAccountService(fetcher).signOut()).resolves.toBeUndefined();
		expect(fetcher).toHaveBeenNthCalledWith(
			1,
			"/api/v1/account/sign-out",
			expect.objectContaining({
				credentials: "include",
				method: "POST",
				body: "{}",
			}),
		);
		expect(fetcher).toHaveBeenLastCalledWith(
			"/api/v1/account/session",
			expect.objectContaining({ credentials: "include", cache: "no-store" }),
		);
	});

	it("reports a rejected sign-out without treating it as success", async () => {
		const fetcher = vi
			.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
			.mockResolvedValue(json({ error: { code: "account_auth_failed" } }, 502));
		await expect(createAccountService(fetcher).signOut()).rejects.toThrow(
			"could not be signed out",
		);
		expect(fetcher).toHaveBeenCalledTimes(1);
	});

	it("reports a disconnected sign-out", async () => {
		const fetcher = vi
			.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
			.mockRejectedValue(new TypeError("offline"));
		await expect(createAccountService(fetcher).signOut()).rejects.toThrow("Check your connection");
	});

	it("rejects an unconfirmed sign-out response", async () => {
		const fetcher = vi
			.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
			.mockResolvedValue(json({ status: false }));
		await expect(createAccountService(fetcher).signOut()).rejects.toThrow(
			"did not confirm sign-out",
		);
		expect(fetcher).toHaveBeenCalledTimes(1);
	});

	it("rejects sign-out when the cookie session is still active", async () => {
		const fetcher = vi
			.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
			.mockResolvedValueOnce(json({ status: true }))
			.mockResolvedValueOnce(json({ user }));
		await expect(createAccountService(fetcher).signOut()).rejects.toThrow("still signed in");
	});

	it("does not confirm sign-out if session verification fails", async () => {
		const fetcher = vi
			.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
			.mockResolvedValueOnce(json({ status: true }))
			.mockResolvedValueOnce(json({ user: {} }));
		await expect(createAccountService(fetcher).signOut()).rejects.toThrow("could not be confirmed");
	});

	it("saves the profile name and returns only the confirmed same-account session", async () => {
		const updated = { ...user, name: "Updated name" };
		const fetcher = vi
			.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
			.mockResolvedValueOnce(json({ user }))
			.mockResolvedValueOnce(json({ status: true }))
			.mockResolvedValueOnce(json({ user: updated }));
		await expect(
			createAccountService(fetcher).updateProfile({ name: updated.name }),
		).resolves.toEqual({ ...updated, sessionExpiresAt: Date.UTC(2099, 0, 1) });
		expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
			"/api/v1/account/session",
			"/api/auth/update-user",
			"/api/v1/account/session",
		]);
		expect(fetcher).toHaveBeenNthCalledWith(
			2,
			"/api/auth/update-user",
			expect.objectContaining({
				credentials: "include",
				method: "POST",
				headers: { accept: "application/json", "content-type": "application/json" },
				body: JSON.stringify({ name: updated.name }),
			}),
		);
	});

	it.each([{}, { status: false }, { status: "true" }])(
		"rejects an unconfirmed profile mutation: %j",
		async (value) => {
			const fetcher = vi
				.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
				.mockResolvedValueOnce(json({ user }))
				.mockResolvedValueOnce(json(value));
			await expect(
				createAccountService(fetcher).updateProfile({ name: "Updated" }),
			).rejects.toThrow("did not confirm your profile update");
			expect(fetcher).toHaveBeenCalledTimes(2);
		},
	);

	it.each([null, user, { id: "other-account", email: "other@example.test", name: "Updated" }])(
		"rejects a missing, unchanged or different profile session: %j",
		async (confirmed) => {
			const fetcher = vi
				.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
				.mockResolvedValueOnce(json({ user }))
				.mockResolvedValueOnce(json({ status: true }))
				.mockResolvedValueOnce(json({ user: confirmed }));
			await expect(
				createAccountService(fetcher).updateProfile({ name: "Updated" }),
			).rejects.toThrow("updated profile could not be confirmed");
		},
	);

	it("reports profile update failure without reading a success session", async () => {
		const fetcher = vi
			.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
			.mockResolvedValueOnce(json({ user }))
			.mockResolvedValueOnce(json({ code: "UNAUTHORIZED" }, 401));
		await expect(createAccountService(fetcher).updateProfile({ name: "Updated" })).rejects.toThrow(
			"profile could not be saved",
		);
		expect(fetcher).toHaveBeenCalledTimes(2);
	});

	it.each([null, "replacement-session-token"])(
		"changes the password with token %j and confirms the replacement cookie account",
		async (token) => {
			const fetcher = vi
				.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
				.mockResolvedValueOnce(json({ user }))
				.mockResolvedValueOnce(json({ token, user }))
				.mockResolvedValueOnce(json({ user }));
			const input = { currentPassword: "current-password", newPassword: "new-password" };
			await expect(createAccountService(fetcher).changePassword(input)).resolves.toEqual({
				...user,
				sessionExpiresAt: Date.UTC(2099, 0, 1),
			});
			expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
				"/api/v1/account/session",
				"/api/auth/change-password",
				"/api/v1/account/session",
			]);
			expect(fetcher).toHaveBeenNthCalledWith(
				2,
				"/api/auth/change-password",
				expect.objectContaining({
					credentials: "include",
					method: "POST",
					body: JSON.stringify({ ...input, revokeOtherSessions: true }),
				}),
			);
		},
	);

	it.each([
		{ status: true },
		{ token: 123, user },
		{ token: "", user },
		{ token: "  ", user },
		{ token: null, user: { email: user.email } },
		{ token: null, user: { id: "other-account", email: "other@example.test", name: "Other" } },
	])("rejects malformed or different-account password results: %j", async (value) => {
		const fetcher = vi
			.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
			.mockResolvedValueOnce(json({ user }))
			.mockResolvedValueOnce(json(value));
		await expect(
			createAccountService(fetcher).changePassword({ currentPassword: "old", newPassword: "new" }),
		).rejects.toThrow("did not confirm your password change");
		expect(fetcher).toHaveBeenCalledTimes(2);
	});

	it.each([null, { id: "other-account", email: "other@example.test", name: "Other" }])(
		"rejects a missing or switched cookie account after password change: %j",
		async (confirmed) => {
			const fetcher = vi
				.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
				.mockResolvedValueOnce(json({ user }))
				.mockResolvedValueOnce(json({ token: null, user }))
				.mockResolvedValueOnce(json({ user: confirmed }));
			await expect(
				createAccountService(fetcher).changePassword({
					currentPassword: "old",
					newPassword: "new",
				}),
			).rejects.toThrow("session could not be confirmed after changing your password");
		},
	);

	it("reports an invalid current password without confirming a changed session", async () => {
		const fetcher = vi
			.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
			.mockResolvedValueOnce(json({ user }))
			.mockResolvedValueOnce(json({ code: "INVALID_PASSWORD" }, 400));
		await expect(
			createAccountService(fetcher).changePassword({
				currentPassword: "wrong",
				newPassword: "new",
			}),
		).rejects.toThrow("current password was not accepted");
		expect(fetcher).toHaveBeenCalledTimes(2);
	});

	it.each(["profile", "password"])(
		"requires a cookie user before changing %s",
		async (operation) => {
			const fetcher = vi
				.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
				.mockResolvedValue(json({ user: null }));
			const service = createAccountService(fetcher);
			const result =
				operation === "profile"
					? service.updateProfile({ name: "Updated" })
					: service.changePassword({ currentPassword: "old", newPassword: "new" });
			await expect(result).rejects.toThrow("Sign in before changing your account");
			expect(fetcher).toHaveBeenCalledTimes(1);
		},
	);

	it.each(["profile", "password"])("rejects a non-JSON %s response", async (operation) => {
		const fetcher = vi
			.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
			.mockResolvedValueOnce(json({ user }))
			.mockResolvedValueOnce(new Response("<html>Static fallback</html>"));
		const service = createAccountService(fetcher);
		const result =
			operation === "profile"
				? service.updateProfile({ name: "Updated" })
				: service.changePassword({ currentPassword: "old", newPassword: "new" });
		await expect(result).rejects.toThrow("invalid response");
	});
});

describe("stable account identity", () => {
	const passkeyUser = { id: "passkey-account", email: null, name: "Your account" };
	it("parses and updates a real no-email profile by stable id", async () => {
		const updated = { ...passkeyUser, name: "Person" };
		const fetcher = vi
			.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
			.mockResolvedValueOnce(json({ user: passkeyUser }))
			.mockResolvedValueOnce(json({ user: passkeyUser }))
			.mockResolvedValueOnce(json({ status: true }))
			.mockResolvedValueOnce(json({ user: updated }));
		const service = createAccountService(fetcher);
		await expect(service.getSession()).resolves.toEqual({
			...passkeyUser,
			sessionExpiresAt: Date.UTC(2099, 0, 1),
		});
		await expect(service.updateProfile({ name: "Person" })).resolves.toEqual({
			...updated,
			sessionExpiresAt: Date.UTC(2099, 0, 1),
		});
	});
	it.each([
		{ email: "legacy@example.test", name: "Legacy" },
		{ id: "", email: null, name: "Empty" },
		{ id: " ", email: "person@example.test", name: "Empty" },
		{ email: null, name: "Missing" },
	])("rejects a built-in session without a nonempty id %j", async (value) => {
		await expect(
			createAccountService(
				vi
					.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
					.mockResolvedValue(json({ user: value })),
			).getSession(),
		).rejects.toThrow("could not be confirmed");
	});
	it.each([user, passkeyUser])(
		"rejects a changed id even when email matches %j",
		async (before) => {
			const fetcher = vi
				.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
				.mockResolvedValueOnce(json({ user: before }))
				.mockResolvedValueOnce(json({ status: true }))
				.mockResolvedValueOnce(json({ user: { ...before, id: "other-account", name: "Changed" } }));
			await expect(
				createAccountService(fetcher).updateProfile({ name: "Changed" }),
			).rejects.toThrow("could not be confirmed");
		},
	);
	it("does not attempt a password mutation for an account without email", async () => {
		const fetcher = vi
			.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
			.mockResolvedValue(json({ user: passkeyUser }));
		await expect(
			createAccountService(fetcher).changePassword({ currentPassword: "old", newPassword: "new" }),
		).rejects.toThrow("Add an email");
		expect(fetcher).toHaveBeenCalledOnce();
	});
});

it("links verified email only when the stable account and confirmed email match", async () => {
	const original = { ...user, email: null };
	const fetcher = vi
		.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
		.mockResolvedValueOnce(json({ user: original }))
		.mockResolvedValueOnce(json({ status: true }))
		.mockResolvedValueOnce(json({ user: { ...user, emailVerified: true } }));
	await expect(
		createAccountService(fetcher).verifyEmailLink!({ email: user.email, otp: "123456" }),
	).resolves.toMatchObject(user);
	expect(fetcher).toHaveBeenNthCalledWith(
		2,
		"/api/v1/account/email/verify",
		expect.objectContaining({
			method: "POST",
			credentials: "include",
			body: JSON.stringify({ email: user.email, otp: "123456", expectedAccountId: user.id }),
		}),
	);
});

it("rejects an email verification response that switched to another account", async () => {
	const fetcher = vi
		.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
		.mockResolvedValueOnce(json({ user: { ...user, email: null } }))
		.mockResolvedValueOnce(json({ status: true }))
		.mockResolvedValueOnce(json({ user: { ...user, id: "another-account" } }));
	await expect(
		createAccountService(fetcher).verifyEmailLink!({ email: user.email, otp: "123456" }),
	).rejects.toThrow("could not be confirmed");
});

it("does not post an email code when the cookie account differs from the displayed account", async () => {
	const fetcher = vi
		.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
		.mockResolvedValue(json({ user: { ...user, email: null, id: "successor" } }));
	await expect(
		createAccountService(fetcher).verifyEmailLink!({
			email: user.email,
			otp: "123456",
			expectedAccountId: user.id,
		}),
	).rejects.toThrow("Your account changed");
	expect(fetcher).toHaveBeenCalledOnce();
});

it("does not report email linking success without a verified session email", async () => {
	const fetcher = vi
		.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
		.mockResolvedValueOnce(json({ user: { ...user, email: null } }))
		.mockResolvedValueOnce(json({ status: true }))
		.mockResolvedValueOnce(json({ user: { ...user, emailVerified: false } }));
	await expect(
		createAccountService(fetcher).verifyEmailLink!({ email: user.email, otp: "123456" }),
	).rejects.toThrow("could not be confirmed");
});
