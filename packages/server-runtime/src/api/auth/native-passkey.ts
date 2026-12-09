import {
	verifyAuthenticationResponse,
	verifyRegistrationResponse,
	type AuthenticationResponseJSON,
	type RegistrationResponseJSON,
	type VerifiedRegistrationResponse,
} from "@simplewebauthn/server";
import { decodeCredentialPublicKey, isoCBOR } from "@simplewebauthn/server/helpers";

/** RFC 9964: AKP (7), ML-DSA-44 (-48), pub (-1), empty signing context. */
export const NATIVE_ML_DSA_44 = -48;
export const NATIVE_ES256 = -7;
export const ACCOUNT_CLASSICAL_ALGORITHMS = [-8, -7, -257];
export const ACCOUNT_PASSKEY_ALGORITHMS = [NATIVE_ML_DSA_44, NATIVE_ES256];
export type NativePasskeyAlgorithm = "es256" | "ml-dsa-44";

export function accountPasskeyAlgorithms(algorithm?: NativePasskeyAlgorithm): number[] {
	return algorithm
		? [algorithm === "es256" ? NATIVE_ES256 : NATIVE_ML_DSA_44]
		: ACCOUNT_PASSKEY_ALGORITHMS;
}

function base64url(value: unknown): Uint8Array<ArrayBuffer> {
	if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value))
		throw new Error("Invalid WebAuthn base64url value.");
	const bytes = Buffer.from(value, "base64url");
	if (bytes.toString("base64url") !== value) throw new Error("Noncanonical WebAuthn base64url.");
	return new Uint8Array(bytes);
}

/** Decode one complete COSE key. Re-encoding also rejects duplicate labels. */
function publicKeyMap(publicKey: Uint8Array) {
	if (publicKey.length > 4096) throw new Error("WebAuthn public key is too large.");
	const key = decodeCredentialPublicKey(new Uint8Array(publicKey));
	if (!(key instanceof Map) || !Buffer.from(isoCBOR.encode(key)).equals(Buffer.from(publicKey)))
		throw new Error("Invalid or ambiguous WebAuthn COSE key.");
	return key;
}

/** Stored account keys are base64 COSE, never raw keys or an algorithm label supplied by a client. */
export function extractNativeMlDsa44PublicKey(publicKey: Uint8Array): Uint8Array<ArrayBuffer> {
	const key = publicKeyMap(publicKey);
	const pub = key.get(-1);
	if (
		key.get(1) !== 7 ||
		key.get(3) !== NATIVE_ML_DSA_44 ||
		key.has(-2) ||
		!(pub instanceof Uint8Array) ||
		pub.length !== 1312
	)
		throw new Error("A native ML-DSA-44 public key is required.");
	return new Uint8Array(pub);
}

/** ES256 uses a compressed SEC1 P-256 point: 0x02/0x03 || x[32]. */
export function extractNativePasskeyPublicKey(publicKey: Uint8Array): {
	algorithm: NativePasskeyAlgorithm;
	publicKey: Uint8Array<ArrayBuffer>;
} {
	const key = publicKeyMap(publicKey);
	if (key.get(3) === NATIVE_ML_DSA_44) {
		return { algorithm: "ml-dsa-44", publicKey: extractNativeMlDsa44PublicKey(publicKey) };
	}
	const x = key.get(-2);
	const y = key.get(-3);
	if (
		key.get(1) !== 2 ||
		key.get(3) !== NATIVE_ES256 ||
		key.get(-1) !== 1 ||
		key.has(-4) ||
		!(x instanceof Uint8Array) ||
		x.length !== 32 ||
		!(y instanceof Uint8Array) ||
		y.length !== 32
	)
		throw new Error("A native ES256 or ML-DSA-44 public key is required.");
	const raw = Buffer.concat([Buffer.from([4]), x, y]);
	// OpenSSL validates that both coordinates represent a point on P-256.
	const validated = ECDH.convertKey(raw, "prime256v1", undefined, undefined, "compressed");
	if (typeof validated === "string" || validated.length !== 33)
		throw new Error("Invalid compressed ES256 public key.");
	return { algorithm: "es256", publicKey: new Uint8Array(validated) };
}

export function nativePasskeyAlgorithm(publicKey: Uint8Array): NativePasskeyAlgorithm | "other" {
	try {
		return extractNativePasskeyPublicKey(publicKey).algorithm;
	} catch {
		return "other";
	}
}

