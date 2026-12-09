/** Vegakey off-chain approval protocol v1. This module has no import-time platform access. */
export type VegakeyJson =
	| null
	| boolean
	| number
	| string
	| VegakeyJson[]
	| { [key: string]: VegakeyJson };
export type VegakeyJsonObject = { [key: string]: VegakeyJson };
export type VegakeyApprovalErrorCode =
	| "INVALID_PROOF"
	| "INVALID_REQUEST"
	| "ORIGIN_MISMATCH"
	| "REQUEST_EXPIRED"
	| "SESSION_EXPIRED"
	| "POLICY_DENIED"
	| "UNSUPPORTED_CAPABILITY"
	| "USER_DENIED"
	| "USER_CANCELED"
	| "REPLAY"
	| "CONFLICT"
	| "NOT_FOUND";
export class VegakeyApprovalError extends Error {
	constructor(
		public readonly code: VegakeyApprovalErrorCode,
		message: string,
	) {
		super(message);
		this.name = "VegakeyApprovalError";
	}
}
export function approvalAssert(
	value: unknown,
	code: VegakeyApprovalErrorCode = "INVALID_PROOF",
	message = "Invalid approval proof",
): asserts value {
	if (!value) throw new VegakeyApprovalError(code, message);
}
export type VegakeyP256PublicKey = { kty: "EC"; crv: "P-256"; x: string; y: string };
export interface VegakeyApprovalSession {
	id: string;
	subject: string;
	audience: string;
	createdAt: number;
	expiresAt: number;
}
export interface VegakeyApprovalAction {
	type: string;
	schemaVersion: number;
	resource: string;
	parameters: VegakeyJsonObject;
}
export interface VegakeyApprovalPolicy {
	scopes: ("account:read" | "transactions:prepare")[];
	resources: string[];
	dataFields: string[];
}
export interface VegakeyApprovalAgent {
	id: string;
	name: string;
	publicKey: VegakeyP256PublicKey;
}
interface VegakeyRequestBase {
	version: 1;
	id: string;
	nonce: string;
	issuer: string;
	audience: string;
	requestingOrigin: string;
	subject: string;
	createdAt: number;
	expiresAt: number;
	context?: { wallet: string; network: string };
}
export type VegakeyApprovalRequest = VegakeyRequestBase &
	(
		| { kind: "message"; message: string; purpose: string }
		| { kind: "action"; action: VegakeyApprovalAction }
		| {
				kind: "grant";
				agent: VegakeyApprovalAgent;
				policy: VegakeyApprovalPolicy;
				grantExpiresAt: number;
		  }
	);
export type VegakeyApprovalRequestStatus =
	| "pending"
	| "approved"
	| "denied"
	| "expired"
	| "canceled"
	| "consumed";
export interface WebAuthnAssertionJSON {
	id: string;
	rawId: string;
	type: "public-key";
	authenticatorAttachment?: "platform" | "cross-platform";
	response: {
		clientDataJSON: string;
		authenticatorData: string;
		signature: string;
		userHandle?: string | null;
	};
	clientExtensionResults?: Record<string, never>;
}
export interface VegakeyApprovalReceiptClaims {
	version: 1;
	issuer: string;
	keyId: string;
	requestId: string;
	requestDigest: string;
	subject: string;
	audience: string;
	approvedAt: number;
	expiresAt: number;
	canonicalRequest: string;
	attemptId: string;
	attemptCreatedAt: number;
	attemptExpiresAt: number;
	challengeNonce: string;
	assertionDigest: string;
	credential: {
		id: string;
		publicKey: VegakeyP256PublicKey;
		algorithm: "ES256";
		bindingVersion: number;
	};
	rpId: string;
	origin: string;
	sessionId: string;
	proof: { type: "webauthn"; assertion: WebAuthnAssertionJSON };
}
export interface VegakeyApprovalReceipt extends VegakeyApprovalReceiptClaims {
	attestation: string;
}
export interface VegakeyApprovalGrant {
	id: string;
	requestId: string;
	subject: string;
	audience: string;
	sessionId: string;
	agent: VegakeyApprovalAgent;
	policy: VegakeyApprovalPolicy;
	issuedAt: number;
	expiresAt: number;
	revokedAt?: number;
}
export interface VegakeyApprovalPermit {
	version: 1;
	operationId: string;
	requestId: string;
	requestDigest: string;
	subject: string;
	audience: string;
	authorizedAt: number;
}
export interface VegakeyApprovalExpected {
	subject: string;
	action?: VegakeyApprovalAction;
	message?: string;
	purpose?: string;
	context?: { wallet: string; network: string };
}
export interface VegakeyApprovalSchema {
	type: string;
	version: number;
	/** Must reject unknown fields as well as invalid parameter values. */
	validate(parameters: VegakeyJsonObject): boolean;
	/** Trusted host uses this renderer with the complete action available for inspection. */
	describe(action: VegakeyApprovalAction): string;
}
export const VEGAKEY_APPROVAL_LIMITS = Object.freeze({
	messageBytes: 16_384,
	envelopeBytes: 65_536,
	requestLifetime: 600_000,
	attemptLifetime: 120_000,
	sessionLifetime: 86_400_000,
});

