import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureAccountWalletSchema } from "../../src/api/auth/account-wallet-store";

const database = process.env.TEST_DATABASE_URL?.trim();
const actions = ["send", "revoke", "create"] as const;

describe.skipIf(!database)("wallet network migration on PostgreSQL", () => {
	let pool: Pool;
	let schema: string;

	beforeEach(async () => {
		schema = `wallet_network_test_${randomUUID().replaceAll("-", "")}`;
		pool = new Pool({ connectionString: database!, options: `-c search_path=${schema}` });
		await pool.query(`CREATE SCHEMA "${schema}"`);
		// Deliberately create the pre-network schema, with rows present before migration.
		await pool.query(`CREATE TABLE "user" (id text PRIMARY KEY);
			INSERT INTO "user" VALUES ('account'), ('other');
			CREATE TABLE vegakey_account_wallet (
				account_id text PRIMARY KEY REFERENCES "user" (id) ON DELETE CASCADE,
				operation_id text NOT NULL UNIQUE, passkey_id text NOT NULL,
				credential_id text NOT NULL, cose_public_key text NOT NULL,
				chain_state jsonb NOT NULL, approval jsonb NOT NULL,
				status text NOT NULL CHECK (status IN ('pending', 'ready')), receipt jsonb,
				created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
				CHECK ((status = 'ready') = (receipt IS NOT NULL))
			);
			CREATE TABLE vegakey_account_wallet_ceremony (
				id text PRIMARY KEY, account_id text NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
				session_id text NOT NULL, origin text NOT NULL, passkey_id text NOT NULL,
				credential_id text NOT NULL, cose_public_key text NOT NULL, challenge text NOT NULL,
				chain_state jsonb NOT NULL, expires_at timestamptz NOT NULL, consumed_at timestamptz
			)`);
		for (const action of actions) {
			await pool.query(`CREATE TABLE vegakey_account_wallet_${action} (
				operation_id text PRIMARY KEY, account_id text NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
				session_id text NOT NULL, origin text NOT NULL, intent jsonb NOT NULL, approval jsonb,
				status text NOT NULL CHECK (status IN ('awaiting', 'pending', 'confirmed', 'failed')),
				expires_at timestamptz NOT NULL, consumed_at timestamptz, signature text,
				created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
			);
			CREATE UNIQUE INDEX vegakey_account_wallet_${action}_pending
				ON vegakey_account_wallet_${action} (account_id) WHERE status IN ('awaiting', 'pending')`);
		}
	});

	afterEach(async () => {
		if (!pool) return;
		await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
		await pool.end();
	});

	async function wallet(
		operation: string,
		network = "chain-a",
		explicit?: string,
		account = "account",
	) {
		const columns = explicit === undefined ? "" : ",genesis_hash";
		const values = explicit === undefined ? "" : ",$4";
		await pool.query(
			`INSERT INTO vegakey_account_wallet
				(account_id,operation_id,passkey_id,credential_id,cose_public_key,chain_state,approval,status${columns})
				VALUES ($1,$2,'passkey','credential','public-key',$3,'{}','pending'${values})`,
			[
				account,
				operation,
				JSON.stringify({ genesisHash: network, transactions: [{ signed: "journal" }] }),
				...(explicit === undefined ? [] : [explicit]),
			],
		);
	}

	async function action(
		kind: (typeof actions)[number],
		operation: string,
		explicit?: string,
		account = "account",
	) {
		const columns = explicit === undefined ? "" : ",genesis_hash";
		const values = explicit === undefined ? "" : ",$3";
		await pool.query(
			`INSERT INTO vegakey_account_wallet_${kind}
				(operation_id,account_id,session_id,origin,intent,status,expires_at${columns})
				VALUES ($1,$2,'session','https://example.test','{"journal":["retained-wire"]}','pending',now()+interval '1 hour'${values})`,
			[operation, account, ...(explicit === undefined ? [] : [explicit])],
		);
	}

	async function ceremony(id: string, network = "chain-a", explicit?: string) {
		await pool.query(
			`INSERT INTO vegakey_account_wallet_ceremony
				(id,account_id,session_id,origin,passkey_id,credential_id,cose_public_key,challenge,chain_state,expires_at${explicit === undefined ? "" : ",genesis_hash"})
				VALUES ($1,'account','session','https://example.test','passkey','credential','public-key','challenge',$2,now()+interval '1 hour'${explicit === undefined ? "" : ",$3"})`,
			[id, JSON.stringify({ genesisHash: network }), ...(explicit === undefined ? [] : [explicit])],
		);
	}

	it("backfills every legacy journal, preserves data, and can run repeatedly", async () => {
		await wallet("wallet-a");
		await ceremony("ceremony-a");
		for (const kind of actions) await action(kind, `${kind}-a`);
		const before = (await pool.query("SELECT * FROM vegakey_account_wallet")).rows[0];
		await ensureAccountWalletSchema(pool);
		await ensureAccountWalletSchema(pool);
		expect((await pool.query("SELECT * FROM vegakey_account_wallet")).rows[0]).toEqual({
			...before,
			genesis_hash: "chain-a",
		});
		for (const table of [
			"vegakey_account_wallet_ceremony",
			...actions.map((kind) => `vegakey_account_wallet_${kind}`),
		]) {
			const { rows } = await pool.query(`SELECT genesis_hash FROM ${table}`);
			expect(rows).toEqual([{ genesis_hash: "chain-a" }]);
		}
		for (const kind of actions) {
			expect(
				(await pool.query(`SELECT intent FROM vegakey_account_wallet_${kind}`)).rows[0].intent,
			).toEqual({ journal: ["retained-wire"] });
		}
		const { rows } = await pool.query(
			`SELECT table_name, is_nullable FROM information_schema.columns
			WHERE table_schema = $1 AND column_name = 'genesis_hash' AND table_name <> 'vegakey_account_wallet_approval'`,
			[schema],
		);
		expect(rows).toHaveLength(5);
		expect(rows.every((row) => row.is_nullable === "NO")).toBe(true);
	});

	it("supports legacy inference, composite wallet keys, and immutable operation uniqueness", async () => {
		await ensureAccountWalletSchema(pool);
		await wallet("wallet-a");
		await ceremony("ceremony-a");
		for (const kind of actions) await action(kind, `${kind}-a`);
		await wallet("wallet-b", "chain-b");
		await expect(wallet("duplicate-network")).rejects.toMatchObject({ code: "23505" });
		await expect(wallet("wallet-a", "chain-c")).rejects.toMatchObject({ code: "23505" });
		await expect(wallet("mismatch", "chain-c", "chain-d")).rejects.toMatchObject({ code: "23514" });
		await expect(ceremony("mismatch", "chain-a", "chain-b")).rejects.toMatchObject({
			code: "23514",
		});
		await expect(
			pool.query(
				"UPDATE vegakey_account_wallet SET chain_state = '{}' WHERE operation_id = 'wallet-a'",
			),
		).rejects.toMatchObject({ code: "23514" });
		await expect(
			pool.query(
				"UPDATE vegakey_account_wallet_ceremony SET genesis_hash = 'wrong' WHERE id = 'ceremony-a'",
			),
		).rejects.toMatchObject({ code: "23514" });
		await pool.query(
			"UPDATE vegakey_account_wallet SET genesis_hash = NULL WHERE operation_id = 'wallet-a'",
		);
		expect(
			(
				await pool.query(
					"SELECT genesis_hash FROM vegakey_account_wallet WHERE operation_id = 'wallet-a'",
				)
			).rows,
		).toEqual([{ genesis_hash: "chain-a" }]);
		for (const kind of actions) {
			await expect(action(kind, `${kind}-ambiguous`)).rejects.toThrow(/missing or ambiguous/);
			await expect(action(kind, `${kind}-missing`, undefined, "other")).rejects.toThrow(
				/missing or ambiguous/,
			);
			await action(kind, `${kind}-b`, "chain-b");
			await expect(action(kind, `${kind}-duplicate`, "chain-b")).rejects.toMatchObject({
				code: "23505",
			});
			await expect(
				pool.query(
					`UPDATE vegakey_account_wallet_${kind} SET genesis_hash = NULL WHERE operation_id = $1`,
					[`${kind}-a`],
				),
			).rejects.toThrow(/missing or ambiguous/);
		}
		// Repeating the migration must also work with multiple pending networks.
		await ensureAccountWalletSchema(pool);
		expect(
			(await pool.query("SELECT count(*)::int AS count FROM vegakey_account_wallet")).rows[0].count,
		).toBe(2);
	});

	it("rejects missing legacy networks atomically and can resume after repair", async () => {
		await wallet("wallet-a");
		await pool.query("UPDATE vegakey_account_wallet SET chain_state = '{}'");
		await expect(ensureAccountWalletSchema(pool)).rejects.toMatchObject({ code: "23502" });
		const columns = await pool.query(
			`SELECT column_name FROM information_schema.columns
			WHERE table_schema = $1 AND table_name = 'vegakey_account_wallet' AND column_name = 'genesis_hash'`,
			[schema],
		);
		expect(columns.rows).toEqual([]);
		await pool.query(`UPDATE vegakey_account_wallet SET chain_state = '{"genesisHash":"chain-a"}'`);
		await action("send", "orphan", undefined, "other");
		await expect(ensureAccountWalletSchema(pool)).rejects.toThrow(/missing or ambiguous/);
		await wallet("other-wallet", "chain-b", undefined, "other");
		await ensureAccountWalletSchema(pool);
		expect((await pool.query("SELECT genesis_hash FROM vegakey_account_wallet_send")).rows).toEqual(
			[{ genesis_hash: "chain-b" }],
		);
	});

	it("refuses an ambiguous legacy action instead of selecting an arbitrary wallet", async () => {
		await wallet("wallet-a");
		await action("send", "send-a");
		// Simulate an older or interrupted rollout with wallet rows already split by network.
		await pool.query(`ALTER TABLE vegakey_account_wallet ADD COLUMN genesis_hash text;
			UPDATE vegakey_account_wallet SET genesis_hash = 'chain-a';
			ALTER TABLE vegakey_account_wallet DROP CONSTRAINT vegakey_account_wallet_pkey;
			ALTER TABLE vegakey_account_wallet ADD PRIMARY KEY (account_id, genesis_hash)`);
		await wallet("wallet-b", "chain-b", "chain-b");
		await expect(ensureAccountWalletSchema(pool)).rejects.toThrow(/missing or ambiguous/);
		expect(
			(await pool.query("SELECT count(*)::int AS count FROM vegakey_account_wallet")).rows[0].count,
		).toBe(2);
		expect(
			(await pool.query("SELECT intent FROM vegakey_account_wallet_send")).rows[0].intent,
		).toEqual({ journal: ["retained-wire"] });
		await pool.query(`ALTER TABLE vegakey_account_wallet_send ADD COLUMN genesis_hash text;
			UPDATE vegakey_account_wallet_send SET genesis_hash = 'chain-a'`);
		await ensureAccountWalletSchema(pool);
		await ensureAccountWalletSchema(pool);
	});
});