/** P-256 WebAuthn signatures are canonical DER, not fixed-width IEEE P1363. */
function validateEs256Signature(signature: Uint8Array) {
	if (
		signature.length < 8 ||
		signature.length > 72 ||
		signature[0] !== 0x30 ||
		signature[1] !== signature.length - 2
	)
		throw new Error("Invalid ES256 DER signature width.");
	let offset = 2;
	for (let i = 0; i < 2; i++) {
		if (signature[offset++] !== 2) throw new Error("Invalid ES256 DER integer.");
		const length = signature[offset++];
		if (length === undefined || length < 1 || length > 33 || offset + length > signature.length)
			throw new Error("Invalid ES256 signature component width.");
		const first = signature[offset]!;
		if (
			(first & 0x80) !== 0 ||
			(length > 1 && first === 0 && (signature[offset + 1]! & 0x80) === 0)
		)
			throw new Error("Noncanonical ES256 DER integer.");
		offset += length;
	}
	if (offset !== signature.length) throw new Error("Trailing ES256 signature bytes.");
}

/** Account ceremonies run in the current browsing context, never a cross-origin iframe. */
function validateClientData(response: RegistrationResponseJSON | AuthenticationResponseJSON) {
	const id = base64url(response.id);
	if (!id.length || id.length > 1023 || response.rawId !== response.id)
		throw new Error("Invalid WebAuthn credential ID.");
	const bytes = base64url(response.response.clientDataJSON);
	if (bytes.length > 16_384) throw new Error("WebAuthn client data is too large.");
	const client = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
	if (
		!client ||
		typeof client !== "object" ||
		Array.isArray(client) ||
		(client.crossOrigin !== undefined && client.crossOrigin !== false) ||
		client.topOrigin !== undefined
	)
		throw new Error("Cross-origin WebAuthn ceremonies are unavailable.");
	base64url(client.challenge);
}

/** Uses SimpleWebAuthn 14's maintained WebAuthn parser and native WebCrypto ML-DSA verifier. */
export async function verifyNativePasskeyRegistration(input: {
	response: RegistrationResponseJSON;
	expectedChallenge: string;
	expectedOrigin: string;
	expectedRPID: string;
	algorithm?: NativePasskeyAlgorithm | undefined;
}): Promise<VerifiedRegistrationResponse> {
	validateClientData(input.response);
	base64url(input.response.response.attestationObject);
	const result = await verifyRegistrationResponse({
		...input,
		requireUserVerification: true,
		requireUserPresence: true,
		supportedAlgorithmIDs: accountPasskeyAlgorithms(input.algorithm),
	});
	const info = result.registrationInfo;
	if (!result.verified || !info || info.credential.id !== input.response.id)
		throw new Error("WebAuthn registration was not verified.");
	const key = publicKeyMap(info.credential.publicKey);
	if (input.algorithm || key.get(3) === NATIVE_ML_DSA_44 || key.get(3) === NATIVE_ES256)
		extractNativePasskeyPublicKey(info.credential.publicKey);
	return result;
}

/** The caller owns challenge consumption and durable conditional counter persistence. */
export async function verifyNativePasskeyAuthentication(input: {
	response: AuthenticationResponseJSON;
	expectedChallenge: string;
	expectedOrigin: string;
	expectedRPID: string;
	credential: { id: string; publicKey: Uint8Array; counter: number };
}) {
	validateClientData(input.response);
	if (input.response.id !== input.credential.id)
		throw new Error("WebAuthn credential does not match the enrolled key.");
	const key = publicKeyMap(input.credential.publicKey);
	const signature = base64url(input.response.response.signature);
	base64url(input.response.response.authenticatorData);
	if (key.get(3) === NATIVE_ML_DSA_44 || key.get(1) === 7) {
		extractNativeMlDsa44PublicKey(input.credential.publicKey);
		if (signature.length !== 2420) throw new Error("Invalid ML-DSA-44 signature width.");
	} else if (key.get(3) === NATIVE_ES256 || key.get(1) === 2) {
		extractNativePasskeyPublicKey(input.credential.publicKey);
		validateEs256Signature(signature);
	}
	if (!Number.isSafeInteger(input.credential.counter) || input.credential.counter < 0)
		throw new Error("Invalid enrolled WebAuthn counter.");
	const result = await verifyAuthenticationResponse({
		...input,
		credential: { ...input.credential, publicKey: new Uint8Array(input.credential.publicKey) },
		requireUserVerification: true,
	});
	if (!result.verified) throw new Error("WebAuthn signature was not verified.");
	return result;
}
import { ECDH } from "node:crypto";
