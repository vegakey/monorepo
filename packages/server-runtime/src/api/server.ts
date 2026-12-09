import { VEGAKEY_TOKEN_DECLARATIONS } from "@vegakey/design-system";
import { cors } from "@elysiajs/cors";
import { Elysia } from "elysia";

import type { VegakeyAuth } from "./auth/auth";
import { InvalidAuthSessionExpiryError, liveAuthSession } from "./auth/session";
import type { DevelopmentEmailOutbox } from "./auth/email";
import { renderSignInPage, renderConsentPage } from "./auth/html";
import { isPublicDevicePath, validPublicDeviceOrigin } from "./auth/account-wallet-device";

export type {
	AccountPasskeyRevocation,
	AccountPasskeyRevocationBinding,
	AccountPasskeyRevocationIntent,
	AccountPasskeyTarget,
} from "./auth/passkey-removal";

export interface ApiServerDependencies {
	readonly apiOrigin: string;
	readonly accountOrigin?: string | undefined;
	readonly auth?: VegakeyAuth | undefined;
	readonly authEmailOutbox?: DevelopmentEmailOutbox | undefined;
	readonly exposeDevelopmentEmailOutbox?: boolean | undefined;
	readonly allowedHosts?: readonly string[] | undefined;
	readonly allowedOrigins?: readonly string[] | undefined;
	readonly readiness?: (() => Promise<void>) | undefined;
	/** Optional passkey approval runtime. Email identity never supplies approval authority. */
	readonly approvals?: { handle(request: Request): Promise<Response> } | undefined;
}

class AccountApiError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly status = 400,
		readonly details?: unknown,
	) {
		super(message);
	}
}
class AccountNotFoundError extends AccountApiError {
	constructor(resource: string, _id: string) {
		super("not_found", `${resource} not found.`, 404);
	}
}

