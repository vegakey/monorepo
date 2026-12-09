import { isAddress } from "@solana/kit";
import {
	VEGAKEY_AGENT_SCOPES,
	VegakeyAccountError,
	type VegakeyAccountProvider,
	type VegakeyAccountSession,
	type VegakeyAgentGrant,
	type VegakeyPasskeyAdapter,
	type VegakeyPasskeyChallenge,
	type VegakeyPasskeyMode,
	type VegakeySolanaAccount,
} from "./accounts";

export interface MockAccountAdaptersOptions {
	account?: VegakeySolanaAccount;
	/** Positive safe integer milliseconds. Defaults to one hour. */
	sessionDurationMs?: number;
	/** Positive safe integer milliseconds. Defaults to one minute. */
	challengeDurationMs?: number;
	/** Keep the account client's Date.now clock aligned when testing expiry. */
	now?: () => number;
}

function invalid(message: string): never {
	throw new VegakeyAccountError("INVALID_INPUT", message);
}
const identifier = (value: unknown): value is string =>
	typeof value === "string" &&
	value.length > 0 &&
	value.length <= 256 &&
	value.trim() === value &&
	!/\p{Cc}/u.test(value);
const positive = (value: number): boolean => Number.isSafeInteger(value) && value > 0;
const duration = (value: number): number => {
	if (!positive(value)) invalid("Mock durations must be positive safe integer milliseconds.");
	return value;
};
const deadline = (time: number, length: number): number => {
	const value = time + length;
	if (!positive(value)) invalid("The mock expiry must be a safe integer timestamp.");
	return value;
};
const copySession = (session: VegakeyAccountSession): VegakeyAccountSession =>
	Object.freeze({ ...session, account: Object.freeze({ ...session.account }) });
const copyGrant = (grant: VegakeyAgentGrant): VegakeyAgentGrant =>
	Object.freeze({ ...grant, scopes: Object.freeze([...grant.scopes]) });

let instance = 0;

/**
 * Test-only memory fake for createVegakeyAccountClient. No cookies, private keys,
 * production bearer authority, WebAuthn verification or chain signing.
 * Each call starts signed out and owns an isolated account lifecycle.
 */
