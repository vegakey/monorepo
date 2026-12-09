import { base64url, equal } from "./bytes";

/** Public metadata for a separate grant-protection passkey; contains no PRF output. */
export interface PasskeyPrfBinding {
	readonly version: 1;
	readonly credentialId: string;
	readonly rpId: string;
	readonly origin: string;
	readonly credentialTransports?: readonly AuthenticatorTransport[];
}

export type PasskeyPrfCapability = "supported" | "unsupported" | "unknown";
export type PasskeyPrfHint = "client-device" | "hybrid";

/** Injectable subset of the browser's static PublicKeyCredential API. */
export interface PasskeyPrfPublicKeyCredential {
	getClientCapabilities?(): Promise<Record<string, boolean>>;
}

export interface PasskeyPrfCapabilities {
	readonly prf: PasskeyPrfCapability;
	readonly hybridTransport: PasskeyPrfCapability;
	readonly passkeyPlatformAuthenticator: PasskeyPrfCapability;
}

/** Browser support does not establish that a local provider or credential supports PRF.
 * Missing keys/API and rejected queries remain unknown. See WebAuthn §5.1.7:
 * https://www.w3.org/TR/webauthn-3/#sctn-getClientCapabilities
 */
export async function getPasskeyPrfCapabilities(
	input: {
		publicKeyCredential?: PasskeyPrfPublicKeyCredential | null;
	} = {},
): Promise<PasskeyPrfCapabilities> {
	const api =
		input.publicKeyCredential === undefined
			? (globalThis.PublicKeyCredential as PasskeyPrfPublicKeyCredential | undefined)
			: input.publicKeyCredential;
	let capabilities: Record<string, boolean> | undefined;
	try {
		capabilities = await api?.getClientCapabilities?.();
	} catch {
		// Capability discovery is optional; a real credential probe is still authoritative.
	}
	const capability = (key: string): PasskeyPrfCapability => {
		const value = capabilities && Object.hasOwn(capabilities, key) ? capabilities[key] : undefined;
		return value === true ? "supported" : value === false ? "unsupported" : "unknown";
	};
	return {
		prf: capability("extension:prf"),
		hybridTransport: capability("hybridTransport"),
		passkeyPlatformAuthenticator: capability("passkeyPlatformAuthenticator"),
	};
}

/** @internal Shared preflight for enrollment, selection and unlock. */
export async function requirePasskeyPrfSupport(
	publicKeyCredential?: PasskeyPrfPublicKeyCredential | null,
) {
	if (
		(
			await getPasskeyPrfCapabilities(
				publicKeyCredential === undefined ? {} : { publicKeyCredential },
			)
		).prf === "unsupported"
	)
		throw new Error(
			"This browser reports that WebAuthn PRF is unsupported. Use a browser with PRF support; scanning a QR code cannot add PRF support to this browser.",
		);
}

/** Hints guide browser UI; they neither force a provider nor guarantee PRF support. */
export function passkeyPrfHint(hint?: PasskeyPrfHint, knownLocalPrf?: boolean): PasskeyPrfHint {
	if (hint !== undefined && hint !== "client-device" && hint !== "hybrid")
		throw new TypeError("The protection passkey hint is invalid.");
	if (knownLocalPrf !== undefined && typeof knownLocalPrf !== "boolean")
		throw new TypeError("The known local PRF availability is invalid.");
	return hint ?? (knownLocalPrf === true ? "client-device" : "hybrid");
}

const transports = new Set(["ble", "hybrid", "internal", "nfc", "usb"]);
const fields = new Set(["version", "credentialId", "rpId", "origin", "credentialTransports"]);
const encoder = new TextEncoder();
const unsupported =
	"This passkey provider did not enable PRF protection. Try Google Password Manager in a supported browser or a PRF-capable security key. Choose the provider in the browser prompt; the app cannot force a particular provider.";

function credentialBytes(id: unknown): Uint8Array<ArrayBuffer> {
	if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id) || id.length > 1366)
		throw new TypeError("The protection passkey credential ID is invalid.");
	const bytes = Uint8Array.from(atob(id.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
		c.charCodeAt(0),
	);
	if (!bytes.length || bytes.length > 1024 || base64url(bytes) !== id)
		throw new TypeError("The protection passkey credential ID is invalid.");
	return bytes;
}

function assertContext(rpId: unknown, origin: unknown): void {
	if (typeof rpId !== "string" || typeof origin !== "string")
		throw new TypeError("The protection passkey relying party or origin is invalid.");
	let url: URL;
	try {
		url = new URL(origin);
	} catch {
		throw new TypeError("The protection passkey origin is invalid.");
	}
	if (
		url.origin !== origin ||
		!["https:", "http:"].includes(url.protocol) ||
		rpId.length > 253 ||
		!rpId.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
		(url.hostname !== rpId && !url.hostname.endsWith(`.${rpId}`))
	)
		throw new TypeError("The protection passkey relying party or origin is invalid.");
}

