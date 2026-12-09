import { SecretKey } from "@blueshift-gg/solana-winternitz/hazmat";
import { sha256 } from "@noble/hashes/sha2.js";

const DOMAIN = new TextEncoder().encode("vegakey-winternitz-delegate-v1");
const RECOVERY =
	"The Winternitz key cannot sign safely. Revoke this grant with the root passkey and create a new grant.";
/** A consumed or inconsistent key has no safe signing retry. Root revocation is required. */
export class WinternitzRevokeRequiredError extends Error {
	readonly code = "WINTERNITZ_REVOKE_REQUIRED";
	constructor(message = RECOVERY) {
		super(message);
		this.name = "WinternitzRevokeRequiredError";
	}
}
type Secret = { secrets: Uint8Array; parameter: Uint8Array };
type Usage = {
	publicKey: Uint8Array;
	nextPublicKey: Uint8Array;
	message: Uint8Array;
	digest: Uint8Array;
};
type Pending = Usage & { nextSecret: Secret; proof?: Uint8Array };

/** Storage representation for an injected durable store. Never restore usage from secret bytes. */
export interface WinternitzDelegateRecord {
	version: 1;
	keyHandle: string;
	initialPublicKey: Uint8Array;
	currentPublicKey: Uint8Array;
	history: Usage[];
	secret?: Secret;
	pending?: Pending;
}
export interface WinternitzDelegateStore {
	read(keyHandle: string): Promise<WinternitzDelegateRecord | null>;
	/** Must reject duplicates and resolve only after a durable commit. */
	create(keyHandle: string, record: WinternitzDelegateRecord): Promise<void>;
	/** Must resolve only after a durable commit. Used only under the per-key lock. */
	write(keyHandle: string, record: WinternitzDelegateRecord): Promise<void>;
}
export type WinternitzDelegateLock = <T>(
	name: string,
	signal: AbortSignal | undefined,
	action: () => Promise<T>,
) => Promise<T>;
export interface WinternitzDelegateOptions {
	store?: WinternitzDelegateStore;
	lock?: WinternitzDelegateLock;
}

function equal(a: Uint8Array, b: Uint8Array) {
	return a.length === b.length && a.every((byte, index) => byte === b[index]);
}
function concat(...parts: Uint8Array[]) {
	const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		bytes.set(part, offset);
		offset += part.length;
	}
	return bytes;
}
function fill(bytes: Uint8Array) {
	crypto.getRandomValues(bytes);
}
function generate() {
	const key = SecretKey.generate(fill);
	return {
		publicKey: key.verifyingKey().toBytes(),
		secret: { secrets: key.secrets, parameter: key.parameter },
	};
}
function validateSecret(secret: Secret, publicKey: Uint8Array) {
	if (
		!equal(
			SecretKey.fromSecrets(Uint8Array.from(secret.secrets), Uint8Array.from(secret.parameter))
				.verifyingKey()
				.toBytes(),
			publicKey,
		)
	)
		throw new WinternitzRevokeRequiredError();
}
const browserLock: WinternitzDelegateLock = async (name, signal, action) => {
	if (typeof navigator === "undefined" || !navigator.locks)
		throw new Error("Use a browser with Web Locks support for Winternitz grants.");
	return await navigator.locks.request(
		name,
		{ mode: "exclusive", ...(signal ? { signal } : {}) },
		action,
	);
};

/** Dedicated IndexedDB storage. There is deliberately no memory or localStorage fallback. */
export function createWinternitzDelegateStore(): WinternitzDelegateStore {
	let database: Promise<IDBDatabase> | undefined;
	function open() {
		return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
			if (typeof indexedDB === "undefined") {
				reject(new Error("Durable Winternitz storage is unavailable."));
				return;
			}
			const request = indexedDB.open("vegakey-winternitz-delegates", 1);
			request.addEventListener("upgradeneeded", () => request.result.createObjectStore("keys"));
			request.addEventListener("success", () => resolve(request.result));
			request.addEventListener("error", () => reject(request.error));
			request.addEventListener("blocked", () =>
				reject(new Error("Close other tabs to open Winternitz storage.")),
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
				reject(tx.error ?? new Error("Winternitz storage did not commit.")),
			);
			tx.addEventListener("error", () =>
				reject(tx.error ?? new Error("Winternitz storage did not commit.")),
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
					reject(tx.error ?? new Error("Winternitz storage is unavailable.")),
				);
				tx.addEventListener("error", () =>
					reject(tx.error ?? new Error("Winternitz storage is unavailable.")),
				);
			});
		},
		create: (handle, record) => persist(handle, record, true),
		write: (handle, record) => persist(handle, record, false),
	};
}
let defaultStore: WinternitzDelegateStore | undefined;
function dependencies(options: WinternitzDelegateOptions) {
	return {
		store: options.store ?? (defaultStore ??= createWinternitzDelegateStore()),
		lock: options.lock ?? browserLock,
	};
}

/** Persist a new delegate before exposing its immutable enrollment key and opaque handle. */
export async function createWinternitzDelegateCredential(options: WinternitzDelegateOptions = {}) {
	const { store, lock } = dependencies(options);
	const keyHandle = crypto.randomUUID();
	const key = generate();
	await lock(`vegakey-winternitz:${keyHandle}`, undefined, () =>
		store.create(keyHandle, {
			version: 1,
			keyHandle,
			initialPublicKey: key.publicKey,
			currentPublicKey: key.publicKey,
			secret: key.secret,
			history: [],
		}),
	);
	return { keyHandle, publicKey: key.publicKey.slice() };
}

