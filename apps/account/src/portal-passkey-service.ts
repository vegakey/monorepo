import {
	createEmailAccountPasskey,
	createPasskeyAccount,
	signInEmailAccountPasskey,
	tryImmediateAccountPasskeySignIn,
	readAccountIdentitySession,
	sameVegakeyAccount,
	type VegakeyEmailUser,
} from "@vegakey/widget";
import type { PortalPasskey, PortalPasskeyService } from "./AccountPortal";
import { accountWalletFetch } from "./account-network";

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function timestamp(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 8.64e15;
}

function optionalLabel(value: unknown): boolean {
	return value == null || (typeof value === "string" && Boolean(value.trim()));
}

function passkeyMetadata(key: Record<string, unknown>): boolean {
	return (
		(key.lastUsedAt == null || timestamp(key.lastUsedAt)) &&
		(key.lastVerifiedAt == null || timestamp(key.lastVerifiedAt)) &&
		["isMain", "isCurrent", "canManage"].every(
			(field) => key[field] === undefined || typeof key[field] === "boolean",
		) &&
		optionalLabel(key.authenticatorName) &&
		optionalLabel(key.aaguid) &&
		(key.deviceType == null ||
			key.deviceType === "singleDevice" ||
			key.deviceType === "multiDevice") &&
		(key.backedUp == null || typeof key.backedUp === "boolean") &&
		(key.removable === undefined || typeof key.removable === "boolean") &&
		(key.transports === undefined ||
			(Array.isArray(key.transports) &&
				key.transports.every((value) => typeof value === "string" && Boolean(value.trim()))))
	);
}