export function createMockAccountAdapters(options: MockAccountAdaptersOptions = {}): {
	provider: VegakeyAccountProvider;
	passkeys: VegakeyPasskeyAdapter;
} {
	const sessionDuration = duration(options.sessionDurationMs ?? 3_600_000);
	const challengeDuration = duration(options.challengeDurationMs ?? 60_000);
	const clock = options.now ?? Date.now;
	const now = (): number => {
		const value = clock();
		if (!positive(value)) invalid("The mock clock must return a positive safe integer timestamp.");
		return value;
	};
	const configured = options.account ?? {
		id: "mock-account",
		address: "11111111111111111111111111111111",
		chain: "solana:devnet",
	};
	if (
		!identifier(configured.id) ||
		typeof configured.address !== "string" ||
		!isAddress(configured.address) ||
		!["solana:mainnet", "solana:devnet", "solana:testnet"].includes(configured.chain)
	)
		invalid("Provide a valid mock Solana account.");
	const account: VegakeySolanaAccount = Object.freeze({
		id: configured.id,
		address: configured.address,
		chain: configured.chain,
	});
	deadline(now(), sessionDuration);
	deadline(now(), challengeDuration);
	const prefix = `mock-${++instance}`;
	let sequence = 0;
	const id = (kind: string) => `${prefix}-${kind}-${++sequence}`;
	const challenges = new Map<string, VegakeyPasskeyChallenge>();
	const responses = new WeakMap<object, { id: string; mode: VegakeyPasskeyMode }>();
	const grants = new Map<string, VegakeyAgentGrant>();
	let current: VegakeyAccountSession | null = null;
	const requireSession = (session: VegakeyAccountSession): VegakeyAccountSession => {
		if (current && current.expiresAt <= now()) {
			current = null;
			throw new VegakeyAccountError("SESSION_EXPIRED", "The mock session expired.");
		}
		if (
			!current ||
			!session ||
			session.id !== current.id ||
			session.expiresAt !== current.expiresAt ||
			session.account?.id !== account.id ||
			session.account.address !== account.address ||
			session.account.chain !== account.chain
		)
			throw new VegakeyAccountError("SESSION_REQUIRED", "Provide the current exact mock session.");
		return current;
	};
	const respond = async (challenge: VegakeyPasskeyChallenge, mode: VegakeyPasskeyMode) => {
		const pending = challenges.get(challenge.id);
		if (
			!pending ||
			pending.mode !== mode ||
			challenge.mode !== mode ||
			challenge.expiresAt !== pending.expiresAt ||
			pending.expiresAt <= now()
		) {
			invalid("Provide a live mock challenge for this passkey mode.");
		}
		const response = Object.freeze({ challengeId: pending.id, mode });
		responses.set(response, { id: pending.id, mode });
		return response;
	};
	const provider: VegakeyAccountProvider = {
		async beginPasskey({ mode }) {
			if (mode !== "create" && mode !== "sign-in") invalid("Select a supported passkey mode.");
			const challenge = Object.freeze({
				id: id("challenge"),
				mode,
				expiresAt: deadline(now(), challengeDuration),
				options: Object.freeze({ testOnly: true }),
			});
			challenges.set(challenge.id, challenge);
			return { ...challenge };
		},
		async completePasskey({ challengeId, credential }) {
			const challenge = challenges.get(challengeId);
			challenges.delete(challengeId);
			const response =
				credential !== null && typeof credential === "object"
					? responses.get(credential)
					: undefined;
			if (
				!challenge ||
				challenge.expiresAt <= now() ||
				response?.id !== challenge.id ||
				response.mode !== challenge.mode
			) {
				invalid("The mock challenge is expired, consumed or does not match its response.");
			}
			responses.delete(credential as object);
			current = Object.freeze({
				id: id("session"),
				account,
				expiresAt: deadline(now(), sessionDuration),
			});
			return copySession(current);
		},
		async restoreSession() {
			if (current && current.expiresAt <= now()) current = null;
			return current ? copySession(current) : null;
		},
		async signOut({ session }) {
			requireSession(session);
			current = null;
		},
		async grantAgentAccess({ session, agentId, scopes, expiresAt }) {
			const owner = requireSession(session);
			const createdAt = now();
			if (
				!identifier(agentId) ||
				!Array.isArray(scopes) ||
				scopes.length === 0 ||
				scopes.some((scope) => !VEGAKEY_AGENT_SCOPES.includes(scope)) ||
				new Set(scopes).size !== scopes.length ||
				!positive(expiresAt) ||
				expiresAt <= createdAt ||
				expiresAt > owner.expiresAt
			) {
				invalid("Provide supported unique scopes and access expiring within the mock session.");
			}
			const grant = copyGrant({
				id: id("grant"),
				agentId,
				scopes,
				expiresAt,
				createdAt,
				accountId: account.id,
				sessionId: owner.id,
			});
			grants.set(grant.id, grant);
			return copyGrant(grant);
		},
		async listAgentGrants({ session }) {
			const owner = requireSession(session);
			return Object.freeze(
				[...grants.values()].filter((grant) => grant.sessionId === owner.id).map(copyGrant),
			);
		},
		async revokeAgentAccess({ session, grantId }) {
			const owner = requireSession(session);
			const grant = grants.get(grantId);
			if (!grant || grant.sessionId !== owner.id)
				invalid("The mock grant does not belong to this session.");
			const revoked = copyGrant({ ...grant, revokedAt: grant.revokedAt ?? now() });
			grants.set(grantId, revoked);
			return copyGrant(revoked);
		},
	};
	return {
		provider,
		passkeys: {
			create: (challenge) => respond(challenge, "create"),
			get: (challenge) => respond(challenge, "sign-in"),
		},
	};
}
