import { describe, expect, it, vi } from "vitest";
import {
	canonicalVegakeyAgentAuthorization,
	canonicalVegakeyJson,
	createVegakeyApprovalMemoryStoreForTesting,
	createVegakeyApprovalService,
	encodeBase64Url,
	publicVegakeyP256Key,
	randomVegakeyId,
	verifyVegakeyApprovalReceipt,
	type VegakeyAgentAuthorizationProof,
	type VegakeyApprovalAction,
	type VegakeyApprovalReceipt,
	type VegakeyApprovalRequest,
	type VegakeyApprovalSchema,
	type WebAuthnAssertionJSON,
} from "../src/server";
import { concatBytes, sha256, utf8 } from "../src/approvals/protocol";

const HOST = "https://account.vegakey.example";
const APP = "https://app.example";
const SUBJECT = "subject:alice";
const action: VegakeyApprovalAction = {
	type: "deployment.release",
	schemaVersion: 1,
	resource: "project:flora",
	parameters: { releaseId: "r1", commit: "abc" },
};
const schemas: VegakeyApprovalSchema[] = [
	{
		type: "deployment.release",
		version: 1,
		validate(p) {
			return (
				Object.keys(p).toSorted().join(",") === "commit,releaseId" &&
				typeof p.commit === "string" &&
				typeof p.releaseId === "string"
			);
		},
		describe(a) {
			return `Approve ${a.parameters.releaseId} at ${a.parameters.commit}`;
		},
	},
];
function derSignature(signature: Uint8Array): Uint8Array<ArrayBuffer> {
	const ints = [signature.slice(0, 32), signature.slice(32)].map((part) => {
		let start = 0;
		while (start < part.length - 1 && part[start] === 0) start++;
		const compact = part.slice(start);
		return (compact[0]! & 0x80) !== 0 ? concatBytes(new Uint8Array([0]), compact) : compact;
	});
	const body = concatBytes(
		new Uint8Array([2, ints[0]!.length]),
		ints[0]!,
		new Uint8Array([2, ints[1]!.length]),
		ints[1]!,
	);
	return concatBytes(new Uint8Array([0x30, body.length]), body);
}
function execution(proof: VegakeyAgentAuthorizationProof) {
	return {
		method: proof.method,
		target: proof.target,
		bodyDigest: proof.bodyDigest,
		scope: proof.scope,
		resource: proof.resource,
		dataFields: proof.dataFields,
	};
}
async function keypair() {
	return globalThis.crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
		"sign",
		"verify",
	]);
}
async function fixture() {
	let at = 1_800_000_000_000;
	const providerKey = await keypair();
	const credentialKey = await keypair();
	const agentKey = await keypair();
	const store = createVegakeyApprovalMemoryStoreForTesting();
	const credentialId = randomVegakeyId();
	const options = {
		issuer: HOST,
		origin: HOST,
		rpId: "account.vegakey.example",
		signingKey: providerKey.privateKey,
		verificationKey: providerKey.publicKey,
		keyId: "provider-1",
		store,
		schemas,
		apps: [{ id: "app", origins: [APP] }],
		now: () => at,
	};
	const service = createVegakeyApprovalService(options);
	const app = service.forApp({ audience: "app", origin: APP });
	const session = await service.provider.sessions.create({ subject: SUBJECT, audience: "app" });
	const publicKey = publicVegakeyP256Key(
		await globalThis.crypto.subtle.exportKey("jwk", credentialKey.publicKey),
	);
	await service.provider.credentials.register({
		id: credentialId,
		subject: SUBJECT,
		publicKey,
		bindingVersion: 1,
	});
	async function assertion(
		challenge: string,
		changes: {
			origin?: string;
			rpId?: string;
			flags?: number;
			type?: string;
			crossOrigin?: boolean;
			privateKey?: CryptoKey;
			id?: string;
		} = {},
	): Promise<WebAuthnAssertionJSON> {
		const clientDataJSON = encodeBase64Url(
			utf8(
				canonicalVegakeyJson({
					type: changes.type ?? "webauthn.get",
					challenge,
					origin: changes.origin ?? HOST,
					crossOrigin: changes.crossOrigin ?? false,
				}),
			),
		);
		const auth = concatBytes(
			await sha256(utf8(changes.rpId ?? "account.vegakey.example")),
			new Uint8Array([changes.flags ?? 5, 0, 0, 0, 0]),
		);
		const signed = concatBytes(
			auth,
			await sha256(
				utf8(
					canonicalVegakeyJson({
						type: changes.type ?? "webauthn.get",
						challenge,
						origin: changes.origin ?? HOST,
						crossOrigin: changes.crossOrigin ?? false,
					}),
				),
			),
		);
		const signature = await globalThis.crypto.subtle.sign(
			{ name: "ECDSA", hash: "SHA-256" },
			changes.privateKey ?? credentialKey.privateKey,
			signed,
		);
		return {
			id: changes.id ?? credentialId,
			rawId: changes.id ?? credentialId,
			type: "public-key",
			response: {
				authenticatorData: encodeBase64Url(auth),
				clientDataJSON,
				signature: encodeBase64Url(derSignature(new Uint8Array(signature))),
			},
		};
	}
	async function approve(request: VegakeyApprovalRequest) {
		const attempt = await service.provider.ceremonies.begin({
			requestId: request.id,
			sessionId: session.id,
			credentialId,
		});
		const proof = await assertion(attempt.challenge);
		const receipt = await service.provider.ceremonies.complete({
			attemptId: attempt.id,
			assertion: proof,
		});
		return { attempt, proof, receipt };
	}
	const createAction = (idempotencyKey = randomVegakeyId()) =>
		app.requests.createApproval({ subject: SUBJECT, action, idempotencyKey });
	const consume = (receipt: VegakeyApprovalReceipt, idempotencyKey = "execute") =>
		app.approvals.consume({
			requestId: receipt.requestId,
			receipt,
			expected: { subject: SUBJECT, action },
			idempotencyKey,
		});
	return {
		service,
		options,
		app,
		session,
		credentialId,
		credentialKey,
		agentKey,
		providerKey,
		store,
		assertion,
		approve,
		createAction,
		consume,
		publicKey,
		advance: (ms: number) => {
			at += ms;
		},
		now: () => at,
	};
}

