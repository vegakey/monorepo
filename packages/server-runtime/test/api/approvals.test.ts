import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { describe, expect, it } from "vitest";
import {
	createVegakeyApprovalServer,
	type VegakeyApprovalBridgeState,
} from "../../../sdk/src/approval-bridge";
import type {
	VegakeyApprovalReceipt,
	VegakeyApprovalGrant,
	VegakeyApprovalSession,
} from "../../../sdk/src/approvals/protocol";
import { createVegakeyHostedApprovalRuntime } from "../../src/approvals/runtime";
import { createMemoryApprovalStore } from "../../src/approvals/store";

const ORIGIN = "https://accounts.example.test";
const APP = "https://app.example.test";
const b64 = (value: Uint8Array) => Buffer.from(value).toString("base64url");
const digest = (value: string | Uint8Array) => createHash("sha256").update(value).digest();
function authenticator() {
	const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
	const jwk = keys.publicKey.export({ format: "jwk" });
	const id = randomBytes(32);
	let counter = 0;
	return {
		register(challenge: string) {
			const cose = isoCBOR.encode(
				new Map<number, number | Uint8Array>([
					[1, 2],
					[3, -7],
					[-1, 1],
					[-2, new Uint8Array(Buffer.from(jwk.x!, "base64url"))],
					[-3, new Uint8Array(Buffer.from(jwk.y!, "base64url"))],
				]),
			);
			const length = Buffer.alloc(2);
			length.writeUInt16BE(id.length);
			const authData = Buffer.concat([
				digest("accounts.example.test"),
				Buffer.from([0x45]),
				Buffer.alloc(4),
				Buffer.alloc(16),
				length,
				id,
				cose,
			]);
			const attestation = isoCBOR.encode(
				new Map<string, string | Map<string, never> | Uint8Array>([
					["fmt", "none"],
					["attStmt", new Map<string, never>()],
					["authData", new Uint8Array(authData)],
				]),
			);
			return {
				id: b64(id),
				rawId: b64(id),
				type: "public-key",
				response: {
					clientDataJSON: b64(
						Buffer.from(
							JSON.stringify({
								type: "webauthn.create",
								challenge,
								origin: ORIGIN,
								crossOrigin: false,
							}),
						),
					),
					attestationObject: b64(attestation),
					transports: ["internal"],
				},
				clientExtensionResults: {},
			};
		},
		assert(challenge: string) {
			const count = Buffer.alloc(4);
			count.writeUInt32BE(++counter);
			const authData = Buffer.concat([digest("accounts.example.test"), Buffer.from([0x05]), count]);
			const clientData = Buffer.from(
				JSON.stringify({ type: "webauthn.get", challenge, origin: ORIGIN, crossOrigin: false }),
			);
			return {
				id: b64(id),
				rawId: b64(id),
				type: "public-key",
				response: {
					clientDataJSON: b64(clientData),
					authenticatorData: b64(authData),
					signature: b64(
						sign("sha256", Buffer.concat([authData, digest(clientData)]), keys.privateKey),
					),
				},
				clientExtensionResults: {},
			};
		},
	};
}
async function setup(beforeCommit?: (state: { records: Record<string, unknown> }) => void) {
	const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
		"sign",
		"verify",
	]);
	const baseStore = createMemoryApprovalStore({ records: {} as Record<string, unknown> });
	const store: typeof baseStore = {
		transaction: (run) =>
			baseStore.transaction(async (state) => {
				const result = await run(state);
				beforeCommit?.(state);
				return result;
			}),
	};
	const runtime = createVegakeyHostedApprovalRuntime({
		origin: ORIGIN,
		rpId: "accounts.example.test",
		store,
		apps: [
			{
				id: "app",
				name: "Application",
				origins: [APP],
				redirectUris: [`${APP}/callback`],
				secret: "server-secret",
			},
			{
				id: "other",
				name: "Other",
				origins: [APP],
				redirectUris: [`${APP}/callback`],
				secret: "other-secret",
			},
		],
		service: {
			issuer: ORIGIN,
			keyId: "test",
			signingKey: keys.privateKey,
			verificationKey: keys.publicKey,
			schemas: [
				{
					type: "deployment.release",
					version: 1,
					validate: (p) => Object.keys(p).length === 1 && typeof p.release === "string",
					describe: (a) => `Release ${a.parameters.release}`,
				},
			],
		},
	});
	const bridgeStore = createMemoryApprovalStore<VegakeyApprovalBridgeState>({
		browsers: {},
		flows: {},
	});
	const fetcher = (async (input: string | URL | Request, init?: RequestInit) =>
		runtime.handle(new Request(input, init))) as typeof fetch;
	const bridge = createVegakeyApprovalServer({
		appId: "app",
		credential: "server-secret",
		providerOrigin: ORIGIN,
		appOrigin: APP,
		store: bridgeStore,
		fetch: fetcher,
	});
	let cookie = "";
	async function host(path: string, body?: unknown) {
		const result = await runtime.handle(
			new Request(`${ORIGIN}/api/v1/approvals/host${path}`, {
				method: body === undefined ? "GET" : "POST",
				headers: {
					...(body === undefined ? {} : { Origin: ORIGIN, "Content-Type": "application/json" }),
					...(cookie ? { Cookie: cookie } : {}),
				},
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
			}),
		);
		const set = result.headers.get("Set-Cookie");
		if (set) cookie = set.split(";")[0]!;
		const data = (await result.json()) as Record<string, unknown>;
		return { status: result.status, data };
	}
	const context = { session: { id: "browser-1" }, csrf: true };
	const auth = authenticator();
	async function enroll() {
		const flow = await bridge.flows.begin(
			{
				kind: "createAccount",
				operationId: "signup",
				returnUri: `${APP}/callback`,
				presentation: "popup",
			},
			context,
		);
		const begun = await host("/registration/options", { flowId: flow.flowId });
		const completed = await host("/registration/verify", {
			ceremonyId: begun.data.ceremonyId,
			response: auth.register((begun.data.options as { challenge: string }).challenge),
		});
		expect(completed.status).toBe(200);
		const result = await bridge.flows.exchange(flow.flowId as string, completed.data, context);
		return { flow, completed, session: result.session as VegakeyApprovalSession };
	}
	return { runtime, store, bridge, bridgeStore, fetcher, host, context, auth, enroll };
}

