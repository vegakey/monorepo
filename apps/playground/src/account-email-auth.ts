import {
	createEmailAccountPasskey,
	registerPasskeyAccount,
	AccountPasskeyWalletPendingError,
	AccountWalletSetupTimeoutError,
	createAccountWalletService,
	preloadAccountReceive,
	hasEmailAccountPasskey,
	hasRememberedAccountPasskey,
	hasRememberedAccount,
	isVegakeyEmailUser,
	isActiveVegakeyEmailUser,
	readAccountIdentitySession,
	watchAccountSessionExpiry,
	sameVegakeyAccount,
	rememberAccount,
	restoreRememberedAccount,
	signInEmailAccountPasskey,
	tryImmediateAccountPasskeySignIn,
	type EmailAuthAdapter,
	type VegakeyEmailUser,
	type VegakeyProgramWallet,
} from "@vegakey/widget";
import {
	getPlaygroundSignIn,
	getPlaygroundSignInRevision,
	setPlaygroundSignIn,
} from "./playground-sign-in";
import {
	createAccountWalletDisplay,
	connectWalletDisplayWindow,
	type AccountWalletDisplay,
} from "./account-wallet-display";

import {
	createPlaygroundWalletFetch,
	PlaygroundWalletNetworkError,
} from "./playground-wallet-fetch";
import { playgroundNetwork } from "./localnet-config";
import type { PlaygroundNetwork } from "../network-environment";

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function errorMessage(path: string, value: unknown): string {
	if (path === "sign-out") return "Your account could not be signed out. Try again.";
	const code = record(value) && record(value.error) ? value.error.code : undefined;
	if (code === "verification_resend_cooldown")
		return "Wait 30 seconds before requesting another code.";
	if (code === "invalid_email") return "Enter a valid email address.";
	if (code === "verification_required") return "Verify this email before creating its password.";
	if (code === "auth_unavailable")
		return "Email sign-in is temporarily unavailable. Try again later.";
	if (path === "verify")
		return "That verification code was not accepted. Request a new code and try again.";
	if (path === "password") return "Email or password was not accepted. Check both and try again.";
	return "Email sign-in is unavailable. Check the account service and try again.";
}

function observeSession(
	promise: Promise<VegakeyEmailUser | null>,
	signal?: AbortSignal,
): Promise<VegakeyEmailUser | null> {
	if (!signal) return promise;
	return new Promise((resolve, reject) => {
		const abort = () => reject(signal.reason);
		signal.addEventListener("abort", abort, { once: true });
		void promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
	});
}

