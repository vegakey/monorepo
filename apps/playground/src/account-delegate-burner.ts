import {
	createWinternitzDelegateCredential,
	createWinternitzDelegateSigner,
	type WinternitzDelegateRecord,
	type WinternitzDelegateStore,
} from "@vegakey/sdk/passkey-wallet";
import { falcon512padded } from "@noble/post-quantum/falcon.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import type {
	AccountWinternitzOptions,
	SavedAccountDelegate,
} from "./account-program-grant-storage";

/** Disposable test keys are intentionally unencrypted. This namespace is never the legacy SDK or encrypted journal. */
export function createBurnerWinternitzStore(): WinternitzDelegateStore {
	let database: Promise<IDBDatabase> | undefined;
	function open() {
		return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
			if (typeof indexedDB === "undefined") {
				reject(new Error("Durable burner key storage is unavailable."));
				return;
			}
			const request = indexedDB.open("vegakey-playground-burner-winternitz", 1);
			request.addEventListener("upgradeneeded", () => request.result.createObjectStore("keys"));
			request.addEventListener("success", () => resolve(request.result));
			request.addEventListener("error", () => reject(request.error));
			request.addEventListener("blocked", () =>
				reject(new Error("Close other tabs to open burner key storage.")),
			);
		}));
	}
	async function persist(handle: string, record: WinternitzDelegateRecord, create: boolean) {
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
				reject(tx.error ?? new Error("Burner key storage did not commit.")),
			);
			tx.addEventListener("error", () =>
				reject(tx.error ?? new Error("Burner key storage did not commit.")),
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
					reject(tx.error ?? new Error("Burner key storage is unavailable.")),
				);
				tx.addEventListener("error", () =>
					reject(tx.error ?? new Error("Burner key storage is unavailable.")),
				);
			});
		},
		create: (handle, record) => persist(handle, record, true),
		write: (handle, record) => persist(handle, record, false),
	};
}

let browserStore: WinternitzDelegateStore | undefined;
function burnerStore(options?: AccountWinternitzOptions): WinternitzDelegateStore {
	return options?.burnerStore ?? (browserStore ??= createBurnerWinternitzStore());
}

export async function createBurnerDelegate(
	algorithm: SavedAccountDelegate["options"]["signing"],
	signal: AbortSignal,
	winternitz?: AccountWinternitzOptions,
): Promise<Pick<SavedAccountDelegate, "publicKey" | "secretKey" | "winternitzKeyHandle">> {
	signal.throwIfAborted();
	if (algorithm === "winternitz") {
		const credential = await createWinternitzDelegateCredential({
			store: burnerStore(winternitz),
			...(winternitz?.lock ? { lock: winternitz.lock } : {}),
		});
		signal.throwIfAborted();
		return { publicKey: credential.publicKey, winternitzKeyHandle: credential.keyHandle };
	}
	if (algorithm !== "falcon-512" && algorithm !== "ml-dsa-44")
		throw new Error("Burner keys require Falcon-512, ML-DSA-44 or Winternitz.");
	return algorithm === "falcon-512" ? falcon512padded.keygen() : ml_dsa44.keygen();
}

const invalidBurner = () =>
	new Error("The saved burner key is invalid. Revoke this grant and create a new grant.");

/** Explicit custody is required; never upgrade an old plaintext record into a burner. */
export function assertBurnerDelegateCustody(saved: SavedAccountDelegate): void {
	const algorithm = saved.options.signing;
	if (
		saved.options.keySource !== "burner" ||
		saved.options.authority ||
		saved.credentialId !== undefined ||
		saved.protection !== undefined ||
		saved.encryptedSecretKey !== undefined
	)
		throw invalidBurner();
	if (algorithm === "winternitz") {
		if (
			!saved.winternitzKeyHandle ||
			saved.secretKey !== undefined ||
			saved.publicKey.length !== 41
		)
			throw invalidBurner();
		return;
	}
	const lengths =
		algorithm === "falcon-512" ? [897, 1281] : algorithm === "ml-dsa-44" ? [1312, 2560] : undefined;
	if (
		!lengths ||
		saved.publicKey.length !== lengths[0] ||
		saved.secretKey?.length !== lengths[1] ||
		saved.winternitzKeyHandle !== undefined
	)
		throw invalidBurner();
}

export function burnerDelegateSigner(input: {
	saved: SavedAccountDelegate;
	check(): Promise<void>;
	getCurrentPublicKey?(signal?: AbortSignal): Promise<Uint8Array>;
	winternitz?: AccountWinternitzOptions;
}): (message: Uint8Array, signal?: AbortSignal) => Promise<Uint8Array> {
	assertBurnerDelegateCustody(input.saved);
	const saved = structuredClone(input.saved);
	if (saved.options.signing === "winternitz") {
		if (!input.getCurrentPublicKey)
			throw new Error("The current Winternitz public key is required.");
		const store = burnerStore(input.winternitz);
		const check = async (signal?: AbortSignal) => {
			signal?.throwIfAborted();
			await input.check();
			signal?.throwIfAborted();
		};
		return async (suppliedMessage, signal) => {
			const message = suppliedMessage.slice();
			await check(signal);
			const signer = createWinternitzDelegateSigner({
				keyHandle: saved.winternitzKeyHandle!,
				publicKey: saved.publicKey,
				getCurrentPublicKey: input.getCurrentPublicKey!,
				...(input.winternitz?.lock ? { lock: input.winternitz.lock } : {}),
				store: {
					read: async (handle) => {
						await check(signal);
						return store.read(handle);
					},
					create: async (handle, record) => {
						await check(signal);
						await store.create(handle, record);
					},
					write: async (handle, record) => {
						await check(signal);
						await store.write(handle, record);
					},
				},
			});
			const proof = await signer(message, signal);
			await check(signal);
			return proof;
		};
	}
	return async (suppliedMessage, signal) => {
		const message = suppliedMessage.slice();
		signal?.throwIfAborted();
		await input.check();
		signal?.throwIfAborted();
		const secretKey = saved.secretKey!.slice();
		try {
			const signature =
				saved.options.signing === "falcon-512"
					? falcon512padded.sign(message, secretKey)
					: ml_dsa44.sign(message, secretKey);
			await input.check();
			signal?.throwIfAborted();
			return signature;
		} finally {
			secretKey.fill(0);
		}
	};
}
