import {
	PasskeyWalletAlgorithm,
	createWinternitzDelegateSigner,
} from "@vegakey/sdk/passkey-wallet";
import { falcon512padded } from "@noble/post-quantum/falcon.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import type {
	PasskeyWalletClientOptions,
	PasskeyWalletSignerConfiguration,
} from "@vegakey/sdk/passkey-wallet/client";
import {
	assertPasskeyPrfBinding,
	createPasskeyWalletPrfCredential,
	createPasskeyWalletPrfSigner,
	type PasskeyPrfBinding,
} from "@vegakey/sdk/passkey-wallet/keys";
import type {
	SavedAccountDelegate,
	AccountWinternitzOptions,
} from "./account-program-grant-storage";
import type { PlaygroundGrantOptions } from "./grant-examples";
import { decryptDelegateSecret, type DelegateUnlock } from "./account-delegate-protection";
import { encryptedWinternitzStore } from "./account-delegate-winternitz";
import {
	assertBurnerDelegateCustody,
	burnerDelegateSigner,
	createBurnerDelegate,
} from "./account-delegate-burner";

export const UNPROTECTED_DELEGATE =
	"This grant uses older unencrypted signing data. Revoke it with your root passkey and create a new grant.";
const secretContext = (algorithm: string, publicKey: Uint8Array) =>
	JSON.stringify(["delegate-secret-v1", algorithm, base64(publicKey)]);

const invalidPrfDelegate = () => new Error("The saved PRF delegate custody is invalid.");

/** Presence selects the new schema, even when the nested record is corrupt or missing. */
function hasPrfCredential(saved: SavedAccountDelegate): boolean {
	return "prfCredential" in saved;
}

/** A missing field retains the historical wallet-root protector; an invalid field never falls back. */
export function accountDelegateProtectionBinding(
	saved: SavedAccountDelegate,
	expected: { rpId: string; origin: string },
): PasskeyPrfBinding | undefined {
	if (!("prfBinding" in saved)) return undefined;
	assertAccountDelegateCustody(saved);
	assertPasskeyPrfBinding(saved.prfBinding, expected);
	return structuredClone(saved.prfBinding);
}

function assertSdkPrfCustody(saved: SavedAccountDelegate): void {
	const credential = saved.prfCredential;
	if (
		saved.options.keySource !== "prf" ||
		saved.options.authority !== undefined ||
		["protection", "encryptedSecretKey", "winternitzKeyHandle", "secretKey", "credentialId"].some(
			(field) => field in saved,
		) ||
		!credential ||
		typeof credential !== "object" ||
		credential.version !== 1 ||
		credential.custody !== "passkey-prf" ||
		typeof credential.scope !== "string" ||
		!credential.scope ||
		credential.algorithm !== saved.options.signing ||
		!(saved.publicKey instanceof Uint8Array) ||
		!(credential.publicKey instanceof Uint8Array) ||
		saved.publicKey.length !== credential.publicKey.length ||
		!saved.publicKey.every((byte, index) => byte === credential.publicKey[index]) ||
		["secretKey", "credentialId", "authority"].some((field) => field in credential)
	)
		throw invalidPrfDelegate();
	if ("prfBinding" in saved) {
		const binding = saved.prfBinding;
		assertPasskeyPrfBinding(binding, {
			rpId: binding?.rpId ?? "",
			origin: binding?.origin ?? "",
		});
	}
	if (credential.algorithm === "winternitz") {
		if (typeof credential.winternitzKeyHandle !== "string" || !credential.winternitzKeyHandle)
			throw invalidPrfDelegate();
	} else {
		const length = {
			es256: 48,
			"ml-dsa-44": 2576,
			"falcon-512": 1297,
		}[credential.algorithm];
		if (!length || credential.encryptedSecretKey?.ciphertext?.length !== length)
			throw invalidPrfDelegate();
	}
	// Reuse SDK validation for public keys, protection and mutually exclusive encrypted fields.
	// These callbacks are never invoked while constructing the signer.
	createPasskeyWalletPrfSigner({
		credential,
		scope: credential.scope,
		signerAddress: "validation",
		unlock: async () => {
			throw invalidPrfDelegate();
		},
		winternitz: {
			getCurrentPublicKey: async () => {
				throw invalidPrfDelegate();
			},
		},
	});
}

