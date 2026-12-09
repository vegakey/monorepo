/** Recovery state contains retained assertions and exact signed transaction bytes. */
export type PasskeyWalletRecoveryRecord = {
	version: 1;
	id: string;
	scope: string;
	type: "authorization";
	data: unknown;
};

/**
 * Trusted host storage for sensitive recovery state. Implementations must acknowledge writes
 * only after durable commit, reject duplicate creates and missing writes, and never roll back
 * acknowledged state. Reads and lists must return independent structured clones; writes must
 * snapshot their inputs. Callers must never mutate records supplied to or returned by storage.
 * Keep this storage private to the trusted host; it is not safe for untrusted remote storage.
 */
export interface PasskeyWalletRecoveryStore {
	read(id: string): Promise<PasskeyWalletRecoveryRecord | null>;
	list(scope: string): Promise<PasskeyWalletRecoveryRecord[]>;
	create(record: PasskeyWalletRecoveryRecord): Promise<void>;
	write(record: PasskeyWalletRecoveryRecord): Promise<void>;
}

/** Serialize all users of a recovery scope, including other tabs and client instances. */
export type PasskeyWalletRecoveryLock = <T>(
	name: string,
	signal: AbortSignal | undefined,
	action: () => Promise<T>,
) => Promise<T>;

export interface PasskeyWalletRecoveryOptions {
	store: PasskeyWalletRecoveryStore;
	lock: PasskeyWalletRecoveryLock;
}

/** Browser-wide exclusive locking; absence of Web Locks is a hard failure. */
export const browserPasskeyWalletRecoveryLock: PasskeyWalletRecoveryLock = async (
	name,
	signal,
	action,
) => {
	if (typeof navigator === "undefined" || !navigator.locks)
		throw new Error("Passkey wallet recovery requires browser Web Locks support.");
	return navigator.locks.request(
		name,
		{ mode: "exclusive", ...(signal ? { signal } : {}) },
		action,
	);
};

/**
 * Dedicated IndexedDB recovery storage with strict transaction durability and no fallback.
 * Import and construction are SSR safe; operations require browser IndexedDB support.
 * Hosts must retain this database and prevent eviction, deletion, or restoration of old state.
 */
export function createPasskeyWalletRecoveryStore(): PasskeyWalletRecoveryStore {
	let database: Promise<IDBDatabase> | undefined;
	function open(): Promise<IDBDatabase> {
		return (database ??= new Promise((resolve, reject) => {
			if (typeof indexedDB === "undefined") {
				reject(new Error("Durable passkey wallet recovery storage requires IndexedDB."));
				return;
			}
			const request = indexedDB.open("vegakey-passkey-wallet-recovery", 1);
			let unavailable = false;
			request.addEventListener("upgradeneeded", () => {
				const store = request.result.createObjectStore("records", { keyPath: "id" });
				store.createIndex("scope", "scope");
			});
			request.addEventListener("success", () => {
				const db = request.result;
				if (unavailable) {
					db.close();
					return;
				}
				db.addEventListener("versionchange", () => db.close());
				resolve(db);
			});
			request.addEventListener("error", () => reject(request.error));
			request.addEventListener("blocked", () => {
				unavailable = true;
				reject(new Error("Close other tabs to open passkey wallet recovery storage."));
			});
		}));
	}

	async function transaction<T>(
		mode: IDBTransactionMode,
		action: (
			store: IDBObjectStore,
			result: (value: T) => void,
			fail: (error: Error) => void,
		) => void,
	): Promise<T> {
		const db = await open();
		return new Promise<T>((resolve, reject) => {
			const tx = db.transaction(
				"records",
				mode,
				mode === "readwrite" ? { durability: "strict" } : {},
			);
			let result: T;
			let failure: Error | undefined;
			const fail = (error: Error) => {
				failure = error;
				tx.abort();
			};
			tx.addEventListener("complete", () => resolve(result));
			tx.addEventListener("abort", () =>
				reject(failure ?? tx.error ?? new Error("Passkey wallet recovery storage did not commit.")),
			);
			tx.addEventListener("error", () =>
				reject(failure ?? tx.error ?? new Error("Passkey wallet recovery storage failed.")),
			);
			if (mode === "readwrite" && tx.durability !== "strict") {
				fail(new Error("Passkey wallet recovery requires strict durable storage."));
				return;
			}
			try {
				action(
					tx.objectStore("records"),
					(value) => {
						result = value;
					},
					fail,
				);
			} catch (error) {
				fail(error instanceof Error ? error : new Error(String(error)));
			}
		});
	}

	async function persist(record: PasskeyWalletRecoveryRecord, create: boolean): Promise<void> {
		const snapshot = structuredClone(record);
		await transaction<void>("readwrite", (store, _result, fail) => {
			if (create) {
				store.add(snapshot);
				return;
			}
			const request = store.getKey(snapshot.id);
			request.addEventListener("success", () => {
				if (request.result === undefined) {
					fail(new Error("Passkey wallet recovery record does not exist."));
					return;
				}
				try {
					store.put(snapshot);
				} catch (error) {
					fail(error instanceof Error ? error : new Error(String(error)));
				}
			});
		});
	}

	return {
		read: (id) =>
			transaction("readonly", (store, result) => {
				const request = store.get(id);
				request.addEventListener("success", () => result(request.result ?? null));
			}),
		list: (scope) =>
			transaction("readonly", (store, result) => {
				const request = store.index("scope").getAll(scope);
				request.addEventListener("success", () => result(request.result));
			}),
		create: (record) => persist(record, true),
		write: (record) => persist(record, false),
	};
}
