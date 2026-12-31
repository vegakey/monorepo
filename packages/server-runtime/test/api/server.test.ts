import { describe, expect, it, vi } from "vitest";

import {
	DevelopmentEmailOutbox,
	type VegakeyAuth,
	type VegakeyAuthSession,
} from "../../src/api/auth";
import { createApiServer } from "../../src/api/server";

const apiOrigin = "https://api.vegakey.example";
const accountOrigin = "https://account.vegakey.example";
const cookie = "better-auth.session_token=verified; other=preserved";
const passwordBody = {
	email: "new@example.test",
	mode: "create",
	password: "long-enough-password",
};

function request(path: string, init: RequestInit = {}) {
	return new Request(`${apiOrigin}${path}`, init);
}

function post(path: string, body: unknown, headers: HeadersInit = {}) {
	return request(path, {
		body: JSON.stringify(body),
		headers: { "content-type": "application/json", origin: accountOrigin, ...headers },
		method: "POST",
	});
}

function session(email = "new@example.test", emailVerified = true): VegakeyAuthSession {
	return {
		session: { id: "session", userId: "user", expiresAt: new Date(Date.now() + 604_800_000) },
		user: { id: "user", email, emailVerified, name: "New" },
	};
}

function createHarness(overrides: Partial<VegakeyAuth> = {}) {
	const handler = vi.fn(async (_source: Request) => Response.json({ status: true }));
	const getSession = vi.fn(
		async (_input: { headers: Headers }) => null as VegakeyAuthSession | null,
	);
	const setPassword = vi.fn(
		async (_input: { body: { newPassword: string }; headers: Headers }) => ({ status: true }),
	);
	const lookupEmailAccount = vi.fn(async (_email: string) => ({
		exists: false,
		hasPassword: false,
	}));
	const auth: VegakeyAuth = {
		$context: Promise.resolve(undefined),
		api: { adminCreateOAuthClient: vi.fn(), getSession, setPassword },
		handler,
		lookupEmailAccount,
		options: { basePath: "/api/auth", baseURL: apiOrigin },
		registerDynamicOAuthClient: vi.fn(async () =>
			Response.json({ client_id: "identity" }, { status: 201 }),
		),
		revokeAccessToken: vi.fn(async () => new Response(null, { status: 200 })),
		...overrides,
	};
	const app = createApiServer({
		apiOrigin,
		accountOrigin,
		auth,
		allowedHosts: [new URL(apiOrigin).host],
		allowedOrigins: [apiOrigin, accountOrigin],
	});
	return { app, auth, handler, getSession, setPassword, lookupEmailAccount };
}

