import { PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";
import type { VegakeyEmailUser } from "./accounts-email";
import { readAccountIdentitySession, sameVegakeyAccount } from "./account-identity";
import { createAccountWalletService } from "./account-wallet";
import {
	AccountWalletSetupTimeoutError,
	withAccountWalletSetupTimeout,
} from "./account-wallet-setup";
import { rememberAccountPasskey } from "./account-passkey-hint";
function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cancelled(): Error {
	return new Error("Passkey creation was cancelled. Try again when you are ready.");
}

function checkSignal(signal: AbortSignal): void {
	if (signal.aborted) throw cancelled();
}

export class AccountPasskeyWalletPendingError extends Error {
	constructor(
		readonly credentialId: string,
		readonly expectedIdentity: VegakeyEmailUser,
		private readonly resumeOperation: (input: { signal: AbortSignal }) => Promise<VegakeyEmailUser>,
		cause?: unknown,
	) {
		super(
			cause instanceof AccountWalletSetupTimeoutError ||
				cause instanceof AccountPasskeyWalletPendingError
				? cause.message
				: "Your passkey was created. Finish setting up its wallet to continue.",
			{ cause },
		);
		this.name = "AccountPasskeyWalletPendingError";
	}
	resume(input: { signal: AbortSignal }): Promise<VegakeyEmailUser> {
		return this.resumeOperation(input);
	}
}

type AccountPasskeyEnrollment = {
	options: Record<string, unknown>;
	credentialId: string;
	expectedIdentity: VegakeyEmailUser;
};

/** Confirms the enrolled cookie identity without requesting wallet authority. */
export async function confirmAccountPasskeyEnrollment(
	{ credentialId, expectedIdentity }: AccountPasskeyEnrollment,
	confirmationSignal: AbortSignal,
	fetcher: (url: string, init?: RequestInit) => Promise<Response>,
): Promise<VegakeyEmailUser> {
	async function confirm({ signal }: { signal: AbortSignal }): Promise<VegakeyEmailUser> {
		try {
			signal.throwIfAborted();
			const response = await fetcher("/api/v1/account/session", {
				credentials: "include",
				referrerPolicy: "same-origin",
				cache: "no-store",
				method: "GET",
				headers: { accept: "application/json" },
				signal,
			});
			const value: unknown = await response.json().catch(() => null);
			signal.throwIfAborted();
			const user = response.ok ? readAccountIdentitySession(value) : null;
			if (
				!user ||
				!sameVegakeyAccount(user, expectedIdentity) ||
				(expectedIdentity.email === null && user.email !== null)
			)
				throw new Error("Your account changed. Sign in to the original account to continue.");
			return user;
		} catch (cause) {
			throw new AccountPasskeyWalletPendingError(credentialId, expectedIdentity, confirm, cause);
		}
	}
	return confirm({ signal: confirmationSignal });
}

/** Finishes the wallet for the persisted credential without enrolling another key. */
export async function finishAccountPasskeyWallet(
	enrollment: AccountPasskeyEnrollment,
	signal: AbortSignal,
	fetcher: (url: string, init?: RequestInit) => Promise<Response>,
): Promise<VegakeyEmailUser> {
	const { expectedIdentity, credentialId } = enrollment;
	async function resume(input: { signal: AbortSignal }): Promise<VegakeyEmailUser> {
		try {
			return await withAccountWalletSetupTimeout(input.signal, async (setupSignal) => {
				setupSignal.throwIfAborted();
				const response = await fetcher("/api/v1/account/session", {
					credentials: "include",
					referrerPolicy: "same-origin",
					cache: "no-store",
					method: "GET",
					headers: { accept: "application/json" },
					signal: setupSignal,
				});
				setupSignal.throwIfAborted();
				const value: unknown = await response.json().catch(() => null);
				setupSignal.throwIfAborted();
				const user = response.ok ? readAccountIdentitySession(value) : null;
				if (
					!user ||
					!sameVegakeyAccount(user, expectedIdentity) ||
					(expectedIdentity.email === null && user.email !== null)
				)
					throw new Error(
						"Your account changed during this request. Sign in to the original account to finish wallet setup.",
					);
				const service = createAccountWalletService(fetcher);
				const existing = await service.getWallet({
					expectedIdentity: user,
					signal: setupSignal,
				});
				setupSignal.throwIfAborted();
				// Secondary enrollment cannot replace the existing immutable wallet root.
				if (!existing)
					await service.connect({ expectedIdentity: user, credentialId, signal: setupSignal });
				setupSignal.throwIfAborted();
				return user;
			});
		} catch (cause) {
			throw new AccountPasskeyWalletPendingError(credentialId, expectedIdentity, resume, cause);
		}
	}
	return resume({ signal });
}

/** Enrolls a passkey and establishes its program wallet for the confirmed cookie account. */
export async function createEmailAccountPasskey(
	input: {
		signal: AbortSignal;
		expectedIdentity?: VegakeyEmailUser;
		authenticator?: "hybrid";
		algorithm?: PasskeyWalletAlgorithm.MlDsa44;
	},
	fetcher: (url: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<void> {
	const enrollment = await performAccountPasskeyCreation(input, fetcher);
	await finishAccountPasskeyWallet(enrollment, input.signal, fetcher);
}

/** Enrolls a confirmed account passkey. Wallet connection requires separate approval. */
export async function registerEmailAccountPasskey(
	input: {
		signal: AbortSignal;
		expectedIdentity?: VegakeyEmailUser;
		authenticator?: "hybrid";
		algorithm?: PasskeyWalletAlgorithm.MlDsa44;
	},
	fetcher: (url: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<{ user: VegakeyEmailUser; credentialId: string }> {
	const enrollment = await performAccountPasskeyCreation(input, fetcher);
	return {
		user: await confirmAccountPasskeyEnrollment(enrollment, input.signal, fetcher),
		credentialId: enrollment.credentialId,
	};
}

/** Shared native creation ceremony for authenticated enrollment and explicit signup. */
export async function performAccountPasskeyCreation(
	{
		signal,
		expectedIdentity,
		authenticator,
		algorithm,
	}: {
		signal: AbortSignal;
		expectedIdentity?: VegakeyEmailUser;
		authenticator?: "hybrid";
		algorithm?: PasskeyWalletAlgorithm.MlDsa44;
	},
	fetcher: (url: string, init?: RequestInit) => Promise<Response>,
	signup = false,
): Promise<AccountPasskeyEnrollment> {
	checkSignal(signal);
	if (
		!globalThis.isSecureContext ||
		typeof PublicKeyCredential === "undefined" ||
		typeof PublicKeyCredential.parseCreationOptionsFromJSON !== "function" ||
		typeof PublicKeyCredential.prototype.toJSON !== "function" ||
		typeof navigator === "undefined" ||
		typeof navigator.credentials?.create !== "function"
	) {
		throw new Error(
			"Passkeys are unavailable in this browser. Use a supported browser on HTTPS or localhost.",
		);
	}

	async function request(path: string, body?: Record<string, unknown>): Promise<unknown> {
		checkSignal(signal);
		let response: Response;
		try {
			response = await fetcher(`/api/v1/account/passkey/${path}`, {
				credentials: "include",
				// Preserve the browser origin for GET verification behind the account proxy.
				referrerPolicy: "same-origin",
				method: body ? "POST" : "GET",
				...(body ? {} : { signal }),
				headers: {
					accept: "application/json",
					...(body ? { "content-type": "application/json" } : {}),
				},
				...(body ? { body: JSON.stringify(body) } : { cache: "no-store" as const }),
			});
		} catch {
			checkSignal(signal);
			throw new Error("Passkey creation is unavailable. Check your connection and try again.");
		}
		if (!body) checkSignal(signal);
		if (!response.ok) {
			if (response.status === 401 || response.status === 403)
				throw new Error(
					signup
						? "Your account changed. Close this request and try again."
						: "Sign in again before creating a passkey.",
				);
			throw new Error("The account service could not create your passkey. Try again.");
		}
		const value: unknown = await response.json().catch(() => null);
		if (!body) checkSignal(signal);
		return value;
	}

	async function confirmIdentity() {
		checkSignal(signal);
		const response = await fetcher("/api/v1/account/session", {
			credentials: "include",
			referrerPolicy: "same-origin",
			cache: "no-store",
			method: "GET",
			headers: { accept: "application/json" },
			signal,
		});
		const result: unknown = await response.json().catch(() => null);
		checkSignal(signal);
		const user = response.ok ? readAccountIdentitySession(result) : null;
		if (!user || (expectedIdentity && !sameVegakeyAccount(expectedIdentity, user)))
			throw new Error(
				"Your account changed during this request. Reload your account and try again.",
			);
		expectedIdentity = user;
	}
	if (!signup) await confirmIdentity();
	const query = new URLSearchParams();
	if (authenticator === "hybrid") query.set("authenticator", authenticator);
	if (algorithm) query.set("algorithm", algorithm);
	const path = signup ? "signup-options" : "registration-options";
	const options = await request(`${path}${query.size ? `?${query}` : ""}`);
	if (
		algorithm &&
		(!record(options) ||
			!Array.isArray(options.pubKeyCredParams) ||
			options.pubKeyCredParams.length !== 1 ||
			options.pubKeyCredParams[0]?.alg !== -48)
	) {
		throw new Error("The account service did not request a wallet passkey. Try again.");
	}
	let publicKey: PublicKeyCredentialCreationOptions;
	try {
		if (!record(options)) throw new Error();
		publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(
			options as unknown as PublicKeyCredentialCreationOptionsJSON,
		);
	} catch {
		throw new Error("The account service returned invalid passkey options. Try again.");
	}
	// Enable client-side key protection when supported. Do not evaluate a PRF
	// during registration: credential.toJSON() is sent to the account service.
	publicKey = {
		...publicKey,
		extensions: { ...publicKey.extensions, prf: {} } as AuthenticationExtensionsClientInputs,
	};
	if (signup) {
		const handle = record(options) && record(options.user) ? options.user.id : null;
		let id: string;
		try {
			if (typeof handle !== "string" || !handle) throw new Error();
			id = atob(handle.replace(/-/g, "+").replace(/_/g, "/"));
			if (!id) throw new Error();
		} catch {
			throw new Error("The account service returned an invalid account handle. Try again.");
		}
		expectedIdentity = { id, email: null, name: "Your account" };
	} else await confirmIdentity();
	checkSignal(signal);
	let credential: Credential | null;
	try {
		credential = await navigator.credentials.create({ publicKey, signal });
	} catch (error) {
		checkSignal(signal);
		if (record(error) && error.name === "InvalidStateError")
			throw new Error(
				"This device already has a passkey for this account. Use your saved passkey to sign in.",
				{ cause: error },
			);
		if (record(error) && (error.name === "NotAllowedError" || error.name === "AbortError"))
			throw cancelled();
		throw new Error("Your device could not create a passkey. Try again in a supported browser.", {
			cause: error,
		});
	}
	checkSignal(signal);
	if (!credential) throw cancelled();
	if (!(credential instanceof PublicKeyCredential) || typeof credential.toJSON !== "function")
		throw new Error("Your browser returned an invalid passkey. Try again.");
	let response: unknown;
	try {
		response = credential.toJSON();
	} catch {
		throw new Error("Your browser could not send the passkey. Try again.");
	}
	if (!record(response) || typeof response.id !== "string" || !response.id)
		throw new Error("Your browser returned an invalid passkey. Try again.");
	if (!signup) await confirmIdentity();
	const result = await request(signup ? "signup-verify" : "registration-verify", { response });
	if (!record(result) || result.verified !== true)
		throw new Error("The account service did not confirm your passkey. Try again.");
	if (typeof response.id !== "string" || !response.id || !expectedIdentity || !record(options))
		throw new Error("The account service did not identify your created passkey.");
	if (!signal.aborted) rememberAccountPasskey();
	return { options, credentialId: response.id, expectedIdentity };
}
