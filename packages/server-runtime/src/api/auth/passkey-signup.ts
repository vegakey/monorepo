import { getLiveSessionFromCtx } from "./session";
import { randomBytes, randomUUID } from "node:crypto";
import { generateRegistrationOptions, type RegistrationResponseJSON } from "@simplewebauthn/server";
import type { BetterAuthPlugin, Session, User } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import type { Pool } from "pg";
import { createPasskeyAccountName, passkeyAccountLabel } from "./passkey-account-name";
import type { AccountPasskeyConfig } from "./passkeys";
import {
	accountPasskeyAlgorithms,
	nativePasskeyAlgorithm,
	type NativePasskeyAlgorithm,
	verifyNativePasskeyRegistration,
} from "./native-passkey";

export interface PasskeySignupRecords {
	// Better Auth's pinned User type assumes email:string. At this persistence
	// boundary email is always SQL NULL and emailVerified is always false.
	userId: string;
	/** Server-reserved row ID. The store must persist this exact passkey ID. */
	passkeyId: string;
	accountName: string;
	createdAt: Date;
	credential: {
		id: string;
		publicKey: string;
		counter: number;
		deviceType: string;
		backedUp: boolean;
		transports: string;
		aaguid: string;
	};
	name: string;
	sessionToken: string;
	expiresAt: Date;
	userAgent: string;
}

export interface PasskeySignupStore {
	/** All three records commit together. Reused credential IDs must fail. */
	create(input: PasskeySignupRecords): Promise<{ user: User; session: Session }>;
}

