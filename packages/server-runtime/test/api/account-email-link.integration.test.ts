import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuthPool, createVegakeyAuth } from "../../src/api/auth";
import { createPostgresEmailLinkStore } from "../../src/api/auth/email-link";
import { createApiServer } from "../../src/api/server";
import { migrateTestAuthDatabase } from "./auth-database";
import { createPasskeyFixture } from "./passkey-fixture";

const database = process.env.TEST_DATABASE_URL?.trim();
const ORIGIN = "https://account.example.test";
const ROOT = "/api/v1/account";
const address = () => `link-${randomUUID()}@example.test`;

describe.skipIf(!database)("PostgreSQL email linking", () => {
	let pool: ReturnType<typeof createAuthPool>;
	const userIds: string[] = [];
	const codes = new Map<string, string>();
	function instance() {
		return createVegakeyAuth(
			{
				baseUrl: ORIGIN,
				apiAudience: `${ORIGIN}/api`,
				secret: "email-link-integration-secret-at-least-32-bytes",
				trustedOrigins: [ORIGIN],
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
			applicationName: "email-link-integration",
		});
		await pool.query('CREATE SCHEMA IF NOT EXISTS "auth"');
		await migrateTestAuthDatabase(pool, instance());
	});
	afterAll(async () => {
		await pool.query('DELETE FROM "user" WHERE "id" = ANY($1::text[])', [userIds]);
		await pool.end();
	});
	function browser() {
		const auth = instance();
		const app = createApiServer({ apiOrigin: ORIGIN, auth });
		const jar = new Map<string, string>();
		const header = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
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
				const value = cookie.split(";", 1)[0]!;
				const split = value.indexOf("=");
				jar.set(value.slice(0, split), value.slice(split + 1));
			}
			return response;
		}
		async function signup() {
			const options = await call(`${ROOT}/passkey/signup-options`);
			expect(options.status).toBe(200);
			const creation = (await options.json()) as { challenge: string; user: { id: string } };
			const id = Buffer.from(creation.user.id, "base64url").toString();
			userIds.push(id);
			const fixture = createPasskeyFixture();
			expect(
				(
					await call(`${ROOT}/passkey/signup-verify`, {
						response: fixture.registration(creation.challenge, { rp: "account.example.test" }),
					})
				).status,
			).toBe(200);
			return { id, fixture };
		}
		return { auth, call, signup, header };
	}

	it("consumes one code across independent service instances and keeps the original identity and passkey", async () => {
		const h = browser();
		const { id, fixture } = await h.signup();
		const email = address();
		expect((await h.call(`${ROOT}/email/start`, { email })).status).toBe(200);
		const cookie = h.header();
		const body = { email, otp: codes.get(email) };
		const attempts = await Promise.all(
			[h.auth, instance()].map((service) =>
				service.handler(
					new Request(`${ORIGIN}/api/auth/email-link/verify`, {
						method: "POST",
						headers: { origin: ORIGIN, cookie, "content-type": "application/json" },
						body: JSON.stringify(body),
					}),
				),
			),
		);
		expect(attempts.filter((response) => response.ok)).toHaveLength(1);
		const session = await instance().api.getSession({ headers: new Headers({ cookie }) });
		expect(session?.user).toMatchObject({ id, email, emailVerified: true });
		const passkeys = await pool.query('SELECT "userId" FROM "passkey" WHERE "userId" = $1', [id]);
		expect(passkeys.rowCount).toBe(1);
		expect((await h.call(`${ROOT}/email/verify`, body, { cookie })).status).toBe(401);
		const returning = browser();
		const options = await returning.call(`${ROOT}/passkey/authentication-options`);
		const challenge = ((await options.json()) as { challenge: string }).challenge;
		expect(
			(
				await returning.call(`${ROOT}/passkey/authentication-verify`, {
					response: fixture.authentication(challenge, { rp: "account.example.test" }),
				})
			).status,
		).toBe(200);
		await expect((await returning.call(`${ROOT}/session`)).json()).resolves.toMatchObject({
			user: { id, email, emailVerified: true },
		});
	});

	it("allows only one of two accounts to claim the same email concurrently", async () => {
		const a = browser();
		const b = browser();
		const first = await a.signup();
		const second = await b.signup();
		const email = address();
		expect((await a.call(`${ROOT}/email/start`, { email })).status).toBe(200);
		const firstCode = codes.get(email);
		expect((await b.call(`${ROOT}/email/start`, { email })).status).toBe(200);
		const secondCode = codes.get(email);
		const responses = await Promise.all([
			a.call(`${ROOT}/email/verify`, { email, otp: firstCode }),
			b.call(`${ROOT}/email/verify`, { email, otp: secondCode }),
		]);
		expect(responses.map((response) => response.status).toSorted()).toEqual([200, 409]);
		const records = await pool.query(
			'SELECT "id", "email", "emailVerified" FROM "user" WHERE "id" = ANY($1::text[])',
			[[first.id, second.id]],
		);
		expect(
			records.rows.filter((record) => record.email === email && record.emailVerified),
		).toHaveLength(1);
		expect(
			records.rows.filter((record) => record.email === null && !record.emailVerified),
		).toHaveLength(1);
	});

	it("uses case-insensitive database uniqueness when a different account claims the email after OTP issuance", async () => {
		const a = browser();
		const b = browser();
		const first = await a.signup();
		const second = await b.signup();
		const email = address();
		expect((await a.call(`${ROOT}/email/start`, { email })).status).toBe(200);
		await pool.query('UPDATE "user" SET "email" = $1, "emailVerified" = true WHERE "id" = $2', [
			email.toUpperCase(),
			second.id,
		]);
		expect((await a.call(`${ROOT}/email/verify`, { email, otp: codes.get(email) })).status).toBe(
			409,
		);
		const user = await pool.query('SELECT "email", "emailVerified" FROM "user" WHERE "id" = $1', [
			first.id,
		]);
		expect(user.rows[0]).toEqual({ email: null, emailVerified: false });
	});

	it.each(["revoked", "stale", "expired", "expired-code"])(
		"rechecks the %s session inside the final write transaction",
		async (kind) => {
			const h = browser();
			const { id } = await h.signup();
			const session = await h.auth.api.getSession({ headers: new Headers({ cookie: h.header() }) });
			const sessionId = session!.session.id;
			if (kind === "revoked")
				await pool.query('DELETE FROM "session" WHERE "id" = $1', [sessionId]);
			if (kind === "stale")
				await pool.query(
					'UPDATE "session" SET "createdAt" = now() - interval \'16 minutes\' WHERE "id" = $1',
					[sessionId],
				);
			if (kind === "expired")
				await pool.query(
					'UPDATE "session" SET "expiresAt" = now() - interval \'1 minute\' WHERE "id" = $1',
					[sessionId],
				);
			await expect(
				createPostgresEmailLinkStore(pool).link({
					userId: id,
					sessionId,
					email: address(),
					expiresAt: new Date(Date.now() + (kind === "expired-code" ? -1000 : 60_000)),
				}),
			).rejects.toThrow();
			const user = await pool.query('SELECT "email" FROM "user" WHERE "id" = $1', [id]);
			expect(user.rows[0].email).toBeNull();
		},
	);
});