/** A credential ID selects native custody, never an encrypted software key. */
export function assertAccountDelegateCustody(saved: SavedAccountDelegate): void {
	const algorithm = saved.options.signing;
	if (hasPrfCredential(saved)) {
		assertSdkPrfCustody(saved);
		return;
	}
	if ("prfBinding" in saved) throw invalidPrfDelegate();
	if (saved.options.keySource === "burner") {
		assertBurnerDelegateCustody(saved);
		return;
	}
	if (saved.options.keySource !== undefined && saved.options.keySource !== "prf")
		throw new Error("Unsupported delegate key source.");
	// Retained encrypted custody remains recoverable; only new creation is restricted.
	if (saved.options.keySource === "prf") {
		if (
			saved.options.authority ||
			saved.credentialId !== undefined ||
			saved.secretKey !== undefined ||
			saved.protection?.version !== 1 ||
			!(saved.protection.salt instanceof Uint8Array) ||
			saved.protection.salt.length !== 32
		)
			throw invalidPrfDelegate();
		if (algorithm === "winternitz") {
			if (
				saved.publicKey.length !== 41 ||
				!saved.winternitzKeyHandle ||
				saved.encryptedSecretKey !== undefined
			)
				throw invalidPrfDelegate();
		} else {
			const lengths =
				algorithm === "ml-dsa-44"
					? [1312, 2576]
					: algorithm === "falcon-512"
						? [897, 1297]
						: undefined;
			const encrypted = saved.encryptedSecretKey;
			if (
				!lengths ||
				saved.publicKey.length !== lengths[0] ||
				saved.winternitzKeyHandle !== undefined ||
				encrypted?.version !== 1 ||
				!(encrypted.iv instanceof Uint8Array) ||
				encrypted.iv.length !== 12 ||
				!(encrypted.ciphertext instanceof Uint8Array) ||
				encrypted.ciphertext.length !== lengths[1]
			)
				throw invalidPrfDelegate();
		}
	}
	if (algorithm === "es256" || saved.credentialId !== undefined) {
		if (
			(algorithm !== "es256" && algorithm !== "ml-dsa-44") ||
			!saved.credentialId ||
			saved.secretKey ||
			saved.protection ||
			saved.encryptedSecretKey ||
			saved.winternitzKeyHandle ||
			saved.publicKey.length !== (algorithm === "es256" ? 33 : 1312)
		)
			throw new Error("The saved device passkey is invalid.");
		const id = fromBase64(saved.credentialId, true);
		if (id.length > 1024) throw new Error("The saved device passkey is invalid.");
		return;
	}
	if (!saved.protection || saved.secretKey) throw new Error(UNPROTECTED_DELEGATE);
}

export function base64(bytes: Uint8Array): string {
	return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
}
export function fromBase64(value: string, url = false): Uint8Array<ArrayBuffer> {
	if (typeof value !== "string" || !value) throw new Error("The wallet key encoding is invalid.");
	const normalized = url ? value.replace(/-/g, "+").replace(/_/g, "/") : value;
	const bytes = Uint8Array.from(atob(normalized), (character) => character.charCodeAt(0));
	const canonical = url
		? base64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
		: base64(bytes);
	if (canonical !== value) throw new Error("The wallet key encoding is not canonical.");
	return bytes;
}

type AssertionRequest = NonNullable<PasskeyWalletClientOptions["requestAssertion"]>;