/** Email identity, OAuth and optional isolated approvals. Email cookies establish no wallet authority. */
export function createApiServer(dependencies: ApiServerDependencies) {
	const allowedHosts = new Set(
		(dependencies.allowedHosts ?? [new URL(dependencies.apiOrigin).host]).map((host) =>
			host.toLowerCase(),
		),
	);
	const allowedOrigins = new Set(
		(dependencies.allowedOrigins ?? [dependencies.apiOrigin]).map(
			(origin) => new URL(origin).origin,
		),
	);
	const accountVerificationCooldowns = new Map<string, number>();
	const oauthClientRegistrationLimits = new Map<string, { count: number; resetAt: number }>();
	const app = new Elysia({ name: "vegakey-account-api" })
		.onRequest(async ({ request, set }) => {
			const url = new URL(request.url);
			if (!publicDeviceRoute(url.pathname) || !["POST", "OPTIONS"].includes(request.method)) {
				set.headers["access-control-allow-credentials"] = "true";
				return;
			}
			const host = (request.headers.get("host") ?? url.host).toLowerCase();
			if (!allowedHosts.has(host))
				return requestSourceError("host_not_allowed", "The request Host is not allowed.", 421);
			const origin = request.headers.get("origin");
			if (origin && !validPublicDeviceOrigin(origin))
				return requestSourceError("origin_not_allowed", "The request Origin is invalid.", 403);
			// These four endpoints have no ambient identity. Never extend the RP's
			// credentialed CORS allowlist with a third-party requesting application.
			const headers = new Headers(request.headers);
			headers.delete("cookie");
			headers.delete("authorization");
			const result =
				request.method === "OPTIONS"
					? new Response(null, { status: 204 })
					: await forwardAccountWallet(dependencies, new Request(request, { headers }));
			result.headers.delete("access-control-allow-credentials");
			result.headers.set("cache-control", "no-store");
			result.headers.set("access-control-allow-origin", origin ?? "*");
			result.headers.set("access-control-allow-methods", "POST, OPTIONS");
			result.headers.set("access-control-allow-headers", "content-type");
			result.headers.set("access-control-expose-headers", "retry-after");
			result.headers.set("vary", "Origin");
			return result;
		})
		.use(
			cors({
				credentials: false,
				methods: ["GET", "POST", "OPTIONS"],
				origin: [...allowedOrigins],
			}),
		)
		.onRequest(({ request, set }) => {
			set.headers["cache-control"] = "no-store";
			set.headers["x-content-type-options"] = "nosniff";
			return validateRequestSource(request, allowedHosts, allowedOrigins);
		})
		.onError(({ code, error, set }) => {
			if (error instanceof InvalidAuthSessionExpiryError) {
				set.status = 503;
				return { error: { code: "auth_unavailable", message: error.message } };
			}
			if (error instanceof AccountApiError) {
				set.status = error.status;
				return {
					error: {
						code: error.code,
						message: error.message,
						...(error.details === undefined ? {} : { details: error.details }),
					},
				};
			}
			if (code === "NOT_FOUND") {
				set.status = 404;
				return { error: { code: "not_found", message: "Resource not found." } };
			}
			set.status = 500;
			return {
				error: {
					code: "internal_error",
					message: "The account service could not complete this request.",
				},
			};
		})
		.get("/health/live", () => ({ status: "ok" }))
		.all("/api/v1/approvals/*", ({ request }) => {
			if (dependencies.approvals) {
				// The account host proxies these routes to this API. Reconstruct only the
				// explicitly configured public origin, never an untrusted forwarded header.
				const source = new URL(request.url);
				const target = new URL(
					`${source.pathname}${source.search}`,
					dependencies.accountOrigin ?? dependencies.apiOrigin,
				);
				return dependencies.approvals.handle(new Request(target, request));
			}
			return Response.json(
				{ code: "UNSUPPORTED_CAPABILITY", message: "Passkey approvals are not configured." },
				{ status: 503, headers: { "cache-control": "no-store" } },
			);
		})
		.get("/health/ready", async ({ set }) => {
			try {
				await dependencies.readiness?.();
				return { status: "ok" };
			} catch {
				set.status = 503;
				return { status: "unavailable" };
			}
		})
		.get(
			"/assets/vegakey-design-system.css",
			() =>
				new Response(`:root {\n${VEGAKEY_TOKEN_DECLARATIONS}\n}`, {
					headers: {
						"content-type": "text/css; charset=utf-8",
						"cache-control": "public, max-age=3600",
					},
				}),
		)
		.post("/api/v1/account/start", async ({ request }) => {
			const auth = requireConfiguredAuth(dependencies);
			if (!auth.lookupEmailAccount) {
				throw new AccountApiError(
					"auth_unavailable",
					"Sign-in is temporarily unavailable. Try again later.",
					503,
				);
			}
			const body = await accountJson(request);
			const email = normalizedAccountEmail(body.email);
			if (body.method !== undefined && body.method !== "email-code") {
				throw new AccountApiError("invalid_sign_in_method", "Sign-in method is invalid.");
			}
			const account = await auth.lookupEmailAccount(email);
			if (body.method !== "email-code" && account.hasPassword) return { next: "password" as const };
			const now = Date.now();
			const nextSendAt = accountVerificationCooldowns.get(email) ?? 0;
			if (nextSendAt > now) {
				throw new AccountApiError(
					"verification_resend_cooldown",
					"Wait 30 seconds before requesting another verification code.",
					429,
					{ retryAfterSeconds: Math.ceil((nextSendAt - now) / 1_000) },
				);
			}

			const response = await forwardAuthJson(
				auth,
				dependencies.apiOrigin,
				request,
				"/api/auth/email-otp/send-verification-otp",
				{ email, type: "sign-in" },
			);
			if (!response.ok)
				return accountForwardedError(
					response,
					"We couldn’t confirm the verification email was sent. Wait 30 seconds before requesting another code.",
				);
			accountVerificationCooldowns.set(email, now + 30_000);
			return { next: "verification" as const };
		})
		.post("/api/v1/account/verify", async ({ request }) => {
			const auth = requireConfiguredAuth(dependencies);
			const body = await accountJson(request);
			const email = normalizedAccountEmail(body.email);
			const otp = typeof body.otp === "string" ? body.otp.trim() : "";
			if (!/^\d{6}$/.test(otp)) {
				throw new AccountApiError("invalid_verification_code", "Enter the six-digit code.", 400);
			}
			const response = await forwardAuthJson(
				auth,
				dependencies.apiOrigin,
				request,
				"/api/auth/sign-in/email-otp",
				{ email, name: email.split("@")[0] || "Vegakey user", otp },
			);
			return response.ok
				? response
				: accountForwardedError(response, "That verification code was not accepted.");
		})
		.post("/api/v1/account/email/start", async ({ request }) =>
			forwardAuthJson(
				requireConfiguredAuth(dependencies),
				dependencies.apiOrigin,
				request,
				"/api/auth/email-link/start",
				await accountJson(request),
			),
		)
		.post("/api/v1/account/email/verify", async ({ request }) =>
			forwardAuthJson(
				requireConfiguredAuth(dependencies),
				dependencies.apiOrigin,
				request,
				"/api/auth/email-link/verify",
				await accountJson(request),
			),
		)
		.post("/api/v1/account/password", async ({ request }) => {
			const auth = requireConfiguredAuth(dependencies);
			const body = await accountJson(request);
			const email = normalizedAccountEmail(body.email);
			const password = typeof body.password === "string" ? body.password : "";
			const mode = body.mode;
			if (password.length < 8 || password.length > 128) {
				throw new AccountApiError(
					"invalid_password",
					"Password must contain between 8 and 128 characters.",
					400,
				);
			}
			if (mode === "sign-in") {
				const response = await forwardAuthJson(
					auth,
					dependencies.apiOrigin,
					request,
					"/api/auth/sign-in/email",
					{ email, password },
				);
				return response.ok
					? response
					: accountForwardedError(response, "Email or password was not accepted.");
			}
			if (mode !== "create") {
				throw new AccountApiError("invalid_password_mode", "Password mode is invalid.", 400);
			}
			const session = liveAuthSession(
				await auth.api.getSession({
					headers: accountSessionHeaders(request.headers),
				}),
			);
			if (!session || !session.user.emailVerified || session.user.email?.toLowerCase() !== email) {
				throw new AccountApiError(
					"verification_required",
					"Verify this email before creating its password.",
					401,
				);
			}
			try {
				if (!auth.api.setPassword) throw new Error("setPassword is unavailable");
				await auth.api.setPassword({
					body: { newPassword: password },
					headers: accountSessionHeaders(request.headers),
				});
			} catch {
				throw new AccountApiError(
					"password_not_saved",
					"Failed to save your password. Try again later.",
					503,
				);
			}
			return { status: true };
		})
		.get("/api/v1/account/passkey/signup-options", ({ request }) =>
			forwardAuthGet(
				requireConfiguredAuth(dependencies),
				dependencies.apiOrigin,
				request,
				`/api/auth/passkey/signup-options${passkeyOptionsQuery(request)}`,
			),
		)
		.post("/api/v1/account/passkey/signup-verify", async ({ request }) =>
			forwardAuthJson(
				requireConfiguredAuth(dependencies),
				dependencies.apiOrigin,
				request,
				"/api/auth/passkey/signup-verify",
				await accountJson(request),
			),
		)
		.get("/api/v1/account/passkey/registration-options", ({ request }) =>
			forwardAuthGet(
				requireConfiguredAuth(dependencies),
				dependencies.apiOrigin,
				request,
				`/api/auth/passkey/generate-register-options${passkeyOptionsQuery(request)}`,
			),
		)
		.post("/api/v1/account/passkey/registration-verify", async ({ request }) => {
			const response = await forwardAuthJson(
				requireConfiguredAuth(dependencies),
				dependencies.apiOrigin,
				request,
				"/api/auth/passkey/verify-registration",
				await accountJson(request),
			);
			if (!response.ok) return response;
			const registered = (await response.json().catch(() => null)) as Record<
				string,
				unknown
			> | null;
			if (
				!registered ||
				typeof registered.id !== "string" ||
				typeof registered.userId !== "string" ||
				typeof registered.credentialID !== "string"
			) {
				return accountForwardedError(response, "Passkey creation could not be confirmed.");
			}
			const headers = new Headers(response.headers);
			headers.delete("content-length");
			headers.set("cache-control", "no-store");
			return Response.json(
				{
					verified: true,
					passkeyId: registered.id,
					credentialId: registered.credentialID,
					algorithm: registered.algorithm,
				},
				{ headers },
			);
		})
		.get("/api/v1/account/passkey/authentication-options", ({ request }) =>
			forwardAuthGet(
				requireConfiguredAuth(dependencies),
				dependencies.apiOrigin,
				request,
				"/api/auth/passkey/generate-authenticate-options",
			),
		)
		.post("/api/v1/account/passkey/authentication-verify", async ({ request }) => {
			const response = await forwardAuthJson(
				requireConfiguredAuth(dependencies),
				dependencies.apiOrigin,
				request,
				"/api/auth/passkey/verify-authentication",
				await accountJson(request),
			);
			if (!response.ok) return response;
			const authenticated = (await response.json()) as {
				session?: { userId?: string };
				user?: { id?: string; emailVerified?: boolean };
			};
			if (!authenticated.user?.id || authenticated.session?.userId !== authenticated.user.id) {
				return accountForwardedError(response, "Passkey sign-in could not be confirmed.");
			}
			const headers = new Headers(response.headers);
			headers.delete("content-length");
			headers.set("cache-control", "no-store");
			return Response.json({ verified: true }, { headers });
		})
		.all("/api/v1/account/wallet", ({ request }) => forwardAccountWallet(dependencies, request))
		.all("/api/v1/account/wallet/*", ({ request }) => forwardAccountWallet(dependencies, request))
		.get("/api/v1/account/passkeys", ({ request }) =>
			forwardAuthGet(
				requireConfiguredAuth(dependencies),
				dependencies.apiOrigin,
				request,
				"/api/auth/passkey/list-user-passkeys",
			),
		)
		.post("/api/v1/account/passkey/verification-options", async ({ request }) =>
			forwardAuthJson(
				requireConfiguredAuth(dependencies),
				dependencies.apiOrigin,
				request,
				"/api/auth/passkey/verification-options",
				await accountJson(request),
			),
		)
		.post("/api/v1/account/passkey/verification-verify", async ({ request }) =>
			forwardAuthJson(
				requireConfiguredAuth(dependencies),
				dependencies.apiOrigin,
				request,
				"/api/auth/passkey/verification-verify",
				await accountJson(request),
			),
		)
		.post("/api/v1/account/passkey/removal-options", async ({ request }) =>
			forwardAuthJson(
				requireConfiguredAuth(dependencies),
				dependencies.apiOrigin,
				request,
				"/api/auth/passkey/removal-options",
				await accountJson(request),
			),
		)
		.post("/api/v1/account/passkey/remove", async ({ request }) =>
			forwardAuthJson(
				requireConfiguredAuth(dependencies),
				dependencies.apiOrigin,
				request,
				"/api/auth/passkey/delete-passkey",
				await accountJson(request),
			),
		)
		.get("/api/v1/account/session", async ({ request }) => {
			const auth = requireConfiguredAuth(dependencies);
			const session = liveAuthSession(
				await auth.api.getSession({
					headers: accountSessionHeaders(request.headers),
				}),
			);
			return Response.json(
				{
					user: session
						? {
								id: session.user.id,
								email: session.user.email,
								emailVerified: session.user.emailVerified,
								name: session.user.name,
							}
						: null,
					expiresAt: session?.session.expiresAt?.getTime() ?? null,
				},
				{ headers: { "cache-control": "no-store" } },
			);
		})
		.post("/api/v1/account/sign-out", async ({ request }) => {
			const auth = requireConfiguredAuth(dependencies);
			const response = await forwardAuthJson(
				auth,
				dependencies.apiOrigin,
				request,
				"/api/auth/sign-out",
				{},
			);
			if (!response.ok) {
				return accountForwardedError(response, "The Vegakey account could not be signed out.");
			}
			const signedOut = (await response.json().catch(() => null)) as {
				success?: boolean;
				status?: boolean;
			} | null;
			if (signedOut?.success !== true && signedOut?.status !== true) {
				return accountForwardedError(response, "The Vegakey account could not be signed out.");
			}
			const headers = new Headers(response.headers);
			headers.delete("content-length");
			headers.set("cache-control", "no-store");
			return Response.json({ status: true }, { headers });
		})
		.get("/api/v1/account/oauth-client", async ({ query }) => {
			const auth = requireConfiguredAuth(dependencies);
			const clientId = asString(query.client_id, "client_id");
			if (!auth.lookupOAuthClient) {
				throw new AccountApiError("auth_unavailable", "OAuth client lookup is unavailable.", 503);
			}
			const client = await auth.lookupOAuthClient(clientId);
			if (!client) throw new AccountNotFoundError("OAuth client", clientId);
			return client;
		})
		.get("/api/v1/account/dev/otp", ({ query }) => {
			if (!dependencies.authEmailOutbox || !dependencies.exposeDevelopmentEmailOutbox) {
				throw new AccountNotFoundError("Development email outbox", "disabled");
			}
			const message = dependencies.authEmailOutbox.get(asString(query.email, "email"));
			if (!message) throw new AccountNotFoundError("Verification email", "missing");
			return { email: message.email, otp: message.otp, type: message.type };
		})
		.get("/auth/sign-in", ({ query, request }) => {
			const explicitReturnTo =
				typeof query.returnTo === "string" ? safeReturnPath(query.returnTo) : undefined;
			const oauthQuery = explicitReturnTo ? undefined : signedOAuthQuery(request);
			const returnTo =
				explicitReturnTo ??
				(oauthQuery ? `/auth/continue?oauth_query=${encodeURIComponent(oauthQuery)}` : undefined);
			return htmlResponse(
				renderSignInPage({
					...(returnTo ? { returnTo } : {}),
				}),
			);
		})
		.post("/auth/sign-in", async ({ request }) => {
			if (!dependencies.auth) {
				throw new AccountApiError("auth_unavailable", "Authentication is not configured.", 503);
			}
			const form = await request.formData();
			const email = asString(form.get("email"), "email");
			const password = asString(form.get("password"), "password");
			const returnTo = safeReturnPath(form.get("returnTo"));
			const response = await forwardAuthJson(
				dependencies.auth,
				dependencies.apiOrigin,
				request,
				"/api/auth/sign-in/email",
				{ email, password },
			);
			if (!response.ok) {
				return htmlResponse(
					renderSignInPage({
						email,
						error: "Email or password was not accepted.",
						...(returnTo ? { returnTo } : {}),
					}),
					response.status,
				);
			}
			const headers = new Headers(response.headers);
			headers.set("location", returnTo ?? "/");
			headers.delete("content-length");
			return new Response(null, { headers, status: 303 });
		})
		.get("/auth/continue", async ({ query, request }) => {
			if (!dependencies.auth) {
				throw new AccountApiError("auth_unavailable", "Authentication is not configured.", 503);
			}
			const oauthQuery = asString(query.oauth_query, "oauth_query");
			const flow = query.flow ?? "post_login";
			if (flow !== "created" && flow !== "post_login") {
				throw new AccountApiError("invalid_oauth_flow", "OAuth continuation flow is invalid.", 400);
			}
			const response = await forwardAuthJson(
				dependencies.auth,
				dependencies.apiOrigin,
				request,
				"/api/auth/oauth2/continue",
				{
					...(flow === "created" ? { created: true } : { postLogin: true }),
					oauth_query: oauthQuery,
				},
			);
			return authRedirectResponse(response);
		})
		.get("/auth/consent", ({ query, request }) => {
			const oauthQuery =
				signedOAuthQuery(request) ??
				(typeof query.oauth_query === "string" ? query.oauth_query : undefined);
			if (!oauthQuery) {
				throw new AccountApiError("invalid_oauth_request", "Signed OAuth state is required.");
			}
			const parameters = new URLSearchParams(oauthQuery);
			const clientName = parameters.get("client_id") ?? "OAuth client";
			const scopes = (parameters.get("scope") ?? "").split(/\s+/).filter(Boolean);
			return htmlResponse(renderConsentPage({ clientName, oauthQuery, scopes }));
		})
		.post("/auth/consent", async ({ request }) => {
			if (!dependencies.auth) {
				throw new AccountApiError("auth_unavailable", "Authentication is not configured.", 503);
			}
			const form = await request.formData();
			const oauthQuery = asString(form.get("oauth_query"), "oauth_query");
			const accept = form.get("accept") === "true";
			return authRedirectResponse(
				await forwardAuthJson(
					dependencies.auth,
					dependencies.apiOrigin,
					request,
					"/api/auth/oauth2/consent",
					{ accept, oauth_query: oauthQuery },
				),
				request.headers.get("accept")?.includes("application/json") ? "json" : "redirect",
			);
		});
	if (dependencies.auth) {
		const auth = dependencies.auth;
		app.post(
			"/api/auth/oauth2/register",
			({ request }) =>
				oauthClientRegistrationRateLimit(oauthClientRegistrationLimits, request) ??
				auth.registerDynamicOAuthClient(request),
		);
		app.post("/api/auth/oauth2/revoke", ({ request }) => auth.revokeAccessToken(request));
		app.get("/.well-known/oauth-authorization-server/api/auth", ({ request }) =>
			forwardAuthGet(
				auth,
				dependencies.apiOrigin,
				request,
				"/api/auth/.well-known/oauth-authorization-server",
			),
		);
		app.mount(auth.handler);
	}
	return app;
}

