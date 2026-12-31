import { getLiveSessionFromCtx } from "./session";
import { createHash, randomBytes } from "node:crypto";
import {
	generateAuthenticationOptions,
	verifyAuthenticationResponse,
	type AuthenticationResponseJSON,
	type VerifiedAuthenticationResponse,
} from "@simplewebauthn/server";
import { APIError, createAuthEndpoint } from "better-auth/api";
import type { Pool } from "pg";
import { accountCanUsePasskeys, type AccountPasskeyConfig } from "./passkeys";
import type { AccountPasskeyAuthorityStore, AuthorityKey } from "./passkey-authority-store";
import { sameAuthorityKey } from "./passkey-verification";
import { verifyNativePasskeyAuthentication } from "./native-passkey";

export interface AccountPasskeyTarget {
	accountId: string;
	passkeyId: string;
	credentialId: string;
	/** The enrolled COSE key, base64 encoded. Never a wallet root key. */
	publicKey: string;
}

export interface AccountPasskeyRevocationBinding extends AccountPasskeyTarget {
	action: "revoke-account-passkey";
	programId: string;
	genesisHash: string;
	walletAddress: string;
	credentialRecord: string;
	/** Immutable record generation/version. Never a mutable root epoch or current grant. */
	enrollmentVersion: string;
	/** Durable idempotency identity for this exact target, stable across fresh ceremonies. */
	operationId: string;
}

export interface AccountPasskeyRevocationIntent {
	binding: AccountPasskeyRevocationBinding;
	/** Immutable, server-prepared exact on-chain operation. Included in the signed challenge. */
	intent: string;
}

/**
 * Trusted integration contract, with NO default implementation. A cookie ES256
 * key is not the program's immutable ML-DSA root. Implementations must establish
 * that binding independently and obtain whatever approval the program requires.
 * getBinding/prepare must be read-only and return the retained enrollment binding
 * and immutable operation intent even after revocation, for database retries.
 * operationId identifies that enrollment revocation, never a browser ceremony.
 * revokeAndConfirm must durably deduplicate operationId and
 * verify the finalized transaction and record on the bound program/genesis,
 * confirm this exact enrollment/version, including retries after a lost response,
 * and durably journal the exact intent/transaction BEFORE broadcast plus completion
 * and reconciliation state. Verify finalized RPC record state as well as the
 * transaction. Never revoke another grant or repeat a broad root epoch increment
 * on retry.
 * An authorized broadcast cannot be undone by HTTP abort or later sign-out.
 * This target-specific ceremony cannot remove a lost passkey. Other-authorizer
 * and recovery policies require a separate integration contract.
 */
export interface AccountPasskeyRevocation {
	getBinding(target: AccountPasskeyTarget): Promise<AccountPasskeyRevocationBinding | null>;
	prepare(binding: AccountPasskeyRevocationBinding): Promise<AccountPasskeyRevocationIntent>;
	revokeAndConfirm(
		input: AccountPasskeyRevocationIntent & {
			approval: {
				response: AuthenticationResponseJSON;
				challenge: string;
				origin: string;
				rpID: string;
				expiresAt: number;
				authenticationInfo: VerifiedAuthenticationResponse["authenticationInfo"];
			};
		},
	): Promise<
		AccountPasskeyRevocationIntent & {
			status: "confirmed";
			commitment: "finalized";
			transactionId: string;
		}
	>;
}

export interface AccountPasskeyRemovalStore {
	/** Persist the verified signCount with a live-session/exact-key CAS before external work. */
	recordApproval(input: AccountPasskeyRemovalInput & { newCounter: number }): Promise<void>;
	/** Atomically lock/recheck the live account/session and exact credential before deletion. */
	remove(input: AccountPasskeyRemovalInput): Promise<void>;
}

interface AccountPasskeyRemovalInput {
	target: AccountPasskeyTarget;
	sessionId: string;
	expectedCounter: number;
	expiresAt: Date;
}

