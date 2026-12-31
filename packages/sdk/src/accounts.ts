/** Provider-backed passkey accounts. The provider is the authorization authority. */
import { isAddress } from "@solana/kit";

export const VEGAKEY_AGENT_SCOPES = Object.freeze([
	"account:read",
	"transactions:prepare",
	"transactions:sign",
	"transactions:send",
] as const);
export type VegakeyAgentScope = (typeof VEGAKEY_AGENT_SCOPES)[number];
export type VegakeyAccountChain = "solana:mainnet" | "solana:devnet" | "solana:testnet";
export type VegakeyPasskeyMode = "create" | "sign-in";

export interface VegakeySolanaAccount {
	readonly id: string;
	/** Provider-verified Solana address. This alone does not prove deployment or custody. */
	readonly address: string;
	readonly chain: VegakeyAccountChain;
}

export interface VegakeyAccountSession {
	readonly id: string;
	readonly account: VegakeySolanaAccount;
	/** Unix time in milliseconds. Credentials stay inside the provider. */
	readonly expiresAt: number;
}

export interface VegakeyPasskeyChallenge {
	readonly id: string;
	readonly mode: VegakeyPasskeyMode;
	readonly expiresAt: number;
	/** Provider-specific WebAuthn options, decoded by the passkey adapter. */
	readonly options: unknown;
}

export interface VegakeyPasskeyAdapter {
	create(challenge: VegakeyPasskeyChallenge): Promise<unknown>;
	get(challenge: VegakeyPasskeyChallenge): Promise<unknown>;
}

/**
 * Browser adapter for providers using WebAuthn JSON options and responses.
 * Requires a secure context and native WebAuthn JSON support. The service must
 * still verify the returned credential. No browser globals are used at import.
 */
export function createBrowserPasskeyAdapter(): VegakeyPasskeyAdapter {
	return {
		async create(challenge) {
			const credentialClass = requireBrowserPasskeys();
			validateChallenge(challenge, "create");
			if (!record(challenge.options))
				throw error("PASSKEY_ERROR", "Provide WebAuthn creation options as JSON.");
			const publicKey = credentialClass.parseCreationOptionsFromJSON(
				challenge.options as unknown as PublicKeyCredentialCreationOptionsJSON,
			);
			publicKey.authenticatorSelection = {
				...publicKey.authenticatorSelection,
				userVerification: "required",
			};
			const credential = await navigator.credentials.create({ publicKey });
			if (!(credential instanceof credentialClass))
				throw error("PASSKEY_ERROR", "The browser returned no passkey credential.");
			return credential.toJSON();
		},
		async get(challenge) {
			const credentialClass = requireBrowserPasskeys();
			validateChallenge(challenge, "sign-in");
			if (!record(challenge.options))
				throw error("PASSKEY_ERROR", "Provide WebAuthn request options as JSON.");
			const publicKey = credentialClass.parseRequestOptionsFromJSON(
				challenge.options as unknown as PublicKeyCredentialRequestOptionsJSON,
			);
			publicKey.userVerification = "required";
			const credential = await navigator.credentials.get({ publicKey });
			if (!(credential instanceof credentialClass))
				throw error("PASSKEY_ERROR", "The browser returned no passkey credential.");
			return credential.toJSON();
		},
	};
}

function requireBrowserPasskeys(): typeof PublicKeyCredential {
	if (
		typeof navigator === "undefined" ||
		!globalThis.isSecureContext ||
		typeof PublicKeyCredential === "undefined" ||
		!navigator.credentials ||
		typeof PublicKeyCredential.parseCreationOptionsFromJSON !== "function" ||
		typeof PublicKeyCredential.parseRequestOptionsFromJSON !== "function"
	) {
		throw error(
			"PASSKEY_ERROR",
			"This browser needs a secure context and WebAuthn JSON support. Provide a compatible passkey adapter.",
		);
	}
	return PublicKeyCredential;
}

export interface VegakeyAgentAccessInput {
	readonly agentId: string;
	readonly scopes: readonly VegakeyAgentScope[];
	readonly expiresAt: number;
}

export interface VegakeyAgentGrant extends VegakeyAgentAccessInput {
	readonly id: string;
	readonly accountId: string;
	readonly sessionId: string;
	readonly createdAt: number;
	readonly revokedAt?: number;
}