function asString(value: unknown, label: string): string {
	if (typeof value !== "string" || !value.trim())
		throw new AccountApiError("invalid_account_request", `${label} is required.`, 400);
	return value;
}

function accountSessionHeaders(source: Headers): Headers {
	const headers = new Headers(source);
	headers.delete("authorization");
	return headers;
}

function htmlResponse(html: string, status = 200): Response {
	return new Response(html, {
		status,
		headers: {
			"cache-control": "no-store",
			"content-type": "text/html; charset=utf-8",
			"content-security-policy":
				"default-src 'none'; style-src 'self' 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
			"permissions-policy": "camera=(), geolocation=(), microphone=()",
			"referrer-policy": "same-origin",
			"x-content-type-options": "nosniff",
			"x-frame-options": "DENY",
		},
	});
}

function requestSourceError(code: string, message: string, status: number): Response {
	return Response.json(
		{ error: { code, message } },
		{ status, headers: { "cache-control": "no-store" } },
	);
}

function validateRequestSource(
	request: Request,
	allowedHosts: ReadonlySet<string>,
	allowedOrigins: ReadonlySet<string>,
): Response | undefined {
	const url = new URL(request.url);
	const host = (request.headers.get("host") ?? url.host).toLowerCase();
	if (!allowedHosts.has(host))
		return requestSourceError("host_not_allowed", "The request Host is not allowed.", 421);
	if (
		request.method === "POST" &&
		["/api/v1/account/passkey/remove", "/api/auth/passkey/delete-passkey"].includes(url.pathname)
	) {
		// Removal verifies the exact configured Origin inside its endpoint after
		// consuming the signed challenge, including changed-origin attempts.
		return undefined;
	}
	const origin = request.headers.get("origin");
	const accountMutation =
		request.method === "POST" &&
		(url.pathname.startsWith("/api/v1/account/") ||
			url.pathname.startsWith("/auth/") ||
			["/api/auth/update-user", "/api/auth/change-password"].includes(url.pathname));
	if (!origin) {
		// Anonymous device credentials authorize only their exact delivery flow.
		// Ordinary account mutations still require their browser Origin and cookie.
		if (
			request.method === "POST" &&
			(url.pathname.startsWith("/api/v1/account/wallet/device/") ||
				url.pathname.startsWith("/api/auth/wallet/device/")) &&
			isPublicDevicePath(url.pathname.slice(url.pathname.indexOf("/wallet") + "/wallet".length))
		)
			return undefined;
		if (
			accountMutation &&
			["/auth/sign-in", "/auth/consent"].includes(url.pathname) &&
			request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ===
				"application/x-www-form-urlencoded"
		) {
			const referer = request.headers.get("referer");
			try {
				if (
					referer &&
					allowedOrigins.has(new URL(referer).origin) &&
					[null, "same-origin", "same-site"].includes(request.headers.get("sec-fetch-site"))
				)
					return undefined;
			} catch {
				/* Invalid referrers fail below. */
			}
		}
		if (accountMutation)
			return requestSourceError("origin_not_allowed", "The request Origin is required.", 403);
		return undefined;
	}
	if (
		origin === "null" &&
		url.pathname === "/auth/consent" &&
		request.method === "POST" &&
		request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ===
			"application/x-www-form-urlencoded" &&
		request.headers.get("upgrade-insecure-requests") === "1"
	) {
		// Browser consent navigation may serialize an opaque origin. Better Auth
		// still verifies the signed OAuth query before recording any decision.
		return undefined;
	}
	let normalized: string;
	try {
		const parsed = new URL(origin);
		normalized = parsed.origin;
		if (
			parsed.username ||
			parsed.password ||
			parsed.pathname !== "/" ||
			parsed.search ||
			parsed.hash
		)
			throw new Error("invalid origin");
	} catch {
		return requestSourceError("origin_not_allowed", "The request Origin is invalid.", 403);
	}
	if (!allowedOrigins.has(normalized))
		return requestSourceError("origin_not_allowed", "The request Origin is not allowed.", 403);
	return undefined;
}
function publicDeviceRoute(path: string) {
	return (
		(path.startsWith("/api/v1/account/wallet/device/") ||
			path.startsWith("/api/auth/wallet/device/")) &&
		isPublicDevicePath(path.slice(path.indexOf("/wallet") + "/wallet".length))
	);
}
function requireConfiguredAuth(dependencies: ApiServerDependencies): VegakeyAuth {
	if (!dependencies.auth) {
		throw new AccountApiError("auth_unavailable", "Authentication is not configured.", 503);
	}
	return dependencies.auth;
}

