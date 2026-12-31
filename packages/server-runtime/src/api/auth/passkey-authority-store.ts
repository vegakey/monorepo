import type { Pool, PoolClient } from "pg";
import { extractNativePasskeyPublicKey } from "./native-passkey";

export const ACCOUNT_PASSKEY_AUTHORITY_FRESH_AGE_MS = 300_000;

export interface AuthoritySession {
	accountId: string;
	sessionId: string;
	origin: string;
}
export interface AuthorityKey {
	id: string;
	userId: string;
	credentialID: string;
	publicKey: string;
	counter: number;
}
export interface AuthoritySnapshot {
	current: { id: string; credentialID: string; publicKey: string; verifiedAt: number } | null;
	main: AuthorityKey | null;
	canManage: boolean;
}
export type RegistrationAuthorization =
	| { kind: "bootstrap" }
	| {
			kind: "main";
			passkeyId: string;
			credentialId: string;
			publicKey: string;
			verifiedAt: number;
	  };
export interface RegistrationRecord extends AuthorityKey {
	name?: string | undefined;
	deviceType: string;
	backedUp: boolean;
	transports: string;
	aaguid: string;
	createdAt: Date;
}
export interface AccountPasskeyAuthorityStore {
	snapshot(session: AuthoritySession): Promise<AuthoritySnapshot>;
	authorizeRegistration(session: AuthoritySession): Promise<RegistrationAuthorization>;
	register(
		session: AuthoritySession,
		authorization: RegistrationAuthorization,
		record: RegistrationRecord,
	): Promise<void>;
	recordAuthentication(session: AuthoritySession, key: AuthorityKey): Promise<void>;
	verify(
		session: AuthoritySession,
		key: AuthorityKey,
		newCounter: number,
		expiresAt: Date,
	): Promise<void>;
	signInRemovalTarget(
		session: AuthoritySession,
		id: string,
	): Promise<{ target: AuthorityKey; main: AuthorityKey } | null>;
	removeSignIn(
		session: AuthoritySession,
		target: AuthorityKey,
		main: AuthorityKey,
		newCounter: number,
		expiresAt: Date,
	): Promise<void>;
}

/** Explicit migration only. No existing credentials gain inferred classification or provenance. */
export async function ensureAccountPasskeyAuthoritySchema(
	pool: Pick<Pool, "query">,
): Promise<void> {
	await pool.query(`CREATE TABLE IF NOT EXISTS "vegakey_account_passkey_session" (
		"session_id" text PRIMARY KEY REFERENCES "session" ("id") ON DELETE CASCADE,
		"account_id" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
		"passkey_id" text NOT NULL,
		"credential_id" text NOT NULL,
		"cose_public_key" text NOT NULL,
		"origin" text NOT NULL,
		"verified_at" timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds', clock_timestamp())
	)`);
	await pool.query(`CREATE INDEX IF NOT EXISTS "vegakey_account_passkey_session_key"
		ON "vegakey_account_passkey_session" ("account_id", "passkey_id")`);
	await pool.query(`CREATE TABLE IF NOT EXISTS "vegakey_account_passkey_signin" (
		"passkey_id" text PRIMARY KEY REFERENCES "passkey" ("id") ON DELETE CASCADE,
		"account_id" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
		"credential_id" text NOT NULL,
		"cose_public_key" text NOT NULL
	)`);
}