describe("hosted approval HTTP flow", () => {
	it("lists only the dedicated hosted subject and retains exact historical permissions", async () => {
		const t = await setup();
		expect(await t.host("/account/grants", {})).toEqual({
			status: 200,
			data: { state: "signed-out" },
		});
		const { session } = await t.enroll();
		const agentKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey.export({
			format: "jwk",
		});
		const policy = {
			scopes: ["account:read" as const, "transactions:prepare" as const],
			resources: ["project:production"],
			dataFields: ["name", "address"],
		};
		const request = await t.bridge.requests.createGrant({
			subject: session.subject,
			idempotencyKey: "portal-grant",
			agent: {
				id: "research-agent",
				name: "Research agent",
				publicKey: { kty: "EC", crv: "P-256", x: agentKey.x!, y: agentKey.y! },
			},
			policy,
			grantExpiresAt: Date.now() + 60_000,
		});
		const flow = await t.bridge.flows.begin(
			{
				kind: "createGrant",
				operationId: "portal-grant",
				requestId: request.id,
				returnUri: `${APP}/callback`,
				presentation: "popup",
			},
			t.context,
		);
		const begun = await t.host(`/flows/${flow.flowId}/challenge`, { decision: "approve" });
		const complete = await t.host(`/flows/${flow.flowId}/complete`, {
			attemptId: begun.data.attemptId,
			response: t.auth.assert((begun.data.options as { challenge: string }).challenge),
		});
		expect(complete.status).toBe(200);
		const result = await t.bridge.flows.exchange(flow.flowId as string, complete.data, t.context);
		const grant = result.grant as VegakeyApprovalGrant;
		await t.store.transaction((state) => {
			// Retained provider records exercise each lifecycle state without dropping policy.
			state.records["approval:grant:revoked"] = {
				...grant,
				id: "revoked",
				revokedAt: grant.issuedAt + 1,
				policy: {
					scopes: ["account:read"],
					resources: ["account:old"],
					dataFields: ["original-field"],
				},
			};
			state.records["approval:grant:expired"] = {
				...grant,
				id: "expired",
				issuedAt: grant.issuedAt - 2000,
				expiresAt: grant.issuedAt - 1000,
			};
			state.records["approval:grant:ended"] = {
				...grant,
				id: "ended",
				sessionId: "removed-session",
				audience: "retired-app",
			};
			state.records["approval:grant:private"] = {
				...grant,
				id: "private",
				subject: "other-hosted-identity",
			};
		});
		const listed = await t.host("/account/grants", {});
		expect(listed.status).toBe(200);
		expect(listed.data).toMatchObject({
			state: "available",
			session: { subject: session.subject },
		});
		const grants = listed.data.grants as Record<string, unknown>[];
		expect(grants).toHaveLength(4);
		expect(grants.find((item) => item.id === grant.id)).toMatchObject({
			status: "active",
			policy,
			app: { id: "app", name: "Application" },
		});
		expect(grants.find((item) => item.id === "revoked")).toMatchObject({
			status: "revoked",
			revokedAt: grant.issuedAt + 1,
			policy: { dataFields: ["original-field"] },
		});
		expect(grants.find((item) => item.id === "expired")).toMatchObject({
			status: "expired",
			policy,
		});
		expect(grants.find((item) => item.id === "ended")).toMatchObject({
			status: "session-ended",
			app: { id: "retired-app", name: null },
			policy,
		});
		expect(grants.find((item) => item.id === "ended")).not.toHaveProperty("revokedAt");
		expect(JSON.stringify(listed.data)).not.toContain("other-hosted-identity");
		expect((await t.host("/account/grants", { subject: "other-hosted-identity" })).status).toBe(
			400,
		);
		expect((await t.host("/account/grants?subject=other-hosted-identity", {})).status).toBe(400);
		const cookieAccountOnly = await t.runtime.handle(
			new Request(`${ORIGIN}/api/v1/approvals/host/account/grants`, {
				method: "POST",
				headers: {
					Origin: ORIGIN,
					"Content-Type": "application/json",
					Cookie: "better-auth.session_token=cookie-account",
				},
				body: "{}",
			}),
		);
		expect(await cookieAccountOnly.json()).toEqual({ state: "signed-out" });
		const crossOrigin = await t.runtime.handle(
			new Request(`${ORIGIN}/api/v1/approvals/host/account/grants`, {
				method: "POST",
				headers: { Origin: APP, "Content-Type": "application/json" },
				body: "{}",
			}),
		);
		expect(crossOrigin.status).toBe(400);
	});

	it("registers a real P-256 passkey then approves, exchanges, consumes and recovers once", async () => {
		const t = await setup();
		const { session } = await t.enroll();
		const action = {
			type: "deployment.release",
			schemaVersion: 1,
			resource: "project:production",
			parameters: { release: "a83f2c" },
		};
		const request = await t.bridge.requests.createApproval({
			subject: session.subject,
			action,
			idempotencyKey: "release",
		});
		const flow = await t.bridge.flows.begin(
			{
				kind: "approveAction",
				operationId: "approve",
				requestId: request.id,
				returnUri: `${APP}/callback`,
				presentation: "popup",
			},
			t.context,
		);
		const view = await t.host(`/flows/${flow.flowId}`);
		expect(view.status).toBe(200);
		expect(view.data.request).toMatchObject({
			request: { id: request.id, subject: session.subject, audience: "app" },
			description: "Release a83f2c",
		});
		const begun = await t.host(`/flows/${flow.flowId}/challenge`, { decision: "approve" });
		expect(begun.status).toBe(200);
		const complete = await t.host(`/flows/${flow.flowId}/complete`, {
			attemptId: begun.data.attemptId,
			response: t.auth.assert((begun.data.options as { challenge: string }).challenge),
		});
		expect(complete.status).toBe(200);
		expect(complete.data).toMatchObject({
			presentation: "popup",
			origin: APP,
			returnUri: `${APP}/callback`,
		});
		const exchanged = await t.bridge.flows.exchange(
			flow.flowId as string,
			complete.data,
			t.context,
		);
		expect(exchanged.sessionToken).toBeUndefined();
		const receipt = exchanged.receipt as VegakeyApprovalReceipt;
		const permit = await t.bridge.approvals.consume({
			requestId: request.id,
			receipt,
			expected: { subject: session.subject, action },
			idempotencyKey: "execute",
		});
		expect(
			await t.bridge.approvals.consume({
				requestId: request.id,
				receipt,
				expected: { subject: session.subject, action },
				idempotencyKey: "execute",
			}),
		).toEqual(permit);
		await expect(
			t.bridge.approvals.consume({
				requestId: request.id,
				receipt,
				expected: { subject: session.subject, action },
				idempotencyKey: "again",
			}),
		).rejects.toThrow();
		expect(await t.bridge.flows.get(flow.flowId as string, t.context)).toEqual(exchanged);
		await expect(
			t.bridge.flows.exchange(flow.flowId as string, complete.data, t.context),
		).rejects.toThrow();
	});
	it("rejects app/browser/state/PKCE mismatch and cannot query another subject", async () => {
		const t = await setup();
		const { flow, completed, session } = await t.enroll();
		await expect(
			t.bridge.flows.get(flow.flowId as string, { session: { id: "another-browser" }, csrf: true }),
		).rejects.toThrow();
		const flow2 = await t.bridge.flows.begin(
			{
				kind: "signIn",
				operationId: "login",
				returnUri: `${APP}/callback`,
				presentation: "redirect",
			},
			t.context,
		);
		const challenge = await t.host(`/flows/${flow2.flowId}/challenge`, {});
		const result = await t.host(`/flows/${flow2.flowId}/complete`, {
			attemptId: challenge.data.attemptId,
			response: t.auth.assert((challenge.data.options as { challenge: string }).challenge),
		});
		const direct = (app: string, secret: string, body: unknown) =>
			t.fetcher(`${ORIGIN}/api/v1/approvals/v1/flows/${flow2.flowId}/exchange`, {
				method: "POST",
				headers: {
					"X-Vegakey-App-Id": app,
					Authorization: `Bearer ${secret}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify(body),
			});
		expect(
			(await direct("app", "server-secret", { ...result.data, verifier: "wrong" })).status,
		).toBe(400);
		expect(
			(
				await direct("other", "other-secret", {
					...result.data,
					browserSessionId: "browser-1",
					verifier: "wrong",
				})
			).status,
		).toBe(400);
		expect(
			(
				await direct("app", "server-secret", {
					...result.data,
					browserSessionId: "browser-2",
					verifier: "wrong",
				})
			).status,
		).toBe(400);
		await expect(
			t.bridge.flows.exchange(
				flow2.flowId as string,
				{ ...result.data, state: completed.data.state },
				t.context,
			),
		).rejects.toThrow();
		expect(
			(
				await direct("app", "server-secret", {
					...result.data,
					browserSessionId: "browser-1",
					verifier: "wrong",
				})
			).status,
		).toBe(400);
		const request = await t.bridge.requests.createMessage({
			subject: "different-subject",
			message: "hello",
			purpose: "terms",
			idempotencyKey: "other-subject",
		});
		await expect(
			t.bridge.requests.get({ requestId: request.id, subject: session.subject }),
		).rejects.toThrow();
		const actionFlow = await t.bridge.flows.begin(
			{
				kind: "signMessage",
				operationId: "wrong-subject",
				requestId: request.id,
				returnUri: `${APP}/callback`,
				presentation: "popup",
			},
			t.context,
		);
		expect((await t.host(`/flows/${actionFlow.flowId}`)).status).toBe(400);
	});
	it("recovers a committed remote exchange after its response is lost", async () => {
		const t = await setup();
		const { session } = await t.enroll();
		let lose = true;
		const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
			const response = await t.fetcher(input, init);
			if (String(input).endsWith("/exchange") && lose) {
				lose = false;
				throw new TypeError("connection lost after commit");
			}
			return response;
		}) as typeof fetch;
		const bridge = createVegakeyApprovalServer({
			appId: "app",
			credential: "server-secret",
			providerOrigin: ORIGIN,
			appOrigin: APP,
			store: t.bridgeStore,
			fetch: fetcher,
		});
		const flow = await bridge.flows.begin(
			{ kind: "signIn", operationId: "again", returnUri: `${APP}/callback`, presentation: "popup" },
			t.context,
		);
		const begun = await t.host(`/flows/${flow.flowId}/challenge`, {});
		const completion = await t.host(`/flows/${flow.flowId}/complete`, {
			attemptId: begun.data.attemptId,
			response: t.auth.assert((begun.data.options as { challenge: string }).challenge),
		});
		await expect(bridge.flows.exchange(flow.flowId, completion.data, t.context)).rejects.toThrow();
		const recovered = await bridge.flows.get(flow.flowId, t.context);
		expect(recovered.session).toMatchObject({ subject: session.subject });
		await expect(bridge.flows.exchange(flow.flowId, completion.data, t.context)).rejects.toThrow();
	});
	it.each(["before", "after"] as const)(
		"keeps logout durable and retryable when transport fails %s provider logout commit after a lost exchange response",
		async (failure) => {
			const t = await setup();
			let failLogout = true;
			const notified: unknown[] = [];
			const logoutBodies: Record<string, unknown>[] = [];
			const bridge = createVegakeyApprovalServer({
				appId: "app",
				credential: "server-secret",
				providerOrigin: ORIGIN,
				appOrigin: APP,
				store: t.bridgeStore,
				onSession: (session) => {
					notified.push(session);
				},
				fetch: (async (url, init) => {
					const logout = String(url).endsWith("/sign-out");
					if (logout) {
						logoutBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
						if (failLogout && failure === "before") throw new TypeError("logout offline");
					}
					const response = await t.fetcher(url, init);
					if (String(url).endsWith("/exchange")) throw new TypeError("exchange response lost");
					if (logout && failLogout) throw new TypeError("logout response lost");
					return response;
				}) as typeof fetch,
			});
			const flow = await bridge.flows.begin(
				{
					kind: "createAccount",
					operationId: "lost",
					returnUri: `${APP}/callback`,
					presentation: "popup",
				},
				t.context,
			);
			const begun = await t.host("/registration/options", { flowId: flow.flowId });
			const completed = await t.host("/registration/verify", {
				ceremonyId: begun.data.ceremonyId,
				response: t.auth.register((begun.data.options as { challenge: string }).challenge),
			});
			expect(completed.status).toBe(200);
			await expect(bridge.flows.exchange(flow.flowId, completed.data, t.context)).rejects.toThrow(
				"exchange response lost",
			);
			expect(
				await t.bridgeStore.transaction((state) => state.browsers["browser-1"]?.token),
			).toBeUndefined();
			const signOut = () =>
				bridge.handle(
					new Request(`${APP}/api/vegakey/sign-out`, {
						method: "POST",
						headers: {
							Origin: APP,
							"Content-Type": "application/json",
							"X-Vegakey-Requested-With": "vegakey-sdk",
						},
						body: "{}",
					}),
					t.context,
				);
			expect((await signOut()).status).toBe(500);
			expect(await t.bridgeStore.transaction((state) => state.browsers["browser-1"])).toEqual({
				generation: 2,
			});
			expect((await bridge.flows.get(flow.flowId, t.context)).session).toBeNull();
			expect(notified).toEqual([]);
			const providerSessions = () =>
				t.store.transaction((state) =>
					Object.entries(state.records)
						.filter(([key]) => key.startsWith("approval:session:"))
						.map(([, value]) => value as { active: boolean }),
				);
			expect((await providerSessions()).some((session) => session.active)).toBe(
				failure === "before",
			);
			failLogout = false;
			expect((await signOut()).status).toBe(200);
			expect(logoutBodies).toEqual([
				{ browserSessionId: "browser-1", browserGeneration: 2 },
				{ browserSessionId: "browser-1", browserGeneration: 3 },
			]);
			expect((await providerSessions()).every((session) => !session.active)).toBe(true);
			expect((await bridge.flows.get(flow.flowId, t.context)).session).toBeNull();
			expect(await t.bridgeStore.transaction((state) => state.browsers["browser-1"])).toEqual({
				generation: 3,
			});
			// Restarting with a fresh generation still works after either failure mode.
			const fresh = await t.bridge.flows.begin(
				{
					kind: "signIn",
					operationId: "fresh",
					returnUri: `${APP}/callback`,
					presentation: "popup",
				},
				t.context,
			);
			const challenge = await t.host(`/flows/${fresh.flowId}/challenge`, {});
			const complete = await t.host(`/flows/${fresh.flowId}/complete`, {
				attemptId: challenge.data.attemptId,
				response: t.auth.assert((challenge.data.options as { challenge: string }).challenge),
			});
			expect(complete.status).toBe(200);
			expect(
				(await t.bridge.flows.exchange(fresh.flowId, complete.data, t.context)).session,
			).toBeTruthy();
		},
	);
	it("enforces exact host origin, dedicated RP and application authentication", async () => {
		const t = await setup();
		expect(
			(
				await t.runtime.handle(
					new Request(`${ORIGIN}/api/v1/approvals/host/registration/options`, {
						method: "POST",
						headers: { Origin: APP, "Content-Type": "application/json" },
						body: "{}",
					}),
				)
			).status,
		).toBe(400);
		expect(
			(
				await t.runtime.handle(
					new Request(`${ORIGIN}/api/v1/approvals/v1/capabilities`, {
						method: "POST",
						headers: { "X-Vegakey-App-Id": "app", Authorization: "Bearer wrong" },
						body: "{}",
					}),
				)
			).status,
		).toBe(400);
		await expect(
			t.bridge.flows.begin(
				{
					kind: "signIn",
					operationId: "bad-return",
					returnUri: `${APP}/callback?evil=1`,
					presentation: "popup",
				},
				t.context,
			),
		).rejects.toThrow();
	});
	it("does not restore a signed-out session from an older recoverable flow", async () => {
		const t = await setup();
		const { flow } = await t.enroll();
		const signOut = await t.bridge.handle(
			new Request(`${APP}/api/vegakey/sign-out`, {
				method: "POST",
				headers: {
					Origin: APP,
					"Content-Type": "application/json",
					"X-Vegakey-Requested-With": "vegakey-sdk",
				},
				body: "{}",
			}),
			t.context,
		);
		expect(signOut.status).toBe(200);
		expect((await t.bridge.flows.get(flow.flowId, t.context)).session).toBeNull();
		const session = await t.bridge.handle(
			new Request(`${APP}/api/vegakey/session`, {
				headers: { "X-Vegakey-Requested-With": "vegakey-sdk" },
			}),
			t.context,
		);
		expect(await session.json()).toBeNull();
	});
	it("rejects ceremony and immutable request kinds that disagree with the flow", async () => {
		const t = await setup();
		const { session } = await t.enroll();
		const login = await t.bridge.flows.begin(
			{ kind: "signIn", operationId: "login", returnUri: `${APP}/callback`, presentation: "popup" },
			t.context,
		);
		expect((await t.host("/registration/options", { flowId: login.flowId })).status).toBe(400);
		const request = await t.bridge.requests.createMessage({
			subject: session.subject,
			message: "Exact bytes",
			purpose: "terms",
			idempotencyKey: "message",
		});
		const flow = await t.bridge.flows.begin(
			{
				kind: "createGrant",
				operationId: "wrong-kind",
				requestId: request.id,
				returnUri: `${APP}/callback`,
				presentation: "popup",
			},
			t.context,
		);
		expect((await t.host(`/flows/${flow.flowId}`)).status).toBe(400);
		expect((await t.host(`/flows/${flow.flowId}/challenge`, { decision: "approve" })).status).toBe(
			400,
		);
	});
	it("rolls back approval and one-time code together when the durable commit fails", async () => {
		let failFlowId: string | undefined;
		const t = await setup((state) => {
			if (
				failFlowId &&
				(state.records[`host:flow:${failFlowId}`] as { codeHash?: string } | undefined)?.codeHash
			) {
				failFlowId = undefined;
				throw new Error("simulated database failure");
			}
		});
		const { session } = await t.enroll();
		const request = await t.bridge.requests.createMessage({
			subject: session.subject,
			message: "Exact bytes",
			purpose: "terms",
			idempotencyKey: "message",
		});
		const flow = await t.bridge.flows.begin(
			{
				kind: "signMessage",
				operationId: "message",
				requestId: request.id,
				returnUri: `${APP}/callback`,
				presentation: "popup",
			},
			t.context,
		);
		const begun = await t.host(`/flows/${flow.flowId}/challenge`, { decision: "approve" });
		const response = t.auth.assert((begun.data.options as { challenge: string }).challenge);
		failFlowId = flow.flowId;
		expect(
			(
				await t.host(`/flows/${flow.flowId}/complete`, {
					attemptId: begun.data.attemptId,
					response,
				})
			).status,
		).toBe(400);
		expect(
			(await t.bridge.requests.get({ requestId: request.id, subject: session.subject })).status,
		).toBe("pending");
		const completion = await t.host(`/flows/${flow.flowId}/complete`, {
			attemptId: begun.data.attemptId,
			response,
		});
		expect(completion.status).toBe(200);
		const exchanges = await Promise.allSettled([
			t.bridge.flows.exchange(flow.flowId, completion.data, t.context),
			t.bridge.flows.exchange(flow.flowId, completion.data, t.context),
		]);
		expect(exchanges.filter((item) => item.status === "fulfilled")).toHaveLength(1);
		expect(exchanges.filter((item) => item.status === "rejected")).toHaveLength(1);
	});
	it("cancels an uncommitted assertion attempt so a fresh ceremony can start", async () => {
		const t = await setup();
		const { session } = await t.enroll();
		const request = await t.bridge.requests.createMessage({
			subject: session.subject,
			message: "Exact bytes",
			purpose: "terms",
			idempotencyKey: "message",
		});
		const flow = await t.bridge.flows.begin(
			{
				kind: "signMessage",
				operationId: "message",
				requestId: request.id,
				returnUri: `${APP}/callback`,
				presentation: "popup",
			},
			t.context,
		);
		const first = await t.host(`/flows/${flow.flowId}/challenge`, { decision: "approve" });
		expect((await t.host(`/flows/${flow.flowId}/cancel-attempt`, {})).status).toBe(200);
		const second = await t.host(`/flows/${flow.flowId}/challenge`, { decision: "approve" });
		expect(second.status).toBe(200);
		expect(second.data.attemptId).not.toBe(first.data.attemptId);
		expect(
			(
				await t.host(`/flows/${flow.flowId}/complete`, {
					attemptId: first.data.attemptId,
					response: t.auth.assert((first.data.options as { challenge: string }).challenge),
				})
			).status,
		).toBe(400);
	});
	it("cancels a standalone host sign-in without clearing another flow's ceremony", async () => {
		const t = await setup();
		await t.enroll();
		const flow = await t.bridge.flows.begin(
			{ kind: "signIn", operationId: "login", returnUri: `${APP}/callback`, presentation: "popup" },
			t.context,
		);
		const standalone = await t.host("/sign-in/options", {});
		expect(
			(await t.host(`/flows/${flow.flowId}/cancel-attempt`, { ceremonyId: "wrong" })).status,
		).toBe(400);
		expect(
			(
				await t.host(`/flows/${flow.flowId}/cancel-attempt`, {
					ceremonyId: standalone.data.ceremonyId,
				})
			).status,
		).toBe(200);
		expect((await t.host(`/flows/${flow.flowId}/challenge`, {})).status).toBe(200);
	});
	it("switches accounts only through fresh sign-in and invalidates the prior app session", async () => {
		const t = await setup();
		const first = await t.enroll();
		const other = authenticator();
		const flow = await t.bridge.flows.begin(
			{
				kind: "createAccount",
				operationId: "switch",
				returnUri: `${APP}/callback`,
				presentation: "popup",
			},
			t.context,
		);
		const begun = await t.host("/registration/options", { flowId: flow.flowId });
		const completion = await t.host("/registration/verify", {
			ceremonyId: begun.data.ceremonyId,
			response: other.register((begun.data.options as { challenge: string }).challenge),
		});
		expect(completion.status).toBe(200);
		const switched = await t.bridge.flows.exchange(flow.flowId, completion.data, t.context);
		expect((switched.session as VegakeyApprovalSession).subject).not.toBe(first.session.subject);
		expect((await t.bridge.flows.get(first.flow.flowId, t.context)).session).toBeNull();
	});
	it("keeps concurrent pre-token flows historical after account switch and logout", async () => {
		const t = await setup();
		const alice = await t.bridge.flows.begin(
			{
				kind: "createAccount",
				operationId: "alice",
				returnUri: `${APP}/callback`,
				presentation: "popup",
			},
			t.context,
		);
		const begunAlice = await t.host("/registration/options", { flowId: alice.flowId });
		const completeAlice = await t.host("/registration/verify", {
			ceremonyId: begunAlice.data.ceremonyId,
			response: t.auth.register((begunAlice.data.options as { challenge: string }).challenge),
		});
		expect(completeAlice.status).toBe(200);
		// Alice's completion has not reached the bridge; Bob also begins without a token.
		const bob = await t.bridge.flows.begin(
			{
				kind: "createAccount",
				operationId: "bob",
				returnUri: `${APP}/callback`,
				presentation: "popup",
			},
			t.context,
		);
		const other = authenticator();
		const begunBob = await t.host("/registration/options", { flowId: bob.flowId });
		const completeBob = await t.host("/registration/verify", {
			ceremonyId: begunBob.data.ceremonyId,
			response: other.register((begunBob.data.options as { challenge: string }).challenge),
		});
		expect(completeBob.status).toBe(200);
		const switched = await t.bridge.flows.exchange(bob.flowId, completeBob.data, t.context);
		expect(switched.session).toBeTruthy();
		const providerSessions = () =>
			t.store.transaction((state) =>
				Object.entries(state.records)
					.filter(([key]) => key.startsWith("approval:session:"))
					.map(([, value]) => value as { active: boolean }),
			);
		expect(await providerSessions()).toEqual([
			{ session: expect.any(Object), active: false },
			{ session: expect.any(Object), active: true },
		]);
		const current = () =>
			t.bridge
				.handle(
					new Request(`${APP}/api/vegakey/session`, {
						headers: { "X-Vegakey-Requested-With": "vegakey-sdk" },
					}),
					t.context,
				)
				.then((r) => r.json());
		expect(
			(await t.bridge.flows.exchange(alice.flowId, completeAlice.data, t.context)).session,
		).toBeNull();
		expect((await t.bridge.flows.get(alice.flowId, t.context)).session).toBeNull();
		expect(await current()).toEqual(switched.session);
		const active = await t.store.transaction((state) =>
			Object.entries(state.records).filter(([key]) => key.startsWith("host:app-session:")),
		);
		expect(active).toHaveLength(1);
		const signedOut = await t.bridge.handle(
			new Request(`${APP}/api/vegakey/sign-out`, {
				method: "POST",
				headers: {
					Origin: APP,
					"Content-Type": "application/json",
					"X-Vegakey-Requested-With": "vegakey-sdk",
				},
				body: "{}",
			}),
			t.context,
		);
		expect(signedOut.status).toBe(200);
		expect((await t.bridge.flows.get(alice.flowId, t.context)).session).toBeNull();
		expect((await t.bridge.flows.get(bob.flowId, t.context)).session).toBeNull();
		expect(await current()).toBeNull();
		expect((await providerSessions()).every((session) => !session.active)).toBe(true);
		expect(
			await t.store.transaction((state) =>
				Object.keys(state.records).filter((key) => key.startsWith("host:app-session:")),
			),
		).toEqual([]);
	});
	it("invalidates a committed pre-token session when logout precedes exchange", async () => {
		const t = await setup();
		const flow = await t.bridge.flows.begin(
			{
				kind: "createAccount",
				operationId: "pending",
				returnUri: `${APP}/callback`,
				presentation: "popup",
			},
			t.context,
		);
		const begun = await t.host("/registration/options", { flowId: flow.flowId });
		const completed = await t.host("/registration/verify", {
			ceremonyId: begun.data.ceremonyId,
			response: t.auth.register((begun.data.options as { challenge: string }).challenge),
		});
		expect(completed.status).toBe(200);
		const signedOut = await t.bridge.handle(
			new Request(`${APP}/api/vegakey/sign-out`, {
				method: "POST",
				headers: {
					Origin: APP,
					"Content-Type": "application/json",
					"X-Vegakey-Requested-With": "vegakey-sdk",
				},
				body: "{}",
			}),
			t.context,
		);
		expect(signedOut.status).toBe(200);
		expect(
			(await t.bridge.flows.exchange(flow.flowId, completed.data, t.context)).session,
		).toBeNull();
		expect((await t.bridge.flows.get(flow.flowId, t.context)).session).toBeNull();
	});
	it("rejects an older flow begin that reaches the provider after a newer browser generation", async () => {
		const t = await setup();
		let release!: () => void;
		let started!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const waiting = new Promise<void>((resolve) => {
			started = resolve;
		});
		const bridge = createVegakeyApprovalServer({
			appId: "app",
			credential: "server-secret",
			providerOrigin: ORIGIN,
			appOrigin: APP,
			store: t.bridgeStore,
			fetch: (async (url, init) => {
				if (String(url).endsWith("/flows")) {
					started();
					await gate;
				}
				return t.fetcher(url, init);
			}) as typeof fetch,
		});
		const old = bridge.flows.begin(
			{ kind: "signIn", operationId: "old", returnUri: `${APP}/callback`, presentation: "popup" },
			t.context,
		);
		await waiting;
		const current = await t.enroll();
		release();
		await expect(old).rejects.toMatchObject({ code: "INVALID_PROOF" });
		expect((await t.bridge.flows.get(current.flow.flowId, t.context)).session).toEqual(
			current.session,
		);
	});
	it("allows fresh sign-in after the browser owner's prior provider session expires", async () => {
		const t = await setup();
		const first = await t.enroll();
		await t.store.transaction((state) => {
			const record = state.records[`approval:session:${first.session.id}`] as { active: boolean };
			record.active = false;
		});
		const flow = await t.bridge.flows.begin(
			{ kind: "signIn", operationId: "fresh", returnUri: `${APP}/callback`, presentation: "popup" },
			t.context,
		);
		const begun = await t.host(`/flows/${flow.flowId}/challenge`, {});
		const complete = await t.host(`/flows/${flow.flowId}/complete`, {
			attemptId: begun.data.attemptId,
			response: t.auth.assert((begun.data.options as { challenge: string }).challenge),
		});
		expect(complete.status).toBe(200);
		const result = await t.bridge.flows.exchange(flow.flowId, complete.data, t.context);
		expect(result.session).toMatchObject({ subject: first.session.subject });
		expect((result.session as VegakeyApprovalSession).id).not.toBe(first.session.id);
	});
	it("validates callback recovery state and browser before requesting the provider result", async () => {
		const t = await setup();
		const { flow } = await t.enroll();
		let remoteCalls = 0;
		const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
			remoteCalls++;
			return t.fetcher(input, init);
		}) as typeof fetch;
		const bridge = createVegakeyApprovalServer({
			appId: "app",
			credential: "server-secret",
			providerOrigin: ORIGIN,
			appOrigin: APP,
			store: t.bridgeStore,
			fetch: fetcher,
		});
		const recover = (query: string, context = t.context) =>
			bridge.handle(
				new Request(`${APP}/api/vegakey/flows/${flow.flowId}${query}`, {
					headers: { "X-Vegakey-Requested-With": "vegakey-sdk" },
				}),
				context,
			);
		expect((await recover("")).status).toBe(403);
		expect((await recover("?state=wrong")).status).toBe(403);
		expect(
			(
				await recover(`?state=${encodeURIComponent(flow.state)}`, {
					session: { id: "another-browser" },
					csrf: true,
				})
			).status,
		).toBe(403);
		expect(remoteCalls).toBe(0);
		const recovered = await recover(`?state=${encodeURIComponent(flow.state)}`);
		expect(recovered.status).toBe(200);
		expect(remoteCalls).toBe(1);
		for (const state of [undefined, "wrong"]) {
			const response = await t.fetcher(
				`${ORIGIN}/api/v1/approvals/v1/flows/${flow.flowId}/result`,
				{
					method: "POST",
					headers: {
						"X-Vegakey-App-Id": "app",
						Authorization: "Bearer server-secret",
						"Content-Type": "application/json",
					},
					body: JSON.stringify({ browserSessionId: "browser-1", ...(state ? { state } : {}) }),
				},
			);
			expect(response.status).toBe(400);
		}
	});
});
