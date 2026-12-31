import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuthPool, createVegakeyAuth, type VegakeyAuth } from "../../src/api/auth";
import { createApiServer } from "../../src/api/server";
import { migrateTestAuthDatabase } from "./auth-database";
import { createNativePasskeyFixture, NATIVE_ORIGIN, NATIVE_RP } from "./native-passkey-fixture";

const database = process.env.TEST_DATABASE_URL?.trim();
const ROOT = "/api/v1/account";
type Fixture = ReturnType<typeof createNativePasskeyFixture>;
type ListedKey = {
	id: string;
	isMain: boolean;
	isCurrent: boolean;
	canManage: boolean;
	removable: boolean;
};

describe.skipIf(!database)("PostgreSQL passkey management HTTP composition", () => {
	let pool: ReturnType<typeof createAuthPool>;
	let auth: VegakeyAuth;
	const users: string[] = [];
	beforeAll(async () => {
		pool = createAuthPool({
			connectionString: database!,
			applicationName: "passkey-management-integration",
		});
		await pool.query('CREATE SCHEMA IF NOT EXISTS "auth"');
		auth = createVegakeyAuth(
			{
				baseUrl: NATIVE_ORIGIN,
				apiAudience: `${NATIVE_ORIGIN}/api`,
				secret: "passkey-management-integration-secret-at-least-32-bytes",
				trustedOrigins: [NATIVE_ORIGIN],
				passkeyRPID: NATIVE_RP,
				passkeyOrigins: [NATIVE_ORIGIN],
			},
			pool,
		);
		await migrateTestAuthDatabase(pool, auth);
	}, 30_000);

	afterAll(async () => {
		try {
			await pool?.query('DELETE FROM "user" WHERE "id" = ANY($1::text[])', [users]);
		} finally {
			await pool?.end();
		}
	});

	function browser() {
		const app = createApiServer({
			apiOrigin: NATIVE_ORIGIN,
			auth,
			allowedOrigins: [NATIVE_ORIGIN],
		});
		const cookies = new Map<string, string>();
		const headers = () =>
			new Headers({
				origin: NATIVE_ORIGIN,
				cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join("; "),
			});
		async function call(path: string, body?: unknown) {
			const requestHeaders = headers();
			if (body !== undefined) requestHeaders.set("content-type", "application/json");
			const response = await app.handle(
				new Request(`${NATIVE_ORIGIN}${path}`, {
					method: body === undefined ? "GET" : "POST",
					headers: requestHeaders,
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

	async function signIn(client: ReturnType<typeof browser>, fixture: Fixture, counter: number) {
		const offered = await client.call(`${ROOT}/passkey/authentication-options`);
		expect(offered.status).toBe(200);
		const { challenge } = (await offered.json()) as { challenge: string };
		const response = await client.call(`${ROOT}/passkey/authentication-verify`, {
			response: fixture.authentication(challenge, { counter }),
		});
		expect(response.status).toBe(200);
		const session = await auth.api.getSession({ headers: client.headers() });
		expect(session).not.toBeNull();
		return session!;
	}

	it.each(["es256", "ml-dsa-44"] as const)(
		"composes legacy secondary management with the exact %s main key",
		async (algorithm) => {
			const signup = browser();
			const main = createNativePasskeyFixture(algorithm);
			const legacy = createNativePasskeyFixture(algorithm);
			const offered = await signup.call(`${ROOT}/passkey/signup-options?algorithm=${algorithm}`);
			expect(offered.status).toBe(200);
			const creation = (await offered.json()) as { challenge: string; user: { id: string } };
			const accountId = Buffer.from(creation.user.id, "base64url").toString();
			users.push(accountId);
			const created = await signup.call(`${ROOT}/passkey/signup-verify`, {
				response: main.registration(creation.challenge, { fmt: "none" }),
				name: "Main",
			});
			expect(created.status).toBe(200);
			const { passkeyId: mainId } = (await created.json()) as { passkeyId: string };
			expect(mainId).toEqual(expect.any(String));
			const signupSession = await auth.api.getSession({ headers: signup.headers() });
			expect(signupSession?.user.id).toBe(accountId);
			expect(
				(
					await pool.query(
						'SELECT "passkey_id" FROM "vegakey_account_passkey_session" WHERE "session_id" = $1',
						[signupSession!.session.id],
					)
				).rows,
			).toEqual([]);
			expect(
				(
					await pool.query(
						'SELECT "passkey_id" FROM "vegakey_account_passkey_signin" WHERE "passkey_id" = $1',
						[mainId],
					)
				).rows,
			).toEqual([{ passkey_id: mainId }]);

			// Test-only retained ready binding: no RPC, deployment or wallet transaction is exercised.
			// The real authority store must match this binding against the registered COSE root.
			await pool.query(
				`INSERT INTO "vegakey_account_wallet"
			("account_id","operation_id","passkey_id","credential_id","cose_public_key","chain_state","approval","status","receipt")
			SELECT "userId",$2,"id","credentialID","publicKey",$3::jsonb,'{}'::jsonb,'ready','{}'::jsonb
			FROM "passkey" WHERE "id" = $1 AND "userId" = $4`,
				[
					mainId,
					randomUUID(),
					JSON.stringify({
						genesisHash: "passkey-management-test-genesis",
						algorithm,
						rawPublicKeyBase64: Buffer.from(main.publicKey).toString("base64"),
						rpId: NATIVE_RP,
						origins: [NATIVE_ORIGIN],
					}),
					accountId,
				],
			);
			const signupKeys = await (await signup.call(`${ROOT}/passkeys`)).json();
			expect(signupKeys).toEqual([
				expect.objectContaining({
					id: mainId,
					isMain: true,
					isCurrent: false,
					canManage: false,
					lastVerifiedAt: null,
					removable: false,
				}),
			]);
			// Registration with none attestation creates no possession proof. A real
			// returning assertion establishes provenance for this browser's new session.
			const rootSession = await signIn(signup, main, 1);
			expect(rootSession.session.id).not.toBe(signupSession!.session.id);
			const legacyId = randomUUID();
			await pool.query(
				`INSERT INTO "passkey"
			("id","userId","name","credentialID","publicKey","counter","deviceType","backedUp","transports","aaguid","createdAt")
			VALUES ($1,$2,'Legacy device',$3,$4,0,'singleDevice',false,'internal','00000000-0000-0000-0000-000000000000',now())`,
				[
					legacyId,
					accountId,
					legacy.id,
					Buffer.from(legacy.credentialPublicKey).toString("base64"),
				],
			);
			expect(
				(
					await pool.query(
						'SELECT 1 FROM "vegakey_account_passkey_signin" WHERE "passkey_id" = $1',
						[legacyId],
					)
				).rowCount,
			).toBe(0);

			const active = browser();
			const activeSession = await signIn(active, legacy, 1);
			expect(activeSession.user.id).toBe(accountId);
			const before = (await (await active.call(`${ROOT}/passkeys`)).json()) as ListedKey[];
			expect(before).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						id: legacyId,
						isMain: false,
						isCurrent: true,
						canManage: false,
						removable: true,
					}),
					expect.objectContaining({
						id: mainId,
						isMain: true,
						isCurrent: false,
						canManage: false,
						removable: false,
					}),
				]),
			);
			// The default native runtime classifies the legacy row using its exact live identity.
			expect(
				(
					await pool.query(
						'SELECT "credential_id","cose_public_key" FROM "vegakey_account_passkey_signin" WHERE "passkey_id" = $1 AND "account_id" = $2',
						[legacyId, accountId],
					)
				).rows,
			).toEqual([
				{
					credential_id: legacy.id,
					cose_public_key: Buffer.from(legacy.credentialPublicKey).toString("base64"),
				},
			]);
			const denied = await active.call(`${ROOT}/passkey/registration-options`);
			expect(denied.status).toBe(403);
			await expect(denied.json()).resolves.toMatchObject({
				error: { code: "main_verification_required" },
			});

			// Keep another real cookie session from the old secondary to check revocation later.
			const oldTarget = browser();
			const oldSession = await signIn(oldTarget, legacy, 2);
			const unknownSessionId = randomUUID();
			await pool.query(
				`INSERT INTO "session" ("id","userId","token","expiresAt","createdAt","updatedAt","ipAddress","userAgent")
			SELECT $1,"userId",$2,"expiresAt",now(),now(),"ipAddress","userAgent" FROM "session" WHERE "id" = $3`,
				[unknownSessionId, randomUUID(), activeSession.session.id],
			);
			expect(
				(
					await pool.query(
						'SELECT 1 FROM "vegakey_account_passkey_session" WHERE "session_id" = $1',
						[unknownSessionId],
					)
				).rowCount,
			).toBe(0);

			const verification = await active.call(`${ROOT}/passkey/verification-options`, {
				id: mainId,
				expectedAccountId: accountId,
			});
			expect(verification.status).toBe(200);
			const approval = (await verification.json()) as {
				challenge: string;
				allowCredentials: { id: string; type: string }[];
			};
			expect(approval.allowCredentials).toEqual([{ id: main.id, type: "public-key" }]);
			const verified = await active.call(`${ROOT}/passkey/verification-verify`, {
				id: mainId,
				expectedAccountId: accountId,
				response: main.authentication(approval.challenge, { counter: 2 }),
			});
			expect(verified.status).toBe(200);
			await expect(verified.json()).resolves.toEqual({ verified: true, id: mainId });
			expect((await auth.api.getSession({ headers: active.headers() }))?.session.id).toBe(
				activeSession.session.id,
			);
			expect(await (await active.call(`${ROOT}/passkeys`)).json()).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						id: mainId,
						isMain: true,
						isCurrent: true,
						canManage: true,
						removable: false,
					}),
					expect.objectContaining({
						id: legacyId,
						isMain: false,
						isCurrent: false,
						canManage: true,
						removable: true,
					}),
				]),
			);

			const additional = createNativePasskeyFixture(algorithm);
			const registration = await active.call(
				`${ROOT}/passkey/registration-options?algorithm=${algorithm}`,
			);
			expect(registration.status).toBe(200);
			const registrationOptions = (await registration.json()) as { challenge: string };
			const registered = await active.call(`${ROOT}/passkey/registration-verify`, {
				response: additional.registration(registrationOptions.challenge),
				name: "Added device",
			});
			expect(registered.status).toBe(200);
			const added = (
				await pool.query('SELECT "id" FROM "passkey" WHERE "credentialID" = $1 AND "userId" = $2', [
					additional.id,
					accountId,
				])
			).rows[0]!;
			expect(added).toBeDefined();
			expect(
				(
					await pool.query(
						'SELECT 1 FROM "vegakey_account_passkey_signin" WHERE "passkey_id" = $1',
						[added.id],
					)
				).rowCount,
			).toBe(1);

			const removal = await active.call(`${ROOT}/passkey/removal-options`, {
				id: legacyId,
				expectedAccountId: accountId,
			});
			expect(removal.status).toBe(200);
			const removalOptions = (await removal.json()) as {
				challenge: string;
				allowCredentials: { id: string; type: string }[];
			};
			expect(removalOptions.allowCredentials).toEqual([{ id: main.id, type: "public-key" }]);
			const removed = await active.call(`${ROOT}/passkey/remove`, {
				id: legacyId,
				expectedAccountId: accountId,
				response: main.authentication(removalOptions.challenge, { counter: 3 }),
			});
			expect(removed.status).toBe(200);
			await expect(removed.json()).resolves.toEqual({
				status: true,
				removal: { confirmed: true, kind: "sign-in", passkeyId: legacyId },
			});
			expect(
				(
					await pool.query(
						'SELECT "id","counter" FROM "passkey" WHERE "userId" = $1 ORDER BY "id"',
						[accountId],
					)
				).rows,
			).toEqual(
				expect.arrayContaining([
					{ id: mainId, counter: 3 },
					{ id: added.id, counter: 0 },
				]),
			);
			expect(
				(await pool.query('SELECT 1 FROM "passkey" WHERE "id" = $1', [legacyId])).rowCount,
			).toBe(0);
			expect(
				(
					await pool.query(
						'SELECT 1 FROM "vegakey_account_passkey_signin" WHERE "passkey_id" = $1',
						[legacyId],
					)
				).rowCount,
			).toBe(0);
			expect(
				(await pool.query('SELECT "id" FROM "session" WHERE "userId" = $1', [accountId])).rows
					.map((row) => row.id)
					.toSorted(),
			).toEqual([rootSession.session.id, activeSession.session.id].toSorted());
			expect(
				(
					await pool.query('SELECT 1 FROM "session" WHERE "id" = ANY($1::text[])', [
						[oldSession.session.id, unknownSessionId, signupSession!.session.id],
					])
				).rowCount,
			).toBe(0);
			expect(await auth.api.getSession({ headers: oldTarget.headers() })).toBeNull();
			expect((await auth.api.getSession({ headers: active.headers() }))?.session.id).toBe(
				activeSession.session.id,
			);
			expect((await auth.api.getSession({ headers: signup.headers() }))?.session.id).toBe(
				rootSession.session.id,
			);
			const protectedMain = await active.call(`${ROOT}/passkey/removal-options`, {
				id: mainId,
				expectedAccountId: accountId,
			});
			expect(protectedMain.ok).toBe(false);
			expect(
				(
					await pool.query(
						'SELECT "passkey_id" FROM "vegakey_account_wallet" WHERE "account_id" = $1',
						[accountId],
					)
				).rows,
			).toEqual([{ passkey_id: mainId }]);
			expect(
				(
					await pool.query('SELECT count(*)::int AS count FROM "passkey" WHERE "userId" = $1', [
						accountId,
					])
				).rows[0].count,
			).toBe(2);
		},
		30_000,
	);
});
