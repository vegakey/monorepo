import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAuthPool, createVegakeyAuth, type VegakeyAuth } from "../../src/api/auth";
import { createApiServer } from "../../src/api/server";
import { migrateTestAuthDatabase } from "./auth-database";
import { createPasskeyFixture } from "./passkey-fixture";

const database = process.env.TEST_DATABASE_URL?.trim();
const origin = "https://account.example.test";
const root = "/api/v1/account";

describe.skipIf(!database)("PostgreSQL fixed identity session lifetime", () => {
	let pool: ReturnType<typeof createAuthPool>;
	const users = new Set<string>();
	const codes = new Map<string, string>();
	function createAuth(sessionExpiresIn?: number) {
		return createVegakeyAuth(
			{
				baseUrl: origin,
				apiAudience: `${origin}/api`,
				secret: "fixed-session-integration-test-secret-at-least-32-bytes",
				passkeyRPID: "example.test",
				passkeyOrigins: [origin],
				...(sessionExpiresIn === undefined ? {} : { sessionExpiresIn }),
				sendVerificationOTP: async ({ email, otp }) => {
					codes.set(email, otp);
				},
			},
			pool,
		);
	}
	beforeAll(async () => {
		pool = createAuthPool({
			connectionString: database!,
			applicationName: "fixed-session-integration",
		});
		await pool.query('CREATE SCHEMA IF NOT EXISTS "auth"');
		await migrateTestAuthDatabase(pool, createAuth());
	}, 30_000);
	afterAll(async () => {
		try {
			await pool?.query('DELETE FROM "user" WHERE "id" = ANY($1::text[])', [[...users]]);
		} finally {
			await pool?.end();
		}
	});

	function browser(auth: VegakeyAuth) {
		const app = createApiServer({ apiOrigin: origin, auth, allowedOrigins: [origin] });
		const cookies = new Map<string, string>();
		const headers = () =>
			new Headers({ origin, cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; ") });
		async function call(path: string, body?: unknown) {
			const h = headers();
			if (body !== undefined) h.set("content-type", "application/json");
			const response = await app.handle(
				new Request(`${origin}${path}`, {
					headers: h,
					method: body === undefined ? "GET" : "POST",
					...(body === undefined ? {} : { body: JSON.stringify(body) }),
				}),
			);
			for (const cookie of response.headers.getSetCookie()) {
				const pair = cookie.split(";", 1)[0]!;
				const index = pair.indexOf("=");
				cookies.set(pair.slice(0, index), pair.slice(index + 1));
			}
			return response;
		}
		return { call, headers };
	}

	it.each([undefined, 4 * 24 * 60 * 60])(
		"uses one fixed lifetime for every sign-in path (configured seconds: %s)",
		async (configured) => {
			const ttl = configured ?? 604_800;
			const auth = createAuth(configured);
			const options = (await auth.$context) as {
				options: { session: { expiresIn: number; disableSessionRefresh: boolean } };
			};
			expect(options.options.session).toEqual({ expiresIn: ttl, disableSessionRefresh: true });
			async function checkCreated(
				client: ReturnType<typeof browser>,
				before: number,
				response: Response,
			) {
				expect(response.status).toBe(200);
				const identity = await auth.api.getSession({ headers: client.headers() });
				expect(identity).not.toBeNull();
				users.add(identity!.user.id);
				const row = (
					await pool.query<{ expiresAt: Date; updatedAt: Date }>(
						'SELECT "expiresAt", "updatedAt" FROM "session" WHERE "id" = $1',
						[identity!.session.id],
					)
				).rows[0]!;
				const deadline = row.expiresAt.getTime();
				expect(deadline).toBeGreaterThanOrEqual(before + ttl * 1000);
				expect(deadline).toBeLessThanOrEqual(Date.now() + ttl * 1000);
				expect(identity!.session.expiresAt?.getTime()).toBe(deadline);
				const issuedCookie = response.headers
					.getSetCookie()
					.find((cookie) => cookie.includes("session_token="));
				expect(issuedCookie).toContain(`Expires=${row.expiresAt.toUTCString()}`);
				expect(issuedCookie).not.toMatch(/max-age=/i);
				const legacyHeaders = client.headers();
				legacyHeaders.set(
					"cookie",
					legacyHeaders
						.get("cookie")!
						.replace("vegakey.fixed_identity_session_token", "better-auth.session_token"),
				);
				expect(await auth.api.getSession({ headers: legacyHeaders })).toBeNull();
				const legacyRead = await createApiServer({
					apiOrigin: origin,
					auth,
					allowedOrigins: [origin],
				}).handle(new Request(`${origin}${root}/session`, { headers: legacyHeaders }));
				await expect(legacyRead.json()).resolves.toEqual({ user: null, expiresAt: null });
				expect(legacyRead.headers.getSetCookie()).toEqual([]);

				// Move beyond Better Auth's normal one-day renewal threshold without waiting.
				const clock = vi.spyOn(Date, "now").mockReturnValue(before + 2 * 86_400_000);
				try {
					for (let read = 0; read < 2; read++) {
						const api = await client.call(`${root}/session`);
						await expect(api.json()).resolves.toEqual({
							user: {
								id: identity!.user.id,
								email: identity!.user.email,
								emailVerified: identity!.user.emailVerified,
								name: identity!.user.name,
							},
							expiresAt: deadline,
						});
						expect(api.headers.getSetCookie()).toEqual([]);
						const raw = await client.call("/api/auth/get-session");
						expect(raw.status).toBe(200);
						expect(raw.headers.getSetCookie()).toEqual([]);
						expect((await raw.json()).session.expiresAt).toBe(row.expiresAt.toISOString());
					}
					// Better Auth profile updates reissue existing cookies even when session refresh is disabled.
					const updated = await client.call("/api/auth/update-user", { name: "Updated identity" });
					expect(updated.status).toBe(200);
					const updatedCookie = updated.headers
						.getSetCookie()
						.find((cookie) => cookie.includes("session_token="));
					expect(updatedCookie).toContain(`Expires=${row.expiresAt.toUTCString()}`);
					expect(updatedCookie).not.toMatch(/max-age=/i);
					const after = (
						await pool.query('SELECT "expiresAt", "updatedAt" FROM "session" WHERE "id" = $1', [
							identity!.session.id,
						])
					).rows[0];
					expect(after).toEqual(row);
					clock.mockReturnValue(deadline - 1);
					expect(await auth.api.getSession({ headers: client.headers() })).not.toBeNull();
					clock.mockReturnValue(deadline);
					expect(await auth.api.getSession({ headers: client.headers() })).toBeNull();
					await expect((await client.call(`${root}/session`)).json()).resolves.toEqual({
						user: null,
						expiresAt: null,
					});
				} finally {
					clock.mockRestore();
				}
				return identity!;
			}

			const emailClient = browser(auth);
			const email = `fixed-${randomUUID()}@example.test`;
			expect(
				(await emailClient.call(`${root}/start`, { email, method: "email-code" })).status,
			).toBe(200);
			let before = Date.now();
			const emailSession = await checkCreated(
				emailClient,
				before,
				await emailClient.call(`${root}/verify`, { email, otp: codes.get(email) }),
			);
			const password = "fixed-session-password";
			expect(
				(await emailClient.call(`${root}/password`, { email, password, mode: "create" })).status,
			).toBe(200);
			const passwordClient = browser(auth);
			before = Date.now();
			const passwordSession = await checkCreated(
				passwordClient,
				before,
				await passwordClient.call(`${root}/password`, { email, password, mode: "sign-in" }),
			);
			expect(passwordSession.user.id).toBe(emailSession.user.id);
			const ephemeral = browser(auth);
			before = Date.now();
			const ephemeralSignIn = await ephemeral.call("/api/auth/sign-in/email", {
				email,
				password,
				rememberMe: false,
			});
			expect(ephemeralSignIn.status).toBe(200);
			const ephemeralSession = await auth.api.getSession({ headers: ephemeral.headers() });
			expect(ephemeralSession!.session.expiresAt!.getTime()).toBeGreaterThanOrEqual(
				before + ttl * 1000,
			);
			expect(ephemeralSession!.session.expiresAt!.getTime()).toBeLessThanOrEqual(
				Date.now() + ttl * 1000,
			);
			for (const response of [
				ephemeralSignIn,
				await ephemeral.call("/api/auth/update-user", { name: "Ephemeral identity" }),
			]) {
				expect(response.status).toBe(200);
				const cookie = response.headers
					.getSetCookie()
					.find((value) => value.includes("session_token="));
				expect(cookie).toBeDefined();
				expect(cookie).not.toMatch(/(?:max-age|expires)=/i);
			}

			const signupClient = browser(auth);
			const fixture = createPasskeyFixture();
			const signup = await (await signupClient.call(`${root}/passkey/signup-options`)).json();
			before = Date.now();
			const signupSession = await checkCreated(
				signupClient,
				before,
				await signupClient.call(`${root}/passkey/signup-verify`, {
					response: fixture.registration(signup.challenge),
				}),
			);
			const returning = browser(auth);
			const offered = await (await returning.call(`${root}/passkey/authentication-options`)).json();
			before = Date.now();
			const passkeySession = await checkCreated(
				returning,
				before,
				await returning.call(`${root}/passkey/authentication-verify`, {
					response: fixture.authentication(offered.challenge),
				}),
			);
			expect(passkeySession.user.id).toBe(signupSession.user.id);

			// Retaining the signed cookie cannot revive a database deadline that has elapsed.
			await pool.query('UPDATE "session" SET "expiresAt" = $1 WHERE "id" = $2', [
				new Date(Date.now() - 1),
				passkeySession.session.id,
			]);
			expect(returning.headers().get("cookie")).toContain("session_token=");
			await expect((await returning.call(`${root}/session`)).json()).resolves.toEqual({
				user: null,
				expiresAt: null,
			});
		},
		30_000,
	);
});