export function createPostgresAccountPasskeyRemovalStore(pool: Pool): AccountPasskeyRemovalStore {
	async function mutate(
		{ target, sessionId, expectedCounter, expiresAt }: AccountPasskeyRemovalInput,
		newCounter?: number,
	) {
		const client = await pool.connect();
		let releaseError: Error | undefined;
		try {
			await client.query("BEGIN");
			await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
				`vegakey-account-wallet-v1:${target.accountId}`,
			]);
			const session = await client.query(
				`SELECT "id" FROM "session" WHERE "id" = $1 AND "userId" = $2 FOR UPDATE`,
				[sessionId, target.accountId],
			);
			if (session.rowCount !== 1) throw rejected();
			const user = await client.query(
				`SELECT "id" FROM "user" WHERE "id" = $1 AND
					 (("email" IS NULL AND "emailVerified" = false) OR
					  ("email" IS NOT NULL AND "email" <> '' AND "emailVerified" = true)) FOR UPDATE`,
				[target.accountId],
			);
			if (user.rowCount !== 1) throw rejected();
			const parameters = [
				target.passkeyId,
				target.accountId,
				target.credentialId,
				target.publicKey,
				sessionId,
				expiresAt,
				expectedCounter,
			];
			if (newCounter !== undefined) parameters.push(newCounter);
			const removed = await client.query(
				`${newCounter === undefined ? 'DELETE FROM "passkey"' : 'UPDATE "passkey" SET "counter" = $8'} WHERE "id" = $1 AND "userId" = $2
					 AND "credentialID" = $3 AND "publicKey" = $4
					 AND "counter" = $7
					 AND NOT EXISTS (SELECT 1 FROM "vegakey_account_wallet" w WHERE w."account_id" = $2
					   AND (w."passkey_id" = $1 OR w."credential_id" = $3 OR w."cose_public_key" = $4))
					 AND NOT EXISTS (SELECT 1 FROM "vegakey_account_wallet" a
					   JOIN "vegakey_account_wallet" b ON b."account_id" = a."account_id"
					   WHERE a."account_id" = $2 AND a."status" IN ('pending','ready') AND b."status" IN ('pending','ready')
					   AND (a."passkey_id",a."credential_id",a."cose_public_key")
					     IS DISTINCT FROM (b."passkey_id",b."credential_id",b."cose_public_key"))
					 AND $6::timestamptz > clock_timestamp()
					 AND EXISTS (SELECT 1 FROM "session" WHERE "id" = $5 AND "userId" = $2
					   AND "expiresAt" > clock_timestamp())`,
				parameters,
			);
			if (removed.rowCount !== 1) throw rejected();
			await client.query("COMMIT");
		} catch (error) {
			try {
				await client.query("ROLLBACK");
			} catch (rollbackError) {
				releaseError =
					rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError));
			}
			throw error;
		} finally {
			client.release(releaseError);
		}
	}
	return {
		remove: (input) => mutate(input),
		recordApproval: (input) => mutate(input, input.newCounter),
	};
}

interface CredentialRow {
	id: string;
	userId: string;
	credentialID: string;
	publicKey: string;
	counter: number;
}

interface RemovalBody {
	id?: unknown;
	expectedAccountId?: unknown;
	response?: AuthenticationResponseJSON;
}

const TTL = 300_000;

function targetOf(key: CredentialRow): AccountPasskeyTarget {
	return {
		accountId: key.userId,
		passkeyId: key.id,
		credentialId: key.credentialID,
		publicKey: key.publicKey,
	};
}

function targetMatches(a: AccountPasskeyTarget, b: AccountPasskeyTarget): boolean {
	return (
		a.accountId === b.accountId &&
		a.passkeyId === b.passkeyId &&
		a.credentialId === b.credentialId &&
		a.publicKey === b.publicKey
	);
}

function bindingKey(binding: AccountPasskeyRevocationBinding): string {
	return JSON.stringify([
		binding.accountId,
		binding.passkeyId,
		binding.credentialId,
		binding.publicKey,
		binding.action,
		binding.programId,
		binding.genesisHash,
		binding.walletAddress,
		binding.credentialRecord,
		binding.enrollmentVersion,
		binding.operationId,
	]);
}

export function validRemovalBinding(
	binding: AccountPasskeyRevocationBinding | null,
	target: AccountPasskeyTarget,
): binding is AccountPasskeyRevocationBinding {
	return Boolean(
		binding &&
		targetMatches(binding, target) &&
		binding.action === "revoke-account-passkey" &&
		[
			binding.programId,
			binding.genesisHash,
			binding.walletAddress,
			binding.credentialRecord,
			binding.enrollmentVersion,
			binding.operationId,
		].every((value) => typeof value === "string" && value.trim().length > 0),
	);
}

