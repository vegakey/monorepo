/** Identity OAuth popup lifecycle. These messages never issue wallet authority. */
export const ACCOUNT_OAUTH_MESSAGE_VERSION = 1 as const;

export type AccountOAuthLifecycleEvent =
	| { readonly type: "ready" | "cancelled"; readonly payload: Record<string, never> }
	| {
			readonly type: "completed";
			readonly payload: {
				readonly authorizationCode: string;
				readonly issuer: string;
				readonly state: string;
			};
	  }
	| {
			readonly type: "error";
			readonly payload: { readonly code: string; readonly message: string };
	  };

interface LaunchContext {
	authorizationServer: string;
	messagingNonce: string;
	openerOrigin: string;
	redirectUri: string;
	state: string;
}

type OAuthCallbackOutcome =
	| { type: "cancelled" }
	| {
			type: "completed";
			payload: { authorizationCode: string; issuer: string; state: string };
	  };

export interface OAuthClientContext {
	clientId: string;
	name: string;
	scopes: readonly string[];
	uri?: string | undefined;
}

export interface AccountSessionContext {
	email: string;
	name: string;
}

class AccountUiError extends Error {}

export const ACCOUNT_OAUTH_STORAGE_KEY = "vegakey.account.oauth-launch";
const configuredAuthorizationServer = `${
	document.documentElement.getAttribute("data-vegakey-api-origin")?.trim() ||
	"http://127.0.0.1:8788"
}/api/auth`;

export function oauthContinuationUrl(
	parameters: URLSearchParams,
	signedOAuthQuery: string,
	mode: "create" | "sign-in",
): string {
	const prompts = new Set((parameters.get("prompt") ?? "").split(/\s+/).filter(Boolean));
	if (prompts.has("login")) {
		// Better Auth removes a satisfied login prompt in its consent endpoint. Keeping the
		// signed query intact here both proves the fresh account session and avoids sending the
		// browser back through the login prompt a second time.
		return `/popup/consent?${signedOAuthQuery}`;
	}
	const continuation = new URLSearchParams({
		flow: mode === "create" ? "created" : "post_login",
		oauth_query: signedOAuthQuery,
	});
	return `${window.location.origin}/auth/continue?${continuation}`;
}

export function resolveOAuthCallback(
	query: URLSearchParams,
	launch: LaunchContext,
): OAuthCallbackOutcome {
	const state = query.get("state");
	const issuer = query.get("iss");
	if (state !== launch.state || issuer !== launch.authorizationServer) {
		throw new AccountUiError(
			"This sign-in response did not match your request. Close this window and start again from the application.",
		);
	}
	const oauthError = query.get("error");
	if (oauthError === "access_denied") return { type: "cancelled" };
	if (oauthError) {
		throw new AccountUiError(
			"Sign-in failed. Close this window and start again from the application.",
		);
	}
	const authorizationCode = query.get("code");
	if (!authorizationCode)
		throw new AccountUiError(
			"The sign-in response was incomplete. Close this window and start again from the application.",
		);
	return {
		payload: { authorizationCode, issuer, state },
		type: "completed",
	};
}

export function launchFromParameters(parameters: URLSearchParams): LaunchContext {
	const authorizationServer = parameters.get("authorization_server")?.replace(/\/$/, "") ?? "";
	const messagingNonce = parameters.get("messaging_nonce") ?? "";
	const openerOrigin = validOrigin(parameters.get("opener_origin"));
	const redirectUri = parameters.get("redirect_uri") ?? "";
	const state = parameters.get("state") ?? "";
	if (authorizationServer !== configuredAuthorizationServer)
		throw new AccountUiError(
			"This sign-in request is not trusted. Close this window and start again from the application.",
		);
	if (messagingNonce.length < 8 || state.length < 8)
		throw new AccountUiError(
			"This sign-in request is incomplete. Close this window and start again from the application.",
		);
	if (new URL(redirectUri).origin !== window.location.origin)
		throw new AccountUiError(
			"This sign-in request has an invalid return address. Close this window and start again from the application.",
		);
	return { authorizationServer, messagingNonce, openerOrigin, redirectUri, state };
}

export function storedLaunch(): LaunchContext {
	const value = sessionStorage.getItem(ACCOUNT_OAUTH_STORAGE_KEY);
	if (!value)
		throw new AccountUiError(
			"Your sign-in session expired. Close this window and start again from the application.",
		);
	const parsed = JSON.parse(value) as LaunchContext;
	if (parsed.authorizationServer !== configuredAuthorizationServer)
		throw new AccountUiError(
			"This sign-in request is not trusted. Close this window and start again from the application.",
		);
	return parsed;
}

