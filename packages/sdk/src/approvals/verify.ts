import {
	approvalAssert,
	canonicalVegakeyJson,
	concatBytes,
	decodeBase64Url,
	decodeUtf8,
	deriveVegakeyApprovalChallenge,
	digestVegakeyApprovalRequest,
	encodeBase64Url,
	exactKeys,
	parseVegakeyJson,
	sha256,
	textField,
	timestamp,
	utf8,
	validateP256PublicKey,
	validateVegakeyAction,
	validateVegakeyRequest,
	validateWebAuthnAssertion,
	webAuthnDerToP1363,
	VEGAKEY_APPROVAL_LIMITS,
	type VegakeyApprovalExpected,
	type VegakeyApprovalReceipt,
	type VegakeyApprovalReceiptClaims,
	type VegakeyApprovalRequest,
	type VegakeyApprovalSchema,
	type VegakeyP256PublicKey,
	type WebAuthnAssertionJSON,
} from "./protocol";

export async function verifyVegakeyWebAuthn(input: {
	assertion: WebAuthnAssertionJSON;
	challenge: string;
	origin: string;
	rpId: string;
	publicKey: VegakeyP256PublicKey;
}): Promise<{ counter: number; backupEligible: boolean; backedUp: boolean }> {
	validateWebAuthnAssertion(input.assertion);
	validateP256PublicKey(input.publicKey);
	const response = input.assertion.response;
	const client = exactKeys(
		parseVegakeyJson(decodeUtf8(decodeBase64Url(response.clientDataJSON, 8192)), 8192),
		["type", "challenge", "origin"],
		["crossOrigin"],
	);
	approvalAssert(client.type === "webauthn.get" && client.challenge === input.challenge);
	approvalAssert(
		client.origin === input.origin &&
			(client.crossOrigin === undefined || client.crossOrigin === false),
		"ORIGIN_MISMATCH",
		"WebAuthn origin mismatch",
	);
	const auth = decodeBase64Url(response.authenticatorData, 8192);
	// Extensions and attested credential data are not enabled in this version.
	approvalAssert(auth.length === 37);
	const flags = auth[32]!;
	approvalAssert(
		(flags & 0x05) === 0x05 &&
			(flags & 0xe2) === 0 &&
			((flags & 0x10) === 0 || (flags & 0x08) !== 0),
	);
	const rpHash = await sha256(utf8(input.rpId));
	approvalAssert(encodeBase64Url(auth.slice(0, 32)) === encodeBase64Url(rpHash));
	const key = await globalThis.crypto.subtle.importKey(
		"jwk",
		input.publicKey,
		{ name: "ECDSA", namedCurve: "P-256" },
		false,
		["verify"],
	);
	const signed = concatBytes(auth, await sha256(decodeBase64Url(response.clientDataJSON, 8192)));
	const signature = webAuthnDerToP1363(decodeBase64Url(response.signature, 72));
	approvalAssert(
		await globalThis.crypto.subtle.verify(
			{ name: "ECDSA", hash: "SHA-256" },
			key,
			signature,
			signed,
		),
	);
	return {
		counter: new DataView(auth.buffer, auth.byteOffset, auth.byteLength).getUint32(33),
		backupEligible: (flags & 8) !== 0,
		backedUp: (flags & 16) !== 0,
	};
}

