import { readAccountIdentitySession, sameVegakeyAccount } from "./account-identity";
import { rememberAccountPasskey } from "./account-passkey-hint";
import type { VegakeyEmailUser } from "./accounts-email";

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type ImmediatePasskeySignInResult =
	| { status: "authenticated"; user: VegakeyEmailUser }
	| { status: "not-completed" }
	| { status: "unsupported" };

/** Authenticates the cookie account, without creating a provider or wallet session. */
export async function signInEmailAccountPasskey(
	input: { signal: AbortSignal; authenticator?: "hybrid" },
	fetcher: (url: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<VegakeyEmailUser> {
	const result = await performPasskeySignIn(input, fetcher);
	if (result.status !== "authenticated") throw new Error("Passkey sign-in did not complete.");
	return result.user;
}

/** Offer locally available credentials during an active gesture. A negative result is not proof of absence. */
export async function tryImmediateAccountPasskeySignIn(
	{ signal }: { signal: AbortSignal },
	fetcher: (url: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<ImmediatePasskeySignInResult> {
	signal.throwIfAborted();
	if (
		!globalThis.isSecureContext ||
		typeof navigator === "undefined" ||
		!navigator.userActivation?.isActive ||
		typeof PublicKeyCredential === "undefined" ||
		typeof PublicKeyCredential.getClientCapabilities !== "function"
	)
		return { status: "unsupported" };
	let capabilities: Record<string, boolean>;
	try {
		capabilities = await PublicKeyCredential.getClientCapabilities();
	} catch {
		signal.throwIfAborted();
		return { status: "unsupported" };
	}
	signal.throwIfAborted();
	if (capabilities.immediateGet !== true || !navigator.userActivation?.isActive)
		return { status: "unsupported" };
	try {
		return await performPasskeySignIn({ signal, immediate: true }, fetcher);
	} catch (cause) {
		signal.throwIfAborted();
		if (cause instanceof DOMException && cause.name === "NotSupportedError")
			return { status: "unsupported" };
		throw cause;
	}
}

async function performPasskeySignIn(
	{
		signal,
		authenticator,
		immediate = false,
	}: { signal: AbortSignal; authenticator?: "hybrid"; immediate?: boolean },
	fetcher: (url: string, init?: RequestInit) => Promise<Response>,
): Promise<ImmediatePasskeySignInResult> {
	signal.throwIfAborted();
	if (
		!globalThis.isSecureContext ||
		typeof PublicKeyCredential === "undefined" ||
		typeof PublicKeyCredential.parseRequestOptionsFromJSON !== "function" ||
		typeof PublicKeyCredential.prototype.toJSON !== "function" ||
		typeof navigator === "undefined" ||
		typeof navigator.credentials?.get !== "function"
	)
		throw new Error(
			"Passkeys are unavailable in this browser. Use a supported browser on HTTPS or localhost.",
		);

	async function request(path: string, body?: Record<string, unknown>): Promise<unknown> {
		signal.throwIfAborted();
		const response = await fetcher(`/api/v1/account/${path}`, {
			credentials: "include",
			referrerPolicy: "same-origin",
			method: body ? "POST" : "GET",
			// Once verification is posted, let its cookie response finish. Sign-out
			// can drain this operation before revoking the resulting session.
			...(body ? {} : { signal }),
			headers: {
				accept: "application/json",
				...(body ? { "content-type": "application/json" } : {}),
			},
			...(body ? { body: JSON.stringify(body) } : { cache: "no-store" as const }),
		});
		signal.throwIfAborted();
		const value: unknown = await response.json().catch(() => null);
		signal.throwIfAborted();
		if (!response.ok) {
			const code = record(value)
				? record(value.error)
					? value.error.code
					: value.code
				: undefined;
			if (path === "passkey/authentication-verify" && code === "PASSKEY_NOT_FOUND")
				throw new Error(
					"This passkey is not registered to an account. Try another passkey or create a new account.",
				);
			if (code === "passkey_origin_not_allowed")
				throw new DOMException(
					"Passkeys are unavailable on this address. Open your account site and try again.",
					"NotSupportedError",
				);
			if (
				path === "passkey/authentication-verify" &&
				["AUTHENTICATION_FAILED", "CHALLENGE_NOT_FOUND"].includes(String(code))
			)
				throw new Error("Your passkey could not be verified. Try signing in again.");
			throw new Error("The account service could not complete your passkey request. Try again.");
		}
		return value;
	}

	async function session(): Promise<VegakeyEmailUser | null> {
		const value = await request("session");
		return readAccountIdentitySession(value);
	}

	const [previous, options] = await Promise.all([
		session(),
		request("passkey/authentication-options"),
	]);
	let publicKey: PublicKeyCredentialRequestOptions & { hints?: string[] };
	try {
		if (!record(options)) throw new Error();
		publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(
			options as unknown as PublicKeyCredentialRequestOptionsJSON,
		);
		publicKey.userVerification = "required";
		// This requests browser-owned phone pairing. Hints cannot force a QR screen:
		// the browser may first show known passkeys, a chooser or Bluetooth setup.
		// Keep the server's credential scope intact, including discoverable requests.
		if (authenticator === "hybrid") publicKey = { ...publicKey, hints: ["hybrid"] };
	} catch {
		throw new Error("The account service returned invalid passkey options. Try again.");
	}
	signal.throwIfAborted();
	if (
		immediate &&
		(!navigator.userActivation?.isActive || (publicKey.allowCredentials?.length ?? 0) > 0)
	)
		return { status: "unsupported" };
	let credential: Credential | null;
	try {
		// Immediate UI cannot accept AbortSignal. Ownership is checked before verification.
		const nativeRequest: CredentialRequestOptions & { uiMode?: "immediate" } = immediate
			? { publicKey, uiMode: "immediate" }
			: { publicKey, signal, mediation: "required" };
		credential = await navigator.credentials.get(nativeRequest);
	} catch (cause) {
		signal.throwIfAborted();
		if (immediate && record(cause) && cause.name === "NotAllowedError")
			return { status: "not-completed" };
		throw cause;
	}
	signal.throwIfAborted();
	if (immediate && credential === null) return { status: "not-completed" };
	if (credential === null)
		throw new DOMException("Passkey sign-in did not complete.", "NotAllowedError");
	if (!(credential instanceof PublicKeyCredential) || typeof credential.toJSON !== "function")
		throw new Error("Your device did not complete passkey sign-in. Try again.");
	const response: unknown = credential.toJSON();
	if (!record(response)) throw new Error("Your browser returned an invalid passkey. Try again.");
	const result = await request("passkey/authentication-verify", { response });
	if (!record(result) || result.verified !== true)
		throw new Error("The account service did not confirm passkey sign-in. Try again.");
	const confirmed = await session();
	if (!confirmed || (previous !== null && !sameVegakeyAccount(previous, confirmed)))
		throw new Error("Your signed-in account could not be confirmed. Try again.");
	signal.throwIfAborted();
	rememberAccountPasskey();
	return { status: "authenticated", user: confirmed };
}
