/** Framework-free trusted server APIs. Never import this entrypoint into a browser application. */
export * from "./approvals";
export * from "./approvals/store";
export {
	verifyVegakeyApprovalReceipt,
	type VegakeyApprovalVerificationOptions,
} from "./approvals/verify";
export * from "./approval-bridge";
import {
	approvalAssert,
	canonicalVegakeyJson,
	decodeBase64Url,
	deriveVegakeyApprovalChallenge,
	digestVegakeyApprovalRequest,
	encodeBase64Url,
	exactKeys,
	parseVegakeyJson,
	randomVegakeyId,
	sha256,
	textField,
	timestamp,
	utf8,
	validateP256PublicKey,
	validateVegakeyRequest,
	VEGAKEY_APPROVAL_LIMITS,
	type VegakeyApprovalAction,
	type VegakeyApprovalAgent,
	type VegakeyApprovalExpected,
	type VegakeyApprovalGrant,
	type VegakeyApprovalPermit,
	type VegakeyApprovalPolicy,
	type VegakeyApprovalReceipt,
	type VegakeyApprovalRequest,
	type VegakeyApprovalRequestStatus,
	type VegakeyApprovalSchema,
	type VegakeyApprovalSession,
	type VegakeyP256PublicKey,
	type WebAuthnAssertionJSON,
} from "./approvals/protocol";
import {
	assertExpectedRequest,
	verifyVegakeyWebAuthn,
	signVegakeyReceipt,
	validateRegisteredAction,
	verifyVegakeyApprovalReceipt,
} from "./approvals/verify";
import type { VegakeyApprovalState, VegakeyApprovalStore } from "./approvals/store";

export interface VegakeyApprovalServiceOptions {
	issuer: string;
	origin: string;
	rpId: string;
	signingKey: CryptoKey;
	verificationKey: CryptoKey;
	keyId: string;
	store: VegakeyApprovalStore;
	schemas: readonly VegakeyApprovalSchema[];
	apps: readonly { id: string; origins: readonly string[] }[];
	verificationKeys?: Readonly<Record<string, CryptoKey | VegakeyP256PublicKey>>;
	now?: () => number;
}
export interface VegakeyRegisteredApprovalCredential {
	id: string;
	subject: string;
	publicKey: VegakeyP256PublicKey;
	bindingVersion: number;
	active: boolean;
	counter: number;
	backupEligible: boolean;
	backedUp: boolean;
}
export interface VegakeyApprovalRequestView {
	request: VegakeyApprovalRequest;
	status: VegakeyApprovalRequestStatus;
	receipt?: VegakeyApprovalReceipt;
	grant?: VegakeyApprovalGrant;
	permit?: VegakeyApprovalPermit;
}
interface RequestRecord extends VegakeyApprovalRequestView {
	canonical: string;
	digest: string;
	consumeKey?: string;
	consumeFingerprint?: string;
}
interface SessionRecord {
	session: VegakeyApprovalSession;
	active: boolean;
}
interface AttemptRecord {
	id: string;
	requestId: string;
	sessionId: string;
	credentialId: string;
	bindingVersion: number;
	challengeNonce: string;
	challenge: string;
	createdAt: number;
	expiresAt: number;
	used: boolean;
}
export interface VegakeyApprovalCreateBase {
	subject: string;
	expiresAt?: number;
	idempotencyKey: string;
	context?: { wallet: string; network: string };
}
export interface VegakeyAgentAuthorizationProof {
	grantId: string;
	method: string;
	target: string;
	bodyDigest: string;
	timestamp: number;
	nonce: string;
	signature: string;
	scope: "account:read" | "transactions:prepare";
	resource: string;
	dataFields: string[];
}
export interface VegakeyAgentAuthorizationExpected {
	/** Derive these fields from the actual execution request and trusted routing policy. */
	method: string;
	target: string;
	bodyDigest: string;
	scope: "account:read" | "transactions:prepare";
	resource: string;
	dataFields: string[];
}
export type VegakeyAgentExecutionExpected = VegakeyAgentAuthorizationExpected;
/** Agent signs this entire domain-separated canonical document using ES256/P1363. */
export function canonicalVegakeyAgentAuthorization(
	audience: string,
	proof: Omit<VegakeyAgentAuthorizationProof, "signature">,
): string {
	return `vegakey.agent.request/v1\0${canonicalVegakeyJson({ audience, ...proof })}`;
}
function snapshot<T>(value: T): T {
	return parseVegakeyJson(canonicalVegakeyJson(value), 262_144) as T;
}
function read<T>(state: VegakeyApprovalState, key: string): T | undefined {
	return Object.hasOwn(state.records, key) ? (state.records[key] as T) : undefined;
}
function write(state: VegakeyApprovalState, key: string, value: unknown): void {
	state.records[key] = snapshot(value);
}
function audit(
	state: VegakeyApprovalState,
	event: string,
	id: string,
	actor: string,
	at: number,
	digest?: string,
): void {
	write(state, `approval:audit:${randomVegakeyId()}`, {
		event,
		id,
		actor,
		at,
		...(digest ? { digest } : {}),
	});
}
function checkedOrigin(origin: string): URL {
	const url = new URL(origin);
	approvalAssert(
		url.origin === origin && url.protocol === "https:" && !url.username && !url.password,
		"ORIGIN_MISMATCH",
		"An exact HTTPS origin is required",
	);
	return url;
}
function effective(r: RequestRecord, at: number): VegakeyApprovalRequestStatus {
	return (r.status === "pending" || r.status === "approved") && r.request.expiresAt <= at
		? "expired"
		: r.status;
}
/**
 * This is a trusted in-process authority. Host integration MUST authenticate callers before
 * selecting forApp or invoking provider APIs. IDs are locators, never bearer credentials.
 * Credential registration/recovery policy and real sign-in ceremonies belong to that host.
 */
