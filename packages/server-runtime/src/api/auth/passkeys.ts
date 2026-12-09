import { getLiveSessionFromCtx, liveAuthSession } from "./session";
import { getAuthenticatorName, passkey } from "@better-auth/passkey";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import type { BetterAuthPlugin } from "better-auth";
import {
	APIError,
	createAuthEndpoint,
	createAuthMiddleware,
	freshSessionMiddleware,
} from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { randomUUID } from "node:crypto";
import type {
	AccountPasskeyAuthorityStore,
	AuthorityKey,
	AuthoritySession,
	RegistrationAuthorization,
} from "./passkey-authority-store";
import { createAccountPasskeyVerificationEndpoints } from "./passkey-verification";
import type { VegakeyAuth, VegakeyAuthSession } from "./auth";
import { normalizeResourceIdentifier } from "./config";
import { passkeyAccountLabel } from "./passkey-account-name";
import {
	accountPasskeyAlgorithms,
	nativePasskeyAlgorithm,
	type NativePasskeyAlgorithm,
	verifyNativePasskeyAuthentication,
	verifyNativePasskeyRegistration,
} from "./native-passkey";
import {
	createAccountPasskeyRemovalEndpoints,
	validRemovalBinding,
	type AccountPasskeyRevocation,
	type AccountPasskeyRemovalStore,
} from "./passkey-removal";

export interface AccountPasskeyConfig {
	rpID: string;
	origins: string[];
}

interface PasskeyAuthenticationState {
	credential: { id: string; userId: string; credentialID: string } | null;
	verified: boolean;
}

function isObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseCeremonyObject(value: unknown): Record<string, unknown> {
	try {
		if (typeof value !== "string") throw new Error("Expected serialized ceremony");
		const parsed: unknown = JSON.parse(value);
		if (!isObject(parsed)) throw new Error("Expected ceremony object");
		return parsed;
	} catch {
		throw new APIError("UNAUTHORIZED", { message: "Invalid passkey ceremony. Start again." });
	}
}

function authenticationState(context: unknown): PasskeyAuthenticationState | undefined {
	return (
		context as { accountPasskeyAuthentication?: () => PasskeyAuthenticationState }
	).accountPasskeyAuthentication?.();
}

/** Portless account and playground siblings share this explicitly configured local suffix. */
export function defaultAccountPasskeyRPID(accountOrigin: string): string {
	const hostname = new URL(accountOrigin).hostname;
	return hostname.endsWith(".vegakey.localhost") ? "vegakey.localhost" : hostname;
}

