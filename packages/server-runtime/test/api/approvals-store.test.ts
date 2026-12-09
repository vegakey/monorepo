import { randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import {
	createMemoryApprovalStore,
	createPostgresApprovalStore,
	ensureVegakeyApprovalSchema,
} from "../../src/approvals/store";

describe("approval persistence", () => {
	it("serializes memory transactions, rolls back failures and isolates published references", async () => {
		const store = createMemoryApprovalStore({ count: 0, nested: { value: 1 } });
		await Promise.all(
			Array.from({ length: 24 }, () =>
				store.transaction(async (state) => {
					const count = state.count;
					await Promise.resolve();
					state.count = count + 1;
				}),
			),
		);
		await expect(
			store.transaction(async (state) => {
				state.count = -1;
				throw new Error("rollback");
			}),
		).rejects.toThrow("rollback");
		const result = await store.transaction((state) => state);
		result.nested.value = 99;
		expect(await store.transaction((state) => state)).toEqual({ count: 24, nested: { value: 1 } });
	});
	it("uses an explicit migration and holds the PostgreSQL row lock through awaited work", async () => {
		const calls: string[] = [];
		const release = vi.fn();
		const query = vi.fn(async (sql: string, values?: unknown[]) => {
			calls.push(sql);
			if (sql.startsWith("SELECT")) return { rows: [{ state: { count: 0 } }] };
			if (sql.startsWith("UPDATE")) expect(JSON.parse(values?.[1] as string)).toEqual({ count: 1 });
			return { rows: [] };
		});
		const client = { query, release } as unknown as PoolClient;
		const pool = { connect: async () => client, query } as unknown as Pool;
		const store = createPostgresApprovalStore({
			pool,
			namespace: "test",
			initial: () => ({ count: 0 }),
		});
		expect(calls).toEqual([]);
		await ensureVegakeyApprovalSchema(pool);
		expect(calls[0]).toContain("CREATE TABLE IF NOT EXISTS");
		calls.length = 0;
		await store.transaction(async (state) => {
			expect(calls.at(-1)).toContain("FOR UPDATE");
			await Promise.resolve();
			state.count++;
			expect(calls.some((sql) => sql === "COMMIT")).toBe(false);
		});
		expect(calls.at(-1)).toBe("COMMIT");
		expect(release).toHaveBeenCalledOnce();
		calls.length = 0;
		await expect(
			store.transaction(async (state) => {
				state.count++;
				throw new Error("failed");
			}),
		).rejects.toThrow("failed");
		expect(calls.at(-1)).toBe("ROLLBACK");
		expect(calls.some((sql) => sql.startsWith("UPDATE"))).toBe(false);
	});
});

// A real database is opt-in so unit checks never connect to an application's database.
describe.skipIf(!process.env.VEGAKEY_APPROVAL_TEST_DATABASE_URL)(
	"PostgreSQL approval transactions",
	() => {
		it("survives a store restart and serializes concurrent writers with rollback", async () => {
			const pool = new Pool({ connectionString: process.env.VEGAKEY_APPROVAL_TEST_DATABASE_URL });
			const namespace = `approval-test-${randomUUID()}`;
			try {
				await ensureVegakeyApprovalSchema(pool);
				const make = () =>
					createPostgresApprovalStore({ pool, namespace, initial: () => ({ count: 0 }) });
				const first = make();
				const second = make();
				await Promise.all(
					Array.from({ length: 16 }, (_, i) =>
						(i % 2 ? first : second).transaction(async (state) => {
							const count = state.count;
							await Promise.resolve();
							state.count = count + 1;
						}),
					),
				);
				await expect(
					first.transaction(async (state) => {
						state.count = -1;
						throw new Error("rollback");
					}),
				).rejects.toThrow();
				expect(await make().transaction((state) => state.count)).toBe(16);
			} finally {
				await pool.query("DELETE FROM vegakey_approval_state WHERE namespace = $1", [namespace]);
				await pool.end();
			}
		});
	},
);