export function postLifecycle(event: AccountOAuthLifecycleEvent) {
	try {
		const launch = storedLaunch();
		window.opener?.postMessage(
			{ ...event, nonce: launch.messagingNonce, version: ACCOUNT_OAUTH_MESSAGE_VERSION },
			launch.openerOrigin,
		);
	} catch {
		// A standalone or expired popup has no trusted opener to notify.
	}
}

export function cancelAndClose() {
	postLifecycle({ type: "cancelled", payload: {} });
	window.close();
}

export async function accountRequest<Result = { status: boolean }>(
	path: string,
	body: Record<string, unknown>,
): Promise<Result> {
	const response = await fetch(`/api/v1/account/${path}`, {
		body: JSON.stringify(body),
		credentials: "include",
		headers: { "content-type": "application/json" },
		method: "POST",
	});
	if (!response.ok) {
		const value = (await response.json().catch(() => null)) as {
			error?: { code?: string; message?: string };
		} | null;
		throw new AccountUiError(accountRequestError(path, value?.error?.code));
	}
	return response.json() as Promise<Result>;
}

export async function loadOAuthClient(
	clientId: string,
	signal: AbortSignal,
): Promise<OAuthClientContext> {
	const response = await fetch(
		`/api/v1/account/oauth-client?client_id=${encodeURIComponent(clientId)}`,
		{ credentials: "include", signal },
	);
	if (!response.ok)
		throw new AccountUiError(
			"This application is not registered for Vegakey sign-in. Return to the application for help.",
		);
	return response.json() as Promise<OAuthClientContext>;
}

export async function loadAccountSession(
	signal: AbortSignal,
): Promise<AccountSessionContext | null> {
	const response = await fetch("/api/v1/account/session", {
		credentials: "include",
		headers: { accept: "application/json" },
		signal,
	});
	if (!response.ok) {
		throw new AccountUiError("The signed-in Vegakey account could not be loaded.");
	}
	const value = (await response.json()) as {
		user?: { email?: unknown; name?: unknown } | null;
	};
	if (!value.user) return null;
	if (typeof value.user.email !== "string" || typeof value.user.name !== "string") {
		throw new AccountUiError("The signed-in Vegakey account response was invalid.");
	}
	return { email: value.user.email, name: value.user.name };
}

function validOrigin(value: string | null): string {
	if (!value)
		throw new AccountUiError(
			"This sign-in request is incomplete. Close this window and start again from the application.",
		);
	const url = new URL(value);
	if (url.origin !== value)
		throw new AccountUiError(
			"This sign-in request has an invalid application address. Close this window and start again from the application.",
		);
	return url.origin;
}

export function messageFrom(cause: unknown): string {
	return cause instanceof AccountUiError
		? cause.message
		: "Sign-in failed. Close this window and start again from the application.";
}

function accountRequestError(path: string, code: string | undefined): string {
	switch (code) {
		case "invalid_email":
			return "Enter a valid email address.";
		case "verification_resend_cooldown":
			return "Wait 30 seconds before requesting another verification code.";
		case "invalid_verification_code":
			return "Enter the six-digit verification code.";
		case "password_not_saved":
			return "Failed to save your password. Try again later.";
		case "verification_required":
			return "Verify this email before creating its password.";
		case "auth_unavailable":
			return "Sign-in is temporarily unavailable. Try again later.";
		case "account_auth_failed":
			if (path === "start") {
				return "We couldn’t confirm the verification email was sent. Wait 30 seconds before requesting another code.";
			}
			if (path === "verify") {
				return "That verification code was not accepted. Request a new code and try again.";
			}
			return "Email or password was not accepted. Check both and try again.";
		default:
			return "Failed to continue sign-in. Try again later.";
	}
}

export function scopeLabel(scope: string): string {
	return (
		(
			{
				openid: "Identify your Vegakey account",
				profile: "Read your account name",
				email: "Read your account email",
				offline_access: "Continue while you’re away",
			} as Record<string, string>
		)[scope] ?? scope
	);
}

export async function approveOAuthConsent(oauthQuery: string): Promise<string> {
	const response = await fetch("/auth/consent", {
		body: new URLSearchParams({ accept: "true", oauth_query: oauthQuery }),
		credentials: "include",
		headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
		method: "POST",
	});
	if (!response.ok) throw new AccountUiError("Authorization could not be completed. Try again.");
	const result = (await response.json().catch(() => null)) as { url?: unknown } | null;
	if (typeof result?.url !== "string")
		throw new AccountUiError("Authorization could not be completed. Try again.");
	return result.url;
}