async function accountJson(request: Request): Promise<Record<string, unknown>> {
	try {
		const body: unknown = await request.json();
		if (body && typeof body === "object" && !Array.isArray(body)) {
			return body as Record<string, unknown>;
		}
	} catch {
		// Normalized below.
	}
	throw new AccountApiError("invalid_account_request", "A JSON account request is required.", 400);
}

function normalizedAccountEmail(value: unknown): string {
	const email = typeof value === "string" ? value.trim().toLowerCase() : "";
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) {
		throw new AccountApiError("invalid_email", "Enter a valid email address.", 400);
	}
	return email;
}

async function accountForwardedError(response: Response, message: string): Promise<Response> {
	const headers = new Headers({
		"cache-control": "no-store",
		"content-type": "application/json; charset=utf-8",
	});
	const requestId = response.headers.get("x-request-id");
	if (requestId) headers.set("x-request-id", requestId);
	return Response.json(
		{ error: { code: "account_auth_failed", message } },
		{
			headers,
			status: response.status >= 400 && response.status < 500 ? response.status : 502,
		},
	);
}

async function forwardAuthJson(
	auth: VegakeyAuth,
	origin: string,
	source: Request,
	path: string,
	body: Readonly<Record<string, unknown>>,
): Promise<Response> {
	const headers = new Headers(source.headers);
	headers.delete("authorization");
	headers.delete("content-length");
	headers.delete("host");
	// Top-level browser navigations do not carry Origin. This is an internal,
	// server-to-server Better Auth call, so provide our own trusted API origin
	// when the browser could not provide one.
	if (
		!path.startsWith("/api/auth/passkey/") &&
		(!headers.has("origin") || headers.get("origin") === "null")
	) {
		headers.set("origin", new URL(origin).origin);
	}
	headers.set("content-type", "application/json");
	return auth.handler(
		new Request(new URL(path, origin), {
			body: JSON.stringify(body),
			headers,
			method: "POST",
		}),
	);
}

