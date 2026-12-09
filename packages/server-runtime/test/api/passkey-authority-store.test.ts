import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	ACCOUNT_PASSKEY_AUTHORITY_FRESH_AGE_MS,
	createPostgresAccountPasskeyAuthorityStore,
	ensureAccountPasskeyAuthoritySchema,
	type AuthorityKey,
	type AuthoritySession,
	type RegistrationRecord,
} from "../../src/api/auth/passkey-authority-store";
import { createNativePasskeyFixture, NATIVE_ORIGIN } from "./native-passkey-fixture";

const database = process.env.TEST_DATABASE_URL?.trim();
const future = () => new Date(Date.now() + 60_000);

/** Real PostgreSQL transactions in a disposable schema, independent of auth migrations. */
describe.skipIf(!database)("PostgreSQL account passkey authority", () => {
	const schema = `passkey_authority_test_${randomUUID().replaceAll("-", "")}`;
	let admin: Pool;
	let pool: Pool;
	let session: AuthoritySession;
	let store: ReturnType<typeof createPostgresAccountPasskeyAuthorityStore>;
	beforeAll(async () => {
		admin = new Pool({ connectionString: database! });
		await admin.query(`CREATE SCHEMA "${schema}"`);
		pool = new Pool({ connectionString: database!, options: `-c search_path=${schema}`, max: 8 });
		await pool.query(
			`CREATE TABLE "user" ("id" text PRIMARY KEY, "email" text, "emailVerified" boolean NOT NULL)`,
		);
		await pool.query(
			`CREATE TABLE "session" ("id" text PRIMARY KEY, "userId" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE, "expiresAt" timestamptz NOT NULL)`,
		);
		await pool.query(`CREATE TABLE "passkey" (
			"id" text PRIMARY KEY, "userId" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
			"name" text, "credentialID" text UNIQUE NOT NULL, "publicKey" text NOT NULL, "counter" double precision NOT NULL,
			"deviceType" text, "backedUp" boolean, "transports" text, "aaguid" text, "createdAt" timestamptz
		)`);
		await pool.query(`CREATE TABLE "vegakey_account_wallet" (
			"account_id" text PRIMARY KEY REFERENCES "user"("id") ON DELETE CASCADE,
			"passkey_id" text NOT NULL, "credential_id" text NOT NULL, "cose_public_key" text NOT NULL,
			"status" text NOT NULL, "chain_state" jsonb NOT NULL
		)`);
		await ensureAccountPasskeyAuthoritySchema(pool);
		await ensureAccountPasskeyAuthoritySchema(pool);
	});
	afterAll(async () => {
		await pool?.end();
		if (admin) {
			await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
			await admin.end();
		}
	});
	beforeEach(async () => {
		await pool.query('TRUNCATE TABLE "user" CASCADE');
		session = { accountId: randomUUID(), sessionId: randomUUID(), origin: NATIVE_ORIGIN };
		await pool.query('INSERT INTO "user" VALUES ($1,NULL,false)', [session.accountId]);
		await pool.query(`INSERT INTO "session" VALUES ($1,$2,clock_timestamp() + interval '1 hour')`, [
			session.sessionId,
			session.accountId,
		]);
		store = createPostgresAccountPasskeyAuthorityStore(pool);
	});
	function record(id = randomUUID()): RegistrationRecord {
		const fixture = createNativePasskeyFixture("es256");
		return {
			id,
			userId: session.accountId,
			credentialID: fixture.id,
			publicKey: Buffer.from(fixture.credentialPublicKey).toString("base64"),
			counter: 0,
			deviceType: "singleDevice",
			backedUp: false,
			transports: "internal",
			aaguid: "",
			createdAt: new Date(),
		};
	}
	async function insertKey(key = record()): Promise<RegistrationRecord> {
		await pool.query(
			`INSERT INTO "passkey" ("id","userId","credentialID","publicKey","counter") VALUES ($1,$2,$3,$4,$5)`,
			[key.id, key.userId, key.credentialID, key.publicKey, key.counter],
		);
		return key;
	}
	async function bind(key: AuthorityKey, status = "ready") {
		const { extractNativePasskeyPublicKey } = await import("../../src/api/auth/native-passkey");
		const native = extractNativePasskeyPublicKey(Buffer.from(key.publicKey, "base64"));
		await pool.query(`INSERT INTO "vegakey_account_wallet" VALUES ($1,$2,$3,$4,$5,$6)`, [
			session.accountId,
			key.id,
			key.credentialID,
			key.publicKey,
			status,
			{
				algorithm: native.algorithm,
				rawPublicKeyBase64: Buffer.from(native.publicKey).toString("base64"),
				rpId: "example.test",
				origins: [session.origin],
			},
		]);
	}
	async function classify(key: AuthorityKey) {
		await pool.query('INSERT INTO "vegakey_account_passkey_signin" VALUES ($1,$2,$3,$4)', [
			key.id,
			key.userId,
			key.credentialID,
			key.publicKey,
		]);
	}
	async function count(
		table:
			| "passkey"
			| "session"
			| "vegakey_account_passkey_signin"
			| "vegakey_account_passkey_session",
	) {
		return Number((await pool.query(`SELECT count(*) AS count FROM "${table}"`)).rows[0].count);
	}

	it("grants no management authority to a live cookie alone", async () => {
		expect(await store.snapshot(session)).toEqual({ current: null, main: null, canManage: false });
		expect(await store.authorizeRegistration(session)).toEqual({ kind: "bootstrap" });
	});
	it("serializes competing bootstrap registrations and classifies only the committed key", async () => {
		const approved = await store.authorizeRegistration(session);
		const outcomes = await Promise.allSettled([
			store.register(session, approved, record()),
			store.register(session, approved, record()),
		]);
		expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
		expect(await count("passkey")).toBe(1);
		expect(await count("vegakey_account_passkey_signin")).toBe(1);
		expect((await store.snapshot(session)).canManage).toBe(false);
	});
	it("denies bootstrap for a retained binding even if all key rows disappeared", async () => {
		const main = await insertKey();
		await bind(main, "pending");
		await pool.query('DELETE FROM "passkey"');
		await expect(store.authorizeRegistration(session)).rejects.toThrow();
		await expect(store.register(session, { kind: "bootstrap" }, record())).rejects.toThrow();
		expect(await count("passkey")).toBe(0);
	});
	it.each(["expired", "wrong-account", "ineligible", "missing"])(
		"fails closed for %s sessions",
		async (kind) => {
			const main = await insertKey();
			await bind(main);
			await store.recordAuthentication(session, main);
			if (kind === "expired")
				await pool.query(
					`UPDATE "session" SET "expiresAt" = clock_timestamp() - interval '1 second'`,
				);
			if (kind === "wrong-account") session = { ...session, accountId: randomUUID() };
			if (kind === "ineligible")
				await pool.query(`UPDATE "user" SET "email" = 'unverified@example.test'`);
			if (kind === "missing") await pool.query('DELETE FROM "session"');
			await expect(store.snapshot(session)).rejects.toThrow();
			await expect(store.verify(session, main, 1, future())).rejects.toThrow();
		},
	);
	it("requires a ready exact native root and fresh same-origin proof", async () => {
		const main = await insertKey();
		await bind(main, "pending");
		await store.recordAuthentication(session, main);
		expect((await store.snapshot(session)).main).toBeNull();
		await pool.query(`UPDATE "vegakey_account_wallet" SET "status" = 'ready'`);
		expect((await store.snapshot(session)).canManage).toBe(true);
		expect(
			(await store.snapshot({ ...session, origin: "https://other.example.test" })).canManage,
		).toBe(false);
		await pool.query(
			`UPDATE "vegakey_account_passkey_session" SET "verified_at" = clock_timestamp() - interval '301 seconds'`,
		);
		expect((await store.snapshot(session)).canManage).toBe(false);
		await expect(store.authorizeRegistration(session)).rejects.toThrow();
		expect(ACCOUNT_PASSKEY_AUTHORITY_FRESH_AGE_MS).toBe(300_000);
	});
	it.each(["id", "credential", "cose", "algorithm", "raw"])(
		"rejects a retained root with changed %s",
		async (field) => {
			const main = await insertKey();
			await bind(main);
			await store.recordAuthentication(session, main);
			if (field === "id")
				await pool.query(`UPDATE "vegakey_account_wallet" SET "passkey_id" = 'different'`);
			if (field === "credential")
				await pool.query(`UPDATE "vegakey_account_wallet" SET "credential_id" = 'different'`);
			if (field === "cose")
				await pool.query(`UPDATE "vegakey_account_wallet" SET "cose_public_key" = 'different'`);
			if (field === "algorithm")
				await pool.query(
					`UPDATE "vegakey_account_wallet" SET "chain_state" = jsonb_set("chain_state", '{algorithm}', '"ml-dsa-44"')`,
				);
			if (field === "raw")
				await pool.query(
					`UPDATE "vegakey_account_wallet" SET "chain_state" = jsonb_set("chain_state", '{rawPublicKeyBase64}', '"different"')`,
				);
			expect((await store.snapshot(session)).main).toBeNull();
			await expect(store.authorizeRegistration(session)).rejects.toThrow();
		},
	);
	it.each(["absent", "pending", "ready"])(
		"verifies secondary identity with a %s wallet without granting management",
		async (wallet) => {
			const main = await insertKey();
			const secondary = await insertKey();
			if (wallet !== "absent") await bind(main, wallet);
			await store.verify(session, secondary, 1, future());
			const snapshot = await store.snapshot(session);
			expect(snapshot.current?.id).toBe(secondary.id);
			expect(snapshot.canManage).toBe(false);
			expect(
				(await pool.query('SELECT "counter" FROM "passkey" WHERE "id" = $1', [secondary.id]))
					.rows[0].counter,
			).toBe(1);
		},
	);
	it("does not grant authority to a secondary sign-in or a future proof timestamp", async () => {
		const main = await insertKey();
		const secondary = await insertKey();
		await bind(main);
		await store.recordAuthentication(session, secondary);
		expect((await store.snapshot(session)).current?.id).toBe(secondary.id);
		expect((await store.snapshot(session)).canManage).toBe(false);
		await store.recordAuthentication(session, main);
		await pool.query(
			`UPDATE "vegakey_account_passkey_session" SET "verified_at" = clock_timestamp() + interval '1 minute'`,
		);
		expect((await store.snapshot(session)).canManage).toBe(false);
	});
	it("requires retained RP and the complete origin list to match trusted configuration", async () => {
		const main = await insertKey();
		const secondary = await insertKey();
		await bind(main);
		await classify(secondary);
		await store.recordAuthentication(session, main);
		const configured = createPostgresAccountPasskeyAuthorityStore(pool, {
			expectedPasskeys: { rpID: "example.test", origins: [session.origin] },
		});
		expect((await configured.snapshot(session)).canManage).toBe(true);
		for (const expectedPasskeys of [
			{ rpID: "other.test", origins: [session.origin] },
			{ rpID: "example.test", origins: [session.origin, "https://other.example.test"] },
		]) {
			const changed = createPostgresAccountPasskeyAuthorityStore(pool, { expectedPasskeys });
			expect((await changed.snapshot(session)).main).toBeNull();
			await expect(changed.authorizeRegistration(session)).rejects.toThrow();
			expect(await changed.signInRemovalTarget(session, secondary.id)).toBeNull();
		}
	});
	it("rechecks exact proof time before registering and atomically rolls back a failed classification", async () => {
		const main = await insertKey();
		await bind(main);
		await store.recordAuthentication(session, main);
		const approved = await store.authorizeRegistration(session);
		await pool.query(
			`UPDATE "vegakey_account_passkey_session" SET "verified_at" = "verified_at" - interval '1 second'`,
		);
		await expect(store.register(session, approved, record())).rejects.toThrow();
		expect(await count("passkey")).toBe(1);
		const current = await store.authorizeRegistration(session);
		const secondary = record();
		await pool.query(
			`ALTER TABLE "vegakey_account_passkey_signin" ADD CONSTRAINT "reject_classification" CHECK (false) NOT VALID`,
		);
		try {
			await expect(store.register(session, current, secondary)).rejects.toThrow();
		} finally {
			await pool.query(
				`ALTER TABLE "vegakey_account_passkey_signin" DROP CONSTRAINT "reject_classification"`,
			);
		}
		expect(await count("passkey")).toBe(1);
		await store.register(session, current, secondary);
		expect(await count("passkey")).toBe(2);
		expect(await count("vegakey_account_passkey_signin")).toBe(1);
	});
	it("commits only one competing counter advance and keeps its provenance", async () => {
		const main = await insertKey();
		await bind(main);
		const outcomes = await Promise.allSettled([
			store.verify(session, main, 1, future()),
			store.verify(session, main, 2, future()),
		]);
		expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
		expect([1, 2]).toContain((await pool.query('SELECT "counter" FROM "passkey"')).rows[0].counter);
		expect((await store.snapshot(session)).canManage).toBe(true);
		await expect(store.recordAuthentication(session, main)).rejects.toThrow();
	});
	it("checks assertion expiry against PostgreSQL time and rejects counter regression", async () => {
		const main = await insertKey({ ...record(), counter: 3 });
		await bind(main);
		await expect(store.verify(session, main, 4, new Date(0))).rejects.toThrow();
		await expect(store.verify(session, main, 2, future())).rejects.toThrow();
		await expect(store.verify(session, main, 3, future())).rejects.toThrow();
		expect((await pool.query('SELECT "counter" FROM "passkey"')).rows[0].counter).toBe(3);
		expect(await count("vegakey_account_passkey_session")).toBe(0);
	});
	it("rolls counter back if provenance cannot commit", async () => {
		const main = await insertKey();
		await bind(main);
		await pool.query(
			`ALTER TABLE "vegakey_account_passkey_session" ADD CONSTRAINT "reject_proof" CHECK (false) NOT VALID`,
		);
		try {
			await expect(store.verify(session, main, 1, future())).rejects.toThrow();
		} finally {
			await pool.query(
				`ALTER TABLE "vegakey_account_passkey_session" DROP CONSTRAINT "reject_proof"`,
			);
		}
		expect((await pool.query('SELECT "counter" FROM "passkey"')).rows[0].counter).toBe(0);
	});
	it("rolls the counter back when the session expires between CAS and provenance", async () => {
		const main = await insertKey();
		await pool.query(`CREATE FUNCTION "expire_during_counter"() RETURNS trigger LANGUAGE plpgsql AS $$
			BEGIN UPDATE "session" SET "expiresAt" = clock_timestamp() - interval '1 second' WHERE "userId" = NEW."userId"; RETURN NEW; END $$`);
		await pool.query(
			`CREATE TRIGGER "expire_during_counter" AFTER UPDATE OF "counter" ON "passkey" FOR EACH ROW EXECUTE FUNCTION "expire_during_counter"()`,
		);
		try {
			await expect(store.verify(session, main, 1, future())).rejects.toThrow();
		} finally {
			await pool.query('DROP TRIGGER "expire_during_counter" ON "passkey"');
			await pool.query('DROP FUNCTION "expire_during_counter"()');
		}
		expect((await pool.query('SELECT "counter" FROM "passkey"')).rows[0].counter).toBe(0);
		expect(await count("vegakey_account_passkey_session")).toBe(0);
		await expect(store.snapshot(session)).resolves.toMatchObject({ canManage: false });
	});
	it("protects a pending root and never infers strict-mode classification", async () => {
		const main = await insertKey();
		const secondary = await insertKey();
		await bind(main, "pending");
		await classify(main);
		await expect(store.signInRemovalTarget(session, main.id)).rejects.toThrow();
		expect(await store.signInRemovalTarget(session, secondary.id)).toBeNull();
		expect(await store.signInRemovalTarget(session, "unknown")).toBeNull();
		expect(await count("vegakey_account_passkey_signin")).toBe(1);
	});
	it("classifies legacy keys only in trusted native mode after an exact ready root", async () => {
		const main = await insertKey();
		const secondary = await insertKey();
		await bind(main, "pending");
		const native = createPostgresAccountPasskeyAuthorityStore(pool, { nativeSignInOnly: true });
		expect(await native.signInRemovalTarget(session, secondary.id)).toBeNull();
		expect(await count("vegakey_account_passkey_signin")).toBe(0);
		await pool.query(`UPDATE "vegakey_account_wallet" SET "status" = 'ready'`);
		expect((await native.signInRemovalTarget(session, secondary.id))?.target.id).toBe(secondary.id);
		expect(await count("vegakey_account_passkey_signin")).toBe(1);
		await expect(native.signInRemovalTarget(session, main.id)).rejects.toThrow();
	});
	it("leaves a classified key without a native root to the configured custom removal flow", async () => {
		const secondary = await insertKey();
		await classify(secondary);
		expect(await store.signInRemovalTarget(session, secondary.id)).toBeNull();
		await expect(store.removeSignIn(session, secondary, secondary, 1, future())).rejects.toThrow();
		expect(await count("passkey")).toBe(1);
	});
	it("offers targeted removal without previous main proof but rejects changed classification", async () => {
		const main = await insertKey();
		const secondary = await insertKey();
		await bind(main);
		await classify(secondary);
		expect((await store.signInRemovalTarget(session, secondary.id))?.main.id).toBe(main.id);
		await pool.query(`UPDATE "vegakey_account_passkey_signin" SET "cose_public_key" = 'different'`);
		await expect(store.removeSignIn(session, secondary, main, 1, future())).rejects.toThrow();
		expect(await count("passkey")).toBe(2);
		expect(
			(await pool.query('SELECT "counter" FROM "passkey" WHERE "id" = $1', [main.id])).rows[0]
				.counter,
		).toBe(0);
	});
	it("atomically deletes the secondary key, revokes its sessions and records current main proof", async () => {
		const main = await insertKey();
		const secondary = await insertKey();
		await bind(main);
		await classify(secondary);
		await store.recordAuthentication(session, secondary);
		const other = { ...session, sessionId: randomUUID() };
		await pool.query(`INSERT INTO "session" VALUES ($1,$2,clock_timestamp() + interval '1 hour')`, [
			other.sessionId,
			other.accountId,
		]);
		await store.recordAuthentication(other, secondary);
		// Issued before provenance tracking existed: its signer is unknown.
		await pool.query(`INSERT INTO "session" VALUES ($1,$2,clock_timestamp() + interval '1 hour')`, [
			randomUUID(),
			session.accountId,
		]);
		const mainSession = { ...session, sessionId: randomUUID() };
		await pool.query(`INSERT INTO "session" VALUES ($1,$2,clock_timestamp() + interval '1 hour')`, [
			mainSession.sessionId,
			session.accountId,
		]);
		await store.recordAuthentication(mainSession, main);
		await store.removeSignIn(session, secondary, main, 1, future());
		expect(await count("passkey")).toBe(1);
		expect(await count("session")).toBe(2);
		expect(await count("vegakey_account_passkey_signin")).toBe(0);
		expect(await count("vegakey_account_passkey_session")).toBe(2);
		expect((await store.snapshot(session)).canManage).toBe(true);
		expect((await store.snapshot(mainSession)).canManage).toBe(true);
		await expect(store.snapshot(other)).rejects.toThrow();
	});
	it("rejects stale main counters at removal without deleting a target or its sessions", async () => {
		const main = await insertKey();
		const secondary = await insertKey();
		await bind(main);
		await classify(secondary);
		await store.verify(session, main, 1, future());
		await expect(store.removeSignIn(session, secondary, main, 2, future())).rejects.toThrow();
		expect(await count("passkey")).toBe(2);
		expect(await count("session")).toBe(1);
	});
	it("shares the wallet advisory lock before reading bootstrap inventory", async () => {
		const client = await pool.connect();
		try {
			await client.query("BEGIN");
			await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
				`vegakey-account-wallet-v1:${session.accountId}`,
			]);
			let finished = false;
			const pending = store.authorizeRegistration(session).finally(() => {
				finished = true;
			});
			// pg_locks is observed rather than relying on a timer to infer serialization.
			for (let attempt = 0; attempt < 100; attempt++) {
				const locks = await pool.query(
					`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
				);
				if (locks.rowCount) break;
				if (attempt === 99) throw new Error("Authority operation never waited for the wallet lock");
			}
			expect(finished).toBe(false);
			await client.query("COMMIT");
			expect(await pending).toEqual({ kind: "bootstrap" });
		} finally {
			await client.query("ROLLBACK");
			client.release();
		}
	});
});