function assertTransports(value: unknown): asserts value is AuthenticatorTransport[] {
	if (
		!Array.isArray(value) ||
		value.length > transports.size ||
		new Set(value).size !== value.length ||
		!Array.from(value).every(
			(transport) => typeof transport === "string" && transports.has(transport),
		)
	)
		throw new TypeError("The protection passkey transports are invalid.");
}

/** Validates saved public metadata without prompting. Expected context must come from the app. */
export function assertPasskeyPrfBinding(
	binding: unknown,
	expected: { rpId: string; origin: string },
): asserts binding is PasskeyPrfBinding {
	assertContext(expected.rpId, expected.origin);
	if (
		!binding ||
		typeof binding !== "object" ||
		![Object.prototype, null].includes(Object.getPrototypeOf(binding)) ||
		Reflect.ownKeys(binding).some((key) => typeof key !== "string" || !fields.has(key)) ||
		["version", "credentialId", "rpId", "origin"].some((key) => !Object.hasOwn(binding, key)) ||
		Object.values(Object.getOwnPropertyDescriptors(binding)).some(
			(property) => !("value" in property),
		)
	)
		throw new TypeError("The protection passkey binding is invalid.");
	const saved = binding as Record<string, unknown>;
	if (saved.version !== 1 || saved.rpId !== expected.rpId || saved.origin !== expected.origin)
		throw new TypeError(
			"The protection passkey binding does not match this relying party and origin.",
		);
	credentialBytes(saved.credentialId);
	if ("credentialTransports" in saved) assertTransports(saved.credentialTransports);
}

async function checkpoint(check: (() => Promise<void>) | undefined, signal?: AbortSignal) {
	signal?.throwIfAborted();
	await check?.();
	signal?.throwIfAborted();
}

function resultBytes(value: unknown): Uint8Array | undefined {
	if (value instanceof ArrayBuffer) return new Uint8Array(value);
	if (ArrayBuffer.isView(value))
		return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
	return undefined;
}

/** Enrolls a new discoverable passkey chosen by the user, independently of any wallet root.
 * The user chooses the provider in the browser prompt; the app cannot force a provider.
 */
export async function createPasskeyPrfBinding(input: {
	rpId: string;
	origin: string;
	credentials: Pick<CredentialsContainer, "create">;
	check?(): Promise<void>;
	signal?: AbortSignal;
	displayName?: string;
	publicKeyCredential?: PasskeyPrfPublicKeyCredential | null;
}): Promise<PasskeyPrfBinding> {
	const { rpId, origin, credentials, check, signal } = input;
	assertContext(rpId, origin);
	const displayName = input.displayName ?? "Grant protection";
	if (typeof displayName !== "string" || !displayName.trim())
		throw new TypeError("A protection passkey display name is required.");
	await checkpoint(check, signal);
	await requirePasskeyPrfSupport(input.publicKeyCredential);
	const challenge = crypto.getRandomValues(new Uint8Array(32));
	const userId = crypto.getRandomValues(new Uint8Array(32));
	const rpHash = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(rpId)));
	await checkpoint(check, signal);
	const credential = (await credentials.create({
		publicKey: {
			rp: { id: rpId, name: rpId },
			user: { id: userId, name: `grant-${base64url(userId)}`, displayName },
			challenge: challenge.slice(),
			pubKeyCredParams: [{ type: "public-key", alg: -7 }],
			authenticatorSelection: {
				residentKey: "required",
				requireResidentKey: true,
				userVerification: "required",
			},
			attestation: "none",
			extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
		},
		...(signal ? { signal } : {}),
	})) as PublicKeyCredential | null;
	const outputs: Uint8Array[] = [];
	try {
		// Capture extension bytes before any rejection, including cancellation after the prompt.
		const extensions = credential?.getClientExtensionResults?.() as
			| { prf?: { enabled?: unknown; results?: { first?: unknown; second?: unknown } } }
			| undefined;
		for (const name of ["first", "second"] as const) {
			const value = extensions?.prf?.results?.[name];
			const bytes = resultBytes(value);
			if (bytes) outputs.push(bytes);
		}
		await checkpoint(check, signal);
		if (!credential || credential.type !== "public-key")
			throw new Error("The browser did not return a protection passkey registration.");
		const id = credentialBytes(credential.id);
		if (!(credential.rawId instanceof ArrayBuffer) || !equal(new Uint8Array(credential.rawId), id))
			throw new Error("The protection passkey credential ID does not match its registration.");
		const response = credential.response as AuthenticatorAttestationResponse;
		if (
			!(response?.clientDataJSON instanceof ArrayBuffer) ||
			typeof response.getAuthenticatorData !== "function"
		)
			throw new Error("The protection passkey registration data is invalid.");
		const client = JSON.parse(
			new TextDecoder("utf-8", { fatal: true }).decode(response.clientDataJSON),
		);
		if (
			!client ||
			client.type !== "webauthn.create" ||
			client.challenge !== base64url(challenge) ||
			client.origin !== origin ||
			(client.crossOrigin !== undefined && client.crossOrigin !== false)
		)
			throw new Error("The protection passkey registration does not match this request.");
		const authData = response.getAuthenticatorData();
		if (!(authData instanceof ArrayBuffer))
			throw new Error("The protection passkey authenticator data is invalid.");
		const auth = new Uint8Array(authData);
		const idLength = auth.length >= 55 ? new DataView(authData).getUint16(53) : 0;
		if (
			auth.length <= 55 + idLength ||
			!equal(auth.subarray(0, 32), rpHash) ||
			(auth[32]! & 0x45) !== 0x45 ||
			idLength !== id.length ||
			!equal(auth.subarray(55, 55 + idLength), id)
		)
			throw new Error(
				"The protection passkey must verify the relying party, user and attested credential.",
			);
		if (
			typeof response.getPublicKeyAlgorithm !== "function" ||
			response.getPublicKeyAlgorithm() !== -7
		)
			throw new Error(
				"The protection passkey must use ES256. Try another authenticator or current browser.",
			);
		if (extensions?.prf?.enabled !== true) throw new Error(unsupported);
		const credentialTransports = response.getTransports?.();
		if (credentialTransports !== undefined) assertTransports(credentialTransports);
		const binding: PasskeyPrfBinding = {
			version: 1,
			credentialId: credential.id,
			rpId,
			origin,
			...(credentialTransports === undefined
				? {}
				: { credentialTransports: [...credentialTransports] }),
		};
		assertPasskeyPrfBinding(binding, { rpId, origin });
		await checkpoint(check, signal);
		return binding;
	} finally {
		for (const bytes of outputs) bytes.fill(0);
	}
}