describe("account-only API", () => {
	it("keeps third-party device CORS independent from the wallet's credentialed RP origins", async () => {
		const h = createHarness();
		const appOrigin = "https://merchant.example.net";
		const preflight = await h.app.handle(
			request("/api/v1/account/wallet/device/start", {
				method: "OPTIONS",
				headers: {
					origin: appOrigin,
					"access-control-request-method": "POST",
					"access-control-request-headers": "content-type",
				},
			}),
		);
		expect(preflight.status).toBe(204);
		expect(preflight.headers.get("access-control-allow-origin")).toBe(appOrigin);
		expect(preflight.headers.get("access-control-allow-credentials")).toBeNull();
		const started = await h.app.handle(
			post(
				"/api/v1/account/wallet/device/start",
				{},
				{ origin: appOrigin, cookie, authorization: "Bearer ignored" },
			),
		);
		expect(started.status).toBe(200);
		expect(started.headers.get("access-control-allow-origin")).toBe(appOrigin);
		expect(started.headers.get("access-control-allow-credentials")).toBeNull();
		const forwarded = h.handler.mock.calls[0]![0];
		expect(forwarded.headers.get("origin")).toBe(appOrigin);
		expect(forwarded.headers.get("cookie")).toBeNull();
		expect(forwarded.headers.get("authorization")).toBeNull();
		expect(
			(
				await h.app.handle(
					post("/api/v1/account/wallet/grants/create-options", {}, { origin: appOrigin }),
				)
			).status,
		).toBe(403);
	});
	it("allows only exact public device POST routes without a browser Origin", async () => {
		const h = createHarness();
		for (const action of ["start", "poll", "ack", "cancel"]) {
			const result = await h.app.handle(
				request(`/api/v1/account/wallet/device/${action}`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: "{}",
				}),
			);
			expect(result.status).toBe(200);
		}
		for (const path of [
			"/api/v1/account/wallet/device/deny",
			"/api/v1/account/wallet/grants/create",
			"/api/v1/account/wallet/device/start/extra",
		]) {
			const result = await h.app.handle(
				request(path, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: "{}",
				}),
			);
			expect(result.status).toBe(403);
		}
		expect(h.handler).toHaveBeenCalledTimes(4);
	});
	it("sends an email code for password accounts only when explicitly requested", async () => {
		const h = createHarness();
		h.lookupEmailAccount.mockResolvedValue({ exists: true, hasPassword: true });
		const result = await h.app.handle(
			post("/api/v1/account/start", { email: "Existing@example.test", method: "email-code" }),
		);
		expect(result.status).toBe(200);
		await expect(result.json()).resolves.toEqual({ next: "verification" });
		await expect(h.handler.mock.calls[0]![0].json()).resolves.toEqual({
			email: "existing@example.test",
			type: "sign-in",
		});
		expect(
			(
				await h.app.handle(
					post("/api/v1/account/start", { email: "Existing@example.test", method: "invalid" }),
				)
			).status,
		).toBe(400);
	});
	it("keeps approval runtime optional and reconstructs only its configured public origin", async () => {
		const unavailable = await createApiServer({ apiOrigin }).handle(
			request("/api/v1/approvals/host/flows/id"),
		);
		expect(unavailable.status).toBe(503);
		const handle = vi.fn(async (source: Request) =>
			Response.json({ url: source.url, body: await source.json() }),
		);
		const app = createApiServer({
			apiOrigin,
			accountOrigin,
			allowedOrigins: [accountOrigin],
			approvals: { handle },
		});
		const result = await app.handle(
			post(
				"/api/v1/approvals/host/flows/id/challenge?mode=one",
				{ decision: "approve" },
				{ "x-forwarded-host": "attacker.example" },
			),
		);
		expect(result.status).toBe(200);
		await expect(result.json()).resolves.toEqual({
			url: `${accountOrigin}/api/v1/approvals/host/flows/id/challenge?mode=one`,
			body: { decision: "approve" },
		});
		expect(handle.mock.calls[0]?.[0].headers.get("origin")).toBe(accountOrigin);
		const rejected = await app.handle(
			post("/api/v1/approvals/host/flows/id/challenge", {}, { origin: "https://attacker.example" }),
		);
		expect(rejected.status).toBe(403);
		expect(handle).toHaveBeenCalledTimes(1);
	});

	it("reports readiness failures without exposing internal details", async () => {
		const readiness = vi.fn(async () => {
			throw new Error("private database secret");
		});
		const app = createApiServer({ apiOrigin, readiness });
		expect((await app.handle(request("/health/live"))).status).toBe(200);
		expect(readiness).not.toHaveBeenCalled();
		const unavailable = await app.handle(request("/health/ready"));
		expect(unavailable.status).toBe(503);
		await expect(unavailable.json()).resolves.toEqual({ status: "unavailable" });
		expect(readiness).toHaveBeenCalledTimes(1);
	});

	it("does not expose the retired commerce or MCP routes", async () => {
		const app = createApiServer({ apiOrigin });
		for (const path of [
			"/api/v1/checkout-sessions",
			"/api/v1/merchants",
			"/ucp/v1/northline/products",
			"/mcp",
		]) {
			expect((await app.handle(request(path))).status).toBe(404);
		}
	});

	it("normalizes email, branches existing accounts and limits verification resends", async () => {
		const h = createHarness();
		h.lookupEmailAccount.mockResolvedValueOnce({ exists: true, hasPassword: true });
		const existing = await h.app.handle(
			post("/api/v1/account/start", { email: " Existing@Example.Test " }),
		);
		await expect(existing.json()).resolves.toEqual({ next: "password" });
		expect(h.lookupEmailAccount).toHaveBeenCalledWith("existing@example.test");
		expect(h.handler).not.toHaveBeenCalled();

		const created = await h.app.handle(
			post("/api/v1/account/start", { email: " NEW@example.test " }),
		);
		await expect(created.json()).resolves.toEqual({ next: "verification" });
		const forwarded = h.handler.mock.calls[0]?.[0];
		expect(new URL(forwarded!.url).pathname).toBe("/api/auth/email-otp/send-verification-otp");
		await expect(forwarded!.json()).resolves.toEqual({
			email: "new@example.test",
			type: "sign-in",
		});

		const resend = await h.app.handle(post("/api/v1/account/start", { email: "new@example.test" }));
		expect(resend.status).toBe(429);
		await expect(resend.json()).resolves.toMatchObject({
			error: { code: "verification_resend_cooldown" },
		});
		expect(h.handler).toHaveBeenCalledTimes(1);
	});

	it.each([
		[
			"/api/v1/account/verify",
			{ email: " NEW@example.test ", otp: "123456" },
			"/api/auth/sign-in/email-otp",
		],
		[
			"/api/v1/account/password",
			{ email: "new@example.test", mode: "sign-in", password: "long-enough-password" },
			"/api/auth/sign-in/email",
		],
		["/api/v1/account/sign-out", {}, "/api/auth/sign-out"],
	])("forwards cookies and returns every auth cookie for %s", async (path, body, authPath) => {
		const h = createHarness();
		const cookies = [
			"better-auth.session_token=fresh; HttpOnly; Secure; SameSite=Lax",
			"better-auth.session_data=data; HttpOnly; Secure",
		];
		h.handler.mockImplementation(async () => {
			const headers = new Headers();
			for (const value of cookies) headers.append("set-cookie", value);
			return Response.json({ status: true }, { headers });
		});
		const response = await h.app.handle(
			post(path, body, { cookie, authorization: "Bearer arbitrary-api-token" }),
		);
		expect(response.status).toBe(200);
		expect(response.headers.getSetCookie()).toEqual(cookies);
		const forwarded = h.handler.mock.calls[0]?.[0];
		expect(new URL(forwarded!.url).pathname).toBe(authPath);
		expect(forwarded!.headers.get("cookie")).toBe(cookie);
		expect(forwarded!.headers.get("authorization")).toBeNull();
		expect(forwarded!.headers.get("origin")).toBe(accountOrigin);
	});

	it.each([null, session("new@example.test", false), session("other@example.test")])(
		"requires a matching verified cookie session before creating a password (%j)",
		async (identity) => {
			const h = createHarness();
			h.getSession.mockResolvedValue(identity);
			const response = await h.app.handle(
				post("/api/v1/account/password", passwordBody, { cookie }),
			);
			expect(response.status).toBe(401);
			await expect(response.json()).resolves.toMatchObject({
				error: { code: "verification_required" },
			});
			expect(h.setPassword).not.toHaveBeenCalled();
		},
	);

	it("uses only cookie credentials for session lookup and password creation", async () => {
		const h = createHarness();
		h.getSession.mockImplementation(async ({ headers }) =>
			headers.get("cookie") === cookie ? session() : null,
		);
		const headers = { cookie, authorization: "Bearer arbitrary-api-token" };
		const created = await h.app.handle(post("/api/v1/account/password", passwordBody, headers));
		expect(created.status).toBe(200);
		const lookupHeaders = h.getSession.mock.calls[0]?.[0].headers;
		expect(lookupHeaders?.get("cookie")).toBe(cookie);
		expect(lookupHeaders?.get("authorization")).toBeNull();
		const input = h.setPassword.mock.calls[0]?.[0] as unknown as {
			headers: Headers;
			body: unknown;
		};
		expect(input.body).toEqual({ newPassword: passwordBody.password });
		expect(input.headers.get("cookie")).toBe(cookie);
		expect(input.headers.get("authorization")).toBeNull();

		const current = await h.app.handle(request("/api/v1/account/session", { headers }));
		expect(current.headers.get("cache-control")).toBe("no-store");
		await expect(current.json()).resolves.toEqual({
			user: { id: "user", email: "new@example.test", emailVerified: true, name: "New" },
			expiresAt: expect.any(Number),
		});
		expect(h.getSession.mock.calls.at(-1)?.[0].headers.get("authorization")).toBeNull();

		const tokenOnly = await h.app.handle(
			request("/api/v1/account/session", {
				headers: { authorization: "Bearer arbitrary-api-token" },
			}),
		);
		await expect(tokenOnly.json()).resolves.toEqual({ user: null, expiresAt: null });
		expect(h.getSession.mock.calls.at(-1)?.[0].headers.get("authorization")).toBeNull();
	});

	it("returns the stored identity deadline without renewing it and rejects its exact boundary", async () => {
		const h = createHarness();
		const identity = session();
		const deadline = Date.now() + 123_456;
		identity.session.expiresAt = new Date(deadline);
		h.getSession.mockResolvedValue(identity);
		const clock = vi.spyOn(Date, "now");
		try {
			for (const now of [deadline - 10_000, deadline - 1]) {
				clock.mockReturnValue(now);
				const response = await h.app.handle(
					request("/api/v1/account/session", { headers: { cookie } }),
				);
				expect(response.status).toBe(200);
				expect(response.headers.getSetCookie()).toEqual([]);
				await expect(response.json()).resolves.toEqual({
					user: identity.user,
					expiresAt: deadline,
				});
			}
			for (const now of [deadline, deadline + 1]) {
				clock.mockReturnValue(now);
				const response = await h.app.handle(
					request("/api/v1/account/session", { headers: { cookie } }),
				);
				await expect(response.json()).resolves.toEqual({ user: null, expiresAt: null });
				expect(
					(await h.app.handle(post("/api/v1/account/password", passwordBody, { cookie }))).status,
				).toBe(401);
			}
			expect(h.setPassword).not.toHaveBeenCalled();
		} finally {
			clock.mockRestore();
		}
	});

	it("does not overwrite a successor cookie when an older session read finishes after sign-in", async () => {
		const h = createHarness();
		const oldIdentity = session();
		let releaseRead!: () => void;
		let startedRead!: () => void;
		const started = new Promise<void>((resolve) => {
			startedRead = resolve;
		});
		const released = new Promise<void>((resolve) => {
			releaseRead = resolve;
		});
		h.getSession.mockImplementationOnce(async () => {
			startedRead();
			await released;
			return oldIdentity;
		});
		const pending = h.app.handle(request("/api/v1/account/session", { headers: { cookie } }));
		await started;
		const successorCookie = "vegakey.fixed_identity_session_token=successor; HttpOnly; Secure";
		h.handler.mockResolvedValueOnce(
			Response.json({ status: true }, { headers: { "set-cookie": successorCookie } }),
		);
		const signedIn = await h.app.handle(
			post("/api/v1/account/password", { ...passwordBody, mode: "sign-in" }),
		);
		expect(signedIn.headers.getSetCookie()).toEqual([successorCookie]);
		releaseRead();
		const stale = await pending;
		expect(stale.headers.getSetCookie()).toEqual([]);
		await expect(stale.json()).resolves.toMatchObject({
			user: oldIdentity.user,
			expiresAt: oldIdentity.session.expiresAt!.getTime(),
		});
	});

	it.each([undefined, null, "2030-01-01", 1_900_000_000_000, new Date(NaN)])(
		"fails closed when a non-null session has an unreadable expiry (%s)",
		async (expiresAt) => {
			const h = createHarness();
			const identity = session();
			Object.assign(identity.session, { expiresAt });
			h.getSession.mockResolvedValue(identity);
			for (const path of ["/api/v1/account/session", "/api/v1/account/password"]) {
				const response = await h.app.handle(
					path.endsWith("/password")
						? post(path, passwordBody, { cookie })
						: request(path, { headers: { cookie } }),
				);
				expect(response.status).toBe(503);
				await expect(response.json()).resolves.toMatchObject({
					error: { code: "auth_unavailable" },
				});
			}
			expect(h.setPassword).not.toHaveBeenCalled();
		},
	);

	it("sanitizes provider failures and does not start cooldown after failed delivery", async () => {
		const h = createHarness();
		h.handler.mockImplementation(
			async () =>
				new Response("private provider failure and secret", {
					status: 500,
					headers: { "set-cookie": "secret=invalid" },
				}),
		);
		const failed = await h.app.handle(post("/api/v1/account/start", { email: "new@example.test" }));
		expect(failed.status).toBe(502);
		expect(failed.headers.get("cache-control")).toBe("no-store");
		expect(failed.headers.get("set-cookie")).toBeNull();
		expect(await failed.clone().text()).not.toContain("private provider failure and secret");
		await expect(failed.json()).resolves.toMatchObject({ error: { code: "account_auth_failed" } });
		h.handler.mockImplementation(async () => Response.json({ status: true }));
		expect(
			(await h.app.handle(post("/api/v1/account/start", { email: "new@example.test" }))).status,
		).toBe(200);
	});

	it("reports a password storage failure without leaking its cause", async () => {
		const h = createHarness();
		h.getSession.mockResolvedValue(session());
		h.setPassword.mockRejectedValue(new Error("private database secret"));
		const response = await h.app.handle(post("/api/v1/account/password", passwordBody, { cookie }));
		expect(response.status).toBe(503);
		expect(await response.clone().text()).not.toContain("private database secret");
		await expect(response.json()).resolves.toMatchObject({ error: { code: "password_not_saved" } });
	});

	it("validates account input before invoking auth", async () => {
		const h = createHarness();
		for (const [path, body] of [
			["/api/v1/account/start", { email: "invalid" }],
			["/api/v1/account/verify", { email: "new@example.test", otp: "123" }],
			["/api/v1/account/password", { ...passwordBody, password: "short" }],
			["/api/v1/account/password", { ...passwordBody, mode: "unexpected" }],
		] as const)
			expect((await h.app.handle(post(path, body))).status).toBe(400);
		expect(h.handler).not.toHaveBeenCalled();
		expect(h.getSession).not.toHaveBeenCalled();
		expect(h.lookupEmailAccount).not.toHaveBeenCalled();
	});

	it("exposes development OTP only when explicitly enabled", async () => {
		const outbox = new DevelopmentEmailOutbox();
		await outbox.send({ email: "new@example.test", otp: "654321", type: "sign-in" });
		const disabled = createApiServer({ apiOrigin, authEmailOutbox: outbox });
		expect(
			(await disabled.handle(request("/api/v1/account/dev/otp?email=new@example.test"))).status,
		).toBe(404);
		const enabled = createApiServer({
			apiOrigin,
			authEmailOutbox: outbox,
			exposeDevelopmentEmailOutbox: true,
		});
		const response = await enabled.handle(
			request("/api/v1/account/dev/otp?email=new@example.test"),
		);
		await expect(response.json()).resolves.toEqual({
			email: "new@example.test",
			otp: "654321",
			type: "sign-in",
		});
	});

	it("returns client identity metadata and an unavailable error when auth is absent", async () => {
		const lookupOAuthClient = vi.fn(async () => ({
			clientId: "browser",
			name: "App",
			scopes: ["openid"],
			uri: "https://app.example",
		}));
		const h = createHarness({ lookupOAuthClient });
		const client = await h.app.handle(request("/api/v1/account/oauth-client?client_id=browser"));
		expect(client.status).toBe(200);
		expect(lookupOAuthClient).toHaveBeenCalledWith("browser");
		const absent = createApiServer({ apiOrigin, allowedOrigins: [accountOrigin] });
		const response = await absent.handle(
			post("/api/v1/account/start", { email: "new@example.test" }),
		);
		expect(response.status).toBe(503);
	});
});

