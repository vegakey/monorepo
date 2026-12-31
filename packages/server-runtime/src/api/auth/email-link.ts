import { getLiveSessionFromCtx } from "./session";
import { createHash, randomBytes, randomInt } from "node:crypto";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import type { Pool } from "pg";
import type { VegakeyEmailOtpSender } from "./email";

// Adding a recovery method requires a recent authentication, not session refresh.
export const EMAIL_LINK_FRESH_AGE_MS = 15 * 60_000;
const TTL_MS = 10 * 60_000;

interface EmailLinkBody {
	email?: unknown;
	otp?: unknown;
	expectedAccountId?: unknown;
}

export interface EmailLinkStore {
	/** Recheck the live session and no-email identity and enforce unique email atomically. */
	link(input: { userId: string; sessionId: string; email: string; expiresAt: Date }): Promise<void>;
}

export function createPostgresEmailLinkStore(pool: Pool): EmailLinkStore {
	return {
		async link({ userId, sessionId, email, expiresAt }) {
			const client = await pool.connect();
			try {
				await client.query("BEGIN");
				const session = await client.query(
					`SELECT "id" FROM "session" WHERE "id" = $1 AND "userId" = $2 FOR UPDATE`,
					[sessionId, userId],
				);
				if (session.rowCount !== 1) throw rejected();
				const updated = await client.query(
					`UPDATE "user" SET "email" = $1, "emailVerified" = true, "updatedAt" = now()
					 WHERE "id" = $2 AND "email" IS NULL AND "emailVerified" = false
					 AND $4::timestamptz > clock_timestamp()
					 AND EXISTS (SELECT 1 FROM "session" WHERE "id" = $3 AND "userId" = $2
					   AND "expiresAt" > clock_timestamp()
					   AND "createdAt" > clock_timestamp() - interval '15 minutes')`,
					[email, userId, sessionId, expiresAt],
				);
				if (updated.rowCount !== 1) throw rejected();
				await client.query("COMMIT");
			} catch (error) {
				await client.query("ROLLBACK");
				if ((error as { code?: string }).code === "23505") throw emailUnavailable();
				throw error;
			} finally {
				client.release();
			}
		},
	};
}

/** A separate OTP purpose never creates an account or replaces the cookie identity. */
export function createAccountEmailLinkPlugin(config: {
	origins: readonly string[];
	store: EmailLinkStore;
	send: VegakeyEmailOtpSender;
}): BetterAuthPlugin {
	return {
		id: "vegakey-email-link",
		rateLimit: [{ pathMatcher: (path) => path.startsWith("/email-link/"), window: 60, max: 5 }],
		endpoints: {
			startAccountEmailLink: createAuthEndpoint(
				"/email-link/start",
				{ method: "POST" },
				async (ctx) => {
					const origin = ctx.headers?.get("origin") ?? "";
					if (!config.origins.includes(origin)) throw new APIError("FORBIDDEN");
					const session = await getLiveSessionFromCtx(ctx, { disableCookieCache: true });
					if (!eligible(session)) throw rejected();
					const body = ctx.body as EmailLinkBody | undefined;
					requireExpectedAccount(body?.expectedAccountId, session!.user.id);
					const email = normalizedEmail(body?.email);
					if (await ctx.context.internalAdapter.findUserByEmail(email)) throw emailUnavailable();
					const token = randomBytes(32).toString("base64url");
					const otp = randomInt(0, 1_000_000).toString().padStart(6, "0");
					const identifier = `email-link:${token}`;
					await ctx.context.internalAdapter.createVerificationValue({
						identifier,
						value: JSON.stringify({
							type: "account-email-link",
							userId: session!.user.id,
							sessionId: session!.session.id,
							origin,
							email,
							digest: digest(token, otp),
						}),
						expiresAt: new Date(Date.now() + TTL_MS),
					});
					try {
						await config.send({ email, otp, type: "email-verification" });
					} catch {
						await ctx.context.internalAdapter.consumeVerificationValue(identifier);
						throw new APIError("SERVICE_UNAVAILABLE", {
							message: "The verification email could not be sent.",
						});
					}
					const cookie = ctx.context.createAuthCookie("email_link", { maxAge: TTL_MS / 1000 });
					await ctx.setSignedCookie(cookie.name, token, ctx.context.secret, cookie.attributes);
					return ctx.json({ status: true });
				},
			),
			verifyAccountEmailLink: createAuthEndpoint(
				"/email-link/verify",
				{ method: "POST" },
				async (ctx) => {
					const origin = ctx.headers?.get("origin") ?? "";
					if (!config.origins.includes(origin)) throw new APIError("FORBIDDEN");
					const body = ctx.body as EmailLinkBody | undefined;
					const session = await getLiveSessionFromCtx(ctx, { disableCookieCache: true });
					requireExpectedAccount(body?.expectedAccountId, session?.user.id);
					const cookie = ctx.context.createAuthCookie("email_link", { maxAge: TTL_MS / 1000 });
					const token = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
					if (!token) throw rejected();
					// One attempt per code, including malformed requests and changed binding.
					const record = await ctx.context.internalAdapter.consumeVerificationValue(
						`email-link:${token}`,
					);
					ctx.setCookie(cookie.name, "", { ...cookie.attributes, maxAge: 0 });
					if (!record || record.expiresAt.getTime() <= Date.now()) throw rejected();
					const pending = JSON.parse(record.value) as {
						type: string;
						userId: string;
						sessionId: string;
						origin: string;
						email: string;
						digest: string;
					};
					if (
						!eligible(session) ||
						pending.type !== "account-email-link" ||
						pending.origin !== origin ||
						pending.userId !== session!.user.id ||
						pending.sessionId !== session!.session.id ||
						pending.email !== normalizedEmail(body?.email) ||
						typeof body?.otp !== "string" ||
						!/^\d{6}$/.test(body.otp) ||
						pending.digest !== digest(token, body.otp)
					)
						throw rejected();
					await config.store.link({
						userId: pending.userId,
						sessionId: pending.sessionId,
						email: pending.email,
						expiresAt: record.expiresAt,
					});
					return ctx.json({ status: true });
				},
			),
		},
	};
}

function requireExpectedAccount(expectedAccountId: unknown, accountId: string | undefined): void {
	if (
		expectedAccountId !== undefined &&
		(typeof expectedAccountId !== "string" || expectedAccountId !== accountId)
	)
		throw rejected();
}

function eligible(
	session: {
		session: { id: string; userId: string; createdAt: Date; expiresAt: Date };
		user: { id: string; email?: string | null; emailVerified: boolean };
	} | null,
): boolean {
	return Boolean(
		session &&
		session.user.email === null &&
		session.user.emailVerified === false &&
		session.session.userId === session.user.id &&
		session.session.expiresAt.getTime() > Date.now() &&
		session.session.createdAt.getTime() > Date.now() - EMAIL_LINK_FRESH_AGE_MS,
	);
}

function normalizedEmail(value: unknown): string {
	const email = typeof value === "string" ? value.trim().toLowerCase() : "";
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320)
		throw new APIError("BAD_REQUEST", {
			code: "invalid_email",
			message: "Enter a valid email address.",
		});
	return email;
}
function digest(token: string, otp: string): string {
	return createHash("sha256").update(`${token}:${otp}`).digest("hex");
}
function rejected(): APIError {
	return new APIError("UNAUTHORIZED", {
		code: "email_link_not_accepted",
		message: "Sign in with your passkey and request a new email code.",
	});
}
function emailUnavailable(): APIError {
	return new APIError("CONFLICT", {
		code: "email_unavailable",
		message: "This email is already linked to an account.",
	});
}
