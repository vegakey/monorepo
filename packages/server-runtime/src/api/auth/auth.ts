import { randomUUID } from "node:crypto";
import { fixedIdentitySessionPlugin, liveAuthSession } from "./session";
import {
	createAccountWalletHandler,
	type AccountWalletNetwork,
	type AccountWalletRuntime,
} from "./account-wallet";
import { ensureAccountWalletSchema } from "./account-wallet-store";
import {
	createPostgresAccountPasskeyAuthorityStore,
	ensureAccountPasskeyAuthoritySchema,
} from "./passkey-authority-store";
import type { AccountWalletChain } from "./account-wallet-chain";
import type { createAccountWalletSend } from "./account-wallet-send";

import { type OAuthClient, oauthProvider } from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import { emailOTP, jwt } from "better-auth/plugins";
import { Pool, type PoolConfig } from "pg";
import {
	createPostgresAccountPasskeyRemovalStore,
	type AccountPasskeyRevocation,
} from "./passkey-removal";
export type {
	AccountPasskeyRevocation,
	AccountPasskeyRevocationBinding,
	AccountPasskeyRevocationIntent,
	AccountPasskeyTarget,
} from "./passkey-removal";
import { createAccountEmailLinkPlugin, createPostgresEmailLinkStore } from "./email-link";
import {
	createAccountPasskeySignupPlugin,
	createPostgresPasskeySignupStore,
} from "./passkey-signup";
import {
	accountPasskeyConfig,
	createAccountPasskeyHandler,
	createAccountPasskeyPlugin,
} from "./passkeys";

import {
	VEGAKEY_OAUTH_SCOPES,
	VEGAKEY_IDENTITY_SCOPES,
	DEMO_AUTH_OTP,
	type VegakeyAuthConfig,
	resolveVegakeyAuthConfig,
} from "./config";

export interface AuthPoolConfig {
	connectionString: string;
	applicationName?: string;
	max?: number;
	idleTimeoutMillis?: number;
	connectionTimeoutMillis?: number;
	ssl?: PoolConfig["ssl"];
}

export interface AdminOAuthClientRegistrationBody {
	redirect_uris: string[];
	scope?: string;
	client_name?: string;
	client_uri?: string;
	contacts?: string[];
	token_endpoint_auth_method?: "none" | "client_secret_basic" | "client_secret_post";
	grant_types?: ("authorization_code" | "refresh_token")[];
	response_types?: "code"[];
	type?: "web" | "native" | "user-agent-based";
	skip_consent?: boolean;
	require_pkce?: boolean;
}

export interface VegakeyAuth {
	handler(request: Request): Promise<Response>;
	registerDynamicOAuthClient(request: Request): Promise<Response>;
	revokeAccessToken(request: Request): Promise<Response>;
	api: {
		adminCreateOAuthClient(input: { body: AdminOAuthClientRegistrationBody }): Promise<OAuthClient>;
		getSession(input: { headers: Headers }): Promise<VegakeyAuthSession | null>;
		setPassword?(input: {
			body: { newPassword: string };
			headers: Headers;
		}): Promise<{ status: boolean }>;
	};
	lookupEmailAccount?(email: string): Promise<{ exists: boolean; hasPassword: boolean }>;
	lookupOAuthClient?(clientId: string): Promise<{
		clientId: string;
		name: string;
		scopes: readonly string[];
		uri?: string | undefined;
	} | null>;
	options: {
		baseURL?: string;
		basePath?: string;
	};
	$context: Promise<unknown>;
}

export interface VegakeyAuthSession {
	session: {
		id: string;
		userId: string;
		/** Real auth responses always include the persisted database expiry. */
		expiresAt?: Date;
	};
	user: {
		id: string;
		email: string | null;
		emailVerified: boolean;
		name: string;
	};
}

/**
 * Creates the pool owned by Better Auth. The connection-level search path keeps
 * Better Auth's unqualified tables in the dedicated auth schema.
 */
export function createAuthPool(config: AuthPoolConfig): Pool {
	const poolConfig: PoolConfig = {
		connectionString: config.connectionString,
		application_name: config.applicationName ?? "vegakey-api-auth",
		options: "-c search_path=auth",
	};

	if (config.max !== undefined) poolConfig.max = config.max;
	if (config.idleTimeoutMillis !== undefined)
		poolConfig.idleTimeoutMillis = config.idleTimeoutMillis;
	if (config.connectionTimeoutMillis !== undefined) {
		poolConfig.connectionTimeoutMillis = config.connectionTimeoutMillis;
	}
	if (config.ssl !== undefined) poolConfig.ssl = config.ssl;

	return new Pool(poolConfig);
}