/** One-time software assertion callback. Always reads durable state under a cross-tab lock. */
export function createWinternitzDelegateSigner(
	input: WinternitzDelegateOptions & {
		keyHandle: string;
		/** The immutable initial enrollment key. */
		publicKey: Uint8Array;
		/** Read the validated signer record from the bound chain. Missing records must reject. */
		getCurrentPublicKey(signal?: AbortSignal): Promise<Uint8Array>;
	},
): (message: Uint8Array, signal?: AbortSignal) => Promise<Uint8Array> {
	const { store, lock } = dependencies(input);
	const handle = input.keyHandle;
	const initial = input.publicKey.slice();
	if (!handle || initial.length !== 41) throw new WinternitzRevokeRequiredError();
	return async (suppliedMessage, signal) => {
		const message = suppliedMessage.slice();
		if (message.length !== 69)
			throw new TypeError("A Winternitz assertion message must contain 69 bytes.");
		return lock(`vegakey-winternitz:${handle}`, signal, async () => {
			signal?.throwIfAborted();
			const retained = await store.read(handle);
			if (
				!retained ||
				retained.version !== 1 ||
				retained.keyHandle !== handle ||
				!equal(retained.initialPublicKey, initial) ||
				!Array.isArray(retained.history)
			)
				throw new WinternitzRevokeRequiredError();
			// Never retain a caller/store-owned object across a commit.
			const state = structuredClone(retained);
			let expected: Uint8Array = initial;
			const used: Uint8Array[] = [];
			for (const usage of state.history) {
				if (
					!equal(usage.publicKey, expected) ||
					usage.nextPublicKey.length !== 41 ||
					used.some((key) => equal(key, usage.publicKey))
				)
					throw new WinternitzRevokeRequiredError();
				used.push(usage.publicKey);
				expected = usage.nextPublicKey;
			}
			if (!equal(state.currentPublicKey, expected) || used.some((key) => equal(key, expected)))
				throw new WinternitzRevokeRequiredError();
			const chainKey = (await input.getCurrentPublicKey(signal)).slice();
			signal?.throwIfAborted();
			if (state.pending) {
				const pending = state.pending;
				if (
					state.secret ||
					!equal(pending.publicKey, state.currentPublicKey) ||
					pending.nextPublicKey.length !== 41 ||
					equal(pending.nextPublicKey, pending.publicKey) ||
					!equal(pending.digest, sha256(concat(DOMAIN, pending.message, pending.nextPublicKey)))
				)
					throw new WinternitzRevokeRequiredError();
				// An attempt with no committed proof is burnt, even when the message matches.
				if (
					!pending.proof ||
					pending.proof.length !== 890 ||
					!equal(pending.proof.subarray(0, 41), pending.nextPublicKey)
				)
					throw new WinternitzRevokeRequiredError();
				if (equal(chainKey, state.currentPublicKey)) {
					if (!equal(message, pending.message))
						throw new Error(
							"This Winternitz key already approved a different message. Retry the saved transaction or revoke the grant.",
						);
					return pending.proof.slice();
				}
				if (!equal(chainKey, pending.nextPublicKey)) throw new WinternitzRevokeRequiredError();
				validateSecret(pending.nextSecret, pending.nextPublicKey);
				state.history.push({
					publicKey: pending.publicKey,
					nextPublicKey: pending.nextPublicKey,
					message: pending.message,
					digest: pending.digest,
				});
				state.currentPublicKey = pending.nextPublicKey;
				state.secret = pending.nextSecret;
				delete state.pending;
				await store.write(handle, state);
			} else if (!equal(chainKey, state.currentPublicKey))
				throw new WinternitzRevokeRequiredError();
			if (state.history.some((usage) => equal(message, usage.message)))
				throw new Error(
					"This Winternitz approval already advanced on chain. Request a fresh approval.",
				);
			if (!state.secret) throw new WinternitzRevokeRequiredError();
			validateSecret(state.secret, state.currentPublicKey);
			signal?.throwIfAborted();
			const secret = state.secret;
			const next = generate();
			if (
				equal(next.publicKey, state.currentPublicKey) ||
				used.some((key) => equal(key, next.publicKey))
			)
				throw new WinternitzRevokeRequiredError();
			const digest = sha256(concat(DOMAIN, message, next.publicKey));
			state.pending = {
				publicKey: state.currentPublicKey,
				nextPublicKey: next.publicKey,
				nextSecret: next.secret,
				message,
				digest,
			};
			delete state.secret;
			// This is the irreversible burn boundary. Abort, crash or salt failure after it
			// leaves no reusable old secret in storage and requires root recovery.
			await store.write(handle, state);
			signal?.throwIfAborted();
			const signature = SecretKey.fromSecrets(
				Uint8Array.from(secret.secrets),
				Uint8Array.from(secret.parameter),
			)
				.signAt(0, digest, fill)
				.toBytes();
			state.pending.proof = concat(next.publicKey, signature);
			await store.write(handle, state);
			signal?.throwIfAborted();
			return state.pending.proof.slice();
		});
	};
}
