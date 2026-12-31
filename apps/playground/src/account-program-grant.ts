import { PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";
import { Connection, Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import {
	compilePasskeyWalletPermissionPolicy,
	assertPasskeyWalletPermissionPolicyV3,
	decodePasskeyWalletPermissionPolicy,
	decodePasskeyWalletSignerState,
	decodePasskeyWalletState,
	derivePasskeyWalletPermissionAddresses,
	isPasskeyWalletPermissionExecutable,
	validatePasskeyWalletSignerPublicKey,
	type PasskeyWalletPermissionPolicy,
} from "@vegakey/sdk/passkey-wallet";
import {
	createPasskeyWalletClient,
	type PasskeyWalletClient,
	type PasskeyWalletClientOptions,
	type PasskeyWalletPermissionSnapshot,
	type PasskeyWalletNativePermissionSnapshot,
	type PasskeyWalletSponsor,
} from "@vegakey/sdk/passkey-wallet/client";
import {
	assertPasskeyPrfBinding,
	selectPasskeyPrfBinding,
	type PasskeyPrfBinding,
} from "@vegakey/sdk/passkey-wallet/keys";
import {
	createAccountWalletService,
	type VegakeyEmailUser,
	type VegakeyProgramWallet,
} from "@vegakey/widget";
import {
	createGrantExample,
	grantAuthorityAddress,
	type PlaygroundGrantOptions,
} from "./grant-examples";
import { PLAYGROUND_NETWORKS, type PlaygroundNetwork } from "../network-environment";
import { withFetchProperties, type FetchTransport } from "./fetch-transport";
import { createPlaygroundWalletFetch } from "./playground-wallet-fetch";
import {
	accountSponsorshipUrl,
	createAccountSponsorshipProxy,
	type AccountSponsorshipInput,
} from "./account-sponsorship";
import {
	assertGrantOptions,
	assertNewGrantOptions,
	assertStandardGrantPolicy,
	validateGrantMint,
	validateGrantProgram,
} from "./grant-policy-validation";
import {
	accountDelegateConfiguration,
	accountDelegateProtectionBinding,
	accountGrantAssertion,
	createAccountDelegate,
	fromBase64,
	assertAccountDelegateCustody,
} from "./account-program-grant-credential";
import { createDelegateUnlock } from "./account-delegate-protection";
import {
	createAccountGrantStore,
	type AccountGrantRecord,
	type AccountGrantStore,
	type SavedAccountDelegate,
	type AccountWinternitzOptions,
} from "./account-program-grant-storage";

type Binding = VegakeyProgramWallet & {
	algorithm: PasskeyWalletAlgorithm.Es256 | PasskeyWalletAlgorithm.MlDsa44;
	publicKey: string;
	domain: string;
};
type GrantSnapshot = PasskeyWalletPermissionSnapshot | PasskeyWalletNativePermissionSnapshot;
export interface AccountProgramGrantResult {
	readonly walletAddress: string;
	readonly address: string;
	readonly signerAddress: string;
	readonly policyAddress: string;
	readonly controlAddress: string;
	readonly enrollmentSignature?: string;
	readonly activationSignature?: string;
	readonly authority?: { readonly kind: "solana"; readonly address: string };
	/** A resumed request keeps its original expiry and exact approved policy. */
	readonly policy: PasskeyWalletPermissionPolicy;
	readonly status: "active";
}
export interface AccountProgramGrantInput {
	options: PlaygroundGrantOptions;
	policy: PasskeyWalletPermissionPolicy;
	signal: AbortSignal;
	/** Pin the account displayed by the review. */
	expectedIdentity: VegakeyEmailUser;
}

/** The host must display this retained policy and request a fresh explicit approval. */
export class AccountGrantReviewRequiredError extends Error {
	readonly policy: PasskeyWalletPermissionPolicy;
	readonly options: PlaygroundGrantOptions;
	constructor(
		saved: Pick<SavedAccountDelegate, "policy" | "options">,
		readonly reason: "saved" | "chain-time" = "saved",
		network = "mainnet",
	) {
		super(
			reason === "chain-time"
				? "The network clock differs from this review. Review the chain expiry and approve again."
				: "Review your saved grant’s original permissions and expiry, then approve to continue.",
		);
		this.name = "AccountGrantReviewRequiredError";
		assertGrantOptions(saved.options);
		if (
			saved.options.authority &&
			grantAuthorityAddress(saved.options.authority.address) !== saved.options.authority.address
		)
			throw new TypeError(
				"The saved native authority address is invalid. Retain this grant storage.",
			);
		this.policy = decodePasskeyWalletPermissionPolicy(saved.policy);
		// Unsupported saved authority stays intact but cannot enter a new approval review.
		if (!Object.hasOwn(PLAYGROUND_NETWORKS, network))
			throw new TypeError("Choose a supported grant network before review.");
		createGrantExample(
			saved.options,
			Number(this.policy.validFrom) * 1000,
			this.policy,
			network as PlaygroundNetwork,
		);
		this.options = {
			...saved.options,
			...(saved.options.authority ? { authority: { ...saved.options.authority } } : {}),
		};
	}
}

const GENESIS = {
	mainnet: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
	devnet: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
	testnet: "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
};
const SYSVAR_OWNER = new PublicKey("Sysvar1111111111111111111111111111111111111");
const PENDING =
	"Your grant transaction still needs confirmation. Retry this approval to check it before creating another grant.";
const changed = () =>
	new Error("Your account or wallet changed. Reload the playground before approving.");
const equal = (a: Uint8Array, b: Uint8Array) =>
	a.length === b.length && a.every((byte, i) => byte === b[i]);
const optionKey = (options: PlaygroundGrantOptions) => {
	assertGrantOptions(options);
	return JSON.stringify([
		options.authority ? "solana" : options.signing,
		options.permission,
		options.duration,
		options.transactionLimit,
		...(options.authority ? [options.authority.kind, options.authority.address] : []),
		...(options.permission === "sol-recipient-budget" ? [options.recipient ?? ""] : []),
		...(options.keySource ? ["keySource", options.keySource] : []),
	]);
};

/** Native records retain allocation custody only, never delegated signing material. */
function validateSavedNative(delegate: SavedAccountDelegate) {
	assertGrantOptions(delegate.options);
	if (!delegate.options.authority) return;
	assertPasskeyWalletPermissionPolicyV3(decodePasskeyWalletPermissionPolicy(delegate.policy));
	const authority = new PublicKey(delegate.options.authority.address);
	if (
		authority.toBase58() !== delegate.options.authority.address ||
		!authority.toBytes().some(Boolean) ||
		!equal(authority.toBytes(), delegate.publicKey) ||
		[
			"secretKey",
			"encryptedSecretKey",
			"protection",
			"credentialId",
			"winternitzKeyHandle",
			"prfCredential",
			"prfBinding",
			"activationSignature",
		].some((field) => Object.hasOwn(delegate, field))
	)
		throw new Error("The saved native grant contains incompatible signing data.");
}

/** Bound observation even for account adapters whose getSession has no signal parameter. */
async function bounded<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
	signal.throwIfAborted();
	let abort: (() => void) | undefined;
	try {
		return await Promise.race([
			operation,
			new Promise<never>((_resolve, reject) => {
				abort = () => reject(signal.reason);
				signal.addEventListener("abort", abort, { once: true });
			}),
		]);
	} finally {
		if (abort) signal.removeEventListener("abort", abort);
	}
}

function binding(value: VegakeyProgramWallet | null, network: string, origin: string): Binding {
	const candidate = value as Binding | null;
	if (!candidate || candidate.network !== network || !candidate.origins.includes(origin))
		throw new Error(
			"Sign in with your account wallet on this playground’s network before approving.",
		);
	if (candidate.algorithm !== "es256" && candidate.algorithm !== "ml-dsa-44") throw changed();
	const key = fromBase64(candidate.publicKey),
		domain = fromBase64(candidate.domain);
	fromBase64(candidate.credentialId, true);
	if (
		key.length !== (candidate.algorithm === "es256" ? 33 : 1312) ||
		domain.length !== 32 ||
		!domain.some(Boolean)
	)
		throw changed();
	if (candidate.algorithm === "es256" && key[0] !== 2 && key[0] !== 3) throw changed();
	for (const address of [
		candidate.programAddress,
		candidate.walletAddress,
		candidate.address,
		candidate.genesisHash,
	]) {
		if (new PublicKey(address).toBase58() !== address) throw changed();
	}
	const hostname = new URL(origin).hostname;
	if (hostname !== candidate.rpId && !hostname.endsWith(`.${candidate.rpId}`)) throw changed();
	// Retain this operation's exact root even if an adapter reuses a mutable object.
	return Object.freeze({
		...candidate,
		origins: Object.freeze([...candidate.origins]),
		...(candidate.credentialTransports
			? { credentialTransports: Object.freeze([...candidate.credentialTransports]) }
			: {}),
	});
}

function bindingKey(value: Binding): string {
	return JSON.stringify([
		value.accountId,
		value.passkeyId,
		value.credentialId,
		value.algorithm,
		value.publicKey,
		value.programAddress,
		value.walletAddress,
		value.address,
		value.genesisHash,
		value.domain,
		value.rpId,
		value.origins,
		value.network,
	]);
}

function grantScope(origin: string, accountId: string, wallet: Binding): string {
	return JSON.stringify([
		origin,
		accountId,
		wallet.genesisHash,
		wallet.programAddress,
		wallet.walletAddress,
	]);
}

function delegateScope(scope: string, pinned: string, signerAddress: string): string {
	return JSON.stringify(["playground-grant-key-v1", scope, pinned, signerAddress]);
}

/** Shared custody and immutable binding checks for explicit execution of completed grants. */
export const accountGrantExecutionBindings = {
	binding,
	bindingKey,
	grantScope,
	delegateScope,
	optionKey,
	validateSavedNative,
};

/** Display-only recovery. Approval still rechecks the account, binding and chain state. */
export async function loadAccountProgramGrantReview(
	input: {
		wallet: VegakeyProgramWallet;
		identity: VegakeyEmailUser;
		network: string;
		origin: string;
		signal: AbortSignal;
	},
	store: AccountGrantStore = createAccountGrantStore(),
): Promise<AccountGrantReviewRequiredError | null> {
	input.signal.throwIfAborted();
	const wallet = binding(input.wallet, input.network, input.origin);
	if (wallet.accountId !== input.identity.id) throw changed();
	const record = await store.read(grantScope(input.origin, input.identity.id, wallet));
	input.signal.throwIfAborted();
	if (!record) return null;
	if (record.version !== 1 || record.binding !== bindingKey(wallet)) throw changed();
	return record.ongoing
		? new AccountGrantReviewRequiredError(record.ongoing, "saved", input.network)
		: null;
}

/** Explicit dependencies keep recovery tests independent of module mocks and global clients. */
export interface AccountProgramGrantDependencies {
	network: string;
	rpcUrl: string;
	origin: string;
	store: AccountGrantStore;
	getSession(signal: AbortSignal): Promise<VegakeyEmailUser | null>;
	/** Return a fresh binding; the server checks the cookie and expectedAccountId before and after wallet work. */
	getWallet(input: {
		expectedIdentity: VegakeyEmailUser;
		signal: AbortSignal;
	}): Promise<VegakeyProgramWallet | null>;
	/** Explicit approval may connect an account that has no wallet yet. */
	connectWallet?(input: {
		expectedIdentity: VegakeyEmailUser;
		expectedNetwork: string;
		signal: AbortSignal;
	}): Promise<VegakeyProgramWallet>;
	lock<T>(name: string, signal: AbortSignal, action: () => Promise<T>): Promise<T>;
	credentials: Pick<CredentialsContainer, "get" | "create">;
	fetch: FetchTransport;
	createClient: typeof createPasskeyWalletClient;
	createDelegate: typeof createAccountDelegate;
	/** Select and validate an existing PRF passkey. Defaults to the browser-backed SDK helper. */
	selectPrfBinding?: typeof selectPasskeyPrfBinding;
	/** Optional durable-store injection. Production uses IndexedDB and browser Web Locks. */
	winternitz?: AccountWinternitzOptions;
	createSponsor(input: AccountSponsorshipInput): Promise<PasskeyWalletSponsor>;
	connection(
		url: string,
		signal: AbortSignal,
	): Pick<Connection, "getBalance" | "requestAirdrop" | "getSignatureStatuses" | "getAccountInfo">;
}

export function createAccountProgramGrantService(deps: AccountProgramGrantDependencies) {
	return async ({
		options: suppliedOptions,
		policy,
		signal: callerSignal,
		expectedIdentity,
	}: AccountProgramGrantInput): Promise<AccountProgramGrantResult> => {
		const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(120_000)]);
		signal.throwIfAborted();
		assertGrantOptions(suppliedOptions);
		// Inline reviews also carry presentation settings. Retain only authority
		// fields so unrelated settings and legacy mint inputs cannot define policy.
		const options: PlaygroundGrantOptions = {
			signing: suppliedOptions.signing,
			...(suppliedOptions.keySource ? { keySource: suppliedOptions.keySource } : {}),
			permission: suppliedOptions.permission,
			duration: suppliedOptions.duration,
			transactionLimit: suppliedOptions.transactionLimit,
			...(suppliedOptions.authority ? { authority: { ...suppliedOptions.authority } } : {}),
			...(suppliedOptions.permission === "sol-recipient-budget"
				? { recipient: suppliedOptions.recipient ?? "" }
				: {}),
		};
		if (deps.network === "mainnet")
			throw new Error("Program grant creation requires Localnet, Devnet or Testnet.");
		if (options.permission === "identity")
			throw new Error("Identity access does not create a program grant.");
		if (!expectedIdentity?.id) throw changed();
		const expected = Object.freeze({ ...expectedIdentity });
		const [requested, initialIdentity, currentWallet] = await Promise.all([
			compilePasskeyWalletPermissionPolicy(policy),
			deps.getSession(signal),
			deps.getWallet({ expectedIdentity: expected, signal }),
		]);
		if (!initialIdentity?.id) throw new Error("Sign in before approving this grant.");
		const identity = Object.freeze({ ...initialIdentity });
		if (identity.id !== expected.id) throw changed();
		// Connecting a wallet can prompt the owner. Reject impossible new custody first.
		if (!currentWallet) assertNewGrantOptions(options);
		const bound = binding(
			currentWallet ??
				(await deps.connectWallet?.({
					expectedIdentity: identity,
					expectedNetwork: deps.network,
					signal,
				})) ??
				null,
			deps.network,
			deps.origin,
		);
		if (bound.accountId !== identity.id) throw changed();
		const pinned = bindingKey(bound);
		function validateNativeAddress(selected: PlaygroundGrantOptions, aliases: string[] = []) {
			assertGrantOptions(selected);
			if (!selected.authority) return;
			const address = new PublicKey(selected.authority.address);
			if (
				address.toBase58() !== selected.authority.address ||
				!address.toBytes().some(Boolean) ||
				[bound.walletAddress, bound.address, bound.programAddress, ...aliases].includes(
					address.toBase58(),
				)
			)
				throw new Error("Enter a valid wallet or program authority address before approving.");
		}
		async function validateNativeDelegate(delegate: SavedAccountDelegate) {
			validateSavedNative(delegate);
			accountDelegateProtectionBinding(delegate, { rpId: bound.rpId, origin: deps.origin });
			if (!delegate.options.authority) return;
			const signer = await Keypair.fromSecretKey(delegate.signerSecret);
			const pdas = await derivePasskeyWalletPermissionAddresses({
				programAddress: new PublicKey(bound.programAddress).toBytes(),
				walletAddress: new PublicKey(bound.walletAddress).toBytes(),
				signerAddress: signer.publicKey.toBytes(),
			});
			validateNativeAddress(delegate.options, [
				signer.publicKey.toBase58(),
				new PublicKey(pdas.policyAddress).toBase58(),
				new PublicKey(pdas.controlAddress).toBase58(),
			]);
		}
		validateNativeAddress(options);
		const scope = grantScope(deps.origin, identity.id, bound);
		async function checkLocal() {
			signal.throwIfAborted();
		}
		async function checkIdentity() {
			await checkLocal();
			if ((await deps.getSession(signal))?.id !== identity.id) throw changed();
			await checkLocal();
		}
		// This is an authoritative boundary, never a shared or time-based cache.
		// The SDK independently checks the pinned root and current chain authority.
		async function checkBinding() {
			await checkLocal();
			const wallet = binding(
				await deps.getWallet({ expectedIdentity: identity, signal }),
				deps.network,
				deps.origin,
			);
			if (wallet.accountId !== identity.id || bindingKey(wallet) !== pinned) throw changed();
			signal.throwIfAborted();
		}
		// This protects only this browser's delegate custody. External agents keep
		// their own keys and never need the owner's passkey to execute a grant.
		const unlockFor = (custodyScope: string, protector?: PasskeyPrfBinding) => {
			if (protector) assertPasskeyPrfBinding(protector, { rpId: bound.rpId, origin: deps.origin });
			const credential = protector ?? bound;
			return createDelegateUnlock({
				credentialId: credential.credentialId,
				rpId: bound.rpId,
				origin: deps.origin,
				scope: custodyScope,
				credentials: deps.credentials,
				...(credential.credentialTransports
					? { credentialTransports: credential.credentialTransports }
					: {}),
				check: checkLocal,
				beforePrompt: checkIdentity,
				afterPrompt: checkBinding,
			});
		};
		const unlock = unlockFor(JSON.stringify([scope, pinned]));
		// This lock deliberately differs from the SDK's mutation lock.
		return deps.lock(`vegakey-account-program-grant:${scope}`, signal, async () => {
			await checkIdentity();
			let record = await deps.store.read(scope);
			if (!record) record = { version: 1, binding: pinned, completed: {} };
			if (record.version !== 1 || record.binding !== pinned || !record.completed)
				throw new Error(
					"The saved grant binding changed. Retain this browser’s grant storage and reload your account.",
				);
			const state: AccountGrantRecord = record;
			if (state.ongoing) await validateNativeDelegate(state.ongoing);
			const save = () => deps.store.write(scope, state);
			const key = optionKey(options);
			let saved =
				state.ongoing ??
				Object.entries(state.completed).find(
					([address, entry]) =>
						!state.terminalWinternitz?.[address] &&
						optionKey(entry.options) === key &&
						equal(entry.policy, requested.bytes),
				)?.[1];
			if (saved && saved !== state.ongoing) await validateNativeDelegate(saved);
			let rpcUrl = new URL(deps.rpcUrl, deps.origin).href;
			let sponsorshipUrl: string | undefined;
			if (deps.network === "localnet") {
				const response = await deps.fetch("/__vegakey/localnet/config", {
					cache: "no-store",
					signal,
				});
				if (!response.ok) throw new Error("The Localnet program configuration is unavailable.");
				const config: unknown = await response.json();
				if (typeof config !== "object" || config === null) throw changed();
				const value = config as Record<string, unknown>;
				if (
					value.rpcPath !== "/__vegakey/localnet/rpc" ||
					(value.sponsorshipPath !== undefined &&
						value.sponsorshipPath !== "/__vegakey/localnet/sponsorship") ||
					value.programAddress !== bound.programAddress ||
					value.genesisHash !== bound.genesisHash ||
					Object.values(GENESIS).includes(bound.genesisHash)
				)
					throw new Error("Localnet must match your account wallet’s offline program deployment.");
				rpcUrl = new URL(value.rpcPath, deps.origin).href;
				if (value.sponsorshipPath)
					sponsorshipUrl = new URL(String(value.sponsorshipPath), deps.origin).href;
			} else if (
				(deps.network !== "devnet" && deps.network !== "testnet") ||
				bound.genesisHash !== GENESIS[deps.network]
			)
				throw changed();
			sponsorshipUrl = accountSponsorshipUrl(deps.network, deps.origin, sponsorshipUrl);
			const connection = deps.connection(rpcUrl, signal);
			async function readChainTime() {
				signal.throwIfAborted();
				const clock = await connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY, {
					commitment: "finalized",
				});
				await checkLocal();
				if (
					!clock ||
					!clock.owner.equals(SYSVAR_OWNER) ||
					clock.executable ||
					clock.data.length !== 40
				)
					throw new Error(
						"The network Clock account could not be verified. Try again before approving.",
					);
				const chainTime = new DataView(
					clock.data.buffer,
					clock.data.byteOffset,
					clock.data.byteLength,
				).getBigInt64(32, true);
				if (chainTime <= 0n) throw new Error("The network Clock returned an invalid time.");
				return chainTime;
			}
			signal.throwIfAborted();
			let targetsValidated = false;
			async function validateNativeAuthority(selected: PlaygroundGrantOptions) {
				validateNativeAddress(selected);
				if (selected.authority) {
					// Unallocated and off-curve PDAs are valid under any external owner.
					const authority = await connection.getAccountInfo(
						new PublicKey(selected.authority.address),
						{ commitment: "finalized" },
					);
					await checkLocal();
					if (authority?.executable)
						throw new Error("Enter the program’s signing authority PDA before approving.");
					if (authority?.owner.equals(new PublicKey(bound.programAddress)))
						throw new Error("Choose an authority outside this wallet program before approving.");
				}
			}
			async function validateTargets(selected: PlaygroundGrantOptions) {
				if (targetsValidated) return;
				await validateNativeAuthority(selected);
				await validateGrantMint({
					options: selected,
					network: deps.network,
					connection,
					signal,
				});
				// A trusted route scope also needs the exact executable target on this chain.
				await validateGrantProgram({
					options: selected,
					network: deps.network,
					connection,
					signal,
				});
				// Callers check the binding after their remaining read-only preflight.
				targetsValidated = true;
			}
			// New authority must start from the pinned chain's Clock, not a browser clock.
			// Existing requests retain their immutable policy and never enter this branch.
			let sponsor: PasskeyWalletSponsor | undefined;
			const discoverSponsor = () =>
				deps.createSponsor({
					url: sponsorshipUrl,
					expectedAccountId: bound.accountId,
					walletAddress: bound.walletAddress,
					signal,
				});
			if (!saved && !state.ongoing) {
				assertNewGrantOptions(options);
				assertStandardGrantPolicy(options, requested.review.policy, deps.network);
				await validateTargets(options);
				const chainTime = await readChainTime();
				const reviewed = requested.review.policy;
				if (reviewed.validFrom > chainTime || reviewed.validUntil <= chainTime) {
					const adjusted = await compilePasskeyWalletPermissionPolicy({
						...reviewed,
						validFrom: chainTime,
						validUntil: chainTime + (reviewed.validUntil - reviewed.validFrom),
					});
					assertStandardGrantPolicy(options, adjusted.review.policy, deps.network);
					throw new AccountGrantReviewRequiredError(
						{ policy: adjusted.bytes, options },
						"chain-time",
						deps.network,
					);
				}
				sponsor = await discoverSponsor();
				if (deps.network === "devnet") await checkBinding();
				else await checkLocal();
				const prfBinding =
					options.keySource === "prf"
						? await (deps.selectPrfBinding ?? selectPasskeyPrfBinding)({
								rpId: bound.rpId,
								origin: deps.origin,
								credentials: deps.credentials,
								signal,
								check: checkBinding,
							})
						: undefined;
				if (options.keySource === "prf") {
					assertPasskeyPrfBinding(prfBinding, { rpId: bound.rpId, origin: deps.origin });
					await checkBinding();
				}
				const signer = await Keypair.generate();
				const custodyScope = delegateScope(scope, pinned, signer.publicKey.toBase58());
				const keys = options.authority
					? { publicKey: new PublicKey(options.authority.address).toBytes() }
					: await deps.createDelegate(
							options.signing,
							bound.rpId,
							signal,
							deps.credentials,
							deps.winternitz,
							options.keySource === "prf" ? unlockFor(custodyScope, prfBinding) : unlock,
							options.keySource,
							...(options.keySource === "prf" ? [{ scope: custodyScope, check: checkLocal }] : []),
						);
				await checkLocal();
				const pdas = options.authority
					? await derivePasskeyWalletPermissionAddresses({
							programAddress: new PublicKey(bound.programAddress).toBytes(),
							walletAddress: new PublicKey(bound.walletAddress).toBytes(),
							signerAddress: signer.publicKey.toBytes(),
						})
					: undefined;
				validateNativeAddress(
					options,
					pdas
						? [
								signer.publicKey.toBase58(),
								new PublicKey(pdas.policyAddress).toBase58(),
								new PublicKey(pdas.controlAddress).toBase58(),
							]
						: [],
				);
				saved = {
					options: { ...options },
					policy: requested.bytes.slice(),
					signerSecret: signer.secretKey,
					...keys,
					...(prfBinding ? { prfBinding: structuredClone(prfBinding) } : {}),
				};
				state.ongoing = saved;
				await save();
			}
			sponsor ??= await discoverSponsor();
			await checkLocal();
			let client: PasskeyWalletClient;
			async function reconcile() {
				const intent = state.intent;
				if (!intent) return;
				if (state.ongoing?.options.authority && intent.kind !== "enrollScopedSigner")
					throw new Error("Unexpected saved native grant transaction. Retain this request.");
				await checkLocal();
				const status = await client.reconcileTransaction({
					signature: intent.signature,
					lastValidBlockHeight: intent.lastValidBlockHeight,
					requiredCommitment: intent.requiredCommitment,
					signal,
				});
				if (status === "pending") throw new Error(`${PENDING} Signature: ${intent.signature}`);
				if (status !== "confirmed" && status !== "failed") throw new Error(PENDING);
				if (
					!state.intent ||
					state.intent.signature !== intent.signature ||
					state.intent.lastValidBlockHeight !== intent.lastValidBlockHeight ||
					!equal(state.intent.transaction, intent.transaction)
				)
					throw new Error(PENDING);
				if (status === "confirmed" && state.ongoing) {
					if (intent.kind === "enrollScopedSigner")
						state.ongoing.enrollmentSignature = intent.signature;
					if (intent.kind === "activateSigner")
						state.ongoing.activationSignature = intent.signature;
				}
				delete state.intent;
				await save();
			}
			function checkReview() {
				signal.throwIfAborted();
				if (
					state.ongoing &&
					(optionKey(state.ongoing.options) !== key ||
						!equal(state.ongoing.policy, requested.bytes))
				)
					throw new AccountGrantReviewRequiredError(state.ongoing, "saved", deps.network);
			}
			async function checkAuthority() {
				if (state.intent) await reconcile();
				checkReview();
			}
			const clientOptions: PasskeyWalletClientOptions = {
				rpcUrl,
				programAddress: bound.programAddress,
				genesisHash: bound.genesisHash,
				wallet: new PublicKey(bound.walletAddress),
				domain: fromBase64(bound.domain),
				publicKey: fromBase64(bound.publicKey),
				algorithm: bound.algorithm,
				rpId: bound.rpId,
				origin: deps.origin,
				allowedOrigins: bound.origins,
				transactionVersion: 1,
				sponsor,
				requestAssertion: accountGrantAssertion({
					credentialId: bound.credentialId,
					...(bound.credentialTransports
						? { credentialTransports: bound.credentialTransports }
						: {}),
					rpId: bound.rpId,
					origin: deps.origin,
					algorithm: bound.algorithm,
					credentials: deps.credentials,
					check: checkAuthority,
					beforePrompt: checkIdentity,
					afterPrompt: checkBinding,
				}),
				beforeTransactionSubmit: async (intent) => {
					await checkAuthority();
					if (!state.ongoing)
						throw new Error("The delegate must be saved before submitting its grant.");
					if (!["prepareSigner", "enrollScopedSigner", "activateSigner"].includes(intent.kind))
						throw new Error("Unexpected grant transaction.");
					if (state.ongoing.options.authority && intent.kind !== "enrollScopedSigner")
						throw new Error("Unexpected native grant transaction.");
					state.intent = { ...intent, transaction: intent.transaction.slice() };
					await save();
					checkReview();
					// Persistence can yield to sign-out or account switching. Check only
					// after it finishes, immediately before the SDK's broadcast checks.
					await checkBinding();
				},
			};
			client = await deps.createClient(clientOptions);
			if (
				client.walletStateAddress !== bound.walletAddress ||
				client.vaultAddress !== bound.address ||
				client.programAddress !== bound.programAddress
			)
				throw changed();
			await reconcile();
			if (!saved) throw new Error("The saved grant could not be loaded.");
			const delegate = saved;
			const rotatingDelegate =
				!delegate.options.authority && delegate.options.signing === "winternitz";
			const signer = await Keypair.fromSecretKey(delegate.signerSecret);
			const signerAddress = signer.publicKey.toBase58();
			const exactPolicy = decodePasskeyWalletPermissionPolicy(delegate.policy);
			const compiled = await compilePasskeyWalletPermissionPolicy(exactPolicy);
			if (delegate.options.authority) await validateNativeAuthority(delegate.options);
			async function readClosedWinternitzGrant() {
				await checkLocal();
				const pdas = await derivePasskeyWalletPermissionAddresses({
					programAddress: new PublicKey(bound.programAddress).toBytes(),
					walletAddress: new PublicKey(bound.walletAddress).toBytes(),
					signerAddress: new PublicKey(signerAddress).toBytes(),
				});
				const [parent, signerRecord, policyRecord] = await Promise.all([
					connection.getAccountInfo(new PublicKey(bound.walletAddress), {
						commitment: "finalized",
					}),
					connection.getAccountInfo(new PublicKey(signerAddress), { commitment: "finalized" }),
					connection.getAccountInfo(new PublicKey(pdas.policyAddress), { commitment: "finalized" }),
				]);
				await checkLocal();
				// A missing policy or signer alone never proves that retained authority ended.
				if (!signerRecord || policyRecord) return null;
				for (const account of [parent, signerRecord]) {
					if (
						!account ||
						account.executable ||
						!account.owner.equals(new PublicKey(bound.programAddress))
					)
						throw new Error("The saved Winternitz grant's finalized signer could not be verified.");
				}
				const decoded = decodePasskeyWalletSignerState(signerRecord.data, {
					walletAddress: new PublicKey(bound.walletAddress).toBytes(),
					walletState: decodePasskeyWalletState(parent!.data),
				});
				if (
					decoded.algorithm !== PasskeyWalletAlgorithm.Winternitz ||
					!decoded.policyAddress ||
					!equal(decoded.policyAddress, pdas.policyAddress)
				)
					throw new Error(
						"The saved Winternitz grant does not match its finalized signer and policy.",
					);
				validatePasskeyWalletSignerPublicKey(decoded, delegate.publicKey);
				return decoded;
			}
			function matchesAuthority(snapshot: GrantSnapshot) {
				if (delegate.options.authority) {
					validateSavedNative(delegate);
					return (
						"authority" in snapshot.signer &&
						snapshot.signer.authority === "solana" &&
						equal(snapshot.signer.authorityAddress, delegate.publicKey) &&
						"authority" in snapshot.permission &&
						snapshot.permission.authority === "solana" &&
						equal(snapshot.permission.authorityAddress, delegate.publicKey)
					);
				}
				if (
					!("algorithm" in snapshot.signer) ||
					snapshot.signer.algorithm !== delegate.options.signing
				)
					return false;
				validatePasskeyWalletSignerPublicKey(snapshot.signer, delegate.publicKey);
				return true;
			}
			function readPermissionGrant() {
				return delegate.options.authority
					? client.getNativePermissionGrant({ signerAddress, signal })
					: client.getPermissionGrant({ signerAddress, signal });
			}
			function validateRetained(snapshot: GrantSnapshot) {
				if (
					snapshot.signer.signerAddress !== signerAddress ||
					!matchesAuthority(snapshot) ||
					!equal(snapshot.permission.policyHash, compiled.hash)
				)
					throw new Error("The saved grant does not match its confirmed signer and policy.");
			}
			async function archiveTerminal(
				terminal: "revoked" | "expired" | "exhausted",
			): Promise<never> {
				if (state.intent) throw new Error(PENDING);
				await checkLocal();
				if (state.ongoing) {
					// Reconciliation above established that no uncertain intent can be discarded.
					if (rotatingDelegate) (state.terminalWinternitz ??= {})[signerAddress] = terminal;
					state.completed[signerAddress] = delegate;
					delete state.ongoing;
					await save();
				} else if (rotatingDelegate && !state.terminalWinternitz?.[signerAddress]) {
					(state.terminalWinternitz ??= {})[signerAddress] = terminal;
					await save();
				}
				throw new Error(`This saved grant is ${terminal}. Close this review and open a new grant.`);
			}
			async function rejectTerminal(snapshot: GrantSnapshot | null) {
				if (!snapshot) {
					if (rotatingDelegate) {
						// Closed policies disappear from getPermissionGrant even though their
						// immutable signer tombstones remain. Preserve uncertain intents and
						// require independent finalized evidence before releasing this key.
						if (state.intent) throw new Error(PENDING);
						// An uncompleted request may also expire before enrollment creates
						// any record. Retiring it never reuses its separate key journal.
						if (state.ongoing && (await readChainTime()) >= exactPolicy.validUntil)
							await archiveTerminal("expired");
						if (
							!delegate.enrollmentSignature &&
							!delegate.activationSignature &&
							!state.completed[signerAddress]
						)
							return;
						const retained = await readClosedWinternitzGrant();
						if (retained?.status === "revoked") await archiveTerminal("revoked");
						if (retained && (await readChainTime()) >= exactPolicy.validUntil)
							await archiveTerminal("expired");
						return;
					}
					// A cancelled root prompt or prepared ML-DSA key has no policy snapshot yet.
					// Only a verified chain expiry can release this retained request.
					if (state.ongoing && (await readChainTime()) >= exactPolicy.validUntil)
						await archiveTerminal("expired");
					return;
				}
				validateRetained(snapshot);
				const terminal =
					snapshot.signer.status === "revoked" ||
					snapshot.permission.status === "revoked" ||
					snapshot.permission.enrollmentEpoch !== snapshot.controlEpoch
						? "revoked"
						: snapshot.chainTime >= exactPolicy.validUntil
							? "expired"
							: !isPasskeyWalletPermissionExecutable(snapshot.permission, {
										signerStatus: "active",
										controlEpoch: snapshot.controlEpoch,
										// Ignore activation and not-started time while checking permanent budgets.
										unixTime: exactPolicy.validFrom,
								  })
								? "exhausted"
								: undefined;
				if (terminal) await archiveTerminal(terminal);
			}
			async function activeResult(
				snapshot: GrantSnapshot | null,
			): Promise<AccountProgramGrantResult> {
				await rejectTerminal(snapshot);
				if (
					!snapshot ||
					snapshot.signer.signerAddress !== signerAddress ||
					snapshot.signer.status !== "active" ||
					!matchesAuthority(snapshot) ||
					snapshot.permission.status !== "active" ||
					!snapshot.executable ||
					!equal(snapshot.permission.policyHash, compiled.hash)
				)
					throw new Error(
						"The grant is not confirmed active. Retain this request and retry its approval.",
					);
				return {
					status: "active",
					walletAddress: bound.walletAddress,
					address: bound.address,
					signerAddress,
					policyAddress: snapshot.policyAddress,
					controlAddress: snapshot.controlAddress,
					policy: exactPolicy,
					...(delegate.options.authority ? { authority: { ...delegate.options.authority } } : {}),
					...(delegate.enrollmentSignature
						? { enrollmentSignature: delegate.enrollmentSignature }
						: {}),
					...(delegate.activationSignature
						? { activationSignature: delegate.activationSignature }
						: {}),
				};
			}
			async function publish(result: AccountProgramGrantResult) {
				// Chain reads and completion storage can yield to an account change.
				// This must be the last awaited boundary before returning success.
				await checkBinding();
				return result;
			}
			const observed = await readPermissionGrant();
			await rejectTerminal(observed);
			if (!delegate.options.authority) assertAccountDelegateCustody(delegate);
			// Terminal recovery needs no approval. All further authority uses the exact saved review.
			if (
				state.ongoing &&
				(optionKey(state.ongoing.options) !== key || !equal(state.ongoing.policy, requested.bytes))
			)
				throw new AccountGrantReviewRequiredError(state.ongoing, "saved", deps.network);
			if (!state.ongoing) return publish(await activeResult(observed));
			if (observed?.signer.status === "active") {
				const confirmed = await activeResult(observed);
				state.completed[signerAddress] = delegate;
				delete state.ongoing;
				await save();
				return publish(confirmed);
			}
			// Resume only the exact current policy approved for this request.
			assertStandardGrantPolicy(delegate.options, exactPolicy, deps.network);
			await validateTargets(delegate.options);
			await checkAuthority();
			const result = delegate.options.authority
				? await client.createGrant({
						kind: "native",
						signer,
						authorityAddress: delegate.options.authority.address,
						policy: exactPolicy,
						signal,
					})
				: await client.createGrant({
						kind: "signature",
						signer,
						algorithm: delegate.options.signing,
						publicKey: delegate.publicKey,
						policy: exactPolicy,
						signal,
						credential: accountDelegateConfiguration({
							unlock: delegate.prfCredential
								? unlockFor(
										delegateScope(scope, pinned, signerAddress),
										accountDelegateProtectionBinding(delegate, {
											rpId: bound.rpId,
											origin: deps.origin,
										}),
									)
								: unlock,
							scope: delegateScope(scope, pinned, signerAddress),
							...(deps.winternitz ? { winternitz: deps.winternitz } : {}),
							saved: delegate,
							signerAddress,
							rpId: bound.rpId,
							origin: deps.origin,
							credentials: deps.credentials,
							check: checkAuthority,
							getCurrentPublicKey: async (approvalSignal) => {
								approvalSignal?.throwIfAborted();
								await checkAuthority();
								let [parent, signerRecord] = await Promise.all([
									connection.getAccountInfo(new PublicKey(bound.walletAddress), {
										commitment: "finalized",
									}),
									connection.getAccountInfo(new PublicKey(signerAddress), {
										commitment: "finalized",
									}),
								]);
								// Enrollment returns at confirmed commitment. Wait for the new record
								// to reach finalized before exposing any one-time approval.
								let finalizationReads = 0;
								while (!signerRecord) {
									if (
										!delegate.enrollmentSignature ||
										delegate.activationSignature ||
										finalizationReads++ >= 60
									)
										throw new Error(
											"The Winternitz signer record is missing from finalized chain state. Retain this grant and retry. If it remains unavailable, revoke it with your root passkey and create a new grant.",
										);
									await new Promise<void>((resolve, reject) => {
										const timer = setTimeout(done, 500);
										function done() {
											signal.removeEventListener("abort", aborted);
											resolve();
										}
										function aborted() {
											clearTimeout(timer);
											reject(signal.reason);
										}
										signal.addEventListener("abort", aborted, { once: true });
										if (signal.aborted) aborted();
									});
									await checkAuthority();
									[parent, signerRecord] = await Promise.all([
										connection.getAccountInfo(new PublicKey(bound.walletAddress), {
											commitment: "finalized",
										}),
										connection.getAccountInfo(new PublicKey(signerAddress), {
											commitment: "finalized",
										}),
									]);
								}
								approvalSignal?.throwIfAborted();
								await checkAuthority();
								for (const account of [parent, signerRecord]) {
									if (
										!account ||
										account.executable ||
										!account.owner.equals(new PublicKey(bound.programAddress))
									)
										throw new Error(
											"The Winternitz signer record could not be verified. Retain this grant and retry.",
										);
								}
								const decoded = decodePasskeyWalletSignerState(signerRecord!.data, {
									walletAddress: new PublicKey(bound.walletAddress).toBytes(),
									walletState: decodePasskeyWalletState(parent!.data),
								});
								if (
									decoded.algorithm !== PasskeyWalletAlgorithm.Winternitz ||
									decoded.status === "revoked" ||
									!decoded.currentPublicKey
								)
									throw new Error(
										"The Winternitz delegate is unavailable. Revoke it with your root passkey and create a new grant.",
									);
								validatePasskeyWalletSignerPublicKey(decoded, delegate.publicKey);
								return decoded.currentPublicKey;
							},
						}),
					});
			await reconcile();
			if (result.enrollmentSignature) delegate.enrollmentSignature = result.enrollmentSignature;
			if (
				!delegate.options.authority &&
				"activationSignature" in result &&
				result.activationSignature
			)
				delegate.activationSignature = result.activationSignature;
			const confirmed = await activeResult(await readPermissionGrant());
			state.completed[signerAddress] = delegate;
			delete state.ongoing;
			await save();
			return publish(confirmed);
		});
	};
}

