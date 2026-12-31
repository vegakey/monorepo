export type LocalnetTransactionRecord = {
	readonly signature: string;
	readonly kind:
		| "grant"
		| "revoke"
		| "transfer"
		| "activate"
		| "enrollScopedSigner"
		| "revokeScopedSigners"
		| "execute";
	readonly lastValidBlockHeight: bigint;
	readonly requiredCommitment?: "confirmed" | "finalized";
};

export type LocalnetPendingTransaction = Pick<LocalnetTransactionRecord, "signature"> & {
	readonly kind: "grant" | "revoke" | "transfer" | "activate";
	readonly status: "pending" | "confirmed" | "failed";
};

export class LocalnetTransactionRecoveryError extends Error {
	constructor(
		readonly signature: string,
		options?: { cause?: unknown },
	) {
		super(
			"A wallet transaction still needs confirmation. Check Account activity before signing out.",
			options,
		);
		this.name = "LocalnetTransactionRecoveryError";
	}
}

export interface LocalnetTransactionStore {
	read(): Promise<LocalnetTransactionRecord | null>;
	/** Atomically rejects if any record already exists, including a corrupt record. */
	add(record: LocalnetTransactionRecord): Promise<void>;
	/** Atomically deletes only the exact record supplied. */
	remove(record: LocalnetTransactionRecord): Promise<void>;
}

type Reconcile = (input: {
	signature: string;
	lastValidBlockHeight: bigint;
	requiredCommitment?: "confirmed" | "finalized";
	signal?: AbortSignal | undefined;
}) => Promise<LocalnetPendingTransaction["status"]>;

export function createLocalnetTransactionJournal(
	store: LocalnetTransactionStore,
	reconcile: Reconcile,
) {
	let submittedRecord: LocalnetTransactionRecord | undefined;
	async function remove(record: LocalnetTransactionRecord): Promise<void> {
		await store.remove(record);
		if (submittedRecord && sameRecord(submittedRecord, record)) submittedRecord = undefined;
	}
	async function complete(signature: string): Promise<void> {
		if (!submittedRecord || submittedRecord.signature !== signature)
			throw new Error("The confirmed Localnet transaction does not match its saved record.");
		await remove(submittedRecord);
	}
	return {
		hasPending: async () => (await store.read()) !== null,
		assertClear: async (signal?: AbortSignal) => {
			signal?.throwIfAborted();
			const record = await store.read();
			signal?.throwIfAborted();
			if (record)
				throw new Error(
					`Open Manage account to check transaction ${record.signature} before trying again.`,
				);
		},
		/** Explicit sign-out can acknowledge a fresh terminal result without replaying the action. */
		reconcileForSignOut: async (signal?: AbortSignal) => {
			signal?.throwIfAborted();
			const record = await store.read();
			signal?.throwIfAborted();
			if (!record) return;
			try {
				const status = await reconcile({
					signature: record.signature,
					lastValidBlockHeight: record.lastValidBlockHeight,
					...(record.requiredCommitment ? { requiredCommitment: record.requiredCommitment } : {}),
					signal,
				});
				signal?.throwIfAborted();
				if (status === "pending") throw new LocalnetTransactionRecoveryError(record.signature);
				await remove(record);
			} catch (cause) {
				signal?.throwIfAborted();
				if (cause instanceof LocalnetTransactionRecoveryError) throw cause;
				throw new LocalnetTransactionRecoveryError(record.signature, { cause });
			}
		},
		beforeSubmit: async (record: LocalnetTransactionRecord) => {
			const exactRecord = validateRecord(record);
			await store.add(exactRecord);
			submittedRecord = exactRecord;
		},
		runConfirmedAction: async (operation: () => Promise<string>): Promise<string> => {
			const signature = await operation();
			// Any error before successful return retains the record, including confirmed cancellation.
			await complete(signature);
			return signature;
		},
		runOptionalConfirmedAction: async (
			operation: () => Promise<string | undefined>,
		): Promise<void> => {
			const signature = await operation();
			if (signature) await complete(signature);
			else if (submittedRecord)
				throw new Error("The Localnet action did not return its saved transaction signature.");
		},
		getPending: async (signal?: AbortSignal): Promise<LocalnetPendingTransaction | null> => {
			signal?.throwIfAborted();
			const record = await store.read();
			signal?.throwIfAborted();
			if (!record) return null;
			const status = await reconcile({
				signature: record.signature,
				lastValidBlockHeight: record.lastValidBlockHeight,
				...(record.requiredCommitment ? { requiredCommitment: record.requiredCommitment } : {}),
				signal,
			});
			signal?.throwIfAborted();
			const kind =
				record.kind === "enrollScopedSigner"
					? "grant"
					: record.kind === "revokeScopedSigners"
						? "revoke"
						: record.kind === "execute"
							? "transfer"
							: record.kind;
			return Object.freeze({ signature: record.signature, kind, status });
		},
		acknowledge: async (signature: string, signal?: AbortSignal) => {
			signal?.throwIfAborted();
			const record = await store.read();
			if (!record || record.signature !== signature)
				throw new Error("The saved Localnet transaction changed. Check it again.");
			const status = await reconcile({
				signature: record.signature,
				lastValidBlockHeight: record.lastValidBlockHeight,
				...(record.requiredCommitment ? { requiredCommitment: record.requiredCommitment } : {}),
				signal,
			});
			signal?.throwIfAborted();
			if (status === "pending")
				throw new Error(
					"The Localnet transaction is still pending. Check it again before continuing.",
				);
			await remove(record);
		},
	};
}