describe("approval server cryptographic authority", () => {
	it("creates immutable requests and verifies actual WebAuthn + provider ES256 signatures", async () => {
		const f = await fixture();
		const request = await f.createAction("create");
		expect(await f.createAction("create")).toEqual(request);
		await expect(
			f.app.requests.createApproval({
				subject: SUBJECT,
				action: { ...action, parameters: { releaseId: "changed", commit: "abc" } },
				idempotencyKey: "create",
			}),
		).rejects.toMatchObject({ code: "CONFLICT" });
		const { receipt } = await f.approve(request);
		const verified = await verifyVegakeyApprovalReceipt(receipt, {
			issuer: HOST,
			audience: "app",
			origin: HOST,
			rpId: "account.vegakey.example",
			keys: { "provider-1": f.providerKey.publicKey },
			schemas,
			expected: { subject: SUBJECT, action },
		});
		expect(verified.request).toEqual(request);
		expect(receipt.proof.type).toBe("webauthn");
		const permit = await f.consume(receipt);
		expect(permit.requestId).toBe(request.id);
		const restarted = createVegakeyApprovalService(f.options).forApp({
			audience: "app",
			origin: APP,
		});
		expect(
			await restarted.approvals.consume({
				requestId: request.id,
				receipt,
				expected: { subject: SUBJECT, action },
				idempotencyKey: "execute",
			}),
		).toEqual(permit);
	});
	it("uses one atomic first consume and recovers the stable permit after expiry and invalidation", async () => {
		const f = await fixture();
		const { receipt } = await f.approve(await f.createAction());
		const permits = await Promise.all(Array.from({ length: 12 }, () => f.consume(receipt)));
		expect(new Set(permits.map((p) => p.operationId)).size).toBe(1);
		await expect(f.consume(receipt, "another")).rejects.toMatchObject({ code: "CONFLICT" });
		await f.service.provider.sessions.invalidate({ sessionId: f.session.id });
		await f.service.provider.credentials.remove({ id: f.credentialId });
		f.advance(86_400_001);
		expect(await f.consume(receipt)).toEqual(permits[0]);
		expect(
			(await f.app.requests.get({ requestId: receipt.requestId, subject: SUBJECT })).status,
		).toBe("consumed");
	});
	it("binds consume idempotency keys across requests and makes revocation races serializable", async () => {
		const f = await fixture();
		const one = await f.approve(await f.createAction());
		await f.consume(one.receipt, "shared-key");
		const two = await f.approve(await f.createAction());
		await expect(f.consume(two.receipt, "shared-key")).rejects.toMatchObject({ code: "CONFLICT" });
		const results = await Promise.allSettled([
			f.service.provider.sessions.invalidate({ sessionId: f.session.id }),
			f.consume(two.receipt, "unique-key"),
		]);
		expect(results[0]?.status).toBe("fulfilled");
		expect(results[1]?.status).toBe("rejected");
	});
	it("rejects changes to all signed claims and exact expected content", async () => {
		const f = await fixture();
		const { receipt } = await f.approve(await f.createAction());
		for (const [field, value] of [
			["subject", "mallory"],
			["audience", "other"],
			["issuer", "evil"],
			["expiresAt", receipt.expiresAt + 1],
			["requestDigest", randomVegakeyId()],
			["canonicalRequest", receipt.canonicalRequest.replace('"abc"', '"abd"')],
			["challengeNonce", randomVegakeyId()],
			["sessionId", "different"],
		] as const)
			await expect(f.consume({ ...receipt, [field]: value })).rejects.toThrow();
		await expect(
			f.app.approvals.consume({
				requestId: receipt.requestId,
				receipt,
				expected: {
					subject: SUBJECT,
					action: { ...action, parameters: { ...action.parameters, commit: "changed" } },
				},
				idempotencyKey: "execute",
			}),
		).rejects.toMatchObject({ code: "POLICY_DENIED" });
		await expect(
			f.app.approvals.consume({
				requestId: receipt.requestId,
				receipt,
				expected: { subject: SUBJECT, action, context: { wallet: "w", network: "solana:devnet" } },
				idempotencyKey: "execute",
			}),
		).rejects.toThrow();
	});
	it("rejects wrong RP/origin/type/challenge/key, cross-origin and missing UP/UV", async () => {
		const f = await fixture();
		const request = await f.createAction();
		const attempt = await f.service.provider.ceremonies.begin({
			requestId: request.id,
			sessionId: f.session.id,
			credentialId: f.credentialId,
		});
		for (const changes of [
			{ origin: "https://evil.example" },
			{ rpId: "example" },
			{ type: "webauthn.create" },
			{ crossOrigin: true },
			{ flags: 1 },
			{ flags: 4 },
			{ flags: 0x15 },
			{ flags: 0x45 },
			{ privateKey: (await keypair()).privateKey },
			{ id: randomVegakeyId() },
		]) {
			await expect(
				f.service.provider.ceremonies.complete({
					attemptId: attempt.id,
					assertion: await f.assertion(attempt.challenge, changes),
				}),
			).rejects.toThrow();
		}
		await expect(
			f.service.provider.ceremonies.complete({
				attemptId: attempt.id,
				assertion: await f.assertion(randomVegakeyId()),
			}),
		).rejects.toThrow();
		expect(
			(
				await f.service.provider.ceremonies.complete({
					attemptId: attempt.id,
					assertion: await f.assertion(attempt.challenge),
				})
			).requestId,
		).toBe(request.id);
	});
	it("spends a fresh attempt exactly once under concurrent completion and allows an explicit retry", async () => {
		const f = await fixture();
		const request = await f.createAction();
		const a = await f.service.provider.ceremonies.begin({
			requestId: request.id,
			sessionId: f.session.id,
			credentialId: f.credentialId,
		});
		await f.service.provider.ceremonies.cancel({ attemptId: a.id, sessionId: f.session.id });
		const b = await f.service.provider.ceremonies.begin({
			requestId: request.id,
			sessionId: f.session.id,
			credentialId: f.credentialId,
		});
		expect(a.challenge).not.toBe(b.challenge);
		await expect(
			f.service.provider.ceremonies.complete({
				attemptId: b.id,
				assertion: await f.assertion(a.challenge),
			}),
		).rejects.toThrow();
		const proof = await f.assertion(b.challenge);
		const results = await Promise.allSettled(
			Array.from({ length: 8 }, () =>
				f.service.provider.ceremonies.complete({ attemptId: b.id, assertion: proof }),
			),
		);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
	});
	it("accepts native attachment metadata and attests it without treating it as authenticator proof", async () => {
		const f = await fixture();
		const r = await f.createAction();
		const a = await f.service.provider.ceremonies.begin({
			requestId: r.id,
			sessionId: f.session.id,
			credentialId: f.credentialId,
		});
		const assertion = {
			...(await f.assertion(a.challenge)),
			authenticatorAttachment: "platform" as const,
		};
		const receipt = await f.service.provider.ceremonies.complete({ attemptId: a.id, assertion });
		expect(receipt.proof.assertion.authenticatorAttachment).toBe("platform");
		expect(
			(await f.app.approvals.verify({ receipt, expected: { subject: SUBJECT, action } })).request
				.id,
		).toBe(r.id);
		await expect(
			f.consume({
				...receipt,
				proof: {
					...receipt.proof,
					assertion: { ...assertion, authenticatorAttachment: "cross-platform" },
				},
			}),
		).rejects.toThrow();
	});
	it("serializes cancellation before completion and makes committed outcomes discoverable", async () => {
		const f = await fixture();
		const request = await f.createAction();
		const a = await f.service.provider.ceremonies.begin({
			requestId: request.id,
			sessionId: f.session.id,
			credentialId: f.credentialId,
		});
		const proof = await f.assertion(a.challenge);
		await f.app.requests.cancel({ requestId: request.id, subject: SUBJECT });
		await expect(
			f.service.provider.ceremonies.complete({ attemptId: a.id, assertion: proof }),
		).rejects.toThrow();
		expect((await f.app.requests.get({ requestId: request.id, subject: SUBJECT })).status).toBe(
			"canceled",
		);
		const approved = await f.approve(await f.createAction());
		expect(
			(await f.app.requests.get({ requestId: approved.receipt.requestId, subject: SUBJECT }))
				.receipt,
		).toEqual(approved.receipt);
	});
	it("rejects completion after session revocation and stale credential bindings", async () => {
		for (const removeCredential of [false, true]) {
			const f = await fixture();
			const request = await f.createAction();
			const a = await f.service.provider.ceremonies.begin({
				requestId: request.id,
				sessionId: f.session.id,
				credentialId: f.credentialId,
			});
			const proof = await f.assertion(a.challenge);
			if (removeCredential) {
				await f.service.provider.credentials.remove({ id: f.credentialId });
				await f.service.provider.credentials.register({
					id: f.credentialId,
					subject: SUBJECT,
					publicKey: f.publicKey,
					bindingVersion: 2,
				});
			} else await f.service.provider.sessions.invalidate({ sessionId: f.session.id });
			await expect(
				f.service.provider.ceremonies.complete({ attemptId: a.id, assertion: proof }),
			).rejects.toThrow();
		}
	});
	it("rejects first consume after credential removal or session revocation but preserves historical proof", async () => {
		for (const credentialRemoval of [false, true]) {
			const f = await fixture();
			const { receipt } = await f.approve(await f.createAction());
			if (credentialRemoval) await f.service.provider.credentials.remove({ id: f.credentialId });
			else await f.service.provider.sessions.invalidate({ sessionId: f.session.id });
			await expect(f.consume(receipt)).rejects.toThrow();
			expect(
				(await f.app.approvals.verify({ receipt, expected: { subject: SUBJECT, action } })).request
					.id,
			).toBe(receipt.requestId);
		}
	});
	it("expires attempts and requests using server time and rejects unsupported schemas/fields", async () => {
		const f = await fixture();
		const request = await f.createAction();
		const a = await f.service.provider.ceremonies.begin({
			requestId: request.id,
			sessionId: f.session.id,
			credentialId: f.credentialId,
		});
		const proof = await f.assertion(a.challenge);
		f.advance(120_000);
		await expect(
			f.service.provider.ceremonies.complete({ attemptId: a.id, assertion: proof }),
		).rejects.toMatchObject({ code: "REQUEST_EXPIRED" });
		f.advance(180_000);
		expect((await f.app.requests.get({ requestId: request.id, subject: SUBJECT })).status).toBe(
			"expired",
		);
		await expect(
			f.app.requests.createApproval({
				subject: SUBJECT,
				action: { ...action, type: "unknown.action" },
				idempotencyKey: "bad",
			}),
		).rejects.toMatchObject({ code: "UNSUPPORTED_CAPABILITY" });
		await expect(
			f.app.requests.createApproval({
				subject: SUBJECT,
				action: { ...action, parameters: { ...action.parameters, hidden: "field" } },
				idempotencyKey: "bad2",
			}),
		).rejects.toThrow();
		await expect(
			f.app.requests.createMessage({
				subject: SUBJECT,
				message: "x".repeat(16_385),
				purpose: "test",
				idempotencyKey: "large",
			}),
		).rejects.toThrow();
	});
	it("preserves exact message bytes and verifies without spending while consume prevents authorization replay", async () => {
		const f = await fixture();
		const message = "Accept terms\r\n é \n";
		const request = await f.app.requests.createMessage({
			subject: SUBJECT,
			message,
			purpose: "terms:1",
			idempotencyKey: "message",
		});
		const { receipt } = await f.approve(request);
		expect(
			(
				await f.app.messages.verify({
					receipt,
					expected: { subject: SUBJECT, message, purpose: "terms:1" },
				})
			).request.id,
		).toBe(request.id);
		await expect(
			f.app.messages.verify({
				receipt,
				expected: { subject: SUBJECT, message: message.replace("\r\n", "\n"), purpose: "terms:1" },
			}),
		).rejects.toThrow();
		const permit = await f.app.approvals.consume({
			requestId: request.id,
			receipt,
			expected: { subject: SUBJECT, message, purpose: "terms:1" },
			idempotencyKey: "terms",
		});
		expect(permit.requestId).toBe(request.id);
	});
	it("issues exact immutable key-bound policy and checks proof, policy, nonce and session on each agent authorization", async () => {
		const f = await fixture();
		const agent = {
			id: "agent",
			name: "Research",
			publicKey: publicVegakeyP256Key(
				await globalThis.crypto.subtle.exportKey("jwk", f.agentKey.publicKey),
			),
		};
		const policy = {
			scopes: ["account:read" as const],
			resources: ["account:alice"],
			dataFields: ["name"],
		};
		const request = await f.app.requests.createGrant({
			subject: SUBJECT,
			agent,
			policy,
			grantExpiresAt: f.now() + 60_000,
			idempotencyKey: "grant",
		});
		await f.approve(request);
		const [grant] = await f.app.grants.list({ subject: SUBJECT });
		expect(grant?.policy).toEqual(policy);
		expect(grant?.agent).toEqual(agent);
		async function proof(
			changes: Partial<Omit<VegakeyAgentAuthorizationProof, "signature">> = {},
			privateKey = f.agentKey.privateKey,
		): Promise<VegakeyAgentAuthorizationProof> {
			const unsigned = {
				grantId: grant!.id,
				method: "POST",
				target: "/api/account?view=name",
				bodyDigest: encodeBase64Url(await sha256(utf8("{}"))),
				timestamp: f.now(),
				nonce: randomVegakeyId(),
				scope: "account:read" as const,
				resource: "account:alice",
				dataFields: ["name"],
				...changes,
			};
			const signature = encodeBase64Url(
				new Uint8Array(
					await globalThis.crypto.subtle.sign(
						{ name: "ECDSA", hash: "SHA-256" },
						privateKey,
						utf8(canonicalVegakeyAgentAuthorization("app", unsigned)),
					),
				),
			);
			return { ...unsigned, signature };
		}
		const wrongKey = await proof({}, (await keypair()).privateKey);
		await expect(f.app.grants.authorize(wrongKey, execution(wrongKey))).rejects.toThrow();
		const wrongField = await proof({ dataFields: ["email"] });
		await expect(f.app.grants.authorize(wrongField, execution(wrongField))).rejects.toMatchObject({
			code: "POLICY_DENIED",
		});
		const wrongScope = await proof({ scope: "transactions:prepare" });
		await expect(f.app.grants.authorize(wrongScope, execution(wrongScope))).rejects.toThrow();
		const signed = await proof();
		await expect(
			f.app.grants.authorize(signed, { ...execution(signed), target: "/api/other" }),
		).rejects.toMatchObject({ code: "POLICY_DENIED" });
		await expect(
			f.app.grants.authorize(signed, {
				...execution(signed),
				bodyDigest: encodeBase64Url(await sha256(utf8('{"changed":true}'))),
			}),
		).rejects.toMatchObject({ code: "POLICY_DENIED" });
		const racing = await Promise.allSettled([
			f.app.grants.authorize(signed, execution(signed)),
			f.app.grants.authorize(signed, execution(signed)),
		]);
		expect(racing.filter((result) => result.status === "fulfilled")).toHaveLength(1);
		expect(racing.filter((result) => result.status === "rejected")).toMatchObject([
			{ reason: { code: "REPLAY" } },
		]);
		const revoke = await f.app.requests.createRevoke({
			subject: SUBJECT,
			grantId: grant!.id,
			idempotencyKey: "revoke",
		});
		await f.approve(revoke);
		const revoked = await proof();
		await expect(f.app.grants.authorize(revoked, execution(revoked))).rejects.toThrow();
		expect((await f.app.grants.list({ subject: SUBJECT }))[0]?.revokedAt).toBe(f.now());
	});
	it("rejects a grant beyond the exact issuing session deadline before any assertion", async () => {
		const f = await fixture();
		const request = await f.app.requests.createGrant({
			subject: SUBJECT,
			agent: { id: "a", name: "a", publicKey: f.publicKey },
			policy: { scopes: ["account:read"], resources: ["account:alice"], dataFields: ["name"] },
			grantExpiresAt: f.session.expiresAt + 1,
			idempotencyKey: "too-long",
		});
		await expect(
			f.service.provider.ceremonies.begin({
				requestId: request.id,
				sessionId: f.session.id,
				credentialId: f.credentialId,
			}),
		).rejects.toMatchObject({ code: "POLICY_DENIED" });
		expect(await f.app.grants.list({ subject: SUBJECT })).toEqual([]);
	});
	it("rolls back grant issuance if its exact deadline passes during provider signing", async () => {
		const f = await fixture();
		const request = await f.app.requests.createGrant({
			subject: SUBJECT,
			agent: { id: "a", name: "a", publicKey: f.publicKey },
			policy: { scopes: ["account:read"], resources: ["account:alice"], dataFields: ["name"] },
			grantExpiresAt: f.now() + 50,
			idempotencyKey: "short",
		});
		const attempt = await f.service.provider.ceremonies.begin({
			requestId: request.id,
			sessionId: f.session.id,
			credentialId: f.credentialId,
		});
		const assertion = await f.assertion(attempt.challenge);
		const originalSign = globalThis.crypto.subtle.sign.bind(globalThis.crypto.subtle);
		const spy = vi
			.spyOn(globalThis.crypto.subtle, "sign")
			.mockImplementation(async (algorithm, key, data) => {
				const result = await originalSign(algorithm, key, data);
				f.advance(50);
				return result;
			});
		try {
			await expect(
				f.service.provider.ceremonies.complete({ attemptId: attempt.id, assertion }),
			).rejects.toMatchObject({ code: "REQUEST_EXPIRED" });
		} finally {
			spy.mockRestore();
		}
		expect(await f.app.grants.list({ subject: SUBJECT })).toEqual([]);
		expect((await f.app.requests.get({ requestId: request.id, subject: SUBJECT })).status).toBe(
			"pending",
		);
	});
	it("fails closed on app origins, subject ownership and unsupported spending grants", async () => {
		const f = await fixture();
		expect(() => f.service.forApp({ audience: "app", origin: "https://evil.example" })).toThrow();
		const request = await f.createAction();
		await expect(
			f.app.requests.get({ requestId: request.id, subject: "mallory" }),
		).rejects.toThrow();
		await expect(
			f.app.requests.createGrant({
				subject: SUBJECT,
				agent: { id: "a", name: "a", publicKey: f.publicKey },
				policy: {
					scopes: ["transactions:sign" as "account:read"],
					resources: ["*"],
					dataFields: [],
				},
				grantExpiresAt: f.now() + 1_000,
				idempotencyKey: "spend",
			}),
		).rejects.toMatchObject({ code: "UNSUPPORTED_CAPABILITY" });
	});
	it("rolls back a failed transaction and serializes independent service instances sharing one store", async () => {
		const store = createVegakeyApprovalMemoryStoreForTesting();
		await expect(
			store.transaction(async (state) => {
				state.records.x = "no";
				throw new Error("fail");
			}),
		).rejects.toThrow();
		expect(await store.transaction(async (state) => state.records.x)).toBeUndefined();
		const f = await fixture();
		const { receipt } = await f.approve(await f.createAction());
		const other = createVegakeyApprovalService(f.options).forApp({ audience: "app", origin: APP });
		const results = await Promise.allSettled([
			f.consume(receipt, "one"),
			other.approvals.consume({
				requestId: receipt.requestId,
				receipt,
				expected: { subject: SUBJECT, action },
				idempotencyKey: "two",
			}),
		]);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
	});
});
