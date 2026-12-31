const DATABASE = "vegakey-account-history";
const STORE = "hints";
const KEY = "account-known";
const LEGACY_PASSKEY_KEY = "vegakey:account-passkey-known:v1";
let remembered = false;
let hydration: Promise<true | undefined> | undefined;
let pendingWrite: Promise<void> = Promise.resolve();

/** Origin-local history only, never identity, credential availability or authority. */
export function hasRememberedAccount(): true | undefined {
	return remembered ? true : undefined;
}

function openDatabase(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = globalThis.indexedDB.open(DATABASE, 1);
		let settled = false;
		const fail = (error: unknown) => {
			if (settled) return;
			settled = true;
			clearTimeout(timeout);
			reject(error);
		};
		const timeout = setTimeout(() => fail(new Error("Account history storage timed out.")), 1000);
		request.onupgradeneeded = () => request.result.createObjectStore(STORE);
		request.onsuccess = () => {
			if (settled) return request.result.close();
			settled = true;
			clearTimeout(timeout);
			request.result.addEventListener("versionchange", () => request.result.close());
			resolve(request.result);
		};
		request.addEventListener("error", () => fail(request.error));
		request.onblocked = () => fail(new Error("Account history storage is blocked."));
	});
}

async function access(write: boolean): Promise<boolean> {
	const database = await openDatabase();
	try {
		return await new Promise<boolean>((resolve, reject) => {
			const transaction = database.transaction(STORE, write ? "readwrite" : "readonly");
			const store = transaction.objectStore(STORE);
			const request = write ? store.put(true, KEY) : store.get(KEY);
			const timeout = setTimeout(() => {
				reject(new Error("Account history storage timed out."));
				try {
					transaction.abort();
				} catch {
					// A transaction may have finished without delivering its completion event.
				}
			}, 1000);
			transaction.oncomplete = () => {
				clearTimeout(timeout);
				resolve(write || request.result === true);
			};
			const failed = () => {
				clearTimeout(timeout);
				reject(transaction.error);
			};
			transaction.addEventListener("error", failed);
			transaction.addEventListener("abort", failed);
		});
	} finally {
		database.close();
	}
}

/** Hydrates browser history without establishing an authenticated session. */
export function restoreRememberedAccount(): Promise<true | undefined> {
	if (!hydration) {
		hydration = (async () => {
			try {
				if (globalThis.localStorage.getItem(LEGACY_PASSKEY_KEY) === "1") rememberAccount();
			} catch {
				// Legacy storage is optional and never proves absence.
			}
			try {
				if (await access(false)) remembered = true;
			} catch {
				// Unknown history stays unknown when browser storage is unavailable.
			}
			return hasRememberedAccount();
		})();
	}
	return hydration.then(hasRememberedAccount);
}

/** Called after trusted account confirmation. Persists a boolean only across sign-out. */
export function rememberAccount(): Promise<void> {
	if (remembered) return pendingWrite;
	remembered = true;
	pendingWrite = pendingWrite
		.then(() => access(true))
		.then(
			() => {},
			() => {},
		);
	return pendingWrite;
}
