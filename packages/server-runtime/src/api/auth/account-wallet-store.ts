import type { Pool, PoolClient } from "pg";

/** Explicit migration only. Runtime construction never changes the auth schema. */
export async function ensureAccountWalletSchema(pool: Pick<Pool, "query">): Promise<void> {
	await pool.query(`CREATE TABLE IF NOT EXISTS "vegakey_account_wallet" (
		"account_id" text PRIMARY KEY REFERENCES "user" ("id") ON DELETE CASCADE,
		"operation_id" text NOT NULL UNIQUE,
		"passkey_id" text NOT NULL,
		"credential_id" text NOT NULL,
		"cose_public_key" text NOT NULL,
		"chain_state" jsonb NOT NULL,
		"approval" jsonb NOT NULL,
		"status" text NOT NULL CHECK ("status" IN ('pending', 'ready')),
		"receipt" jsonb,
		"created_at" timestamptz NOT NULL DEFAULT now(),
		"updated_at" timestamptz NOT NULL DEFAULT now(),
		CHECK (("status" = 'ready') = ("receipt" IS NOT NULL))
	)`);
	await pool.query(`CREATE TABLE IF NOT EXISTS "vegakey_account_wallet_ceremony" (
		"id" text PRIMARY KEY,
		"account_id" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
		"session_id" text NOT NULL,
		"origin" text NOT NULL,
		"passkey_id" text NOT NULL,
		"credential_id" text NOT NULL,
		"cose_public_key" text NOT NULL,
		"challenge" text NOT NULL,
		"chain_state" jsonb NOT NULL,
		"expires_at" timestamptz NOT NULL,
		"consumed_at" timestamptz
	)`);
	await pool.query(`CREATE TABLE IF NOT EXISTS "vegakey_account_wallet_send" (
		"operation_id" text PRIMARY KEY,
		"account_id" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
		"session_id" text NOT NULL,
		"origin" text NOT NULL,
		"intent" jsonb NOT NULL,
		"approval" jsonb,
		"status" text NOT NULL CHECK ("status" IN ('awaiting', 'pending', 'confirmed', 'failed')),
		"expires_at" timestamptz NOT NULL,
		"consumed_at" timestamptz,
		"signature" text,
		"created_at" timestamptz NOT NULL DEFAULT now(),
		"updated_at" timestamptz NOT NULL DEFAULT now()
	)`);
	await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS "vegakey_account_wallet_send_pending"
		ON "vegakey_account_wallet_send" ("account_id") WHERE "status" IN ('awaiting', 'pending')`);
	// Revocations retain the same proof and signed-wire lifecycle as transfers.
	// The account advisory lock excludes pending operations across both tables.
	await pool.query(`CREATE TABLE IF NOT EXISTS "vegakey_account_wallet_revoke" (
		"operation_id" text PRIMARY KEY,
		"account_id" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
		"session_id" text NOT NULL,
		"origin" text NOT NULL,
		"intent" jsonb NOT NULL,
		"approval" jsonb,
		"status" text NOT NULL CHECK ("status" IN ('awaiting', 'pending', 'confirmed', 'failed')),
		"expires_at" timestamptz NOT NULL,
		"consumed_at" timestamptz,
		"approved_at" timestamptz,
		"signature" text,
		"created_at" timestamptz NOT NULL DEFAULT now(),
		"updated_at" timestamptz NOT NULL DEFAULT now()
	)`);
	await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS "vegakey_account_wallet_revoke_pending"
		ON "vegakey_account_wallet_revoke" ("account_id") WHERE "status" IN ('awaiting', 'pending')`);
	await pool.query(`CREATE TABLE IF NOT EXISTS "vegakey_account_wallet_create" (
		"operation_id" text PRIMARY KEY,
		"account_id" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
		"session_id" text NOT NULL,
		"origin" text NOT NULL,
		"intent" jsonb NOT NULL,
		"approval" jsonb,
		"status" text NOT NULL CHECK ("status" IN ('awaiting', 'pending', 'confirmed', 'failed')),
		"expires_at" timestamptz NOT NULL,
		"consumed_at" timestamptz,
		"approved_at" timestamptz,
		"signature" text,
		"created_at" timestamptz NOT NULL DEFAULT now(),
		"updated_at" timestamptz NOT NULL DEFAULT now()
	)`);
	await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS "vegakey_account_wallet_create_pending"
		ON "vegakey_account_wallet_create" ("account_id") WHERE "status" IN ('awaiting', 'pending')`);
	// Device delivery retains public request metadata separately from native approval journals.
	await pool.query(`CREATE TABLE IF NOT EXISTS "vegakey_account_wallet_device" (
		"id" text PRIMARY KEY,
		"device_hash" text NOT NULL UNIQUE,
		"user_code" text NOT NULL UNIQUE,
		"request" jsonb NOT NULL,
		"source_origin" text,
		"state" text NOT NULL CHECK ("state" IN ('awaiting', 'approved', 'confirmed', 'denied', 'canceled', 'failed', 'acknowledged')),
		"account_id" text REFERENCES "user" ("id") ON DELETE CASCADE,
		"session_id" text,
		"operation_id" text UNIQUE REFERENCES "vegakey_account_wallet_create" ("operation_id"),
		"expires_at" timestamptz NOT NULL,
		"approved_at" timestamptz,
		"next_poll_at" timestamptz NOT NULL DEFAULT now(),
		"poll_interval" integer NOT NULL DEFAULT 5 CHECK ("poll_interval" BETWEEN 5 AND 60),
		"result" jsonb,
		"delivery_id" text,
		"result_expires_at" timestamptz,
		"acknowledged_at" timestamptz,
		"created_at" timestamptz NOT NULL DEFAULT clock_timestamp()
	)`);
	await pool.query(`CREATE INDEX IF NOT EXISTS "vegakey_account_wallet_device_expiry"
		ON "vegakey_account_wallet_device" ("expires_at")`);
	await pool.query(`CREATE INDEX IF NOT EXISTS "vegakey_account_wallet_device_active_key"
		ON "vegakey_account_wallet_device" (("request"->>'publicKey'))
		WHERE "state" IN ('awaiting', 'approved', 'confirmed')`);
	await pool.query(`CREATE TABLE IF NOT EXISTS "vegakey_account_wallet_device_limit" (
		"bucket" text PRIMARY KEY,
		"count" integer NOT NULL,
		"reset_at" timestamptz NOT NULL
	)`);
	await pool.query(`CREATE INDEX IF NOT EXISTS "vegakey_account_wallet_ceremony_expiry"
		ON "vegakey_account_wallet_ceremony" ("expires_at")`);
	await pool.query(`CREATE TABLE IF NOT EXISTS "vegakey_account_wallet_approval" (
		"operation_id" text PRIMARY KEY,
		"account_id" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
		"origin" text NOT NULL,
		"wallet_address" text NOT NULL,
		"genesis_hash" text NOT NULL,
		"approved_at" timestamptz NOT NULL DEFAULT clock_timestamp(),
		"approval" jsonb NOT NULL
	)`);
	await pool.query(`CREATE INDEX IF NOT EXISTS "vegakey_account_wallet_approval_account"
		ON "vegakey_account_wallet_approval" ("account_id", "approved_at" DESC)`);
	// Only the retained verified binding is evidence. Consumed ceremonies include failures.
	await pool.query(`INSERT INTO "vegakey_account_wallet_approval"
		("operation_id","account_id","origin","wallet_address","genesis_hash","approved_at","approval")
		SELECT "operation_id","account_id","approval"->>'origin',"chain_state"->>'vaultAddress',
			"chain_state"->>'genesisHash',"created_at","approval"->'response'
		FROM "vegakey_account_wallet"
		WHERE jsonb_typeof("approval"->'response') = 'object'
		AND jsonb_typeof("approval"->'origin') = 'string'
		ON CONFLICT ("operation_id") DO NOTHING`);
	await pool.query(`ALTER TABLE "vegakey_account_wallet_send"
		ADD COLUMN IF NOT EXISTS "approved_at" timestamptz`);
	await pool.query(`ALTER TABLE "vegakey_account_wallet_send"
		ADD COLUMN IF NOT EXISTS "acknowledged_at" timestamptz`);
	// Legacy rows have no verification-completion timestamp. Retain the server's
	// attempt time only when a successful verification actually stored its proof.
	await pool.query(`UPDATE "vegakey_account_wallet_send" SET "approved_at" = "consumed_at"
		WHERE "approved_at" IS NULL AND "approval" IS NOT NULL AND "approval" <> 'null'::jsonb
		AND "status" IN ('pending', 'confirmed', 'failed')`);
}

/**
 * A session advisory lock serializes independent API workers while short writes
 * commit before network I/O. A process crash releases the lock, not its journal.
 */
export async function withAccountWalletLock<T>(
	pool: Pick<Pool, "connect">,
	accountId: string,
	work: (client: PoolClient) => Promise<T>,
): Promise<T> {
	const client = await pool.connect();
	let locked = false;
	try {
		await client.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [
			`vegakey-account-wallet-v1:${accountId}`,
		]);
		locked = true;
		return await work(client);
	} finally {
		let releaseError: Error | undefined;
		if (locked) {
			try {
				await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [
					`vegakey-account-wallet-v1:${accountId}`,
				]);
			} catch (error) {
				releaseError = error instanceof Error ? error : new Error("Wallet lock release failed");
			}
		}
		// Never return a connection holding an advisory lock to the pool.
		client.release(releaseError);
	}
}
