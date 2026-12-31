import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
	generateAuthenticationOptions,
	generateRegistrationOptions,
	verifyAuthenticationResponse,
	verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { cose, decodeCredentialPublicKey } from "@simplewebauthn/server/helpers";
import { createVegakeyApprovalService } from "../../../sdk/src/server";
import {
	approvalAssert,
	encodeBase64Url,
	parseVegakeyJson,
	VegakeyApprovalError,
	type VegakeyApprovalSession,
	type VegakeyApprovalGrant,
	type WebAuthnAssertionJSON,
} from "../../../sdk/src/approvals/protocol";
import type { ApprovalTransactionStore } from "./store";

type ServiceOptions = Parameters<typeof createVegakeyApprovalService>[0];
type Service = ReturnType<typeof createVegakeyApprovalService>;
export interface VegakeyHostedApprovalState {
	records: Record<string, unknown>;
}
export interface VegakeyApprovalApplication {
	id: string;
	name: string;
	origins: string[];
	redirectUris: string[];
	/** Constant-time comparison is used. Prefer authenticateApp for rotated credentials. */
	secret?: string;
}
export interface VegakeyHostedApprovalRuntimeOptions {
	origin: string;
	/** Must equal the exact dedicated origin hostname. Parent-domain RPs are rejected. */
	rpId: string;
	store: ApprovalTransactionStore<VegakeyHostedApprovalState>;
	apps: VegakeyApprovalApplication[];
	service: Omit<ServiceOptions, "store" | "origin" | "rpId" | "apps">;
	authenticateApp?: (
		request: Request,
		app: Readonly<VegakeyApprovalApplication>,
	) => Promise<boolean>;
	/** Additional deployment-level rate limit (for example by trusted connection IP). */
	rateLimit?: (request: Request, operation: "app" | "host") => boolean | Promise<boolean>;
	limits?: {
		perAppPerMinute?: number;
		perHostPerMinute?: number;
		registrationsPerMinute?: number;
		hostGlobalPerMinute?: number;
	};
	now?: () => number;
}
interface HostSession {
	id: string;
	subject?: string;
	verifiedAt?: number;
	expiresAt: number;
	active?: string;
}
interface Credential {
	id: string;
	subject: string;
	publicKey: string;
	counter: number;
	bindingVersion: number;
}
interface Ceremony {
	id: string;
	host: string;
	subject?: string;
	challenge: string;
	kind: "registration" | "authentication";
	expiresAt: number;
	flowId?: string;
}
interface AppSession {
	token: string;
	browser: string;
	app: string;
	session: VegakeyApprovalSession;
}
interface BrowserOwner {
	generation: number;
	flow?: string;
	sessionToken?: string;
}
interface Flow {
	id: string;
	app: string;
	origin: string;
	returnUri: string;
	browser: string;
	generation?: number;
	state: string;
	codeChallenge: string;
	operationId: string;
	kind: string;
	presentation: "popup" | "redirect";
	requestId?: string;
	grantId?: string;
	sessionToken?: string;
	host?: string;
	attemptId?: string;
	expiresAt: number;
	codeHash?: string;
	codeExpiresAt?: number;
	redeemedAt?: number;
	resultExpiresAt?: number;
	result?: Record<string, unknown>;
	canceled?: boolean;
}
const COOKIE = "__Host-vegakey_approval";
const HOUR = 60 * 60_000;
function random(): string {
	return randomBytes(32).toString("base64url");
}
function hash(value: string): string {
	return createHash("sha256").update(value).digest("base64url");
}
function equal(a: string, b: string): boolean {
	const x = Buffer.from(hash(a));
	const y = Buffer.from(hash(b));
	return timingSafeEqual(x, y);
}
function object(value: unknown): Record<string, unknown> {
	approvalAssert(value && typeof value === "object" && !Array.isArray(value), "INVALID_REQUEST");
	return value as Record<string, unknown>;
}
function str(value: unknown): string {
	approvalAssert(
		typeof value === "string" && value.length > 0 && value.length < 4096,
		"INVALID_REQUEST",
	);
	return value;
}
function read<T>(state: VegakeyHostedApprovalState, key: string): T | undefined {
	return state.records[`host:${key}`] as T | undefined;
}
function put(state: VegakeyHostedApprovalState, key: string, value: unknown): void {
	state.records[`host:${key}`] = value;
}
function entries<T>(state: VegakeyHostedApprovalState, prefix: string): T[] {
	const found: T[] = [];
	for (const [key, value] of Object.entries(state.records)) {
		if (key.startsWith(`host:${prefix}`)) found.push(value as T);
	}
	return found;
}
function hostResponse(value: unknown, status = 200, cookie?: string) {
	return { value, status, cookie };
}
function response(value: unknown, status = 200, cookie?: string): Response {
	return Response.json(value, {
		status,
		headers: {
			"Cache-Control": "no-store",
			"Referrer-Policy": "no-referrer",
			"X-Content-Type-Options": "nosniff",
			"Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
			"X-Frame-Options": "DENY",
			...(cookie
				? {
						"Set-Cookie": `${COOKIE}=${cookie}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=3600`,
					}
				: {}),
		},
	});
}