/** Selects an existing discoverable credential and proves PRF works before returning metadata.
 * Never creates a credential or derives a wallet key. An unknown local provider defaults to
 * the hybrid UI hint; callers may prefer this device when they already know it supports PRF.
 */
export async function selectPasskeyPrfBinding(input: {
	rpId: string;
	origin: string;
	credentials: Pick<CredentialsContainer, "get">;
	publicKeyCredential?: PasskeyPrfPublicKeyCredential | null;
	knownLocalPrf?: boolean;
	hint?: PasskeyPrfHint;
	check?(): Promise<void>;
	signal?: AbortSignal;
}): Promise<PasskeyPrfBinding> {
	const { rpId, origin, credentials, check, signal } = input;
	assertContext(rpId, origin);
	const hint = passkeyPrfHint(input.hint, input.knownLocalPrf);
	await checkpoint(check, signal);
	await requirePasskeyPrfSupport(input.publicKeyCredential);
	const challenge = crypto.getRandomValues(new Uint8Array(32));
	const first = crypto.getRandomValues(new Uint8Array(32));
	const rpHash = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(rpId)));
	await checkpoint(check, signal);
	const credential = (await credentials.get({
		publicKey: {
			rpId,
			challenge: challenge.slice(),
			userVerification: "required",
			hints: [hint],
			extensions: { prf: { eval: { first } } } as AuthenticationExtensionsClientInputs,
		} as PublicKeyCredentialRequestOptions & { hints: PasskeyPrfHint[] },
		...(signal ? { signal } : {}),
	})) as PublicKeyCredential | null;
	const outputs: Uint8Array[] = [];
	try {
		const extensions = credential?.getClientExtensionResults?.() as
			| { prf?: { results?: { first?: unknown; second?: unknown } } }
			| undefined;
		let output: Uint8Array | undefined;
		for (const name of ["first", "second"] as const) {
			const value = extensions?.prf?.results?.[name];
			const bytes = resultBytes(value);
			if (bytes) outputs.push(bytes);
			if (name === "first") output = bytes;
		}
		await checkpoint(check, signal);
		if (!credential || credential.type !== "public-key")
			throw new Error("The browser did not return an existing protection passkey.");
		const id = credentialBytes(credential.id);
		if (!(credential.rawId instanceof ArrayBuffer) || !equal(new Uint8Array(credential.rawId), id))
			throw new Error("The protection passkey credential ID does not match its assertion.");
		const response = credential.response as AuthenticatorAssertionResponse;
		if (
			!(response?.authenticatorData instanceof ArrayBuffer) ||
			!(response.clientDataJSON instanceof ArrayBuffer)
		)
			throw new Error("The protection passkey assertion data is invalid.");
		const auth = new Uint8Array(response.authenticatorData);
		if (auth.length < 37 || !equal(auth.subarray(0, 32), rpHash) || (auth[32]! & 5) !== 5)
			throw new Error("The protection passkey must verify the relying party and user.");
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
			throw new Error("The protection passkey assertion does not match this request.");
		if (!output || output.length !== 32)
			throw new Error(
				"This existing passkey did not return a 32-byte PRF result. Choose a PRF-capable passkey provider or security key in the browser prompt.",
			);
		const binding: PasskeyPrfBinding = { version: 1, credentialId: credential.id, rpId, origin };
		assertPasskeyPrfBinding(binding, { rpId, origin });
		await checkpoint(check, signal);
		return binding;
	} finally {
		for (const bytes of outputs) bytes.fill(0);
	}
}
