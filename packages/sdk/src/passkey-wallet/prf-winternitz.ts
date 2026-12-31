import type { WinternitzDelegateRecord, WinternitzDelegateStore } from "./winternitz";
import {
	decryptDelegateSecret,
	encryptDelegateSecret,
	type EncryptedDelegateSecret,
} from "./prf-protection";

/** Durable ciphertext backing. Implementations must preserve the Winternitz commit contract. */
export interface ProtectedWinternitzStore {
	read(handle: string): Promise<EncryptedDelegateSecret | null>;
	/** Reject duplicates and resolve only after a durable commit. */
	create(handle: string, record: EncryptedDelegateSecret): Promise<void>;
	/** Resolve only after a durable commit. Called under the signer's per-key lock. */
	write(handle: string, record: EncryptedDelegateSecret): Promise<void>;
}

/** Dedicated encrypted journal. Never opens or reinterprets the plaintext SDK journal. */
export function createProtectedWinternitzStore(): ProtectedWinternitzStore {
	let database: Promise<IDBDatabase> | undefined;
	function open() {
		return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
			if (typeof indexedDB === "undefined") {
				reject(new Error("Durable protected Winternitz storage is unavailable."));
				return;
			}
			const request = indexedDB.open("vegakey-protected-winternitz-delegates", 1);
			request.addEventListener("upgradeneeded", () => request.result.createObjectStore("keys"));
			request.addEventListener("success", () => resolve(request.result));
			request.addEventListener("error", () => reject(request.error));
			request.addEventListener("blocked", () =>
				reject(new Error("Close other tabs to open protected Winternitz storage.")),
			);
		}));
	}
	async function persist(handle: string, record: EncryptedDelegateSecret, create: boolean) {
		const db = await open();
		await new Promise<void>((resolve, reject) => {
			const tx = db.transaction("keys", "readwrite", { durability: "strict" });
			if (tx.durability !== "strict") {
				tx.abort();
				reject(new Error("Strict durable storage is required for Winternitz grants."));
				return;
			}
			const store = tx.objectStore("keys");
			if (create) store.add(record, handle);
			else store.put(record, handle);
			tx.addEventListener("complete", () => resolve());
			tx.addEventListener("abort", () =>
				reject(tx.error ?? new Error("Protected Winternitz storage did not commit.")),
			);
			tx.addEventListener("error", () =>
				reject(tx.error ?? new Error("Protected Winternitz storage did not commit.")),
			);
		});
	}
	return {
		async read(handle) {
			const db = await open();
			return new Promise((resolve, reject) => {
				const tx = db.transaction("keys", "readonly");
				const request = tx.objectStore("keys").get(handle);
				tx.addEventListener("complete", () => resolve(request.result ?? null));
				tx.addEventListener("abort", () =>
					reject(tx.error ?? new Error("Protected Winternitz storage is unavailable.")),
				);
				tx.addEventListener("error", () =>
					reject(tx.error ?? new Error("Protected Winternitz storage is unavailable.")),
				);
			});
		},
		create: (handle, record) => persist(handle, record, true),
		write: (handle, record) => persist(handle, record, false),
	};
}

let browserStore: ProtectedWinternitzStore | undefined;
const context = (handle: string) => JSON.stringify(["winternitz-journal-v1", handle]);

/** Encrypts every durable commit, including burn reservations and completed proofs.
 * The existing signer still owns locking, one-time usage and crash recovery.
 * `check` must reject when the bound authority or request is no longer valid.
 */
export function encryptedWinternitzStore(
	key: CryptoKey,
	check: () => Promise<void>,
	backing: ProtectedWinternitzStore = (browserStore ??= createProtectedWinternitzStore()),
): WinternitzDelegateStore {
	async function persist(handle: string, record: WinternitzDelegateRecord, create: boolean) {
		await check();
		const plaintext = new TextEncoder().encode(
			JSON.stringify(record, (_name, value: unknown) =>
				value instanceof Uint8Array ? { bytes: Array.from(value) } : value,
			),
		);
		try {
			const encrypted = await encryptDelegateSecret(key, plaintext, context(handle));
			await check();
			if (create) await backing.create(handle, encrypted);
			else await backing.write(handle, encrypted);
			// A failed check after a commit must leave the committed burn intact.
			await check();
		} finally {
			plaintext.fill(0);
		}
	}
	return {
		async read(handle) {
			await check();
			const encrypted = await backing.read(handle);
			await check();
			if (!encrypted) return null;
			const plaintext = await decryptDelegateSecret(key, encrypted, context(handle));
			try {
				await check();
				return JSON.parse(
					new TextDecoder("utf-8", { fatal: true }).decode(plaintext),
					(_name, value: unknown) => {
						if (value && typeof value === "object" && "bytes" in value) {
							const bytes = value.bytes;
							if (
								!Array.isArray(bytes) ||
								!bytes.every(
									(byte: unknown) =>
										typeof byte === "number" && Number.isInteger(byte) && byte >= 0 && byte <= 255,
								)
							)
								throw new Error(
									"The encrypted Winternitz journal is invalid. Revoke this grant and create a new grant.",
								);
							return Uint8Array.from(bytes);
						}
						return value;
					},
				) as WinternitzDelegateRecord;
			} finally {
				plaintext.fill(0);
			}
		},
		create: (handle, record) => persist(handle, record, true),
		write: (handle, record) => persist(handle, record, false),
	};
}