/** Pins the native credential and returns the original browser assertion bytes. */
export function accountGrantAssertion(input: {
	credentialId: string;
	credentialTransports?: readonly AuthenticatorTransport[];
	rpId: string;
	origin: string;
	algorithm: PasskeyWalletAlgorithm.Es256 | PasskeyWalletAlgorithm.MlDsa44;
	credentials: Pick<CredentialsContainer, "get">;
	/** The operation's local abort and review guard runs on both sides of the prompt. */
	check(): Promise<void>;
	/** Optional authority boundaries for native root approvals. Delegate proofs use the local guard. */
	beforePrompt?(): Promise<void>;
	afterPrompt?(): Promise<void>;
}): AssertionRequest {
	const id = fromBase64(input.credentialId, true);
	// Routing is advisory. Keep it separate from the immutable root identity.
	const transports = input.credentialTransports?.length
		? [...input.credentialTransports]
		: undefined;
	return async (request) => {
		request.signal?.throwIfAborted();
		if (
			request.rpId !== input.rpId ||
			request.origin !== input.origin ||
			(request.algorithm !== undefined && request.algorithm !== input.algorithm)
		)
			throw new Error("The wallet approval does not match this account.");
		await input.check();
		await input.beforePrompt?.();
		request.signal?.throwIfAborted();
		const result = (await input.credentials.get({
			publicKey: {
				challenge: new Uint8Array(request.challenge),
				rpId: input.rpId,
				allowCredentials: [{ type: "public-key", id, ...(transports ? { transports } : {}) }],
				...(transports?.includes("internal") ? { hints: ["client-device"] } : {}),
				userVerification: "required",
				timeout: 60_000,
			},
			...(request.signal ? { signal: request.signal } : {}),
		})) as PublicKeyCredential | null;
		await input.check();
		await input.afterPrompt?.();
		request.signal?.throwIfAborted();
		if (
			!result ||
			result.type !== "public-key" ||
			result.id !== input.credentialId ||
			base64(new Uint8Array(result.rawId))
				.replace(/\+/g, "-")
				.replace(/\//g, "_")
				.replace(/=+$/, "") !== input.credentialId
		)
			throw new Error("Approve with the exact passkey that secures this wallet.");
		const response = result.response as AuthenticatorAssertionResponse;
		if (!response.authenticatorData || !response.clientDataJSON || !response.signature)
			throw new Error("The passkey returned an invalid assertion.");
		return {
			authenticatorData: new Uint8Array(response.authenticatorData),
			clientDataJSON: new Uint8Array(response.clientDataJSON),
			signature: new Uint8Array(response.signature),
		};
	};
}

export async function createAccountDelegate(
	algorithm: PlaygroundGrantOptions["signing"],
	_rpId: string,
	signal: AbortSignal,
	_credentials?: Pick<CredentialsContainer, "create">,
	winternitz?: AccountWinternitzOptions,
	unlock?: DelegateUnlock,
	keySource?: "burner" | "prf",
	custody?: { scope: string; check?(): Promise<void> },
): Promise<
	Pick<
		SavedAccountDelegate,
		| "publicKey"
		| "prfCredential"
		| "secretKey"
		| "encryptedSecretKey"
		| "protection"
		| "credentialId"
		| "winternitzKeyHandle"
	>
> {
	signal.throwIfAborted();
	if (keySource !== undefined && keySource !== "burner" && keySource !== "prf")
		throw new Error("Unsupported delegate key source.");
	if (keySource === "burner") return createBurnerDelegate(algorithm, signal, winternitz);
	if (!["ml-dsa-44", "falcon-512", "winternitz", "es256"].includes(algorithm))
		throw new Error("Unsupported delegate signing algorithm.");
	if (keySource === "prf") {
		if (!unlock || !custody)
			throw new Error("Passkey-protected grants require an unlock and grant scope.");
		const prfCredential = await createPasskeyWalletPrfCredential({
			algorithm,
			scope: custody.scope,
			unlock,
			...(custody.check ? { check: custody.check } : {}),
			signal,
			winternitz: {
				...(winternitz?.store ? { store: winternitz.store } : {}),
				...(winternitz?.lock ? { lock: winternitz.lock } : {}),
			},
		});
		return { publicKey: prfCredential.publicKey.slice(), prfCredential };
	}
	if (algorithm === "es256")
		throw new Error("Select Current passkey account to use the existing wallet root authority.");
	throw new Error("New grants require an explicit burner or passkey-protected key.");
}

export function accountDelegateConfiguration(input: {
	saved: SavedAccountDelegate;
	signerAddress: string;
	rpId: string;
	origin: string;
	credentials: Pick<CredentialsContainer, "get">;
	check(): Promise<void>;
	getCurrentPublicKey?(signal?: AbortSignal): Promise<Uint8Array>;
	winternitz?: AccountWinternitzOptions;
	unlock?: DelegateUnlock;
	/** Trusted binding for new SDK PRF credentials, derived from the current grant. */
	scope?: string;
}): PasskeyWalletSignerConfiguration {
	const saved = structuredClone(input.saved);
	const { signerAddress } = input;
	const algorithm = saved.options.signing;
	const common = { signerAddress, algorithm, publicKey: saved.publicKey };
	assertAccountDelegateCustody(saved);
	if (hasPrfCredential(saved)) {
		if ("prfBinding" in saved)
			assertPasskeyPrfBinding(saved.prfBinding, { rpId: input.rpId, origin: input.origin });
		if (!input.unlock || !input.scope)
			throw new Error("Passkey-protected grants require an unlock and grant scope.");
		return createPasskeyWalletPrfSigner({
			credential: saved.prfCredential!,
			scope: input.scope,
			signerAddress,
			unlock: input.unlock,
			check: input.check,
			...(algorithm === "winternitz" && input.getCurrentPublicKey
				? {
						winternitz: {
							...(input.winternitz?.store ? { store: input.winternitz.store } : {}),
							...(input.winternitz?.lock ? { lock: input.winternitz.lock } : {}),
							getCurrentPublicKey: input.getCurrentPublicKey,
						},
					}
				: {}),
		});
	}
	if (saved.options.keySource === "burner")
		return { ...common, signAssertion: burnerDelegateSigner({ ...input, saved }) };
	if (saved.credentialId && (algorithm === "es256" || algorithm === "ml-dsa-44")) {
		return {
			...common,
			requestAssertion: accountGrantAssertion({
				...input,
				algorithm,
				credentialId: saved.credentialId,
			}),
		};
	}
	if (!input.unlock) throw new Error(UNPROTECTED_DELEGATE);
	if (algorithm === "winternitz") {
		if (
			!saved.winternitzKeyHandle ||
			saved.secretKey ||
			saved.encryptedSecretKey ||
			saved.credentialId ||
			!input.getCurrentPublicKey
		)
			throw new Error(
				"The saved Winternitz delegate is invalid. Revoke it with your root passkey and create a new grant.",
			);
		return {
			...common,
			signAssertion: async (suppliedMessage, signal) => {
				const message = suppliedMessage.slice();
				signal?.throwIfAborted();
				await input.check();
				const key = await input.unlock!(saved.protection!, signal, message);
				await input.check();
				const sign = createWinternitzDelegateSigner({
					...(input.winternitz?.lock ? { lock: input.winternitz.lock } : {}),
					store: encryptedWinternitzStore(
						key,
						async () => {
							signal?.throwIfAborted();
							await input.check();
						},
						input.winternitz?.store,
					),
					keyHandle: saved.winternitzKeyHandle!,
					publicKey: saved.publicKey,
					getCurrentPublicKey: input.getCurrentPublicKey!,
				});
				const proof = await sign(message, signal);
				await input.check();
				signal?.throwIfAborted();
				return proof;
			},
		};
	}
	if (saved.winternitzKeyHandle) throw new Error("The saved delegate key is invalid.");
	if (!saved.encryptedSecretKey || saved.credentialId)
		throw new Error("The saved delegate key is invalid.");
	if (algorithm !== "falcon-512" && algorithm !== "ml-dsa-44")
		throw new Error("Unsupported delegate signing algorithm.");
	return {
		...common,
		signAssertion: async (suppliedMessage, signal) => {
			const message = suppliedMessage.slice();
			signal?.throwIfAborted();
			await input.check();
			const key = await input.unlock!(saved.protection!, signal, message);
			const secretKey = await decryptDelegateSecret(
				key,
				saved.encryptedSecretKey!,
				secretContext(algorithm, saved.publicKey),
			);
			try {
				await input.check();
				signal?.throwIfAborted();
				const signature =
					algorithm === "falcon-512"
						? falcon512padded.sign(message, secretKey)
						: ml_dsa44.sign(message, secretKey);
				await input.check();
				signal?.throwIfAborted();
				return signature;
			} finally {
				secretKey.fill(0);
			}
		},
	};
}
