import type { Pool } from "pg";
import {
	databaseSsl,
	environmentBoolean,
	environmentInteger,
	optionalEnvironmentString,
	optionalSecret,
	parseEnvironment,
	secret,
	z,
} from "@vegakey/runtime-config";

import { createAuthPool, createVegakeyAuth } from "./auth/auth";
import {
	DEFAULT_ACCOUNT_SESSION_TTL_SECONDS,
	MAX_ACCOUNT_SESSION_TTL_SECONDS,
} from "./auth/config";
import { accountWalletRuntimeFromEnvironment } from "./auth/account-wallet-runtime";
import { createVegakeyEmailOtpDelivery } from "./auth/email";
import { accountPasskeyConfig, defaultAccountPasskeyRPID } from "./auth/passkeys";
import {
	commaList,
	isLoopbackOrigin,
	loopbackOriginAliases,
	originOnly,
	RAILWAY_HEALTHCHECK_HOST,
} from "../shared/runtime";
import { createApiServer } from "./server";

export interface ApiRuntimeConfig {
	readonly accountOrigin: string;
	readonly apiOrigin: string;
	readonly playgroundOrigin?: string | undefined;
	readonly apiAudience: string;
	readonly allowedHosts: readonly string[];
	readonly allowedOrigins: readonly string[];
	readonly trustedOrigins: readonly string[];
	readonly allowDynamicClientRegistration: boolean;
	readonly authSecret: string;
	readonly sessionExpiresIn: number;
	readonly accountPasskeyRPID: string;
	readonly accountPasskeyOrigins: readonly string[];
	readonly authIssuer: string;
	readonly authCookieDomain?: string | undefined;
	readonly databaseUrl: string;
	readonly databaseSsl?: { readonly rejectUnauthorized: boolean } | undefined;
	readonly debug: boolean;
	readonly host: string;
	readonly port: number;
	readonly resendApiKey?: string | undefined;
	readonly resendFromEmail?: string | undefined;
}

const accountEnvironmentSchema = z.object({
	NODE_ENV: optionalEnvironmentString,
	DATABASE_URL: z.string().trim().min(1, "is required"),
	DATABASE_SSL: databaseSsl,
	BETTER_AUTH_SECRET: secret(),
	AUTH_COOKIE_DOMAIN: optionalEnvironmentString,
	VEGAKEY_API_ORIGIN: z.string().trim().default("http://127.0.0.1:8788"),
	VEGAKEY_ACCOUNT_ORIGIN: optionalEnvironmentString,
	VEGAKEY_PLAYGROUND_ORIGIN: optionalEnvironmentString,
	VEGAKEY_ACCOUNT_PASSKEY_RP_ID: optionalEnvironmentString,
	VEGAKEY_ACCOUNT_SESSION_TTL_SECONDS: environmentInteger(
		DEFAULT_ACCOUNT_SESSION_TTL_SECONDS,
		1,
		MAX_ACCOUNT_SESSION_TTL_SECONDS,
	),
	VEGAKEY_API_ALLOWED_HOSTS: optionalEnvironmentString,
	VEGAKEY_API_ALLOWED_ORIGINS: optionalEnvironmentString,
	VEGAKEY_API_DEBUG: environmentBoolean,
	VEGAKEY_OAUTH_DYNAMIC_REGISTRATION: environmentBoolean,
	RESEND_API_KEY: optionalSecret(1),
	RESEND_FROM_EMAIL: optionalEnvironmentString,
	HOST: z.string().trim().min(1).default("0.0.0.0"),
	PORT: environmentInteger(8788, 1, 65_535),
});

