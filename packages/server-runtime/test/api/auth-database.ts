import type { Pool } from "pg";
import { ensureVegakeyAuthSupportSchema, type VegakeyAuth } from "../../src/api/auth";

/** Integration files share one isolated TEST_DATABASE_URL and serialize migrations. */
export async function migrateTestAuthDatabase(pool: Pool, auth: VegakeyAuth): Promise<void> {
	const client = await pool.connect();
	try {
		await client.query("SELECT pg_advisory_lock($1::bigint)", ["7432806130422"]);
		await ((await auth.$context) as { runMigrations(): Promise<void> }).runMigrations();
		await ensureVegakeyAuthSupportSchema(pool);
	} finally {
		await client.query("SELECT pg_advisory_unlock($1::bigint)", ["7432806130422"]);
		client.release();
	}
}
