import type { Pool } from "pg";
import {
	createVegakeyHostedApprovalRuntime,
	type VegakeyHostedApprovalRuntimeOptions,
} from "./runtime";
import { createPostgresApprovalStore } from "./store";

/** Run ensureVegakeyApprovalSchema explicitly during deployment before serving requests. */
export function createPostgresVegakeyApprovalRuntime(
	options: Omit<VegakeyHostedApprovalRuntimeOptions, "store"> & {
		pool: Pick<Pool, "connect">;
		namespace: string;
	},
) {
	const { pool, namespace, ...runtime } = options;
	return createVegakeyHostedApprovalRuntime({
		...runtime,
		store: createPostgresApprovalStore({ pool, namespace, initial: () => ({ records: {} }) }),
	});
}