async function flowRequest(api: Service, flow: Flow, session: VegakeyApprovalSession) {
	const view = await api.provider.ceremonies.getRequest({
		requestId: flow.requestId!,
		sessionId: session.id,
	});
	const expected =
		flow.kind === "signMessage" ? "message" : flow.kind === "createGrant" ? "grant" : "action";
	approvalAssert(
		view.request.kind === expected && view.request.requestingOrigin === flow.origin,
		"POLICY_DENIED",
	);
	if (flow.kind === "revokeGrant")
		approvalAssert(
			view.request.kind === "action" && view.request.action.type === "vegakey.grant.revoke",
			"POLICY_DENIED",
		);
	return view;
}

/** Framework-free, opt-in host and authenticated application API. No import-time I/O. */
export function createVegakeyHostedApprovalRuntime(options: VegakeyHostedApprovalRuntimeOptions) {
	const origin = new URL(options.origin);
	if (
		origin.origin !== options.origin ||
		origin.protocol !== "https:" ||
		options.rpId !== origin.hostname
	)
		throw new TypeError(
			"Approvals require an exact dedicated HTTPS origin and matching RP hostname",
		);
	const apps = new Map<string, VegakeyApprovalApplication>();
	const appOrigins = new Map<string, Set<string>>();
	const appRedirects = new Map<string, Set<string>>();
	const actionSchemas = new Map(
		options.service.schemas.map((schema) => [`${schema.type}@${schema.version}`, schema]),
	);
	const interactiveKinds = new Set([
		"signIn",
		"createAccount",
		"signMessage",
		"approveAction",
		"createGrant",
		"revokeGrant",
	]);
	const requestKinds = new Set(["signMessage", "approveAction", "createGrant"]);
	const sessionRoutes = new Set(["/session", "/sign-out", "/grants/list", "/requests/status"]);
	for (const input of options.apps) {
		if (
			!input.id ||
			apps.has(input.id) ||
			!input.name ||
			(!input.secret && !options.authenticateApp)
		)
			throw new TypeError("Each approval application needs unique registration and authentication");
		const app = structuredClone(input);
		const registeredOrigins = new Set(app.origins);
		for (const value of app.origins)
			if (new URL(value).origin !== value || new URL(value).protocol !== "https:")
				throw new TypeError("Exact HTTPS application origins are required");
		for (const value of app.redirectUris) {
			const url = new URL(value);
			if (!registeredOrigins.has(url.origin) || url.hash || url.username || url.password)
				throw new TypeError("Redirect URI must exactly belong to a registered origin");
		}
		apps.set(app.id, app);
		appOrigins.set(app.id, registeredOrigins);
		appRedirects.set(app.id, new Set(app.redirectUris));
	}
	const now = options.now ?? Date.now;
	const limits = {
		perAppPerMinute: 120,
		perHostPerMinute: 60,
		registrationsPerMinute: 100,
		hostGlobalPerMinute: 1000,
		...options.limits,
	};
	if (Object.values(limits).some((value) => !Number.isSafeInteger(value) || value <= 0))
		throw new TypeError("Approval rate limits must be positive integers");
	async function rateLimit(
		request: Request,
		operation: "app" | "host",
		appId?: string,
	): Promise<void> {
		approvalAssert(
			!options.rateLimit || (await options.rateLimit(request, operation)),
			"POLICY_DENIED",
		);
		await options.store.transaction((state) => {
			const buckets: [string, number][] =
				operation === "app"
					? [[`app:${appId}`, limits.perAppPerMinute]]
					: [
							["host-global", limits.hostGlobalPerMinute],
							[`host:${hash(request.headers.get("Cookie") ?? "new")}`, limits.perHostPerMinute],
							...(new URL(request.url).pathname.endsWith("/registration/options")
								? [["enrollment", limits.registrationsPerMinute] as [string, number]]
								: []),
						];
			for (const [key, maximum] of buckets) {
				const saved = read<{ start: number; count: number }>(state, `rate:${key}`);
				const bucket = !saved || now() - saved.start >= 60_000 ? { start: now(), count: 0 } : saved;
				approvalAssert(bucket.count < maximum, "POLICY_DENIED");
				bucket.count++;
				put(state, `rate:${key}`, bucket);
			}
		});
	}
	function service(state: VegakeyHostedApprovalState): Service {
		return createVegakeyApprovalService({
			...options.service,
			origin: options.origin,
			rpId: options.rpId,
			apps: [...apps.values()].map((app) => ({ id: app.id, origins: app.origins })),
			store: { transaction: async (work) => work(state) },
			now,
		});
	}
	function appSession(
		state: VegakeyHostedApprovalState,
		app: VegakeyApprovalApplication,
		body: Record<string, unknown>,
	): AppSession {
		const saved = read<AppSession>(state, `app-session:${hash(str(body.sessionToken))}`);
		approvalAssert(
			saved && saved.app === app.id && saved.browser === body.browserSessionId,
			"SESSION_EXPIRED",
		);
		return saved;
	}
	function hostSession(
		state: VegakeyHostedApprovalState,
		request: Request,
	): HostSession | undefined {
		const value = request.headers
			.get("Cookie")
			?.split(";")
			.map((part) => part.trim())
			.find((part) => part.startsWith(`${COOKIE}=`))
			?.slice(COOKIE.length + 1);
		if (!value || !/^[A-Za-z0-9_-]{43}$/.test(value)) return undefined;
		const host = read<HostSession>(state, `session:${hash(value)}`);
		return host && host.expiresAt > now() ? host : undefined;
	}
	function boundFlow(
		state: VegakeyHostedApprovalState,
		id: string,
		app?: VegakeyApprovalApplication,
		browser?: unknown,
	): Flow {
		const flow = read<Flow>(state, `flow:${id}`);
		approvalAssert(
			flow && (!app || flow.app === app.id) && (browser === undefined || flow.browser === browser),
			"INVALID_PROOF",
		);
		return flow;
	}
	function browserKey(app: string, browser: string) {
		return `browser:${hash(JSON.stringify([app, browser]))}`;
	}
	function ownsBrowser(state: VegakeyHostedApprovalState, flow: Flow) {
		const owner = read<BrowserOwner>(state, browserKey(flow.app, flow.browser));
		return owner
			? owner.generation === flow.generation && owner.flow === flow.id
			: flow.generation === undefined;
	}
	async function invalidateBrowserSessions(
		state: VegakeyHostedApprovalState,
		api: Service,
		app: string,
		browser: string,
		exceptToken?: string,
	) {
		for (const [key, value] of Object.entries(state.records)) {
			if (!key.startsWith("host:app-session:")) continue;
			const saved = value as AppSession;
			if (saved.app !== app || saved.browser !== browser || saved.token === exceptToken) continue;
			await api.provider.sessions.invalidate({ sessionId: saved.session.id });
			delete state.records[key];
		}
	}
	async function sessionForFlow(
		state: VegakeyHostedApprovalState,
		api: Service,
		flow: Flow,
		host: HostSession,
	): Promise<AppSession> {
		approvalAssert(host.subject && host.expiresAt > now(), "SESSION_EXPIRED");
		approvalAssert(ownsBrowser(state, flow), "INVALID_PROOF");
		const owner = read<BrowserOwner>(state, browserKey(flow.app, flow.browser));
		const currentToken = owner?.sessionToken ?? flow.sessionToken;
		let saved = currentToken
			? read<AppSession>(state, `app-session:${hash(currentToken)}`)
			: undefined;
		if (
			saved &&
			saved.session.subject !== host.subject &&
			(flow.kind === "signIn" || flow.kind === "createAccount")
		) {
			await api.provider.sessions.invalidate({ sessionId: saved.session.id });
			delete state.records[`host:app-session:${hash(saved.token)}`];
			delete flow.sessionToken;
			saved = undefined;
		}
		if (saved) {
			approvalAssert(
				saved.session.subject === host.subject &&
					saved.app === flow.app &&
					saved.browser === flow.browser,
				"INVALID_PROOF",
			);
			try {
				await api.provider.sessions.restore({ sessionId: saved.session.id });
			} catch (error) {
				if (
					!(error instanceof VegakeyApprovalError) ||
					error.code !== "SESSION_EXPIRED" ||
					(flow.kind !== "signIn" && flow.kind !== "createAccount")
				)
					throw error;
				await api.provider.sessions.invalidate({ sessionId: saved.session.id });
				delete state.records[`host:app-session:${hash(saved.token)}`];
				saved = undefined;
			}
		}
		if (!saved) {
			const session = await api.provider.sessions.create({
				subject: host.subject,
				audience: flow.app,
			});
			saved = { token: random(), app: flow.app, browser: flow.browser, session };
			put(state, `app-session:${hash(saved.token)}`, saved);
			flow.sessionToken = saved.token;
		}
		// Includes sessions from flows that began before the bridge had a token.
		await invalidateBrowserSessions(state, api, flow.app, flow.browser, saved.token);
		flow.sessionToken = saved.token;
		if (owner) owner.sessionToken = saved.token;
		return saved;
	}
	function finish(flow: Flow, host: HostSession, result: Record<string, unknown>) {
		approvalAssert(
			!flow.codeHash &&
				!flow.canceled &&
				flow.expiresAt > now() &&
				(!flow.host || flow.host === host.id),
			"INVALID_PROOF",
		);
		const code = random();
		flow.host = host.id;
		flow.codeHash = hash(code);
		flow.codeExpiresAt = Math.min(flow.expiresAt, now() + 60_000);
		flow.result = result;
		return {
			code,
			state: flow.state,
			flowId: flow.id,
			operationId: flow.operationId,
			returnUri: flow.returnUri,
			origin: flow.origin,
			presentation: flow.presentation,
		};
	}
	function assertFresh(flow: Flow): void {
		approvalAssert(!flow.canceled && !flow.codeHash && flow.expiresAt > now(), "REQUEST_EXPIRED");
	}
	async function currentResult(
		state: VegakeyHostedApprovalState,
		api: Service,
		flow: Flow,
	): Promise<Record<string, unknown>> {
		approvalAssert(flow.result, "NOT_FOUND");
		const { sessionToken, ...publicResult } = flow.result;
		if (!ownsBrowser(state, flow)) return { ...publicResult, session: null };
		const saved =
			typeof sessionToken === "string"
				? read<AppSession>(state, `app-session:${hash(sessionToken)}`)
				: undefined;
		if (!saved) return { ...publicResult, session: null };
		try {
			const session = await api.provider.sessions.restore({ sessionId: saved.session.id });
			return { ...publicResult, session, sessionToken };
		} catch (error) {
			if (!(error instanceof VegakeyApprovalError) || error.code !== "SESSION_EXPIRED") throw error;
			return { ...publicResult, session: null };
		}
	}
	async function authenticate(
		state: VegakeyHostedApprovalState,
		host: HostSession,
		ceremony: Ceremony,
		value: unknown,
	): Promise<void> {
		const assertion = object(value) as unknown as AuthenticationResponseJSON;
		const credential = read<Credential>(state, `credential:${assertion.id}`);
		approvalAssert(
			credential && (!ceremony.subject || credential.subject === ceremony.subject),
			"INVALID_PROOF",
		);
		const result = await verifyAuthenticationResponse({
			response: assertion,
			expectedChallenge: ceremony.challenge,
			expectedOrigin: options.origin,
			expectedRPID: options.rpId,
			requireUserVerification: true,
			credential: {
				id: credential.id,
				publicKey: new Uint8Array(Buffer.from(credential.publicKey, "base64url")),
				counter: credential.counter,
			},
		});
		approvalAssert(result.verified, "INVALID_PROOF");
		const client = object(
			JSON.parse(Buffer.from(assertion.response.clientDataJSON, "base64url").toString("utf8")),
		);
		approvalAssert(
			(client.crossOrigin === undefined || client.crossOrigin === false) &&
				client.topOrigin === undefined,
			"ORIGIN_MISMATCH",
		);
		credential.counter = result.authenticationInfo.newCounter;
		host.subject = credential.subject;
		host.verifiedAt = now();
		host.expiresAt = now() + HOUR;
		delete host.active;
	}
	async function appApi(
		state: VegakeyHostedApprovalState,
		api: Service,
		app: VegakeyApprovalApplication,
		path: string,
		body: Record<string, unknown>,
		authenticatedOrigin?: string,
	): Promise<unknown> {
		const callerOrigin = body.origin ?? authenticatedOrigin;
		if (callerOrigin !== undefined)
			approvalAssert(
				typeof callerOrigin === "string" && appOrigins.get(app.id)!.has(callerOrigin),
				"ORIGIN_MISMATCH",
			);
		const registeredOrigin =
			typeof callerOrigin === "string" && appOrigins.get(app.id)!.has(callerOrigin)
				? callerOrigin
				: app.origins[0];
		approvalAssert(registeredOrigin, "ORIGIN_MISMATCH");
		const client = api.forApp({ audience: app.id, origin: registeredOrigin });
		if (path === "/capabilities")
			return {
				messages: true,
				actionSchemas: options.service.schemas.map((schema) => `${schema.type}@${schema.version}`),
				grants: true,
				wallet: false,
			};
		if (path === "/requests/message")
			return client.requests.createMessage(
				body as unknown as Parameters<typeof client.requests.createMessage>[0],
			);
		if (path === "/requests/action")
			return client.requests.createApproval(
				body as unknown as Parameters<typeof client.requests.createApproval>[0],
			);
		if (path === "/requests/grant")
			return client.requests.createGrant(
				body as unknown as Parameters<typeof client.requests.createGrant>[0],
			);
		if (path === "/requests/get")
			return client.requests.get(body as unknown as Parameters<typeof client.requests.get>[0]);
		if (path === "/requests/cancel")
			return client.requests.cancel(
				body as unknown as Parameters<typeof client.requests.cancel>[0],
			);
		if (path === "/messages/verify")
			return client.messages.verify(
				body as unknown as Parameters<typeof client.messages.verify>[0],
			);
		if (path === "/approvals/verify")
			return client.approvals.verify(
				body as unknown as Parameters<typeof client.approvals.verify>[0],
			);
		if (path === "/approvals/consume")
			return client.approvals.consume(
				body as unknown as Parameters<typeof client.approvals.consume>[0],
			);
		if (path === "/grants/authorize")
			return client.grants.authorize(
				body.proof as Parameters<typeof client.grants.authorize>[0],
				body.expected as Parameters<typeof client.grants.authorize>[1],
			);
		if (path === "/flows") {
			approvalAssert(
				typeof body.origin === "string" &&
					appOrigins.get(app.id)!.has(body.origin) &&
					typeof body.returnUri === "string" &&
					appRedirects.get(app.id)!.has(body.returnUri) &&
					new URL(body.returnUri).origin === body.origin,
				"ORIGIN_MISMATCH",
			);
			const kind = str(body.kind);
			approvalAssert(interactiveKinds.has(kind), "UNSUPPORTED_CAPABILITY");
			approvalAssert(
				body.presentation === "popup" || body.presentation === "redirect",
				"INVALID_REQUEST",
			);
			const flow: Flow = {
				id: random(),
				app: app.id,
				origin: body.origin,
				returnUri: body.returnUri,
				browser: str(body.browserSessionId),
				state: str(body.state),
				codeChallenge: str(body.codeChallenge),
				operationId: str(body.operationId),
				kind,
				presentation: body.presentation,
				expiresAt: now() + 10 * 60_000,
			};
			const ownerKey = browserKey(app.id, flow.browser);
			const previous = read<BrowserOwner>(state, ownerKey);
			const generation = body.browserGeneration ?? (previous?.generation ?? 0) + 1;
			approvalAssert(
				Number.isSafeInteger(generation) && (generation as number) > (previous?.generation ?? 0),
				"INVALID_PROOF",
			);
			flow.generation = generation as number;
			put(state, ownerKey, { ...previous, generation, flow: flow.id });
			approvalAssert(
				/^[A-Za-z0-9_-]{43}$/.test(flow.codeChallenge) && /^[A-Za-z0-9_-]{43}$/.test(flow.state),
				"INVALID_REQUEST",
			);
			if (body.sessionToken) {
				try {
					const saved = appSession(state, app, body);
					await api.provider.sessions.restore({ sessionId: saved.session.id });
					flow.sessionToken = saved.token;
				} catch (error) {
					if (
						!(error instanceof VegakeyApprovalError) ||
						error.code !== "SESSION_EXPIRED" ||
						(kind !== "signIn" && kind !== "createAccount")
					)
						throw error;
				}
			}
			if (requestKinds.has(kind)) {
				flow.requestId = str(body.requestId);
				// A locator alone never grants request access. Bind the immutable request
				// later to the authenticated host subject and the app audience.
			}
			if (kind === "revokeGrant") {
				const saved = appSession(state, app, body);
				flow.grantId = str(body.grantId);
				const request = await client.requests.createRevoke({
					subject: saved.session.subject,
					grantId: flow.grantId,
					idempotencyKey: `revoke:${flow.operationId}`,
				});
				flow.requestId = request.id;
			}
			put(state, `flow:${flow.id}`, flow);
			return {
				flowId: flow.id,
				operationId: flow.operationId,
				state: flow.state,
				url: `${options.origin}/approve?flowId=${encodeURIComponent(flow.id)}`,
			};
		}
		const flowPath = /^\/flows\/([^/]+)\/(exchange|result|cancel)$/.exec(path);
		if (flowPath) {
			const flow = boundFlow(
				state,
				decodeURIComponent(flowPath[1]!),
				app,
				str(body.browserSessionId),
			);
			if (flowPath[2] === "cancel") {
				if (!flow.codeHash) {
					flow.canceled = true;
					if (flow.requestId && flow.sessionToken) {
						const saved = read<AppSession>(state, `app-session:${hash(flow.sessionToken)}`);
						if (saved)
							await client.requests.cancel({
								requestId: flow.requestId,
								subject: saved.session.subject,
							});
					}
				}
				return { status: flow.codeHash ? "committed" : "canceled" };
			}
			if (flowPath[2] === "result") {
				approvalAssert(equal(str(body.state), flow.state), "INVALID_PROOF");
				approvalAssert(
					flow.redeemedAt && flow.result && flow.resultExpiresAt! > now(),
					"NOT_FOUND",
				);
				return currentResult(state, api, flow);
			}
			approvalAssert(
				!flow.redeemedAt &&
					flow.result &&
					flow.codeHash &&
					flow.codeExpiresAt! > now() &&
					equal(hash(str(body.code)), flow.codeHash) &&
					equal(str(body.state), flow.state) &&
					equal(hash(str(body.verifier)), flow.codeChallenge),
				"INVALID_PROOF",
			);
			flow.redeemedAt = now();
			flow.resultExpiresAt = now() + 24 * HOUR;
			return currentResult(state, api, flow);
		}
		if (path === "/sign-out") {
			// The authenticated application owns this browser binding, even if no
			// exchange response (and therefore no bearer token) reached its bridge.
			const browser = str(body.browserSessionId);
			const key = browserKey(app.id, browser);
			const previous = read<BrowserOwner>(state, key);
			const generation = body.browserGeneration ?? (previous?.generation ?? 0) + 1;
			approvalAssert(
				Number.isSafeInteger(generation) && (generation as number) > 0,
				"INVALID_REQUEST",
			);
			if ((generation as number) <= (previous?.generation ?? 0)) return null;
			await invalidateBrowserSessions(state, api, app.id, browser);
			put(state, key, { generation });
			return null;
		}
		if (sessionRoutes.has(path)) {
			const saved = appSession(state, app, body);
			await api.provider.sessions.restore({ sessionId: saved.session.id });
			if (path === "/session") return saved.session;
			if (path === "/grants/list") return client.grants.list({ subject: saved.session.subject });
			return client.requests.get({
				requestId: str(body.requestId),
				subject: saved.session.subject,
			});
		}
		throw new VegakeyApprovalError("NOT_FOUND", "Route unavailable");
	}
	return {
		async handle(request: Request): Promise<Response> {
			try {
				const url = new URL(request.url);
				approvalAssert(url.origin === options.origin, "ORIGIN_MISMATCH");
				const path = url.pathname.replace(/^\/api\/v1\/approvals/, "");
				if (!path.startsWith("/v1/") && !path.startsWith("/host/"))
					return response({ code: "NOT_FOUND" }, 404);
				const body =
					request.method === "POST" ? object(parseVegakeyJson(await request.text(), 262_144)) : {};
				if (path.startsWith("/v1/")) {
					approvalAssert(request.method === "POST", "INVALID_REQUEST");
					const app = apps.get(request.headers.get("X-Vegakey-App-Id") ?? "");
					approvalAssert(app, "INVALID_PROOF");
					const authenticated = options.authenticateApp
						? await options.authenticateApp(request, app)
						: !!app.secret &&
							equal(request.headers.get("Authorization") ?? "", `Bearer ${app.secret}`);
					approvalAssert(authenticated, "INVALID_PROOF");
					// Browser callers cannot authenticate a server client via CORS.
					approvalAssert(!request.headers.has("Origin"), "ORIGIN_MISMATCH");
					if (/^\/v1\/requests\/(message|action|grant)$/.test(path) || path === "/v1/flows")
						await rateLimit(request, "app", app.id);
					return response(
						await options.store.transaction((state) =>
							appApi(
								state,
								service(state),
								app,
								path.slice(3),
								body,
								request.headers.get("X-Vegakey-App-Origin") ?? undefined,
							),
						),
					);
				}
				approvalAssert(request.method === "GET" || request.method === "POST", "INVALID_REQUEST");
				if (request.method === "POST")
					approvalAssert(
						request.headers.get("Origin") === options.origin &&
							request.headers.get("Content-Type")?.startsWith("application/json"),
						"ORIGIN_MISMATCH",
					);
				if (request.headers.has("Origin"))
					approvalAssert(request.headers.get("Origin") === options.origin, "ORIGIN_MISMATCH");
				if (request.method === "POST") await rateLimit(request, "host");
				const result = await options.store.transaction(async (state) => {
					const api = service(state);
					let host = hostSession(state, request);
					let cookie: string | undefined;
					if (path === "/host/account/grants" && request.method === "POST") {
						// The account cookie and caller-supplied IDs never select grant ownership.
						approvalAssert(Object.keys(body).length === 0 && !url.search, "INVALID_REQUEST");
						if (!host?.subject) return hostResponse({ state: "signed-out" });
						const checkedAt = now();
						// Read retained provider records, including apps no longer registered.
						// App SDK listing projects ended sessions as revoked; the portal keeps
						// original timestamps and reports session state separately instead.
						const subject = host.subject;
						const retained = Object.entries(state.records)
							.filter(
								([key, value]) =>
									key.startsWith("approval:grant:") &&
									(value as VegakeyApprovalGrant).subject === subject,
							)
							.map(([, value]) => value as VegakeyApprovalGrant);
						const grants = await Promise.all(
							retained.map(async (grant) => {
								let status =
									grant.revokedAt !== undefined
										? "revoked"
										: grant.expiresAt <= checkedAt
											? "expired"
											: "active";
								if (status === "active") {
									try {
										const session = await api.provider.sessions.restore({
											sessionId: grant.sessionId,
										});
										if (session.subject !== subject || session.audience !== grant.audience)
											status = "session-ended";
									} catch (error) {
										if (
											!(error instanceof VegakeyApprovalError) ||
											error.code !== "SESSION_EXPIRED"
										)
											throw error;
										status = "session-ended";
									}
								}
								return {
									...grant,
									status,
									app: { id: grant.audience, name: apps.get(grant.audience)?.name ?? null },
								};
							}),
						);
						grants.sort((a, b) => b.issuedAt - a.issuedAt || a.id.localeCompare(b.id));
						return hostResponse({
							state: "available",
							session: { subject: host.subject, expiresAt: host.expiresAt },
							checkedAt,
							grants,
						});
					}
					if (!host) {
						cookie = random();
						host = { id: random(), expiresAt: now() + HOUR };
						put(state, `session:${hash(cookie)}`, host);
					}
					const flowRoute =
						/^\/host\/flows\/([^/]+)(?:\/(challenge|complete|cancel-attempt))?$/.exec(path);
					if (flowRoute) {
						const flow = boundFlow(state, decodeURIComponent(flowRoute[1]!));
						const app = apps.get(flow.app)!;
						if (flowRoute[2] === "cancel-attempt" && request.method === "POST") {
							const active = host.active
								? read<Ceremony>(state, `ceremony:${host.active}`)
								: undefined;
							approvalAssert(
								flow.host === host.id ||
									(active &&
										active.id === body.ceremonyId &&
										(!active.flowId || active.flowId === flow.id)),
								"INVALID_PROOF",
							);
							if (active)
								approvalAssert(
									active.flowId === flow.id || (!active.flowId && active.id === body.ceremonyId),
									"INVALID_PROOF",
								);
							if (flow.attemptId && flow.sessionToken) {
								const saved = read<AppSession>(state, `app-session:${hash(flow.sessionToken)}`);
								approvalAssert(saved && saved.session.subject === host.subject, "SESSION_EXPIRED");
								await api.provider.ceremonies.cancel({
									attemptId: flow.attemptId,
									sessionId: saved.session.id,
								});
							}
							if (host.active) delete state.records[`host:ceremony:${host.active}`];
							delete host.active;
							delete flow.attemptId;
							return hostResponse(
								{ status: flow.codeHash ? "committed" : "canceled" },
								200,
								cookie,
							);
						}
						assertFresh(flow);
						if (!flowRoute[2] && request.method === "GET") {
							let requestView: unknown = null;
							if (flow.requestId && host.subject) {
								const saved = await sessionForFlow(state, api, flow, host);
								const view = await flowRequest(api, flow, saved.session);
								if (view.request.kind === "action") {
									const action = view.request.action;
									let description: string;
									if (action.type === "vegakey.grant.revoke")
										description = `Revoke access for grant ${action.parameters.grantId}.`;
									else {
										const schema = actionSchemas.get(`${action.type}@${action.schemaVersion}`);
										approvalAssert(schema, "UNSUPPORTED_CAPABILITY");
										description = schema.describe(action);
									}
									approvalAssert(
										typeof description === "string" && description.trim().length > 0,
										"UNSUPPORTED_CAPABILITY",
									);
									requestView = { ...view, description };
								} else requestView = view;
							}
							return hostResponse(
								{
									flowId: flow.id,
									operationId: flow.operationId,
									kind: flow.kind,
									app: { id: app.id, name: app.name, origin: flow.origin },
									request: requestView,
									session: host.subject ? { subject: host.subject } : null,
								},
								200,
								cookie,
							);
						}
						approvalAssert(request.method === "POST", "INVALID_REQUEST");
						if (flowRoute[2] === "challenge") {
							approvalAssert(
								!host.active ||
									!read<Ceremony>(state, `ceremony:${host.active}`) ||
									read<Ceremony>(state, `ceremony:${host.active}`)!.expiresAt <= now(),
								"CONFLICT",
							);
							if (!flow.requestId) {
								approvalAssert(flow.kind === "signIn", "POLICY_DENIED");
								const optionsJSON = await generateAuthenticationOptions({
									rpID: options.rpId,
									userVerification: "required",
								});
								const ceremony: Ceremony = {
									id: random(),
									host: host.id,
									challenge: optionsJSON.challenge,
									kind: "authentication",
									expiresAt: now() + 120_000,
									flowId: flow.id,
								};
								put(state, `ceremony:${ceremony.id}`, ceremony);
								host.active = ceremony.id;
								flow.host = host.id;
								return hostResponse({ attemptId: ceremony.id, options: optionsJSON }, 200, cookie);
							}
							approvalAssert(host.subject, "SESSION_EXPIRED");
							const saved = await sessionForFlow(state, api, flow, host);
							await flowRequest(api, flow, saved.session);
							if (body.decision === "deny") {
								await api.provider.ceremonies.deny({
									requestId: flow.requestId,
									sessionId: saved.session.id,
								});
								return hostResponse(
									finish(flow, host, {
										session: saved.session,
										sessionToken: saved.token,
										error: { code: "USER_DENIED" },
									}),
									200,
									cookie,
								);
							}
							approvalAssert(body.decision === "approve", "INVALID_REQUEST");
							const credential = entries<Credential>(state, "credential:").find(
								(item) =>
									item.subject === host.subject &&
									(!body.credentialId || item.id === body.credentialId),
							);
							approvalAssert(credential, "INVALID_PROOF");
							const attempt = await api.provider.ceremonies.begin({
								requestId: flow.requestId,
								sessionId: saved.session.id,
								credentialId: credential.id,
							});
							flow.host = host.id;
							flow.attemptId = attempt.id;
							// A host-wide lock serializes ceremonies across tabs, not only flows.
							host.active = attempt.id;
							put(state, `ceremony:${attempt.id}`, {
								id: attempt.id,
								host: host.id,
								challenge: attempt.challenge,
								kind: "authentication",
								expiresAt: attempt.expiresAt,
								flowId: flow.id,
								subject: host.subject,
							} satisfies Ceremony);
							return hostResponse({ attemptId: attempt.id, options: attempt.options }, 200, cookie);
						}
						if (flowRoute[2] === "complete") {
							const attemptId = str(body.attemptId);
							const ceremony = read<Ceremony>(state, `ceremony:${attemptId}`);
							approvalAssert(
								ceremony &&
									ceremony.flowId === flow.id &&
									ceremony.host === host.id &&
									ceremony.expiresAt > now() &&
									host.active === attemptId &&
									flow.host === host.id,
								"INVALID_PROOF",
							);
							if (!flow.requestId) await authenticate(state, host, ceremony, body.response);
							const saved = await sessionForFlow(state, api, flow, host);
							let committedResult: Record<string, unknown> = {
								session: saved.session,
								sessionToken: saved.token,
							};
							if (flow.requestId) {
								approvalAssert(flow.attemptId === attemptId, "INVALID_PROOF");
								const receipt = await api.provider.ceremonies.complete({
									attemptId,
									assertion: body.response as unknown as WebAuthnAssertionJSON,
								});
								const current = await flowRequest(api, flow, saved.session);
								committedResult = {
									...committedResult,
									receipt,
									...(current.grant ? { grant: current.grant } : {}),
								};
							}
							delete state.records[`host:ceremony:${attemptId}`];
							delete host.active;
							return hostResponse(finish(flow, host, committedResult), 200, cookie);
						}
					}
					const authRoute = /^\/host\/(registration|sign-in)\/(options|verify)$/.exec(path);
					if (authRoute && request.method === "POST") {
						if (authRoute[2] === "options") {
							approvalAssert(
								!host.active ||
									!read<Ceremony>(state, `ceremony:${host.active}`) ||
									read<Ceremony>(state, `ceremony:${host.active}`)!.expiresAt <= now(),
								"CONFLICT",
							);
							const registration = authRoute[1] === "registration";
							// Enrollment always creates a new stable subject. Adding a credential
							// to an existing subject is deliberately a separate future ceremony.
							const subject = registration ? random() : undefined;
							const optionsJSON = registration
								? await generateRegistrationOptions({
										rpName: "Vegakey",
										rpID: options.rpId,
										userName: `Account ${subject!.slice(0, 8)}`,
										userID: new TextEncoder().encode(subject),
										supportedAlgorithmIDs: [-7],
										attestationType: "none",
										authenticatorSelection: {
											residentKey: "required",
											userVerification: "required",
										},
									})
								: await generateAuthenticationOptions({
										rpID: options.rpId,
										userVerification: "required",
									});
							const ceremony: Ceremony = {
								id: random(),
								host: host.id,
								challenge: optionsJSON.challenge,
								kind: registration ? "registration" : "authentication",
								expiresAt: now() + 120_000,
								...(subject ? { subject } : {}),
								...(typeof body.flowId === "string" ? { flowId: body.flowId } : {}),
							};
							if (ceremony.flowId) {
								const flow = boundFlow(state, ceremony.flowId);
								assertFresh(flow);
								approvalAssert(
									!flow.requestId && flow.kind === (registration ? "createAccount" : "signIn"),
									"INVALID_REQUEST",
								);
							}
							put(state, `ceremony:${ceremony.id}`, ceremony);
							host.active = ceremony.id;
							return hostResponse({ ceremonyId: ceremony.id, options: optionsJSON }, 200, cookie);
						}
						const ceremony = read<Ceremony>(state, `ceremony:${str(body.ceremonyId)}`);
						approvalAssert(
							ceremony &&
								ceremony.host === host.id &&
								ceremony.expiresAt > now() &&
								host.active === ceremony.id &&
								ceremony.kind ===
									(authRoute[1] === "registration" ? "registration" : "authentication"),
							"INVALID_PROOF",
						);
						if (ceremony.kind === "registration") {
							const assertion = object(body.response) as unknown as RegistrationResponseJSON;
							const verified = await verifyRegistrationResponse({
								response: assertion,
								expectedChallenge: ceremony.challenge,
								expectedOrigin: options.origin,
								expectedRPID: options.rpId,
								requireUserVerification: true,
								requireUserPresence: true,
								supportedAlgorithmIDs: [-7],
							});
							approvalAssert(verified.verified && verified.registrationInfo, "INVALID_PROOF");
							const client = object(
								JSON.parse(
									Buffer.from(assertion.response.clientDataJSON, "base64url").toString("utf8"),
								),
							);
							approvalAssert(
								(client.crossOrigin === undefined || client.crossOrigin === false) &&
									client.topOrigin === undefined,
								"ORIGIN_MISMATCH",
							);
							const credential = verified.registrationInfo.credential;
							approvalAssert(!read(state, `credential:${credential.id}`), "CONFLICT");
							const key = decodeCredentialPublicKey(credential.publicKey);
							approvalAssert(
								cose.isCOSEPublicKeyEC2(key) &&
									key.get(cose.COSEKEYS.alg) === -7 &&
									key.get(cose.COSEKEYS.crv) === 1,
								"INVALID_PROOF",
							);
							const x = key.get(cose.COSEKEYS.x);
							const y = key.get(cose.COSEKEYS.y);
							approvalAssert(x && y && x.length === 32 && y.length === 32, "INVALID_PROOF");
							await api.provider.credentials.register({
								id: credential.id,
								subject: ceremony.subject!,
								publicKey: {
									kty: "EC",
									crv: "P-256",
									x: encodeBase64Url(x),
									y: encodeBase64Url(y),
								},
								bindingVersion: 1,
							});
							put(state, `credential:${credential.id}`, {
								id: credential.id,
								subject: ceremony.subject!,
								publicKey: Buffer.from(credential.publicKey).toString("base64url"),
								counter: credential.counter,
								bindingVersion: 1,
							} satisfies Credential);
							host.subject = ceremony.subject!;
							host.verifiedAt = now();
							host.expiresAt = now() + HOUR;
							delete host.active;
							put(state, `audit:${random()}`, {
								event: "account.enrolled",
								subject: host.subject,
								credentialId: credential.id,
								at: now(),
							});
						} else await authenticate(state, host, ceremony, body.response);
						delete state.records[`host:ceremony:${ceremony.id}`];
						if (ceremony.flowId) {
							const flow = boundFlow(state, ceremony.flowId);
							const saved = await sessionForFlow(state, api, flow, host);
							return hostResponse(
								finish(flow, host, { session: saved.session, sessionToken: saved.token }),
								200,
								cookie,
							);
						}
						return hostResponse({ session: { subject: host.subject } }, 200, cookie);
					}
					return hostResponse({ code: "NOT_FOUND" }, 404, cookie);
				});
				return response(result.value, result.status, result.cookie);
			} catch (error) {
				return response(
					{ code: error instanceof VegakeyApprovalError ? error.code : "INVALID_PROOF" },
					error instanceof VegakeyApprovalError && error.code === "NOT_FOUND" ? 404 : 400,
				);
			}
		},
	};
}
