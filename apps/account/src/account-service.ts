import {
	createEmailAccountPasskey,
	hasEmailAccountPasskey,
	hasRememberedAccount,
	isVegakeyEmailUser,
	isActiveVegakeyEmailUser,
	readAccountIdentitySession,
	rememberAccount,
	restoreRememberedAccount,
	sameVegakeyAccount,
	type EmailAuthAdapter,
	type VegakeyEmailUser,
} from "@vegakey/widget";
import { accountWalletFetch } from "./account-network";

export interface AccountService extends EmailAuthAdapter {
	signOut(): Promise<void>;
	startEmailLink?(input: { email: string; expectedAccountId?: string }): Promise<void>;
	verifyEmailLink?(input: {
		email: string;
		otp: string;
		expectedAccountId?: string;
	}): Promise<VegakeyEmailUser>;
	updateProfile(input: { name: string }): Promise<VegakeyEmailUser>;
	changePassword(input: {
		currentPassword: string;
		newPassword: string;
	}): Promise<VegakeyEmailUser | void>;
}

const paths = {
	start: "/api/v1/account/start",
	startEmailLink: "/api/v1/account/email/start",
	verifyEmailLink: "/api/v1/account/email/verify",
	verify: "/api/v1/account/verify",
	password: "/api/v1/account/password",
	session: "/api/v1/account/session",
	"sign-out": "/api/v1/account/sign-out",
	updateProfile: "/api/auth/update-user",
	changePassword: "/api/auth/change-password",
} as const;
type RequestPath = keyof typeof paths;

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function emailUser(value: unknown): value is VegakeyEmailUser & { id: string } {
	return isVegakeyEmailUser(value, true) && typeof value.id === "string";
}

function errorMessage(path: RequestPath, value: unknown): string {
	const code = record(value) ? (record(value.error) ? value.error.code : value.code) : undefined;
	if (path === "startEmailLink" || path === "verifyEmailLink") {
		if (code === "email_already_in_use" || code === "email_unavailable")
			return "This email is already used by another account.";
		if (code === "verification_resend_cooldown")
			return "Wait 30 seconds before requesting another code.";
		if (code === "email_link_not_accepted")
			return "Sign in with your passkey again and request a new email code.";
		return path === "verifyEmailLink"
			? "That code was not accepted. Request a new code and try again."
			: "Your email could not be added. Check the address and try again.";
	}
	if (path === "sign-out") return "Your account could not be signed out. Try again.";
	if (path === "updateProfile") return "Your profile could not be saved. Try again.";
	if (path === "changePassword") {
		const authCode = record(value) ? value.code : undefined;
		if (authCode === "INVALID_PASSWORD") return "Your current password was not accepted.";
		if (authCode === "PASSWORD_TOO_SHORT" || authCode === "PASSWORD_TOO_LONG")
			return "Use between 8 and 128 characters for your new password.";
		if (authCode === "CREDENTIAL_ACCOUNT_NOT_FOUND")
			return "This account does not have a password to change.";
		return "Your password could not be changed. Try again.";
	}
	if (code === "verification_resend_cooldown")
		return "Wait 30 seconds before requesting another code.";
	if (code === "invalid_email") return "Enter a valid email address.";
	if (code === "verification_required") return "Verify this email before creating its password.";
	if (code === "auth_unavailable")
		return "Email sign-in is temporarily unavailable. Try again later.";
	if (path === "verify")
		return "That verification code was not accepted. Request a new code and try again.";
	if (path === "password") return "Email or password was not accepted. Check both and try again.";
	return "The account service is unavailable. Try again later.";
}

