export interface NativeWalletSessionStore<T> {
	read(scope: string): Promise<T | null>;
	write(scope: string, value: T): Promise<void>;
	withLock<R>(scope: string, run: () => Promise<R>): Promise<R>;
}

const DEFAULT_DATABASE_NAME = "vegakey-native-wallet-sessions";
const STORE_NAME = "sessions";
const STORAGE_TIMEOUT_MS = 10_000;

/** Stores session keys and journals through IndexedDB structured cloning. */
export function createNativeWalletSessionStore<T>({
	databaseName = DEFAULT_DATABASE_NAME,
}: { databaseName?: string } = {}): NativeWalletSessionStore<T> {
	async function open(): Promise<IDBDatabase> {
		if (!globalThis.indexedDB) throw new Error("IndexedDB is not available");
		return new Promise((resolve, reject) => {
			const request = globalThis.indexedDB.open(databaseName, 1);
			let settled = false;
			const timeout = setTimeout(
				() => fail(new Error("Session storage did not open in time")),
				STORAGE_TIMEOUT_MS,
			);
			function fail(error: unknown) {
				settled = true;
				clearTimeout(timeout);
				reject(error);
			}
			request.addEventListener("upgradeneeded", () => {
				if (!request.result.objectStoreNames.contains(STORE_NAME)) {
					request.result.createObjectStore(STORE_NAME);
				}
			});
			request.addEventListener("error", () =>
				fail(request.error ?? new Error("Session storage could not open")),
			);
			request.addEventListener("blocked", () =>
				fail(new Error("Session storage upgrade is blocked")),
			);
			request.addEventListener("success", () => {
				const database = request.result;
				if (settled) {
					database.close();
					return;
				}
				settled = true;
				clearTimeout(timeout);
				database.addEventListener("versionchange", () => database.close());
				resolve(database);
			});
		});
	}

	return {
		async read(scope) {
			const database = await open();
			try {
				return await new Promise<T | null>((resolve, reject) => {
					const transaction = database.transaction(STORE_NAME, "readonly");
					const timeout = setTimeout(() => {
						reject(new Error("Session storage read did not finish in time"));
						try {
							transaction.abort();
						} catch {
							// A completed transaction may still have its completion event queued.
						}
					}, STORAGE_TIMEOUT_MS);
					let value: T | null = null;
					transaction.addEventListener("complete", () => {
						clearTimeout(timeout);
						resolve(value);
					});
					transaction.addEventListener("abort", () => {
						clearTimeout(timeout);
						reject(transaction.error ?? new Error("Session storage read was aborted"));
					});
					const request = transaction.objectStore(STORE_NAME).get(scope);
					request.addEventListener("success", () => {
						value = (request.result as T | undefined) ?? null;
					});
				});
			} finally {
				database.close();
			}
		},
		async write(scope, value) {
			const database = await open();
			try {
				await new Promise<void>((resolve, reject) => {
					const transaction = database.transaction(STORE_NAME, "readwrite", {
						durability: "strict",
					});
					const timeout = setTimeout(() => {
						reject(new Error("Session storage write did not finish in time"));
						try {
							transaction.abort();
						} catch {
							// A committing transaction cannot be aborted. Its outcome remains unknown.
						}
					}, STORAGE_TIMEOUT_MS);
					transaction.addEventListener("complete", () => {
						clearTimeout(timeout);
						resolve();
					});
					transaction.addEventListener("abort", () => {
						clearTimeout(timeout);
						reject(transaction.error ?? new Error("Session storage write was aborted"));
					});
					try {
						transaction.objectStore(STORE_NAME).put(value, scope);
					} catch (error) {
						clearTimeout(timeout);
						transaction.abort();
						reject(error);
					}
				});
			} finally {
				database.close();
			}
		},
		async withLock<R>(scope: string, run: () => Promise<R>): Promise<R> {
			const locks = globalThis.navigator?.locks;
			if (!locks) throw new Error("Web Locks are required for native wallet session changes");
			const name = `vegakey:native-wallet-session:${JSON.stringify([databaseName, scope])}`;
			return locks.request(name, { ifAvailable: true }, (lock) => {
				if (!lock) throw new Error("A native wallet session action is already in progress");
				return run();
			});
		},
	};
}
