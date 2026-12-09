/** Application-server transport. Import only from @vegakey/sdk/server. */
import type {
	VegakeyApprovalAction,
	VegakeyApprovalAgent,
	VegakeyApprovalExpected,
	VegakeyApprovalPermit,
	VegakeyApprovalPolicy,
	VegakeyApprovalReceipt,
	VegakeyApprovalRequest,
} from "./approvals/protocol";
import type {
	VegakeyApprovalCreateBase,
	VegakeyApprovalRequestView,
	VegakeyAgentAuthorizationProof,
	VegakeyAgentAuthorizationExpected,
} from "./server";
export interface VegakeyApprovalBridgeSession {
	id: string;
}
export interface VegakeyApprovalBridgeContext {
	/** Resolve this from the application's authenticated first-party cookie, never JSON. */
	session: VegakeyApprovalBridgeSession;
	/** The application must validate its CSRF protection before setting this flag. */
	csrf: boolean;
}
export interface VegakeyApprovalBridgeState {
	/** Keep generation tombstones after logout; never recycle a browser ID's generation. */
	browsers: Record<
		string,
		{ token?: string; session?: unknown; generation?: number; flow?: string }
	>;
	flows: Record<
		string,
		{
			browser: string;
			verifier: string;
			state: string;
			/** Flows stored before generation ownership must be restarted to establish identity. */
			generation?: number;
			expiresAt: number;
			exchanged?: boolean;
			result?: unknown;
		}
	>;
}
export interface VegakeyApprovalBridgeStore {
	/** Must serialize all browser and flow state across processes and roll back on rejection. */
	transaction<T>(run: (state: VegakeyApprovalBridgeState) => T | Promise<T>): Promise<T>;
}
export interface VegakeyApprovalFlowNavigation {
	flowId: string;
	operationId: string;
	state: string;
	url: string;
}
export interface VegakeyApprovalServerOptions {
	appId: string;
	credential: string;
	providerOrigin: string;
	fetch?: typeof fetch;
	/** Required for the browser adapter. This is the registered application origin. */
	appOrigin?: string;
	/** Defaults to /api/vegakey. */
	basePath?: string;
	store?: VegakeyApprovalBridgeStore;
	/** Called after the verified subject is durably saved, while serializing browser ownership. Do not reenter the bridge/store from this callback. */
	onSession?: (session: unknown, context: VegakeyApprovalBridgeContext) => void | Promise<void>;
}

export class VegakeyApprovalTransportError extends Error {
	constructor(
		readonly code: string,
		readonly status = 400,
	) {
		super(code);
		this.name = "VegakeyApprovalTransportError";
	}
}
function token(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	return btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}
async function challenge(verifier: string): Promise<string> {
	const hash = new Uint8Array(
		await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
	);
	return btoa(String.fromCharCode(...hash))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}
function object(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new VegakeyApprovalTransportError("INVALID_REQUEST");
	return value as Record<string, unknown>;
}
function cleanResult(value: unknown): Record<string, unknown> {
	const data = object(value);
	return Object.fromEntries(Object.entries(data).filter(([key]) => key !== "sessionToken"));
}
function json(value: unknown, status = 200): Response {
	return Response.json(value, {
		status,
		headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
	});
}

function ownsBrowser(data: VegakeyApprovalBridgeState, flowId: string) {
	const flow = data.flows[flowId]!;
	const current = data.browsers[flow.browser];
	return !!current && current.generation === flow.generation && current.flow === flow.state;
}
function saveResult(
	data: VegakeyApprovalBridgeState,
	flowId: string,
	remoteResult: Record<string, unknown>,
) {
	const flow = data.flows[flowId]!;
	const result = cleanResult(remoteResult);
	if (ownsBrowser(data, flowId)) {
		const current = data.browsers[flow.browser]!;
		delete current.token;
		if (typeof remoteResult.sessionToken === "string") current.token = remoteResult.sessionToken;
		current.session = remoteResult.session ?? null;
	} else {
		// Historical receipts remain recoverable, but do not establish identity.
		result.session = null;
	}
	flow.result = result;
	flow.exchanged = true;
	return result;
}