export function createAccountPasskeyRemovalEndpoints(
	config: AccountPasskeyConfig,
	adapter?: AccountPasskeyRevocation,
	store?: AccountPasskeyRemovalStore,
	authority?: AccountPasskeyAuthorityStore,
) {
	return {
		passkeyRemovalOptions: createAuthEndpoint(
			"/passkey/removal-options",
			{ method: "POST" },
			async (ctx) => {
				const origin = ctx.headers?.get("origin") ?? "";
				if (!config.origins.includes(origin)) throw new APIError("FORBIDDEN");
				const session = await getLiveSessionFromCtx(ctx, { disableCookieCache: true });
				const body = ctx.body as RemovalBody | undefined;
				if (
					!session ||
					!accountCanUsePasskeys(session.user) ||
					session.session.userId !== session.user.id ||
					(body?.expectedAccountId !== undefined && body.expectedAccountId !== session.user.id)
				)
					throw rejected();
				if (!authority && (!adapter || !store)) throw unavailable();
				if (typeof body?.id !== "string" || !body.id) throw rejected();
				const key = await ctx.context.adapter.findOne<CredentialRow>({
					model: "passkey",
					where: [
						{ field: "id", value: body.id },
						{ field: "userId", value: session.user.id },
					],
				});
				if (!key) throw rejected();
				const target = targetOf(key);
				if (authority) {
					const managed = await authority
						.signInRemovalTarget(
							{ accountId: session.user.id, sessionId: session.session.id, origin },
							key.id,
						)
						.catch(() => {
							throw rejected();
						});
					// A linked record always keeps its existing finalized-revocation path.
					if (managed && !adapter) {
						if (body.expectedAccountId !== session.user.id) throw rejected();
						const expiresAt = new Date(Date.now() + TTL);
						const challenge = createHash("sha256")
							.update(
								JSON.stringify({
									action: "remove-sign-in-passkey",
									nonce: randomBytes(32).toString("base64url"),
									accountId: session.user.id,
									sessionId: session.session.id,
									origin,
									main: managed.main,
									target: managed.target,
									expiresAt: expiresAt.getTime(),
								}),
							)
							.digest("base64url");
						const token = randomBytes(32).toString("base64url");
						await ctx.context.internalAdapter.createVerificationValue({
							identifier: `passkey-removal:${token}`,
							expiresAt,
							value: JSON.stringify({
								kind: "sign-in",
								accountId: session.user.id,
								sessionId: session.session.id,
								origin,
								main: managed.main,
								target: managed.target,
								expiresAt: expiresAt.getTime(),
								challenge,
							}),
						});
						const cookie = ctx.context.createAuthCookie("passkey_removal", {
							maxAge: TTL / 1000,
							httpOnly: true,
						});
						await ctx.setSignedCookie(cookie.name, token, ctx.context.secret, cookie.attributes);
						return ctx.json({
							challenge,
							rpId: config.rpID,
							userVerification: "required",
							timeout: TTL,
							allowCredentials: [{ id: managed.main.credentialID, type: "public-key" }],
						});
					}
				}
				if (!adapter || !store) throw unavailable();
				const binding = await integrationCall(() => adapter.getBinding(structuredClone(target)));
				if (!validRemovalBinding(binding, target)) throw unavailable();
				// Snapshot host-owned values before any subsequent asynchronous call.
				const prepared = await integrationCall(() => adapter.prepare(structuredClone(binding)));
				if (
					!prepared ||
					!validRemovalBinding(prepared.binding, target) ||
					bindingKey(prepared.binding) !== bindingKey(binding) ||
					typeof prepared.intent !== "string" ||
					!prepared.intent
				)
					throw unavailable();
				const intent = { binding: structuredClone(prepared.binding), intent: prepared.intent };
				const expiresAt = new Date(Date.now() + TTL);
				const options = await generateAuthenticationOptions({
					rpID: config.rpID,
					userVerification: "required",
					allowCredentials: [{ id: key.credentialID }],
					challenge: new Uint8Array(
						createHash("sha256")
							.update(
								JSON.stringify({
									nonce: randomBytes(32).toString("base64url"),
									userId: session.user.id,
									sessionId: session.session.id,
									origin,
									action: "revoke-account-passkey",
									expiresAt: expiresAt.getTime(),
									...intent,
								}),
							)
							.digest(),
					),
				});
				const token = randomBytes(32).toString("base64url");
				await ctx.context.internalAdapter.createVerificationValue({
					identifier: `passkey-removal:${token}`,
					expiresAt,
					value: JSON.stringify({
						action: "revoke-account-passkey",
						userId: session.user.id,
						sessionId: session.session.id,
						origin,
						target,
						...intent,
						expiresAt: expiresAt.getTime(),
						challenge: options.challenge,
					}),
				});
				const cookie = ctx.context.createAuthCookie("passkey_removal", {
					maxAge: TTL / 1000,
					httpOnly: true,
				});
				await ctx.setSignedCookie(cookie.name, token, ctx.context.secret, cookie.attributes);
				return ctx.json(options);
			},
		),
		// Replace the pinned plugin endpoint, including its exposed server API.
		deletePasskey: createAuthEndpoint(
			"/passkey/delete-passkey",
			{ method: "POST" },
			async (ctx) => {
				const cookie = ctx.context.createAuthCookie("passkey_removal", {
					maxAge: TTL / 1000,
					httpOnly: true,
				});
				const token = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
				// Consume before origin, session, body or verifier checks. Invalid attempts
				// cannot leave a usable authorization behind, even after database failure.
				const record = token
					? await ctx.context.internalAdapter.consumeVerificationValue(`passkey-removal:${token}`)
					: null;
				ctx.setCookie(cookie.name, "", { ...cookie.attributes, maxAge: 0 });
				const origin = ctx.headers?.get("origin") ?? "";
				if (!config.origins.includes(origin)) throw new APIError("FORBIDDEN");
				if (!authority && (!adapter || !store)) throw unavailable();
				if (!record || record.expiresAt.getTime() <= Date.now()) throw rejected();
				const parsed = JSON.parse(record.value) as { kind?: unknown };
				if (parsed.kind === "sign-in") {
					// A ceremony prepared by native mode cannot cross into custom authority mode.
					if (!authority || adapter) throw unavailable();
					const pending = parsed as {
						kind: "sign-in";
						accountId: string;
						sessionId: string;
						origin: string;
						main: AuthorityKey;
						target: AuthorityKey;
						expiresAt: number;
						challenge: string;
					};
					const session = await getLiveSessionFromCtx(ctx, { disableCookieCache: true });
					const body = ctx.body as RemovalBody | undefined;
					if (
						!session ||
						!accountCanUsePasskeys(session.user) ||
						session.session.userId !== session.user.id ||
						session.user.id !== pending.accountId ||
						session.session.id !== pending.sessionId ||
						origin !== pending.origin ||
						pending.expiresAt !== record.expiresAt.getTime() ||
						body?.id !== pending.target.id ||
						body.expectedAccountId !== pending.accountId ||
						!body.response
					)
						throw rejected();
					const binding = { accountId: session.user.id, sessionId: session.session.id, origin };
					const current = await authority
						.signInRemovalTarget(binding, pending.target.id)
						.catch(() => {
							throw rejected();
						});
					if (
						!current ||
						!sameAuthorityKey(current.main, pending.main) ||
						!sameAuthorityKey(current.target, pending.target)
					)
						throw rejected();
					try {
						const verified = await verifyNativePasskeyAuthentication({
							response: body.response,
							expectedChallenge: pending.challenge,
							expectedOrigin: origin,
							expectedRPID: config.rpID,
							credential: {
								id: current.main.credentialID,
								publicKey: Buffer.from(current.main.publicKey, "base64"),
								counter: current.main.counter,
							},
						});
						await authority.removeSignIn(
							binding,
							current.target,
							current.main,
							verified.authenticationInfo.newCounter,
							record.expiresAt,
						);
					} catch {
						throw rejected();
					}
					return ctx.json({
						status: true,
						removal: { confirmed: true, kind: "sign-in", passkeyId: pending.target.id },
					});
				}
				if (!adapter || !store) throw unavailable();
				const pending = JSON.parse(record.value) as AccountPasskeyRevocationIntent & {
					action: string;
					userId: string;
					sessionId: string;
					origin: string;
					target: AccountPasskeyTarget;
					expiresAt: number;
					challenge: string;
				};
				const session = await getLiveSessionFromCtx(ctx, { disableCookieCache: true });
				const body = ctx.body as RemovalBody | undefined;
				if (
					!config.origins.includes(origin) ||
					origin !== pending.origin ||
					pending.action !== "revoke-account-passkey" ||
					pending.expiresAt !== record.expiresAt.getTime() ||
					!session ||
					!accountCanUsePasskeys(session.user) ||
					session.user.id !== pending.userId ||
					session.session.userId !== pending.userId ||
					session.session.id !== pending.sessionId ||
					body?.id !== pending.target.passkeyId ||
					(body?.expectedAccountId !== undefined && body.expectedAccountId !== pending.userId) ||
					!body?.response
				)
					throw rejected();
				const assertion = body.response;
				const readTarget = () =>
					ctx.context.adapter.findOne<CredentialRow>({
						model: "passkey",
						where: [
							{ field: "id", value: pending.target.passkeyId },
							{ field: "userId", value: pending.userId },
						],
					});
				const recheck = async (expectedCounter?: number) => {
					const [current, key] = await Promise.all([
						ctx.context.internalAdapter.findSession(session.session.token),
						readTarget(),
					]);
					if (
						!current ||
						current.session.id !== pending.sessionId ||
						current.session.userId !== pending.userId ||
						current.user.id !== pending.userId ||
						current.session.expiresAt.getTime() <= Date.now() ||
						!accountCanUsePasskeys(current.user) ||
						!key ||
						!targetMatches(targetOf(key), pending.target) ||
						(expectedCounter !== undefined && key.counter !== expectedCounter) ||
						record.expiresAt.getTime() <= Date.now()
					)
						throw rejected();
					return key;
				};
				const key = await recheck();
				// Recheck the immutable-main guard for every legacy adapter-backed deletion too.
				if (authority)
					await authority
						.signInRemovalTarget(
							{ accountId: session.user.id, sessionId: session.session.id, origin },
							key.id,
						)
						.catch(() => {
							throw rejected();
						});
				let verified: VerifiedAuthenticationResponse;
				try {
					if (assertion.id !== key.credentialID) throw rejected();
					verified = await verifyAuthenticationResponse({
						response: assertion,
						expectedChallenge: pending.challenge,
						expectedOrigin: origin,
						expectedRPID: config.rpID,
						requireUserVerification: true,
						credential: {
							id: key.credentialID,
							publicKey: new Uint8Array(Buffer.from(key.publicKey, "base64")),
							counter: key.counter,
						},
					});
					if (!verified.verified || !verified.authenticationInfo.userVerified) throw rejected();
				} catch {
					throw rejected();
				}
				const approvedCounter = verified.authenticationInfo.newCounter;
				await store.recordApproval({
					target: structuredClone(pending.target),
					sessionId: pending.sessionId,
					expectedCounter: key.counter,
					newCounter: approvedCounter,
					expiresAt: record.expiresAt,
				});
				const binding = await integrationCall(() =>
					adapter.getBinding(structuredClone(pending.target)),
				);
				if (
					!validRemovalBinding(binding, pending.target) ||
					bindingKey(binding) !== bindingKey(pending.binding)
				)
					throw unavailable();
				await recheck(approvedCounter);
				const receipt = await integrationCall(() =>
					adapter.revokeAndConfirm({
						binding: structuredClone(pending.binding),
						intent: pending.intent,
						approval: {
							response: assertion,
							challenge: pending.challenge,
							origin,
							rpID: config.rpID,
							expiresAt: pending.expiresAt,
							authenticationInfo: verified.authenticationInfo,
						},
					}),
				);
				if (
					!receipt ||
					receipt.status !== "confirmed" ||
					receipt.commitment !== "finalized" ||
					typeof receipt.transactionId !== "string" ||
					!receipt.transactionId ||
					!validRemovalBinding(receipt.binding, pending.target) ||
					bindingKey(receipt.binding) !== bindingKey(pending.binding) ||
					receipt.intent !== pending.intent
				)
					throw unavailable();
				await recheck(approvedCounter);
				await store.remove({
					target: structuredClone(pending.target),
					sessionId: pending.sessionId,
					expectedCounter: approvedCounter,
					expiresAt: record.expiresAt,
				});
				return ctx.json({
					status: true,
					revocation: {
						confirmed: true,
						commitment: "finalized",
						programId: receipt.binding.programId,
						genesisHash: receipt.binding.genesisHash,
						walletAddress: receipt.binding.walletAddress,
						credentialRecord: receipt.binding.credentialRecord,
						enrollmentVersion: receipt.binding.enrollmentVersion,
						operationId: receipt.binding.operationId,
						transactionId: receipt.transactionId,
					},
				});
			},
		),
	};
}

function rejected(): APIError {
	return new APIError("UNAUTHORIZED", {
		code: "passkey_removal_not_accepted",
		message: "Passkey removal was not accepted. Start again.",
	});
}

function unavailable(): APIError {
	return new APIError("SERVICE_UNAVAILABLE", {
		code: "passkey_removal_unavailable",
		message: "Passkey removal is unavailable.",
	});
}

async function integrationCall<T>(call: () => Promise<T>): Promise<T> {
	try {
		return structuredClone(await call());
	} catch {
		throw unavailable();
	}
}
