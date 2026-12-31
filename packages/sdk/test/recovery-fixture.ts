import type {
	PasskeyWalletRecoveryLock,
	PasskeyWalletRecoveryOptions,
	PasskeyWalletRecoveryRecord,
	PasskeyWalletRecoveryStore,
} from "../src/passkey-wallet/recovery-store";

/** Test-only durable storage model: commits snapshot inputs and reads never alias storage. */
export class MemoryRecoveryStore implements PasskeyWalletRecoveryStore {
	private readonly records = new Map<string, PasskeyWalletRecoveryRecord>();
	beforeCommit:
		| ((record: PasskeyWalletRecoveryRecord, operation: "create" | "write") => void)
		| undefined;

	async read(id: string) {
		return structuredClone(this.records.get(id) ?? null);
	}

	async list(scope: string) {
		return this.snapshots().filter((record) => record.scope === scope);
	}

	snapshots() {
		return structuredClone([...this.records.values()]);
	}

	private async commit(record: PasskeyWalletRecoveryRecord, operation: "create" | "write") {
		const snapshot = structuredClone(record);
		if (operation === "create" ? this.records.has(record.id) : !this.records.has(record.id))
			throw new Error(`Recovery ${operation} violates record existence`);
		this.beforeCommit?.(structuredClone(snapshot), operation);
		this.records.set(snapshot.id, snapshot);
	}

	create(record: PasskeyWalletRecoveryRecord) {
		return this.commit(record, "create");
	}

	write(record: PasskeyWalletRecoveryRecord) {
		return this.commit(record, "write");
	}
}

// Shared across fixtures and client instances, just as a browser-wide lock is shared.
const lockTails = new Map<string, Promise<void>>();
export const serializedRecoveryLock: PasskeyWalletRecoveryLock = async (name, signal, action) => {
	const previous = lockTails.get(name) ?? Promise.resolve();
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const tail = previous.then(() => gate);
	lockTails.set(name, tail);
	await previous;
	try {
		if (signal?.aborted) throw new DOMException("Operation aborted", "AbortError");
		return await action();
	} finally {
		release();
		if (lockTails.get(name) === tail) lockTails.delete(name);
	}
};

export function recoveryFixture(): PasskeyWalletRecoveryOptions & { store: MemoryRecoveryStore } {
	return { store: new MemoryRecoveryStore(), lock: serializedRecoveryLock };
}