function forwardAuthGet(
	auth: VegakeyAuth,
	origin: string,
	source: Request,
	path: string,
): Promise<Response> {
	const headers = new Headers(source.headers);
	headers.delete("authorization");
	headers.delete("content-length");
	headers.delete("host");
	return auth.handler(new Request(new URL(path, origin), { headers, method: "GET" }));
}

function signedOAuthQuery(request: Request): string | undefined {
	const parameters = new URL(request.url).searchParams;
	if (!parameters.has("client_id") || !parameters.has("exp") || !parameters.has("sig")) {
		return undefined;
	}
	parameters.delete("returnTo");
	return parameters.toString();
}

async function authRedirectResponse(
	response: Response,
	format: "json" | "redirect" = "redirect",
): Promise<Response> {
	let redirectValue: string | null = null;
	if (response.status >= 300 && response.status < 400) {
		if (format === "redirect") return response;
		redirectValue = response.headers.get("location");
		if (!redirectValue) return response;
	} else {
		if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
			return response;
		}
		const payload = (await response
			.clone()
			.json()
			.catch(() => null)) as {
			readonly url?: unknown;
		} | null;
		if (typeof payload?.url !== "string") return response;
		redirectValue = payload.url;
	}

	const redirect = new URL(redirectValue);
	const isLoopback =
		redirect.hostname === "localhost" ||
		redirect.hostname === "127.0.0.1" ||
		redirect.hostname === "[::1]";
	if (redirect.protocol !== "https:" && !(redirect.protocol === "http:" && isLoopback)) {
		throw new AccountApiError("invalid_oauth_redirect", "The OAuth redirect is invalid.", 500);
	}
	const headers = new Headers(response.headers);
	headers.delete("content-length");
	headers.delete("location");
	if (format === "json") {
		headers.set("content-type", "application/json; charset=utf-8");
		return new Response(JSON.stringify({ url: redirect.toString() }), {
			headers,
			status: 200,
		});
	}
	headers.delete("content-type");
	headers.set("location", redirect.toString());
	return new Response(null, { headers, status: 303 });
}

