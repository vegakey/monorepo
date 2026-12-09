/** Software grant keys encrypted with a passkey PRF-derived key. */
import { PasskeyWalletAlgorithm, getPasskeyWalletAlgorithmAdapter } from "./passkey-wallet";
import type { PasskeyWalletSignerConfiguration } from "./passkey-wallet-client";
import {
	createDelegateProtection,
	decryptDelegateSecret,
	encryptDelegateSecret,
	type DelegateProtection,
	type DelegateUnlock,
	type EncryptedDelegateSecret,
} from "./passkey-wallet/prf-protection";
import {
	encryptedWinternitzStore,
	type ProtectedWinternitzStore,
} from "./passkey-wallet/prf-winternitz";
import {
	createWinternitzDelegateCredential,
	createWinternitzDelegateSigner,
	type WinternitzDelegateLock,
} from "./passkey-wallet/winternitz";

export * from "./passkey-wallet/prf-protection";
export {
	createPasskeyPrfBinding,
	selectPasskeyPrfBinding,
	assertPasskeyPrfBinding,
	getPasskeyPrfCapabilities,
} from "./passkey-wallet/prf-passkey";
export type {
	PasskeyPrfBinding,
	PasskeyPrfCapability,
	PasskeyPrfCapabilities,
	PasskeyPrfHint,
	PasskeyPrfPublicKeyCredential,
} from "./passkey-wallet/prf-passkey";
export {
	createPasskeyWalletPrfRootCredential,
	createPasskeyWalletPrfRootSigner,
} from "./passkey-wallet/prf-root";
export type {
	PasskeyWalletPrfRootAlgorithm,
	PasskeyWalletPrfRootCredential,
	PasskeyWalletPrfRootSigner,
} from "./passkey-wallet/prf-root";
export { createProtectedWinternitzStore } from "./passkey-wallet/prf-winternitz";
export type { ProtectedWinternitzStore } from "./passkey-wallet/prf-winternitz";

interface PrfCredentialBase {
	readonly version: 1;
	readonly custody: "passkey-prf";
	/** Unique grant binding, including deployment, wallet and signer record address. */
	readonly scope: string;
	readonly publicKey: Uint8Array;
	readonly protection: DelegateProtection;
}

/** Persist this record before enrollment. It contains no plaintext secret or PRF output. */
export type PasskeyWalletPrfCredential = PrfCredentialBase &
	(
		| {
				readonly algorithm: PasskeyWalletAlgorithm.Winternitz;
				readonly winternitzKeyHandle: string;
				readonly encryptedSecretKey?: never;
		  }
		| {
				readonly algorithm: Exclude<PasskeyWalletAlgorithm, PasskeyWalletAlgorithm.Winternitz>;
				readonly encryptedSecretKey: EncryptedDelegateSecret;
				readonly winternitzKeyHandle?: never;
		  }
	);

export interface PasskeyWalletPrfWinternitzOptions {
	/** Must durably commit every encrypted burn reservation and reject duplicate creation. */
	store?: ProtectedWinternitzStore;
	/** Cross-context exclusive lock. Defaults to Web Locks. */
	lock?: WinternitzDelegateLock;
}

function requireScope(scope: string) {
	if (typeof scope !== "string" || !scope) throw new TypeError("A grant scope is required.");
}
function equal(a: Uint8Array, b: Uint8Array) {
	return a.length === b.length && a.every((byte, index) => byte === b[index]);
}
function context(scope: string, algorithm: PasskeyWalletAlgorithm, publicKey: Uint8Array) {
	return JSON.stringify(["vegakey/prf-grant-key/v1", scope, algorithm, Array.from(publicKey)]);
}
async function checkpoint(check: (() => Promise<void>) | undefined, signal?: AbortSignal) {
	signal?.throwIfAborted();
	await check?.();
	signal?.throwIfAborted();
}
async function implementation(
	algorithm: Exclude<PasskeyWalletAlgorithm, PasskeyWalletAlgorithm.Winternitz>,
) {
	switch (algorithm) {
		case PasskeyWalletAlgorithm.Falcon512:
			return (await import("@noble/post-quantum/falcon.js")).falcon512padded;
		case PasskeyWalletAlgorithm.MlDsa44:
			return (await import("@noble/post-quantum/ml-dsa.js")).ml_dsa44;
		case PasskeyWalletAlgorithm.Es256: {
			const { p256 } = await import("@noble/curves/nist.js");
			return {
				keygen: () => p256.keygen(),
				getPublicKey: (secret: Uint8Array) => p256.getPublicKey(secret, true),
				// The existing ES256 wire encoder consumes strict DER and normalizes low-S.
				sign: (message: Uint8Array, secret: Uint8Array) =>
					p256.sign(message, secret, { prehash: true, lowS: true, format: "der" }),
			};
		}
		default:
			throw new TypeError("Unsupported grant key algorithm.");
	}
}

