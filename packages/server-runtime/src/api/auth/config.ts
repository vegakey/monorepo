export const VEGAKEY_IDENTITY_SCOPES = ["openid", "profile", "email", "offline_access"] as const;

/** Identity access only. Account cookies never grant wallet or spending authority. */
export const VEGAKEY_OAUTH_SCOPES = VEGAKEY_IDENTITY_SCOPES;

export const DEMO_AUTH_OTP = "000000";
export const DEFAULT_ACCOUNT_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
export const MAX_ACCOUNT_SESSION_TTL_SECONDS = 365 * 24 * 60 * 60;

export type VegakeyIdentityScope = (typeof VEGAKEY_IDENTITY_SCOPES)[number];
export type VegakeyOAuthScope = (typeof VEGAKEY_OAUTH_SCOPES)[number];

export interface VegakeyAuthConfig {
	/** Public origin of the API server. Never infer this value from an incoming request. */
	baseUrl: string;
	/** Secret used by Better Auth for encrypted state. */
	secret: string;
	/** Stable OAuth resource identifier used by the REST API. */
	apiAudience: string;
	appName?: string;
	basePath?: `/${string}`;
	issuer?: string;
	loginPage?: string;
	consentPage?: string;
	cookieDomain?: string;
	/** Generate the deterministic demo OTP when API debug mode is enabled. */
	debug?: boolean;
	sendVerificationOTP?: import("./email").VegakeyEmailOtpSender;
	trustedOrigins?: string[];
	/** Email-account passkeys use this RP and exact browser origins, independently of approvals. */
	passkeyRPID?: string;
	passkeyOrigins?: string[];
	requireEmailVerification?: boolean;
	/** Fixed cookie identity lifetime in seconds. Reads never extend this deadline. */
	sessionExpiresIn?: number;
	accessTokenExpiresIn?: number;
	/** Allow unauthenticated RFC 7591 registration for public identity clients. */
	allowDynamicClientRegistration?: boolean;
}

export interface ResolvedVegakeyAuthConfig {
	appName: string;
	baseUrl: string;
	basePath: `/${string}`;
	issuer: string;
	jwksUrl: string;
	apiAudience: string;
	loginPage: string;
	consentPage: string;
	cookieDomain?: string | undefined;
	trustedOrigins: string[];
	requireEmailVerification: boolean;
	sessionExpiresIn: number;
	accessTokenExpiresIn: number;
	allowDynamicClientRegistration: boolean;
}

function requirePath(value: string, label: string): `/${string}` {
	if (
		!value.startsWith("/") ||
		value.startsWith("//") ||
		value.includes("?") ||
		value.includes("#")
	) {
		throw new TypeError(`${label} must be an absolute application path`);
	}

	return (value.length > 1 ? value.replace(/\/+$/, "") : value) as `/${string}`;
}

function authPage(value: string, label: string, baseUrl: string): string {
	if (value.startsWith("/")) return requirePath(value, label);
	const normalized = normalizeResourceIdentifier(value, label);
	const url = new URL(normalized);
	if (!url.pathname || url.pathname === "/") {
		throw new TypeError(`${label} must include an application path`);
	}
	if (url.search || url.hash) throw new TypeError(`${label} must not include a query or fragment`);
	if (url.origin === baseUrl && url.pathname.startsWith("//")) {
		throw new TypeError(`${label} is invalid`);
	}
	return normalized;
}

export function normalizeResourceIdentifier(value: string, label = "resource identifier"): string {
	let parsed: URL;

	try {
		parsed = new URL(value);
	} catch {
		throw new TypeError(`${label} must be an absolute URL`);
	}

	if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
		throw new TypeError(`${label} must use HTTP(S) and must not include credentials`);
	}

	const isLoopback =
		parsed.hostname === "localhost" ||
		parsed.hostname === "127.0.0.1" ||
		parsed.hostname === "[::1]";
	if (parsed.protocol !== "https:" && !isLoopback) {
		throw new TypeError(`${label} must use HTTPS outside localhost`);
	}

	if (parsed.search || parsed.hash) {
		throw new TypeError(`${label} must not include a query or fragment`);
	}

	parsed.pathname = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "");
	return parsed.toString().replace(/\/$/, "");
}

export function resolveVegakeyAuthConfig(config: VegakeyAuthConfig): ResolvedVegakeyAuthConfig {
	if (new TextEncoder().encode(config.secret).byteLength < 32) {
		throw new TypeError("secret must contain at least 32 bytes");
	}

	const baseUrl = normalizeResourceIdentifier(config.baseUrl, "baseUrl");
	if (
		config.debug &&
		(process.env.NODE_ENV === "production" ||
			!["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseUrl).hostname))
	) {
		throw new TypeError(
			"debug authentication is allowed only for non-production loopback development",
		);
	}
	const basePath = requirePath(config.basePath ?? "/api/auth", "basePath");
	const apiAudience = normalizeResourceIdentifier(config.apiAudience, "apiAudience");

	const issuer = normalizeResourceIdentifier(config.issuer ?? `${baseUrl}${basePath}`, "issuer");
	const accessTokenExpiresIn = config.accessTokenExpiresIn ?? 15 * 60;
	const sessionExpiresIn = config.sessionExpiresIn ?? DEFAULT_ACCOUNT_SESSION_TTL_SECONDS;
	if (
		!Number.isSafeInteger(sessionExpiresIn) ||
		sessionExpiresIn <= 0 ||
		sessionExpiresIn > MAX_ACCOUNT_SESSION_TTL_SECONDS
	) {
		throw new TypeError("sessionExpiresIn must be a positive integer in seconds up to 365 days");
	}

	if (!Number.isFinite(accessTokenExpiresIn) || accessTokenExpiresIn <= 0) {
		throw new TypeError("access token lifetimes must be positive seconds");
	}

	return {
		appName: config.appName?.trim() || "Vegakey",
		baseUrl,
		basePath,
		issuer,
		jwksUrl: `${baseUrl}${basePath}/jwks`,
		apiAudience,
		loginPage: authPage(config.loginPage ?? "/auth/sign-in", "loginPage", baseUrl),
		consentPage: authPage(config.consentPage ?? "/auth/consent", "consentPage", baseUrl),
		...(config.cookieDomain?.trim() ? { cookieDomain: config.cookieDomain.trim() } : {}),
		trustedOrigins: [...(config.trustedOrigins ?? [])],
		requireEmailVerification: config.requireEmailVerification ?? false,
		sessionExpiresIn,
		accessTokenExpiresIn,
		allowDynamicClientRegistration: config.allowDynamicClientRegistration ?? false,
	};
}