/** Adds Vegakey's revocable JWT registry beside Better Auth's managed tables. */
export async function ensureVegakeyAuthSupportSchema(pool: Pick<Pool, "query">): Promise<void> {
	// Existing installations retain the old core NOT NULL constraint. The
	// signup plugin also declares this nullable for fresh migrations.
	await pool.query('ALTER TABLE "user" ALTER COLUMN "email" DROP NOT NULL');
	await ensureAccountWalletSchema(pool);
	await pool.query(
		'CREATE UNIQUE INDEX IF NOT EXISTS "user_email_casefold_unique" ON "user" (lower("email"))',
	);
	await pool.query(
		'CREATE UNIQUE INDEX IF NOT EXISTS "passkey_credential_unique" ON "passkey" ("credentialID")',
	);
	// Nullable with no default: enrollment and legacy rows have no recorded use.
	await pool.query('ALTER TABLE "passkey" ADD COLUMN IF NOT EXISTS "lastUsedAt" timestamptz');
	await ensureAccountPasskeyAuthoritySchema(pool);
	await pool.query(`
    CREATE TABLE IF NOT EXISTS "vegakey_jwt_access_tokens" (
      "jti" text PRIMARY KEY,
      "client_id" text NOT NULL REFERENCES "oauthClient" ("clientId") ON DELETE CASCADE,
      "user_id" text,
      "resource" text NOT NULL,
      "scopes" jsonb NOT NULL,
      "expires_at" timestamptz NOT NULL,
      "revoked_at" timestamptz,
      "created_at" timestamptz NOT NULL DEFAULT now()
    )
  `);
	await pool.query(`
    CREATE INDEX IF NOT EXISTS "vegakey_jwt_access_tokens_active_idx"
    ON "vegakey_jwt_access_tokens" ("jti", "expires_at")
    WHERE "revoked_at" IS NULL
  `);
}

/**
 * Constructs Better Auth without reading process environment or opening a
 * database connection at module import time. The caller owns the pool lifetime.
 */