function safeReturnPath(value: unknown): string | undefined {
	if (typeof value !== "string" || !value) return undefined;
	if (
		!value.startsWith("/") ||
		value.startsWith("//") ||
		value.includes("\\") ||
		/[\r\n]/.test(value)
	) {
		throw new AccountApiError("invalid_return_path", "The sign-in return path is invalid.");
	}
	return value;
}

function oauthClientRegistrationRateLimit(
	limits: Map<string, { count: number; resetAt: number }>,
	request: Request,
): Response | undefined {
	const now = Date.now();
	const forwarded = request.headers.get("x-forwarded-for")?.split(",", 1)[0]?.trim();
	const key = forwarded || request.headers.get("x-real-ip")?.trim() || "unknown";
	const current = limits.get(key);
	if (!current || current.resetAt <= now) {
		limits.set(key, { count: 1, resetAt: now + 60_000 });
		return undefined;
	}
	if (current.count >= 10) {
		return Response.json(
			{
				error: "temporarily_unavailable",
				error_description: "Too many dynamic client registration attempts.",
			},
			{
				headers: {
					"cache-control": "no-store",
					"retry-after": String(Math.max(1, Math.ceil((current.resetAt - now) / 1_000))),
				},
				status: 429,
			},
		);
	}
	current.count += 1;
	return undefined;
}

function passkeyOptionsQuery(request: Request): string {
	const source = new URL(request.url).searchParams;
	const query = new URLSearchParams();
	for (const name of ["authenticator", "algorithm"]) {
		const value = source.get(name);
		if (value !== null) query.set(name, value);
	}
	return query.size ? `?${query}` : "";
}
function forwardAccountWallet(
	dependencies: ApiServerDependencies,
	request: Request,
): Promise<Response> {
	const auth = requireConfiguredAuth(dependencies);
	const source = new URL(request.url);
	const target = new URL(
		`${source.pathname.replace("/api/v1/account/wallet", "/api/auth/wallet")}${source.search}`,
		dependencies.apiOrigin,
	);
	const headers = new Headers(request.headers);
	headers.delete("authorization");
	headers.delete("host");
	return auth.handler(
		new Request(target, {
			method: request.method,
			headers,
			...(request.method === "POST" ? { body: request.body, duplex: "half" } : {}),
		} as RequestInit),
	);
}
