/** All records are JSON serializable. Host integrations may use their own namespaced keys. */
export interface VegakeyApprovalState {
	records: Record<string, unknown>;
}
/**
 * Trusted persistence boundary. Transactions MUST be globally serializable across every service
 * instance sharing this namespace, commit all mutations together and roll back when work throws.
 * Hold the database lock through awaited work. A read followed by an unrelated write is unsafe.
 * Values and results must not retain mutable references into committed state.
 */
export interface VegakeyApprovalStore {
	transaction<T>(work: (state: VegakeyApprovalState) => Promise<T>): Promise<T>;
}
/** Testing only. Non-durable and confined to this process. Never selected by the service. */
export function createVegakeyApprovalMemoryStoreForTesting(): VegakeyApprovalStore {
	let state: VegakeyApprovalState = { records: {} };
	let tail: Promise<void> = Promise.resolve();
	return {
		transaction<T>(work: (draft: VegakeyApprovalState) => Promise<T>): Promise<T> {
			const run = tail.then(async () => {
				const draft = structuredClone(state);
				const result = await work(draft);
				const output = structuredClone(result);
				state = structuredClone(draft);
				return output;
			});
			tail = run.then(
				() => undefined,
				() => undefined,
			);
			return run;
		},
	};
}
