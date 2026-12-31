import {
	passkeyPrfHint,
	requirePasskeyPrfSupport,
	type PasskeyPrfHint,
	type PasskeyPrfPublicKeyCredential,
} from "./prf-passkey";

export interface DelegateProtection {
	version: 1;
	salt: Uint8Array;
}

export interface EncryptedDelegateSecret {
	version: 1;
	iv: Uint8Array;
	ciphertext: Uint8Array;
}

export type DelegateUnlock = (
	protection: DelegateProtection,
	signal?: AbortSignal,
	message?: Uint8Array,
) => Promise<CryptoKey>;

const DOMAIN = "vegakey/delegate-protection/v1";
const encoder = new TextEncoder();

function encode(...values: string[]): Uint8Array<ArrayBuffer> {
	return encoder.encode(JSON.stringify(values));
}

function base64url(bytes: Uint8Array): string {
	return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

function credentialBytes(id: string): Uint8Array<ArrayBuffer> {
	if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id) || id.length > 1366)
		throw new TypeError("The root credential ID is invalid.");
	const decoded = Uint8Array.from(atob(id.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
		c.charCodeAt(0),
	);
	if (decoded.length > 1024 || base64url(decoded) !== id)
		throw new TypeError("The root credential ID is invalid.");
	return decoded;
}

function equal(left: Uint8Array, right: Uint8Array): boolean {
	return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

function requireBytes(value: unknown, length: number, label: string): asserts value is Uint8Array {
	if (!(value instanceof Uint8Array) || value.length !== length)
		throw new TypeError(`The ${label} is invalid.`);
}

function abort(signal?: AbortSignal): void {
	if (signal?.aborted)
		throw signal.reason ?? new DOMException("The request was cancelled.", "AbortError");
}

export function createDelegateProtection(): DelegateProtection {
	return { version: 1, salt: crypto.getRandomValues(new Uint8Array(32)) };
}

/** Unlocks with the retained root. Neither PRF output nor the derived key is cached. */
export function createDelegateUnlock(input: {
	credentialId: string;
	rpId: string;
	origin: string;
	scope: string;
	credentials: Pick<CredentialsContainer, "get">;
	credentialTransports?: readonly AuthenticatorTransport[];
	/** Browser UI preference; saved credential IDs remain authoritative. */
	hint?: PasskeyPrfHint;
	knownLocalPrf?: boolean;
	publicKeyCredential?: PasskeyPrfPublicKeyCredential | null;
	check(): Promise<void>;
	beforePrompt?(): Promise<void>;
	afterPrompt?(): Promise<void>;
}): DelegateUnlock {
	const { credentialId, rpId, origin, scope, credentials, check, beforePrompt, afterPrompt } =
		input;
	const id = credentialBytes(credentialId);
	if (
		typeof rpId !== "string" ||
		!rpId ||
		typeof scope !== "string" ||
		!scope ||
		typeof origin !== "string" ||
		new URL(origin).origin !== origin
	)
		throw new TypeError("The delegate protection binding is invalid.");
	const transports = input.credentialTransports && [...input.credentialTransports];
	const hint = passkeyPrfHint(input.hint, input.knownLocalPrf);
	const keyContext = encode(`${DOMAIN}/key`, scope, credentialId, rpId, origin);

	return async (protection, signal, message) => {
		abort(signal);
		if (protection?.version !== 1)
			throw new TypeError("The delegate protection version is unsupported.");
		requireBytes(protection.salt, 32, "delegate protection salt");
		const salt = new Uint8Array(protection.salt);
		if (message !== undefined && !(message instanceof Uint8Array))
			throw new TypeError("The approval message is invalid.");
		const approval = message === undefined ? undefined : new Uint8Array(message);
		const checkpoint = async () => {
			abort(signal);
			await check();
			abort(signal);
		};
		await checkpoint();
		await requirePasskeyPrfSupport(input.publicKeyCredential);
		let challenge: Uint8Array<ArrayBuffer>;
		if (approval === undefined) challenge = crypto.getRandomValues(new Uint8Array(32));
		else {
			const prefix = encoder.encode(`${DOMAIN}/sign\0`);
			const bytes = new Uint8Array(prefix.length + approval.length);
			bytes.set(prefix);
			bytes.set(approval, prefix.length);
			challenge = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
		}
		const first = new Uint8Array(
			await crypto.subtle.digest("SHA-256", encode(`${DOMAIN}/prf`, scope, base64url(salt))),
		);
		// Bind the complete context while keeping HKDF info within browser size limits.
		const info = new Uint8Array(await crypto.subtle.digest("SHA-256", keyContext));
		const rpHash = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(rpId)));
		abort(signal);
		await beforePrompt?.();
		await checkpoint();
		const result = (await credentials.get({
			publicKey: {
				challenge,
				rpId,
				userVerification: "required",
				hints: [hint],
				allowCredentials: [
					{
						type: "public-key",
						id: new Uint8Array(id),
						...(transports ? { transports: [...transports] } : {}),
					},
				],
				extensions: { prf: { eval: { first } } } as AuthenticationExtensionsClientInputs,
			} as PublicKeyCredentialRequestOptions & { hints: PasskeyPrfHint[] },
			...(signal ? { signal } : {}),
		})) as PublicKeyCredential | null;
		let raw: Uint8Array<ArrayBuffer> | undefined;
		const outputs: Uint8Array[] = [];
		try {
			// Read once so even rejected or cancelled results can have their PRF bytes cleared.
			const output = result?.getClientExtensionResults?.() as
				| { prf?: { results?: { first?: unknown; second?: unknown } } }
				| undefined;
			let value: unknown;
			for (const name of ["first", "second"] as const) {
				const extensionValue = output?.prf?.results?.[name];
				let bytes: Uint8Array | undefined;
				if (extensionValue instanceof ArrayBuffer) bytes = new Uint8Array(extensionValue);
				else if (ArrayBuffer.isView(extensionValue))
					bytes = new Uint8Array(
						extensionValue.buffer,
						extensionValue.byteOffset,
						extensionValue.byteLength,
					);
				if (bytes) outputs.push(bytes);
				if (name === "first") {
					value = extensionValue;
					if (bytes?.buffer instanceof ArrayBuffer) raw = bytes as Uint8Array<ArrayBuffer>;
				}
			}
			abort(signal);
			await afterPrompt?.();
			await checkpoint();
			if (
				!result ||
				result.type !== "public-key" ||
				result.id !== credentialId ||
				!(result.rawId instanceof ArrayBuffer) ||
				!equal(new Uint8Array(result.rawId), id)
			)
				throw new Error("The returned passkey does not match the wallet root.");
			const response = result.response as AuthenticatorAssertionResponse;
			if (
				!(response?.authenticatorData instanceof ArrayBuffer) ||
				!(response.clientDataJSON instanceof ArrayBuffer)
			)
				throw new Error("The root passkey assertion is invalid.");
			const auth = new Uint8Array(response.authenticatorData);
			if (auth.length < 37 || !equal(auth.subarray(0, 32), rpHash) || (auth[32]! & 5) !== 5)
				throw new Error("The root passkey must verify the user and relying party.");
			const client = JSON.parse(
				new TextDecoder("utf-8", { fatal: true }).decode(response.clientDataJSON),
			);
			if (
				!client ||
				client.type !== "webauthn.get" ||
				client.challenge !== base64url(challenge) ||
				client.origin !== origin ||
				(client.crossOrigin !== undefined && client.crossOrigin !== false)
			)
				throw new Error("The root passkey assertion does not match this request.");
			if (!raw || raw.length !== 32) {
				const detail = !output?.prf
					? "no PRF extension"
					: value === undefined
						? "the PRF extension without a result"
						: !raw
							? "a PRF result in an unexpected format"
							: `a ${raw.length}-byte PRF result`;
				throw new Error(
					`Passkey approval completed, but the browser returned ${detail}. A 32-byte PRF result is required to protect this grant key.`,
				);
			}
			await checkpoint();
			const material = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]);
			await checkpoint();
			const key = await crypto.subtle.deriveKey(
				{ name: "HKDF", hash: "SHA-256", salt, info },
				material,
				{ name: "AES-GCM", length: 256 },
				false,
				["encrypt", "decrypt"],
			);
			await checkpoint();
			return key;
		} finally {
			for (const bytes of outputs) bytes.fill(0);
		}
	};
}