/**
 * Implement with a trusted service. Verify WebAuthn challenge, RP ID, origin,
 * user verification and replay protection on that service. Bind every operation
 * to its authenticated session. Enforce grants, expiry and revocation at execution,
 * including rejecting grants whose issuing session has expired or been revoked.
 * Session IDs supplied by this client are context, never authorization by themselves.
 */
export interface VegakeyAccountProvider {
	beginPasskey(input: { mode: VegakeyPasskeyMode }): Promise<VegakeyPasskeyChallenge>;
	completePasskey(input: {
		challengeId: string;
		credential: unknown;
	}): Promise<VegakeyAccountSession>;
	/**
	 * Confirm a live session or silently renew identity under provider policy.
	 * Keep durable credentials inside the provider. Never prompt for a passkey,
	 * create an account or extend agent grants. Return null when signed out.
	 */
	restoreSession?(): Promise<VegakeyAccountSession | null>;
	signOut(input: { session: VegakeyAccountSession }): Promise<void>;
	grantAgentAccess?(
		input: VegakeyAgentAccessInput & {
			session: VegakeyAccountSession;
		},
	): Promise<VegakeyAgentGrant>;
	listAgentGrants?(input: {
		session: VegakeyAccountSession;
	}): Promise<readonly VegakeyAgentGrant[]>;
	revokeAgentAccess?(input: {
		session: VegakeyAccountSession;
		grantId: string;
	}): Promise<VegakeyAgentGrant>;
}

export type VegakeyAccountOperation =
	| "createAccount"
	| "signIn"
	| "restore"
	| "signOut"
	| "grantAgentAccess"
	| "listAgentGrants"
	| "revokeAgentAccess";

export interface VegakeyAccountState {
	/** All in-flight calls, including concurrent grant reads. */
	readonly pendingOperations?: readonly VegakeyAccountOperation[];
	readonly error?: unknown;
	readonly status: "signed-out" | "signed-in" | "closed";
	readonly session: VegakeyAccountSession | null;
	/** Present and true while provider-backed restoration is pending. */
	readonly isRestoring?: boolean;
}

export type VegakeyAccountErrorCode =
	| "INVALID_INPUT"
	| "INVALID_PROVIDER_RESPONSE"
	| "PROVIDER_ERROR"
	| "PASSKEY_ERROR"
	| "CHALLENGE_EXPIRED"
	| "SESSION_REQUIRED"
	| "SESSION_EXPIRED"
	| "STALE_OPERATION"
	| "CLIENT_CLOSED"
	| "OPERATION_IN_PROGRESS"
	| "UNSUPPORTED_CAPABILITY";

export class VegakeyAccountError extends Error {
	override readonly name = "VegakeyAccountError";
	constructor(
		readonly code: VegakeyAccountErrorCode,
		message: string,
		options?: ErrorOptions,
	) {
		super(message, options);
	}
}

export interface VegakeyAccountClient {
	createAccount(): Promise<VegakeyAccountSession>;
	signIn(): Promise<VegakeyAccountSession>;
	/**
	 * Explicitly recheck provider identity without prompts. Clears the old local view
	 * before confirmation. Concurrent calls coalesce. Providers without restoration
	 * preserve the current live session or return null when signed out.
	 */
	restore(): Promise<VegakeyAccountSession | null>;
	/** Clears the local session immediately and asks the provider to revoke it. */
	signOut(): Promise<void>;
	grantAgentAccess(input: VegakeyAgentAccessInput): Promise<VegakeyAgentGrant>;
	listAgentGrants(): Promise<readonly VegakeyAgentGrant[]>;
	revokeAgentAccess(grantId: string): Promise<VegakeyAgentGrant>;
	/** Clears the last observable error without retrying a request. */
	resetError(): void;
	getState(): VegakeyAccountState;
	subscribe(listener: () => void): () => void;
	/** Invalidates pending local work. Does not revoke the provider session or grants. */
	close(): void;
}

export interface VegakeyAccountClientOptions {
	/** Owns durable authentication. Construction never starts restoration. */
	provider: VegakeyAccountProvider;
	passkeys: VegakeyPasskeyAdapter;
}

