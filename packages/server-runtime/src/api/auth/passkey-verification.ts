import { getLiveSessionFromCtx } from "./session";
import { randomBytes } from "node:crypto";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { APIError, createAuthEndpoint } from "better-auth/api";
import type {
	AccountPasskeyAuthorityStore,
	AuthorityKey,
	AuthoritySession,
} from "./passkey-authority-store";
import { verifyNativePasskeyAuthentication } from "./native-passkey";
import { accountCanUsePasskeys, type AccountPasskeyConfig } from "./passkeys";

const TTL = 300_000;
interface VerificationBody {
	id?: unknown;
	expectedAccountId?: unknown;
	response?: AuthenticationResponseJSON;
}
interface PendingVerification extends AuthoritySession {
	key: AuthorityKey;
	challenge: string;
	expiresAt: number;
	action: "verify-account-passkey";
}

export function sameAuthorityKey(a: AuthorityKey, b: AuthorityKey): boolean {
	return (
		a.id === b.id &&
		a.userId === b.userId &&
		a.credentialID === b.credentialID &&
		a.publicKey === b.publicKey
	);
}

export function passkeyVerificationRejected(): APIError {
	return new APIError("UNAUTHORIZED", {
		code: "passkey_verification_not_accepted",
		message: "Passkey verification was not accepted. Try again.",
	});
}

/** A separate assertion updates this cookie session. It never authenticates another account. */
export function createAccountPasskeyVerificationEndpoints(
	config: AccountPasskeyConfig,
	store?: AccountPasskeyAuthorityStore,
) {
	return {
		passkeyVerificationOptions: createAuthEndpoint(
			"/passkey/verification-options",
			{ method: "POST" },
			async (ctx) => {
				const origin = ctx.headers?.get("origin") ?? "";
				if (!config.origins.includes(origin)) throw new APIError("FORBIDDEN");
				const session = await getLiveSessionFromCtx(ctx, { disableCookieCache: true });
				const body = ctx.body as VerificationBody | undefined;
				if (
					!store ||
					!session ||
					!accountCanUsePasskeys(session.user) ||
					session.session.userId !== session.user.id ||
					body?.expectedAccountId !== session.user.id ||
					typeof body.id !== "string" ||
					!body.id
				)
					throw passkeyVerificationRejected();
				const binding = { accountId: session.user.id, sessionId: session.session.id, origin };
				await store.snapshot(binding).catch(() => {
					throw passkeyVerificationRejected();
				});
				const key = await ctx.context.adapter.findOne<AuthorityKey>({
					model: "passkey",
					where: [
						{ field: "id", value: body.id },
						{ field: "userId", value: session.user.id },
					],
				});
				if (!key) throw passkeyVerificationRejected();
				const challenge = randomBytes(32).toString("base64url");
				const token = randomBytes(32).toString("base64url");
				const expiresAt = new Date(Date.now() + TTL);
				const pending: PendingVerification = {
					...binding,
					key,
					challenge,
					expiresAt: expiresAt.getTime(),
					action: "verify-account-passkey",
				};
				await ctx.context.internalAdapter.createVerificationValue({
					identifier: `passkey-verification:${token}`,
					expiresAt,
					value: JSON.stringify(pending),
				});
				const cookie = ctx.context.createAuthCookie("passkey_verification", {
					maxAge: TTL / 1000,
					httpOnly: true,
				});
				await ctx.setSignedCookie(cookie.name, token, ctx.context.secret, cookie.attributes);
				return ctx.json({
					challenge,
					rpId: config.rpID,
					userVerification: "required",
					timeout: TTL,
					allowCredentials: [{ id: key.credentialID, type: "public-key" }],
				});
			},
		),
		passkeyVerificationVerify: createAuthEndpoint(
			"/passkey/verification-verify",
			{ method: "POST" },
			async (ctx) => {
				const cookie = ctx.context.createAuthCookie("passkey_verification", {
					maxAge: TTL / 1000,
					httpOnly: true,
				});
				const token = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
				const record = token
					? await ctx.context.internalAdapter.consumeVerificationValue(
							`passkey-verification:${token}`,
						)
					: null;
				ctx.setCookie(cookie.name, "", { ...cookie.attributes, maxAge: 0 });
				try {
					const origin = ctx.headers?.get("origin") ?? "";
					const session = await getLiveSessionFromCtx(ctx, { disableCookieCache: true });
					const body = ctx.body as VerificationBody | undefined;
					if (!store || !record || record.expiresAt.getTime() <= Date.now())
						throw passkeyVerificationRejected();
					const pending = JSON.parse(record.value) as PendingVerification;
					if (
						!session ||
						!accountCanUsePasskeys(session.user) ||
						session.session.userId !== session.user.id ||
						!config.origins.includes(origin) ||
						origin !== pending.origin ||
						pending.accountId !== session.user.id ||
						pending.sessionId !== session.session.id ||
						body?.expectedAccountId !== session.user.id ||
						body.id !== pending.key.id ||
						!body.response ||
						pending.action !== "verify-account-passkey" ||
						pending.expiresAt !== record.expiresAt.getTime()
					)
						throw passkeyVerificationRejected();
					const key = await ctx.context.adapter.findOne<AuthorityKey>({
						model: "passkey",
						where: [
							{ field: "id", value: body.id },
							{ field: "userId", value: session.user.id },
						],
					});
					if (!key || !sameAuthorityKey(key, pending.key)) throw passkeyVerificationRejected();
					const verified = await verifyNativePasskeyAuthentication({
						response: body.response,
						expectedChallenge: pending.challenge,
						expectedOrigin: origin,
						expectedRPID: config.rpID,
						credential: {
							id: key.credentialID,
							publicKey: Buffer.from(key.publicKey, "base64"),
							counter: key.counter,
						},
					});
					await store.verify(
						{ accountId: session.user.id, sessionId: session.session.id, origin },
						key,
						verified.authenticationInfo.newCounter,
						record.expiresAt,
					);
					return ctx.json({ verified: true, id: key.id });
				} catch {
					throw passkeyVerificationRejected();
				}
			},
		),
	};
}