export interface VegakeyApprovalVerificationOptions {
	issuer: string;
	audience: string;
	origin: string;
	rpId: string;
	/** Pinned issuer keys. Never resolved using a receipt-provided URL. */
	keys: Readonly<Record<string, CryptoKey | VegakeyP256PublicKey>>;
	schemas?: readonly VegakeyApprovalSchema[];
	expected?: VegakeyApprovalExpected;
}
export function validateRegisteredAction(
	request: VegakeyApprovalRequest,
	schemas: readonly VegakeyApprovalSchema[],
): void {
	if (request.kind !== "action") return;
	if (request.action.type === "vegakey.grant.revoke" && request.action.schemaVersion === 1) {
		const p = exactKeys(request.action.parameters, ["grantId", "subject", "audience"]);
		textField(p.grantId);
		approvalAssert(
			p.subject === request.subject &&
				p.audience === request.audience &&
				request.action.resource === `grant:${p.grantId}`,
		);
		return;
	}
	const schema = schemas.find(
		(s) => s.type === request.action.type && s.version === request.action.schemaVersion,
	);
	approvalAssert(schema, "UNSUPPORTED_CAPABILITY", "Action schema is not registered");
	approvalAssert(
		schema.validate(request.action.parameters),
		"INVALID_REQUEST",
		"Action parameters do not match registered schema",
	);
	textField(schema.describe(request.action), 8192);
}
export function assertExpectedRequest(
	request: VegakeyApprovalRequest,
	expected: VegakeyApprovalExpected,
): void {
	exactKeys(expected, ["subject"], ["action", "message", "purpose", "context"]);
	approvalAssert(
		request.subject === expected.subject,
		"POLICY_DENIED",
		"Approval subject mismatch",
	);
	approvalAssert(
		canonicalVegakeyJson(request.context ?? null) ===
			canonicalVegakeyJson(expected.context ?? null),
		"POLICY_DENIED",
		"Approval context mismatch",
	);
	if (request.kind === "action") {
		validateVegakeyAction(expected.action);
		approvalAssert(
			expected.message === undefined &&
				expected.purpose === undefined &&
				canonicalVegakeyJson(expected.action) === canonicalVegakeyJson(request.action),
			"POLICY_DENIED",
			"Approval action mismatch",
		);
	} else if (request.kind === "message") {
		approvalAssert(
			expected.action === undefined &&
				typeof expected.message === "string" &&
				expected.purpose === request.purpose &&
				encodeBase64Url(utf8(expected.message)) === request.message,
			"POLICY_DENIED",
			"Approval message mismatch",
		);
	} else
		approvalAssert(false, "POLICY_DENIED", "Grant requests cannot authorize application actions");
}
export async function signVegakeyReceipt(
	claims: VegakeyApprovalReceiptClaims,
	signingKey: CryptoKey,
): Promise<VegakeyApprovalReceipt> {
	const header = encodeBase64Url(
		utf8(canonicalVegakeyJson({ alg: "ES256", kid: claims.keyId, typ: "vegakey-approval+jwt" })),
	);
	const payload = encodeBase64Url(utf8(canonicalVegakeyJson(claims)));
	const signature = new Uint8Array(
		await globalThis.crypto.subtle.sign(
			{ name: "ECDSA", hash: "SHA-256" },
			signingKey,
			utf8(`${header}.${payload}`),
		),
	);
	approvalAssert(signature.length === 64);
	return { ...claims, attestation: `${header}.${payload}.${encodeBase64Url(signature)}` };
}
/** Historical proof verification. This does not establish live permission; use consume/authorize. */
export async function verifyVegakeyApprovalReceipt(
	receiptInput: unknown,
	options: VegakeyApprovalVerificationOptions,
): Promise<{ receipt: VegakeyApprovalReceipt; request: VegakeyApprovalRequest }> {
	// Snapshot before the first await so callers cannot change any part during verification.
	const expected =
		options.expected === undefined
			? undefined
			: (parseVegakeyJson(
					canonicalVegakeyJson(options.expected),
				) as unknown as VegakeyApprovalExpected);
	const snapshot = canonicalVegakeyJson(receiptInput);
	approvalAssert(utf8(snapshot).length <= 262_144);
	const r = exactKeys(parseVegakeyJson(snapshot, 262_144), [
		"version",
		"issuer",
		"keyId",
		"requestId",
		"requestDigest",
		"subject",
		"audience",
		"approvedAt",
		"expiresAt",
		"canonicalRequest",
		"attemptId",
		"attemptCreatedAt",
		"attemptExpiresAt",
		"challengeNonce",
		"assertionDigest",
		"credential",
		"rpId",
		"origin",
		"sessionId",
		"proof",
		"attestation",
	]);
	approvalAssert(
		r.version === 1 &&
			r.issuer === options.issuer &&
			r.audience === options.audience &&
			r.origin === options.origin &&
			r.rpId === options.rpId,
	);
	for (const k of ["keyId", "requestId", "subject", "audience", "attemptId", "sessionId"])
		textField(r[k]);
	textField(r.keyId);
	for (const k of ["approvedAt", "expiresAt", "attemptCreatedAt", "attemptExpiresAt"])
		timestamp(r[k]);
	approvalAssert(
		typeof r.attestation === "string" &&
			typeof r.canonicalRequest === "string" &&
			typeof r.requestDigest === "string" &&
			typeof r.challengeNonce === "string" &&
			typeof r.assertionDigest === "string",
	);
	const [headerPart, payloadPart, signaturePart, extra] = r.attestation.split(".");
	approvalAssert(headerPart && payloadPart && signaturePart && extra === undefined);
	const header = exactKeys(parseVegakeyJson(decodeUtf8(decodeBase64Url(headerPart, 1024)), 1024), [
		"alg",
		"kid",
		"typ",
	]);
	approvalAssert(
		header.alg === "ES256" && header.typ === "vegakey-approval+jwt" && header.kid === r.keyId,
	);
	const keyConfig = Object.hasOwn(options.keys, r.keyId) ? options.keys[r.keyId] : undefined;
	approvalAssert(keyConfig, "INVALID_PROOF", "Unknown provider signing key");
	let key: CryptoKey;
	if ("kty" in keyConfig) {
		validateP256PublicKey(keyConfig);
		key = await globalThis.crypto.subtle.importKey(
			"jwk",
			keyConfig,
			{ name: "ECDSA", namedCurve: "P-256" },
			false,
			["verify"],
		);
	} else key = keyConfig;
	approvalAssert(
		key.algorithm.name === "ECDSA" && (key.algorithm as EcKeyAlgorithm).namedCurve === "P-256",
	);
	const signature = decodeBase64Url(signaturePart, 64);
	approvalAssert(signature.length === 64);
	approvalAssert(
		await globalThis.crypto.subtle.verify(
			{ name: "ECDSA", hash: "SHA-256" },
			key,
			signature,
			utf8(`${headerPart}.${payloadPart}`),
		),
	);
	const { attestation: _attestation, ...claims } = r;
	const payload = decodeUtf8(decodeBase64Url(payloadPart, 196_608));
	approvalAssert(
		payload === canonicalVegakeyJson(parseVegakeyJson(payload, 196_608)) &&
			payload === canonicalVegakeyJson(claims),
	);
	const request = parseVegakeyJson(r.canonicalRequest);
	validateVegakeyRequest(request);
	approvalAssert(
		canonicalVegakeyJson(request) === r.canonicalRequest &&
			(await digestVegakeyApprovalRequest(r.canonicalRequest)) === r.requestDigest,
	);
	approvalAssert(
		request.id === r.requestId &&
			request.subject === r.subject &&
			request.audience === r.audience &&
			request.issuer === r.issuer &&
			request.expiresAt === r.expiresAt,
	);
	approvalAssert(
		request.createdAt <= (r.attemptCreatedAt as number) &&
			(r.attemptCreatedAt as number) <= (r.approvedAt as number) &&
			(r.approvedAt as number) < (r.attemptExpiresAt as number) &&
			(r.attemptExpiresAt as number) <= request.expiresAt &&
			(r.attemptExpiresAt as number) - (r.attemptCreatedAt as number) <=
				VEGAKEY_APPROVAL_LIMITS.attemptLifetime,
	);
	validateRegisteredAction(request, options.schemas ?? []);
	const credential = exactKeys(r.credential, ["id", "publicKey", "algorithm", "bindingVersion"]);
	textField(credential.id);
	validateP256PublicKey(credential.publicKey);
	approvalAssert(
		credential.algorithm === "ES256" &&
			typeof credential.bindingVersion === "number" &&
			Number.isSafeInteger(credential.bindingVersion) &&
			credential.bindingVersion > 0,
	);
	const proof = exactKeys(r.proof, ["type", "assertion"]);
	approvalAssert(proof.type === "webauthn");
	validateWebAuthnAssertion(proof.assertion);
	approvalAssert(
		proof.assertion.id === credential.id &&
			encodeBase64Url(await sha256(utf8(canonicalVegakeyJson(proof.assertion)))) ===
				r.assertionDigest,
	);
	await verifyVegakeyWebAuthn({
		assertion: proof.assertion,
		challenge: await deriveVegakeyApprovalChallenge(r.requestDigest, r.challengeNonce),
		origin: options.origin,
		rpId: options.rpId,
		publicKey: credential.publicKey,
	});
	if (expected) assertExpectedRequest(request, expected);
	return { receipt: r as unknown as VegakeyApprovalReceipt, request };
}
