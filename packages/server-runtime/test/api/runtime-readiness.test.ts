import type { Pool } from "pg";
import { describe, expect, it } from "vitest";

import { assertAuthSchema } from "../../src/api/runtime";
import { createApiServer } from "../../src/api/server";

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
	};
	const pool = {
		async query(sql: string, values?: [string[]]) {
			if (sql.includes("to_regclass(format")) {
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