/** Cookie-backed email identity. This service does not issue a Solana account session. */
export function createAccountService(
	fetcher: (url: string, init?: RequestInit) => Promise<Response> = accountWalletFetch,
): AccountService {
	async function request(path: RequestPath, body?: Record<string, unknown>): Promise<unknown> {
		let response: Response;
		try {
			response = await fetcher(paths[path], {
				credentials: "include",
				...(!body ? { cache: "no-store" as const } : {}),
				method: body ? "POST" : "GET",
				headers: {
					accept: "application/json",
					...(body ? { "content-type": "application/json" } : {}),
				},
				...(body ? { body: JSON.stringify(body) } : {}),
			});
		} catch {
			throw new Error(
				path === "sign-out"
					? "Your account could not be signed out. Check your connection and try again."
					: "The account service is unavailable. Check your connection and try again.",
			);
		}
		const value: unknown = await response.json().catch(() => null);
		if (!response.ok) throw new Error(errorMessage(path, value));
		if (!record(value))
			throw new Error("The account service returned an invalid response. Try again later.");
		return value;
	}

	async function mutation(
		path: "verify" | "password",
		body: Record<string, unknown>,
	): Promise<void> {
		const value = await request(path, body);
		if (
			!record(value) ||
			(value.status !== true && (typeof value.token !== "string" || !value.token.trim()))
		)
			throw new Error("The account service did not confirm sign-in. Try again.");
	}

	async function getSession(): Promise<VegakeyEmailUser | null> {
		void restoreRememberedAccount();
		const value = await request("session");
		const user = readAccountIdentitySession(value);
		if (!user || !isActiveVegakeyEmailUser(user)) return null;
		rememberAccount();
		return user;
	}

	async function requireSession(): Promise<VegakeyEmailUser> {
		const user = await getSession();
		if (!user) throw new Error("Sign in before changing your account.");
		return user;
	}

	return {
		verificationMode: "sign-in",
		hasRememberedAccount,
		hasPasskey: (input) => hasEmailAccountPasskey(input, fetcher),
		createPasskey: (input) => createEmailAccountPasskey(input, fetcher),
		async start(input) {
			const value = await request("start", { ...input, method: "email-code" });
			if (!record(value) || (value.next !== "password" && value.next !== "verification"))
				throw new Error("The account service returned an invalid sign-in step.");
			return { next: value.next };
		},
		verify: (input) => mutation("verify", input),
		password: (input) => mutation("password", input),
		getSession,
		async startEmailLink({ email, expectedAccountId }) {
			const previous = await requireSession();
			if (!previous.id || (expectedAccountId && previous.id !== expectedAccountId))
				throw new Error("Your account changed. Reload and try again.");
			if (previous.email) throw new Error("Your account already has an email address.");
			const value = await request("startEmailLink", { email, expectedAccountId: previous.id });
			if (!record(value) || value.status !== true)
				throw new Error("The account service did not confirm email delivery.");
			const confirmed = await getSession();
			if (!confirmed || !sameVegakeyAccount(previous, confirmed))
				throw new Error("Your account changed. Reload and try again.");
		},
		async verifyEmailLink({ email, otp, expectedAccountId }) {
			const previous = await requireSession();
			if (!previous.id || (expectedAccountId && previous.id !== expectedAccountId))
				throw new Error("Your account changed. Reload and try again.");
			if (previous.email) throw new Error("Your account already has an email address.");
			const value = await request("verifyEmailLink", {
				email,
				otp,
				expectedAccountId: previous.id,
			});
			if (!record(value) || value.status !== true)
				throw new Error("The account service did not confirm your email.");
			const confirmation = await request("session");
			const confirmed =
				record(confirmation) &&
				record(confirmation.user) &&
				confirmation.user.emailVerified === true &&
				emailUser(confirmation.user)
					? readAccountIdentitySession(confirmation)
					: null;
			if (
				!confirmed ||
				!isActiveVegakeyEmailUser(confirmed) ||
				!sameVegakeyAccount(previous, confirmed) ||
				confirmed.email !== email
			)
				throw new Error("Your email update could not be confirmed. Reload and try again.");
			return confirmed;
		},
		async updateProfile({ name }) {
			const previous = await requireSession();
			const value = await request("updateProfile", { name });
			if (!record(value) || value.status !== true)
				throw new Error("The account service did not confirm your profile update.");
			const confirmed = await getSession();
			if (!confirmed || !sameVegakeyAccount(previous, confirmed) || confirmed.name !== name)
				throw new Error(
					"Your updated profile could not be confirmed. Reload your account and try again.",
				);
			return confirmed;
		},
		async changePassword({ currentPassword, newPassword }) {
			const previous = await requireSession();
			if (!previous.email) throw new Error("Add an email before changing your password.");
			const value = await request("changePassword", {
				currentPassword,
				newPassword,
				revokeOtherSessions: true,
			});
			if (
				!record(value) ||
				(value.token !== null && (typeof value.token !== "string" || !value.token.trim())) ||
				!emailUser(value.user) ||
				!sameVegakeyAccount(previous, value.user)
			)
				throw new Error("The account service did not confirm your password change.");
			const confirmed = await getSession();
			if (!confirmed || !sameVegakeyAccount(previous, confirmed))
				throw new Error(
					"Your account session could not be confirmed after changing your password. Sign in again.",
				);
			return confirmed;
		},
		async signOut() {
			const value = await request("sign-out", {});
			if (!record(value) || value.status !== true)
				throw new Error("The account service did not confirm sign-out. Try again.");
			if ((await getSession()) !== null)
				throw new Error("Your account is still signed in. Try signing out again.");
		},
	};
}

export const accountService = createAccountService();
export default accountService;
