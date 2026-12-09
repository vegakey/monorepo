import type { PasskeyWalletTransactionIntent } from "@vegakey/sdk/passkey-wallet/client";
import type {
	PasskeyPrfBinding,
	PasskeyWalletPrfCredential,
} from "@vegakey/sdk/passkey-wallet/keys";
import type { PlaygroundGrantOptions } from "./grant-examples";
import type { WinternitzDelegateLock, WinternitzDelegateStore } from "@vegakey/sdk/passkey-wallet";
import type { DelegateProtection, EncryptedDelegateSecret } from "./account-delegate-protection";

export interface ProtectedWinternitzStore {
	read(handle: string): Promise<EncryptedDelegateSecret | null>;
	create(handle: string, record: EncryptedDelegateSecret): Promise<void>;
	write(handle: string, record: EncryptedDelegateSecret): Promise<void>;
}
export interface AccountWinternitzOptions {
	store?: ProtectedWinternitzStore;
	/** Separate, explicitly unencrypted test-key journal. Never shares the encrypted store. */
	burnerStore?: WinternitzDelegateStore;
	lock?: WinternitzDelegateLock;
}

export interface SavedAccountDelegate {
	/** authority selects Solana authority enrollment; its absence selects a crypto delegate. */
	options: PlaygroundGrantOptions;
	/** Canonical SDK policy encoding, including the original approval times. */
	policy: Uint8Array;
	/** Account-allocation keypair for this record, not its delegated execution authority. */
	signerSecret: Uint8Array;
	/** Crypto public key or exact native authority bytes. Native records retain no signing secrets or credentials. */
	publicKey: Uint8Array;
	/** SDK encrypted custody. Mutually exclusive with every legacy custody field below. */
	prfCredential?: PasskeyWalletPrfCredential;
	/** Separate protection passkey. Absent on older SDK records protected by the wallet root. */
	prfBinding?: PasskeyPrfBinding;
	/** Unencrypted test key only when options.keySource is burner. Older plaintext is never reinterpreted. */
	secretKey?: Uint8Array;
	/** Root-bound PRF parameters and authenticated ciphertext. Never persist PRF outputs or delegate plaintext. */
	protection?: DelegateProtection;
	encryptedSecretKey?: EncryptedDelegateSecret;
	/** Native ES256 or ML-DSA-44 passkey. Mutually exclusive with software key protection. */
	credentialId?: string;
	/** Opaque handle into the separate durable one-time key store. Never save rotating secrets here. */
	winternitzKeyHandle?: string;
	enrollmentSignature?: string;
	activationSignature?: string;
}

/** Separate encrypted journal; never reinterpret or reset the old plaintext SDK store. */
export function createProtectedWinternitzStore(): ProtectedWinternitzStore {
	let database: Promise<IDBDatabase> | undefined;
	function open() {
		return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open("vegakey-playground-protected-winternitz", 1);
			request.addEventListener("upgradeneeded", () => request.result.createObjectStore("keys"));
			request.addEventListener("success", () => resolve(request.result));
			request.addEventListener("error", () => reject(request.error));
			request.addEventListener("blocked", () =>
				reject(new Error("Close other tabs to open grant storage.")),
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
				reject(tx.error ?? new Error("Grant storage did not commit.")),
			);
			tx.addEventListener("error", () =>
				reject(tx.error ?? new Error("Grant storage did not commit.")),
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
					reject(tx.error ?? new Error("Grant storage is unavailable.")),
				);
				tx.addEventListener("error", () =>
					reject(tx.error ?? new Error("Grant storage is unavailable.")),
				);
			});
		},
		create: (handle, record) => persist(handle, record, true),
		write: (handle, record) => persist(handle, record, false),
	};
}

export interface AccountGrantRecord {
	version: 1;
	/** Includes all immutable account binding fields, not only the wallet address. */
	binding: string;
	/** Retained only for recovery of older browser-paid transaction intents. */
	payerSecret?: Uint8Array;
	/** Legacy funding history. New grants use the deployment's prepaid sponsor. */
	funding?: { signature?: string; confirmed?: boolean };
	ongoing?: SavedAccountDelegate;
	completed: Record<string, SavedAccountDelegate>;
	/** Keep terminal Winternitz records while a fresh approval creates a new key. */
	terminalWinternitz?: Record<string, "revoked" | "expired" | "exhausted">;
	intent?: PasskeyWalletTransactionIntent;
}

export interface AccountGrantStore {
	read(scope: string): Promise<AccountGrantRecord | null>;
	/** Resolves only after the IndexedDB transaction commits. */
	write(scope: string, record: AccountGrantRecord): Promise<void>;
}

/** Secrets and intents stay in IndexedDB. Storage failure must prevent broadcast. */
export function createAccountGrantStore(): AccountGrantStore {
	let database: Promise<IDBDatabase> | undefined;
	function open() {
		return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open("vegakey-playground-account-grants", 1);
			request.addEventListener("upgradeneeded", () => request.result.createObjectStore("wallets"));
			request.addEventListener("success", () => resolve(request.result));
			request.addEventListener("error", () => reject(request.error));
			request.addEventListener("blocked", () =>
				reject(new Error("Close other playground tabs to open grant storage.")),
			);
		}));
	}
	return {
		async read(scope) {
			const db = await open();
			return new Promise((resolve, reject) => {
				const tx = db.transaction("wallets", "readonly");
				const request = tx.objectStore("wallets").get(scope);
				tx.addEventListener("complete", () =>
					resolve((request.result as AccountGrantRecord | undefined) ?? null),
				);
				tx.addEventListener("abort", () =>
					reject(tx.error ?? new Error("Grant storage is unavailable.")),
				);
				tx.addEventListener("error", () =>
					reject(tx.error ?? new Error("Grant storage is unavailable.")),
				);
			});
		},
		async write(scope, record) {
			const db = await open();
			await new Promise<void>((resolve, reject) => {
				const tx = db.transaction("wallets", "readwrite", { durability: "strict" });
				tx.objectStore("wallets").put(record, scope);
				tx.addEventListener("complete", () => resolve());
				tx.addEventListener("abort", () =>
					reject(tx.error ?? new Error("The grant could not be saved.")),
				);
				tx.addEventListener("error", () =>
					reject(tx.error ?? new Error("The grant could not be saved.")),
				);
			});
		},
	};
}