export function utf8(value: string): Uint8Array<ArrayBuffer> {
	assertUnicode(value);
	return new TextEncoder().encode(value);
}
export function decodeUtf8(value: Uint8Array): string {
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(value);
	} catch {
		throw new VegakeyApprovalError("INVALID_PROOF", "Invalid UTF-8");
	}
}
export function assertUnicode(value: string): void {
	for (let i = 0; i < value.length; i++) {
		const n = value.charCodeAt(i);
		if (n >= 0xd800 && n <= 0xdbff) {
			const low = value.charCodeAt(++i);
			approvalAssert(low >= 0xdc00 && low <= 0xdfff, "INVALID_REQUEST", "Invalid Unicode");
		} else approvalAssert(n < 0xdc00 || n > 0xdfff, "INVALID_REQUEST", "Invalid Unicode");
	}
}
/** RFC 8785 sorting and ECMAScript serialization, restricted to safe integer protocol numbers. */
export function canonicalVegakeyJson(value: unknown): string {
	const seen = new Set<object>();
	function encode(input: unknown, depth: number): string {
		approvalAssert(depth <= 64, "INVALID_REQUEST", "JSON nesting limit exceeded");
		if (input === null || typeof input === "boolean") return JSON.stringify(input);
		if (typeof input === "string") {
			assertUnicode(input);
			return JSON.stringify(input);
		}
		if (typeof input === "number") {
			approvalAssert(
				Number.isSafeInteger(input),
				"INVALID_REQUEST",
				"Numbers must be safe integers",
			);
			return JSON.stringify(input);
		}
		approvalAssert(
			typeof input === "object" && input !== null,
			"INVALID_REQUEST",
			"Expected JSON value",
		);
		approvalAssert(!seen.has(input), "INVALID_REQUEST", "Cyclic JSON");
		seen.add(input);
		let result: string;
		if (Array.isArray(input)) {
			approvalAssert(
				Object.keys(input).length === input.length,
				"INVALID_REQUEST",
				"Sparse arrays are unsupported",
			);
			result = `[${input.map((v) => encode(v, depth + 1)).join(",")}]`;
		} else {
			approvalAssert(
				Object.getPrototypeOf(input) === Object.prototype || Object.getPrototypeOf(input) === null,
				"INVALID_REQUEST",
				"Expected plain JSON object",
			);
			approvalAssert(
				Object.getOwnPropertySymbols(input).length === 0,
				"INVALID_REQUEST",
				"Symbol keys are unsupported",
			);
			result = `{${Object.keys(input)
				.toSorted()
				.map((key) => {
					assertUnicode(key);
					const descriptor = Object.getOwnPropertyDescriptor(input, key);
					approvalAssert(
						descriptor && "value" in descriptor,
						"INVALID_REQUEST",
						"JSON accessors are unsupported",
					);
					return `${JSON.stringify(key)}:${encode(descriptor.value, depth + 1)}`;
				})
				.join(",")}}`;
		}
		seen.delete(input);
		return result;
	}
	return encode(value, 0);
}
/** Parse wire JSON while rejecting duplicate keys, invalid Unicode and unsafe numbers. */
export function parseVegakeyJson(
	input: string,
	maxBytes: number = VEGAKEY_APPROVAL_LIMITS.envelopeBytes,
): VegakeyJson {
	approvalAssert(utf8(input).length <= maxBytes, "INVALID_REQUEST", "JSON exceeds size limit");
	let i = 0;
	function ws() {
		while (" \t\n\r".includes(input[i] ?? "!")) i++;
	}
	function str(): string {
		const start = i++;
		let escaped = false;
		for (; i < input.length; i++) {
			const c = input[i];
			if (!escaped && c === '"') {
				let result: unknown;
				try {
					result = JSON.parse(input.slice(start, ++i));
				} catch {
					throw new VegakeyApprovalError("INVALID_PROOF", "Invalid JSON string");
				}
				approvalAssert(typeof result === "string");
				assertUnicode(result);
				return result;
			}
			if (!escaped && c === "\\") escaped = true;
			else escaped = false;
		}
		throw new VegakeyApprovalError("INVALID_PROOF", "Unterminated JSON string");
	}
	function value(depth: number): VegakeyJson {
		approvalAssert(depth <= 64);
		ws();
		const c = input[i];
		if (c === '"') return str();
		if (c === "{") {
			i++;
			ws();
			const result: VegakeyJsonObject = Object.create(null) as VegakeyJsonObject;
			const keys = new Set<string>();
			if (input[i] === "}") {
				i++;
				return result;
			}
			while (true) {
				ws();
				approvalAssert(input[i] === '"');
				const key = str();
				approvalAssert(!keys.has(key), "INVALID_PROOF", "Duplicate JSON key");
				keys.add(key);
				ws();
				approvalAssert(input[i++] === ":");
				result[key] = value(depth + 1);
				ws();
				if (input[i] === "}") {
					i++;
					return result;
				}
				approvalAssert(input[i++] === ",");
			}
		}
		if (c === "[") {
			i++;
			ws();
			const result: VegakeyJson[] = [];
			if (input[i] === "]") {
				i++;
				return result;
			}
			while (true) {
				result.push(value(depth + 1));
				ws();
				if (input[i] === "]") {
					i++;
					return result;
				}
				approvalAssert(input[i++] === ",");
			}
		}
		for (const [token, literal] of [
			["true", true],
			["false", false],
			["null", null],
		] as const) {
			if (input.slice(i, i + token.length) === token) {
				i += token.length;
				return literal;
			}
		}
		const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(input.slice(i));
		approvalAssert(match);
		i += match[0].length;
		const n = Number(match[0]);
		approvalAssert(Number.isSafeInteger(n));
		return n;
	}
	const result = value(0);
	ws();
	approvalAssert(i === input.length);
	return result;
}
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
export function encodeBase64Url(bytes: Uint8Array): string {
	let out = "";
	let bits = 0;
	let n = 0;
	for (const byte of bytes) {
		n = (n << 8) | byte;
		bits += 8;
		while (bits >= 6) {
			bits -= 6;
			out += BASE64[(n >>> bits) & 63];
		}
	}
	if (bits) out += BASE64[(n << (6 - bits)) & 63];
	return out;
}
export function decodeBase64Url(value: string, max = 131_072): Uint8Array<ArrayBuffer> {
	approvalAssert(
		typeof value === "string" &&
			value.length <= Math.ceil((max * 4) / 3) &&
			/^[A-Za-z0-9_-]*$/.test(value) &&
			value.length % 4 !== 1,
	);
	const out = new Uint8Array(Math.floor((value.length * 6) / 8));
	let bits = 0;
	let n = 0;
	let at = 0;
	for (const c of value) {
		n = (n << 6) | BASE64.indexOf(c);
		bits += 6;
		if (bits >= 8) {
			bits -= 8;
			out[at++] = (n >>> bits) & 255;
		}
	}
	approvalAssert(out.length <= max && encodeBase64Url(out) === value);
	return out;
}
export function concatBytes(...values: Uint8Array[]): Uint8Array<ArrayBuffer> {
	const result = new Uint8Array(values.reduce((n, v) => n + v.length, 0));
	let i = 0;
	for (const v of values) {
		result.set(v, i);
		i += v.length;
	}
	return result;
}
export async function sha256(value: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
	return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", value));
}
export function randomVegakeyId(): string {
	return encodeBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(32)));
}
export async function digestVegakeyApprovalRequest(canonicalRequest: string): Promise<string> {
	return encodeBase64Url(
		await sha256(concatBytes(utf8("vegakey.approval.request/v1\0"), utf8(canonicalRequest))),
	);
}
export async function deriveVegakeyApprovalChallenge(
	requestDigest: string,
	challengeNonce: string,
): Promise<string> {
	const digest = decodeBase64Url(requestDigest, 32);
	const nonce = decodeBase64Url(challengeNonce, 32);
	approvalAssert(digest.length === 32 && nonce.length === 32);
	return encodeBase64Url(
		await sha256(concatBytes(utf8("vegakey.approval.assert/v1\0"), digest, nonce)),
	);
}
export function object(value: unknown): Record<string, unknown> {
	approvalAssert(value !== null && typeof value === "object" && !Array.isArray(value));
	return value as Record<string, unknown>;
}
export function exactKeys(
	value: unknown,
	required: readonly string[],
	optional: readonly string[] = [],
): Record<string, unknown> {
	const obj = object(value);
	const allowedKeys = new Set([...required, ...optional]);
	approvalAssert(
		required.every((k) => Object.hasOwn(obj, k)) &&
			Object.keys(obj).every((k) => allowedKeys.has(k)),
	);
	return obj;
}
export function textField(value: unknown, max = 512): asserts value is string {
	approvalAssert(typeof value === "string" && value.length > 0 && value.length <= max);
	assertUnicode(value);
	approvalAssert(!Array.from(value).some((c) => unsafeDisplayCharacter(c.charCodeAt(0))));
}
function unsafeDisplayCharacter(code: number): boolean {
	return (
		code <= 31 ||
		(code >= 127 && code <= 159) ||
		(code >= 0x202a && code <= 0x202e) ||
		(code >= 0x2066 && code <= 0x2069)
	);
}
export function timestamp(value: unknown): asserts value is number {
	approvalAssert(typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
}
export function validateP256PublicKey(value: unknown): asserts value is VegakeyP256PublicKey {
	const k = exactKeys(value, ["kty", "crv", "x", "y"]);
	approvalAssert(k.kty === "EC" && k.crv === "P-256");
	approvalAssert(
		typeof k.x === "string" &&
			typeof k.y === "string" &&
			decodeBase64Url(k.x, 32).length === 32 &&
			decodeBase64Url(k.y, 32).length === 32,
	);
}
export function publicVegakeyP256Key(key: JsonWebKey): VegakeyP256PublicKey {
	const result = { kty: key.kty, crv: key.crv, x: key.x, y: key.y };
	validateP256PublicKey(result);
	return result;
}
export function validateVegakeyAction(value: unknown): asserts value is VegakeyApprovalAction {
	const a = exactKeys(value, ["type", "schemaVersion", "resource", "parameters"]);
	textField(a.type);
	textField(a.resource);
	approvalAssert(
		typeof a.schemaVersion === "number" &&
			Number.isSafeInteger(a.schemaVersion) &&
			a.schemaVersion > 0 &&
			/^[a-z][a-z0-9]*(?:[.:_-][a-z0-9]+)+$/.test(a.type),
	);
	object(a.parameters);
	canonicalVegakeyJson(a.parameters);
}
export function validateVegakeyPolicy(value: unknown): asserts value is VegakeyApprovalPolicy {
	const p = exactKeys(value, ["scopes", "resources", "dataFields"]);
	for (const field of ["scopes", "resources", "dataFields"]) {
		const values = p[field];
		approvalAssert(Array.isArray(values) && values.length <= 128);
		for (const item of values) textField(item);
		approvalAssert(new Set(values).size === values.length);
	}
	const scopes = p.scopes as string[];
	approvalAssert(
		scopes.length > 0 && scopes.every((s) => s === "account:read" || s === "transactions:prepare"),
		"UNSUPPORTED_CAPABILITY",
		"Unsupported grant scope",
	);
	approvalAssert(
		(p.resources as string[]).length > 0 &&
			(!scopes.includes("account:read") || (p.dataFields as string[]).length > 0),
		"POLICY_DENIED",
		"Explicit resources and read fields are required",
	);
}
export function validateVegakeyRequest(value: unknown): asserts value is VegakeyApprovalRequest {
	const r = object(value);
	const kindKeys =
		r.kind === "message"
			? ["message", "purpose"]
			: r.kind === "action"
				? ["action"]
				: r.kind === "grant"
					? ["agent", "policy", "grantExpiresAt"]
					: [];
	approvalAssert(kindKeys.length > 0);
	exactKeys(
		r,
		[
			"version",
			"id",
			"nonce",
			"issuer",
			"audience",
			"requestingOrigin",
			"subject",
			"createdAt",
			"expiresAt",
			"kind",
			...kindKeys,
		],
		["context"],
	);
	approvalAssert(r.version === 1);
	for (const key of ["id", "issuer", "audience", "requestingOrigin", "subject"]) textField(r[key]);
	approvalAssert(typeof r.nonce === "string" && decodeBase64Url(r.nonce, 32).length === 32);
	timestamp(r.createdAt);
	timestamp(r.expiresAt);
	approvalAssert(
		r.expiresAt > r.createdAt &&
			r.expiresAt - r.createdAt <= VEGAKEY_APPROVAL_LIMITS.requestLifetime,
	);
	if (r.context !== undefined) {
		const c = exactKeys(r.context, ["wallet", "network"]);
		textField(c.wallet);
		textField(c.network);
	}
	if (r.kind === "message") {
		textField(r.purpose, 1024);
		approvalAssert(typeof r.message === "string");
		const bytes = decodeBase64Url(r.message, VEGAKEY_APPROVAL_LIMITS.messageBytes);
		decodeUtf8(bytes);
	}
	if (r.kind === "action") validateVegakeyAction(r.action);
	if (r.kind === "grant") {
		const a = exactKeys(r.agent, ["id", "name", "publicKey"]);
		textField(a.id);
		textField(a.name);
		validateP256PublicKey(a.publicKey);
		validateVegakeyPolicy(r.policy);
		timestamp(r.grantExpiresAt);
		approvalAssert(
			r.grantExpiresAt > r.createdAt &&
				r.grantExpiresAt - r.createdAt <= VEGAKEY_APPROVAL_LIMITS.sessionLifetime,
		);
	}
	approvalAssert(
		utf8(canonicalVegakeyJson(r)).length <= VEGAKEY_APPROVAL_LIMITS.envelopeBytes,
		"INVALID_REQUEST",
		"Approval envelope exceeds size limit",
	);
}
export function validateWebAuthnAssertion(value: unknown): asserts value is WebAuthnAssertionJSON {
	const a = exactKeys(
		value,
		["id", "rawId", "type", "response"],
		["clientExtensionResults", "authenticatorAttachment"],
	);
	approvalAssert(
		a.type === "public-key" && typeof a.id === "string" && a.id.length > 0 && a.id === a.rawId,
	);
	decodeBase64Url(a.id, 1024);
	approvalAssert(
		a.authenticatorAttachment === undefined ||
			a.authenticatorAttachment === "platform" ||
			a.authenticatorAttachment === "cross-platform",
	);
	const r = exactKeys(
		a.response,
		["clientDataJSON", "authenticatorData", "signature"],
		["userHandle"],
	);
	for (const key of ["clientDataJSON", "authenticatorData", "signature"]) {
		approvalAssert(typeof r[key] === "string");
		decodeBase64Url(r[key], 8192);
	}
	if (r.userHandle !== undefined && r.userHandle !== null) {
		approvalAssert(typeof r.userHandle === "string");
		decodeBase64Url(r.userHandle, 64);
	}
	if (a.clientExtensionResults !== undefined) exactKeys(a.clientExtensionResults, []);
}
/** Strict ASN.1 DER ECDSA signature to Web Crypto's fixed-width IEEE P1363 form. */
export function webAuthnDerToP1363(der: Uint8Array): Uint8Array<ArrayBuffer> {
	approvalAssert(
		der.length >= 8 && der.length <= 72 && der[0] === 0x30 && der[1] === der.length - 2,
	);
	let i = 2;
	const out = new Uint8Array(64);
	for (let part = 0; part < 2; part++) {
		approvalAssert(der[i++] === 2);
		const length = der[i++];
		approvalAssert(length !== undefined && length > 0 && length <= 33 && i + length <= der.length);
		let integer = der.slice(i, i + length);
		i += length;
		approvalAssert(
			(integer[0]! & 0x80) === 0 &&
				(integer.length === 1 || integer[0] !== 0 || (integer[1]! & 0x80) !== 0),
		);
		if (integer.length === 33) {
			approvalAssert(integer[0] === 0);
			integer = integer.slice(1);
		}
		approvalAssert(integer.length <= 32 && integer.some((n) => n !== 0));
		out.set(integer, part * 32 + 32 - integer.length);
	}
	approvalAssert(i === der.length);
	return out;
}
export function escapeVegakeyApprovalText(text: string): string {
	assertUnicode(text);
	return Array.from(text, (c) =>
		unsafeDisplayCharacter(c.charCodeAt(0))
			? `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`
			: c,
	).join("");
}