export function resolveApiRuntimeConfig(
	env: Readonly<Record<string, string | undefined>> = process.env,
): ApiRuntimeConfig {
	const environment = parseEnvironment(accountEnvironmentSchema, env, "account API");
	const apiOrigin = originOnly(environment.VEGAKEY_API_ORIGIN, "VEGAKEY_API_ORIGIN");
	const accountOrigin = originOnly(
		environment.VEGAKEY_ACCOUNT_ORIGIN ?? apiOrigin,
		"VEGAKEY_ACCOUNT_ORIGIN",
	);
	const playgroundOrigin = environment.VEGAKEY_PLAYGROUND_ORIGIN
		? originOnly(environment.VEGAKEY_PLAYGROUND_ORIGIN, "VEGAKEY_PLAYGROUND_ORIGIN")
		: undefined;
	const loopback = isLoopbackOrigin(apiOrigin);
	if (
		(environment.NODE_ENV === "production" || !loopback) &&
		/replace-with|example/i.test(environment.BETTER_AUTH_SECRET)
	) {
		throw new TypeError(
			"BETTER_AUTH_SECRET must be a generated secret, not an example placeholder.",
		);
	}
	if (environment.VEGAKEY_API_DEBUG && (environment.NODE_ENV === "production" || !loopback)) {
		throw new TypeError(
			"VEGAKEY_API_DEBUG is allowed only for non-production loopback development.",
		);
	}
	if (!loopback && (!environment.RESEND_API_KEY || !environment.RESEND_FROM_EMAIL)) {
		throw new TypeError(
			"RESEND_API_KEY and RESEND_FROM_EMAIL are required for public account email delivery.",
		);
	}
	if (environment.RESEND_API_KEY && !environment.RESEND_FROM_EMAIL) {
		throw new TypeError("RESEND_FROM_EMAIL is required when RESEND_API_KEY is configured.");
	}
	if (environment.NODE_ENV === "production" && loopback) {
		throw new TypeError("VEGAKEY_API_ORIGIN must use a public HTTPS origin in production.");
	}
	const defaultOrigins = [
		apiOrigin,
		accountOrigin,
		...(playgroundOrigin ? [playgroundOrigin] : []),
	].flatMap(loopbackOriginAliases);
	const allowedOrigins = [
		...new Set(
			commaList(environment.VEGAKEY_API_ALLOWED_ORIGINS, defaultOrigins).map((value) =>
				originOnly(value, "VEGAKEY_API_ALLOWED_ORIGINS"),
			),
		),
	];
	const allowedHosts = commaList(environment.VEGAKEY_API_ALLOWED_HOSTS, [
		...loopbackOriginAliases(apiOrigin).map((value) => new URL(value).host),
		RAILWAY_HEALTHCHECK_HOST,
	]).map((host) => {
		// Hosts are explicit values, never URL patterns or an inferred forwarded host.
		if (
			!host ||
			/[\s/?#@*\\]/.test(host) ||
			new URL(`https://${host}`).host.toLowerCase() !== host.toLowerCase()
		) {
			throw new TypeError(
				"VEGAKEY_API_ALLOWED_HOSTS must contain valid hosts without paths or credentials.",
			);
		}
		return host.toLowerCase();
	});
	const passkeys = accountPasskeyConfig(
		environment.VEGAKEY_ACCOUNT_PASSKEY_RP_ID ?? defaultAccountPasskeyRPID(accountOrigin),
		[accountOrigin, ...(playgroundOrigin ? [playgroundOrigin] : [])],
	);
	return {
		apiOrigin,
		accountOrigin,
		...(playgroundOrigin ? { playgroundOrigin } : {}),
		apiAudience: `${apiOrigin}/api`,
		allowedHosts,
		allowedOrigins,
		trustedOrigins: allowedOrigins,
		accountPasskeyRPID: passkeys.rpID,
		accountPasskeyOrigins: passkeys.origins,
		allowDynamicClientRegistration: environment.VEGAKEY_OAUTH_DYNAMIC_REGISTRATION,
		authIssuer: `${apiOrigin}/api/auth`,
		authSecret: environment.BETTER_AUTH_SECRET,
		sessionExpiresIn: environment.VEGAKEY_ACCOUNT_SESSION_TTL_SECONDS,
		...(environment.AUTH_COOKIE_DOMAIN ? { authCookieDomain: environment.AUTH_COOKIE_DOMAIN } : {}),
		databaseUrl: environment.DATABASE_URL,
		...(environment.DATABASE_SSL ? { databaseSsl: environment.DATABASE_SSL } : {}),
		debug: environment.VEGAKEY_API_DEBUG,
		host: environment.HOST,
		port: environment.PORT,
		...(environment.RESEND_API_KEY ? { resendApiKey: environment.RESEND_API_KEY } : {}),
		...(environment.RESEND_FROM_EMAIL ? { resendFromEmail: environment.RESEND_FROM_EMAIL } : {}),
	};
}

export interface ProductionApiRuntime {
	readonly app: ReturnType<typeof createApiServer>;
	readonly auth: ReturnType<typeof createVegakeyAuth>;
	readonly config: ApiRuntimeConfig;
	close(): Promise<void>;
}

export async function createProductionApiRuntime(
	env: Readonly<Record<string, string | undefined>> = process.env,
	options: { approvals?: { handle(request: Request): Promise<Response> } } = {},
): Promise<ProductionApiRuntime> {
	const config = resolveApiRuntimeConfig(env);
	const authPool = createAuthPool({
		applicationName: "vegakey-account-api-auth",
		connectionString: config.databaseUrl,
		...(config.databaseSsl ? { ssl: config.databaseSsl } : {}),
	});
	try {
		const localDevelopment = isLoopbackOrigin(config.apiOrigin) && env.NODE_ENV !== "production";
		const delivery = createVegakeyEmailOtpDelivery({
			debug: config.debug,
			isLoopback: localDevelopment,
			...(config.resendApiKey ? { resendApiKey: config.resendApiKey } : {}),
			...(config.resendFromEmail ? { resendFromEmail: config.resendFromEmail } : {}),
		});
		const wallet = accountWalletRuntimeFromEnvironment(env, localDevelopment);
		const auth = createVegakeyAuth(
			{
				apiAudience: config.apiAudience,
				baseUrl: config.apiOrigin,
				issuer: config.authIssuer,
				secret: config.authSecret,
				sessionExpiresIn: config.sessionExpiresIn,
				loginPage: `${config.accountOrigin}/popup/auth`,
				consentPage: `${config.accountOrigin}/popup/consent`,
				trustedOrigins: [...config.trustedOrigins],
				passkeyRPID: config.accountPasskeyRPID,
				passkeyOrigins: [...config.accountPasskeyOrigins],
				allowDynamicClientRegistration: config.allowDynamicClientRegistration,
				debug: config.debug,
				...(config.authCookieDomain ? { cookieDomain: config.authCookieDomain } : {}),
				...(delivery.send ? { sendVerificationOTP: delivery.send } : {}),
			},
			authPool,
			{
				accountWalletChain: wallet.chain,
				accountWalletSend: wallet.send,
				accountWalletRuntimeForNetwork: wallet.forNetwork,
			},
		);
		const app = createApiServer({
			...(options.approvals ? { approvals: options.approvals } : {}),
			apiOrigin: config.apiOrigin,
			accountOrigin: config.accountOrigin,
			auth,
			allowedHosts: config.allowedHosts,
			allowedOrigins: config.allowedOrigins,
			...(delivery.outbox ? { authEmailOutbox: delivery.outbox } : {}),
			exposeDevelopmentEmailOutbox: localDevelopment,
			readiness: () => assertAuthSchema(authPool),
		});
		return { app, auth, config, close: () => authPool.end() };
	} catch (error) {
		await authPool.end();
		throw error;
	}
}

export async function assertAuthSchema(pool: Pool): Promise<void> {
	const tables = [
		"user",
		"session",
		"account",
		"verification",
		"passkey",
		"jwks",
		"oauthClient",
		"oauthAccessToken",
		"oauthRefreshToken",
		"oauthConsent",
		"vegakey_jwt_access_tokens",
		"vegakey_account_wallet",
		"vegakey_account_wallet_ceremony",
		"vegakey_account_wallet_send",
		"vegakey_account_wallet_revoke",
		"vegakey_account_wallet_create",
		"vegakey_account_wallet_device",
		"vegakey_account_wallet_device_limit",
		"vegakey_account_wallet_approval",
		"vegakey_account_passkey_session",
		"vegakey_account_passkey_signin",
	];
	const result = await pool.query<{ name: string; present: boolean }>(
		`SELECT name, to_regclass(format('%I.%I', 'auth', name)) IS NOT NULL AS present FROM unnest($1::text[]) AS name`,
		[tables],
	);
	if (result.rows.length !== tables.length || result.rows.some((row) => !row.present)) {
		throw new Error("The account auth schema is not ready.");
	}
	const networkTables = [
		"vegakey_account_wallet",
		"vegakey_account_wallet_ceremony",
		"vegakey_account_wallet_send",
		"vegakey_account_wallet_revoke",
		"vegakey_account_wallet_create",
	];
	const networkColumns = await pool.query<{ name: string; ready: boolean }>(
		`SELECT name, EXISTS (
			SELECT 1 FROM pg_attribute a
			WHERE a.attrelid = to_regclass(format('%I.%I', 'auth', name))
			AND a.attname = 'genesis_hash' AND NOT a.attisdropped AND a.attnotnull
			AND a.atttypid = 'text'::regtype
		) AS ready FROM unnest($1::text[]) AS name`,
		[networkTables],
	);
	if (
		networkColumns.rows.length !== networkTables.length ||
		networkColumns.rows.some((row) => !row.ready)
	)
		throw new Error("The account wallet network columns are not ready.");
	const walletPrimaryKey = await pool.query<{ ready: boolean }>(`
		SELECT EXISTS (
			SELECT 1 FROM pg_constraint c JOIN pg_index i ON i.indexrelid = c.conindid
			WHERE c.conrelid = 'auth.vegakey_account_wallet'::regclass AND c.contype = 'p'
			AND c.convalidated AND i.indisvalid AND i.indisready
			AND c.conkey = ARRAY[
				(SELECT attnum FROM pg_attribute WHERE attrelid = c.conrelid AND attname = 'account_id' AND NOT attisdropped),
				(SELECT attnum FROM pg_attribute WHERE attrelid = c.conrelid AND attname = 'genesis_hash' AND NOT attisdropped)
			]::smallint[]
		) AS ready
	`);
	if (!walletPrimaryKey.rows[0]?.ready)
		throw new Error("The account wallet network primary key is not ready.");
	const pendingTables = networkTables.slice(2);
	const pendingIndexes = await pool.query<{ name: string; ready: boolean }>(
		`SELECT name, EXISTS (
			SELECT 1 FROM pg_index i
			JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attname = 'account_id' AND NOT a.attisdropped
			JOIN pg_attribute g ON g.attrelid = i.indrelid AND g.attname = 'genesis_hash' AND NOT g.attisdropped
			WHERE i.indrelid = to_regclass(format('%I.%I', 'auth', name))
			AND i.indisunique AND i.indisvalid AND i.indisready AND i.indnkeyatts = 2
			AND i.indkey[0] = a.attnum AND i.indkey[1] = g.attnum
			AND pg_get_expr(i.indpred, i.indrelid) = '(status = ANY (ARRAY[''awaiting''::text, ''pending''::text]))'
		) AS ready FROM unnest($1::text[]) AS name`,
		[pendingTables],
	);
	if (
		pendingIndexes.rows.length !== pendingTables.length ||
		pendingIndexes.rows.some((row) => !row.ready)
	)
		throw new Error("The account wallet network pending indexes are not ready.");
	const walletApproval = await pool.query<{ ready: boolean }>(`
		SELECT EXISTS (
			SELECT 1 FROM pg_attribute
			WHERE attrelid = 'auth.vegakey_account_wallet_send'::regclass AND attname = 'approved_at'
			AND NOT attisdropped AND NOT attnotnull
			AND atttypid = 'timestamptz'::regtype
		) AS ready
	`);
	if (!walletApproval.rows[0]?.ready)
		throw new Error("The account wallet approval schema is not ready.");
	const walletAcknowledgement = await pool.query<{ ready: boolean }>(`
		SELECT EXISTS (
			SELECT 1 FROM pg_attribute
			WHERE attrelid = 'auth.vegakey_account_wallet_send'::regclass AND attname = 'acknowledged_at'
			AND NOT attisdropped AND NOT attnotnull
			AND atttypid = 'timestamptz'::regtype
		) AS ready
	`);
	if (!walletAcknowledgement.rows[0]?.ready)
		throw new Error("The account wallet acknowledgement schema is not ready.");
	const constraints = await pool.query<{ ready: boolean }>(`
		SELECT NOT a.attnotnull AND EXISTS (
			SELECT 1 FROM pg_index i
			JOIN pg_attribute k ON k.attrelid = i.indrelid AND k.attname = 'credentialID'
			WHERE i.indrelid = 'auth.passkey'::regclass AND i.indisunique AND i.indisvalid
			AND i.indpred IS NULL AND i.indnkeyatts = 1 AND i.indkey[0] = k.attnum
		) AS ready
		FROM pg_attribute a
		WHERE a.attrelid = 'auth.user'::regclass AND a.attname = 'email'
	`);
	if (!constraints.rows[0]?.ready) throw new Error("The account passkey schema is not ready.");
	const passkeyMetadata = await pool.query<{ ready: boolean }>(`
		SELECT EXISTS (
			SELECT 1 FROM pg_attribute
			WHERE attrelid = 'auth.passkey'::regclass AND attname = 'lastUsedAt'
			AND NOT attisdropped AND NOT attnotnull
			AND atttypid IN ('timestamp'::regtype, 'timestamptz'::regtype)
		) AS ready
	`);
	if (!passkeyMetadata.rows[0]?.ready)
		throw new Error("The account passkey metadata schema is not ready.");
	const emailIndex = await pool.query<{ ready: boolean }>(`
		SELECT EXISTS (
			SELECT 1 FROM pg_index
			WHERE indexrelid = to_regclass('auth.user_email_casefold_unique')
			AND indrelid = 'auth.user'::regclass AND indisunique AND indisvalid
			AND indpred IS NULL AND indnkeyatts = 1
			AND pg_get_expr(indexprs, indrelid) = 'lower(email)'
		) AS ready
	`);
	if (!emailIndex.rows[0]?.ready) throw new Error("The account email schema is not ready.");
}