/** No account or session is visible until the verified credential commits. */
export function createPostgresPasskeySignupStore(pool: Pool): PasskeySignupStore {
	return {
		async create(input) {
			const client = await pool.connect();
			try {
				await client.query("BEGIN");
				const user = await client.query<User>(
					`INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
					 VALUES ($1, $2, NULL, false, $3, now()) RETURNING *`,
					[input.userId, input.accountName, input.createdAt],
				);
				const key = input.credential;
				await client.query(
					`INSERT INTO "passkey" ("id", "userId", "name", "credentialID", "publicKey", "counter", "deviceType", "backedUp", "transports", "aaguid", "createdAt")
					 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
					[
						input.passkeyId,
						input.userId,
						input.name,
						key.id,
						key.publicKey,
						key.counter,
						key.deviceType,
						key.backedUp,
						key.transports,
						key.aaguid,
						input.createdAt,
					],
				);
				const session = await client.query<Session>(
					`INSERT INTO "session" ("id", "userId", "token", "expiresAt", "createdAt", "updatedAt", "ipAddress", "userAgent")
					 VALUES ($1, $2, $3, $4, now(), now(), '', $5) RETURNING *`,
					[randomUUID(), input.userId, input.sessionToken, input.expiresAt, input.userAgent],
				);
				await client.query(
					`INSERT INTO "vegakey_account_passkey_signin"
					("passkey_id","account_id","credential_id","cose_public_key") VALUES ($1,$2,$3,$4)`,
					[input.passkeyId, input.userId, key.id, key.publicKey],
				);
				await client.query("COMMIT");
				return { user: user.rows[0]!, session: session.rows[0]! };
			} catch (error) {
				await client.query("ROLLBACK");
				throw error;
			} finally {
				client.release();
			}
		},
	};
}

/** Separate from authenticated enrollment: never resolves an existing email identity. */
export function createAccountPasskeySignupPlugin(
	config: AccountPasskeyConfig,
	store: PasskeySignupStore,
): BetterAuthPlugin {
	return {
		id: "vegakey-passkey-signup",
		// Override the pinned core's email constraint for honest passkey identities.
		schema: {
			user: { fields: { email: { type: "string", required: false, unique: true, input: false } } },
		},
		endpoints: {
			passkeySignupOptions: createAuthEndpoint(
				"/passkey/signup-options",
				{ method: "GET" },
				async (ctx) => {
					const origin = ctx.headers?.get("origin") ?? "";
					const requestedAlgorithm = new URL(ctx.request!.url).searchParams.get("algorithm");
					const algorithm =
						requestedAlgorithm === "ml-dsa-44" || requestedAlgorithm === "es256"
							? requestedAlgorithm
							: undefined;
					if (!config.origins.includes(origin)) throw new APIError("FORBIDDEN");
					if (await getLiveSessionFromCtx(ctx))
						throw new APIError("BAD_REQUEST", {
							message: "Sign out before creating another account.",
						});
					const userId = randomUUID();
					const accountName = createPasskeyAccountName();
					// Reserve the timestamp with the label so verification across UTC
					// midnight cannot persist a different account creation date.
					const createdAt = new Date();
					const label = passkeyAccountLabel(accountName, createdAt);
					const options = await generateRegistrationOptions({
						rpName: ctx.context.appName,
						rpID: config.rpID,
						userID: new TextEncoder().encode(userId),
						userName: label,
						userDisplayName: label,
						attestationType: "none",
						supportedAlgorithmIDs: accountPasskeyAlgorithms(algorithm),
						authenticatorSelection: {
							...(algorithm === "ml-dsa-44"
								? {}
								: { authenticatorAttachment: "platform" as const }),
							residentKey: "required",
							userVerification: "required",
						},
					});
					const token = randomBytes(32).toString("base64url");
					const cookie = ctx.context.createAuthCookie("passkey_signup", { maxAge: 300 });
					await ctx.context.internalAdapter.createVerificationValue({
						identifier: `passkey-signup:${token}`,
						value: JSON.stringify({
							type: "account-signup",
							userId,
							accountName,
							createdAt: createdAt.toISOString(),
							origin,
							challenge: options.challenge,
							algorithm,
						}),
						expiresAt: new Date(Date.now() + 300_000),
					});
					await ctx.setSignedCookie(cookie.name, token, ctx.context.secret, cookie.attributes);
					return ctx.json({
						...options,
						hints: algorithm === "ml-dsa-44" ? [] : ["client-device"],
					});
				},
			),
			passkeySignupVerify: createAuthEndpoint(
				"/passkey/signup-verify",
				{ method: "POST" },
				async (ctx) => {
					const origin = ctx.headers?.get("origin") ?? "";
					if (!config.origins.includes(origin)) throw new APIError("FORBIDDEN");
					const cookie = ctx.context.createAuthCookie("passkey_signup", { maxAge: 300 });
					const token = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
					if (!token)
						throw new APIError("UNAUTHORIZED", { message: "Start passkey creation again." });
					// Consume before checking binding or verifier results. Failed attempts
					// are one-use too, independently of the account transaction rollback.
					const value = await ctx.context.internalAdapter.consumeVerificationValue(
						`passkey-signup:${token}`,
					);
					ctx.setCookie(cookie.name, "", { ...cookie.attributes, maxAge: 0 });
					if (!value || value.expiresAt.getTime() <= Date.now()) throw new APIError("UNAUTHORIZED");
					const pending = JSON.parse(value.value) as {
						type: string;
						userId: string;
						accountName: string;
						createdAt: string;
						origin: string;
						challenge: string;
						algorithm?: NativePasskeyAlgorithm;
					};
					if (
						pending.type !== "account-signup" ||
						typeof pending.accountName !== "string" ||
						!/^([A-Z][a-z]+){3}$/.test(pending.accountName) ||
						typeof pending.createdAt !== "string" ||
						!Number.isFinite(Date.parse(pending.createdAt)) ||
						pending.origin !== origin ||
						(pending.algorithm !== undefined &&
							pending.algorithm !== "ml-dsa-44" &&
							pending.algorithm !== "es256") ||
						(await getLiveSessionFromCtx(ctx))
					)
						throw new APIError("UNAUTHORIZED");
					const body = ctx.body as
						| { response?: RegistrationResponseJSON; name?: unknown }
						| undefined;
					if (
						!body?.response ||
						(body.name !== undefined && (typeof body.name !== "string" || body.name.length > 100))
					)
						throw new APIError("BAD_REQUEST");
					try {
						const verified = await verifyNativePasskeyRegistration({
							response: body.response,
							expectedChallenge: pending.challenge,
							expectedOrigin: origin,
							expectedRPID: config.rpID,
							algorithm: pending.algorithm,
						});
						const info = verified.registrationInfo;
						if (!verified.verified || !info?.userVerified) throw new APIError("UNAUTHORIZED");
						const passkeyId = randomUUID();
						const result = await store.create({
							userId: pending.userId,
							passkeyId,
							accountName: pending.accountName,
							createdAt: new Date(pending.createdAt),
							credential: {
								id: info.credential.id,
								publicKey: Buffer.from(info.credential.publicKey).toString("base64"),
								counter: info.credential.counter,
								deviceType: info.credentialDeviceType,
								backedUp: info.credentialBackedUp,
								transports: body.response.response.transports?.join(",") ?? "",
								aaguid: info.aaguid,
							},
							name: passkeyAccountLabel(
								typeof body.name === "string" && body.name.trim()
									? body.name.trim()
									: pending.accountName,
								new Date(pending.createdAt),
							),
							sessionToken: randomBytes(32).toString("base64url"),
							expiresAt: new Date(Date.now() + ctx.context.sessionConfig.expiresIn * 1000),
							userAgent: ctx.headers?.get("user-agent") ?? "",
						});
						await setSessionCookie(ctx, result);
						return ctx.json({
							verified: true,
							passkeyId,
							credentialId: info.credential.id,
							algorithm: nativePasskeyAlgorithm(info.credential.publicKey),
						});
					} catch (error) {
						if (error instanceof APIError) throw error;
						throw new APIError("BAD_REQUEST", {
							message: "Passkey account creation was not accepted. Start again.",
						});
					}
				},
			),
		},
	};
}
