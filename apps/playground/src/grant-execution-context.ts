import { Keypair, PublicKey } from "@solana/web3.js";
import {
	compilePasskeyWalletPermissionPolicy,
	decodePasskeyWalletPermissionPolicy,
	derivePasskeyWalletPermissionAddresses,
	validatePasskeyWalletSignerPublicKey,
} from "@vegakey/sdk/passkey-wallet";
import type {
	PasskeyWalletClient,
	PasskeyWalletNativePermissionSnapshot,
	PasskeyWalletPermissionSnapshot,
	PasskeyWalletSignerConfiguration,
	PasskeyWalletSponsor,
	PasskeyWalletTransactionIntent,
} from "@vegakey/sdk/passkey-wallet/client";
import type { VegakeyEmailUser } from "@vegakey/widget";
import {
	accountGrantExecutionBindings,
	type AccountProgramGrantDependencies,
} from "./account-program-grant";
import {
	accountDelegateConfiguration,
	accountDelegateProtectionBinding,
	accountGrantAssertion,
	fromBase64,
} from "./account-program-grant-credential";
import { createDelegateUnlock } from "./account-delegate-protection";
import type { AccountGrantRecord, SavedAccountDelegate } from "./account-program-grant-storage";
import type { PlaygroundGrantOptions } from "./grant-examples";
import { accountSponsorshipUrl } from "./account-sponsorship";

type GrantSnapshot = PasskeyWalletPermissionSnapshot | PasskeyWalletNativePermissionSnapshot;
type BoundWallet = ReturnType<typeof accountGrantExecutionBindings.binding>;
type Operation = "read" | "execute" | "revoke";
interface ExecutionIntentOwner {
	signature: string;
	signerAddress: string;
	optionsKey: string;
}
// Keep the companion inside the SDK intent so enrollment's existing replacement
// and deletion paths also replace or remove it in the same durable write.
type ExecutionIntent = PasskeyWalletTransactionIntent & { execution?: ExecutionIntentOwner };
const intentOwner = (intent: PasskeyWalletTransactionIntent | undefined) =>
	(intent as ExecutionIntent | undefined)?.execution;

export interface GrantExecutionContext {
	readonly bound: BoundWallet;
	readonly identity: VegakeyEmailUser;
	readonly saved: SavedAccountDelegate;
	readonly signerAddress: string;
	readonly state: AccountGrantRecord;
	readonly scope: string;
	readonly rpcUrl: string;
	readonly sponsor: PasskeyWalletSponsor;
	readonly client: PasskeyWalletClient;
	readonly signal: AbortSignal;
	/** An unresolved transaction remains visible to reads and blocks mutations. */
	readonly pending: PasskeyWalletTransactionIntent | undefined;
	readonly needsRecovery: boolean;
	/** A previous submission reached its commitment. Report it before attempting another action. */
	readonly recoveredIntent:
		| {
				readonly intent: PasskeyWalletTransactionIntent;
				readonly outcome: "confirmed" | "failed";
				/** Absent on older journals. Do not attribute their counters to the current draft. */
				readonly signerAddress?: string;
		  }
		| undefined;
	check(): Promise<void>;
	save(): Promise<void>;
	snapshot(): Promise<GrantSnapshot | null>;
	configuration(): PasskeyWalletSignerConfiguration;
	// JSON-RPC result shapes vary by method and are checked by their consumers.
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	rpc(method: string, params: unknown[]): Promise<any>;
	journal(intent: PasskeyWalletTransactionIntent): Promise<void>;
	clearIntent(signature: string): Promise<void>;
}

const GENESIS: Readonly<Record<string, string>> = {
	mainnet: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
	devnet: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
	testnet: "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
};
const equal = (left: Uint8Array, right: Uint8Array) =>
	left.length === right.length && left.every((byte, index) => byte === right[index]);
const changed = () =>
	new Error("Your account or wallet changed. Reload the playground before continuing.");
/** Preserve recovery classification when opening a context fails before its callback runs. */
export class GrantExecutionPendingError extends Error {
	readonly pending = true;
	readonly signature: string | undefined;
	constructor(intent?: PasskeyWalletTransactionIntent) {
		super(
			`Your saved grant transaction still needs confirmation. Check it before submitting another transaction.${intent ? ` Signature: ${intent.signature}` : ""}`,
		);
		this.name = "GrantExecutionPendingError";
		this.signature = intent?.signature;
	}
}
const pendingError = (intent?: PasskeyWalletTransactionIntent) =>
	new GrantExecutionPendingError(intent);

