// Browser-local proof only. This record never represents a Vegakey account or sign-in authority.
export const PLAYGROUND_PASSKEY_DEMO_STORAGE_KEY = "vegakey.playground.passkey-demo.v1";
const RECOVERY =
	"Close the preview and choose Reset passkey demo in the Experience sidebar, then try again. Your saved passkey stays in your device’s passkey manager.";

interface DemoCredential {
	version: 1;
	id: string;
	publicKey: string;
	origin: string;
	rpId: string;
}

function checkAborted(signal?: AbortSignal): void {
	if (signal?.aborted) {
		throw new DOMException(
			"The passkey demo was cancelled. Open the dialog and try again.",
			"AbortError",
		);
	}
}

function encode(value: Uint8Array): string {
	return btoa(String.fromCharCode(...value))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

function decode(value: unknown, maxBytes: number): Uint8Array<ArrayBuffer> {
	if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value) || value.length > maxBytes * 2) {
		throw new Error("Invalid encoded credential data.");
	}
	const decoded = Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
		c.charCodeAt(0),
	);
	if (decoded.length > maxBytes || encode(decoded) !== value)
		throw new Error("Invalid encoded credential data.");
	return decoded;
}

function bytes(value: unknown): Uint8Array<ArrayBuffer> {
	if (!(value instanceof ArrayBuffer))
		throw new Error("The browser returned invalid passkey data. Try again.");
	return new Uint8Array(value);
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

function storage(): Storage {
	try {
		return window.localStorage;
	} catch {
		throw new Error("Allow local storage for this site to use the passkey demo.");
	}
}

function readRecord(): DemoCredential | null {
	let serialized: string | null;
	try {
		serialized = storage().getItem(PLAYGROUND_PASSKEY_DEMO_STORAGE_KEY);
	} catch {
		throw new Error("Allow local storage for this site to use the passkey demo.");
	}
	if (serialized === null) return null;
	try {
		if (serialized.length > 8192) throw new Error();
		const record: unknown = JSON.parse(serialized);
		if (!record || typeof record !== "object") throw new Error();
		const value = record as DemoCredential;
		if (
			value.version !== 1 ||
			value.origin !== window.location.origin ||
			value.rpId !== window.location.hostname
		)
			throw new Error();
		decode(value.id, 1023);
		decode(value.publicKey, 1024);
		return value;
	} catch {
		throw new Error(`The saved local passkey demo is invalid. ${RECOVERY}`);
	}
}

async function importPublicKey(value: string): Promise<CryptoKey> {
	return crypto.subtle.importKey(
		"spki",
		decode(value, 1024),
		{ name: "ECDSA", namedCurve: "P-256" },
		false,
		["verify"],
	);
}

function validateClientData(data: Uint8Array, challenge: Uint8Array, type: string): void {
	let client: Record<string, unknown>;
	try {
		client = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
	} catch {
		throw new Error("The passkey returned invalid client data. Try again.");
	}
	if (
		!client ||
		client.type !== type ||
		client.challenge !== encode(challenge) ||
		client.origin !== window.location.origin ||
		(client.crossOrigin !== undefined && client.crossOrigin !== false) ||
		client.topOrigin !== undefined
	) {
		throw new Error("The passkey challenge, origin or operation could not be verified. Try again.");
	}
}

async function validateAuthenticatorData(data: Uint8Array): Promise<void> {
	const rpHash = new Uint8Array(
		await crypto.subtle.digest("SHA-256", new TextEncoder().encode(window.location.hostname)),
	);
	if (data.length < 37 || !equal(data.subarray(0, 32), rpHash)) {
		throw new Error("The passkey relying party could not be verified. Try again.");
	}
	const flags = data[32]!;
	if ((flags & 0x05) !== 0x05 || ((flags & 0x10) !== 0 && (flags & 0x08) === 0)) {
		throw new Error(
			"The passkey did not confirm user presence and verification. Try again and unlock your authenticator.",
		);
	}
}

function credentialResult(result: Credential | null): PublicKeyCredential {
	if (!result)
		throw new Error("No passkey was returned. Try again and complete the browser prompt.");
	const credential = result as PublicKeyCredential;
	if (
		credential.type !== "public-key" ||
		!credential.response ||
		bytes(credential.rawId).length === 0 ||
		credential.rawId.byteLength > 1023 ||
		credential.id !== encode(bytes(credential.rawId))
	) {
		throw new Error("The browser returned an invalid passkey. Try again.");
	}
	return credential;
}

// WebAuthn ES256 signatures are DER INTEGER pairs. WebCrypto expects fixed-width r || s.
function invalidSignature(): Error {
	return new Error("The passkey signature is malformed. Try again.");
}

function signatureForWebCrypto(signature: Uint8Array): Uint8Array<ArrayBuffer> {
	if (
		signature.length < 8 ||
		signature.length > 72 ||
		signature[0] !== 0x30 ||
		signature[1] !== signature.length - 2
	)
		throw invalidSignature();
	let offset = 2;
	const raw = new Uint8Array(64);
	for (const target of [0, 32]) {
		if (signature[offset++] !== 0x02) throw invalidSignature();
		const length = signature[offset++];
		if (!length || length > 33 || offset + length > signature.length) throw invalidSignature();
		let integer = signature.subarray(offset, offset + length);
		offset += length;
		if (
			(integer[0]! & 0x80) !== 0 ||
			(integer.length > 1 && integer[0] === 0 && (integer[1]! & 0x80) === 0)
		)
			throw invalidSignature();
		if (integer[0] === 0) integer = integer.subarray(1);
		if (integer.length > 32) throw invalidSignature();
		raw.set(integer, target + 32 - integer.length);
	}
	if (offset !== signature.length) throw invalidSignature();
	return raw;
}

function promptCredential(
	operation: "create",
	options: CredentialCreationOptions,
): Promise<PublicKeyCredential>;
function promptCredential(
	operation: "get",
	options: CredentialRequestOptions,
): Promise<PublicKeyCredential>;
async function promptCredential(
	operation: "create" | "get",
	options: CredentialCreationOptions | CredentialRequestOptions,
): Promise<PublicKeyCredential> {
	try {
		const result =
			operation === "create"
				? await navigator.credentials.create(options as CredentialCreationOptions)
				: await navigator.credentials.get(options as CredentialRequestOptions);
		return credentialResult(result);
	} catch (error) {
		const browserError = error instanceof Error || error instanceof DOMException;
		if (browserError && ["NotAllowedError", "AbortError"].includes(error.name)) {
			throw new Error(
				"The passkey prompt was cancelled or timed out. Try again and complete the browser prompt. If the saved passkey is unavailable, reset the local demo before creating another.",
				{ cause: error },
			);
		}
		if (browserError && error.name === "NotSupportedError") {
			throw new Error(
				"This browser or authenticator cannot use the required P-256 passkey. Try a current browser with passkey support.",
				{ cause: error },
			);
		}
		if (browserError && error.name === "SecurityError") {
			throw new Error(
				"The browser blocked this passkey request. Open the playground directly on its HTTPS origin and try again.",
				{ cause: error },
			);
		}
		throw error;
	}
}

/** Create or verify a real passkey locally. Success never authenticates a Vegakey account. */
export async function runPlaygroundPasskeyDemo(
	signal?: AbortSignal,
	approvalContext?: string,
): Promise<"created" | "verified"> {
	checkAborted(signal);
	if (typeof window === "undefined" || !window.isSecureContext) {
		throw new Error("Passkeys need a secure context. Open the playground over HTTPS or localhost.");
	}
	if (
		/^\d+\.\d+\.\d+\.\d+$/.test(window.location.hostname) ||
		window.location.hostname.includes(":")
	) {
		throw new Error(
			"Passkeys need a domain name. Open the playground on localhost or a named HTTPS origin instead of a numeric IP address.",
		);
	}
	if (
		typeof PublicKeyCredential === "undefined" ||
		!navigator.credentials?.create ||
		!navigator.credentials?.get ||
		!globalThis.crypto?.subtle ||
		!crypto.getRandomValues
	) {
		throw new Error(
			"This browser does not support the passkey demo. Use a current browser with WebAuthn and WebCrypto support.",
		);
	}
	const record = readRecord();
	checkAborted(signal);
	if (approvalContext && !record)
		throw new Error("Sign in with your Vegakey passkey before approving access.");
	const nonce = crypto.getRandomValues(new Uint8Array(32));
	const challenge = approvalContext
		? new Uint8Array(
				await crypto.subtle.digest(
					"SHA-256",
					new TextEncoder().encode(`${encode(nonce)}:${approvalContext}`),
				),
			)
		: nonce;
	checkAborted(signal);
	if (!record) {
		const credential = await promptCredential("create", {
			...(signal ? { signal } : {}),
			publicKey: {
				rp: { id: window.location.hostname, name: "Vegakey" },
				user: {
					id: crypto.getRandomValues(new Uint8Array(32)),
					name: "playground-demo",
					displayName: "Local playground demo",
				},
				challenge,
				pubKeyCredParams: [{ type: "public-key", alg: -7 }],
				authenticatorSelection: { userVerification: "required", residentKey: "preferred" },
				attestation: "none",
				timeout: 60_000,
			},
		});
		checkAborted(signal);
		const response = credential.response as AuthenticatorAttestationResponse;
		validateClientData(bytes(response.clientDataJSON), challenge, "webauthn.create");
		if (
			typeof response.getPublicKey !== "function" ||
			typeof response.getPublicKeyAlgorithm !== "function" ||
			typeof response.getAuthenticatorData !== "function"
		) {
			throw new Error(
				"This browser cannot export passkey verification data. Try a current browser before creating another passkey.",
			);
		}
		if (response.getPublicKeyAlgorithm() !== -7)
			throw new Error(
				"The passkey did not use the required ES256 algorithm. Try another authenticator.",
			);
		const authData = bytes(response.getAuthenticatorData());
		await validateAuthenticatorData(authData);
		checkAborted(signal);
		const idLength = authData.length >= 55 ? new DataView(authData.buffer).getUint16(53) : 0;
		if (
			(authData[32]! & 0x40) === 0 ||
			idLength === 0 ||
			authData.length <= 55 + idLength ||
			!equal(authData.subarray(55, 55 + idLength), bytes(credential.rawId))
		) {
			throw new Error("The new passkey credential data could not be verified. Try again.");
		}
		const publicKey = response.getPublicKey();
		if (!publicKey)
			throw new Error("The browser did not return a passkey public key. Try a current browser.");
		const encodedKey = encode(bytes(publicKey));
		await importPublicKey(encodedKey);
		checkAborted(signal);
		const serialized = JSON.stringify({
			version: 1,
			id: credential.id,
			publicKey: encodedKey,
			origin: window.location.origin,
			rpId: window.location.hostname,
		} satisfies DemoCredential);
		try {
			const store = storage();
			store.setItem(PLAYGROUND_PASSKEY_DEMO_STORAGE_KEY, serialized);
			if (store.getItem(PLAYGROUND_PASSKEY_DEMO_STORAGE_KEY) !== serialized) throw new Error();
		} catch {
			throw new Error(
				"The passkey was created but its public details could not be saved. Allow local storage before trying again. You can remove the unused passkey in your device's passkey manager.",
			);
		}
		checkAborted(signal);
		return "created";
	}
	let key: CryptoKey;
	try {
		key = await importPublicKey(record.publicKey);
	} catch {
		checkAborted(signal);
		throw new Error(`The saved local passkey public key is invalid. ${RECOVERY}`);
	}
	checkAborted(signal);
	const credential = await promptCredential("get", {
		...(signal ? { signal } : {}),
		publicKey: {
			challenge,
			rpId: record.rpId,
			allowCredentials: [{ type: "public-key", id: decode(record.id, 1023) }],
			userVerification: "required",
			timeout: 60_000,
		},
	});
	checkAborted(signal);
	if (credential.id !== record.id)
		throw new Error(
			"The browser returned a different passkey. Try again with the saved demo passkey.",
		);
	const response = credential.response as AuthenticatorAssertionResponse;
	const clientData = bytes(response.clientDataJSON);
	validateClientData(clientData, challenge, "webauthn.get");
	const authData = bytes(response.authenticatorData);
	await validateAuthenticatorData(authData);
	checkAborted(signal);
	const clientHash = new Uint8Array(await crypto.subtle.digest("SHA-256", clientData));
	checkAborted(signal);
	const signedData = new Uint8Array(authData.length + clientHash.length);
	signedData.set(authData);
	signedData.set(clientHash, authData.length);
	const verified = await crypto.subtle.verify(
		{ name: "ECDSA", hash: "SHA-256" },
		key,
		signatureForWebCrypto(bytes(response.signature)),
		signedData,
	);
	checkAborted(signal);
	if (!verified) {
		throw new Error(
			"The passkey signature could not be verified. Try again with the saved demo passkey.",
		);
	}
	return "verified";
}

/** Verify the saved credential only. This never registers a passkey or changes sign-in state. */
export async function verifyPlaygroundPasskey(
	signal?: AbortSignal,
	context?: string,
): Promise<void> {
	checkAborted(signal);
	if (!readRecord()) throw new Error("Sign in with your passkey before verifying it.");
	const verificationContext = JSON.stringify({
		purpose: "vegakey-playground-passkey-verification",
		context: context?.trim() || "verify-existing-passkey",
	});
	const result = await runPlaygroundPasskeyDemo(signal, verificationContext);
	checkAborted(signal);
	if (result !== "verified") throw new Error("The saved passkey could not be verified. Try again.");
}

/** Forget public demo metadata only. This does not delete a passkey from its authenticator. */
export function resetPlaygroundPasskeyDemo(): void {
	try {
		const store = storage();
		store.removeItem(PLAYGROUND_PASSKEY_DEMO_STORAGE_KEY);
		if (store.getItem(PLAYGROUND_PASSKEY_DEMO_STORAGE_KEY) !== null) throw new Error();
	} catch {
		throw new Error(
			"The local passkey demo could not be reset. Allow local storage or clear this site's data in browser settings.",
		);
	}
}
