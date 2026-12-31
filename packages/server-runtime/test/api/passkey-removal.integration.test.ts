import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuthPool, createVegakeyAuth, type VegakeyAuth } from "../../src/api/auth";
import {
	createPostgresAccountPasskeyRemovalStore,
	type AccountPasskeyRevocation,
} from "../../src/api/auth/passkey-removal";
import { migrateTestAuthDatabase } from "./auth-database";
import { createPasskeyFixture } from "./passkey-fixture";

const database = process.env.TEST_DATABASE_URL?.trim();
const ORIGIN = "https://account.example.test";

describe.skipIf(!database)("PostgreSQL passkey removal integration contract", () => {
	let pool: ReturnType<typeof createAuthPool>;
	const users: string[] = [];
	const finalized = new Map<string, string>();
	let mutations = 0;
	// Test-only trusted chain stand-in. This does not implement the wallet program.
	const adapter: AccountPasskeyRevocation = {
		async getBinding(target) {
			return {
				...target,
				action: "revoke-account-passkey",
				programId: "test-program",
				genesisHash: "test-genesis",
				walletAddress: "test-wallet",
				credentialRecord: `record:${target.credentialId}`,
				enrollmentVersion: "1",
				operationId: `revoke:${target.accountId}:${target.passkeyId}:${target.credentialId}`,
			};
		},
		async prepare(binding) {
			return { binding, intent: `revoke:${binding.credentialRecord}:${binding.enrollmentVersion}` };
		},
		async revokeAndConfirm({ binding, intent }) {
			if (!finalized.has(binding.operationId)) {
				finalized.set(binding.operationId, `tx:${binding.operationId}`);
				mutations++;
			}
			return {
				binding,
				intent,
				status: "confirmed",
				commitment: "finalized",
				transactionId: finalized.get(binding.operationId)!,
			};
		},
	};
	function instance() {
		return createVegakeyAuth(
			{
				baseUrl: ORIGIN,
				apiAudience: `${ORIGIN}/api`,
				secret: "passkey-removal-integration-test-secret-32-bytes",
				trustedOrigins: [ORIGIN],
				passkeyRPID: "example.test",
				passkeyOrigins: [ORIGIN],
			},
			pool,
			{ accountPasskeyRevocation: adapter },
		);
	}
	beforeAll(async () => {
		pool = createAuthPool({
			connectionString: database!,
			applicationName: "passkey-removal-integration",
		});
		await pool.query('CREATE SCHEMA IF NOT EXISTS "auth"');
		await migrateTestAuthDatabase(pool, instance());
	});
	afterAll(async () => {
		await pool.query('DROP TRIGGER IF EXISTS "passkey_removal_failure_test" ON "passkey"');
		await pool.query('DROP FUNCTION IF EXISTS "passkey_removal_failure_test"()');
		await pool.query('DELETE FROM "user" WHERE "id" = ANY($1::text[])', [users]);
		await pool.end();
	});
	function browser() {
		const cookies = new Map<string, string>();
		const headers = () =>
			new Headers({
				origin: ORIGIN,
				cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
				"content-type": "application/json",
			});
		async function call(auth: VegakeyAuth, path: string, body?: unknown) {
			const response = await auth.handler(
				new Request(`${ORIGIN}/api/auth/passkey/${path}`, {
					headers: headers(),
					method: body === undefined ? "GET" : "POST",
					...(body === undefined ? {} : { body: JSON.stringify(body) }),
				}),
			);
			for (const cookie of response.headers.getSetCookie()) {
				const pair = cookie.split(";", 1)[0]!;
				const at = pair.indexOf("=");
				cookies.set(pair.slice(0, at), pair.slice(at + 1));
			}
			return response;
		}
		return { call, headers };
	}
	async function enrolled() {
		const auth = instance();
		const h = browser();
		const creation = (await (await h.call(auth, "signup-options")).json()) as {
			challenge: string;
			user: { id: string };
		};
		const id = Buffer.from(creation.user.id, "base64url").toString();
		users.push(id);
		const key = createPasskeyFixture();
		expect(
			(await h.call(auth, "signup-verify", { response: key.registration(creation.challenge) }))
				.status,
		).toBe(200);
		const row = (await pool.query('SELECT * FROM "passkey" WHERE "userId" = $1', [id])).rows[0]!;
		const session = await auth.api.getSession({ headers: h.headers() });
		return { ...h, auth, id, key, row, session: session! };
	}
	async function options(h: Awaited<ReturnType<typeof enrolled>>) {
		const response = await h.call(h.auth, "removal-options", {
			id: h.row.id,
			expectedAccountId: h.id,
		});
		expect(response.status).toBe(200);
		const prepared = (await response.json()) as { challenge: string };
		const durable = await pool.query(
			`SELECT count(*)::int AS count FROM "verification"
		 WHERE "identifier" LIKE 'passkey-removal:%' AND "value"::jsonb->>'challenge' = $1`,
			[prepared.challenge],
		);
		expect(durable.rows[0].count).toBe(1);
		return prepared;
	}
	async function rows(id: string) {
		return (await pool.query('SELECT * FROM "passkey" WHERE "userId" = $1', [id])).rows;
	}

	it("consumes a durable challenge once across independent auth instances", async () => {
		const h = await enrolled();
		const pending = await options(h);
		const headers = h.headers();
		const body = { id: h.row.id, response: h.key.authentication(pending.challenge) };
		const attempts = await Promise.all(
			[h.auth, instance()].map((auth) =>
				auth.handler(
					new Request(`${ORIGIN}/api/auth/passkey/delete-passkey`, {
						method: "POST",
						headers,
						body: JSON.stringify(body),
					}),
				),
			),
		);
		expect(attempts.filter((response) => response.ok)).toHaveLength(1);
		expect(await rows(h.id)).toHaveLength(0);
		expect((await h.call(instance(), "delete-passkey", body)).ok).toBe(false);
	});

	it("keeps the credential on database failure and retries the identical finalized enrollment", async () => {
		const h = await enrolled();
		const before = mutations;
		const pending = await options(h);
		await pool.query(`CREATE OR REPLACE FUNCTION "passkey_removal_failure_test"() RETURNS trigger LANGUAGE plpgsql AS $$
		 BEGIN IF OLD."userId" = '${h.id.replaceAll("'", "''")}' THEN RAISE EXCEPTION 'injected passkey deletion failure'; END IF; RETURN OLD; END $$`);
		await pool.query(
			'CREATE TRIGGER "passkey_removal_failure_test" BEFORE DELETE ON "passkey" FOR EACH ROW EXECUTE FUNCTION "passkey_removal_failure_test"()',
		);
		try {
			expect(
				(
					await h.call(h.auth, "delete-passkey", {
						id: h.row.id,
						response: h.key.authentication(pending.challenge),
					})
				).ok,
			).toBe(false);
			expect(await rows(h.id)).toHaveLength(1);
			expect((await rows(h.id))[0].counter).toBe(1);
			expect(mutations).toBe(before + 1);
		} finally {
			await pool.query('DROP TRIGGER "passkey_removal_failure_test" ON "passkey"');
			await pool.query('DROP FUNCTION "passkey_removal_failure_test"()');
		}
		const retry = await options(h);
		expect(retry.challenge).not.toBe(pending.challenge);
		expect(
			(
				await h.call(instance(), "delete-passkey", {
					id: h.row.id,
					response: h.key.authentication(retry.challenge, { counter: 2 }),
				})
			).status,
		).toBe(200);
		expect(mutations).toBe(before + 1);
		expect(await rows(h.id)).toHaveLength(0);
	});

	it("atomically rejects changed counters, missing sessions and expired deletion deadlines", async () => {
		const h = await enrolled();
		const store = createPostgresAccountPasskeyRemovalStore(pool);
		const input = {
			target: {
				accountId: h.id,
				passkeyId: h.row.id,
				credentialId: h.row.credentialID,
				publicKey: h.row.publicKey,
			},
			sessionId: h.session.session.id,
			expectedCounter: h.row.counter,
			expiresAt: new Date(Date.now() + 60_000),
		};
		await expect(store.remove({ ...input, expectedCounter: 999 })).rejects.toThrow();
		await expect(store.remove({ ...input, expiresAt: new Date(0) })).rejects.toThrow();
		await expect(
			store.recordApproval({
				...input,
				target: { ...input.target, publicKey: "wrong-key" },
				newCounter: 1,
			}),
		).rejects.toThrow();
		await store.recordApproval({ ...input, newCounter: 1 });
		expect((await rows(h.id))[0].counter).toBe(1);
		await expect(store.recordApproval({ ...input, newCounter: 2 })).rejects.toThrow();
		await expect(store.remove(input)).rejects.toThrow();
		await pool.query('DELETE FROM "session" WHERE "id" = $1', [h.session.session.id]);
		await expect(store.remove({ ...input, expectedCounter: 1 })).rejects.toThrow();
		await expect(
			store.recordApproval({ ...input, expectedCounter: 1, newCounter: 2 }),
		).rejects.toThrow();
		expect(await rows(h.id)).toHaveLength(1);
	});

	it("retains a root bound while a linked removal waits for the wallet lock", async () => {
		const h = await enrolled();
		const store = createPostgresAccountPasskeyRemovalStore(pool);
		const client = await pool.connect();
		let deletion: Promise<void> | undefined;
		try {
			await client.query("BEGIN");
			await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
				`vegakey-account-wallet-v1:${h.id}`,
			]);
			deletion = store.remove({
				target: {
					accountId: h.id,
					passkeyId: h.row.id,
					credentialId: h.row.credentialID,
					publicKey: h.row.publicKey,
				},
				sessionId: h.session.session.id,
				expectedCounter: h.row.counter,
				expiresAt: new Date(Date.now() + 60_000),
			});
			// Model a root binding committed after external revocation but before local deletion.
			await client.query(
				`INSERT INTO "vegakey_account_wallet"
				("account_id","operation_id","passkey_id","credential_id","cose_public_key","chain_state","approval","status")
				VALUES ($1,$2,$3,$4,$5,'{"genesisHash":"passkey-removal-test-genesis"}'::jsonb,'{}'::jsonb,'pending')`,
				[h.id, `root-race:${h.id}`, h.row.id, h.row.credentialID, h.row.publicKey],
			);
			await client.query("COMMIT");
			await expect(deletion).rejects.toThrow();
			expect(await rows(h.id)).toHaveLength(1);
		} finally {
			await client.query("ROLLBACK");
			client.release();
			await deletion?.catch(() => undefined);
		}
	});
});