/** Keep simulation logs available to the execution controller's error classification. */
export class GrantExecutionRpcError extends Error {
	readonly data: unknown;
	readonly logs: readonly string[];
	constructor(error: Record<string, unknown>) {
		super(typeof error.message === "string" ? error.message : "The grant RPC request failed.");
		this.name = "GrantExecutionRpcError";
		this.data = error.data;
		const data = error.data;
		const logs = data && typeof data === "object" && "logs" in data ? data.logs : undefined;
		this.logs = Array.isArray(logs)
			? logs.filter((value): value is string => typeof value === "string")
			: [];
	}
}

function sameIntent(left: PasskeyWalletTransactionIntent, right: PasskeyWalletTransactionIntent) {
	return (
		left.signature === right.signature &&
		left.kind === right.kind &&
		left.requiredCommitment === right.requiredCommitment &&
		left.lastValidBlockHeight === right.lastValidBlockHeight &&
		equal(left.transaction, right.transaction)
	);
}

function recoverable(intent: PasskeyWalletTransactionIntent) {
	return (
		["prepareSigner", "enrollScopedSigner", "activateSigner", "execute", "revokeSigner"].includes(
			intent.kind,
		) &&
		typeof intent.signature === "string" &&
		intent.signature.length > 0 &&
		typeof intent.lastValidBlockHeight === "bigint" &&
		intent.lastValidBlockHeight >= 0n &&
		intent.transaction instanceof Uint8Array &&
		intent.transaction.length > 0 &&
		(intent.requiredCommitment === undefined ||
			intent.requiredCommitment === "confirmed" ||
			intent.requiredCommitment === "finalized")
	);
}

function sameOwner(
	left: ExecutionIntentOwner | undefined,
	right: ExecutionIntentOwner | undefined,
) {
	return left === undefined || right === undefined
		? left === right
		: left.signature === right.signature &&
				left.signerAddress === right.signerAddress &&
				left.optionsKey === right.optionsKey;
}