/** Generates an independent random key, then encrypts it; the PRF is never a key store. */
export async function createPasskeyWalletPrfCredential(input: {
	algorithm: PasskeyWalletAlgorithm;
	scope: string;
	unlock: DelegateUnlock;
	winternitz?: PasskeyWalletPrfWinternitzOptions;
	check?(): Promise<void>;
	signal?: AbortSignal;
}): Promise<PasskeyWalletPrfCredential> {
	const { algorithm, scope, unlock, signal, check } = input;
	requireScope(scope);
	if (!Object.values(PasskeyWalletAlgorithm).includes(algorithm))
		throw new TypeError("Unsupported grant key algorithm.");
	const winternitz = { ...input.winternitz };
	await checkpoint(check, signal);
	const protection = createDelegateProtection();
	const key = await unlock(structuredClone(protection), signal);
	await checkpoint(check, signal);
	const base = { version: 1, custody: "passkey-prf", scope, protection } as const;
	if (algorithm === PasskeyWalletAlgorithm.Winternitz) {
		const store = encryptedWinternitzStore(key, () => checkpoint(check, signal), winternitz.store);
		const credential = await createWinternitzDelegateCredential({
			store,
			...(winternitz.lock ? { lock: winternitz.lock } : {}),
		});
		await checkpoint(check, signal);
		return {
			...base,
			algorithm,
			publicKey: credential.publicKey,
			winternitzKeyHandle: credential.keyHandle,
		};
	}
	const cryptoAlgorithm = await implementation(algorithm);
	await checkpoint(check, signal);
	const pair = cryptoAlgorithm.keygen();
	try {
		const publicKey = getPasskeyWalletAlgorithmAdapter(algorithm).validatePublicKey(pair.publicKey);
		const encryptedSecretKey = await encryptDelegateSecret(
			key,
			pair.secretKey,
			context(scope, algorithm, publicKey),
		);
		await checkpoint(check, signal);
		return { ...base, algorithm, publicKey, encryptedSecretKey };
	} finally {
		pair.secretKey.fill(0);
	}
}

/** Each signing call unlocks with the passkey again. Stateless private key buffers are cleared
 * after use; Winternitz secrets live transiently in the durable journal owner's objects.
 */
export function createPasskeyWalletPrfSigner(input: {
	credential: PasskeyWalletPrfCredential;
	/** Expected binding from the current application, never from an untrusted saved record. */
	scope: string;
	signerAddress: string;
	unlock: DelegateUnlock;
	check?(): Promise<void>;
	winternitz?: PasskeyWalletPrfWinternitzOptions & {
		/** Read the validated, finalized signer record on the bound chain. */
		getCurrentPublicKey(signal?: AbortSignal): Promise<Uint8Array>;
	};
}): PasskeyWalletSignerConfiguration {
	requireScope(input.scope);
	const saved = structuredClone(input.credential);
	if (saved.version !== 1 || saved.custody !== "passkey-prf" || saved.scope !== input.scope)
		throw new TypeError("The PRF credential does not match this grant scope.");
	if (!Object.values(PasskeyWalletAlgorithm).includes(saved.algorithm))
		throw new TypeError("Unsupported grant key algorithm.");
	const publicKey = getPasskeyWalletAlgorithmAdapter(saved.algorithm).validatePublicKey(
		saved.publicKey,
	);
	if (
		saved.protection?.version !== 1 ||
		!(saved.protection.salt instanceof Uint8Array) ||
		saved.protection.salt.length !== 32
	)
		throw new TypeError("The PRF credential protection is invalid.");
	const { unlock, check, signerAddress } = input;
	const winternitz = input.winternitz && { ...input.winternitz };
	if (saved.algorithm === PasskeyWalletAlgorithm.Winternitz) {
		if (
			!saved.winternitzKeyHandle ||
			saved.encryptedSecretKey !== undefined ||
			!winternitz?.getCurrentPublicKey
		)
			throw new TypeError("Winternitz requires its durable journal and current chain key.");
	} else if (
		saved.winternitzKeyHandle !== undefined ||
		saved.encryptedSecretKey?.version !== 1 ||
		!(saved.encryptedSecretKey.iv instanceof Uint8Array) ||
		saved.encryptedSecretKey.iv.length !== 12 ||
		!(saved.encryptedSecretKey.ciphertext instanceof Uint8Array) ||
		saved.encryptedSecretKey.ciphertext.length < 16
	) {
		throw new TypeError("The encrypted grant key is invalid.");
	}
	return {
		signerAddress,
		algorithm: saved.algorithm,
		publicKey: publicKey.slice(),
		signAssertion: async (suppliedMessage, signal) => {
			if (!(suppliedMessage instanceof Uint8Array) || suppliedMessage.length !== 69)
				throw new TypeError("A grant assertion message must contain 69 bytes.");
			const message = suppliedMessage.slice();
			await checkpoint(check, signal);
			const key = await unlock(structuredClone(saved.protection), signal, message.slice());
			await checkpoint(check, signal);
			if (saved.algorithm === PasskeyWalletAlgorithm.Winternitz) {
				const sign = createWinternitzDelegateSigner({
					keyHandle: saved.winternitzKeyHandle,
					publicKey,
					getCurrentPublicKey: winternitz!.getCurrentPublicKey,
					...(winternitz!.lock ? { lock: winternitz!.lock } : {}),
					store: encryptedWinternitzStore(key, () => checkpoint(check, signal), winternitz!.store),
				});
				const proof = await sign(message, signal);
				await checkpoint(check, signal);
				return proof;
			}
			const secret = await decryptDelegateSecret(
				key,
				saved.encryptedSecretKey,
				context(saved.scope, saved.algorithm, publicKey),
			);
			try {
				const cryptoAlgorithm = await implementation(saved.algorithm);
				await checkpoint(check, signal);
				if (!equal(cryptoAlgorithm.getPublicKey(secret), publicKey))
					throw new Error("The private key does not match the grant public key.");
				const signature = cryptoAlgorithm.sign(message, secret);
				await checkpoint(check, signal);
				return signature;
			} finally {
				secret.fill(0);
			}
		},
	};
}