export function createVegakeyApprovalService(options: VegakeyApprovalServiceOptions) {
	textField(options.issuer);
	textField(options.keyId);
	const host = checkedOrigin(options.origin);
	approvalAssert(
		host.hostname === options.rpId,
		"ORIGIN_MISMATCH",
		"RP ID must be the exact account hostname",
	);
	approvalAssert(
		options.store && typeof options.store.transaction === "function",
		"INVALID_REQUEST",
		"A transactional durable store is required",
	);
	for (const key of [options.signingKey, options.verificationKey])
		approvalAssert(
			key.algorithm.name === "ECDSA" && (key.algorithm as EcKeyAlgorithm).namedCurve === "P-256",
			"INVALID_REQUEST",
			"ES256 keys are required",
		);
	approvalAssert(
		options.signingKey.type === "private" &&
			options.signingKey.usages.includes("sign") &&
			options.verificationKey.type === "public" &&
			options.verificationKey.usages.includes("verify"),
	);
	const apps = options.apps.map((app) => {
		textField(app.id);
		return {
			id: app.id,
			origins: app.origins.map((origin) => {
				checkedOrigin(origin);
				return origin;
			}),
		};
	});
	approvalAssert(new Set(apps.map((a) => a.id)).size === apps.length);
	const schemas = [...options.schemas];
	approvalAssert(
		new Set(schemas.map((s) => `${s.type}@${s.version}`)).size === schemas.length &&
			schemas.every((s) => s.type !== "vegakey.grant.revoke"),
	);
	const keys = { ...options.verificationKeys, [options.keyId]: options.verificationKey };
	const now = () => {
		const n = (options.now ?? Date.now)();
		timestamp(n);
		return n;
	};
	const tx = options.store.transaction.bind(options.store);
	const requireRequest = (state: VegakeyApprovalState, id: string) => {
		textField(id);
		const r = read<RequestRecord>(state, `approval:request:${id}`);
		approvalAssert(r, "NOT_FOUND", "Request not found");
		return r;
	};
	function activeSession(
		state: VegakeyApprovalState,
		id: string,
		at: number,
	): VegakeyApprovalSession {
		const r = read<SessionRecord>(state, `approval:session:${id}`);
		approvalAssert(
			r?.active && r.session.expiresAt > at,
			"SESSION_EXPIRED",
			"Approval session is inactive",
		);
		return r.session;
	}
	function activeCredential(
		state: VegakeyApprovalState,
		id: string,
		subject: string,
		bindingVersion?: number,
	): VegakeyRegisteredApprovalCredential {
		const c = read<VegakeyRegisteredApprovalCredential>(state, `approval:credential:${id}`);
		approvalAssert(
			c?.active &&
				c.subject === subject &&
				(bindingVersion === undefined || c.bindingVersion === bindingVersion),
			"INVALID_PROOF",
			"Credential binding is inactive",
		);
		return c;
	}
	function view(r: RequestRecord, at: number): VegakeyApprovalRequestView {
		return snapshot({
			request: r.request,
			status: effective(r, at),
			...(r.receipt ? { receipt: r.receipt } : {}),
			...(r.grant ? { grant: r.grant } : {}),
			...(r.permit ? { permit: r.permit } : {}),
		});
	}
	function binding(
		state: VegakeyApprovalState,
		request: VegakeyApprovalRequest,
		sessionId: string,
		at: number,
	) {
		const s = activeSession(state, sessionId, at);
		approvalAssert(
			s.subject === request.subject && s.audience === request.audience,
			"POLICY_DENIED",
			"Session is not bound to this request",
		);
		return s;
	}
	function revokeSessionGrants(state: VegakeyApprovalState, sessionId: string, at: number) {
		for (const [key, value] of Object.entries(state.records))
			if (key.startsWith("approval:grant:")) {
				const grant = value as VegakeyApprovalGrant;
				if (grant.sessionId === sessionId && grant.revokedAt === undefined)
					write(state, key, { ...grant, revokedAt: at });
			}
	}
	function finishAttempts(state: VegakeyApprovalState, requestId: string): void {
		for (const [key, value] of Object.entries(state.records))
			if (key.startsWith("approval:attempt:")) {
				const attempt = value as AttemptRecord;
				if (attempt.requestId === requestId && !attempt.used)
					write(state, key, { ...attempt, used: true });
			}
	}
	function cancelUnconsumed(
		state: VegakeyApprovalState,
		matches: (r: RequestRecord) => boolean,
	): void {
		for (const [key, value] of Object.entries(state.records))
			if (key.startsWith("approval:request:")) {
				const r = value as RequestRecord;
				if (r.status === "approved" && !r.grant && matches(r)) {
					write(state, key, { ...r, status: "canceled" });
					finishAttempts(state, r.request.id);
				}
			}
	}
	const provider = {
		sessions: {
			async create(input: {
				subject: string;
				audience: string;
				expiresAt?: number;
			}): Promise<VegakeyApprovalSession> {
				const i = snapshot(input);
				exactKeys(i, ["subject", "audience"], ["expiresAt"]);
				textField(i.subject);
				approvalAssert(
					apps.some((a) => a.id === i.audience),
					"POLICY_DENIED",
					"Unknown application",
				);
				return tx(async (state) => {
					const at = now();
					const expiresAt = i.expiresAt ?? at + 3_600_000;
					timestamp(expiresAt);
					approvalAssert(
						expiresAt > at && expiresAt - at <= VEGAKEY_APPROVAL_LIMITS.sessionLifetime,
					);
					const session = {
						id: randomVegakeyId(),
						subject: i.subject,
						audience: i.audience,
						createdAt: at,
						expiresAt,
					};
					write(state, `approval:session:${session.id}`, { session, active: true });
					audit(state, "session.created", session.id, i.subject, at);
					return session;
				});
			},
			async restore({ sessionId }: { sessionId: string }): Promise<VegakeyApprovalSession> {
				return tx(async (state) => snapshot(activeSession(state, sessionId, now())));
			},
			async invalidate({ sessionId }: { sessionId: string }): Promise<void> {
				return tx(async (state) => {
					const r = read<SessionRecord>(state, `approval:session:${sessionId}`);
					if (!r || !r.active) return;
					const at = now();
					write(state, `approval:session:${sessionId}`, { ...r, active: false });
					revokeSessionGrants(state, sessionId, at);
					cancelUnconsumed(state, (request) => request.receipt?.sessionId === sessionId);
					audit(state, "session.invalidated", sessionId, r.session.subject, at);
				});
			},
		},
		credentials: {
			async register(input: {
				id: string;
				subject: string;
				publicKey: VegakeyP256PublicKey;
				bindingVersion: number;
			}): Promise<void> {
				const i = snapshot(input);
				exactKeys(i, ["id", "subject", "publicKey", "bindingVersion"]);
				textField(i.id);
				textField(i.subject);
				approvalAssert(decodeBase64Url(i.id, 1024).length > 0);
				validateP256PublicKey(i.publicKey);
				approvalAssert(Number.isSafeInteger(i.bindingVersion) && i.bindingVersion > 0);
				await globalThis.crypto.subtle.importKey(
					"jwk",
					i.publicKey,
					{ name: "ECDSA", namedCurve: "P-256" },
					false,
					["verify"],
				);
				return tx(async (state) => {
					const old = read<VegakeyRegisteredApprovalCredential>(
						state,
						`approval:credential:${i.id}`,
					);
					approvalAssert(
						!old ||
							(old.subject === i.subject && !old.active && i.bindingVersion > old.bindingVersion),
						"CONFLICT",
						"Credential binding already exists",
					);
					write(state, `approval:credential:${i.id}`, {
						...i,
						active: true,
						counter: 0,
						backupEligible: false,
						backedUp: false,
					});
					audit(state, "credential.registered", i.id, i.subject, now());
				});
			},
			async remove({ id }: { id: string }): Promise<void> {
				return tx(async (state) => {
					const c = read<VegakeyRegisteredApprovalCredential>(state, `approval:credential:${id}`);
					if (!c?.active) return;
					write(state, `approval:credential:${id}`, { ...c, active: false });
					cancelUnconsumed(
						state,
						(request) =>
							request.receipt?.credential.id === id &&
							request.receipt.credential.bindingVersion === c.bindingVersion,
					);
					audit(state, "credential.removed", id, c.subject, now());
				});
			},
		},
		ceremonies: {
			async cancel({
				attemptId,
				sessionId,
			}: {
				attemptId: string;
				sessionId: string;
			}): Promise<void> {
				return tx(async (state) => {
					const a = read<AttemptRecord>(state, `approval:attempt:${attemptId}`);
					if (!a) return;
					approvalAssert(a.sessionId === sessionId, "POLICY_DENIED", "Ceremony session mismatch");
					activeSession(state, sessionId, now());
					write(state, `approval:attempt:${attemptId}`, { ...a, used: true });
				});
			},
			async getRequest({
				requestId,
				sessionId,
			}: {
				requestId: string;
				sessionId: string;
			}): Promise<VegakeyApprovalRequestView> {
				return tx(async (state) => {
					const r = requireRequest(state, requestId);
					const at = now();
					binding(state, r.request, sessionId, at);
					return view(r, at);
				});
			},
			async begin(input: { requestId: string; sessionId: string; credentialId: string }) {
				const i = snapshot(input);
				return tx(async (state) => {
					const at = now();
					const r = requireRequest(state, i.requestId);
					approvalAssert(
						effective(r, at) !== "expired",
						"REQUEST_EXPIRED",
						"Approval request expired",
					);
					approvalAssert(r.status === "pending", "CONFLICT", "Request already has a decision");
					const session = binding(state, r.request, i.sessionId, at);
					const c = activeCredential(state, i.credentialId, r.request.subject);
					if (r.request.kind === "grant")
						approvalAssert(
							r.request.grantExpiresAt <= session.expiresAt && r.request.grantExpiresAt > at,
							"POLICY_DENIED",
							"Grant deadline exceeds the issuing session; create a new request",
						);
					// One live ceremony per approval session, including across host tabs.
					for (const [key, value] of Object.entries(state.records))
						if (key.startsWith("approval:attempt:")) {
							const old = value as AttemptRecord;
							approvalAssert(
								old.sessionId !== i.sessionId || old.used || old.expiresAt <= at,
								"CONFLICT",
								"A ceremony is already active",
							);
						}
					const challengeNonce = randomVegakeyId();
					const challenge = await deriveVegakeyApprovalChallenge(r.digest, challengeNonce);
					const expiresAt = Math.min(
						at + VEGAKEY_APPROVAL_LIMITS.attemptLifetime,
						r.request.expiresAt,
					);
					const attempt: AttemptRecord = {
						id: randomVegakeyId(),
						requestId: i.requestId,
						sessionId: i.sessionId,
						credentialId: c.id,
						bindingVersion: c.bindingVersion,
						challengeNonce,
						challenge,
						createdAt: at,
						expiresAt,
						used: false,
					};
					write(state, `approval:attempt:${attempt.id}`, attempt);
					return {
						id: attempt.id,
						challenge,
						expiresAt,
						options: {
							challenge,
							rpId: options.rpId,
							allowCredentials: [{ type: "public-key" as const, id: c.id }],
							userVerification: "required" as const,
							timeout: expiresAt - at,
						},
					};
				});
			},
			async complete(input: {
				attemptId: string;
				assertion: WebAuthnAssertionJSON;
			}): Promise<VegakeyApprovalReceipt> {
				const i = snapshot(input);
				return tx(async (state) => {
					const attempt = read<AttemptRecord>(state, `approval:attempt:${i.attemptId}`);
					approvalAssert(attempt && !attempt.used, "REPLAY", "Ceremony is missing or already used");
					const at = now();
					approvalAssert(at < attempt.expiresAt, "REQUEST_EXPIRED", "Ceremony expired");
					const r = requireRequest(state, attempt.requestId);
					approvalAssert(
						effective(r, at) !== "expired",
						"REQUEST_EXPIRED",
						"Approval request expired",
					);
					approvalAssert(r.status === "pending", "CONFLICT", "Request already has a decision");
					const session = binding(state, r.request, attempt.sessionId, at);
					const credential = activeCredential(
						state,
						attempt.credentialId,
						r.request.subject,
						attempt.bindingVersion,
					);
					if (r.request.kind === "grant")
						approvalAssert(
							r.request.grantExpiresAt <= session.expiresAt && r.request.grantExpiresAt > at,
							"POLICY_DENIED",
							"Grant deadline exceeds the issuing session; create a new request",
						);
					approvalAssert(i.assertion.id === credential.id);
					const flags = await verifyVegakeyWebAuthn({
						assertion: i.assertion,
						challenge: attempt.challenge,
						origin: options.origin,
						rpId: options.rpId,
						publicKey: credential.publicKey,
					});
					// Counters are retained as evidence, never used as the replay boundary for synced keys.
					write(state, `approval:credential:${credential.id}`, { ...credential, ...flags });
					const approvedAt = now();
					approvalAssert(
						approvedAt < attempt.expiresAt &&
							approvedAt < r.request.expiresAt &&
							approvedAt < session.expiresAt,
						"REQUEST_EXPIRED",
						"Ceremony expired during verification",
					);
					const receipt = await signVegakeyReceipt(
						{
							version: 1,
							issuer: options.issuer,
							keyId: options.keyId,
							requestId: r.request.id,
							requestDigest: r.digest,
							subject: r.request.subject,
							audience: r.request.audience,
							approvedAt,
							expiresAt: r.request.expiresAt,
							canonicalRequest: r.canonical,
							attemptId: attempt.id,
							attemptCreatedAt: attempt.createdAt,
							attemptExpiresAt: attempt.expiresAt,
							challengeNonce: attempt.challengeNonce,
							assertionDigest: encodeBase64Url(
								await sha256(utf8(canonicalVegakeyJson(i.assertion))),
							),
							credential: {
								id: credential.id,
								publicKey: credential.publicKey,
								algorithm: "ES256",
								bindingVersion: credential.bindingVersion,
							},
							rpId: options.rpId,
							origin: options.origin,
							sessionId: session.id,
							proof: { type: "webauthn", assertion: i.assertion },
						},
						options.signingKey,
					);
					const committedAt = now();
					approvalAssert(
						committedAt < attempt.expiresAt &&
							committedAt < session.expiresAt &&
							(r.request.kind !== "grant" || committedAt < r.request.grantExpiresAt),
						"REQUEST_EXPIRED",
						"Ceremony expired during signing",
					);
					r.status = "approved";
					r.receipt = receipt;
					attempt.used = true;
					write(state, `approval:attempt:${attempt.id}`, attempt);
					if (r.request.kind === "grant") {
						const grant: VegakeyApprovalGrant = {
							id: randomVegakeyId(),
							requestId: r.request.id,
							subject: r.request.subject,
							audience: r.request.audience,
							sessionId: session.id,
							agent: r.request.agent,
							policy: r.request.policy,
							issuedAt: approvedAt,
							expiresAt: r.request.grantExpiresAt,
						};
						approvalAssert(
							grant.expiresAt > approvedAt,
							"REQUEST_EXPIRED",
							"Grant deadline expired",
						);
						r.grant = grant;
						write(state, `approval:grant:${grant.id}`, grant);
						audit(state, "grant.issued", grant.id, r.request.subject, approvedAt, r.digest);
					} else if (
						r.request.kind === "action" &&
						r.request.action.type === "vegakey.grant.revoke"
					) {
						const grantId = r.request.action.parameters.grantId as string;
						const grant = read<VegakeyApprovalGrant>(state, `approval:grant:${grantId}`);
						approvalAssert(
							grant && grant.subject === r.request.subject && grant.audience === r.request.audience,
							"POLICY_DENIED",
							"Grant ownership mismatch",
						);
						const revoked = { ...grant, revokedAt: grant.revokedAt ?? approvedAt };
						r.grant = revoked;
						write(state, `approval:grant:${grant.id}`, revoked);
						audit(state, "grant.revoked", grant.id, r.request.subject, approvedAt, r.digest);
					}
					write(state, `approval:request:${r.request.id}`, r);
					audit(state, "request.approved", r.request.id, r.request.subject, approvedAt, r.digest);
					return receipt;
				});
			},
			async deny({
				requestId,
				sessionId,
			}: {
				requestId: string;
				sessionId: string;
			}): Promise<VegakeyApprovalRequestView> {
				return tx(async (state) => {
					const r = requireRequest(state, requestId);
					const at = now();
					binding(state, r.request, sessionId, at);
					approvalAssert(
						effective(r, at) === "pending",
						"CONFLICT",
						"Request already has a decision",
					);
					r.status = "denied";
					finishAttempts(state, requestId);
					write(state, `approval:request:${requestId}`, r);
					audit(state, "request.denied", requestId, r.request.subject, at, r.digest);
					return view(r, at);
				});
			},
		},
	};
	function forApp(context: { audience: string; origin: string }) {
		const { audience, origin } = snapshot(context);
		const app = apps.find((a) => a.id === audience);
		approvalAssert(
			app?.origins.includes(origin),
			"ORIGIN_MISMATCH",
			"Application origin is not registered",
		);
		function appRequest(state: VegakeyApprovalState, requestId: string, subject: string) {
			const r = requireRequest(state, requestId);
			approvalAssert(
				r.request.audience === audience &&
					r.request.requestingOrigin === origin &&
					r.request.subject === subject,
				"POLICY_DENIED",
				"Request ownership mismatch",
			);
			return r;
		}
		async function create(
			input: VegakeyApprovalCreateBase,
			content: Record<string, unknown>,
		): Promise<VegakeyApprovalRequest> {
			const i = snapshot(input);
			textField(i.subject);
			textField(i.idempotencyKey);
			const payload = snapshot(content);
			const fingerprint = canonicalVegakeyJson({ ...i, ...payload });
			return tx(async (state) => {
				const idemKey = `approval:create:${canonicalVegakeyJson([audience, origin, i.idempotencyKey])}`;
				const prior = read<{ requestId: string; fingerprint: string }>(state, idemKey);
				if (prior) {
					approvalAssert(
						prior.fingerprint === fingerprint,
						"CONFLICT",
						"Request idempotency input changed",
					);
					return snapshot(appRequest(state, prior.requestId, i.subject).request);
				}
				const at = now();
				const request = {
					version: 1,
					id: randomVegakeyId(),
					nonce: randomVegakeyId(),
					issuer: options.issuer,
					audience,
					requestingOrigin: origin,
					subject: i.subject,
					createdAt: at,
					expiresAt: i.expiresAt ?? at + 300_000,
					...(i.context ? { context: i.context } : {}),
					...payload,
				};
				validateVegakeyRequest(request);
				validateRegisteredAction(request, schemas);
				approvalAssert(request.expiresAt > at, "REQUEST_EXPIRED", "Request expired");
				if (request.kind === "action" && request.action.type === "vegakey.grant.revoke") {
					const grant = read<VegakeyApprovalGrant>(
						state,
						`approval:grant:${request.action.parameters.grantId as string}`,
					);
					approvalAssert(
						grant && grant.subject === i.subject && grant.audience === audience,
						"POLICY_DENIED",
						"Grant ownership mismatch",
					);
				}
				const canonical = canonicalVegakeyJson(request);
				const digest = await digestVegakeyApprovalRequest(canonical);
				write(state, `approval:request:${request.id}`, {
					request,
					canonical,
					digest,
					status: "pending",
				});
				write(state, idemKey, { requestId: request.id, fingerprint });
				audit(state, "request.created", request.id, audience, at, digest);
				return request;
			});
		}
		return {
			getCapabilities() {
				return {
					messages: true,
					actions: schemas.map((s) => ({ type: s.type, schemaVersion: s.version })),
					grants: { scopes: ["account:read", "transactions:prepare"] as const },
					wallet: false,
				};
			},
			requests: {
				createMessage(input: VegakeyApprovalCreateBase & { message: string; purpose: string }) {
					const { message, purpose, ...base } = snapshot(input);
					exactKeys(base, ["subject", "idempotencyKey"], ["expiresAt", "context"]);
					approvalAssert(typeof message === "string");
					return create(base, {
						kind: "message",
						message: encodeBase64Url(utf8(message)),
						purpose,
					});
				},
				createApproval(input: VegakeyApprovalCreateBase & { action: VegakeyApprovalAction }) {
					const { action, ...base } = snapshot(input);
					exactKeys(base, ["subject", "idempotencyKey"], ["expiresAt", "context"]);
					approvalAssert(
						action.type !== "vegakey.grant.revoke",
						"POLICY_DENIED",
						"Use createRevoke for provider revocation",
					);
					return create(base, { kind: "action", action });
				},
				createGrant(
					input: VegakeyApprovalCreateBase & {
						agent: VegakeyApprovalAgent;
						policy: VegakeyApprovalPolicy;
						grantExpiresAt: number;
					},
				) {
					const { agent, policy, grantExpiresAt, ...base } = snapshot(input);
					exactKeys(base, ["subject", "idempotencyKey"], ["expiresAt", "context"]);
					return create(base, { kind: "grant", agent, policy, grantExpiresAt });
				},
				createRevoke(input: VegakeyApprovalCreateBase & { grantId: string }) {
					const { grantId, ...base } = snapshot(input);
					exactKeys(base, ["subject", "idempotencyKey"], ["expiresAt", "context"]);
					textField(grantId);
					return create(base, {
						kind: "action",
						action: {
							type: "vegakey.grant.revoke",
							schemaVersion: 1,
							resource: `grant:${grantId}`,
							parameters: { grantId, subject: base.subject, audience },
						},
					});
				},
				async get({
					requestId,
					subject,
				}: {
					requestId: string;
					subject: string;
				}): Promise<VegakeyApprovalRequestView> {
					return tx(async (state) => view(appRequest(state, requestId, subject), now()));
				},
				async cancel({
					requestId,
					subject,
				}: {
					requestId: string;
					subject: string;
				}): Promise<VegakeyApprovalRequestView> {
					return tx(async (state) => {
						const r = appRequest(state, requestId, subject);
						const at = now();
						if (
							(effective(r, at) === "pending" || effective(r, at) === "approved") &&
							!(
								r.status === "approved" &&
								(r.request.kind === "grant" ||
									(r.request.kind === "action" && r.request.action.type === "vegakey.grant.revoke"))
							)
						) {
							r.status = "canceled";
							finishAttempts(state, requestId);
							write(state, `approval:request:${requestId}`, r);
							audit(state, "request.canceled", requestId, audience, at, r.digest);
						}
						return view(r, at);
					});
				},
			},
			messages: {
				async verify({
					receipt,
					expected,
				}: {
					receipt: VegakeyApprovalReceipt;
					expected: VegakeyApprovalExpected;
				}) {
					const result = await verifyVegakeyApprovalReceipt(receipt, {
						issuer: options.issuer,
						audience,
						origin: options.origin,
						rpId: options.rpId,
						keys,
						schemas,
						expected,
					});
					approvalAssert(
						result.request.requestingOrigin === origin && result.request.kind === "message",
						"POLICY_DENIED",
						"Not this application's message",
					);
					return result;
				},
			},
			approvals: {
				async verify({
					receipt,
					expected,
				}: {
					receipt: VegakeyApprovalReceipt;
					expected: VegakeyApprovalExpected;
				}) {
					const result = await verifyVegakeyApprovalReceipt(receipt, {
						issuer: options.issuer,
						audience,
						origin: options.origin,
						rpId: options.rpId,
						keys,
						schemas,
						expected,
					});
					approvalAssert(result.request.requestingOrigin === origin);
					return result;
				},
				async consume(input: {
					requestId: string;
					receipt: VegakeyApprovalReceipt;
					expected: VegakeyApprovalExpected;
					idempotencyKey: string;
				}): Promise<VegakeyApprovalPermit> {
					const i = snapshot(input);
					exactKeys(i, ["requestId", "receipt", "expected", "idempotencyKey"]);
					textField(i.idempotencyKey);
					const verified = await verifyVegakeyApprovalReceipt(i.receipt, {
						issuer: options.issuer,
						audience,
						origin: options.origin,
						rpId: options.rpId,
						keys,
						schemas,
						expected: i.expected,
					});
					approvalAssert(
						verified.request.id === i.requestId &&
							verified.request.requestingOrigin === origin &&
							!(
								verified.request.kind === "action" &&
								verified.request.action.type === "vegakey.grant.revoke"
							),
						"POLICY_DENIED",
						"Request cannot be consumed",
					);
					const fingerprint = canonicalVegakeyJson({
						requestId: i.requestId,
						receipt: i.receipt,
						expected: i.expected,
					});
					return tx(async (state) => {
						const r = appRequest(state, i.requestId, i.expected.subject);
						const consumeIdemKey = `approval:consume:${canonicalVegakeyJson([audience, origin, i.idempotencyKey])}`;
						const previous = read<{ requestId: string; fingerprint: string }>(
							state,
							consumeIdemKey,
						);
						approvalAssert(
							!previous ||
								(previous.requestId === i.requestId && previous.fingerprint === fingerprint),
							"CONFLICT",
							"Consume idempotency input changed",
						);
						if (r.status === "consumed") {
							approvalAssert(
								r.consumeKey === i.idempotencyKey &&
									r.consumeFingerprint === fingerprint &&
									r.permit,
								"CONFLICT",
								"Approval was consumed with different input",
							);
							return snapshot(r.permit);
						}
						const at = now();
						approvalAssert(
							effective(r, at) !== "expired",
							"REQUEST_EXPIRED",
							"Approval request expired",
						);
						approvalAssert(
							r.status === "approved" && r.receipt,
							"CONFLICT",
							"Request is not approved",
						);
						approvalAssert(
							canonicalVegakeyJson(r.receipt) === canonicalVegakeyJson(i.receipt) &&
								r.digest === verified.receipt.requestDigest,
						);
						assertExpectedRequest(r.request, i.expected);
						binding(state, r.request, r.receipt.sessionId, at);
						activeCredential(
							state,
							r.receipt.credential.id,
							r.request.subject,
							r.receipt.credential.bindingVersion,
						);
						const permit: VegakeyApprovalPermit = {
							version: 1,
							operationId: randomVegakeyId(),
							requestId: r.request.id,
							requestDigest: r.digest,
							subject: r.request.subject,
							audience,
							authorizedAt: at,
						};
						r.status = "consumed";
						r.permit = permit;
						r.consumeKey = i.idempotencyKey;
						r.consumeFingerprint = fingerprint;
						write(state, `approval:request:${r.request.id}`, r);
						write(state, consumeIdemKey, { requestId: i.requestId, fingerprint });
						audit(state, "request.consumed", r.request.id, audience, at, r.digest);
						return permit;
					});
				},
			},
			grants: {
				async list({ subject }: { subject: string }): Promise<VegakeyApprovalGrant[]> {
					return tx(async (state) => {
						const at = now();
						const grants: VegakeyApprovalGrant[] = [];
						for (const [key, value] of Object.entries(state.records)) {
							if (!key.startsWith("approval:grant:")) continue;
							const grant = value as VegakeyApprovalGrant;
							if (grant.subject !== subject || grant.audience !== audience) continue;
							const session = read<SessionRecord>(state, `approval:session:${grant.sessionId}`);
							grants.push(
								snapshot(
									grant.revokedAt === undefined &&
										(!session?.active || session.session.expiresAt <= at)
										? { ...grant, revokedAt: Math.min(session?.session.expiresAt ?? at, at) }
										: grant,
								),
							);
						}
						return grants;
					});
				},
				async authorize(
					input: VegakeyAgentAuthorizationProof,
					expected: VegakeyAgentAuthorizationExpected,
				): Promise<{
					operationId: string;
					grantId: string;
					authorizedAt: number;
					method: string;
					target: string;
					bodyDigest: string;
					scope: string;
					resource: string;
					dataFields: string[];
				}> {
					const i = snapshot(input);
					exactKeys(i, [
						"grantId",
						"method",
						"target",
						"bodyDigest",
						"timestamp",
						"nonce",
						"signature",
						"scope",
						"resource",
						"dataFields",
					]);
					const e = snapshot(expected);
					exactKeys(e, ["method", "target", "bodyDigest", "scope", "resource", "dataFields"]);
					approvalAssert(
						canonicalVegakeyJson(e) ===
							canonicalVegakeyJson({
								method: i.method,
								target: i.target,
								bodyDigest: i.bodyDigest,
								scope: i.scope,
								resource: i.resource,
								dataFields: i.dataFields,
							}),
						"POLICY_DENIED",
						"Agent proof does not match the actual execution request",
					);
					textField(i.grantId);
					textField(i.method);
					textField(i.target, 8192);
					textField(i.resource);
					timestamp(i.timestamp);
					approvalAssert(
						/^[A-Z]+$/.test(i.method) &&
							i.target.startsWith("/") &&
							!i.target.startsWith("//") &&
							!i.target.includes("#") &&
							!i.target.includes("\\"),
					);
					const target = new URL(i.target, origin);
					approvalAssert(
						target.origin === origin && `${target.pathname}${target.search}` === i.target,
						"POLICY_DENIED",
						"Target must be canonical",
					);
					approvalAssert(
						decodeBase64Url(i.bodyDigest, 32).length === 32 &&
							decodeBase64Url(i.nonce, 32).length === 32 &&
							Array.isArray(i.dataFields),
					);
					i.dataFields.forEach((f) => textField(f));
					approvalAssert(new Set(i.dataFields).size === i.dataFields.length);
					const { signature, ...unsigned } = i;
					return tx(async (state) => {
						const at = now();
						approvalAssert(
							Math.abs(at - i.timestamp) <= 60_000,
							"POLICY_DENIED",
							"Agent proof timestamp is stale",
						);
						const grant = read<VegakeyApprovalGrant>(state, `approval:grant:${i.grantId}`);
						approvalAssert(
							grant &&
								grant.audience === audience &&
								grant.revokedAt === undefined &&
								grant.expiresAt > at,
							"POLICY_DENIED",
							"Grant is inactive",
						);
						activeSession(state, grant.sessionId, at);
						const allowedDataFields = new Set(grant.policy.dataFields);
						approvalAssert(
							grant.policy.scopes.includes(i.scope) &&
								grant.policy.resources.includes(i.resource) &&
								i.dataFields.every((f) => allowedDataFields.has(f)),
							"POLICY_DENIED",
							"Agent request exceeds grant policy",
						);
						const nonceKey = `approval:agent-nonce:${canonicalVegakeyJson([grant.id, i.nonce])}`;
						approvalAssert(!read(state, nonceKey), "REPLAY", "Agent nonce already used");
						const key = await globalThis.crypto.subtle.importKey(
							"jwk",
							grant.agent.publicKey,
							{ name: "ECDSA", namedCurve: "P-256" },
							false,
							["verify"],
						);
						const sig = decodeBase64Url(signature, 64);
						approvalAssert(sig.length === 64);
						approvalAssert(
							await globalThis.crypto.subtle.verify(
								{ name: "ECDSA", hash: "SHA-256" },
								key,
								sig,
								utf8(canonicalVegakeyAgentAuthorization(audience, unsigned)),
							),
						);
						const committedAt = now();
						approvalAssert(
							grant.expiresAt > committedAt && Math.abs(committedAt - i.timestamp) <= 60_000,
							"POLICY_DENIED",
							"Agent proof expired during verification",
						);
						activeSession(state, grant.sessionId, committedAt);
						const result = {
							operationId: randomVegakeyId(),
							grantId: grant.id,
							authorizedAt: committedAt,
							method: i.method,
							target: i.target,
							bodyDigest: i.bodyDigest,
							scope: i.scope,
							resource: i.resource,
							dataFields: i.dataFields,
						};
						write(state, nonceKey, result);
						audit(state, "grant.authorized", grant.id, grant.agent.id, committedAt);
						return result;
					});
				},
			},
		};
	}
	return { provider, forApp };
}
export type VegakeyApprovalService = ReturnType<typeof createVegakeyApprovalService>;
export type VegakeyApprovalApp = ReturnType<VegakeyApprovalService["forApp"]>;