export function accountPasskeyConfig(
	rpID: string,
	origins: readonly string[],
): AccountPasskeyConfig {
	const normalized = rpID.trim().toLowerCase();
	if (
		!normalized ||
		new URL(`https://${normalized}`).hostname !== normalized ||
		/[\s/?#@:*\\]/.test(normalized)
	) {
		throw new TypeError("Email-account passkey RP ID must be a hostname.");
	}
	const allowed = [
		...new Set(
			origins.map((value) => {
				const origin = normalizeResourceIdentifier(value, "passkey origin");
				if (new URL(origin).origin !== origin)
					throw new TypeError("Passkey origins must not include paths.");
				return origin;
			}),
		),
	].filter((origin) => {
		const hostname = new URL(origin).hostname;
		return hostname === normalized || hostname.endsWith(`.${normalized}`);
	});
	if (!allowed.length)
		throw new TypeError("The email-account passkey RP ID must cover a configured browser origin.");
	return { rpID: normalized, origins: allowed };
}

function binding(
	session: VegakeyAuthSession,
	origin: string,
	algorithm?: NativePasskeyAlgorithm,
	authorization?: RegistrationAuthorization,
): string {
	return JSON.stringify({
		sessionId: session.session.id,
		userId: session.user.id,
		origin,
		algorithm,
		...(authorization ? { authorization } : {}),
	});
}

/** Null email is a passkey identity. An unverified email is never eligible. */
export function accountCanUsePasskeys(user: {
	email: string | null;
	emailVerified: boolean;
}): boolean {
	return user.email === null
		? user.emailVerified === false
		: Boolean(user.email && user.emailVerified);
}

/** Keep Better Auth ceremonies and account policy around the maintained native verifier. */
export function createAccountPasskeyPlugin(
	config: AccountPasskeyConfig,
	revocation?: AccountPasskeyRevocation,
	removalStore?: AccountPasskeyRemovalStore,
	authority?: AccountPasskeyAuthorityStore,
): Omit<ReturnType<typeof passkey>, "endpoints"> &
	Pick<BetterAuthPlugin, "hooks" | "init"> & {
		endpoints: Omit<
			ReturnType<typeof passkey>["endpoints"],
			"deletePasskey" | "verifyPasskeyRegistration" | "verifyPasskeyAuthentication"
		> &
			ReturnType<typeof createNativeVerificationEndpoints> &
			ReturnType<typeof createAccountPasskeyVerificationEndpoints> &
			ReturnType<typeof createAccountPasskeyRemovalEndpoints>;
	} {
	const plugin = passkey({
		rpID: config.rpID,
		origin: config.origins,
		authenticatorSelection: {
			authenticatorAttachment: "platform",
			residentKey: "required",
			userVerification: "required",
		},
		registration: { requireSession: true },
	});
	const schema = {
		...plugin.schema,
		passkey: {
			...plugin.schema.passkey,
			fields: {
				...plugin.schema.passkey.fields,
				lastUsedAt: { type: "date" as const, required: false, input: false },
			},
		},
	};
	return {
		...plugin,
		init(ctx) {
			const skipped = ctx.skipOriginCheck;
			return {
				context: {
					// This endpoint validates Origin itself after consuming its challenge.
					// Keep all other Better Auth CSRF checks intact.
					skipOriginCheck:
						skipped === true
							? true
							: [
									...(Array.isArray(skipped) ? skipped : []),
									"/passkey/delete-passkey",
									"/passkey/verification-verify",
								],
				},
			};
		},
		endpoints: {
			...plugin.endpoints,
			...createNativeVerificationEndpoints(config, authority),
			...createAccountPasskeyVerificationEndpoints(config, authority),
			...createAccountPasskeyRemovalEndpoints(config, revocation, removalStore, authority),
		},
		schema,
		hooks: {
			before: [
				{
					matcher: (ctx: { path?: string }) => ctx.path === "/passkey/generate-register-options",
					handler: createAuthMiddleware(async (ctx) => {
						let algorithm: NativePasskeyAlgorithm | undefined;
						try {
							const requested = parseCeremonyObject(ctx.query?.context ?? "{}").algorithm;
							if (requested === "ml-dsa-44" || requested === "es256") algorithm = requested;
						} catch {
							/* Ordinary enrollment. */
						}
						let query = ctx.query;
						if (authority) {
							const session = await getLiveSessionFromCtx(ctx, { disableCookieCache: true });
							const origin = ctx.headers?.get("origin") ?? "";
							if (
								!session ||
								session.session.userId !== session.user.id ||
								!accountCanUsePasskeys(session.user) ||
								!config.origins.includes(origin)
							)
								throw mainVerificationRequired();
							try {
								const authorization = await authority.authorizeRegistration({
									accountId: session.user.id,
									sessionId: session.session.id,
									origin,
								});
								query = {
									...ctx.query,
									context: binding(session, origin, algorithm, authorization),
								};
							} catch {
								throw mainVerificationRequired();
							}
						}
						if (!algorithm) return query ? { context: { query } } : undefined;
						const database = ctx.context.adapter;
						return {
							context: {
								query,
								context: {
									adapter: {
										...database,
										findMany: async <T>(input: Parameters<typeof database.findMany>[0]) => {
											const rows = await database.findMany<T>(input);
											if (input.model !== "passkey") return rows;
											return rows.filter((row) => {
												return (
													nativePasskeyAlgorithm(
														Buffer.from((row as { publicKey: string }).publicKey, "base64"),
													) === algorithm
												);
											});
										},
									},
								},
							},
						};
					}),
				},
				{
					matcher: (ctx: { path?: string }) =>
						ctx.path === "/passkey/generate-authenticate-options" ||
						ctx.path === "/passkey/verify-authentication",
					handler: createAuthMiddleware(async (ctx) => {
						const origin = ctx.headers?.get("origin");
						if (!origin || !config.origins.includes(origin)) {
							throw new APIError("FORBIDDEN", { message: "Passkey origin is unavailable." });
						}
						const adapter = ctx.context.internalAdapter;
						const database = ctx.context.adapter;
						const state: PasskeyAuthenticationState = { credential: null, verified: false };
						// 1.6.23 has no authentication context option. Scope adapter
						// overrides to this request through Better Auth's context hook.
						// Keep its signed browser cookie, expiry and atomic consumption.
						return {
							context: {
								context: {
									// A closure retains request-local identity across context merges.
									accountPasskeyAuthentication: () => state,
									adapter: {
										...database,
										findOne: async <T>(input: Parameters<typeof database.findOne>[0]) => {
											const row = await database.findOne<T>(input);
											if (
												input.model === "passkey" &&
												ctx.path === "/passkey/verify-authentication"
											) {
												state.credential = row as PasskeyAuthenticationState["credential"];
											}
											return row;
										},
									},
									internalAdapter: {
										...adapter,
										createVerificationValue: async (
											input: Parameters<typeof adapter.createVerificationValue>[0],
										) =>
											adapter.createVerificationValue({
												...input,
												value: JSON.stringify({
													...parseCeremonyObject(input.value),
													accountPasskeyOrigin: origin,
												}),
											}),
										consumeVerificationValue: async (identifier: string) => {
											const value = await adapter.consumeVerificationValue(identifier);
											if (
												value &&
												parseCeremonyObject(value.value).accountPasskeyOrigin !== origin
											) {
												throw new APIError("UNAUTHORIZED", {
													message: "Use the origin that started passkey sign-in.",
												});
											}
											return value;
										},
									},
								},
							},
						};
					}),
				},
			],
			after: [
				{
					matcher: (ctx: { path?: string }) => ctx.path === "/passkey/verify-authentication",
					handler: createAuthMiddleware(async (ctx) => {
						const state = authenticationState(ctx.context);
						const credential = state?.credential;
						const result = ctx.context.returned as
							| { session?: { id: string; userId: string }; user?: { id: string } }
							| undefined;
						const session = ctx.context.newSession;
						// In 1.6.23 this runs after counter persistence, session creation
						// and setSessionCookie. Verification alone is not a successful use.
						if (
							!state?.verified ||
							!credential ||
							!session ||
							result?.session?.id !== session.session.id ||
							result.session.userId !== credential.userId ||
							result.user?.id !== credential.userId ||
							session.user.id !== credential.userId
						)
							return;
						const lastUsedAt = new Date();
						const where = [
							{ field: "id", value: credential.id },
							{ field: "credentialID", value: credential.credentialID },
							{ field: "userId", value: credential.userId },
						];
						try {
							// Each conditional UPDATE is atomic. A delayed request cannot
							// replace a newer time, including the first legacy-null write.
							await ctx.context.adapter.update({
								model: "passkey",
								where: [...where, { field: "lastUsedAt", value: null }],
								update: { lastUsedAt },
							});
							await ctx.context.adapter.update({
								model: "passkey",
								where: [...where, { field: "lastUsedAt", operator: "lt", value: lastUsedAt }],
								update: { lastUsedAt },
							});
						} catch (error) {
							// The session is already issued. Optional metadata failure must
							// not turn that successful authentication into an error response.
							ctx.context.logger.error("Failed to record passkey use", error);
						}
					}),
				},
			],
		},
	};
}

/** Better Auth 1.6's plugin pins SimpleWebAuthn 13. Use 14 for verification while
 * retaining its signed browser cookie, atomic challenge store and policy hooks. */
function createNativeVerificationEndpoints(
	config: AccountPasskeyConfig,
	authority?: AccountPasskeyAuthorityStore,
) {
	return {
		verifyPasskeyRegistration: createAuthEndpoint(
			"/passkey/verify-registration",
			{ method: "POST", use: [freshSessionMiddleware] },
			async (ctx) => {
				const cookie = ctx.context.createAuthCookie("better-auth-passkey");
				const token = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
				const pending = token
					? await ctx.context.internalAdapter.consumeVerificationValue(token)
					: null;
				ctx.setCookie(cookie.name, "", { ...cookie.attributes, maxAge: 0 });
				try {
					if (!pending || pending.expiresAt.getTime() <= Date.now())
						throw new Error("Expired ceremony");
					const data = parseCeremonyObject(pending.value);
					const session = liveAuthSession(ctx.context.session as VegakeyAuthSession | undefined);
					const origin = ctx.headers?.get("origin") ?? "";
					const context = parseCeremonyObject(data.context);
					const algorithm = context.algorithm;
					const authorization = context.authorization as RegistrationAuthorization | undefined;
					if (
						data.type !== "registration" ||
						typeof data.expectedChallenge !== "string" ||
						!session ||
						!accountCanUsePasskeys(session.user) ||
						!isObject(data.userData) ||
						data.userData.id !== session.user.id ||
						!config.origins.includes(origin) ||
						(algorithm !== undefined && algorithm !== "ml-dsa-44" && algorithm !== "es256") ||
						data.context !== binding(session, origin, algorithm, authorization) ||
						(authority !== undefined && !authorization)
					)
						throw new Error("Changed registration binding");
					const body = ctx.body as { response: RegistrationResponseJSON; name?: unknown };
					if (
						!body?.response ||
						(body.name !== undefined && (typeof body.name !== "string" || body.name.length > 100))
					)
						throw new Error("Invalid registration body");
					const result = await verifyNativePasskeyRegistration({
						response: body.response,
						expectedChallenge: data.expectedChallenge,
						expectedOrigin: origin,
						expectedRPID: config.rpID,
						algorithm,
					});
					const info = result.registrationInfo!;
					const record = {
						...(authority ? { id: randomUUID() } : {}),
						userId: session.user.id,
						name: typeof body.name === "string" ? body.name.trim() : undefined,
						credentialID: info.credential.id,
						publicKey: Buffer.from(info.credential.publicKey).toString("base64"),
						counter: info.credential.counter,
						deviceType: info.credentialDeviceType,
						backedUp: info.credentialBackedUp,
						transports: body.response.response.transports?.join(",") ?? "",
						aaguid: info.aaguid,
						createdAt: new Date(),
					};
					let key: unknown;
					if (authority) {
						try {
							await authority.register(
								{ accountId: session.user.id, sessionId: session.session.id, origin },
								authorization!,
								{ ...record, id: record.id! },
							);
						} catch {
							throw mainVerificationRequired();
						}
						key = record;
					} else key = await ctx.context.adapter.create({ model: "passkey", data: record });
					return ctx.json({
						...(key as Record<string, unknown>),
						passkeyId: (key as { id: string }).id,
						credentialId: info.credential.id,
						algorithm: nativePasskeyAlgorithm(info.credential.publicKey),
					});
				} catch (error) {
					if (error instanceof APIError && error.body?.code === "main_verification_required")
						throw error;
					throw new APIError("UNAUTHORIZED", {
						message: "Passkey registration was not accepted. Start again.",
					});
				}
			},
		),
		verifyPasskeyAuthentication: createAuthEndpoint(
			"/passkey/verify-authentication",
			{ method: "POST" },
			async (ctx) => {
				const cookie = ctx.context.createAuthCookie("better-auth-passkey");
				const token = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
				const pending = token
					? await ctx.context.internalAdapter.consumeVerificationValue(token)
					: null;
				ctx.setCookie(cookie.name, "", { ...cookie.attributes, maxAge: 0 });
				try {
					if (!pending || pending.expiresAt.getTime() <= Date.now())
						throw new Error("Expired ceremony");
					const data = parseCeremonyObject(pending.value);
					const origin = ctx.headers?.get("origin") ?? "";
					if (
						data.type !== "authentication" ||
						typeof data.expectedChallenge !== "string" ||
						!config.origins.includes(origin) ||
						data.accountPasskeyOrigin !== origin
					)
						throw new Error("Changed authentication binding");
					const body = ctx.body as { response: AuthenticationResponseJSON };
					if (!body?.response || typeof body.response.id !== "string")
						throw new Error("Invalid assertion");
					const key = await ctx.context.adapter.findOne<{
						id: string;
						userId: string;
						credentialID: string;
						publicKey: string;
						counter: number;
					}>({ model: "passkey", where: [{ field: "credentialID", value: body.response.id }] });
					if (!key) throw new Error("Unknown credential");
					const user = await ctx.context.internalAdapter.findUserById(key.userId);
					if (!user || !accountCanUsePasskeys(user)) throw new Error("Ineligible account");
					const result = await verifyNativePasskeyAuthentication({
						response: body.response,
						expectedChallenge: data.expectedChallenge,
						expectedOrigin: origin,
						expectedRPID: config.rpID,
						credential: {
							id: key.credentialID,
							publicKey: Buffer.from(key.publicKey, "base64"),
							counter: key.counter,
						},
					});
					const updated = await ctx.context.adapter.update({
						model: "passkey",
						where: [
							{ field: "id", value: key.id },
							{ field: "credentialID", value: key.credentialID },
							{ field: "publicKey", value: key.publicKey },
							{ field: "counter", value: key.counter },
						],
						update: { counter: result.authenticationInfo.newCounter },
					});
					if (!updated) throw new Error("Changed credential counter");
					const session = await ctx.context.internalAdapter.createSession(key.userId);
					if (!session) throw new Error("Session creation failed");
					if (authority) {
						try {
							await authority.recordAuthentication(
								{ accountId: key.userId, sessionId: session.id, origin },
								{ ...key, counter: result.authenticationInfo.newCounter } as AuthorityKey,
							);
						} catch (error) {
							await ctx.context.internalAdapter.deleteSession(session.token);
							throw error;
						}
					}
					await setSessionCookie(ctx, { session, user });
					const state = authenticationState(ctx.context);
					if (state) state.verified = true;
					return ctx.json({ session, user });
				} catch {
					throw new APIError("UNAUTHORIZED", { message: "Passkey sign-in was not accepted." });
				}
			},
		),
	};
}

/** Apply the same boundary to aliased and directly mounted Better Auth routes. */
export function createAccountPasskeyHandler(
	config: AccountPasskeyConfig,
	basePath: string,
	getSession: VegakeyAuth["api"]["getSession"],
	handler: VegakeyAuth["handler"],
	revocation?: AccountPasskeyRevocation,
	authority?: AccountPasskeyAuthorityStore,
) {
	return async (request: Request): Promise<Response> => {
		const url = new URL(request.url);
		const path = url.pathname.slice(basePath.length);
		const options = path === "/passkey/generate-register-options" && request.method === "GET";
		const hybrid = options && url.searchParams.get("authenticator") === "hybrid";
		const requestedAlgorithm = url.searchParams.get("algorithm");
		const algorithm =
			(options || path === "/passkey/signup-options") &&
			(requestedAlgorithm === "ml-dsa-44" || requestedAlgorithm === "es256")
				? requestedAlgorithm
				: undefined;
		const mlDsa = algorithm === "ml-dsa-44";
		const verify = path === "/passkey/verify-registration" && request.method === "POST";
		const authenticationOptions =
			path === "/passkey/generate-authenticate-options" && request.method === "GET";
		const authenticationVerify =
			path === "/passkey/verify-authentication" && request.method === "POST";
		const signup = path === "/passkey/signup-options" && request.method === "GET";
		const signupVerify = path === "/passkey/signup-verify" && request.method === "POST";
		const list = path === "/passkey/list-user-passkeys" && request.method === "GET";
		const remove = path === "/passkey/delete-passkey" && request.method === "POST";
		const removalOptions = path === "/passkey/removal-options" && request.method === "POST";
		const verification =
			(path === "/passkey/verification-options" || path === "/passkey/verification-verify") &&
			request.method === "POST";
		if (
			!options &&
			!verify &&
			!authenticationOptions &&
			!authenticationVerify &&
			!list &&
			!remove &&
			!removalOptions &&
			!verification &&
			!signup &&
			!signupVerify
		)
			return new Response("Not Found", { status: 404 });
		const headers = new Headers(request.headers);
		headers.delete("authorization");
		let origin = headers.get("origin");
		if (!origin && request.method === "GET") {
			try {
				origin = new URL(headers.get("referer") ?? request.url).origin;
			} catch {
				/* Reject below. */
			}
		}
		if (
			(!origin || !config.origins.includes(origin)) &&
			!remove &&
			path !== "/passkey/verification-verify"
		) {
			return failure("passkey_origin_not_allowed", "Passkeys are unavailable on this origin.", 403);
		}
		if (origin) headers.set("origin", origin);
		let managementSnapshot:
			| Awaited<ReturnType<AccountPasskeyAuthorityStore["snapshot"]>>
			| undefined;
		let managementSession: AuthoritySession | undefined;
		let registrationLabel: string | undefined;
		if (
			!authenticationOptions &&
			!authenticationVerify &&
			!signup &&
			!signupVerify &&
			!remove &&
			!verification
		) {
			const session = liveAuthSession(await getSession({ headers }));
			if (
				!session ||
				!accountCanUsePasskeys(session.user) ||
				session.session.userId !== session.user.id
			) {
				return failure("verification_required", "Verify your email before managing passkeys.", 401);
			}
			if (options) {
				registrationLabel = passkeyAccountLabel(
					session.user.email ?? session.user.name,
					new Date(),
				);
				let authorization: RegistrationAuthorization | undefined;
				if (authority) {
					try {
						authorization = await authority.authorizeRegistration({
							accountId: session.user.id,
							sessionId: session.session.id,
							origin: origin!,
						});
					} catch {
						return failure(
							"main_verification_required",
							"Verify your main passkey to manage passkeys.",
							403,
						);
					}
				}
				// Client-supplied context is never accepted as the session binding.
				url.search = new URLSearchParams({
					context: binding(session, origin!, algorithm, authorization),
					...(hybrid ? { authenticatorAttachment: "cross-platform" } : {}),
				}).toString();
			}
			if (list && authority) {
				managementSession = {
					accountId: session.user.id,
					sessionId: session.session.id,
					origin: origin!,
				};
				try {
					managementSnapshot = await authority.snapshot(managementSession);
				} catch {
					return failure("verification_required", "Sign in again to manage passkeys.", 401);
				}
			}
		}
		if (!options) url.search = signup && algorithm ? `?algorithm=${algorithm}` : "";
		const response = await handler(
			new Request(url, {
				headers,
				method: request.method,
				...(request.method === "POST" ? { body: await request.text() } : {}),
			}),
		);
		const responseHeaders = new Headers(response.headers);
		responseHeaders.set("cache-control", "no-store");
		if (response.ok && (options || authenticationOptions || list)) {
			responseHeaders.delete("content-length");
			const body = await response.json();
			if (options && mlDsa && body.authenticatorSelection) {
				delete body.authenticatorSelection.authenticatorAttachment;
			}
			// Returning sign-in leaves the mechanism to the browser's discoverable chooser.
			if (authenticationOptions) {
				delete body.hints;
				delete body.allowCredentials;
			}
			return Response.json(
				options || authenticationOptions
					? {
							...body,
							...(options
								? {
										user: {
											...body.user,
											name: registrationLabel,
											displayName: registrationLabel,
										},
										pubKeyCredParams: accountPasskeyAlgorithms(algorithm).map((alg) => ({
											type: "public-key",
											alg,
										})),
										hints: mlDsa ? [] : [hybrid ? "hybrid" : "client-device"],
									}
								: {}),
							...(authenticationOptions ? { userVerification: "required" } : {}),
						}
					: await Promise.all(
							body.map(
								async (key: {
									id: string;
									userId: string;
									credentialID: string;
									publicKey: string;
									name?: string;
									createdAt: string;
									lastUsedAt?: string | null;
									aaguid?: string | null;
									deviceType?: string | null;
									backedUp?: boolean | null;
									transports?: string | null;
								}) => ({
									id: key.id,
									credentialId: key.credentialID,
									algorithm: nativePasskeyAlgorithm(Buffer.from(key.publicKey, "base64")),
									...(managementSnapshot
										? {
												isMain:
													managementSnapshot.main?.id === key.id &&
													managementSnapshot.main.credentialID === key.credentialID &&
													managementSnapshot.main.publicKey === key.publicKey,
												isCurrent:
													managementSnapshot.current?.id === key.id &&
													managementSnapshot.current.credentialID === key.credentialID &&
													managementSnapshot.current.publicKey === key.publicKey,
												canManage: managementSnapshot.canManage,
												lastVerifiedAt:
													managementSnapshot.current?.id === key.id
														? managementSnapshot.current.verifiedAt
														: null,
											}
										: {}),
									removable:
										managementSnapshot?.main?.id === key.id
											? false
											: authority &&
												  !revocation &&
												  managementSnapshot?.main &&
												  (await authority.signInRemovalTarget(managementSession!, key.id))
												? true
												: revocation
													? await revocation
															.getBinding({
																accountId: key.userId,
																passkeyId: key.id,
																credentialId: key.credentialID,
																publicKey: key.publicKey,
															})
															.then((result) =>
																validRemovalBinding(result, {
																	accountId: key.userId,
																	passkeyId: key.id,
																	credentialId: key.credentialID,
																	publicKey: key.publicKey,
																}),
															)
															.catch(() => false)
													: false,
									name: key.name ?? "Passkey",
									createdAt: new Date(key.createdAt).getTime(),
									lastUsedAt: key.lastUsedAt == null ? null : new Date(key.lastUsedAt).getTime(),
									aaguid: key.aaguid?.trim() ? key.aaguid : null,
									authenticatorName: getAuthenticatorName(key.aaguid) ?? null,
									deviceType:
										key.deviceType === "singleDevice" || key.deviceType === "multiDevice"
											? key.deviceType
											: null,
									backedUp: typeof key.backedUp === "boolean" ? key.backedUp : null,
									transports:
										key.transports
											?.split(",")
											.map((value) => value.trim())
											.filter(Boolean) ?? [],
								}),
							),
						),
				{ headers: responseHeaders },
			);
		}
		return new Response(response.body, { status: response.status, headers: responseHeaders });
	};
}

function mainVerificationRequired(): APIError {
	return new APIError("FORBIDDEN", {
		code: "main_verification_required",
		message: "Verify your main passkey to manage passkeys.",
	});
}

function failure(code: string, message: string, status: number): Response {
	return Response.json(
		{ error: { code, message } },
		{ status, headers: { "cache-control": "no-store" } },
	);
}