export function localnetTransactionStorageKey(
	origin: string,
	genesisHash: string,
	programAddress: string,
	walletAddress: string,
): string {
	return `transaction-v1:${JSON.stringify([origin, genesisHash, programAddress, walletAddress])}`;
}

function validateRecord(value: unknown): LocalnetTransactionRecord {
	if (!value || typeof value !== "object")
		throw new Error("The saved Localnet transaction is invalid. Its record was retained.");
	const record = value as Partial<LocalnetTransactionRecord>;
	if (
		typeof record.signature !== "string" ||
		!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(record.signature) ||
		(record.kind !== "grant" &&
			record.kind !== "revoke" &&
			record.kind !== "transfer" &&
			record.kind !== "activate" &&
			record.kind !== "enrollScopedSigner" &&
			record.kind !== "revokeScopedSigners" &&
			record.kind !== "execute") ||
		(record.requiredCommitment !== undefined &&
			record.requiredCommitment !== "confirmed" &&
			record.requiredCommitment !== "finalized") ||
		typeof record.lastValidBlockHeight !== "bigint" ||
		record.lastValidBlockHeight < 0n
	)
		throw new Error("The saved Localnet transaction is invalid. Its record was retained.");
	return Object.freeze({
		signature: record.signature,
		kind: record.kind,
		lastValidBlockHeight: record.lastValidBlockHeight,
		...(record.requiredCommitment ? { requiredCommitment: record.requiredCommitment } : {}),
	});
}

function sameRecord(left: LocalnetTransactionRecord, right: LocalnetTransactionRecord): boolean {
	return (
		left.signature === right.signature &&
		left.kind === right.kind &&
		left.lastValidBlockHeight === right.lastValidBlockHeight &&
		left.requiredCommitment === right.requiredCommitment
	);
}

export function createIndexedDBTransactionStore(
	openDatabase: () => Promise<IDBDatabase>,
	storeName: string,
	key: string,
): LocalnetTransactionStore {
	async function access(
		operation: "read" | "add" | "remove",
		supplied?: LocalnetTransactionRecord,
	): Promise<LocalnetTransactionRecord | null> {
		const database = await openDatabase();
		try {
			return await new Promise<LocalnetTransactionRecord | null>((resolve, reject) => {
				const transaction = database.transaction(
					storeName,
					operation === "read" ? "readonly" : "readwrite",
				);
				const store = transaction.objectStore(storeName);
				const request = store.get(key);
				let result: LocalnetTransactionRecord | null = null;
				let failure: unknown;
				request.addEventListener(
					"success",
					() => {
						try {
							const stored: unknown = request.result;
							result = stored === undefined ? null : validateRecord(stored);
							if (operation === "add") {
								if (result)
									throw new Error("A previous Localnet transaction still needs acknowledgement.");
								store.add(validateRecord(supplied), key);
							} else if (operation === "remove") {
								if (!result || !supplied || !sameRecord(result, supplied))
									throw new Error(
										"The saved Localnet transaction changed. Its record was retained.",
									);
								store.delete(key);
							}
						} catch (error) {
							failure = error;
							transaction.abort();
						}
					},
					{ once: true },
				);
				transaction.addEventListener("complete", () => resolve(result), { once: true });
				const failed = () =>
					reject(
						failure ??
							new Error(
								"The Localnet transaction record could not be read or saved. Existing records were retained.",
								{ cause: transaction.error },
							),
					);
				transaction.addEventListener("abort", failed, { once: true });
				transaction.addEventListener("error", failed, { once: true });
			});
		} finally {
			database.close();
		}
	}
	return {
		read: () => access("read"),
		add: async (record) => {
			await access("add", record);
		},
		remove: async (record) => {
			await access("remove", record);
		},
	};
}