export function createVegakeyAccountClient(
	options: VegakeyAccountClientOptions,
): VegakeyAccountClient {
	if (!options?.provider || !options?.passkeys) {
		throw error("INVALID_INPUT", "Provide a trusted account provider and a passkey adapter.");
	}
	for (const method of ["beginPasskey", "completePasskey", "signOut"] as const) {
		if (typeof options.provider[method] !== "function") {
			throw error("INVALID_INPUT", `The account provider must implement ${method}.`);
		}
	}
	if (typeof options.passkeys.create !== "function" || typeof options.passkeys.get !== "function") {
		throw error("INVALID_INPUT", "The passkey adapter must implement create and get.");
	}
	if (
		options.provider.restoreSession !== undefined &&
		typeof options.provider.restoreSession !== "function"
	) {
		throw error(
			"INVALID_INPUT",
			"The account provider must implement restoreSession as a function.",
		);
	}
	const client = new AccountClient(options.provider, options.passkeys);
	let restoration: Promise<VegakeyAccountSession | null> | undefined;
	return {
		createAccount: () => client.observe("createAccount", () => client.createAccount()),
		signIn: () => client.observe("signIn", () => client.signIn()),
		restore: () => {
			if (!options.provider.restoreSession) return client.restore();
			if (restoration) return restoration;
			const pending = client.observe("restore", () => client.restore());
			restoration = pending;
			void pending
				.finally(() => {
					if (restoration === pending) restoration = undefined;
				})
				.catch(() => {});
			return pending;
		},
		signOut: () => client.observe("signOut", () => client.signOut()),
		grantAgentAccess: (input) =>
			client.observe("grantAgentAccess", () => client.grantAgentAccess(input)),
		listAgentGrants: () => client.observe("listAgentGrants", () => client.listAgentGrants()),
		revokeAgentAccess: (id) =>
			client.observe("revokeAgentAccess", () => client.revokeAgentAccess(id)),
		getState: () => client.getState(),
		subscribe: (listener) => client.subscribe(listener),
		resetError: () => client.resetError(),
		close: () => client.close(),
	};
}

const SIGNED_OUT: VegakeyAccountState = Object.freeze({ status: "signed-out", session: null });
const RESTORING: VegakeyAccountState = Object.freeze({
	status: "signed-out",
	session: null,
	isRestoring: true,
});
const CLOSED: VegakeyAccountState = Object.freeze({ status: "closed", session: null });

class AccountClient implements VegakeyAccountClient {
	private state: VegakeyAccountState = SIGNED_OUT;
	private revision = 0;
	private pending = new Map<symbol, VegakeyAccountOperation>();
	private lastError: unknown;
	private notifying = false;
	private authenticating = false;
	private restoring: Promise<VegakeyAccountSession | null> | undefined;
	private restoringFromSession: VegakeyAccountSession | null = null;
	private listeners = new Set<() => void>();
	private expiryTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(
		private provider: VegakeyAccountProvider,
		private passkeys: VegakeyPasskeyAdapter,
	) {}

	resetError(): void {
		this.lastError = undefined;
		this.setState(this.state);
	}

	async observe<T>(operation: VegakeyAccountOperation, call: () => Promise<T>): Promise<T> {
		this.assertOpen();
		const id = Symbol(operation);
		this.pending.set(id, operation);
		this.lastError = undefined;
		this.setState(this.state);
		let revision = this.revision;
		try {
			const result = call();
			revision = this.revision;
			return await result;
		} catch (cause) {
			if (this.revision === revision && this.state.status !== "closed") this.lastError = cause;
			throw cause;
		} finally {
			this.pending.delete(id);
			if (this.state.status !== "closed") this.setState(this.state);
		}
	}

	createAccount(): Promise<VegakeyAccountSession> {
		return this.authenticate("create");
	}
	signIn(): Promise<VegakeyAccountSession> {
		return this.authenticate("sign-in");
	}

	restore(): Promise<VegakeyAccountSession | null> {
		try {
			this.assertOpen();
			if (this.restoring) return this.restoring;
			if (this.authenticating)
				throw error("OPERATION_IN_PROGRESS", "A passkey request is already in progress.");
			if (!this.provider.restoreSession) return Promise.resolve(this.getState().session);
			const revision = ++this.revision;
			// Defer provider work until the pending owner is installed, including for observers.
			const restoring = Promise.resolve()
				.then(async () => {
					this.assertCurrent(revision);
					const result = await this.external(
						() => this.provider.restoreSession!(),
						"PROVIDER_ERROR",
						revision,
					);
					if (result === null) {
						this.setState(SIGNED_OUT);
						this.assertCurrent(revision);
						return null;
					}
					const session = validateSession(result);
					this.setState(Object.freeze({ status: "signed-in", session }));
					this.assertSession(session, revision);
					return session;
				})
				.finally(() => {
					if (this.restoring === restoring) {
						this.restoring = undefined;
						this.restoringFromSession = null;
					}
					if (this.revision === revision && this.state.isRestoring) this.setState(SIGNED_OUT);
				});
			this.restoring = restoring;
			this.restoringFromSession = this.state.session;
			// Invalidates the old session and all grant work before provider confirmation.
			this.setState(RESTORING);
			return restoring;
		} catch (cause) {
			return Promise.reject(cause);
		}
	}