/** Authenticated remote service client with an optional first-party browser bridge. */
export function createVegakeyApprovalServer(options: VegakeyApprovalServerOptions) {
	const provider = new URL(options.providerOrigin);
	if (
		provider.origin !== options.providerOrigin ||
		provider.protocol !== "https:" ||
		!options.appId ||
		!options.credential
	)
		throw new TypeError("An exact HTTPS provider origin and application credentials are required");
	const appOrigin = options.appOrigin;
	if (appOrigin && new URL(appOrigin).origin !== appOrigin)
		throw new TypeError("appOrigin must be an exact origin");
	const basePath = options.basePath ?? "/api/vegakey";
	if (!basePath.startsWith("/") || basePath.includes("?") || basePath.includes("#"))
		throw new TypeError("Invalid bridge basePath");
	async function remote<T = unknown>(path: string, body?: unknown, method = "POST"): Promise<T> {
		const response = await (options.fetch ?? fetch)(
			`${provider.origin}/api/v1/approvals/v1${path}`,
			{
				method,
				redirect: "error",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${options.credential}`,
					"X-Vegakey-App-Id": options.appId,
					...(appOrigin ? { "X-Vegakey-App-Origin": appOrigin } : {}),
				},
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
			},
		);
		const data: unknown = await response.json();
		if (!response.ok)
			throw new VegakeyApprovalTransportError(
				typeof object(data).code === "string" ? (object(data).code as string) : "OUTCOME_UNKNOWN",
				response.status,
			);
		return data as T;
	}
	function store(): VegakeyApprovalBridgeStore {
		if (!options.store) throw new VegakeyApprovalTransportError("BRIDGE_STORE_REQUIRED", 503);
		return options.store;
	}
	function browser(context: VegakeyApprovalBridgeContext): string {
		if (!context?.session?.id) throw new VegakeyApprovalTransportError("SESSION_EXPIRED", 401);
		return context.session.id;
	}
	async function begin(input: Record<string, unknown>, context: VegakeyApprovalBridgeContext) {
		const binding = browser(context);
		if (!appOrigin || !context.csrf)
			throw new VegakeyApprovalTransportError("ORIGIN_MISMATCH", 403);
		const verifier = token();
		const state = token();
		// Reserve ownership before I/O: a delayed begin response cannot supersede a
		// newer flow or a logout in another tab/process.
		const owner = await store().transaction((data) => {
			const previous = data.browsers[binding];
			const current = { ...previous, generation: (previous?.generation ?? 0) + 1, flow: state };
			data.browsers[binding] = current;
			return current;
		});
		const result = object(
			await remote("/flows", {
				...input,
				appId: options.appId,
				origin: appOrigin,
				browserSessionId: binding,
				browserGeneration: owner.generation,
				state,
				codeChallenge: await challenge(verifier),
				...(owner.token ? { sessionToken: owner.token } : {}),
			}),
		);
		if (typeof result.flowId !== "string")
			throw new VegakeyApprovalTransportError("INVALID_RESPONSE", 502);
		await store().transaction((data) => {
			data.flows[result.flowId as string] = {
				browser: binding,
				verifier,
				state,
				generation: owner.generation,
				// Covers the full flow lifetime plus 24 hours after a remote commit
				// whose response may be lost before the local transaction commits.
				expiresAt: Date.now() + 25 * 60 * 60_000,
			};
		});
		return { ...result, state } as unknown as VegakeyApprovalFlowNavigation;
	}
	async function notifySession(
		flowId: string,
		result: Record<string, unknown>,
		context: VegakeyApprovalBridgeContext,
	) {
		if (!result.session || !options.onSession) return;
		// The save has committed. Serialize the application callback with ownership
		// changes too, so a delayed callback cannot restore a superseded identity.
		await store().transaction(async (data) => {
			const flow = data.flows[flowId]!;
			if (
				ownsBrowser(data, flowId) &&
				JSON.stringify(data.browsers[flow.browser]?.session) === JSON.stringify(result.session)
			)
				await options.onSession!(result.session, context);
		});
	}
	async function exchange(
		flowId: string,
		input: Record<string, unknown>,
		context: VegakeyApprovalBridgeContext,
	) {
		const binding = browser(context);
		// Serialize redemption and local persistence. The result route recovers a remote
		// commit even if this application's database commit or network response is lost.
		const result = await store().transaction(async (data) => {
			const flow = data.flows[flowId];
			if (
				!flow ||
				flow.browser !== binding ||
				flow.expiresAt <= Date.now() ||
				input.state !== flow.state ||
				flow.exchanged
			)
				throw new VegakeyApprovalTransportError("INVALID_PROOF", 403);
			const remoteResult = object(
				await remote(`/flows/${encodeURIComponent(flowId)}/exchange`, {
					code: input.code,
					state: flow.state,
					verifier: flow.verifier,
					browserSessionId: binding,
				}),
			);
			return saveResult(data, flowId, remoteResult);
		});
		await notifySession(flowId, result, context);
		if (result.error)
			throw new VegakeyApprovalTransportError(String(object(result.error).code), 403);
		return result;
	}
	async function get(
		flowId: string,
		context: VegakeyApprovalBridgeContext,
		callbackState?: string,
	) {
		const binding = browser(context);
		const result = await store().transaction(async (data) => {
			const flow = data.flows[flowId];
			if (
				!flow ||
				flow.browser !== binding ||
				flow.expiresAt <= Date.now() ||
				(callbackState !== undefined && callbackState !== flow.state)
			)
				throw new VegakeyApprovalTransportError("INVALID_PROOF", 403);
			const remoteResult = object(
				await remote(`/flows/${encodeURIComponent(flowId)}/result`, {
					browserSessionId: binding,
					state: flow.state,
				}),
			);
			return saveResult(data, flowId, remoteResult);
		});
		await notifySession(flowId, result, context);
		if (result.error)
			throw new VegakeyApprovalTransportError(String(object(result.error).code), 403);
		return result;
	}
	async function authenticated(
		path: string,
		context: VegakeyApprovalBridgeContext,
		body: Record<string, unknown> = {},
	) {
		const binding = browser(context);
		const sessionToken = await store().transaction((data) => data.browsers[binding]?.token);
		if (!sessionToken) {
			if (path === "/session") return null;
			throw new VegakeyApprovalTransportError("SESSION_EXPIRED", 401);
		}
		return remote(path, { ...body, sessionToken, browserSessionId: binding });
	}
	return {
		requests: {
			createMessage: (input: VegakeyApprovalCreateBase & { message: string; purpose: string }) =>
				remote<VegakeyApprovalRequest>("/requests/message", input),
			createApproval: (input: VegakeyApprovalCreateBase & { action: VegakeyApprovalAction }) =>
				remote<VegakeyApprovalRequest>("/requests/action", input),
			createGrant: (
				input: VegakeyApprovalCreateBase & {
					agent: VegakeyApprovalAgent;
					policy: VegakeyApprovalPolicy;
					grantExpiresAt: number;
				},
			) => remote<VegakeyApprovalRequest>("/requests/grant", input),
			get: (input: { requestId: string; subject: string }) =>
				remote<VegakeyApprovalRequestView>("/requests/get", input),
			cancel: (input: { requestId: string; subject: string }) =>
				remote<VegakeyApprovalRequestView>("/requests/cancel", input),
		},
		messages: {
			verify: (input: { receipt: VegakeyApprovalReceipt; expected: VegakeyApprovalExpected }) =>
				remote("/messages/verify", input),
		},
		approvals: {
			verify: (input: { receipt: VegakeyApprovalReceipt; expected: VegakeyApprovalExpected }) =>
				remote("/approvals/verify", input),
			consume: (input: {
				requestId: string;
				receipt: VegakeyApprovalReceipt;
				expected: VegakeyApprovalExpected;
				idempotencyKey: string;
			}) => remote<VegakeyApprovalPermit>("/approvals/consume", input),
		},
		grants: {
			authorize: (
				proof: VegakeyAgentAuthorizationProof,
				expected: VegakeyAgentAuthorizationExpected,
			) => remote("/grants/authorize", { proof, expected }),
		},
		flows: { begin, exchange, get },
		async handle(request: Request, context: VegakeyApprovalBridgeContext): Promise<Response> {
			try {
				browser(context);
				const url = new URL(request.url);
				if (
					!appOrigin ||
					url.origin !== appOrigin ||
					(request.headers.get("Origin") && request.headers.get("Origin") !== appOrigin) ||
					request.headers.get("X-Vegakey-Requested-With") !== "vegakey-sdk"
				)
					throw new VegakeyApprovalTransportError("ORIGIN_MISMATCH", 403);
				if (
					request.method !== "GET" &&
					(!context.csrf || request.headers.get("Origin") !== appOrigin)
				)
					throw new VegakeyApprovalTransportError("ORIGIN_MISMATCH", 403);
				if (!url.pathname.startsWith(`${basePath}/`)) return json({ code: "NOT_FOUND" }, 404);
				const path = url.pathname.slice(basePath.length);
				const body = request.method === "POST" ? object(await request.json()) : {};
				if (path === "/flows" && request.method === "POST") return json(await begin(body, context));
				const flow = /^\/flows\/([^/]+)(?:\/(exchange|cancel))?$/.exec(path);
				if (flow) {
					const id = decodeURIComponent(flow[1]!);
					if (!flow[2] && request.method === "GET") {
						const callbackState = url.searchParams.get("state");
						if (!callbackState) throw new VegakeyApprovalTransportError("INVALID_PROOF", 403);
						return json(await get(id, context, callbackState));
					}
					if (flow[2] === "exchange" && request.method === "POST")
						return json(await exchange(id, body, context));
					if (flow[2] === "cancel" && request.method === "POST")
						return json(
							await remote(`/flows/${encodeURIComponent(id)}/cancel`, {
								browserSessionId: browser(context),
							}),
						);
				}
				if (path === "/session" && request.method === "GET")
					return json(await authenticated("/session", context));
				if (path === "/capabilities" && request.method === "GET")
					return json(await remote("/capabilities", {}));
				if (path === "/sign-out" && request.method === "POST") {
					const binding = browser(context);
					const previous = await store().transaction((data) => {
						const current = data.browsers[binding];
						const generation = (current?.generation ?? 0) + 1;
						data.browsers[binding] = { generation };
						return { token: current?.token, generation };
					});
					await remote("/sign-out", {
						browserSessionId: binding,
						browserGeneration: previous.generation,
						...(previous.token ? { sessionToken: previous.token } : {}),
					});
					return json(null);
				}
				if (path === "/grants" && request.method === "GET")
					return json(await authenticated("/grants/list", context));
				const revoke = /^\/grants\/([^/]+)\/revoke$/.exec(path);
				if (revoke && request.method === "POST")
					return json(
						await begin(
							{ ...body, kind: "revokeGrant", grantId: decodeURIComponent(revoke[1]!) },
							context,
						),
					);
				const getRequest = /^\/requests\/([^/]+)$/.exec(path);
				if (getRequest && request.method === "GET")
					return json(
						await authenticated("/requests/status", context, {
							requestId: decodeURIComponent(getRequest[1]!),
						}),
					);
				return json({ code: "NOT_FOUND" }, 404);
			} catch (error) {
				return json(
					{ code: error instanceof VegakeyApprovalTransportError ? error.code : "OUTCOME_UNKNOWN" },
					error instanceof VegakeyApprovalTransportError ? error.status : 500,
				);
			}
		},
	};
}