/** Uses the email-account cookie, independently of hosted approval or wallet sessions. */
export function createPortalPasskeyService(
	fetcher: (url: string, init?: RequestInit) => Promise<Response> = accountWalletFetch,
): PortalPasskeyService {
	async function request(
		path: string,
		signal: AbortSignal,
		body?: Record<string, unknown>,
		commit = false,
	) {
		signal.throwIfAborted();
		const response = await fetcher(`/api/v1/account/${path}`, {
			credentials: "include",
			// Passkey GETs need the browser origin even under the page's no-referrer policy.
			referrerPolicy: "same-origin",
			method: body ? "POST" : "GET",
			...(commit ? {} : { signal }),
			headers: {
				accept: "application/json",
				...(body ? { "content-type": "application/json" } : {}),
			},
			...(body ? { body: JSON.stringify(body) } : { cache: "no-store" as const }),
		});
		if (!commit) signal.throwIfAborted();
		const value: unknown = await response.json().catch(() => null);
		if (!commit) signal.throwIfAborted();
		if (!response.ok) {
			const code = record(value)
				? record(value.error)
					? value.error.code
					: value.code
				: undefined;
			if (code === "main_verification_required")
				throw new Error(
					"Verify your main passkey before managing your passkeys. Try again after verification.",
				);
			if (code === "passkey_removal_unavailable")
				throw new Error(
					"Passkey removal is unavailable until your account is linked to a wallet that supports onchain revocation.",
				);
			if (code === "passkey_origin_not_allowed")
				throw new Error(
					"Passkeys are unavailable on this address. Open your account site and try again.",
				);
			throw new Error("The account service could not complete your passkey request. Try again.");
		}
		return value;
	}

	async function session(signal: AbortSignal): Promise<VegakeyEmailUser | null> {
		const value = await request("session", signal);
		return readAccountIdentitySession(value);
	}

	async function requireSession(
		signal: AbortSignal,
		expectedEmail?: string,
		expectedIdentity?: VegakeyEmailUser,
	) {
		const user = await session(signal);
		if (!user) throw new Error("Sign in before managing your passkeys.");
		if (
			(expectedIdentity !== undefined && !sameVegakeyAccount(user, expectedIdentity)) ||
			(expectedEmail !== undefined && user.email !== expectedEmail)
		)
			throw new Error(
				"Your account changed during this request. Reload your account and try again.",
			);
		return user;
	}

	async function confirm(user: VegakeyEmailUser, signal: AbortSignal) {
		const current = await session(signal);
		if (!current || !sameVegakeyAccount(current, user))
			throw new Error(
				"Your account changed during this request. Reload your account and try again.",
			);
	}

	return {
		tryImmediateSignIn({ signal = new AbortController().signal } = {}) {
			return tryImmediateAccountPasskeySignIn({ signal }, fetcher);
		},
		createAccount({ signal = new AbortController().signal } = {}) {
			return createPasskeyAccount({ signal }, fetcher);
		},
		async signIn({ signal = new AbortController().signal } = {}) {
			return signInEmailAccountPasskey({ signal }, fetcher);
		},
		async signInWithPhone({ signal = new AbortController().signal } = {}) {
			return signInEmailAccountPasskey({ signal, authenticator: "hybrid" }, fetcher);
		},
		async list({ signal = new AbortController().signal, expectedEmail, expectedIdentity } = {}) {
			const user = await requireSession(signal, expectedEmail, expectedIdentity);
			const value = await request("passkeys", signal);
			if (
				!Array.isArray(value) ||
				!value.every(
					(key): key is PortalPasskey =>
						record(key) &&
						typeof key.id === "string" &&
						Boolean(key.id.trim()) &&
						typeof key.name === "string" &&
						Boolean(key.name.trim()) &&
						timestamp(key.createdAt) &&
						passkeyMetadata(key),
				) ||
				new Set(value.map((key) => key.id)).size !== value.length
			)
				throw new Error("The account service returned an invalid passkey list. Try again.");
			await confirm(user, signal);
			return value;
		},
		async create({
			signal = new AbortController().signal,
			expectedEmail,
			expectedIdentity,
			authenticator,
		} = {}) {
			const user = await requireSession(signal, expectedEmail, expectedIdentity);
			await createEmailAccountPasskey(
				{ signal, expectedIdentity: user, ...(authenticator ? { authenticator } : {}) },
				fetcher,
			);
			await confirm(user, signal);
		},
		async verify(
			id,
			{ signal = new AbortController().signal, expectedEmail, expectedIdentity } = {},
		) {
			if (!id.trim()) throw new Error("Choose a passkey to verify.");
			if (
				!globalThis.isSecureContext ||
				typeof PublicKeyCredential === "undefined" ||
				typeof PublicKeyCredential.parseRequestOptionsFromJSON !== "function" ||
				typeof PublicKeyCredential.prototype.toJSON !== "function" ||
				typeof navigator === "undefined" ||
				typeof navigator.credentials?.get !== "function"
			)
				throw new Error(
					"Passkey verification is unavailable in this browser. Use a supported secure browser.",
				);
			const user = await requireSession(signal, expectedEmail, expectedIdentity);
			const options = await request("passkey/verification-options", signal, {
				id,
				expectedAccountId: user.id,
			});
			if (
				!record(options) ||
				typeof options.challenge !== "string" ||
				!options.challenge.trim() ||
				!Array.isArray(options.allowCredentials) ||
				options.allowCredentials.length !== 1 ||
				!record(options.allowCredentials[0]) ||
				options.allowCredentials[0].type !== "public-key" ||
				typeof options.allowCredentials[0].id !== "string" ||
				!options.allowCredentials[0].id.trim()
			)
				throw new Error(
					"The account service returned invalid passkey verification options. Try again.",
				);
			const targetId = options.allowCredentials[0].id;
			const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(
				options as unknown as PublicKeyCredentialRequestOptionsJSON,
			);
			await confirm(user, signal);
			signal.throwIfAborted();
			const credential = await navigator.credentials.get({
				publicKey: { ...publicKey, userVerification: "required" },
				signal,
			});
			signal.throwIfAborted();
			if (!(credential instanceof PublicKeyCredential))
				throw new Error("Passkey verification did not complete. Try again.");
			const response = credential.toJSON();
			if (response.id !== targetId || response.type !== "public-key")
				throw new Error("The selected passkey did not complete this verification. Try again.");
			await confirm(user, signal);
			const result = await request("passkey/verification-verify", signal, {
				id,
				expectedAccountId: user.id,
				response,
			});
			if (!record(result) || result.verified !== true || result.id !== id)
				throw new Error("The account service did not confirm passkey verification. Try again.");
			await confirm(user, signal);
		},
		async remove(
			id,
			{ signal = new AbortController().signal, expectedEmail, expectedIdentity } = {},
		) {
			if (!id.trim()) throw new Error("Choose a passkey to remove.");
			if (
				!globalThis.isSecureContext ||
				typeof PublicKeyCredential === "undefined" ||
				typeof PublicKeyCredential.parseRequestOptionsFromJSON !== "function" ||
				typeof PublicKeyCredential.prototype.toJSON !== "function" ||
				typeof navigator === "undefined" ||
				typeof navigator.credentials?.get !== "function"
			)
				throw new Error(
					"Passkey removal is unavailable in this browser. Use a supported secure browser.",
				);
			const user = await requireSession(signal, expectedEmail, expectedIdentity);
			const options = await request("passkey/removal-options", signal, {
				id,
				expectedAccountId: user.id,
			});
			if (
				!record(options) ||
				typeof options.challenge !== "string" ||
				!options.challenge.trim() ||
				!Array.isArray(options.allowCredentials) ||
				options.allowCredentials.length !== 1 ||
				!record(options.allowCredentials[0]) ||
				options.allowCredentials[0].type !== "public-key" ||
				typeof options.allowCredentials[0].id !== "string" ||
				!options.allowCredentials[0].id.trim()
			)
				throw new Error("The account service returned invalid passkey removal options. Try again.");
			const targetId = options.allowCredentials[0].id;
			const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(
				options as unknown as PublicKeyCredentialRequestOptionsJSON,
			);
			await confirm(user, signal);
			signal.throwIfAborted();
			const credential = await navigator.credentials.get({
				publicKey: { ...publicKey, userVerification: "required" },
				signal,
			});
			signal.throwIfAborted();
			if (!(credential instanceof PublicKeyCredential))
				throw new Error("Passkey approval did not complete. Try again.");
			const response = credential.toJSON();
			if (response.id !== targetId || response.type !== "public-key")
				throw new Error("The selected passkey did not approve this removal. Try again.");
			await confirm(user, signal);
			// Once submitted, drain the remote operation even if this view is closed.
			const result = await request(
				"passkey/remove",
				signal,
				{
					id,
					expectedAccountId: user.id,
					response,
				},
				true,
			);
			if (signal.aborted)
				throw new Error(
					"Removal approval was canceled after submission. Reload your passkeys to check the result.",
				);
			const revocation = record(result) ? result.revocation : undefined;
			const removal = record(result) ? result.removal : undefined;
			if (removal !== undefined) {
				if (
					!record(result) ||
					result.status !== true ||
					revocation !== undefined ||
					!record(removal) ||
					removal.confirmed !== true ||
					removal.kind !== "sign-in" ||
					removal.passkeyId !== id
				)
					throw new Error("The account service did not confirm passkey removal. Try again.");
				await confirm(user, signal);
				return;
			}
			if (
				!record(result) ||
				result.status !== true ||
				!record(revocation) ||
				revocation.confirmed !== true ||
				revocation.commitment !== "finalized" ||
				![
					"programId",
					"genesisHash",
					"walletAddress",
					"credentialRecord",
					"operationId",
					"enrollmentVersion",
					"transactionId",
				].every((field) => {
					const value = revocation[field];
					return typeof value === "string" && Boolean(value.trim());
				})
			)
				throw new Error("The account service did not confirm passkey removal. Try again.");
			await confirm(user, signal);
		},
	};
}

export const portalPasskeyService = createPortalPasskeyService();
