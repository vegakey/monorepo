/** Explicit passkey-PRF custody for the program's supported software wallet roots. */
import { PasskeyWalletAlgorithm } from "../passkey-wallet";
import {
	createPasskeyWalletPrfCredential,
	createPasskeyWalletPrfSigner,
	type PasskeyWalletPrfCredential,
} from "../passkey-wallet-keys";
import type { DelegateUnlock } from "./prf-protection";

export type PasskeyWalletPrfRootAlgorithm =
	| PasskeyWalletAlgorithm.MlDsa44
	| PasskeyWalletAlgorithm.Falcon512;

/** Persist with the wallet allocation address and exact protection passkey binding before init. */
export type PasskeyWalletPrfRootCredential = Omit<
	Extract<PasskeyWalletPrfCredential, { encryptedSecretKey: unknown }>,
	"algorithm"
> & {
	readonly algorithm: PasskeyWalletPrfRootAlgorithm;
	readonly purpose: "wallet-root";
};

/** Spread into createPasskeyWalletClient with the same trusted deployment and wallet binding. */
export interface PasskeyWalletPrfRootSigner {
	readonly algorithm: PasskeyWalletPrfRootAlgorithm;
	readonly publicKey: Uint8Array;
	signAssertion(message: Uint8Array, signal?: AbortSignal): Promise<Uint8Array>;
}

function rootAlgorithm(value: unknown): asserts value is PasskeyWalletPrfRootAlgorithm {
	if (value !== PasskeyWalletAlgorithm.MlDsa44 && value !== PasskeyWalletAlgorithm.Falcon512)
		throw new TypeError("PRF wallet roots require ML-DSA-44 or Falcon-512.");
}

function rootScope(scope: string): string {
	if (typeof scope !== "string" || !scope) throw new TypeError("A wallet root scope is required.");
	return JSON.stringify(["vegakey/prf-wallet-root/v1", scope]);
}

/** Generate an independent random root key and encrypt it, never derive signing identity from PRF.
 * The caller's trusted scope should bind origin, deployment, wallet address and immutable policy.
 * Saving this ciphertext and the allocation key must finish before initialization or activation.
 */
export async function createPasskeyWalletPrfRootCredential(input: {
	algorithm: PasskeyWalletPrfRootAlgorithm;
	scope: string;
	unlock: DelegateUnlock;
	check?(): Promise<void>;
	signal?: AbortSignal;
}): Promise<PasskeyWalletPrfRootCredential> {
	const { algorithm, scope, unlock, check, signal } = input;
	rootAlgorithm(algorithm);
	const credential = await createPasskeyWalletPrfCredential({
		algorithm,
		scope: rootScope(scope),
		unlock,
		...(check ? { check } : {}),
		...(signal ? { signal } : {}),
	});
	// The shared generator also handles delegate-only and native-only schemes; this API never does.
	if (credential.algorithm !== algorithm || credential.encryptedSecretKey === undefined)
		throw new TypeError("The generated wallet root credential is invalid.");
	return { ...credential, algorithm, purpose: "wallet-root" };
}

/** Each root action unlocks afresh. The native passkey only unlocks; the program verifies PQ proof.
 * The shared stateless signer clears its decrypted raw secret buffers in finally, including errors.
 * Restore with independently trusted scope and revalidate host custody before transaction broadcast.
 */
export function createPasskeyWalletPrfRootSigner(input: {
	credential: PasskeyWalletPrfRootCredential;
	scope: string;
	unlock: DelegateUnlock;
	check?(): Promise<void>;
}): PasskeyWalletPrfRootSigner {
	const { credential, scope, unlock, check } = input;
	if (credential?.purpose !== "wallet-root")
		throw new TypeError("The credential is not a wallet root.");
	rootAlgorithm(credential.algorithm);
	const signer = createPasskeyWalletPrfSigner({
		credential,
		scope: rootScope(scope),
		// The shared factory's stateless callback does not use an added-signer account address.
		signerAddress: "wallet-root",
		unlock,
		...(check ? { check } : {}),
	});
	return {
		algorithm: credential.algorithm,
		publicKey: signer.publicKey,
		signAssertion: signer.signAssertion!,
	};
}