export function createVegakeyAuth(
	config: VegakeyAuthConfig,
	pool: Pool,
	integrations: {
		accountPasskeyRevocation?: AccountPasskeyRevocation;
		accountWalletChain?: () => Promise<AccountWalletChain>;
		accountWalletSend?: () => Promise<ReturnType<typeof createAccountWalletSend>>;
		accountWalletRuntimeForNetwork?: (network: AccountWalletNetwork) => AccountWalletRuntime;
	} = {},
): VegakeyAuth {
	const resolved = resolveVegakeyAuthConfig(config);
	const passkeys = accountPasskeyConfig(
		config.passkeyRPID ?? new URL(resolved.baseUrl).hostname,
		config.passkeyOrigins ?? [resolved.baseUrl, ...resolved.trustedOrigins],
	);
	const passkeyAuthority = createPostgresAccountPasskeyAuthorityStore(pool, {
		nativeSignInOnly: integrations.accountPasskeyRevocation === undefined,
		expectedPasskeys: passkeys,
	});

	const auth = betterAuth({
		appName: resolved.appName,
		baseURL: resolved.baseUrl,
		basePath: resolved.basePath,
		secret: config.secret,
		database: pool,
		trustedOrigins: resolved.trustedOrigins,
		session: {
			expiresIn: resolved.sessionExpiresIn,
			disableSessionRefresh: true,
		},
		databaseHooks: {
			session: {
				create: {
					// Better Auth otherwise hard-codes a day for rememberMe:false.
					before: async (session) => ({
						data: {
							expiresAt: new Date(session.createdAt.getTime() + resolved.sessionExpiresIn * 1000),
						},
					}),
				},
			},
		},
		disabledPaths: [
			"/token",
			"/sign-up/email",
			"/oauth2/create-client",
			"/admin/oauth2/create-client",
			...(resolved.allowDynamicClientRegistration ? [] : ["/oauth2/register"]),
		],
		emailAndPassword: {
			enabled: true,
			maxPasswordLength: 128,
			minPasswordLength: 8,
			requireEmailVerification: resolved.requireEmailVerification,
		},
		advanced: {
			defaultCookieAttributes: { sameSite: "lax" },
			// Legacy cookies may predate fixed deadlines. Require fresh authentication once.
			cookies: { session_token: { name: "vegakey.fixed_identity_session_token" } },
			...(resolved.cookieDomain
				? { crossSubDomainCookies: { domain: resolved.cookieDomain, enabled: true } }
				: {}),
		},
		plugins: [
			fixedIdentitySessionPlugin(),
			createAccountEmailLinkPlugin({
				origins: [resolved.baseUrl, ...resolved.trustedOrigins],
				store: createPostgresEmailLinkStore(pool),
				send:
					config.sendVerificationOTP ??
					(async () => {
						throw new Error("Email OTP delivery is not configured.");
					}),
			}),
			createAccountPasskeyPlugin(
				passkeys,
				integrations.accountPasskeyRevocation,
				createPostgresAccountPasskeyRemovalStore(pool),
				passkeyAuthority,
			),
			createAccountPasskeySignupPlugin(passkeys, createPostgresPasskeySignupStore(pool)),
			emailOTP({
				allowedAttempts: 3,
				expiresIn: 10 * 60,
				...(config.debug ? { generateOTP: () => DEMO_AUTH_OTP } : {}),
				otpLength: 6,
				sendVerificationOTP:
					config.sendVerificationOTP ??
					(async () => {
						throw new Error("Email OTP delivery is not configured.");
					}),
				storeOTP: "hashed",
			}),
			jwt({
				disableSettingJwtHeader: true,
				jwt: {
					issuer: resolved.issuer,
					audience: [resolved.apiAudience],
					expirationTime: resolved.accessTokenExpiresIn,
				},
				jwks: {
					rotationInterval: 30 * 24 * 60 * 60,
					gracePeriod: 30 * 24 * 60 * 60,
				},
			}),
			oauthProvider({
				loginPage: resolved.loginPage,
				consentPage: resolved.consentPage,
				scopes: [...VEGAKEY_OAUTH_SCOPES],
				advertisedMetadata: { scopes_supported: [...VEGAKEY_IDENTITY_SCOPES] },
				validAudiences: [resolved.apiAudience],
				grantTypes: ["authorization_code", "refresh_token"],
				clientRegistrationDefaultScopes: [...VEGAKEY_IDENTITY_SCOPES],
				clientRegistrationAllowedScopes: [...VEGAKEY_IDENTITY_SCOPES],
				allowPublicClientPrelogin: false,
				allowDynamicClientRegistration: resolved.allowDynamicClientRegistration,
				// Better Auth also uses this flag to advertise token auth method `none`,
				// which pre-registered public PKCE clients require even when DCR is disabled.
				allowUnauthenticatedClientRegistration: true,
				accessTokenExpiresIn: resolved.accessTokenExpiresIn,
				refreshTokenExpiresIn: 30 * 24 * 60 * 60,
				codeExpiresIn: 10 * 60,
				// The API server explicitly exposes the RFC 8414 well-known path for this issuer.
				silenceWarnings: { oauthAuthServerConfig: true },
				// The pinned provider already omits a null email. Omit its associated
				// verification claim too when no email address exists.
				customIdTokenClaims: async ({ user }) =>
					user.email ? {} : { email: undefined, email_verified: undefined },
				customUserInfoClaims: async ({ user }) =>
					user.email ? {} : { email: undefined, email_verified: undefined },
				customAccessTokenClaims: async ({ metadata, resource, scopes, user }) => {
					if (!resource) return {};
					const clientId = metadata?.vegakey_client_id;
					if (typeof clientId !== "string" || !clientId) {
						throw new Error("The OAuth client is not registered for tracked JWT issuance.");
					}
					const jti = randomUUID();
					const now = new Date();
					const ttl = resolved.accessTokenExpiresIn;
					const expiresAt = new Date(now.getTime() + ttl * 1_000);
					await pool.query(
						`
              INSERT INTO "vegakey_jwt_access_tokens" (
                "jti", "client_id", "user_id", "resource", "scopes", "expires_at", "created_at"
              ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
            `,
						[jti, clientId, user?.id ?? null, resource, JSON.stringify(scopes), expiresAt, now],
					);
					return { jti };
				},
				storeClientSecret: "hashed",
				storeTokens: "hashed",
				disableJwtPlugin: false,
				prefix: {
					opaqueAccessToken: "vegakey_at_",
					refreshToken: "vegakey_rt_",
					clientSecret: "vegakey_cs_",
				},
				rateLimit: { register: { max: 5, window: 60 } },
			}),
		],
		telemetry: { enabled: false },
	});
	const authHandler = auth.handler.bind(auth);
	const readSession = auth.api.getSession.bind(auth.api);
	const getSession = async (input: { headers: Headers }) =>
		liveAuthSession(await readSession(input));
	const passkeyHandler = createAccountPasskeyHandler(
		passkeys,
		resolved.basePath,
		getSession,
		authHandler,
		integrations.accountPasskeyRevocation,
		passkeyAuthority,
	);
	const dynamicRegistrationPath = `${resolved.basePath}/oauth2/register`;
	const walletHandler = createAccountWalletHandler({
		pool,
		passkeys,
		getSession,
		chain:
			integrations.accountWalletChain ??
			(async () => {
				throw new Error("Account wallets are not configured");
			}),
		...(integrations.accountWalletSend ? { send: integrations.accountWalletSend } : {}),
		...(integrations.accountWalletRuntimeForNetwork
			? { forNetwork: integrations.accountWalletRuntimeForNetwork }
			: {}),
	});

	return Object.assign(auth, {
		api: { ...auth.api, getSession },
		handler: async (request: Request) => {
			if (new URL(request.url).pathname.startsWith(`${resolved.basePath}/wallet`))
				return walletHandler(request);
			if (new URL(request.url).pathname.startsWith(`${resolved.basePath}/email-link/`)) {
				const headers = new Headers(request.headers);
				headers.delete("authorization");
				const response = await authHandler(new Request(request, { headers }));
				response.headers.set("cache-control", "no-store");
				return response;
			}
			if (new URL(request.url).pathname.startsWith(`${resolved.basePath}/passkey/`)) {
				return passkeyHandler(request);
			}
			if (
				[
					"/set-password",
					"/change-password",
					"/change-email",
					"/email-otp/change-email",
					"/email-otp/request-email-change",
					"/email-otp/verify-email",
				].some((path) => isRequestPath(request, `${resolved.basePath}${path}`))
			) {
				const headers = new Headers(request.headers);
				headers.delete("authorization");
				const session = await auth.api.getSession({ headers });
				const verifyingEmail = isRequestPath(
					request,
					`${resolved.basePath}/email-otp/verify-email`,
				);
				if (session && (!session.user.email || (!verifyingEmail && !session.user.emailVerified))) {
					return Response.json(
						{
							error: {
								code: "verified_email_required",
								message: "A verified email is required for this action.",
							},
						},
						{ status: 403 },
					);
				}
			}
			if (isRequestPath(request, dynamicRegistrationPath)) {
				return new Response("Not Found", { status: 404 });
			}
			return oauthMetadataCompatibleWithNativeClients(await authHandler(request));
		},
		lookupEmailAccount: async (email: string) => {
			const result = await pool.query<{ exists: boolean; has_password: boolean }>(
				`
          SELECT true AS "exists", EXISTS (
            SELECT 1 FROM "account" a
            WHERE a."userId" = u."id" AND a."providerId" = 'credential' AND a."password" IS NOT NULL
          ) AS "has_password"
          FROM "user" u WHERE lower(u."email") = lower($1) LIMIT 1
        `,
				[email],
			);
			return {
				exists: Boolean(result.rows[0]?.exists),
				hasPassword: Boolean(result.rows[0]?.has_password),
			};
		},
		lookupOAuthClient: async (clientId: string) => {
			const result = await pool.query<{
				client_id: string;
				name: string | null;
				scopes: unknown;
				uri: string | null;
			}>(
				`SELECT "clientId" AS client_id, "name", "scopes", "uri" FROM "oauthClient" WHERE "clientId" = $1 AND "disabled" = false LIMIT 1`,
				[clientId],
			);
			const row = result.rows[0];
			if (!row) return null;
			const scopes = Array.isArray(row.scopes)
				? row.scopes.filter((scope): scope is string => typeof scope === "string")
				: [];
			return {
				clientId: row.client_id,
				name: row.name?.trim() || row.client_id,
				scopes,
				...(row.uri ? { uri: row.uri } : {}),
			};
		},
		registerDynamicOAuthClient: (request: Request) =>
			registerTrackedDynamicOAuthClient(
				authHandler,
				pool,
				request,
				resolved.allowDynamicClientRegistration,
			),
		revokeAccessToken: (request: Request) =>
			revokeTrackedAccessToken(authHandler, pool, resolved.baseUrl, resolved.basePath, request),
	}) as unknown as VegakeyAuth;
}

