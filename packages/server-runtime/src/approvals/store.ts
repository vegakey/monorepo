import type { Pool, PoolClient } from "pg";

/** A transaction must isolate all authorization state and roll back on rejection. */
export interface ApprovalTransactionStore<State> {
	transaction<T>(run: (state: State) => T | Promise<T>): Promise<T>;
}

/** Test-only store. A failed transaction never publishes its working copy. */
export function createMemoryApprovalStore<State>(initial: State): ApprovalTransactionStore<State> {
	let committed = structuredClone(initial);
	let tail: Promise<void> = Promise.resolve();
	return {
		async transaction<T>(run: (state: State) => T | Promise<T>): Promise<T> {
			const previous = tail;
			let release!: () => void;
			tail = new Promise<void>((resolve) => {
				release = resolve;
			});
			await previous;
			try {
				const working = structuredClone(committed);
				const result = await run(working);
				const output = structuredClone(result);
				committed = structuredClone(working);
				return output;
			} finally {
				release();
			}
		},
	};
}

export const VEGAKEY_APPROVAL_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS vegakey_approval_state (
  namespace text PRIMARY KEY,
  state jsonb NOT NULL,
  revision bigint NOT NULL DEFAULT 0
);
`;

/** Explicit migration. Importing this module never connects or changes a database. */
export async function ensureVegakeyApprovalSchema(pool: Pick<Pool, "query">): Promise<void> {
	await pool.query(VEGAKEY_APPROVAL_SCHEMA_SQL);
}

/**
 * A locked namespace contains requests, credentials, sessions, grants and flow codes.
 * One database transaction is the authorization serialization boundary. This deliberately
 * favors a small deployment's correctness over sharding; use distinct namespaces only
 * for completely independent providers, never for individual requests or accounts.
 */
export function createPostgresApprovalStore<State>(options: {
	pool: Pick<Pool, "connect">;
	namespace: string;
	initial: () => State;
}): ApprovalTransactionStore<State> {
	if (!options.namespace) throw new TypeError("Approval store namespace is required");
	return {
		async transaction<T>(run: (state: State) => T | Promise<T>): Promise<T> {
			const client: PoolClient = await options.pool.connect();
			try {
				await client.query("BEGIN");
				await client.query(
					"INSERT INTO vegakey_approval_state(namespace, state) VALUES ($1, $2::jsonb) ON CONFLICT DO NOTHING",
					[options.namespace, JSON.stringify(options.initial())],
				);
				const rows = await client.query<{ state: State }>(
					"SELECT state FROM vegakey_approval_state WHERE namespace = $1 FOR UPDATE",
					[options.namespace],
				);
				const state = rows.rows[0]?.state;
				if (!state) throw new Error("Approval state is unavailable");
				const result = await run(state);
				const output = structuredClone(result);
				await client.query(
					"UPDATE vegakey_approval_state SET state = $2::jsonb, revision = revision + 1 WHERE namespace = $1",
					[options.namespace, JSON.stringify(state)],
				);
				await client.query("COMMIT");
				return output;
			} catch (error) {
				await client.query("ROLLBACK");
				throw error;
			} finally {
				client.release();
			}
		},
	};
}
