import { randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { assertAuthSchema } from "../../src/api/runtime";
import { createApiServer } from "../../src/api/server";
import { ensureAccountWalletSchema } from "../../src/api/auth/account-wallet-store";

/** Catalog fixture: all older auth requirements are present. */
function authCatalog() {
	const catalog = {
		approvalTable: true,
		revokeTable: true,
		createTable: true,
		deviceTable: true,
		deviceLimitTable: true,
		approvalTimestamp: true,
		acknowledgementTimestamp: true,
		passkeyAuthorityTables: true,
		networkColumns: new Map([
			["vegakey_account_wallet", true],
			["vegakey_account_wallet_ceremony", true],
			["vegakey_account_wallet_send", true],
			["vegakey_account_wallet_revoke", true],
			["vegakey_account_wallet_create", true],
		]),
		walletPrimaryKey: true,
		pendingIndexes: new Map([
			["vegakey_account_wallet_send", true],
			["vegakey_account_wallet_revoke", true],
			["vegakey_account_wallet_create", true],
		]),
	};
	const pool = {
		async query(sql: string, values?: [string[]]) {
			if (sql.includes("IS NOT NULL AS present")) {
				return {
					rows: values![0].map((name) => ({
						name,
						present:
							(name !== "vegakey_account_wallet_approval" || catalog.approvalTable) &&
							(name !== "vegakey_account_wallet_revoke" || catalog.revokeTable) &&
							(name !== "vegakey_account_wallet_create" || catalog.createTable) &&
							(name !== "vegakey_account_wallet_device" || catalog.deviceTable) &&
							(name !== "vegakey_account_wallet_device_limit" || catalog.deviceLimitTable) &&
							(!name.startsWith("vegakey_account_passkey_") || catalog.passkeyAuthorityTables),
					})),
				};
			}
			if (sql.includes("a.attname = 'genesis_hash'")) {
				return {
					rows: values![0].map((name) => ({ name, ready: catalog.networkColumns.get(name) })),
				};
			}
			if (sql.includes("c.contype = 'p'")) {
				return { rows: [{ ready: catalog.walletPrimaryKey }] };
			}
			if (sql.includes("i.indnkeyatts = 2")) {
				return {
					rows: values![0].map((name) => ({ name, ready: catalog.pendingIndexes.get(name) })),
				};
			}
			if (sql.includes("auth.vegakey_account_wallet_send") && sql.includes("approved_at")) {
				return { rows: [{ ready: catalog.approvalTimestamp }] };
			}
			if (sql.includes("auth.vegakey_account_wallet_send") && sql.includes("acknowledged_at")) {
				return { rows: [{ ready: catalog.acknowledgementTimestamp }] };
			}
			if (sql.includes("auth.passkey") || sql.includes("auth.user_email_casefold_unique")) {
				return { rows: [{ ready: true }] };
			}
			throw new Error("Unexpected auth catalog query");
		},
	} as unknown as Pool;
	const apiOrigin = "http://localhost:8788";
	const app = createApiServer({ apiOrigin, readiness: () => assertAuthSchema(pool) });
	return {
		catalog,
		ready: () => app.handle(new Request(`${apiOrigin}/health/ready`)),
	};
}

describe("durable wallet schema readiness", () => {
	it.each([
		"vegakey_account_wallet",
		"vegakey_account_wallet_ceremony",
		"vegakey_account_wallet_send",
		"vegakey_account_wallet_revoke",
		"vegakey_account_wallet_create",
	])("rejects a missing or unmigrated genesis column in %s", async (table) => {
		const { catalog, ready } = authCatalog();
		catalog.networkColumns.set(table, false);
		expect((await ready()).status).toBe(503);
		catalog.networkColumns.set(table, true);
		expect((await ready()).status).toBe(200);
	});
	it("rejects the legacy wallet primary key even with network columns present", async () => {
		const { catalog, ready } = authCatalog();
		catalog.walletPrimaryKey = false;
		expect((await ready()).status).toBe(503);
		catalog.walletPrimaryKey = true;
		expect((await ready()).status).toBe(200);
	});
	it.each([
		"vegakey_account_wallet_send",
		"vegakey_account_wallet_revoke",
		"vegakey_account_wallet_create",
	])("rejects an unmigrated pending index in %s", async (table) => {
		const { catalog, ready } = authCatalog();
		catalog.pendingIndexes.set(table, false);
		expect((await ready()).status).toBe(503);
		catalog.pendingIndexes.set(table, true);
		expect((await ready()).status).toBe(200);
	});
	it.each(["deviceTable", "deviceLimitTable"] as const)(
		"requires the device migration table %s before serving wallet actions",
		async (table) => {
			const { catalog, ready } = authCatalog();
			catalog[table] = false;
			const unavailable = await ready();
			expect(unavailable.status).toBe(503);
			await expect(unavailable.json()).resolves.toEqual({ status: "unavailable" });
			catalog[table] = true;
			expect((await ready()).status).toBe(200);
		},
	);
	it("requires the agent enrollment journal before serving wallet actions", async () => {
		const { catalog, ready } = authCatalog();
		catalog.createTable = false;
		expect((await ready()).status).toBe(503);
		catalog.createTable = true;
		expect((await ready()).status).toBe(200);
	});
	it("requires the revocation journal migration before serving wallet actions", async () => {
		const { catalog, ready } = authCatalog();
		catalog.revokeTable = false;
		expect((await ready()).status).toBe(503);
		catalog.revokeTable = true;
		expect((await ready()).status).toBe(200);
	});
	it("requires the passkey authority migration before serving management", async () => {
		const { catalog, ready } = authCatalog();
		catalog.passkeyAuthorityTables = false;
		expect((await ready()).status).toBe(503);
		catalog.passkeyAuthorityTables = true;
		expect((await ready()).status).toBe(200);
	});
	it("rejects the missing approval table and recovers when it becomes available", async () => {
		const { catalog, ready } = authCatalog();
		catalog.approvalTable = false;
		const unavailable = await ready();
		expect(unavailable.status).toBe(503);
		await expect(unavailable.json()).resolves.toEqual({ status: "unavailable" });
		catalog.approvalTable = true;
		expect((await ready()).status).toBe(200);
	});

	it("rejects a missing transfer approval timestamp even when every table exists", async () => {
		const { catalog, ready } = authCatalog();
		catalog.approvalTimestamp = false;
		const unavailable = await ready();
		expect(unavailable.status).toBe(503);
		await expect(unavailable.json()).resolves.toEqual({ status: "unavailable" });
		catalog.approvalTimestamp = true;
		expect((await ready()).status).toBe(200);
	});

	it("rejects a missing transfer acknowledgement timestamp", async () => {
		const { catalog, ready } = authCatalog();
		catalog.acknowledgementTimestamp = false;
		expect((await ready()).status).toBe(503);
		catalog.acknowledgementTimestamp = true;
		expect((await ready()).status).toBe(200);
	});

	it("accepts the complete auth schema", async () => {
		const response = await authCatalog().ready();
		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toEqual({ status: "ok" });
	});
});

const database = process.env.TEST_DATABASE_URL?.trim();
describe.skipIf(!database)("PostgreSQL wallet network schema readiness", () => {
	const schema = `wallet_readiness_test_${randomUUID().replaceAll("-", "")}`;
	let admin: Pool;
	let pool: Pool;
	let client: PoolClient;
	let catalog: Pool;
	beforeAll(async () => {
		admin = new Pool({ connectionString: database! });
		await admin.query(`CREATE SCHEMA "${schema}"`);
		pool = new Pool({ connectionString: database!, options: `-c search_path=${schema}` });
		await pool.query('CREATE TABLE "user" ("id" text PRIMARY KEY, "email" text)');
		await pool.query('CREATE UNIQUE INDEX "user_email_casefold_unique" ON "user" (lower(email))');
		await pool.query(
			'CREATE TABLE "passkey" ("id" text PRIMARY KEY, "credentialID" text UNIQUE, "lastUsedAt" timestamptz)',
		);
		for (const table of [
			"session",
			"account",
			"verification",
			"jwks",
			"oauthClient",
			"oauthAccessToken",
			"oauthRefreshToken",
			"oauthConsent",
			"vegakey_jwt_access_tokens",
			"vegakey_account_passkey_session",
			"vegakey_account_passkey_signin",
		]) {
			await pool.query(`CREATE TABLE "${table}" ()`);
		}
		// Exercise the real migration only inside this disposable test schema.
		await ensureAccountWalletSchema(pool);
	});
	beforeEach(async () => {
		client = await pool.connect();
		await client.query("BEGIN");
		catalog = {
			query: (sql: string, values?: unknown[]) =>
				client.query(
					sql.replaceAll("auth.", `"${schema}".`).replaceAll("'auth'", `'${schema}'`),
					values,
				),
		} as unknown as Pool;
	});
	afterEach(async () => {
		await client?.query("ROLLBACK");
		client?.release();
	});
	afterAll(async () => {
		await pool?.end();
		if (admin) {
			await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
			await admin.end();
		}
	});
	it("accepts the actual migrated wallet schema", async () => {
		await expect(assertAuthSchema(catalog)).resolves.toBeUndefined();
	});
	const networkTables = [
		"vegakey_account_wallet",
		"vegakey_account_wallet_ceremony",
		"vegakey_account_wallet_send",
		"vegakey_account_wallet_revoke",
		"vegakey_account_wallet_create",
	];
	it.each(
		networkTables.flatMap((table) =>
			["missing", "nullable", "wrong-type"].map((fault) => [table, fault]),
		),
	)("rejects a %s network column that is %s", async (table, fault) => {
		await expect(assertAuthSchema(catalog)).resolves.toBeUndefined();
		if (fault === "missing")
			await client.query(`ALTER TABLE "${table}" DROP COLUMN "genesis_hash" CASCADE`);
		if (fault === "nullable") {
			if (table === "vegakey_account_wallet")
				await client.query(`ALTER TABLE "${table}" DROP CONSTRAINT "vegakey_account_wallet_pkey"`);
			await client.query(`ALTER TABLE "${table}" ALTER COLUMN "genesis_hash" DROP NOT NULL`);
		}
		if (fault === "wrong-type")
			await client.query(`ALTER TABLE "${table}" ALTER COLUMN "genesis_hash" TYPE varchar`);
		await expect(assertAuthSchema(catalog)).rejects.toThrow("network columns");
	});
	it.each(["account_id", "genesis_hash, account_id", "account_id, genesis_hash, operation_id"])(
		"rejects the incorrect wallet primary key (%s)",
		async (columns) => {
			await expect(assertAuthSchema(catalog)).resolves.toBeUndefined();
			await client.query(
				'ALTER TABLE "vegakey_account_wallet" DROP CONSTRAINT "vegakey_account_wallet_pkey"',
			);
			await client.query(`ALTER TABLE "vegakey_account_wallet" ADD PRIMARY KEY (${columns})`);
			await expect(assertAuthSchema(catalog)).rejects.toThrow("network primary key");
		},
	);
	it.each(
		[
			"vegakey_account_wallet_send",
			"vegakey_account_wallet_revoke",
			"vegakey_account_wallet_create",
		].flatMap((table) =>
			["missing", "account-only", "not-unique", "missing-awaiting", "unconditional"].map(
				(fault) => [table, fault],
			),
		),
	)("rejects a %s pending index that is %s", async (table, fault) => {
		await expect(assertAuthSchema(catalog)).resolves.toBeUndefined();
		await client.query(`DROP INDEX "${table}_pending"`);
		if (fault !== "missing") {
			await client.query(`CREATE ${fault === "not-unique" ? "" : "UNIQUE"} INDEX "${table}_pending" ON "${table}"
					(${fault === "account-only" ? "account_id" : "account_id, genesis_hash"})
					${fault === "unconditional" ? "" : fault === "missing-awaiting" ? "WHERE status = 'pending'" : "WHERE status IN ('awaiting', 'pending')"}`);
		}
		await expect(assertAuthSchema(catalog)).rejects.toThrow("network pending indexes");
	});
});