export async function encryptDelegateSecret(
	key: CryptoKey,
	plaintext: Uint8Array,
	context: string,
): Promise<EncryptedDelegateSecret> {
	if (!(plaintext instanceof Uint8Array) || typeof context !== "string" || !context)
		throw new TypeError("The delegate secret or context is invalid.");
	const iv = crypto.getRandomValues(new Uint8Array(12));
	// WebCrypto copies the input. Clear our copy even when encryption fails.
	const copy = new Uint8Array(plaintext);
	try {
		const ciphertext = await crypto.subtle.encrypt(
			{ name: "AES-GCM", iv, additionalData: encode(`${DOMAIN}/secret`, context), tagLength: 128 },
			key,
			copy,
		);
		return { version: 1, iv, ciphertext: new Uint8Array(ciphertext) };
	} finally {
		copy.fill(0);
	}
}

/** The caller owns the returned plaintext and must clear it after use. */
export async function decryptDelegateSecret(
	key: CryptoKey,
	envelope: EncryptedDelegateSecret,
	context: string,
): Promise<Uint8Array> {
	if (envelope?.version !== 1) throw new TypeError("The delegate secret version is unsupported.");
	if (typeof context !== "string" || !context)
		throw new TypeError("The delegate secret context is invalid.");
	requireBytes(envelope.iv, 12, "delegate secret IV");
	if (!(envelope.ciphertext instanceof Uint8Array) || envelope.ciphertext.length < 16)
		throw new TypeError("The encrypted delegate secret is invalid.");
	return new Uint8Array(
		await crypto.subtle.decrypt(
			{
				name: "AES-GCM",
				iv: new Uint8Array(envelope.iv),
				additionalData: encode(`${DOMAIN}/secret`, context),
				tagLength: 128,
			},
			key,
			new Uint8Array(envelope.ciphertext),
		),
	);
}