/** Cookie identity restores account sign-in; wallet approval remains explicit. */
export function createPlaygroundEmailAuth(
	transport: (url: string, init?: RequestInit) => Promise<Response> = fetch,
	shareDisplay = false,
	network: PlaygroundNetwork = playgroundNetwork,
): EmailAuthAdapter & {
	completeIdentitySignIn(user: VegakeyEmailUser): void;
	completeSignIn(input: {
		expectedIdentity: VegakeyEmailUser;
		expectedNetwork: VegakeyProgramWallet["network"];
		signal: AbortSignal;
	}): Promise<VegakeyProgramWallet>;
	restoreSignIn(input: {
		expectedNetwork: string;
		signal: AbortSignal;
		isCurrent?: () => boolean;
	}): Promise<boolean>;
	signOut(): Promise<void>;
	getWalletDisplay(network: string): AccountWalletDisplay | null;
	subscribeWalletDisplay(listener: () => void): () => void;
	loadWalletReceiveAddress(input: {
		expectedNetwork: string;
		signal: AbortSignal;
	}): Promise<string | null>;
	loadWalletDisplay(input: {
		expectedNetwork: string;
		signal: AbortSignal;
		/** Explicit grant approval may continue into the existing wallet setup flow. */
		allowUnbound?: boolean;
		/** Read-only account opening may reuse the mounted wallet. */
		reuseDisplay?: boolean;
		/** Address-only surfaces skip balance warming until wallet controls open. */
		refreshBalance?: boolean;
	}): Promise<AccountWalletDisplay | null>;
} {
	const fetcher = createPlaygroundWalletFetch(transport, network);
	const wallets = createAccountWalletService(fetcher);
	let enrolledRoot: { accountId: string; credentialId: string } | null = null;
	const display = createAccountWalletDisplay(wallets.asWallet);
	if (shareDisplay) connectWalletDisplayWindow(display);
	let sessionRevision = 0;
	let sessionReadRevision = 0;
	let sessionSnapshot:
		| {
				revision: number;
				displayRevision: number;
				user: VegakeyEmailUser | null;
		  }
		| undefined;
	let pendingSession:
		| {
				revision: number;
				displayRevision: number;
				promise: Promise<VegakeyEmailUser | null>;
		  }
		| undefined;
	let cancelSessionExpiry: (() => void) | undefined;
	function expireSession(snapshot: NonNullable<typeof sessionSnapshot>) {
		if (sessionSnapshot !== snapshot) return;
		cancelSessionExpiry?.();
		if (snapshot.displayRevision !== getPlaygroundSignInRevision()) return;
		sessionRevision++;
		sessionReadRevision++;
		pendingSession = undefined;
		for (const controller of accountOperations.keys()) controller.abort();
		enrolledRoot = null;
		display.clear();
		if (getPlaygroundSignIn() === "email") setPlaygroundSignIn(null);
		rememberSession(null);
	}
	function rememberSession(user: VegakeyEmailUser | null) {
		cancelSessionExpiry?.();
		if (user && !isActiveVegakeyEmailUser(user)) user = null;
		if (user) rememberAccount();
		const snapshot = {
			revision: sessionRevision,
			displayRevision: getPlaygroundSignInRevision(),
			user,
		};
		sessionSnapshot = snapshot;
		cancelSessionExpiry = watchAccountSessionExpiry(user, () => expireSession(snapshot));
	}
	function sessionForDisplay() {
		if (sessionSnapshot?.user && !isActiveVegakeyEmailUser(sessionSnapshot.user))
			expireSession(sessionSnapshot);
		return sessionSnapshot?.revision === sessionRevision &&
			sessionSnapshot.displayRevision === getPlaygroundSignInRevision()
			? sessionSnapshot.user
			: undefined;
	}
	let pendingSignOuts = 0;
	const accountOperations = new Map<AbortController, Promise<unknown>>();
	async function request(
		path: string,
		body?: Record<string, unknown>,
		signal?: AbortSignal,
	): Promise<unknown> {
		signal?.throwIfAborted();
		let response: Response;
		try {
			response = await fetcher(`/api/v1/account/${path}`, {
				credentials: "include",
				...(signal ? { signal } : {}),
				...(!body ? { cache: "no-store" as const } : {}),
				method: body ? "POST" : "GET",
				headers: {
					accept: "application/json",
					...(body ? { "content-type": "application/json" } : {}),
				},
				...(body ? { body: JSON.stringify(body) } : {}),
			});
		} catch {
			throw new Error("Email sign-in is unavailable. Check the account service and try again.");
		}
		const value: unknown = await response.json().catch(() => null);
		signal?.throwIfAborted();
		if (!response.ok) throw new Error(errorMessage(path, value));
		if (!record(value))
			throw new Error("The account service returned an invalid response. Try again later.");
		return value;
	}
	async function mutation(path: string, body: Record<string, unknown>): Promise<void> {
		const value = await request(path, body);
		if (!record(value) || (value.status !== true && typeof value.token !== "string"))
			throw new Error("The account service did not confirm sign-in. Try again.");
	}
	async function readSession(
		signal?: AbortSignal,
		share = false,
	): Promise<VegakeyEmailUser | null> {
		void restoreRememberedAccount();
		sessionForDisplay();
		signal?.throwIfAborted();
		const revision = sessionRevision;
		const displayRevision = getPlaygroundSignInRevision();
		const current = () =>
			revision === sessionRevision && displayRevision === getPlaygroundSignInRevision();
		if (
			!share ||
			pendingSession?.revision !== revision ||
			pendingSession.displayRevision !== displayRevision
		) {
			const readRevision = ++sessionReadRevision;
			// The shared read has no caller-owned abort signal. One closed surface cannot
			// cancel another surface's mount restoration.
			const promise = request("session").then((value) => {
				const user = readAccountIdentitySession(value);
				if (!current()) throw new Error("Your account changed. Sign in again.");
				if (current() && readRevision === sessionReadRevision) {
					const cached = display.get();
					if (!user || cached?.identity.id !== user.id) display.clear();
					else if (cached && cached.identity.sessionExpiresAt !== user.sessionExpiresAt)
						display.remember(cached.binding, user);
					rememberSession(user);
				}
				if (readRevision !== sessionReadRevision) {
					const latest = sessionForDisplay();
					if (latest === undefined) throw new Error("Your account changed. Sign in again.");
					return latest;
				}
				return user;
			});
			const pending = { revision, displayRevision, promise };
			if (share) pendingSession = pending;
			void promise
				.finally(() => {
					if (pendingSession === pending) pendingSession = undefined;
				})
				.catch(() => {});
			if (!share) return observeSession(promise, signal);
		}
		return observeSession(pendingSession!.promise, signal);
	}

	async function signInWithPasskey(
		{ signal }: { signal: AbortSignal },
		authenticator?: "hybrid",
		createAccount = false,
	): Promise<VegakeyEmailUser> {
		return runAccountOperation(signal, async (ownedSignal) => {
			if (!createAccount)
				return signInEmailAccountPasskey(
					{ signal: ownedSignal, ...(authenticator ? { authenticator } : {}) },
					transport,
				);
			return retainEnrollment(
				() => registerPasskeyAccount({ signal: ownedSignal }, fetcher),
				ownedSignal,
			);
		});
	}
	async function retainEnrollment(
		enroll: () => Promise<{ user: VegakeyEmailUser; credentialId: string }>,
		signal: AbortSignal,
	): Promise<VegakeyEmailUser> {
		try {
			const enrollment = await enroll();
			signal.throwIfAborted();
			enrolledRoot = { accountId: enrollment.user.id!, credentialId: enrollment.credentialId };
			return enrollment.user;
		} catch (cause) {
			if (!signal.aborted && cause instanceof AccountPasskeyWalletPendingError)
				enrolledRoot = {
					accountId: cause.expectedIdentity.id!,
					credentialId: cause.credentialId,
				};
			throw cause;
		}
	}
	async function runAccountOperation<T>(
		signal: AbortSignal,
		perform: (ownedSignal: AbortSignal) => Promise<T>,
		complete = false,
		identity?: VegakeyEmailUser,
	): Promise<T> {
		signal.throwIfAborted();
		if (pendingSignOuts > 0) throw new Error("Wait for sign-out to finish, then try again.");
		if (accountOperations.size > 0) throw new Error("A passkey request is already open.");
		if (identity && !isActiveVegakeyEmailUser(identity))
			throw new Error("Your account expired. Sign in again.");
		const previousIdentity = identity ?? sessionForDisplay();
		cancelSessionExpiry?.();
		sessionRevision += 1;
		sessionSnapshot = undefined;
		if (previousIdentity) rememberSession(previousIdentity);
		const revision = sessionRevision;
		const displayRevision = getPlaygroundSignInRevision();
		const controller = new AbortController();
		const abort = () => controller.abort(signal.reason);
		signal.addEventListener("abort", abort, { once: true });
		const operation = perform(controller.signal)
			.then(async (user) => {
				controller.signal.throwIfAborted();
				if (revision !== sessionRevision || pendingSignOuts > 0)
					throw new Error("Your account changed. Sign in again.");
				let reconfirmed: VegakeyEmailUser | null = null;
				if (displayRevision !== getPlaygroundSignInRevision()) {
					// Another window can restore this account once wallet creation commits.
					// Its display notification is only a reason to recheck the cookie.
					if (getPlaygroundSignIn() !== "email" || !identity || !isVegakeyEmailUser(identity, true))
						throw new Error("Your account changed. Sign in again.");
					const confirmationRevision = getPlaygroundSignInRevision();
					reconfirmed = readAccountIdentitySession(
						await request("session", undefined, controller.signal),
					);
					controller.signal.throwIfAborted();
					if (
						revision !== sessionRevision ||
						pendingSignOuts > 0 ||
						getPlaygroundSignIn() !== "email" ||
						confirmationRevision !== getPlaygroundSignInRevision() ||
						!isActiveVegakeyEmailUser(identity) ||
						!reconfirmed ||
						!sameVegakeyAccount(reconfirmed, identity)
					)
						throw new Error("Your account changed. Sign in again.");
				}
				sessionReadRevision++;
				if (complete) {
					sessionRevision += 1;
					setPlaygroundSignIn("email");
				}
				if (reconfirmed) rememberSession(reconfirmed);
				if (isVegakeyEmailUser(user, true)) {
					if (!isActiveVegakeyEmailUser(user))
						throw new Error("Your account expired. Sign in again.");
					rememberSession(user);
				} else if (record(user) && isVegakeyEmailUser(user.user, true)) {
					if (!isActiveVegakeyEmailUser(user.user))
						throw new Error("Your account expired. Sign in again.");
					rememberSession(user.user);
				}
				return user;
			})
			.catch(async (cause: unknown) => {
				if (
					cause instanceof AccountPasskeyWalletPendingError ||
					cause instanceof AccountWalletSetupTimeoutError
				) {
					if (
						!controller.signal.aborted &&
						revision === sessionRevision &&
						displayRevision === getPlaygroundSignInRevision() &&
						pendingSignOuts === 0
					) {
						cancelSessionExpiry?.();
						sessionSnapshot = undefined;
						sessionReadRevision++;
						pendingSession = undefined;
						display.clear();
					}
					if (cause instanceof AccountWalletSetupTimeoutError) throw cause;
					throw new AccountPasskeyWalletPendingError(
						cause.credentialId,
						cause.expectedIdentity,
						(input) =>
							runAccountOperation(
								input.signal,
								(ownedSignal) => cause.resume({ signal: ownedSignal }),
								false,
								cause.expectedIdentity,
							),
						cause,
					);
				}
				if (!controller.signal.aborted && revision === sessionRevision && pendingSignOuts === 0) {
					try {
						await readSession(controller.signal);
					} catch {}
				}
				throw cause;
			})
			.finally(() => {
				accountOperations.delete(controller);
				signal.removeEventListener("abort", abort);
			});
		accountOperations.set(controller, operation);
		return operation;
	}
	return {
		completeIdentitySignIn(user) {
			const confirmed = sessionForDisplay();
			if (
				!confirmed ||
				!isActiveVegakeyEmailUser(user) ||
				!sameVegakeyAccount(confirmed, user) ||
				confirmed.sessionExpiresAt !== user.sessionExpiresAt
			)
				throw new Error("Your account changed. Sign in again.");
			setPlaygroundSignIn("email");
			rememberSession(confirmed);
		},
		getSessionSnapshot: () => {
			const user = sessionForDisplay();
			return user === undefined ? display.get()?.identity : user;
		},
		async restoreSession() {
			const revision = sessionRevision;
			const displayRevision = getPlaygroundSignInRevision();
			const current = () =>
				revision === sessionRevision &&
				displayRevision === getPlaygroundSignInRevision() &&
				pendingSignOuts === 0 &&
				accountOperations.size === 0;
			const user = await readSession(undefined, true);
			if (!current()) return null;
			return user;
		},
		subscribeWalletDisplay: display.subscribe,
		getWalletDisplay(network) {
			sessionForDisplay();
			const cached = display.get();
			return cached?.binding.network === network ? cached : null;
		},
		async loadWalletReceiveAddress({ expectedNetwork, signal }) {
			signal.throwIfAborted();
			const revision = sessionRevision;
			const displayRevision = getPlaygroundSignInRevision();
			const user = await readSession(signal);
			if (!user) return null;
			const current = await wallets.getReceivingWallet({ expectedIdentity: user, signal });
			signal.throwIfAborted();
			if (
				revision !== sessionRevision ||
				displayRevision !== getPlaygroundSignInRevision() ||
				pendingSignOuts > 0 ||
				!isActiveVegakeyEmailUser(user)
			)
				throw new Error("Your account changed. Sign in again.");
			if (!current.wallet)
				throw new Error(
					"Your wallet is unavailable on the selected network. Open your account to check its status.",
				);
			if (current.wallet.network !== expectedNetwork) throw new PlaygroundWalletNetworkError();
			// The public destination does not establish spend readiness or publish an adapter.
			preloadAccountReceive(current.wallet.address);
			return current.wallet.address;
		},
		async loadWalletDisplay({
			expectedNetwork,
			signal,
			allowUnbound = false,
			reuseDisplay = false,
			refreshBalance = true,
		}) {
			signal.throwIfAborted();
			sessionForDisplay();
			const cached = display.get();
			if (reuseDisplay && cached?.binding.network === expectedNetwork) {
				if (refreshBalance) display.refresh();
				return cached;
			}
			const revision = sessionRevision;
			const displayRevision = getPlaygroundSignInRevision();
			const user = await readSession(signal);
			if (!user) return null;
			let binding: VegakeyProgramWallet | null;
			try {
				binding = await wallets.getWallet({ expectedIdentity: user, signal });
			} catch (cause) {
				if (cause instanceof PlaygroundWalletNetworkError) {
					if (
						!signal.aborted &&
						revision === sessionRevision &&
						displayRevision === getPlaygroundSignInRevision() &&
						pendingSignOuts === 0
					)
						display.clear();
					throw cause;
				}
				throw cause;
			}
			signal.throwIfAborted();
			if (
				revision !== sessionRevision ||
				displayRevision !== getPlaygroundSignInRevision() ||
				pendingSignOuts > 0
			)
				throw new Error("Your account changed. Sign in again.");
			if (!binding || binding.network !== expectedNetwork) {
				display.clear();
				if (!binding && allowUnbound) return null;
				if (binding) throw new PlaygroundWalletNetworkError();
				throw new Error(
					"Your wallet is unavailable on the selected network. Open your account to check its status.",
				);
			}
			const current = display.remember(binding, user);
			if (refreshBalance) display.refresh();
			return current;
		},
		async restoreSignIn({ signal, isCurrent }) {
			const revision = sessionRevision;
			const displayRevision = getPlaygroundSignInRevision();
			const current = () =>
				!signal.aborted &&
				(isCurrent?.() ?? true) &&
				revision === sessionRevision &&
				displayRevision === getPlaygroundSignInRevision() &&
				pendingSignOuts === 0 &&
				accountOperations.size === 0;
			if (!current()) return false;
			let user: VegakeyEmailUser | null;
			try {
				user = await readSession(signal, true);
			} catch (cause) {
				if (!signal.aborted && !current()) return false;
				throw cause;
			}
			if (!current()) return false;
			if (!user) {
				display.clear();
				if (getPlaygroundSignIn() === "email") setPlaygroundSignIn(null);
				rememberSession(user);
				return false;
			}
			if (getPlaygroundSignIn() !== "email") setPlaygroundSignIn("email");
			rememberSession(user);
			return true;
		},
		completeSignIn: async ({ expectedIdentity, expectedNetwork, signal }) => {
			if (expectedNetwork !== network)
				throw new Error("Select your account wallet’s network to open it.");
			const binding = await runAccountOperation(
				signal,
				async (ownedSignal) => {
					const connected = await wallets.connect({
						expectedIdentity,
						signal: ownedSignal,
						...(enrolledRoot && enrolledRoot.accountId === expectedIdentity.id
							? { credentialId: enrolledRoot.credentialId }
							: {}),
					});
					if (connected.network !== expectedNetwork)
						throw new Error("Select your account wallet’s network to open it.");
					return connected;
				},
				true,
				expectedIdentity,
			);
			signal.throwIfAborted();
			if (pendingSignOuts > 0) throw new Error("Your account changed. Sign in again.");
			rememberSession(expectedIdentity);
			display.remember(binding, expectedIdentity);
			display.refresh();
			return binding;
		},
		verificationMode: "sign-in",
		passkeyRequired: true,
		async prepareSignIn({ signal, expectedIdentity }) {
			await runAccountOperation(
				signal,
				async (ownedSignal) => {
					const user = await readSession(ownedSignal);
					if (!user || !sameVegakeyAccount(user, expectedIdentity))
						throw new Error("Your account changed. Sign in again.");
					const existing = await wallets.getWallet({ expectedIdentity: user, signal: ownedSignal });
					if (!existing) await wallets.connect({ expectedIdentity: user, signal: ownedSignal });
					ownedSignal.throwIfAborted();
					return user;
				},
				false,
				expectedIdentity,
			);
		},
		hasRememberedAccount,
		hasPasskey: (input) => hasEmailAccountPasskey(input, transport),
		async createPasskey(input) {
			await runAccountOperation(
				input.signal,
				(ownedSignal) => createEmailAccountPasskey({ ...input, signal: ownedSignal }, fetcher),
				false,
				input.expectedIdentity,
			);
		},
		hasRememberedPasskey: () => {
			const user = sessionForDisplay();
			if (hasRememberedAccountPasskey()) return true;
			return user === null ? false : undefined;
		},
		signInWithPasskey,
		tryImmediateSignIn: ({ signal }) =>
			runAccountOperation(signal, (ownedSignal) =>
				tryImmediateAccountPasskeySignIn({ signal: ownedSignal }, transport),
			),
		createAccountWithPasskey: (input) => signInWithPasskey(input, undefined, true),
		signInWithPhone: (input) => signInWithPasskey(input, "hybrid"),
		async start(input) {
			const value = await request("start", { ...input, method: "email-code" });
			if (!record(value) || (value.next !== "password" && value.next !== "verification"))
				throw new Error("The account service returned an invalid sign-in step.");
			return { next: value.next };
		},
		verify: (input) =>
			runAccountOperation(new AbortController().signal, () => mutation("verify", input)),
		password: (input) =>
			runAccountOperation(new AbortController().signal, () => mutation("password", input)),
		async getSession(): Promise<VegakeyEmailUser | null> {
			const revision = sessionRevision;
			const user = await readSession();
			if (
				!user &&
				revision === sessionRevision &&
				pendingSignOuts === 0 &&
				getPlaygroundSignIn() === "email"
			)
				setPlaygroundSignIn(null);
			return user;
		},
		async signOut() {
			// Reads started before or during revocation cannot later change its outcome.
			cancelSessionExpiry?.();
			sessionRevision += 1;
			sessionSnapshot = undefined;
			enrolledRoot = null;
			display.clear();
			pendingSignOuts += 1;
			let signedOut = false;
			try {
				// Finish an in-flight verification before revoking its resulting cookie.
				const operations = [...accountOperations.values()];
				for (const controller of accountOperations.keys()) controller.abort();
				if (operations.length > 0) await Promise.allSettled(operations);
				enrolledRoot = null;
				const value = await request("sign-out", {});
				if (!record(value) || value.status !== true)
					throw new Error("The account service did not confirm sign-out. Try again.");
				if ((await readSession()) !== null)
					throw new Error("Your account is still signed in. Try signing out again.");
				if (getPlaygroundSignIn() === "email") setPlaygroundSignIn(null);
				signedOut = true;
			} finally {
				sessionRevision += 1;
				pendingSignOuts -= 1;
				if (signedOut) rememberSession(null);
			}
		},
	};
}

export const playgroundEmailAuth = createPlaygroundEmailAuth(fetch, true);

/** Native wallet approval uses the same document-scoped routes as enrollment. */
export const playgroundAccountWalletService = createAccountWalletService(
	createPlaygroundWalletFetch(fetch),
);