interface Identity {
	passkey_id: string;
	credential_id: string;
	cose_public_key: string;
}
interface Wallet extends Identity {
	status: string;
	chain_state: {
		algorithm?: string;
		rawPublicKeyBase64?: string;
		rpId?: string;
		origins?: unknown;
	};
}
interface Proof extends Identity {
	origin: string;
	verified_at: Date;
	fresh: boolean;
}
interface State {
	keys: AuthorityKey[];
	wallets: Wallet[];
	proof: Proof | undefined;
}
const rejected = () => new Error("Passkey authority was not accepted. Start again.");
function sameIdentity(key: AuthorityKey, identity: Identity): boolean {
	return (
		key.id === identity.passkey_id &&
		key.credentialID === identity.credential_id &&
		key.publicKey === identity.cose_public_key
	);
}
function sameKey(left: AuthorityKey, right: AuthorityKey): boolean {
	return (
		left.userId === right.userId &&
		left.id === right.id &&
		left.credentialID === right.credentialID &&
		left.publicKey === right.publicKey &&
		left.counter === right.counter
	);
}
function validCounter(counter: number): boolean {
	return Number.isSafeInteger(counter) && counter >= 0 && counter <= 0xffff_ffff;
}
type ExpectedPasskeys = { rpID: string; origins: readonly string[] };
function retainedWallets(state: State): Wallet[] {
	return state.wallets.filter((wallet) => wallet.status === "pending" || wallet.status === "ready");
}
function consistentRoot(wallets: Wallet[]): boolean {
	const root = wallets[0];
	if (!root) return true;
	return wallets.every(
		(wallet) =>
			wallet.passkey_id === root.passkey_id &&
			wallet.credential_id === root.credential_id &&
			wallet.cose_public_key === root.cose_public_key,
	);
}
function readyMain(
	state: State,
	session: AuthoritySession,
	expected?: ExpectedPasskeys,
): AuthorityKey | null {
	const wallets = retainedWallets(state);
	if (!consistentRoot(wallets)) return null;
	const root = wallets[0];
	if (!root) return null;
	const key = state.keys.find((candidate) => sameIdentity(candidate, root));
	if (!key) return null;
	try {
		const root = extractNativePasskeyPublicKey(Buffer.from(key.publicKey, "base64"));
		const ready = wallets.some((wallet) => {
			if (wallet.status !== "ready") return false;
			const chain = wallet.chain_state;
			if (!chain) return false;
			return (
				(!expected ||
					(chain.rpId === expected.rpID &&
						JSON.stringify(chain.origins) === JSON.stringify(expected.origins))) &&
				root.algorithm === (chain.algorithm ?? "ml-dsa-44") &&
				Buffer.from(root.publicKey).toString("base64") === chain.rawPublicKeyBase64 &&
				Array.isArray(chain.origins) &&
				chain.origins.includes(session.origin)
			);
		});
		return ready ? key : null;
	} catch {
		return null;
	}
}
function snapshotOf(
	state: State,
	session: AuthoritySession,
	expected?: ExpectedPasskeys,
): AuthoritySnapshot {
	const main = readyMain(state, session, expected);
	const proof = state.proof;
	const key = proof && state.keys.find((candidate) => sameIdentity(candidate, proof));
	const current =
		key && proof
			? {
					id: key.id,
					credentialID: key.credentialID,
					publicKey: key.publicKey,
					verifiedAt: proof.verified_at.getTime(),
				}
			: null;
	return {
		current,
		main,
		canManage: !!(
			current &&
			main &&
			proof?.fresh &&
			proof.origin === session.origin &&
			sameIdentity(main, proof)
		),
	};
}

/**
 * The wallet lock namespace also serializes first binding with inventory changes.
 * Every mutation holds the eligible user and session rows until commit. External
 * verifiers own challenge consumption, RP validation and cryptographic verification.
 */