export async function registerTrackedDynamicOAuthClient(
	handler: (request: Request) => Promise<Response>,
	pool: Pick<Pool, "query">,
	request: Request,
	enabled: boolean,
): Promise<Response> {
	if (!enabled) {
		return oauthError("access_denied", "Dynamic client registration is disabled.", 403);
	}

	const response = await handler(request);
	if (!response.ok) return response;

	let clientId: string;
	try {
		const registered = (await response.clone().json()) as { readonly client_id?: unknown };
		if (typeof registered.client_id !== "string" || !registered.client_id) {
			throw new TypeError("OAuth registration response did not include a client_id.");
		}
		clientId = registered.client_id;
	} catch {
		return oauthError("server_error", "Client registration could not be completed.", 500);
	}

	try {
		const tracked = await pool.query(
			`
				UPDATE "oauthClient"
				SET
					"metadata" = COALESCE("metadata", '{}'::jsonb)
						|| jsonb_build_object('vegakey_client_id', "clientId"),
					"updatedAt" = now()
				WHERE "clientId" = $1
					AND "disabled" = false
					AND "public" = true
					AND "clientSecret" IS NULL
			`,
			[clientId],
		);
		if (tracked.rowCount !== 1) {
			throw new Error("The dynamically registered OAuth client could not be tracked.");
		}
	} catch {
		await pool
			.query('DELETE FROM "oauthClient" WHERE "clientId" = $1', [clientId])
			.catch(() => undefined);
		return oauthError("server_error", "Client registration could not be completed.", 500);
	}

	if (response.status === 201) return response;
	return new Response(response.body, {
		headers: response.headers,
		status: 201,
		statusText: "Created",
	});
}

