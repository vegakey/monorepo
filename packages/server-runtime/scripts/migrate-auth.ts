import { Pool } from "pg";

import { createAuthPool, createVegakeyAuth, ensureVegakeyAuthSupportSchema } from "../src/api/auth";
import { authConfigFromEnvironment, authPoolConfig, databasePoolConfig } from "./environment";

const migrationLockId = "7432806130422";

interface BetterAuthMigrationContext {
	runMigrations(): Promise<void>;
}

function isMigrationContext(value: unknown): value is BetterAuthMigrationContext {
	return (
		typeof value === "object" &&
		value !== null &&
		"runMigrations" in value &&
		typeof value.runMigrations === "function"
	);
}

async function migrateAuth(): Promise<void> {
	const bootstrapPool = new Pool(databasePoolConfig("vegakey-auth-schema-bootstrap"));
	const lockClient = await bootstrapPool.connect();
	let authPool: ReturnType<typeof createAuthPool> | undefined;

	try {
		await lockClient.query("SELECT pg_advisory_lock($1::bigint)", [migrationLockId]);
		await lockClient.query('CREATE SCHEMA IF NOT EXISTS "auth"');

		authPool = createAuthPool(authPoolConfig("vegakey-auth-migrations"));
		const searchPath = await authPool.query<{
			current_schema: string | null;
			search_path: string;
		}>("SELECT current_schema(), current_setting('search_path') AS search_path");
		const connection = searchPath.rows[0];

		if (connection?.current_schema !== "auth") {
			throw new Error(
				`Better Auth migration pool must use the auth schema; received search_path ${connection?.search_path ?? "unknown"}.`,
			);
		}

		const auth = createVegakeyAuth(authConfigFromEnvironment(), authPool);
		const context: unknown = await auth.$context;
		if (!isMigrationContext(context)) {
			throw new Error("The installed Better Auth version does not expose its migration runner.");
		}

		await context.runMigrations();
		await ensureVegakeyAuthSupportSchema(authPool);
		console.log('Better Auth migrations are current in PostgreSQL schema "auth".');
	} finally {
		await lockClient
			.query("SELECT pg_advisory_unlock($1::bigint)", [migrationLockId])
			.catch(() => undefined);
		lockClient.release();
		if (authPool) await authPool.end();
		await bootstrapPool.end();
	}
}

migrateAuth().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
});