let defaultService: ReturnType<typeof createAccountProgramGrantService> | undefined;
const boundedFetch: FetchTransport = (url, init) =>
	fetch(url, {
		...init,
		signal: AbortSignal.any([...(init?.signal ? [init.signal] : []), AbortSignal.timeout(15_000)]),
	});
export async function createAccountProgramGrantDependencies(): Promise<AccountProgramGrantDependencies> {
	const [{ playgroundEmailAuth }, { playgroundNetwork, playgroundRpcUrl }] = await Promise.all([
		import("./account-email-auth"),
		import("./localnet-config"),
	]);
	const fetcher = createPlaygroundWalletFetch(boundedFetch, playgroundNetwork);
	const wallets = createAccountWalletService((url, init) => fetcher(url, init));
	return {
		network: playgroundNetwork,
		rpcUrl: playgroundRpcUrl,
		origin: location.origin,
		store: createAccountGrantStore(),
		credentials: navigator.credentials,
		fetch: fetcher,
		getSession: (signal) => bounded(playgroundEmailAuth.getSession!(), signal),
		getWallet: wallets.getWallet,
		connectWallet: playgroundEmailAuth.completeSignIn,
		lock: async (name, signal, action) => {
			if (!navigator.locks)
				throw new Error("Use a browser with Web Locks support to create grants.");
			return navigator.locks.request(name, { signal }, action);
		},
		createClient: createPasskeyWalletClient,
		createDelegate: createAccountDelegate,
		createSponsor: (input) =>
			createAccountSponsorshipProxy(input, {
				network: playgroundNetwork,
				origin: location.origin,
				fetch: fetcher,
			}),
		connection: (url, signal) =>
			new Connection(url, {
				commitment: "confirmed",
				disableRetryOnRateLimit: true,
				fetch: withFetchProperties((request, init) =>
					fetcher(request, {
						...init,
						signal: AbortSignal.any([signal, ...(init?.signal ? [init.signal] : [])]),
					}),
				),
			}),
	};
}
export async function createAccountProgramGrant(
	input: AccountProgramGrantInput,
): Promise<AccountProgramGrantResult> {
	if (!defaultService)
		defaultService = createAccountProgramGrantService(
			await createAccountProgramGrantDependencies(),
		);
	return defaultService(input);
}