function isRequestPath(request: Request, path: string): boolean {
	const requestPath = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
	return requestPath === path;
}

async function oauthMetadataCompatibleWithNativeClients(response: Response): Promise<Response> {
	if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
		return response;
	}

	const metadata = (await response
		.clone()
		.json()
		.catch(() => null)) as Record<string, unknown> | null;
	if (
		!metadata ||
		typeof metadata.issuer !== "string" ||
		typeof metadata.authorization_endpoint !== "string" ||
		metadata.authorization_response_iss_parameter_supported !== true
	) {
		return response;
	}

	// Better Auth includes RFC 9207 `iss` in authorization responses. Some native
	// OAuth clients currently discard that query parameter before token exchange,
	// then fail when discovery advertises it as required. Keep emitting `iss` for
	// clients that preserve and validate it, but do not require it through metadata.
	delete metadata.authorization_response_iss_parameter_supported;
	const headers = new Headers(response.headers);
	headers.delete("content-length");
	return new Response(JSON.stringify(metadata), {
		headers,
		status: response.status,
		statusText: response.statusText,
	});
}

async function revokeTrackedAccessToken(
	handler: (request: Request) => Promise<Response>,
	pool: Pool,
	baseUrl: string,
	basePath: string,
	request: Request,
): Promise<Response> {
	let form: FormData;
	try {
		form = await request.formData();
	} catch {
		return oauthError("invalid_request", "A form-encoded token is required.", 400);
	}
	const token = form.get("token");
	if (typeof token !== "string" || !token) {
		return oauthError("invalid_request", "A token is required.", 400);
	}

	const body = new URLSearchParams();
	for (const [key, value] of form.entries()) {
		if (typeof value === "string") body.append(key, value);
	}
	const headers = oauthForwardHeaders(request.headers);
	if (!isJwtAccessToken(token)) {
		return handler(
			new Request(`${baseUrl}${basePath}/oauth2/revoke`, {
				body,
				headers,
				method: "POST",
			}),
		);
	}

	body.set("token_type_hint", "access_token");
	const introspection = await handler(
		new Request(`${baseUrl}${basePath}/oauth2/introspect`, {
			body,
			headers,
			method: "POST",
		}),
	);
	if (!introspection.ok) return introspection;
	const payload = (await introspection.json()) as {
		readonly active?: unknown;
		readonly client_id?: unknown;
		readonly jti?: unknown;
	};
	if (payload.active === true && typeof payload.jti === "string") {
		const clientId = typeof payload.client_id === "string" ? payload.client_id : "";
		await pool.query(
			`
        UPDATE "vegakey_jwt_access_tokens"
        SET "revoked_at" = COALESCE("revoked_at", now())
        WHERE "jti" = $1 AND "client_id" = $2
      `,
			[payload.jti, clientId],
		);
	}
	return new Response(null, {
		headers: { "cache-control": "no-store", pragma: "no-cache" },
		status: 200,
	});
}

function oauthForwardHeaders(source: Headers): Headers {
	const headers = new Headers({ "content-type": "application/x-www-form-urlencoded" });
	const authorization = source.get("authorization");
	if (authorization) headers.set("authorization", authorization);
	return headers;
}

function isJwtAccessToken(token: string): boolean {
	return token.split(".").length === 3;
}

function oauthError(error: string, errorDescription: string, status: number): Response {
	return Response.json(
		{ error, error_description: errorDescription },
		{ headers: { "cache-control": "no-store" }, status },
	);
}
