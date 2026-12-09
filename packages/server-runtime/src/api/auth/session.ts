import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";

export class InvalidAuthSessionExpiryError extends APIError {
	constructor() {
		super("SERVICE_UNAVAILABLE", { message: "The account session expiry is unavailable." });
	}
}

/** Use the persisted deadline. An unreadable deadline must never establish identity. */
export function liveAuthSession<T extends { session: { expiresAt?: Date } }>(
	session: T | null | undefined,
): T | null {
	if (!session) return null;
	const expiresAt = session.session?.expiresAt;
	if (!(expiresAt instanceof Date) || !Number.isFinite(expiresAt.getTime())) {
		throw new InvalidAuthSessionExpiryError();
	}
	return expiresAt.getTime() > Date.now() ? session : null;
}

/** Better Auth's own boundary uses `<`; every account consumer also rejects equality. */
export async function getLiveSessionFromCtx(
	ctx: Parameters<typeof getSessionFromCtx>[0],
	options?: Parameters<typeof getSessionFromCtx>[1],
) {
	return liveAuthSession(await getSessionFromCtx(ctx, options));
}

/** Profile updates also set the cookie. Keep every persistent reissue on its stored deadline. */
export function fixedIdentitySessionPlugin(): BetterAuthPlugin {
	return {
		id: "vegakey-fixed-identity-session",
		hooks: {
			after: [
				{
					matcher: () => true,
					handler: createAuthMiddleware(async (ctx) => {
						const cookieName = ctx.context.authCookies.sessionToken.name;
						const headerSets = new Set([ctx.responseHeaders, ctx.context.responseHeaders]);
						for (const headers of headerSets) {
							if (!headers) continue;
							const cookies = headers.getSetCookie();
							if (
								!cookies.some(
									(cookie) =>
										cookie.startsWith(`${cookieName}=`) && /;\s*max-age=[1-9]/i.test(cookie),
								)
							)
								continue;
							const identity = liveAuthSession(ctx.context.newSession ?? ctx.context.session);
							if (!identity) throw new InvalidAuthSessionExpiryError();
							const deadline = identity.session.expiresAt.toUTCString();
							headers.delete("set-cookie");
							for (const cookie of cookies) {
								// Absolute expiry avoids giving a slow response a fresh relative lifetime.
								headers.append(
									"set-cookie",
									cookie.startsWith(`${cookieName}=`) && /;\s*max-age=[1-9]/i.test(cookie)
										? `${cookie
												.split(";")
												.filter((part) => !/^\s*(max-age|expires)=/i.test(part))
												.join(";")}; Expires=${deadline}`
										: cookie,
								);
							}
						}
					}),
				},
			],
		},
	};
}