/** Opens existing custody only. Enrollment and execution share this entire lock boundary. */
export async function withGrantExecutionContext<T>(
	deps: AccountProgramGrantDependencies,
	input: {
		options: PlaygroundGrantOptions;
		expectedIdentity?: VegakeyEmailUser;
		signerAddress?: string;
		signal: AbortSignal;
	},
	operation: Operation,
	run: (context: GrantExecutionContext) => Promise<T>,
): Promise<T | null> {
	const { binding, bindingKey, grantScope, delegateScope, optionKey, validateSavedNative } =
		accountGrantExecutionBindings;
	const signal = input.signal;
	signal.throwIfAborted();
	const selectedKey = optionKey(input.options);
	const selectedSignerAddress = input.signerAddress;
	const expectedIdentityId = input.expectedIdentity?.id;
	const hasExpectedIdentity = input.expectedIdentity !== undefined;
	if (operation === "execute" && deps.network === "mainnet")
		throw new Error("Grant execution requires Localnet, Devnet or Testnet.");
	const initialIdentity = await deps.getSession(signal);
	signal.throwIfAborted();
	if (!initialIdentity?.id) throw new Error("Sign in before using a saved grant.");
	const identity = Object.freeze({ ...initialIdentity });
	if (hasExpectedIdentity && identity.id !== expectedIdentityId) throw changed();
	const bound = binding(
		await deps.getWallet({ expectedIdentity: identity, signal }),
		deps.network,
		deps.origin,
	);
	if (bound.accountId !== identity.id) throw changed();
	const pinned = bindingKey(bound);
	const scope = grantScope(deps.origin, identity.id, bound);
	let active = false;
	async function check() {
		if (!active) throw new Error("This saved grant operation has ended.");
		signal.throwIfAborted();
		if ((await deps.getSession(signal))?.id !== identity.id) throw changed();
		signal.throwIfAborted();
		const current = binding(
			await deps.getWallet({ expectedIdentity: identity, signal }),
			deps.network,
			deps.origin,
		);
		if (current.accountId !== identity.id || bindingKey(current) !== pinned) throw changed();
		if ((await deps.getSession(signal))?.id !== identity.id) throw changed();
		signal.throwIfAborted();
	}

	async function openContext(): Promise<T | null> {
		await check();
		const loaded = await deps.store.read(scope);
		const record = loaded ? structuredClone(loaded) : null;
		await check();
		if (!record) return null;
		if (record.version !== 1 || record.binding !== pinned || !record.completed)
			throw new Error("The saved grant binding changed. Retain this browser’s grant storage.");
		const state: AccountGrantRecord = record;
		const matches =
			selectedSignerAddress !== undefined
				? Object.entries(state.completed).filter(([address]) => address === selectedSignerAddress)
				: Object.entries(state.completed).filter(
						([, saved]) => optionKey(saved.options) === selectedKey,
					);
		if (matches.length > 1)
			throw new Error(
				"More than one saved grant matches these settings. Select its signer address.",
			);
		const selected = matches[0];
		if (!selected) return null;
		const [signerAddress, saved] = selected;
		if (optionKey(saved.options) !== selectedKey)
			throw new Error(
				"The selected saved grant does not match these settings. Refresh its permissions.",
			);
		validateSavedNative(saved);
		const signer = await Keypair.fromSecretKey(saved.signerSecret);
		if (signer.publicKey.toBase58() !== signerAddress)
			throw new Error("The saved grant allocation key does not match its signer address.");
		const retained = structuredClone(saved);
		const retainedPrfCredential = JSON.stringify(retained.prfCredential);
		const retainedPrfBinding = JSON.stringify(retained.prfBinding);
		const protector = accountDelegateProtectionBinding(retained, {
			rpId: bound.rpId,
			origin: deps.origin,
		});
		const savedKey = optionKey(retained.options);
		const compiled = await compilePasskeyWalletPermissionPolicy(
			decodePasskeyWalletPermissionPolicy(retained.policy),
		);
		if (!equal(compiled.bytes, retained.policy))
			throw new Error(
				"The saved grant policy encoding changed. Retain this browser’s grant storage.",
			);
		const pdas = await derivePasskeyWalletPermissionAddresses({
			programAddress: new PublicKey(bound.programAddress).toBytes(),
			walletAddress: new PublicKey(bound.walletAddress).toBytes(),
			signerAddress: signer.publicKey.toBytes(),
		});
		const policyAddress = new PublicKey(pdas.policyAddress).toBase58();
		const controlAddress = new PublicKey(pdas.controlAddress).toBase58();
		if (
			retained.options.authority &&
			[
				bound.walletAddress,
				bound.address,
				bound.programAddress,
				signerAddress,
				policyAddress,
				controlAddress,
			].includes(retained.options.authority.address)
		)
			throw new Error("The saved native authority aliases a protected wallet account.");
		function checkSaved() {
			if (
				state.binding !== pinned ||
				state.version !== 1 ||
				state.completed[signerAddress] !== saved ||
				optionKey(saved.options) !== savedKey ||
				!equal(saved.policy, retained.policy) ||
				!equal(saved.publicKey, retained.publicKey) ||
				!equal(saved.signerSecret, retained.signerSecret) ||
				JSON.stringify(saved.prfCredential) !== retainedPrfCredential ||
				JSON.stringify(saved.prfBinding) !== retainedPrfBinding
			)
				throw new Error("The saved grant changed during this operation.");
			validateSavedNative(saved);
		}
		async function save() {
			await check();
			checkSaved();
			await deps.store.write(scope, structuredClone(state));
			await check();
			checkSaved();
		}

		let rpcUrl = new URL(deps.rpcUrl, deps.origin).href;
		let sponsorshipUrl: string | undefined;
		if (deps.network === "localnet") {
			const response = await deps.fetch("/__vegakey/localnet/config", {
				cache: "no-store",
				signal,
			});
			if (!response.ok) throw new Error("The Localnet program configuration is unavailable.");
			const config: unknown = await response.json();
			if (!config || typeof config !== "object") throw changed();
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
		} else if (!GENESIS[deps.network] || GENESIS[deps.network] !== bound.genesisHash)
			throw changed();
		sponsorshipUrl = accountSponsorshipUrl(deps.network, deps.origin, sponsorshipUrl);
		let rpcId = 0;
		async function rpc(method: string, params: unknown[]) {
			const requestParams = structuredClone(params);
			await check();
			checkSaved();
			if (method === "sendTransaction") {
				if (
					operation !== "execute" ||
					!state.intent ||
					!journaled ||
					!sameIntent(state.intent, journaled) ||
					!sameOwner(intentOwner(state.intent), journalOwner)
				)
					throw pendingError(state.intent);
				if (
					typeof requestParams[0] !== "string" ||
					!equal(fromBase64(requestParams[0]), journaled.transaction)
				)
					throw new Error("The broadcast transaction does not match the saved grant journal.");
			}
			const id = ++rpcId;
			const response = await deps.fetch(rpcUrl, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ jsonrpc: "2.0", id, method, params: requestParams }),
				cache: "no-store",
				signal,
			});
			if (!response.ok) throw new Error(`The grant RPC request failed (${response.status}).`);
			const result = await response.json();
			await check();
			checkSaved();
			if (!result || typeof result !== "object" || result.jsonrpc !== "2.0" || result.id !== id)
				throw new Error("The grant RPC response is invalid.");
			if (result.error && typeof result.error === "object")
				throw new GrantExecutionRpcError(result.error);
			if (!Object.hasOwn(result, "result"))
				throw new Error("The grant RPC response has no result.");
			return result.result;
		}
		if ((await rpc("getGenesisHash", [])) !== bound.genesisHash)
			throw new Error("The grant RPC does not match this wallet’s network.");
		// Public reads and recovery do not require an available fee payer. The SDK
		// requires a payer address even when its client is used only for reads.
		const sponsor: PasskeyWalletSponsor =
			operation === "read"
				? {
						address: bound.address,
						async signTransaction() {
							throw new Error("This saved grant context only reads public state.");
						},
					}
				: await deps.createSponsor({
						url: sponsorshipUrl,
						expectedAccountId: bound.accountId,
						walletAddress: bound.walletAddress,
						signal,
					});
		await check();
		let journaled = state.intent ? structuredClone(state.intent) : undefined;
		let journalOwner = intentOwner(state.intent)
			? structuredClone(intentOwner(state.intent))
			: undefined;
		let terminalIntent: PasskeyWalletTransactionIntent | undefined;
		let recoveredIntent: GrantExecutionContext["recoveredIntent"];
		if (journalOwner) {
			const owner = state.completed[journalOwner.signerAddress];
			if (
				!state.intent ||
				journalOwner.signature !== state.intent.signature ||
				!owner ||
				optionKey(owner.options) !== journalOwner.optionsKey
			)
				throw new Error(
					"The saved transaction’s signer binding changed. Retain this browser’s grant storage.",
				);
			const allocation = await Keypair.fromSecretKey(owner.signerSecret);
			if (allocation.publicKey.toBase58() !== journalOwner.signerAddress)
				throw new Error(
					"The saved transaction’s allocation key does not match its signer address.",
				);
		}
		async function clearIntent(signature: string) {
			await check();
			if (
				!state.intent ||
				!journaled ||
				!recoverable(journaled) ||
				!sameOwner(intentOwner(state.intent), journalOwner) ||
				(journalOwner !== undefined && journalOwner.signature !== signature) ||
				signature !== journaled.signature ||
				!sameIntent(state.intent, journaled)
			)
				throw pendingError(state.intent);
			const exact = structuredClone(journaled);
			if (!terminalIntent || !sameIntent(terminalIntent, exact)) {
				const status = await client.reconcileTransaction({
					signature: exact.signature,
					lastValidBlockHeight: exact.lastValidBlockHeight,
					requiredCommitment: exact.requiredCommitment ?? "finalized",
					signal,
				});
				await check();
				if (status !== "confirmed" && status !== "failed") throw pendingError(state.intent);
			}
			if (
				!state.intent ||
				!sameIntent(state.intent, exact) ||
				!sameOwner(intentOwner(state.intent), journalOwner)
			)
				throw pendingError(state.intent);
			delete state.intent;
			await save();
			journaled = undefined;
			journalOwner = undefined;
			terminalIntent = undefined;
		}
		async function journal(suppliedIntent: PasskeyWalletTransactionIntent) {
			const intent = structuredClone(suppliedIntent);
			await check();
			checkSaved();
			if (state.intent) throw pendingError(state.intent);
			if (
				(operation === "execute" && intent.kind !== "execute") ||
				(operation === "revoke" && intent.kind !== "revokeSigner") ||
				operation === "read" ||
				!recoverable(intent)
			)
				throw new Error("Unexpected saved grant transaction.");
			journaled = structuredClone(intent);
			journalOwner = { signature: intent.signature, signerAddress, optionsKey: savedKey };
			const persistedIntent: ExecutionIntent = {
				...structuredClone(intent),
				execution: structuredClone(journalOwner),
			};
			state.intent = persistedIntent;
			await save();
			if (
				!state.intent ||
				!sameIntent(state.intent, journaled) ||
				!sameOwner(intentOwner(state.intent), journalOwner)
			)
				throw pendingError(state.intent);
			await check();
		}
		const client = await deps.createClient({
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
			requestAssertion:
				operation === "revoke"
					? accountGrantAssertion({
							credentialId: bound.credentialId,
							...(bound.credentialTransports
								? { credentialTransports: bound.credentialTransports }
								: {}),
							rpId: bound.rpId,
							origin: deps.origin,
							algorithm: bound.algorithm,
							credentials: deps.credentials,
							check,
							beforePrompt: check,
							afterPrompt: check,
						})
					: async () => {
							throw new Error("Root approval is unavailable for delegated execution.");
						},
			beforeTransactionSubmit: journal,
			beforeTransactionBroadcast: async (suppliedIntent) => {
				const intent = structuredClone(suppliedIntent);
				await check();
				checkSaved();
				if (
					!state.intent ||
					!journaled ||
					!sameIntent(intent, journaled) ||
					!sameIntent(state.intent, journaled) ||
					!sameOwner(intentOwner(state.intent), journalOwner)
				)
					throw pendingError(state.intent);
			},
		});
		if (
			client.walletStateAddress !== bound.walletAddress ||
			client.vaultAddress !== bound.address ||
			client.programAddress !== bound.programAddress
		)
			throw changed();
		await check();
		if (state.intent) {
			const intent = journaled!;
			// Unknown or malformed recovery metadata is retained without guessing its outcome.
			if (recoverable(intent)) {
				const status = await client.reconcileTransaction({
					signature: intent.signature,
					lastValidBlockHeight: intent.lastValidBlockHeight,
					requiredCommitment: intent.requiredCommitment ?? "finalized",
					signal,
				});
				await check();
				if (status === "confirmed" || status === "failed") {
					terminalIntent = structuredClone(intent);
					if (status === "confirmed" && state.ongoing) {
						if (intent.kind === "enrollScopedSigner")
							state.ongoing.enrollmentSignature = intent.signature;
						if (intent.kind === "activateSigner")
							state.ongoing.activationSignature = intent.signature;
					}
					if (intent.kind === "execute" || intent.kind === "revokeSigner") {
						// Retain terminal execution evidence until the controller reports this
						// exact outcome. Clearing it here could turn a retry into a second transfer.
						recoveredIntent = {
							intent: structuredClone(intent),
							outcome: status,
							...(journalOwner?.signature === intent.signature &&
							typeof journalOwner.signerAddress === "string" &&
							typeof journalOwner.optionsKey === "string"
								? { signerAddress: journalOwner.signerAddress }
								: {}),
						};
					} else await clearIntent(intent.signature);
				}
			}
			if (state.intent && !terminalIntent && operation !== "read") throw pendingError(state.intent);
		}
		async function snapshot(): Promise<GrantSnapshot | null> {
			await check();
			checkSaved();
			const observed = retained.options.authority
				? await client.getNativePermissionGrant({ signerAddress, signal })
				: await client.getPermissionGrant({ signerAddress, signal });
			await check();
			checkSaved();
			if (!observed) return null;
			if (
				observed.signer.signerAddress !== signerAddress ||
				observed.policyAddress !== policyAddress ||
				observed.controlAddress !== controlAddress ||
				!equal(observed.signer.parentWalletAddress, new PublicKey(bound.walletAddress).toBytes()) ||
				!equal(observed.permission.signerAddress, signer.publicKey.toBytes()) ||
				!equal(observed.permission.walletAddress, new PublicKey(bound.walletAddress).toBytes()) ||
				!observed.signer.policyAddress ||
				!equal(observed.signer.policyAddress, pdas.policyAddress) ||
				!equal(observed.permission.policyHash, compiled.hash)
			)
				throw new Error("The saved grant does not match its finalized signer and policy.");
			const actualPolicy = await compilePasskeyWalletPermissionPolicy(observed.permission.policy);
			if (!equal(actualPolicy.bytes, retained.policy) || !equal(actualPolicy.hash, compiled.hash))
				throw new Error("The finalized grant policy differs from the saved approval.");
			if (retained.options.authority) {
				if (
					!("authority" in observed.signer) ||
					observed.signer.authority !== "solana" ||
					!("authority" in observed.permission) ||
					observed.permission.authority !== "solana" ||
					!equal(observed.signer.authorityAddress, retained.publicKey) ||
					!equal(observed.permission.authorityAddress, retained.publicKey)
				)
					throw new Error("The finalized grant has a different native authority.");
			} else {
				if (
					!("algorithm" in observed.signer) ||
					observed.signer.algorithm !== retained.options.signing ||
					!("algorithm" in observed.permission) ||
					observed.permission.algorithm !== retained.options.signing
				)
					throw new Error("The finalized grant has a different signing algorithm.");
				validatePasskeyWalletSignerPublicKey(observed.signer, retained.publicKey);
			}
			await check();
			return observed;
		}
		const custodyScope = delegateScope(scope, pinned, signerAddress);
		const protectionCredential = protector ?? bound;
		async function checkCustody() {
			checkSaved();
			await check();
			checkSaved();
		}
		const unlock = createDelegateUnlock({
			credentialId: protectionCredential.credentialId,
			rpId: bound.rpId,
			origin: deps.origin,
			scope: retained.prfCredential ? custodyScope : JSON.stringify([scope, pinned]),
			credentials: deps.credentials,
			...(protectionCredential.credentialTransports
				? { credentialTransports: protectionCredential.credentialTransports }
				: {}),
			check: checkCustody,
			beforePrompt: checkCustody,
			afterPrompt: checkCustody,
		});
		const context: GrantExecutionContext = {
			bound,
			identity,
			saved,
			signerAddress,
			state,
			scope,
			rpcUrl,
			sponsor,
			client,
			signal,
			get pending() {
				return state.intent;
			},
			get needsRecovery() {
				return !!state.intent;
			},
			get recoveredIntent() {
				return recoveredIntent;
			},
			check,
			save,
			snapshot,
			rpc,
			journal,
			clearIntent,
			configuration() {
				if (!active) throw new Error("This saved grant operation has ended.");
				checkSaved();
				if (operation !== "execute" || retained.options.authority)
					throw new Error("This grant has no browser delegate configuration.");
				if (state.intent) throw pendingError(state.intent);
				return accountDelegateConfiguration({
					scope: custodyScope,
					saved: retained,
					signerAddress,
					rpId: bound.rpId,
					origin: deps.origin,
					credentials: deps.credentials,
					check: checkCustody,
					unlock,
					...(deps.winternitz ? { winternitz: deps.winternitz } : {}),
					getCurrentPublicKey: async (approvalSignal) => {
						approvalSignal?.throwIfAborted();
						const observed = await snapshot();
						if (
							!observed ||
							!("algorithm" in observed.signer) ||
							observed.signer.algorithm !== "winternitz" ||
							observed.signer.status !== "active" ||
							!observed.signer.currentPublicKey
						)
							throw new Error(
								"The finalized Winternitz delegate is unavailable. Revoke it and create a new grant.",
							);
						approvalSignal?.throwIfAborted();
						return observed.signer.currentPublicKey.slice();
					},
				});
			},
		};
		const result = await run(context);
		await check();
		return result;
	}
	return deps.lock(`vegakey-account-program-grant:${scope}`, signal, async () => {
		active = true;
		try {
			return await openContext();
		} finally {
			active = false;
		}
	});
}