	getState(): VegakeyAccountState {
		// Return a stable snapshot for useSyncExternalStore. Expiry also has a timer.
		if (this.state.session && this.state.session.expiresAt <= Date.now()) this.expire();
		return this.state;
	}

	subscribe(listener: () => void): () => void {
		this.assertOpen();
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	close(): void {
		if (this.state.status === "closed") return;
		this.revision++;
		this.setState(CLOSED);
		this.listeners.clear();
	}

	async signOut(): Promise<void> {
		this.assertOpen();
		const session = this.state.session ?? this.restoringFromSession;
		const revision = ++this.revision;
		this.setState(SIGNED_OUT);
		if (session) {
			await this.external(() => this.provider.signOut({ session }), "PROVIDER_ERROR", revision);
		}
	}

	async grantAgentAccess(input: VegakeyAgentAccessInput): Promise<VegakeyAgentGrant> {
		const { session, revision } = this.requireSession();
		if (!this.provider.grantAgentAccess)
			throw error("UNSUPPORTED_CAPABILITY", "This account provider does not support agent grants.");
		const request = validateAccess(input, session, "INVALID_INPUT");
		const result = await this.external(
			() => this.provider.grantAgentAccess!({ ...request, session }),
			"PROVIDER_ERROR",
			revision,
		);
		this.assertSession(session, revision);
		const grant = validateGrant(result, session);
		if (
			grant.revokedAt !== undefined ||
			grant.expiresAt <= Date.now() ||
			grant.agentId !== request.agentId ||
			grant.expiresAt > request.expiresAt ||
			grant.scopes.some((scope) => !request.scopes.includes(scope))
		) {
			throw error(
				"INVALID_PROVIDER_RESPONSE",
				"The provider returned a grant outside the requested access.",
			);
		}
		return grant;
	}

	async listAgentGrants(): Promise<readonly VegakeyAgentGrant[]> {
		const { session, revision } = this.requireSession();
		if (!this.provider.listAgentGrants)
			throw error("UNSUPPORTED_CAPABILITY", "This account provider does not support agent grants.");
		const result = await this.external(
			() => this.provider.listAgentGrants!({ session }),
			"PROVIDER_ERROR",
			revision,
		);
		this.assertSession(session, revision);
		if (!Array.isArray(result))
			throw error("INVALID_PROVIDER_RESPONSE", "The provider returned an invalid grant list.");
		const grants = result.map((grant) => validateGrant(grant, session));
		if (new Set(grants.map((grant) => grant.id)).size !== grants.length) {
			throw error("INVALID_PROVIDER_RESPONSE", "The provider returned duplicate grant IDs.");
		}
		return Object.freeze(grants);
	}

	async revokeAgentAccess(grantId: string): Promise<VegakeyAgentGrant> {
		const { session, revision } = this.requireSession();
		if (!this.provider.revokeAgentAccess)
			throw error("UNSUPPORTED_CAPABILITY", "This account provider does not support agent grants.");
		validateId(grantId, "INVALID_INPUT");
		const result = await this.external(
			() => this.provider.revokeAgentAccess!({ session, grantId }),
			"PROVIDER_ERROR",
			revision,
		);
		this.assertSession(session, revision);
		const grant = validateGrant(result, session);
		if (grant.id !== grantId || grant.revokedAt === undefined) {
			throw error("INVALID_PROVIDER_RESPONSE", "The provider did not confirm grant revocation.");
		}
		return grant;
	}

	private async authenticate(mode: VegakeyPasskeyMode): Promise<VegakeyAccountSession> {
		this.assertOpen();
		if (this.authenticating || this.restoring)
			throw error(
				"OPERATION_IN_PROGRESS",
				"An account authentication request is already in progress.",
			);
		if (this.getState().session)
			throw error("INVALID_INPUT", "Sign out before starting another account session.");
		this.authenticating = true;
		const revision = ++this.revision;
		try {
			const rawChallenge = await this.external(
				() => this.provider.beginPasskey({ mode }),
				"PROVIDER_ERROR",
				revision,
			);
			const challenge = validateChallenge(rawChallenge, mode);
			const credential = await this.external(
				() => (mode === "create" ? this.passkeys.create(challenge) : this.passkeys.get(challenge)),
				"PASSKEY_ERROR",
				revision,
			);
			validateChallenge(challenge, mode);
			if (credential === null || credential === undefined)
				throw error("PASSKEY_ERROR", "The passkey request returned no credential.");
			const result = await this.external(
				() => this.provider.completePasskey({ challengeId: challenge.id, credential }),
				"PROVIDER_ERROR",
				revision,
			);
			validateChallenge(challenge, mode);
			const session = validateSession(result);
			this.setState(Object.freeze({ status: "signed-in", session }));
			this.assertSession(session, revision);
			return session;
		} finally {
			this.authenticating = false;
		}
	}

	private requireSession(): { session: VegakeyAccountSession; revision: number } {
		this.assertOpen();
		const session = this.state.session;
		if (!session) throw error("SESSION_REQUIRED", "Sign in before managing agent access.");
		this.assertSession(session, this.revision);
		return { session, revision: this.revision };
	}

	private assertSession(session: VegakeyAccountSession, revision: number): void {
		this.assertCurrent(revision);
		if (session.expiresAt <= Date.now()) {
			this.expire();
			throw error("SESSION_EXPIRED", "The account session expired. Sign in again.");
		}
		if (this.state.session !== session)
			throw error("STALE_OPERATION", "The account session changed during this request.");
	}

	private assertOpen(): void {
		if (this.state.status === "closed")
			throw error("CLIENT_CLOSED", "This account client is closed.");
	}

	private assertCurrent(revision: number): void {
		this.assertOpen();
		if (revision !== this.revision)
			throw error("STALE_OPERATION", "The account session changed during this request.");
	}

	private async external<T>(
		call: () => Promise<T>,
		code: "PROVIDER_ERROR" | "PASSKEY_ERROR",
		revision: number,
	): Promise<T> {
		try {
			const result = await call();
			this.assertCurrent(revision);
			return result;
		} catch (cause) {
			this.assertCurrent(revision);
			throw error(
				code,
				code === "PASSKEY_ERROR"
					? "The passkey request failed or was canceled."
					: "The account provider request failed.",
				cause,
			);
		}
	}

	private expire(): void {
		this.revision++;
		this.setState(SIGNED_OUT);
	}

	private setState(state: VegakeyAccountState): void {
		clearTimeout(this.expiryTimer);
		const { pendingOperations: _pending, error: _error, ...base } = state;
		this.state =
			state.status === "closed"
				? CLOSED
				: Object.freeze({
						...base,
						...(this.pending.size
							? { pendingOperations: Object.freeze([...this.pending.values()]) }
							: {}),
						...(this.lastError !== undefined ? { error: this.lastError } : {}),
					});
		if (state.session) this.scheduleExpiry(state.session);
		if (this.notifying) return;
		this.notifying = true;
		for (const listener of this.listeners) {
			try {
				listener();
			} catch {
				/* Observers cannot change the operation outcome. */
			}
		}
		this.notifying = false;
	}

	private scheduleExpiry(session: VegakeyAccountSession): void {
		// Timers clamp at 2^31 - 1. Recheck long sessions instead of expiring early.
		this.expiryTimer = setTimeout(
			() => {
				if (this.state.session !== session) return;
				if (session.expiresAt <= Date.now()) this.expire();
				else this.scheduleExpiry(session);
			},
			Math.min(2_147_483_647, Math.max(0, session.expiresAt - Date.now())),
		);
		// Do not keep a Node process alive only for the local session view.
		if (typeof this.expiryTimer === "object") this.expiryTimer.unref?.();
	}
}

function error(
	code: VegakeyAccountErrorCode,
	message: string,
	cause?: unknown,
): VegakeyAccountError {
	return new VegakeyAccountError(code, message, cause === undefined ? undefined : { cause });
}

function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateId(value: unknown, code: VegakeyAccountErrorCode): asserts value is string {
	if (
		typeof value !== "string" ||
		value.length === 0 ||
		value.length > 256 ||
		value.trim() !== value ||
		/\p{Cc}/u.test(value)
	) {
		throw error(
			code,
			"Identifiers must contain 1 to 256 characters without surrounding whitespace or control characters.",
		);
	}
}

function timestamp(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function validateChallenge(value: unknown, mode: VegakeyPasskeyMode): VegakeyPasskeyChallenge {
	if (
		!record(value) ||
		value.mode !== mode ||
		!timestamp(value.expiresAt) ||
		value.options === undefined ||
		value.options === null
	) {
		throw error("INVALID_PROVIDER_RESPONSE", "The provider returned an invalid passkey challenge.");
	}
	validateId(value.id, "INVALID_PROVIDER_RESPONSE");
	if (value.expiresAt <= Date.now())
		throw error("CHALLENGE_EXPIRED", "The passkey challenge expired. Start a new request.");
	return Object.freeze({ id: value.id, mode, expiresAt: value.expiresAt, options: value.options });
}

function validateSession(value: unknown): VegakeyAccountSession {
	if (
		!record(value) ||
		!record(value.account) ||
		!timestamp(value.expiresAt) ||
		value.expiresAt <= Date.now()
	) {
		throw error(
			"INVALID_PROVIDER_RESPONSE",
			"The provider returned an invalid or expired account session.",
		);
	}
	validateId(value.id, "INVALID_PROVIDER_RESPONSE");
	validateId(value.account.id, "INVALID_PROVIDER_RESPONSE");
	if (
		typeof value.account.address !== "string" ||
		!isAddress(value.account.address) ||
		(value.account.chain !== "solana:mainnet" &&
			value.account.chain !== "solana:devnet" &&
			value.account.chain !== "solana:testnet")
	) {
		throw error("INVALID_PROVIDER_RESPONSE", "The provider returned an invalid Solana account.");
	}
	return Object.freeze({
		id: value.id,
		expiresAt: value.expiresAt,
		account: Object.freeze({
			id: value.account.id,
			address: value.account.address,
			chain: value.account.chain,
		}),
	});
}

function validateScopes(
	value: unknown,
	code: VegakeyAccountErrorCode,
): readonly VegakeyAgentScope[] {
	if (
		!Array.isArray(value) ||
		value.length === 0 ||
		value.length > VEGAKEY_AGENT_SCOPES.length ||
		value.some((scope) => !VEGAKEY_AGENT_SCOPES.includes(scope)) ||
		new Set(value).size !== value.length
	) {
		throw error(code, "Select at least one supported scope without duplicates.");
	}
	return Object.freeze([...value]) as readonly VegakeyAgentScope[];
}

function validateAccess(
	value: unknown,
	session: VegakeyAccountSession,
	code: VegakeyAccountErrorCode,
): VegakeyAgentAccessInput {
	if (!record(value)) throw error(code, "Provide agent access details.");
	validateId(value.agentId, code);
	const scopes = validateScopes(value.scopes, code);
	if (
		!timestamp(value.expiresAt) ||
		value.expiresAt <= Date.now() ||
		value.expiresAt > session.expiresAt
	) {
		throw error(
			code,
			"Agent access must expire in the future and no later than the account session.",
		);
	}
	return Object.freeze({ agentId: value.agentId, scopes, expiresAt: value.expiresAt });
}

function validateGrant(value: unknown, session: VegakeyAccountSession): VegakeyAgentGrant {
	const code = "INVALID_PROVIDER_RESPONSE";
	if (
		!record(value) ||
		value.accountId !== session.account.id ||
		value.sessionId !== session.id ||
		!timestamp(value.createdAt) ||
		!timestamp(value.expiresAt) ||
		value.createdAt > Date.now() ||
		value.expiresAt <= value.createdAt ||
		value.expiresAt > session.expiresAt ||
		(value.revokedAt !== undefined &&
			(!timestamp(value.revokedAt) ||
				value.revokedAt < value.createdAt ||
				value.revokedAt > Date.now()))
	) {
		throw error(code, "The provider returned an invalid or unrelated agent grant.");
	}
	validateId(value.id, code);
	validateId(value.agentId, code);
	const scopes = validateScopes(value.scopes, code);
	return Object.freeze({
		id: value.id,
		agentId: value.agentId,
		accountId: session.account.id,
		sessionId: session.id,
		createdAt: value.createdAt,
		expiresAt: value.expiresAt,
		scopes,
		...(value.revokedAt === undefined ? {} : { revokedAt: value.revokedAt as number }),
	});
}