describe("account API trust boundary", () => {
	it.each(["https://attacker.example", "null", undefined])(
		"rejects mutation Origin %s before auth",
		async (origin) => {
			const h = createHarness();
			for (const [path, body] of [
				["/api/v1/account/start", { email: "new@example.test" }],
				["/api/v1/account/verify", { email: "new@example.test", otp: "123456" }],
				["/api/v1/account/password", passwordBody],
				["/api/v1/account/sign-out", {}],
				["/api/auth/update-user", { name: "New" }],
				["/api/auth/change-password", { newPassword: "long-enough-password" }],
			] as const) {
				const headers = new Headers({ "content-type": "application/json", cookie });
				if (origin !== undefined) headers.set("origin", origin);
				const response = await h.app.handle(
					request(path, { method: "POST", headers, body: JSON.stringify(body) }),
				);
				expect(response.status).toBe(403);
			}
			expect(h.handler).not.toHaveBeenCalled();
			expect(h.getSession).not.toHaveBeenCalled();
			expect(h.lookupEmailAccount).not.toHaveBeenCalled();
		},
	);

	it("rejects explicit unauthorized hosts and ignores forwarded host claims", async () => {
		const h = createHarness();
		const denied = await h.app.handle(
			post(
				"/api/v1/account/start",
				{ email: "new@example.test" },
				{ host: "attacker.example", "x-forwarded-host": new URL(apiOrigin).host },
			),
		);
		expect(denied.status).toBe(421);
		expect(h.lookupEmailAccount).not.toHaveBeenCalled();
		const accepted = await h.app.handle(
			post(
				"/api/v1/account/start",
				{ email: "new@example.test" },
				{ host: new URL(apiOrigin).host, "x-forwarded-host": "attacker.example" },
			),
		);
		expect(accepted.status).toBe(200);
	});

	it("delegates auth handler requests and special registration/revoke paths", async () => {
		const h = createHarness();
		const mounted = await h.app.handle(
			request("/api/auth/oauth2/token", {
				method: "POST",
				body: new URLSearchParams({ grant_type: "authorization_code" }),
			}),
		);
		expect(mounted.status).toBe(200);
		expect(h.handler).toHaveBeenCalledTimes(1);
		const registered = await h.app.handle(
			post("/api/auth/oauth2/register", { redirect_uris: ["https://app.example/callback"] }),
		);
		expect(registered.status).toBe(201);
		expect(h.auth.registerDynamicOAuthClient).toHaveBeenCalledTimes(1);
		const revoked = await h.app.handle(
			request("/api/auth/oauth2/revoke", {
				method: "POST",
				body: new URLSearchParams({ token: "tracked-token" }),
			}),
		);
		expect(revoked.status).toBe(200);
		expect(h.auth.revokeAccessToken).toHaveBeenCalledTimes(1);
		expect(h.handler).toHaveBeenCalledTimes(1);
	});

	it("limits dynamic registration per client address before invoking the auth service", async () => {
		const h = createHarness();
		const register = (ip: string) =>
			request("/api/auth/oauth2/register", {
				method: "POST",
				body: JSON.stringify({ redirect_uris: ["https://app.example/callback"] }),
				headers: { "content-type": "application/json", "x-forwarded-for": ip },
			});
		for (let attempt = 0; attempt < 10; attempt += 1) {
			expect((await h.app.handle(register("203.0.113.10"))).status).toBe(201);
		}
		const limited = await h.app.handle(register("203.0.113.10"));
		expect(limited.status).toBe(429);
		expect(limited.headers.get("retry-after")).toMatch(/^\d+$/);
		expect(h.auth.registerDynamicOAuthClient).toHaveBeenCalledTimes(10);
		expect((await h.app.handle(register("203.0.113.11"))).status).toBe(201);
		expect(h.handler).not.toHaveBeenCalled();
	});

	it("rejects backslashes in sign-in return paths before forwarding credentials", async () => {
		const h = createHarness();
		const returnTo = String.raw`/\attacker.example/callback`;
		const page = await h.app.handle(
			request(`/auth/sign-in?returnTo=${encodeURIComponent(returnTo)}`),
		);
		expect(page.status).toBe(400);
		const submitted = await h.app.handle(
			request("/auth/sign-in", {
				method: "POST",
				headers: { origin: apiOrigin },
				body: new URLSearchParams({
					email: "new@example.test",
					password: "long-enough-password",
					returnTo,
				}),
			}),
		);
		expect(submitted.status).toBe(400);
		expect(h.handler).not.toHaveBeenCalled();
	});

	it("allows navigation forms with a trusted Referer while preserving cookies and stripping Authorization", async () => {
		const h = createHarness();
		const response = await h.app.handle(
			request("/auth/sign-in", {
				method: "POST",
				body: new URLSearchParams({
					email: "new@example.test",
					password: "long-enough-password",
					returnTo: "/account",
				}),
				headers: {
					cookie,
					authorization: "Bearer arbitrary-api-token",
					referer: `${apiOrigin}/auth/sign-in`,
				},
			}),
		);
		expect(response.status).toBe(303);
		expect(response.headers.get("location")).toBe("/account");
		const forwarded = h.handler.mock.calls[0]?.[0];
		expect(forwarded?.headers.get("cookie")).toBe(cookie);
		expect(forwarded?.headers.get("authorization")).toBeNull();
		expect(forwarded?.headers.get("origin")).toBe(apiOrigin);
		const rejected = await h.app.handle(
			request("/auth/sign-in", {
				method: "POST",
				body: new URLSearchParams({ email: "new@example.test", password: "long-enough-password" }),
				headers: { origin: "https://attacker.example" },
			}),
		);
		expect(rejected.status).toBe(403);
		expect(h.handler).toHaveBeenCalledTimes(1);
	});

	it.each([
		{},
		{ referer: "https://attacker.example/form", "sec-fetch-site": "same-origin" },
		{ referer: `${apiOrigin}/auth/sign-in`, "sec-fetch-site": "cross-site" },
	])(
		"rejects no-Origin navigation forms without trusted navigation context: %j",
		async (headers) => {
			const h = createHarness();
			for (const path of ["/auth/sign-in", "/auth/consent"]) {
				const response = await h.app.handle(
					request(path, {
						method: "POST",
						headers,
						body: new URLSearchParams({
							email: "new@example.test",
							password: "long-enough-password",
							accept: "true",
							oauth_query: "signed-state",
						}),
					}),
				);
				expect(response.status).toBe(403);
			}
			expect(h.handler).not.toHaveBeenCalled();
		},
	);

	it("preserves signed OAuth state through continuation and consent", async () => {
		const h = createHarness();
		h.handler.mockImplementation(async () =>
			Response.json({ url: "https://app.example/callback?code=issued" }),
		);
		const query = new URLSearchParams({
			client_id: "browser",
			exp: "9999999999",
			sig: "signed-state",
			scope: "openid profile email",
		}).toString();
		const page = await h.app.handle(request(`/auth/sign-in?${query}`));
		expect(await page.text()).toContain("/auth/continue?oauth_query=");
		const continued = await h.app.handle(
			request(`/auth/continue?oauth_query=${encodeURIComponent(query)}`, {
				headers: { cookie, authorization: "Bearer ignored" },
			}),
		);
		expect(continued.status).toBe(303);
		const forwarded = h.handler.mock.calls[0]?.[0];
		await expect(forwarded!.json()).resolves.toEqual({ oauth_query: query, postLogin: true });
		expect(forwarded?.headers.get("cookie")).toBe(cookie);
		expect(forwarded?.headers.get("authorization")).toBeNull();
		const consent = await h.app.handle(
			request("/auth/consent", {
				method: "POST",
				body: new URLSearchParams({ accept: "true", oauth_query: query }),
				headers: { referer: `${apiOrigin}/auth/consent` },
			}),
		);
		expect(consent.status).toBe(303);
		expect(consent.headers.get("location")).toBe("https://app.example/callback?code=issued");
		await expect(h.handler.mock.calls.at(-1)![0].json()).resolves.toEqual({
			accept: true,
			oauth_query: query,
		});
	});
});
