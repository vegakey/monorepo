import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuthPool, createVegakeyAuth, type VegakeyAuth } from "../../src/api/auth";
import { createApiServer } from "../../src/api/server";
import { migrateTestAuthDatabase } from "./auth-database";
import { createPasskeyFixture } from "./passkey-fixture";

const database = process.env.TEST_DATABASE_URL?.trim();
const ORIGIN = "https://account.example.test";
const OTHER = "https://playground.example.test";
const RP = "example.test";
const root = "/api/v1/account";
const cookiesFrom = (response: Response) =>
	response.headers
		.getSetCookie()
		.map((cookie) => cookie.split(";", 1)[0])
		.join("; ");

describe.skipIf(!database)("PostgreSQL passkey-first account boundaries", () => {
	let pool: ReturnType<typeof createAuthPool>;
	let auth: VegakeyAuth;
	const userIds: string[] = [];
	const clientIds: string[] = [];
	function instance() {
		return createVegakeyAuth(
			{
				baseUrl: ORIGIN,
				apiAudience: `${ORIGIN}/api`,
				secret: "integration-test-better-auth-secret-32-bytes",
				trustedOrigins: [ORIGIN, OTHER],
				passkeyRPID: RP,
				passkeyOrigins: [ORIGIN, OTHER],
				allowDynamicClientRegistration: true,
				sendVerificationOTP: async () => {},
			},
			pool,
		);
	}
	beforeAll(async () => {
		pool = createAuthPool({
			connectionString: database!,
			applicationName: "passkey-signup-integration",
		});
		await pool.query('CREATE SCHEMA IF NOT EXISTS "auth"');
		auth = instance();
		await migrateTestAuthDatabase(pool, auth);
	});
	afterAll(async () => {
		await pool.query('DROP TRIGGER IF EXISTS "passkey_signup_session_failure_test" ON "session"');
		await pool.query('DROP FUNCTION IF EXISTS "passkey_signup_session_failure_test"()');
		await pool.query('DELETE FROM "user" WHERE "id" = ANY($1::text[])', [userIds]);
		await pool.query('DELETE FROM "oauthClient" WHERE "clientId" = ANY($1::text[])', [clientIds]);
		await pool.end();
	});
	function browser(selected = auth) {
		const app = createApiServer({
			apiOrigin: ORIGIN,
			auth: selected,
			allowedOrigins: [ORIGIN, OTHER],
		});
		const jar = new Map<string, string>();
		const header = () => [...jar].map(([key, value]) => `${key}=${value}`).join("; ");
		async function call(path: string, body?: unknown, headers: Record<string, string> = {}) {
			const response = await app.handle(
				new Request(`${ORIGIN}${path}`, {
					method: body === undefined ? "GET" : "POST",
					headers: {
						origin: ORIGIN,
						cookie: header(),
						...(body === undefined ? {} : { "content-type": "application/json" }),
						...headers,
					},
					...(body === undefined ? {} : { body: JSON.stringify(body) }),
				}),
			);
			for (const cookie of response.headers.getSetCookie()) {
				const [key, ...value] = cookie.split(";", 1)[0]!.split("=");
				jar.set(key!, value.join("="));
			}
			return response;
		}
		async function options() {
			const response = await call(`${root}/passkey/signup-options`);
			expect(response.status).toBe(200);
			const creation = (await response.json()) as {
				challenge: string;
				user: { id: string; name: string; displayName: string };
			};
			const id = Buffer.from(creation.user.id, "base64url").toString();
			userIds.push(id);
			return { ...creation, id };
		}
		return { call, options, header };
	}
	async function counts(userId: string) {
		const result = await pool.query(
			`SELECT
			(SELECT count(*)::int FROM "user" WHERE "id" = $1) AS users,
			(SELECT count(*)::int FROM "passkey" WHERE "userId" = $1) AS credentials,
			(SELECT count(*)::int FROM "session" WHERE "userId" = $1) AS sessions`,
			[userId],
		);
		return result.rows[0];
	}

	it("commits one no-email identity across two verifier instances and reloads from PostgreSQL", async () => {
		const h = browser();
		const options = await h.options();
		await expect(counts(options.id)).resolves.toEqual({ users: 0, credentials: 0, sessions: 0 });
		const fixture = createPasskeyFixture();
		const response = fixture.registration(options.challenge);
		const cookie = h.header();
		const second = instance();
		const attempts = await Promise.all(
			[auth, second].map((service) =>
				service.handler(
					new Request(`${ORIGIN}/api/auth/passkey/signup-verify`, {
						method: "POST",
						headers: { origin: ORIGIN, cookie, "content-type": "application/json" },
						body: JSON.stringify({ response }),
					}),
				),
			),
		);
		expect(attempts.filter((attempt) => attempt.ok)).toHaveLength(1);
		await expect(counts(options.id)).resolves.toEqual({ users: 1, credentials: 1, sessions: 1 });
		const provenance = await pool.query(
			`SELECT p."credential_id", p."origin", p."verified_at"
			FROM "vegakey_account_passkey_session" p JOIN "session" s ON s."id" = p."session_id"
			WHERE s."userId" = $1 AND p."account_id" = $1`,
			[options.id],
		);
		expect(provenance.rows).toHaveLength(0);
		const stored = (
			await pool.query<{ name: string; createdAt: Date }>(
				'SELECT "name", "createdAt" FROM "user" WHERE "id" = $1',
				[options.id],
			)
		).rows[0]!;
		expect(stored.name).toMatch(/^([A-Z][a-z]+){3}$/);
		expect(options.user.name).toBe(
			`Vegakey · ${stored.name} · ${stored.createdAt.toISOString().slice(0, 10)}`,
		);
		expect(options.user.displayName).toBe(options.user.name);
		expect(
			(
				await pool.query('SELECT "name", "createdAt" FROM "passkey" WHERE "userId" = $1', [
					options.id,
				])
			).rows[0],
		).toMatchObject({ name: options.user.name, createdAt: stored.createdAt });
		expect(
			(await pool.query('SELECT "lastUsedAt" FROM "passkey" WHERE "userId" = $1', [options.id]))
				.rows[0].lastUsedAt,
		).toBeNull();
		const session = await second.api.getSession({
			headers: new Headers({ cookie: cookiesFrom(attempts.find((attempt) => attempt.ok)!) }),
		});
		expect(session?.user).toMatchObject({
			id: options.id,
			email: null,
			emailVerified: false,
			name: stored.name,
		});
		const reload = browser(instance());
		const authOptions = await reload.call(`${root}/passkey/authentication-options`);
		const challenge = ((await authOptions.json()) as { challenge: string }).challenge;
		expect(
			(
				await reload.call(`${root}/passkey/authentication-verify`, {
					response: fixture.authentication(challenge),
				})
			).status,
		).toBe(200);
		await expect((await reload.call(`${root}/session`)).json()).resolves.toMatchObject({
			user: { id: options.id, email: null, name: stored.name },
		});
		const returningProvenance = await pool.query(
			`SELECT "credential_id" FROM "vegakey_account_passkey_session" WHERE "account_id" = $1`,
			[options.id],
		);
		expect(returningProvenance.rows).toHaveLength(1);
		expect(returningProvenance.rows.every((row) => row.credential_id === response.id)).toBe(true);
		const recordedUse = (
			await pool.query('SELECT "lastUsedAt" FROM "passkey" WHERE "userId" = $1', [options.id])
		).rows[0].lastUsedAt;
		expect(recordedUse).toBeInstanceOf(Date);
		const failedOptions = await reload.call(`${root}/passkey/authentication-options`);
		const failedChallenge = ((await failedOptions.json()) as { challenge: string }).challenge;
		expect(
			(
				await reload.call(`${root}/passkey/authentication-verify`, {
					response: fixture.authentication(failedChallenge, { uv: false, counter: 2 }),
				})
			).ok,
		).toBe(false);
		expect(
			(await pool.query('SELECT "lastUsedAt" FROM "passkey" WHERE "userId" = $1', [options.id]))
				.rows[0].lastUsedAt,
		).toEqual(recordedUse);
		for (const path of [
			"/api/auth/set-password",
			"/api/auth/change-password",
			"/api/auth/change-email",
			"/api/auth/email-otp/verify-email",
		]) {
			expect(
				(
					await reload.call(path, {
						newPassword: "new-password",
						currentPassword: "anything",
						email: "other@example.test",
						otp: "000000",
					})
				).status,
			).toBe(403);
		}
	});

	it("rolls back a duplicate credential without publishing its new account or session", async () => {
		const h = browser();
		const fixture = createPasskeyFixture();
		let options = await h.options();
		expect(
			(
				await h.call(`${root}/passkey/signup-verify`, {
					response: fixture.registration(options.challenge),
				})
			).status,
		).toBe(200);
		await h.call(`${root}/sign-out`, {});
		options = await h.options();
		expect(
			(
				await h.call(`${root}/passkey/signup-verify`, {
					response: fixture.registration(options.challenge),
				})
			).status,
		).toBe(400);
		await expect(counts(options.id)).resolves.toEqual({ users: 0, credentials: 0, sessions: 0 });
		await expect((await h.call(`${root}/session`)).json()).resolves.toEqual({
			user: null,
			expiresAt: null,
		});
	});

	it("rolls back user and credential when session insertion fails and burns the challenge", async () => {
		await pool.query(`CREATE OR REPLACE FUNCTION "passkey_signup_session_failure_test"() RETURNS trigger LANGUAGE plpgsql AS $$
			BEGIN IF NEW."userAgent" = 'cause-session-rollback' THEN RAISE EXCEPTION 'injected session failure'; END IF; RETURN NEW; END $$`);
		await pool.query(
			`CREATE TRIGGER "passkey_signup_session_failure_test" BEFORE INSERT ON "session" FOR EACH ROW EXECUTE FUNCTION "passkey_signup_session_failure_test"()`,
		);
		try {
			const h = browser();
			const options = await h.options();
			const response = createPasskeyFixture().registration(options.challenge);
			expect(
				(
					await h.call(
						`${root}/passkey/signup-verify`,
						{ response },
						{ "user-agent": "cause-session-rollback" },
					)
				).status,
			).toBe(400);
			await expect(counts(options.id)).resolves.toEqual({ users: 0, credentials: 0, sessions: 0 });
			expect((await h.call(`${root}/passkey/signup-verify`, { response })).ok).toBe(false);
		} finally {
			await pool.query('DROP TRIGGER "passkey_signup_session_failure_test" ON "session"');
		}
	});

	it("issues OAuth with stable sub and no email or verified-email claim", async () => {
		const h = browser();
		const options = await h.options();
		expect(
			(
				await h.call(`${root}/passkey/signup-verify`, {
					response: createPasskeyFixture().registration(options.challenge),
				})
			).status,
		).toBe(200);
		const registration = await auth.registerDynamicOAuthClient(
			new Request(`${ORIGIN}/api/auth/oauth2/register`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					client_name: `Passkey OAuth ${randomUUID()}`,
					redirect_uris: ["http://127.0.0.1:6274/oauth/callback"],
					grant_types: ["authorization_code", "refresh_token"],
					response_types: ["code"],
					token_endpoint_auth_method: "none",
					type: "native",
				}),
			}),
		);
		expect(registration.status).toBe(201);
		const client = (await registration.json()) as { client_id: string };
		clientIds.push(client.client_id);
		const verifier = "pkce-passkey-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
		const query = new URLSearchParams({
			client_id: client.client_id,
			code_challenge: createHash("sha256").update(verifier).digest("base64url"),
			code_challenge_method: "S256",
			redirect_uri: "http://127.0.0.1:6274/oauth/callback",
			response_type: "code",
			scope: "openid profile email",
			state: "passkey-test",
		});
		const authorize = await auth.handler(
			new Request(`${ORIGIN}/api/auth/oauth2/authorize?${query}`, {
				headers: { cookie: h.header() },
			}),
		);
		expect(authorize.status).toBe(302);
		const oauth_query = new URL(authorize.headers.get("location")!, ORIGIN).searchParams.toString();
		const consent = await h.call("/api/auth/oauth2/consent", { accept: true, oauth_query });
		expect(consent.status).toBe(200);
		const code = new URL(((await consent.json()) as { url: string }).url).searchParams.get("code")!;
		const token = await auth.handler(
			new Request(`${ORIGIN}/api/auth/oauth2/token`, {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					client_id: client.client_id,
					code,
					code_verifier: verifier,
					grant_type: "authorization_code",
					redirect_uri: "http://127.0.0.1:6274/oauth/callback",
				}),
			}),
		);
		expect(token.status).toBe(200);
		const tokens = (await token.json()) as { access_token: string; id_token: string };
		const claims = JSON.parse(Buffer.from(tokens.id_token.split(".")[1]!, "base64url").toString());
		expect(claims.sub).toBe(options.id);
		expect(claims).not.toHaveProperty("email");
		expect(claims).not.toHaveProperty("email_verified");
		const info = await auth.handler(
			new Request(`${ORIGIN}/api/auth/oauth2/userinfo`, {
				headers: { authorization: `Bearer ${tokens.access_token}` },
			}),
		);
		expect(info.status).toBe(200);
		const user = await info.json();
		expect(user).toMatchObject({ sub: options.id });
		expect(user).not.toHaveProperty("email");
		expect(user).not.toHaveProperty("email_verified");
	});
});