export function createPostgresAccountPasskeyAuthorityStore(
	pool: Pick<Pool, "connect">,
	options: { nativeSignInOnly?: boolean; expectedPasskeys?: ExpectedPasskeys } = {},
): AccountPasskeyAuthorityStore {
	async function live(client: PoolClient, session: AuthoritySession): Promise<void> {
		const result = await client.query(
			`SELECT s."id" FROM "session" s JOIN "user" u ON u."id" = s."userId"
			WHERE s."id" = $1 AND s."userId" = $2 AND s."expiresAt" > clock_timestamp()
			AND ((u."email" IS NULL AND u."emailVerified" = false) OR (u."email" IS NOT NULL AND u."email" <> '' AND u."emailVerified" = true))
			FOR UPDATE OF s, u`,
			[session.sessionId, session.accountId],
		);
		if (result.rowCount !== 1 || !session.origin) throw rejected();
	}
	async function transaction<T>(
		session: AuthoritySession,
		work: (client: PoolClient) => Promise<T>,
	): Promise<T> {
		const client = await pool.connect();
		let releaseError: Error | undefined;
		try {
			await client.query("BEGIN");
			await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
				`vegakey-account-wallet-v1:${session.accountId}`,
			]);
			await live(client, session);
			const result = await work(client);
			await live(client, session);
			await client.query("COMMIT");
			return result;
		} catch (error) {
			try {
				await client.query("ROLLBACK");
			} catch (rollbackError) {
				releaseError =
					rollbackError instanceof Error
						? rollbackError
						: new Error("Passkey transaction rollback failed");
			}
			throw error;
		} finally {
			// A failed rollback must never return a connection holding account locks.
			client.release(releaseError);
		}
	}
	async function read(client: PoolClient, session: AuthoritySession): Promise<State> {
		const keys = await client.query<AuthorityKey>(
			`SELECT "id", "userId", "credentialID", "publicKey", "counter" FROM "passkey" WHERE "userId" = $1 ORDER BY "id" FOR UPDATE`,
			[session.accountId],
		);
		// react-doctor-disable-next-line react-doctor/server-sequential-independent-await -- Row locks on one PostgreSQL transaction follow the account lock order.
		const wallet = await client.query<Wallet>(
			`SELECT "passkey_id", "credential_id", "cose_public_key", "status", "chain_state" FROM "vegakey_account_wallet" WHERE "account_id" = $1 FOR UPDATE`,
			[session.accountId],
		);
		const proof = await client.query<Proof>(
			`SELECT "passkey_id", "credential_id", "cose_public_key", "origin", "verified_at",
			("verified_at" <= clock_timestamp() AND "verified_at" >= clock_timestamp() - interval '300 seconds') AS fresh
			FROM "vegakey_account_passkey_session" WHERE "session_id" = $1 AND "account_id" = $2 FOR UPDATE`,
			[session.sessionId, session.accountId],
		);
		return { keys: keys.rows, wallets: wallet.rows, proof: proof.rows[0] };
	}
	async function persistProof(
		client: PoolClient,
		session: AuthoritySession,
		key: AuthorityKey,
		expiresAt?: Date,
	): Promise<void> {
		const result = await client.query(
			`INSERT INTO "vegakey_account_passkey_session"
			("session_id", "account_id", "passkey_id", "credential_id", "cose_public_key", "origin", "verified_at")
			SELECT $1,$2,$3,$4,$5,$6,date_trunc('milliseconds',clock_timestamp())
			WHERE ($7::timestamptz IS NULL OR $7::timestamptz > clock_timestamp())
			AND EXISTS (SELECT 1 FROM "session" WHERE "id" = $1 AND "userId" = $2 AND "expiresAt" > clock_timestamp())
			ON CONFLICT ("session_id") DO UPDATE SET "account_id" = EXCLUDED."account_id", "passkey_id" = EXCLUDED."passkey_id",
			"credential_id" = EXCLUDED."credential_id", "cose_public_key" = EXCLUDED."cose_public_key", "origin" = EXCLUDED."origin", "verified_at" = EXCLUDED."verified_at"`,
			[
				session.sessionId,
				session.accountId,
				key.id,
				key.credentialID,
				key.publicKey,
				session.origin,
				expiresAt ?? null,
			],
		);
		if (result.rowCount !== 1) throw rejected();
	}
	async function counter(
		client: PoolClient,
		session: AuthoritySession,
		key: AuthorityKey,
		newCounter: number,
		expiresAt: Date,
	): Promise<void> {
		if (
			key.userId !== session.accountId ||
			!validCounter(key.counter) ||
			!validCounter(newCounter) ||
			((newCounter !== 0 || key.counter !== 0) && newCounter <= key.counter) ||
			!Number.isFinite(expiresAt.getTime())
		)
			throw rejected();
		const result = await client.query(
			`UPDATE "passkey" SET "counter" = $6
			WHERE "id" = $1 AND "userId" = $2 AND "credentialID" = $3 AND "publicKey" = $4 AND "counter" = $5
			AND $7::timestamptz > clock_timestamp()
			AND EXISTS (SELECT 1 FROM "session" WHERE "id" = $8 AND "userId" = $2 AND "expiresAt" > clock_timestamp())`,
			[
				key.id,
				session.accountId,
				key.credentialID,
				key.publicKey,
				key.counter,
				newCounter,
				expiresAt,
				session.sessionId,
			],
		);
		if (result.rowCount !== 1) throw rejected();
	}
	function authorization(state: State, session: AuthoritySession): RegistrationAuthorization {
		if (state.keys.length === 0 && state.wallets.length === 0) return { kind: "bootstrap" };
		const snapshot = snapshotOf(state, session, options.expectedPasskeys);
		if (!snapshot.canManage || !snapshot.main || !snapshot.current) throw rejected();
		return {
			kind: "main",
			passkeyId: snapshot.main.id,
			credentialId: snapshot.main.credentialID,
			publicKey: snapshot.main.publicKey,
			verifiedAt: snapshot.current.verifiedAt,
		};
	}
	async function removal(
		client: PoolClient,
		session: AuthoritySession,
		state: State,
		id: string,
	): Promise<{ target: AuthorityKey; main: AuthorityKey } | null> {
		const wallets = retainedWallets(state);
		// Reject instead of returning null: callers may otherwise enter custom removal.
		if (!consistentRoot(wallets) || wallets.some((wallet) => wallet.passkey_id === id))
			throw rejected();
		const target = state.keys.find((key) => key.id === id);
		if (!target) return null;
		if (
			wallets.some(
				(wallet) =>
					wallet.credential_id === target.credentialID ||
					wallet.cose_public_key === target.publicKey,
			)
		)
			throw rejected();
		const classification = await client.query<Identity>(
			`SELECT "passkey_id", "credential_id", "cose_public_key" FROM "vegakey_account_passkey_signin" WHERE "passkey_id" = $1 AND "account_id" = $2 FOR UPDATE`,
			[id, session.accountId],
		);
		if (!classification.rows[0] && !options.nativeSignInOnly) return null;
		if (classification.rows[0] && !sameIdentity(target, classification.rows[0])) throw rejected();
		const main = readyMain(state, session, options.expectedPasskeys);
		if (!main) return null;
		if (!classification.rows[0]) {
			// Only trusted native-only runtime configuration may classify legacy keys.
			// A revocation adapter's absent binding is never evidence for this branch.
			const inserted = await client.query(
				`INSERT INTO "vegakey_account_passkey_signin" ("passkey_id","account_id","credential_id","cose_public_key")
				SELECT "id","userId","credentialID","publicKey" FROM "passkey"
				WHERE "id" = $1 AND "userId" = $2 AND "credentialID" = $3 AND "publicKey" = $4`,
				[target.id, session.accountId, target.credentialID, target.publicKey],
			);
			if (inserted.rowCount !== 1) throw rejected();
		}
		return { target, main };
	}
	return {
		snapshot: (session) =>
			transaction(session, async (client) =>
				snapshotOf(await read(client, session), session, options.expectedPasskeys),
			),
		authorizeRegistration: (session) =>
			transaction(session, async (client) => authorization(await read(client, session), session)),
		register: (session, approved, record) =>
			transaction(session, async (client) => {
				if (record.userId !== session.accountId || !validCounter(record.counter)) throw rejected();
				const current = authorization(await read(client, session), session);
				if (
					approved.kind !== current.kind ||
					(current.kind === "main" &&
						(approved.kind !== "main" ||
							approved.passkeyId !== current.passkeyId ||
							approved.credentialId !== current.credentialId ||
							approved.publicKey !== current.publicKey ||
							approved.verifiedAt !== current.verifiedAt))
				)
					throw rejected();
				const inserted = await client.query(
					`INSERT INTO "passkey" ("id","userId","name","credentialID","publicKey","counter","deviceType","backedUp","transports","aaguid","createdAt")
				SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11
				WHERE EXISTS (SELECT 1 FROM "session" WHERE "id" = $12 AND "userId" = $2 AND "expiresAt" > clock_timestamp())
				AND ($13::timestamptz IS NULL OR EXISTS (SELECT 1 FROM "vegakey_account_passkey_session" WHERE "session_id" = $12 AND "account_id" = $2 AND "origin" = $14 AND "verified_at" = $13::timestamptz AND "verified_at" <= clock_timestamp() AND "verified_at" >= clock_timestamp() - interval '300 seconds'))`,
					[
						record.id,
						record.userId,
						record.name ?? null,
						record.credentialID,
						record.publicKey,
						record.counter,
						record.deviceType,
						record.backedUp,
						record.transports,
						record.aaguid,
						record.createdAt,
						session.sessionId,
						current.kind === "main" ? new Date(current.verifiedAt) : null,
						session.origin,
					],
				);
				if (inserted.rowCount !== 1) throw rejected();
				await client.query(
					`INSERT INTO "vegakey_account_passkey_signin" ("passkey_id","account_id","credential_id","cose_public_key") VALUES ($1,$2,$3,$4)`,
					[record.id, record.userId, record.credentialID, record.publicKey],
				);
			}),
		recordAuthentication: (session, key) =>
			transaction(session, async (client) => {
				const state = await read(client, session);
				if (!state.keys.some((current) => sameKey(current, key))) throw rejected();
				await persistProof(client, session, key);
			}),
		verify: (session, key, newCounter, expiresAt) =>
			transaction(session, async (client) => {
				const state = await read(client, session);
				if (!state.keys.some((current) => sameKey(current, key))) throw rejected();
				await counter(client, session, key, newCounter, expiresAt);
				await persistProof(client, session, key, expiresAt);
			}),
		signInRemovalTarget: (session, id) =>
			transaction(session, async (client) =>
				removal(client, session, await read(client, session), id),
			),
		removeSignIn: (session, target, main, newCounter, expiresAt) =>
			transaction(session, async (client) => {
				const current = await removal(client, session, await read(client, session), target.id);
				if (!current || !sameKey(current.target, target) || !sameKey(current.main, main))
					throw rejected();
				await counter(client, session, main, newCounter, expiresAt);
				const removed = await client.query(
					`DELETE FROM "passkey" WHERE "id" = $1 AND "userId" = $2 AND "credentialID" = $3 AND "publicKey" = $4 AND "counter" = $5 AND $6::timestamptz > clock_timestamp()`,
					[
						target.id,
						session.accountId,
						target.credentialID,
						target.publicKey,
						target.counter,
						expiresAt,
					],
				);
				if (removed.rowCount !== 1) throw rejected();
				// Includes the requesting session when it was established by the removed key.
				// Its fresh main assertion changes its provenance before revocation below.
				await persistProof(client, session, main, expiresAt);
				await client.query(
					`DELETE FROM "session" s WHERE s."userId" = $1 AND s."id" <> $3
				AND (NOT EXISTS (SELECT 1 FROM "vegakey_account_passkey_session" p WHERE p."session_id" = s."id" AND p."account_id" = $1)
				OR EXISTS (SELECT 1 FROM "vegakey_account_passkey_session" p WHERE p."session_id" = s."id" AND p."account_id" = $1 AND p."passkey_id" = $2))`,
					[session.accountId, target.id, session.sessionId],
				);
			}),
	};
}
