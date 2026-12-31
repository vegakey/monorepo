import { validateRootBatchExecution } from "./passkey-wallet/descriptors";
import {
	validateScopedBatchExecution,
	validateScopedExecution,
} from "./passkey-wallet/scoped-descriptors";
/** Browser-compatible transport for the pinned local passkey wallet v1 contract.
 * Native authenticators supply original WebAuthn assertions through
 * requestAssertion. The development signAssertion option synthesizes UP/UV flags.
 */
import {
	isSolanaError,
	SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED,
} from "@solana/kit";
import {
	ComputeBudgetProgram,
	Connection,
	Keypair,
	PublicKey,
	SolanaJSONRPCError,
	SystemProgram,
	SYSVAR_CLOCK_PUBKEY,
	TransactionInstruction,
	TransactionMessage,
	VersionedTransaction,
} from "@solana/web3.js";
import {
	getPasskeyWalletAlgorithmAdapter,
	createPasskeyWalletChallenge,
	isPasskeyWalletRevocation,
	encodePasskeyWalletBatchAction,
	createPasskeyWalletInlineBatchExecuteInstruction,
	createPasskeyWalletInlineExecuteInstruction,
	createPasskeyWalletInlineActivateInstruction,
	decodePasskeyWalletState,
	encodePasskeyWalletActivationAction,
	encodePasskeyWalletCpiAction,
	getPasskeyWalletVaultSeeds,
	PasskeyWalletAlgorithm,
	type PasskeyWalletInstruction,
	type PasskeyWalletAuthorization,
	type PasskeyWalletAssertion,
	type PasskeyWalletState,
	WinternitzRevokeRequiredError,
} from "./passkey-wallet";
import { base64url, bytes, equal, sha256 } from "./passkey-wallet/bytes";
import { sol } from "./passkey-wallet/permission-values";
import { validatePasskeyWalletEndpoint } from "./passkey-wallet/endpoint";
import {
	decodePasskeyWalletSignerState,
	validatePasskeyWalletSignerPublicKey,
	encodePasskeyWalletRevokeSignerAction,
	encodePasskeyWalletActivateSignerAction,
	createPasskeyWalletInlinePrepareSignerInstruction,
	createPasskeyWalletInlineRevokeSignerInstruction,
	createPasskeyWalletInlineActivateSignerInstruction,
	type PasskeyWalletSignerState,
} from "./passkey-wallet/signers";
import {
	decodePasskeyWalletNativeAuthorityState,
	encodePasskeyWalletEnrollNativeAuthorityAction,
	createPasskeyWalletInlineEnrollNativeAuthorityInstruction,
	createPasskeyWalletNativeExecuteInstruction,
	createPasskeyWalletNativeBatchExecuteInstruction,
	type PasskeyWalletNativeAuthorityState,
} from "./passkey-wallet/native-grants";
import type { PasskeyWalletSponsorshipOptions } from "./passkey-wallet-sponsorship";
import {
	createPasskeyWalletSubaccountClient,
	type PasskeyWalletSubaccountClient,
} from "./passkey-wallet/subaccount-client";
export { PasskeyWalletAlgorithm } from "./passkey-wallet";
export type { PasskeyWalletSubaccountSnapshot } from "./passkey-wallet/subaccount-client";
import {
	encodePasskeyWalletScopedExecuteAction,
	encodePasskeyWalletScopedBatchExecuteAction,
	encodePasskeyWalletPermissionPolicy,
	decodePasskeyWalletPermissionPolicy,
	decodePasskeyWalletPermissionState,
	decodePasskeyWalletNativePermissionState,
	type PasskeyWalletNativePermissionState,
	decodePasskeyWalletPermissionControl,
	derivePasskeyWalletPermissionAddresses,
	isPasskeyWalletPermissionExecutable,
	encodePasskeyWalletEnrollScopedSignerAction,
	encodePasskeyWalletRevokeScopedSignersAction,
	encodePasskeyWalletCloseInactivePoliciesAction,
	encodePasskeyWalletRevokeAllScopedAction,
	createPasskeyWalletInlineEnrollScopedSignerInstruction,
	createPasskeyWalletInlineRevokeScopedSignersInstruction,
	createPasskeyWalletInlineCloseInactivePoliciesInstruction,
	createPasskeyWalletInlineRevokeAllScopedInstruction,
	createPasskeyWalletInlineScopedExecuteInstruction,
	createPasskeyWalletInlineScopedBatchExecuteInstruction,
	type PasskeyWalletPermissionPolicy,
	type PasskeyWalletPermissionPolicyV3,
	assertPasskeyWalletPermissionPolicyV3,
	type PasskeyWalletPermissionState,
} from "./passkey-wallet/permissions";

import {
	importExecutionInstructions,
	snapshotExecutionInstructions,
	snapshotUnsignedTransaction,
} from "./passkey-wallet/transaction-import";

import { prepareSoftwareApproval } from "./passkey-wallet/software-approval";
import {
	createRecoveryCoordinator,
	PasskeyWalletAuthorizationRecoveryError,
	PasskeyWalletAuthorizationConfirmedError,
	type PasskeyWalletRecovery,
} from "./passkey-wallet/recovery";
import type { PasskeyWalletRecoveryOptions } from "./passkey-wallet/recovery-store";
export {
	PasskeyWalletAuthorizationRecoveryError,
	PasskeyWalletAuthorizationConfirmedError,
} from "./passkey-wallet/recovery";
export type { PasskeyWalletRecovery } from "./passkey-wallet/recovery";
export {
	createPasskeyWalletRecoveryStore,
	browserPasskeyWalletRecoveryLock,
} from "./passkey-wallet/recovery-store";
export type {
	PasskeyWalletRecoveryOptions,
	PasskeyWalletRecoveryStore,
	PasskeyWalletRecoveryRecord,
	PasskeyWalletRecoveryLock,
} from "./passkey-wallet/recovery-store";

const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const SYSVAR_OWNER = new PublicKey("Sysvar1111111111111111111111111111111111111");
const mutations = new Set<string>();
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** A remote signer that only adds its fee-payer signature to a v1 transaction and never submits.
 * Preserve the exact message config and all existing signatures within 4096 bytes.
 * This address also pays wallet account rent. Its policy must allow these rent debits.
 */
export interface PasskeyWalletSponsor {
	readonly address: string;
	signTransaction(transaction: Uint8Array, signal?: AbortSignal): Promise<Uint8Array>;
}
/** External native wallet signer. Add the enrolled address's signature without changing
 * the v1 transaction message or any existing signature. Never submit from this callback.
 */
export interface PasskeyWalletNativeAuthoritySigner {
	readonly address: string;
	signTransaction(transaction: Uint8Array, signal?: AbortSignal): Promise<Uint8Array>;
}
export type PasskeyWalletClientOptions = PasskeyWalletClientBaseOptions &
	(
		| {
				/** Development software signer using standard SHAKE ML-DSA-44 with empty
				 * context or standard SHAKE Falcon-512. This path synthesizes UP/UV and client JSON. It does
				 * not establish authenticator user presence or user verification.
				 */
				signAssertion: (message: Uint8Array, signal?: AbortSignal) => Promise<Uint8Array>;
				requestAssertion?: never;
		  }
		| {
				/** Request a native assertion from the registered credential.
				 * Return its original authenticator data, client JSON and signature.
				 * The encoder checks the exact challenge and WebAuthn policy before upload;
				 * the program verifies the signature against the configured wallet key.
				 */
				requestAssertion: (input: {
					algorithm?: PasskeyWalletAlgorithm;
					challenge: Uint8Array;
					rpId: string;
					origin: string;
					signal?: AbortSignal;
				}) => Promise<PasskeyWalletAssertion>;
				signAssertion?: never;
		  }
	) &
	(
		| { payer: Keypair; sponsorship?: never; sponsor?: never }
		| { payer?: never; sponsorship: PasskeyWalletSponsorshipOptions; sponsor?: never }
		| { payer?: never; sponsorship?: never; sponsor: PasskeyWalletSponsor }
	);
interface PasskeyWalletClientBaseOptions {
	/** Durable custody for software Winternitz approvals. Defaults lazily
	 * to strict IndexedDB + Web Locks; no memory fallback. Node hosts must inject both.
	 * Storage retains signed authorizations: keep it private, durable and rollback-free.
	 */
	recovery?: PasskeyWalletRecoveryOptions;

	/** Every transaction uses v1 with explicit resource limits and a 4096-byte wire limit. */
	transactionVersion?: 1;
	/** ES256, custom Falcon-512 or ML-DSA-44 (default). ES256 requires requestAssertion. */
	algorithm?: PasskeyWalletAlgorithm;
	rpcUrl: string;
	programAddress: string;
	/** Configured deployment hash retained in authorization data; never queried from RPC. */
	genesisHash: string;
	/** Existing state-account address or a stable keypair for allocation.
	 * A PublicKey can load and operate an existing wallet but cannot initialize one.
	 */
	wallet: Keypair | PublicKey;
	domain: Uint8Array;
	rpId: string;
	origin?: string;
	/** Immutable ordered origin allowlist for a wallet shared across RP subdomains.
	 * When supplied, origin must be a member; its first entry is the default assertion origin.
	 */
	allowedOrigins?: readonly string[];
	/** Raw 1,312-byte ML-DSA-44, 897-byte Falcon-512 or compressed SEC1 33-byte ES256 key.
	 * Falcon requires a verified custom signer and has no browser enrollment contract.
	 * Initialization commits this key but does not prove
	 * possession; the host must bind registration to its account before initialization.
	 */
	publicKey: Uint8Array;
	/** Persist the action intent durably before resolving. Rejection prevents broadcast.
	 */
	beforeTransactionSubmit?: (input: PasskeyWalletTransactionIntent) => Promise<void>;
	/** Revalidate host identity after chain preflight and directly before broadcast.
	 * The durable submit hook runs first. Rejection retains its signed intent.
	 */
	beforeTransactionBroadcast?: (input: PasskeyWalletTransactionIntent) => Promise<void>;
	/** Revalidate durable custody directly before every RPC send, including initialization. Rejection prevents broadcast. Action-specific hooks run first.
	 */
	beforeTransactionSend?: (input: Omit<PasskeyWalletTransactionIntent, "kind">) => Promise<void>;
}
export interface PasskeyWalletTransactionIntent {
	readonly signature: string;
	/** Minimum terminal commitment. Retain this with the signed bytes for recovery. */
	readonly requiredCommitment: "confirmed" | "finalized";
	readonly kind:
		| "transfer"
		| "activate"
		| "execute"
		| "prepareSigner"
		| "activateSigner"
		| "revokeSigner"
		| "enrollScopedSigner"
		| "revokeScopedSigners"
		| "revokeAllScoped"
		| "closeInactivePolicies"
		| "createSubaccount"
		| "setSubaccountEnabled"
		| "executeSubaccount";
	readonly lastValidBlockHeight: bigint;
	/** Exact signed wire bytes. Persist these with the intent before broadcasting. */
	readonly transaction: Uint8Array;
}
export interface PasskeyWalletExecutionOptions {
	/** Must equal this client's derived vault address. Instruction data must already use this authority. */
	authority: string;
	/** Exact additional Ed25519 signers required by the approved CPI metas, excluding the payer and vault. */
	additionalSigners?: readonly Keypair[];
	signal?: AbortSignal | undefined;
}
/** Select owner approval or proof of an immutable scoped grant. */
export type PasskeyWalletExecutionAuthorization =
	| { kind: "owner" }
	| {
			kind: "grant";
			proof:
				| { kind: "signature"; signer: PasskeyWalletSignerConfiguration }
				| {
						kind: "native";
						signerAddress: string;
						authoritySigner: Keypair | PasskeyWalletNativeAuthoritySigner;
				  };
	  };
export type PasskeyWalletExecuteOptions = PasskeyWalletExecutionOptions & {
	instructions: readonly TransactionInstruction[];
	authorization: PasskeyWalletExecutionAuthorization;
};
export type PasskeyWalletCreateGrantOptions =
	| (PasskeyWalletScopedEnrollmentOptions & {
			kind: "signature";
			credential: PasskeyWalletSignerConfiguration;
	  })
	| (PasskeyWalletNativeEnrollmentOptions & { kind: "native" });
export type PasskeyWalletGrantSnapshot =
	| (PasskeyWalletPermissionSnapshot & { readonly kind: "signature" })
	| (PasskeyWalletNativePermissionSnapshot & { readonly kind: "native" });
export type PasskeyWalletCreatedGrant = PasskeyWalletGrantSnapshot & {
	readonly enrollmentSignature?: string;
	readonly activationSignature?: string;
};
export interface PasskeyWalletClient extends PasskeyWalletSubaccountClient {
	/** Stored recovery summaries; no secret keys or signed wire bytes are returned. */
	listRecoveries(): Promise<readonly PasskeyWalletRecovery[]>;
	getRecovery(id: string): Promise<PasskeyWalletRecovery>;
	/** Read chain outcomes for every retained transaction without resubmitting. */
	reconcileRecovery(id: string): Promise<PasskeyWalletRecovery>;

	/** Resolve authority, verify its proof, enforce permissions, then execute vault CPI.
	 * Grant execution always requires an immutable scoped policy and never falls back to owner approval.
	 */
	execute(input: PasskeyWalletExecuteOptions): Promise<string>;
	/** Create a grant with an explicit V3 policy, including fullExecution when intended. */
	createGrant(input: PasskeyWalletCreateGrantOptions): Promise<PasskeyWalletCreatedGrant>;
	/** Finalized scoped snapshot; absent, unrestricted and closed policies return null. */
	getGrant(input: {
		signerAddress: string;
		signal?: AbortSignal;
	}): Promise<PasskeyWalletGrantSnapshot | null>;
	/** Finalized discovery assumes complete RPC indexing and omits closed policies. */
	listGrants(signal?: AbortSignal): Promise<readonly PasskeyWalletGrantSnapshot[]>;
	revokeGrant(input: { signerAddress: string; signal?: AbortSignal }): Promise<string | undefined>;
	/** Root approval atomically enrolls an active runtime signer with immutable scoped policy. */
	enrollNativeAuthority(
		input: PasskeyWalletNativeEnrollmentOptions,
	): Promise<PasskeyWalletNativePermissionSnapshot & { readonly signature?: string }>;
	/** Native enrollment needs no credential, PRF material or separate possession activation. */
	createNativePermissionGrant(
		input: PasskeyWalletNativeEnrollmentOptions,
	): Promise<PasskeyWalletNativePermissionSnapshot & { readonly enrollmentSignature?: string }>;
	getNativePermissionGrant(input: {
		signerAddress: string;
		signal?: AbortSignal;
	}): Promise<PasskeyWalletNativePermissionSnapshot | null>;
	listNativePermissionGrants(
		signal?: AbortSignal,
	): Promise<readonly PasskeyWalletNativePermissionSnapshot[]>;
	/** Assess current finalized authority without signing, simulating or submitting.
	 * This advisory result does not reserve budgets or guarantee execution success.
	 */
	preflight(input: PasskeyWalletPreflightOptions): Promise<PasskeyWalletPreflightAssessment>;
	/** Atomic root kind 18 enrollment. Returns pending authority; activateSigner proves possession. */
	enrollScopedSigner(
		input: PasskeyWalletScopedEnrollmentOptions,
	): Promise<PasskeyWalletPermissionSnapshot & { readonly signature?: string }>;
	/** Enroll atomically with kind 18 then activate with the selected key using kind 14.
	 * A cancelled activation leaves a scoped pending record that this exact call can resume.
	 */
	createPermissionGrant(
		input: PasskeyWalletScopedEnrollmentOptions & { credential: PasskeyWalletSignerConfiguration },
	): Promise<
		PasskeyWalletPermissionSnapshot & {
			readonly enrollmentSignature?: string;
			readonly activationSignature?: string;
		}
	>;
	/** Finalized, same-bank wallet, signer, policy, control and Clock validation.
	 * Null means absent, unrestricted or a closed policy. Signer tombstones remain discoverable.
	 */
	getPermissionGrant(input: {
		signerAddress: string;
		signal?: AbortSignal;
	}): Promise<PasskeyWalletPermissionSnapshot | null>;
	/** Finalized discovery assumes complete RPC indexing and omits closed policies. */
	listPermissionGrants(signal?: AbortSignal): Promise<readonly PasskeyWalletPermissionSnapshot[]>;
	revokeScopedSigners(input: {
		signerAddresses: readonly string[];
		signal?: AbortSignal;
	}): Promise<string | undefined>;
	revokeAllScoped(signal?: AbortSignal): Promise<string>;
	closeInactivePolicies(input: {
		signerAddresses: readonly string[];
		refundAddress?: string;
		signal?: AbortSignal;
	}): Promise<string | undefined>;
	/** Uses only the selected new key to prove possession. Active is idempotent. */
	activateSigner(
		input: PasskeyWalletSignerConfiguration & { signal?: AbortSignal },
	): Promise<string | undefined>;
	/** Permanently revoke a record with root approval. Revoked is idempotent. */
	revokeSigner(input: { signerAddress: string; signal?: AbortSignal }): Promise<string | undefined>;
	getSigner(input: {
		signerAddress: string;
		signal?: AbortSignal;
	}): Promise<PasskeyWalletSignerSnapshot | null>;
	/** Discover records including prepared and revoked tombstones from the pinned RPC.
	 * RPC completeness is assumed. Each returned record is checked against this wallet.
	 */
	listSigners(signal?: AbortSignal): Promise<readonly PasskeyWalletSignerSnapshot[]>;
	/** Extract unsigned legacy/v0/v1 instructions and approve a fresh wallet wrapper. */
	executeTransaction(
		input: PasskeyWalletExecutionOptions & { transaction: VersionedTransaction },
	): Promise<string>;
	/** System-owned vault holding wallet assets. */
	readonly vaultAddress: string;
	/** Program-owned wallet state containing the immutable root and nonce. */
	readonly walletStateAddress: string;
	readonly programAddress: string;
	/** Validate an existing wallet or allocate a missing account with the configured Keypair. */
	initialize(signal?: AbortSignal): Promise<void>;
	/** Request a root assertion before creating a missing wallet, then confirm tag 9 activation.
	 * A missing wallet requires its Keypair. An already activated wallet returns undefined.
	 */
	activate(signal?: AbortSignal): Promise<string | undefined>;
	getBalance(): Promise<bigint>;
	/** Validated wallet and Clock read from the same confirmed bank. Requires initialization. */
	getWalletState(signal?: AbortSignal): Promise<PasskeyWalletStateSnapshot>;
	/** Reads an outcome without resubmitting. Expired/absent classification assumes
	 * the pinned RPC supplies complete transaction history. Only a terminal result
	 * for the exact blocked signature clears this client's uncertainty.
	 */
	reconcileTransaction(input: {
		signature: string;
		lastValidBlockHeight: bigint;
		/** Missing recovery metadata conservatively requires finalized status. */
		requiredCommitment?: "confirmed" | "finalized";
		signal?: AbortSignal | undefined;
	}): Promise<"pending" | "confirmed" | "failed">;
	/** Requests one SOL for the vault. The sponsor must separately hold rent and fees. */
	requestAirdrop(): Promise<string>;
	sendSol(input: {
		recipient: string;
		amount: string;
		signal?: AbortSignal | undefined;
	}): Promise<string>;
}
export interface PasskeyWalletPreflightOptions extends PasskeyWalletExecutionOptions {
	readonly instructions: readonly TransactionInstruction[];
	readonly signer?: Pick<
		PasskeyWalletSignerConfiguration,
		"signerAddress" | "algorithm" | "publicKey"
	>;
}
export type PasskeyWalletPreflightDenialReason =
	| "PERMISSION_INACTIVE"
	| "POLICY_MISSING"
	| "PROGRAM_NOT_ALLOWED"
	| "TRANSFER_NOT_ALLOWED"
	| "NATIVE_BUDGET_EXCEEDED"
	| "TOKEN_BUDGET_EXCEEDED"
	| "INVALID_INSTRUCTIONS"
	| "SIGNER_MISMATCH";
export interface PasskeyWalletPreflightAssessment {
	readonly allowed: boolean;
	readonly reason?: PasskeyWalletPreflightDenialReason;
	readonly message?: string;
	readonly permission: PasskeyWalletPermissionSnapshot | null;
	readonly observedSlot: bigint;
	readonly chainTime: bigint;
}
export interface PasskeyWalletSignerSnapshot extends PasskeyWalletSignerState {
	readonly signerAddress: string;
}
export interface PasskeyWalletScopedEnrollmentOptions {
	signer: Keypair;
	algorithm: PasskeyWalletAlgorithm;
	publicKey: Uint8Array;
	policy: PasskeyWalletPermissionPolicyV3;
	signal?: AbortSignal;
}
export interface PasskeyWalletPermissionSnapshot {
	readonly signer: PasskeyWalletSignerSnapshot;
	readonly permission: PasskeyWalletPermissionState;
	readonly policyAddress: string;
	readonly controlAddress: string;
	readonly controlEpoch: bigint;
	readonly chainTime: bigint;
	readonly observedSlot: bigint;
	readonly walletNonce: bigint;
	/** Active signer, epoch, time and common counters permit an execution attempt.
	 * Each call must also satisfy its mode rules and remaining asset budgets.
	 */
	readonly executable: boolean;
}
export interface PasskeyWalletNativeEnrollmentOptions {
	signer: Keypair;
	authorityAddress: string;
	policy: PasskeyWalletPermissionPolicyV3;
	signal?: AbortSignal;
}
export interface PasskeyWalletNativePermissionSnapshot extends Omit<
	PasskeyWalletPermissionSnapshot,
	"signer" | "permission"
> {
	readonly signer: PasskeyWalletNativeAuthorityState & { readonly signerAddress: string };
	readonly permission: PasskeyWalletNativePermissionState;
}
/** Explicit credential selection. Callbacks receive the parent's RP and origin policy.
 * Software grant signing supports all four algorithms, including PRF-protected ES256.
 * Software signing synthesizes WebAuthn fields and does not establish authenticator UP/UV.
 */
export type PasskeyWalletSignerConfiguration = {
	/** Explicitly retry a retained software Winternitz authorization with the same operation
	 * input. Keeps the original nonce/expiry and refuses a changed intent or unresolved send.
	 */
	authorizationRecoveryId?: string;

	signerAddress: string;
	algorithm: PasskeyWalletAlgorithm;
	publicKey: Uint8Array;
} & (
	| {
			requestAssertion: NonNullable<PasskeyWalletClientOptions["requestAssertion"]>;
			signAssertion?: never;
	  }
	| {
			signAssertion: NonNullable<PasskeyWalletClientOptions["signAssertion"]>;
			requestAssertion?: never;
	  }
);
export interface PasskeyWalletStateSnapshot {
	readonly programAddress: string;
	readonly walletStateAddress: string;
	readonly genesisHash: string;
	readonly observedSlot: bigint;
	readonly nonce: bigint;
	readonly chainTime: bigint;
	readonly state: PasskeyWalletState;
}
/** A submitted transaction must be reconciled by signature before trying again. */
export class PasskeyWalletTransactionError extends Error {
	get lastValidBlockHeight(): bigint | undefined {
		return this.recovery?.lastValidBlockHeight;
	}
	get requiredCommitment(): "confirmed" | "finalized" | undefined {
		return this.recovery?.requiredCommitment;
	}
	constructor(
		message: string,
		readonly signature: string,
		readonly outcome: "unknown" | "failed" | "confirmed",
		cause?: unknown,
		readonly recovery?: {
			readonly lastValidBlockHeight: bigint;
			readonly requiredCommitment: "confirmed" | "finalized";
		},
	) {
		super(
			`${message}. Transaction ${signature}${outcome === "unknown" ? " may still complete; check this signature before sending again" : ` is ${outcome}`}.`,
			{ cause },
		);
		this.name = "PasskeyWalletTransactionError";
	}
}

class PreflightDenial extends Error {
	constructor(
		readonly reason: PasskeyWalletPreflightDenialReason,
		message: string,
	) {
		super(message);
	}
}

function signerConfiguration(input: PasskeyWalletSignerConfiguration) {
	if (input.algorithm === undefined) throw new TypeError("Signer algorithm is required");
	const selectedAdapter = getPasskeyWalletAlgorithmAdapter(input.algorithm);
	const selectedPublicKey = selectedAdapter.validatePublicKey(input.publicKey);
	const address = new PublicKey(input.signerAddress);
	const { requestAssertion: request, signAssertion: sign } = input;
	if (
		input.authorizationRecoveryId !== undefined &&
		(typeof input.authorizationRecoveryId !== "string" ||
			!input.authorizationRecoveryId ||
			input.algorithm !== PasskeyWalletAlgorithm.Winternitz ||
			!sign)
	)
		throw new TypeError(
			"Authorization recovery requires a software Winternitz signer and recovery ID",
		);
	if (
		(request === undefined) === (sign === undefined) ||
		(request !== undefined && typeof request !== "function") ||
		(sign !== undefined && typeof sign !== "function")
	)
		throw new TypeError("Provide exactly one signer assertion callback");
	// Additional grant keys can use software ES256 protected by a separate passkey PRF.
	// Root ES256 configuration still requires an original native assertion.
	return {
		adapter: selectedAdapter,
		publicKey: selectedPublicKey,
		address,
		requestAssertion: request,
		signAssertion: sign,
		authorizationRecoveryId: input.authorizationRecoveryId,
	};
}

function exactSigner(
	record: PasskeyWalletSignerSnapshot | null,
	selected: {
		adapter: ReturnType<typeof getPasskeyWalletAlgorithmAdapter>;
		publicKey: Uint8Array;
	},
	status?: "pending" | "active",
) {
	if (!record) throw new Error("Signer record does not exist");
	if (record.algorithm !== selected.adapter.algorithm)
		throw new Error("Signer algorithm does not match the selected key");
	validatePasskeyWalletSignerPublicKey(record, selected.publicKey);
	if (record.status === "revoked")
		throw new Error("Signer record is permanently revoked; enroll a new address");
	if (status && record.status !== status) throw new Error(`Signer record must be ${status}`);
	return record;
}

function sortedPermissionSigners(values: readonly string[]) {
	const addresses = values
		.map((value) => new PublicKey(value))
		.toSorted((a, b) => {
			const left = a.toBytes(),
				right = b.toBytes();
			for (let i = 0; i < 32; i++) if (left[i] !== right[i]) return left[i]! - right[i]!;
			return 0;
		});
	encodePasskeyWalletRevokeScopedSignersAction({
		signerAddresses: addresses.map((value) => value.toBytes()),
	});
	return addresses;
}
function sameAuthorityIdentity(
	left: PasskeyWalletSignerSnapshot | PasskeyWalletNativePermissionSnapshot["signer"],
	right: PasskeyWalletSignerSnapshot | PasskeyWalletNativePermissionSnapshot["signer"],
): boolean {
	if ("authority" in left || "authority" in right)
		return (
			"authority" in left &&
			"authority" in right &&
			equal(left.authorityAddress, right.authorityAddress) &&
			equal(left.policyAddress, right.policyAddress)
		);
	return left.algorithm === right.algorithm && equal(left.keyIdentity, right.keyIdentity);
}
function permanentlyInactive(
	snapshot: PasskeyWalletPermissionSnapshot | PasskeyWalletNativePermissionSnapshot,
) {
	return (
		snapshot.signer.status === "revoked" ||
		snapshot.permission.status === "revoked" ||
		snapshot.permission.enrollmentEpoch < snapshot.controlEpoch ||
		snapshot.chainTime >= snapshot.permission.policy.validUntil
	);
}

/** Creates a client with exactly one native assertion callback or development signer.
 * Native assertions retain their original signed fields. The software signer uses
 * synthetic WebAuthn fields. The caller owns registration verification, credential
 * selection and persistence of the sponsor and wallet address. Keep the wallet
 * keypair when this client needs to allocate a missing state account.
 */
export async function createPasskeyWalletClient(
	options: PasskeyWalletClientOptions,
): Promise<PasskeyWalletClient> {
	// Capture configuration and owned byte copies before any asynchronous work.
	const {
		programAddress,
		rpcUrl,
		genesisHash,
		wallet,
		rpId,
		origin: configuredOrigin,
		payer,
		signAssertion: signer,
		requestAssertion,
		beforeTransactionSubmit,
		beforeTransactionBroadcast,
		beforeTransactionSend,
	} = options;
	const recoveryOptions = options.recovery ? { ...options.recovery } : undefined;
	if (options.transactionVersion !== undefined && options.transactionVersion !== 1)
		throw new TypeError("Only transaction version 1 is supported");
	const adapter = getPasskeyWalletAlgorithmAdapter(options.algorithm);
	if (adapter.delegateOnly)
		throw new TypeError("Winternitz is delegate-only and cannot initialize a wallet root");
	const initializationSigner = wallet instanceof PublicKey ? undefined : wallet;
	const walletAddress = wallet instanceof PublicKey ? wallet : wallet.publicKey;
	const algorithm = adapter.algorithm;
	if (
		(signer === undefined) === (requestAssertion === undefined) ||
		(signer !== undefined && typeof signer !== "function") ||
		(requestAssertion !== undefined && typeof requestAssertion !== "function")
	)
		throw new TypeError("Provide exactly one signAssertion or requestAssertion callback");
	if (adapter.softwareSignerError && signer !== undefined)
		throw new TypeError(adapter.softwareSignerError);
	const program = new PublicKey(programAddress);
	const domain = bytes(options.domain, 32, "domain");
	const publicKey = adapter.validatePublicKey(options.publicKey);
	const allowedOrigins =
		options.allowedOrigins === undefined ? undefined : [...options.allowedOrigins];
	const origin = configuredOrigin ?? allowedOrigins?.[0] ?? "";
	if (!origin) throw new TypeError("Provide an allowed origin");
	const origins = allowedOrigins ?? [origin];
	if (!origins.includes(origin)) throw new TypeError("Origin must be in allowedOrigins");
	const configuredSponsor = options.sponsor;
	const suppliedSponsor = configuredSponsor
		? {
				address: configuredSponsor.address,
				signTransaction: configuredSponsor.signTransaction.bind(configuredSponsor),
			}
		: undefined;
	const sponsorship = options.sponsorship ? { ...options.sponsorship } : undefined;
	if ([payer, sponsorship, suppliedSponsor].filter((value) => value !== undefined).length !== 1)
		throw new TypeError("Provide exactly one payer, sponsorship or sponsor");
	if (!genesisHash || !rpId) throw new TypeError("Genesis hash and RP ID are required");
	const sponsor = sponsorship
		? await (
				await import("./passkey-wallet-sponsorship")
			).createPasskeyWalletSponsorship(sponsorship)
		: suppliedSponsor;
	const payerAddress = payer?.publicKey ?? new PublicKey(sponsor!.address);
	const sponsorSign = sponsor?.signTransaction.bind(sponsor);
	const rpIdHash = await sha256(new TextEncoder().encode(rpId));
	const initialization = adapter.encodeInitialization({
		domain,
		rpIdHash,
		origins,
		publicKey,
	});
	const rootIdentity = adapter.rootIdentityFromPublicKey(publicKey);
	const accountSize = adapter.accountSize;
	const [vault, bump] = await PublicKey.findProgramAddress(
		[...getPasskeyWalletVaultSeeds(walletAddress.toBytes())],
		program,
	);
	const connection = new Connection(validatePasskeyWalletEndpoint(rpcUrl), {
		commitment: "confirmed",
		disableRetryOnRateLimit: true,
		fetch: Object.assign(
			(url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
				fetch(url, {
					...init,
					signal: init?.signal
						? AbortSignal.any([init.signal, AbortSignal.timeout(15_000)])
						: AbortSignal.timeout(15_000),
				}),
			fetch,
		),
	});
	let uncertain: string | undefined;
	let submittedTransaction:
		| {
				signature: string;
				lastValidBlockHeight: bigint;
				requiredCommitment: "confirmed" | "finalized";
		  }
		| undefined;
	let unknownAirdrop = false;
	let minContextSlot = 0n;
	const lockName = `vegakey-passkey-wallet:${genesisHash}:${program.toBase58()}:${walletAddress.toBase58()}`;
	const recovery = createRecoveryCoordinator({
		scope: JSON.stringify([
			genesisHash,
			program.toBase58(),
			walletAddress.toBase58(),
			payerAddress.toBase58(),
		]),
		options: recoveryOptions,
		reconcile: async (intent) => {
			if (intent.signature !== null)
				return client.reconcileTransaction({ ...intent, signature: intent.signature });
			// A crash during remote signing may leave no payer signature to query. Keep
			// every potential consumer alive until its blockhash has irreversibly expired.
			// Height and slot must describe one bank; separate requests could reach
			// different RPC backends and incorrectly accept a stale absent account.
			const bank = await finalizedRpc(() =>
				connection.getEpochInfo({ commitment: "finalized", minContextSlot }),
			);
			if (
				typeof bank.blockHeight !== "bigint" ||
				bank.blockHeight < 0n ||
				typeof bank.absoluteSlot !== "bigint" ||
				bank.absoluteSlot < minContextSlot
			)
				throw new Error("RPC returned an invalid finalized expiry bank");
			if (bank.blockHeight <= intent.lastValidBlockHeight) return "pending";
			minContextSlot = bank.absoluteSlot;
			return "expired";
		},
	});
	/** Confirmed writes can lead the finalized bank. Retry only that explicit
	 * RPC lag error, preserving the commitment and slot floor on every read.
	 */
	async function finalizedRpc<T>(request: () => Promise<T>, signal?: AbortSignal): Promise<T> {
		const deadline = Date.now() + 60_000;
		while (true) {
			try {
				aborted(signal);
				return await request();
			} catch (error) {
				aborted(signal);
				if (
					!(error instanceof SolanaJSONRPCError && error.code === -32016) &&
					!isSolanaError(error, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED)
				)
					throw error;
				if (Date.now() >= deadline)
					throw new Error("Finalized RPC context did not reach the required slot before timeout", {
						cause: error,
					});
			}
			await new Promise<void>((resolve, reject) => {
				const cancel = () => {
					clearTimeout(timer);
					signal?.removeEventListener("abort", cancel);
					reject(new DOMException("Wallet operation cancelled", "AbortError"));
				};
				const timer = setTimeout(() => {
					signal?.removeEventListener("abort", cancel);
					resolve();
				}, 250);
				signal?.addEventListener("abort", cancel, { once: true });
				if (signal?.aborted) cancel();
			});
		}
	}
	async function deployment(signal?: AbortSignal): Promise<void> {
		aborted(signal);
		const account = await connection.getAccountInfo(program, {
			commitment: "confirmed",
			minContextSlot,
		});
		if (!account?.executable || !account.owner.equals(LOADER))
			throw new Error("Wallet program must be executable and owned by the upgradeable loader");
	}
	async function state(signal?: AbortSignal): Promise<PasskeyWalletState | null> {
		aborted(signal);
		const account = await connection.getAccountInfo(walletAddress, {
			commitment: "confirmed",
			minContextSlot,
		});
		return validateState(account);
	}
	function validateState(
		account: { owner: PublicKey; executable: boolean; data: Uint8Array } | null,
	): PasskeyWalletState | null {
		if (!account) return null;
		if (!account.owner.equals(program) || account.executable)
			throw new Error("Wallet state has the wrong owner or executable flag");
		const decoded = decodePasskeyWalletState(account.data);
		if (
			decoded.busy ||
			decoded.algorithm !== algorithm ||
			decoded.vaultBump !== bump ||
			!equal(decoded.domain, domain) ||
			!equal(decoded.rpIdHash, rpIdHash) ||
			decoded.origins.length !== origins.length ||
			decoded.origins.some((value, index) => value !== origins[index]) ||
			!equal(decoded.rootIdentity, rootIdentity)
		)
			throw new Error("Wallet state does not match the configured key or WebAuthn policy");
		return decoded;
	}
	async function confirm(signature: string, finalized = false): Promise<"confirmed" | "finalized"> {
		const deadline = Date.now() + 60_000;
		while (Date.now() < deadline) {
			let response: Awaited<ReturnType<Connection["getSignatureStatuses"]>>;
			try {
				response = await connection.getSignatureStatuses([signature], {
					searchTransactionHistory: true,
				});
			} catch (cause) {
				throw new PasskeyWalletTransactionError(
					"Could not read confirmation",
					signature,
					"unknown",
					cause,
				);
			}
			const status = response.value[0];
			if (
				(!finalized && status?.confirmationStatus === "confirmed") ||
				status?.confirmationStatus === "finalized"
			) {
				if (status.err != null)
					throw new PasskeyWalletTransactionError(
						`Execution failed: ${JSON.stringify(status.err)}`,
						signature,
						"failed",
					);
				minContextSlot =
					BigInt(status.slot) > minContextSlot ? BigInt(status.slot) : minContextSlot;
				return status.confirmationStatus;
			}
			await new Promise<void>((resolve) => setTimeout(resolve, 500));
		}
		throw new PasskeyWalletTransactionError("Confirmation timed out", signature, "unknown");
	}
	function prepareTransaction(
		instructions: TransactionInstruction[],
		blockhash: TransactionMessage["recentBlockhash"],
	): VersionedTransaction {
		const prepared = new TransactionMessage({
			payerKey: payerAddress,
			recentBlockhash: blockhash,
			// v1 resource limits live in message config. Removing budget instructions
			// preserves the immediately preceding ES256 verifier/root relationship.
			instructions: instructions.filter(
				(value) => !value.programId.equals(ComputeBudgetProgram.programId),
			),
		});
		const transaction = new VersionedTransaction(
			prepared.compileToV1Message({
				computeUnitLimit: 1_400_000,
				loadedAccountsDataSizeLimit: 64 * 1024 * 1024,
				priorityFeeLamports: 0n,
			}),
		);
		const limit = 4096;
		// Check before signing or asking a sponsor. Never trim proof fields to fit.
		const unsignedLength = transaction.serialize().length;
		if (unsignedLength > limit)
			throw new Error(
				`Transaction exceeds Solana's ${limit}-byte limit (${unsignedLength}); reduce the action or client JSON size`,
			);
		return transaction;
	}
	async function submit(
		instructions: TransactionInstruction[],
		signers: Keypair[],
		signal?: AbortSignal,
		kind?: PasskeyWalletTransactionIntent["kind"],
		beforeBroadcast?: () => Promise<void>,
		finalized = false,
		nativeAuthoritySign?: PasskeyWalletNativeAuthoritySigner["signTransaction"],
	): Promise<string> {
		aborted(signal);
		const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash({
			commitment: "confirmed",
			minContextSlot,
		});
		const attemptId = crypto.randomUUID();
		const requiredCommitment = finalized ? "finalized" : "confirmed";
		let transaction = prepareTransaction(instructions, blockhash);
		await transaction.sign([
			...new Map(
				[...(payer ? [payer] : []), ...signers].map((key) => [key.publicKey.toBase58(), key]),
			).values(),
		]);
		let wire = transaction.serialize();
		const message = transaction.message.serialize();
		if (nativeAuthoritySign || sponsorSign)
			await recovery.beforeDisclosure(
				{
					lastValidBlockHeight,
					requiredCommitment,
					transaction: wire.slice(),
				},
				attemptId,
			);
		// Each remote signer must retain signatures added by earlier signers.
		for (const [label, sign] of [
			["Native authority", nativeAuthoritySign],
			["Sponsor", sponsorSign],
		] as const) {
			if (!sign) continue;
			const retained = transaction.signatures.map((signature) => signature.slice());
			aborted(signal);
			const result = await sign(wire.slice(), signal);
			aborted(signal);
			try {
				if (!(result instanceof Uint8Array) || result.length !== wire.length)
					throw new Error("Unexpected transaction length");
				// Own the returned bytes before asynchronous signature verification.
				const signed = Uint8Array.from(result);
				transaction = VersionedTransaction.deserialize(signed);
				if (transaction.version !== 1)
					throw new Error(`${label} must return transaction version 1`);
				wire = transaction.serialize();
				if (!equal(wire, signed) || !equal(message, transaction.message.serialize()))
					throw new Error("Transaction message changed");
				if (transaction.signatures.length !== retained.length)
					throw new Error("Unexpected signature count");
				for (const [index, signature] of retained.entries()) {
					if (
						signature.some((byte) => byte !== 0) &&
						!equal(signature, transaction.signatures[index]!)
					)
						throw new Error("Existing signature changed");
				}
			} catch (cause) {
				throw new Error(
					`${label} must return the unchanged transaction and retain existing signatures`,
					{ cause },
				);
			}
		}
		const count = transaction.message.header.numRequiredSignatures;
		if (count === 0 || transaction.signatures.length !== count)
			throw new Error("Transaction has an unexpected signature count");
		const valid = await Promise.all(
			transaction.signatures.map((signature, index) =>
				signature.length === 64 && signature.some((byte) => byte !== 0)
					? transaction.message.staticAccountKeys[index]!.verifySignature(signature, message)
					: false,
			),
		);
		if (valid.some((value) => !value))
			throw new Error("Transaction contains missing or invalid signatures");
		aborted(signal);
		const simulation = await connection.simulateTransaction(transaction, {
			sigVerify: true,
			commitment: "confirmed",
			minContextSlot,
		});
		if (simulation.value.err)
			throw new Error(
				`Wallet simulation failed: ${JSON.stringify(simulation.value.err, (_key, value) => (typeof value === "bigint" ? value.toString() : value))} ${simulation.value.logs?.join("\n") ?? ""}`,
			);
		const signature = base58(transaction.signatures[0]!);
		await recovery.beforeSubmit(
			{ signature, lastValidBlockHeight, requiredCommitment, transaction: wire.slice() },
			attemptId,
		);
		if (kind && beforeTransactionSubmit) {
			aborted(signal);
			await beforeTransactionSubmit(
				Object.freeze({
					signature,
					kind,
					lastValidBlockHeight,
					requiredCommitment,
					transaction: wire.slice(),
				}),
			);
		}
		if (beforeBroadcast) await beforeBroadcast();
		aborted(signal);
		if (kind && beforeTransactionBroadcast) {
			await beforeTransactionBroadcast(
				Object.freeze({
					signature,
					kind,
					lastValidBlockHeight,
					requiredCommitment,
					transaction: wire.slice(),
				}),
			);
			aborted(signal);
		}
		if (beforeTransactionSend) {
			await beforeTransactionSend(
				Object.freeze({
					signature,
					lastValidBlockHeight,
					requiredCommitment,
					transaction: wire.slice(),
				}),
			);
			aborted(signal);
		}
		submittedTransaction = { signature, lastValidBlockHeight, requiredCommitment };
		let returned: string;
		try {
			returned = await connection.sendRawTransaction(wire, {
				skipPreflight: false,
				preflightCommitment: "confirmed",
				maxRetries: 0n,
				minContextSlot,
			});
		} catch (cause) {
			throw new PasskeyWalletTransactionError(
				"Submission did not return a result",
				signature,
				"unknown",
				cause,
				{ lastValidBlockHeight, requiredCommitment },
			);
		}
		if (returned !== signature)
			throw new PasskeyWalletTransactionError(
				"RPC returned an unexpected signature",
				signature,
				"unknown",
				undefined,
				{ lastValidBlockHeight, requiredCommitment },
			);
		// Submission cannot be cancelled. Always resolve its outcome and retain the signature.
		let observedCommitment: "confirmed" | "finalized";
		try {
			observedCommitment = await confirm(signature, finalized);
		} catch (error) {
			if (error instanceof PasskeyWalletTransactionError)
				throw new PasskeyWalletTransactionError(
					"Transaction confirmation did not complete",
					signature,
					error.outcome,
					error,
					{ lastValidBlockHeight, requiredCommitment },
				);
			throw error;
		}
		await recovery.confirmed(signature, observedCommitment);
		if (submittedTransaction?.signature === signature) submittedTransaction = undefined;
		if (signal?.aborted)
			throw new PasskeyWalletTransactionError(
				"Operation cancelled after submission",
				signature,
				"confirmed",
				undefined,
				{ lastValidBlockHeight, requiredCommitment },
			);
		return signature;
	}
	async function mutate<T>(action: () => Promise<T>, reconciliation = false): Promise<T> {
		if (unknownAirdrop)
			throw new Error(
				"An earlier airdrop request has an unknown outcome; check the vault before requesting again",
			);
		if (uncertain && !reconciliation)
			throw new PasskeyWalletTransactionError(
				"An earlier submission needs reconciliation",
				uncertain,
				"unknown",
				undefined,
				submittedTransaction?.signature === uncertain ? submittedTransaction : undefined,
			);
		if (mutations.has(lockName)) throw new Error("A wallet action is already in progress");
		mutations.add(lockName);
		try {
			const locks = globalThis.navigator?.locks;
			if (locks)
				return await locks.request(lockName, { ifAvailable: true }, (lock) => {
					if (!lock) throw new Error("A wallet action is in progress in another window");
					return action();
				});
			return await action();
		} catch (error) {
			if (error instanceof PasskeyWalletTransactionError && error.outcome === "unknown")
				uncertain = error.signature;
			throw error;
		} finally {
			mutations.delete(lockName);
		}
	}
	function requireInitializationSigner(): Keypair {
		if (!initializationSigner)
			throw new Error("Wallet state is missing; provide its Keypair to initialize the wallet");
		return initializationSigner;
	}
	async function initializeWallet(signal?: AbortSignal): Promise<void> {
		await deployment(signal);
		if (await state(signal)) {
			aborted(signal);
			return;
		}
		const allocationSigner = requireInitializationSigner();
		const initialize = async () => {
			if (await state(signal)) throw new Error("Wallet state appeared during initialization");
			aborted(signal);
			const rent = await connection.getMinimumBalanceForRentExemption(accountSize);
			await submit(
				[
					compute(),
					SystemProgram.createAccount({
						fromPubkey: payerAddress,
						newAccountPubkey: walletAddress,
						lamports: rent,
						space: accountSize,
						programId: program,
					}),
					toInstruction(
						adapter.createInlineInitializeInstruction({
							programAddress: program.toBytes(),
							walletAddress: walletAddress.toBytes(),
							initializationPayload: initialization,
						}),
					),
				],
				[allocationSigner],
				signal,
			);
			if (!(await state(signal))) throw new Error("Confirmed initialization has no wallet state");
		};
		await initialize();
	}
	async function activatedState(signal?: AbortSignal) {
		await deployment(signal);
		const parent = await state(signal);
		aborted(signal);
		if (!parent?.activated) throw new Error("Activate the wallet before managing or using signers");
		return parent;
	}
	async function readAuthorityRecord(
		address: PublicKey,
		parent: PasskeyWalletState,
		signal?: AbortSignal,
	): Promise<PasskeyWalletSignerSnapshot | PasskeyWalletNativePermissionSnapshot["signer"] | null> {
		if (
			address.equals(walletAddress) ||
			address.equals(vault) ||
			address.equals(program) ||
			address.equals(payerAddress)
		)
			throw new TypeError("Signer record must differ from wallet, vault, program and payer");
		aborted(signal);
		const account = await connection.getAccountInfo(address, {
			commitment: "confirmed",
			minContextSlot,
		});
		aborted(signal);
		if (!account) return null;
		if (!account.owner.equals(program) || account.executable)
			throw new Error("Signer record has the wrong owner or executable flag");
		const decoded = (
			account.data[12] === 4
				? decodePasskeyWalletNativeAuthorityState
				: decodePasskeyWalletSignerState
		)(account.data, {
			walletAddress: walletAddress.toBytes(),
			walletState: parent,
		});
		return Object.freeze({ ...decoded, signerAddress: address.toBase58() });
	}

	async function readSigner(
		address: PublicKey,
		parent: PasskeyWalletState,
		signal?: AbortSignal,
	): Promise<PasskeyWalletSignerSnapshot | null> {
		const record = await readAuthorityRecord(address, parent, signal);
		if (record && "authority" in record)
			throw new TypeError("Native authority is not a cryptographic signer");
		return record;
	}
	async function permissionAddresses(address: PublicKey) {
		return derivePasskeyWalletPermissionAddresses({
			programAddress: program.toBytes(),
			walletAddress: walletAddress.toBytes(),
			signerAddress: address.toBytes(),
		});
	}
	function permissionAccount(
		account: { owner: PublicKey; executable: boolean; data: Uint8Array } | null | undefined,
		name: string,
	) {
		if (!account || !account.owner.equals(program) || account.executable)
			throw new Error(`${name} is missing or has the wrong owner or executable flag`);
		return account;
	}
	function permissionClock(
		account: { owner: PublicKey; executable: boolean; data: Uint8Array } | null | undefined,
	) {
		if (
			!account ||
			!account.owner.equals(SYSVAR_OWNER) ||
			account.executable ||
			account.data.length !== 40
		)
			throw new Error("Clock sysvar is missing or invalid");
		const time = new DataView(
			account.data.buffer,
			account.data.byteOffset,
			account.data.byteLength,
		).getBigInt64(32, true);
		if (time < 0n) throw new Error("Clock sysvar has an invalid time");
		return time;
	}
	type PermissionCommitment = "confirmed" | "finalized";
	async function permissionAccounts(
		addresses: PublicKey[],
		signal?: AbortSignal,
		commitment: PermissionCommitment = "finalized",
	) {
		await deployment(signal);
		const request = () =>
			connection.getMultipleAccountsInfoAndContext(addresses, {
				commitment,
				minContextSlot,
			});
		const response =
			commitment === "finalized" ? await finalizedRpc(request, signal) : await request();
		aborted(signal);
		if (response.value.length !== addresses.length || response.context.slot < minContextSlot)
			throw new Error(`RPC returned an invalid or stale ${commitment} permission snapshot`);
		minContextSlot = response.context.slot;
		const parent = validateState(response.value[0] ?? null);
		if (!parent?.activated)
			throw new Error("Activate the wallet before managing or using permissions");
		return { ...response, parent };
	}
	async function readPermissionControl(
		signal?: AbortSignal,
		commitment: PermissionCommitment = "finalized",
	) {
		const pdas = await permissionAddresses(walletAddress);
		const controlAddress = new PublicKey(pdas.controlAddress);
		const response = await permissionAccounts(
			[walletAddress, controlAddress, SYSVAR_CLOCK_PUBKEY],
			signal,
			commitment,
		);
		const control = response.value[1];
		const epoch = control
			? decodePasskeyWalletPermissionControl(
					permissionAccount(control, "Permission control").data,
					{
						walletAddress: walletAddress.toBytes(),
						bump: pdas.controlBump,
					},
				).epoch
			: null;
		return {
			parent: response.parent,
			controlAddress,
			epoch,
			chainTime: permissionClock(response.value[2]),
			observedSlot: response.context.slot,
		};
	}
	async function readPermissionSnapshot(
		address: PublicKey,
		signal?: AbortSignal,
		commitment: PermissionCommitment = "finalized",
	): Promise<PasskeyWalletPermissionSnapshot | PasskeyWalletNativePermissionSnapshot | null> {
		const pdas = await permissionAddresses(address);
		const policyAddress = new PublicKey(pdas.policyAddress),
			controlAddress = new PublicKey(pdas.controlAddress);
		const response = await permissionAccounts(
			[walletAddress, address, policyAddress, controlAddress, SYSVAR_CLOCK_PUBKEY],
			signal,
			commitment,
		);
		const chainTime = permissionClock(response.value[4]);
		const signerAccount = response.value[1];
		if (!signerAccount) {
			if (response.value[2]) throw new Error("Permission policy exists without its signer");
			return null;
		}
		permissionAccount(signerAccount, "Signer record");
		const signerRecord = Object.freeze({
			...(signerAccount.data[12] === 4
				? decodePasskeyWalletNativeAuthorityState
				: decodePasskeyWalletSignerState)(signerAccount.data, {
				walletAddress: walletAddress.toBytes(),
				walletState: response.parent,
			}),
			signerAddress: address.toBase58(),
		});
		if (!signerRecord.policyAddress) {
			if (response.value[2])
				throw new Error("Unrestricted signer has an unexpected permission policy");
			return null;
		}
		if (!equal(signerRecord.policyAddress, pdas.policyAddress))
			throw new Error("Signer has a noncanonical immutable policy pointer");
		const control = permissionAccount(response.value[3], "Permission control");
		const controlEpoch = decodePasskeyWalletPermissionControl(control.data, {
			walletAddress: walletAddress.toBytes(),
			bump: pdas.controlBump,
		}).epoch;
		if (!response.value[2]) return null;
		const permission = await (
			signerAccount.data[12] === 4
				? decodePasskeyWalletNativePermissionState
				: decodePasskeyWalletPermissionState
		)(permissionAccount(response.value[2], "Permission policy").data, {
			programAddress: program.toBytes(),
			walletAddress: walletAddress.toBytes(),
			signerAddress: address.toBytes(),
			policyAddress: pdas.policyAddress,
			controlAddress: pdas.controlAddress,
			signerData: signerAccount.data,
			controlData: control.data,
		});
		return Object.freeze({
			signer: signerRecord,
			permission,
			policyAddress: policyAddress.toBase58(),
			controlAddress: controlAddress.toBase58(),
			controlEpoch,
			chainTime,
			observedSlot: response.context.slot,
			walletNonce: response.parent.nonce,
			executable:
				response.parent.nonce < (1n << 64n) - 1n &&
				isPasskeyWalletPermissionExecutable(permission, {
					signerStatus: signerRecord.status,
					controlEpoch,
					unixTime: chainTime,
				}),
		}) as PasskeyWalletPermissionSnapshot | PasskeyWalletNativePermissionSnapshot;
	}
	async function readPermission(
		address: PublicKey,
		signal?: AbortSignal,
		commitment: PermissionCommitment = "finalized",
	): Promise<PasskeyWalletPermissionSnapshot | null> {
		const snapshot = await readPermissionSnapshot(address, signal, commitment);
		if (snapshot && "authority" in snapshot.signer)
			throw new TypeError("Native authority requires getNativePermissionGrant");
		return snapshot as PasskeyWalletPermissionSnapshot | null;
	}
	async function readNativePermission(
		address: PublicKey,
		signal?: AbortSignal,
	): Promise<PasskeyWalletNativePermissionSnapshot | null> {
		const snapshot = await readPermissionSnapshot(address, signal);
		if (snapshot && !("authority" in snapshot.signer))
			throw new TypeError("Grant authority is not a native Solana signer");
		return snapshot as PasskeyWalletNativePermissionSnapshot | null;
	}
	function permissionAuthorization(
		nonce: bigint,
		kind: 16 | 17 | 18 | 19 | 20 | 21,
		action: Uint8Array,
		time: bigint,
	): PasskeyWalletAuthorization {
		return {
			programAddress: program.toBytes(),
			walletAddress: walletAddress.toBytes(),
			domain,
			nonce,
			expiry: time + 300n,
			kind,
			action,
		};
	}
	function permissionCanExecute(
		snapshot: PasskeyWalletPermissionSnapshot | null,
		selection: Pick<ReturnType<typeof signerConfiguration>, "adapter" | "publicKey">,
		calls: readonly TransactionInstruction[],
	) {
		if (!snapshot)
			throw new PreflightDenial(
				"POLICY_MISSING",
				"Scoped policy is missing or closed; unrestricted execution is unavailable",
			);
		try {
			exactSigner(snapshot.signer, selection);
		} catch (cause) {
			throw new PreflightDenial(
				"SIGNER_MISMATCH",
				cause instanceof Error ? cause.message : "Signer does not match",
			);
		}
		return permissionCalls(snapshot, calls);
	}
	function permissionCalls<
		T extends PasskeyWalletPermissionSnapshot | PasskeyWalletNativePermissionSnapshot,
	>(snapshot: T, calls: readonly TransactionInstruction[]): T {
		if (!snapshot.executable)
			throw new PreflightDenial(
				"PERMISSION_INACTIVE",
				"Scoped permission is inactive, expired, exhausted or has a stale epoch",
			);
		const { policy } = snapshot.permission;
		if (
			policy.mode === "trusted-programs" &&
			calls.some(
				(call) =>
					!policy.rules.some(
						(rule) =>
							equal(rule.program, call.programId.toBytes()) &&
							equal(rule.instructionPrefix, call.data.slice(0, rule.instructionPrefix.length)),
					),
			)
		)
			throw new PreflightDenial(
				"PROGRAM_NOT_ALLOWED",
				"Scoped target or instruction prefix is outside the trusted program policy",
			);
		if (policy.mode === "direct-transfers") {
			let native = 0n;
			const tokens = new Map<number, bigint>();
			for (const call of calls) {
				const data = new DataView(call.data.buffer, call.data.byteOffset, call.data.byteLength);
				if (call.programId.equals(SystemProgram.programId)) {
					if (
						call.data.length !== 12 ||
						data.getUint32(0, true) !== 2 ||
						call.keys.length !== 2 ||
						!call.keys[0]!.pubkey.equals(vault) ||
						!call.keys[0]!.isSigner ||
						!call.keys[0]!.isWritable ||
						call.keys[1]!.isSigner ||
						!call.keys[1]!.isWritable ||
						call.keys[1]!.pubkey.equals(vault)
					)
						throw new PreflightDenial(
							"TRANSFER_NOT_ALLOWED",
							"Direct permissions require canonical native transfers",
						);
					const amount = data.getBigUint64(4, true);
					if (
						amount === 0n ||
						policy.nativeSol.kind === "deny" ||
						(policy.recipients.kind === "owners" &&
							!policy.recipients.addresses.some((owner) =>
								equal(owner, call.keys[1]!.pubkey.toBytes()),
							))
					)
						throw new PreflightDenial(
							"TRANSFER_NOT_ALLOWED",
							"Native transfer is outside the scoped permission",
						);
					native += amount;
				} else {
					const programName = call.programId.toBase58();
					const tokenProgram =
						programName === "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
							? "spl-token"
							: programName === "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
								? "token-2022"
								: null;
					if (
						!tokenProgram ||
						call.data.length !== 10 ||
						call.data[0] !== 12 ||
						call.keys.length !== 4 ||
						!call.keys[3]!.pubkey.equals(vault) ||
						!call.keys[0]!.isWritable ||
						call.keys[0]!.isSigner ||
						call.keys[1]!.isWritable ||
						call.keys[1]!.isSigner ||
						!call.keys[2]!.isWritable ||
						call.keys[2]!.isSigner ||
						!call.keys[3]!.isSigner ||
						call.keys[3]!.isWritable ||
						new Set(call.keys.map((key) => key.pubkey.toBase58())).size !== 4
					)
						throw new PreflightDenial(
							"TRANSFER_NOT_ALLOWED",
							"Direct permissions require canonical checked token transfers",
						);
					const amount = data.getBigUint64(1, true),
						mint = call.keys[1]!.pubkey.toBytes();
					if (amount === 0n || policy.tokens.kind === "none")
						throw new PreflightDenial(
							"TRANSFER_NOT_ALLOWED",
							"Token transfer is outside the scoped permission",
						);
					if (policy.tokens.kind === "all-supported") {
						if (
							!policy.tokens.programs.includes(tokenProgram) ||
							[
								"So11111111111111111111111111111111111111112",
								"9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP",
							].includes(call.keys[1]!.pubkey.toBase58())
						)
							throw new PreflightDenial(
								"TRANSFER_NOT_ALLOWED",
								"Token program or wrapped SOL requires an explicit scoped mint rule",
							);
					} else {
						const index = policy.tokens.rules.findIndex(
							(rule) => rule.program === tokenProgram && equal(rule.mint, mint),
						);
						if (index < 0)
							throw new PreflightDenial(
								"TRANSFER_NOT_ALLOWED",
								"Token mint is outside the scoped permission",
							);
						tokens.set(index, (tokens.get(index) ?? 0n) + amount);
					}
				}
			}
			if (policy.nativeSol.kind === "capped" && native > snapshot.permission.remainingNative)
				throw new PreflightDenial("NATIVE_BUDGET_EXCEEDED", "Scoped native budget is exhausted");
			if (policy.tokens.kind === "exact")
				for (const [index, amount] of tokens) {
					if (
						policy.tokens.rules[index]!.totalRawAmount !== undefined &&
						amount > snapshot.permission.remainingTokens[index]!
					)
						throw new PreflightDenial("TOKEN_BUDGET_EXCEEDED", "Scoped token budget is exhausted");
				}
		}
		return snapshot;
	}
	async function preflightTransferAccounts(
		snapshot: PasskeyWalletPermissionSnapshot | PasskeyWalletNativePermissionSnapshot,
		calls: readonly TransactionInstruction[],
		signal?: AbortSignal,
	) {
		const policy = snapshot.permission.policy;
		if (policy.mode !== "direct-transfers") return;
		const tokenCalls = calls.filter((call) => !call.programId.equals(SystemProgram.programId));
		if (!tokenCalls.length) return;
		const tokenAddresses = new Map<string, PublicKey>();
		for (const call of tokenCalls) {
			for (const key of call.keys.slice(0, 3))
				tokenAddresses.set(key.pubkey.toBase58(), key.pubkey);
		}
		const addresses = [...tokenAddresses.values()];
		const response = await finalizedRpc(
			() =>
				connection.getMultipleAccountsInfoAndContext(addresses, {
					commitment: "finalized",
					minContextSlot: snapshot.observedSlot,
				}),
			signal,
		);
		aborted(signal);
		if (response.value.length !== addresses.length || response.context.slot < snapshot.observedSlot)
			throw new Error("RPC returned an invalid or stale finalized token snapshot");
		const accounts = new Map(
			addresses.map((address, index) => [address.toBase58(), response.value[index]]),
		);
		const deny = (message: string): never => {
			throw new PreflightDenial("TRANSFER_NOT_ALLOWED", message);
		};
		const spent = new Map<string, bigint>();
		for (const call of tokenCalls) {
			const [sourceKey, mintKey, destinationKey] = call.keys;
			const token2022 = call.programId.toBase58() === "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
			const profile = policy.tokens.token2022Profile ?? 0;
			const parse = (key: PublicKey, mint: boolean) => {
				const account = accounts.get(key.toBase58());
				if (!account || account.executable || !account.owner.equals(call.programId))
					return deny("Token account or mint is missing or has the wrong owner");
				const data = account.data;
				const base = mint ? 82 : 165;
				if (data.length < base || data.length > 4096 || (!token2022 && data.length !== base))
					return deny("Token account or mint has an invalid layout");
				if (token2022 && profile === 0) return deny("Token-2022 is outside the selected profile");
				const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
				const option = (offset: number) => {
					const value = view.getUint32(offset, true);
					if (value > 1) return deny("Token account or mint has an invalid optional field");
					return value === 1;
				};
				if (mint) {
					option(0);
					option(46);
					if (data[45] !== 1) return deny("Token mint is uninitialized");
				} else {
					option(72);
					option(109);
					option(129);
					if (data[108] !== 1) return deny("Token account is uninitialized or frozen");
				}
				if (data.length !== base) {
					if (
						data.length < 166 ||
						data.length === 355 ||
						data[165] !== (mint ? 1 : 2) ||
						data.slice(base, 165).some((byte) => byte !== 0)
					)
						return deny("Token-2022 type marker or padding is invalid");
					const seen = new Set<number>();
					let offset = 166;
					while (offset < data.length && data.slice(offset).some((byte) => byte !== 0)) {
						if (offset + 4 > data.length) return deny("Token-2022 extension header is malformed");
						const kind = view.getUint16(offset, true),
							length = view.getUint16(offset + 2, true);
						const start = offset + 4,
							end = start + length;
						if (end > data.length || seen.has(kind))
							return deny("Token-2022 extension is malformed or duplicated");
						seen.add(kind);
						if (mint ? profile !== 2 || kind < 18 || kind > 23 : kind !== 7)
							return deny("Token-2022 extension is outside the selected profile");
						if (
							(!mint && length !== 0) ||
							(mint && [18, 20, 22].includes(kind) && length !== 64) ||
							(kind === 21 &&
								(length !== 80 ||
									view.getBigUint64(start + 64, true) > view.getBigUint64(start + 72, true))) ||
							(kind === 23 && length !== 72)
						)
							return deny("Token-2022 extension length or value is invalid");
						if (kind === 19) {
							let cursor = start + 64;
							const string = () => {
								if (cursor + 4 > end) return deny("Token metadata is malformed");
								const size = view.getUint32(cursor, true);
								cursor += 4;
								if (cursor + size > end) return deny("Token metadata is malformed");
								try {
									new TextDecoder("utf-8", { fatal: true }).decode(
										data.slice(cursor, cursor + size),
									);
								} catch {
									return deny("Token metadata contains invalid UTF-8");
								}
								cursor += size;
							};
							if (length < 80) return deny("Token metadata is malformed");
							string();
							string();
							string();
							if (cursor + 4 > end) return deny("Token metadata is malformed");
							const count = view.getUint32(cursor, true);
							cursor += 4;
							if (count > (end - cursor) / 8) return deny("Token metadata is malformed");
							for (let i = 0; i < count; i++) {
								string();
								string();
							}
							if (cursor !== end) return deny("Token metadata has trailing data");
						}
						offset = end;
					}
				}
				if (!mint) {
					if (!equal(data.slice(0, 32), mintKey!.pubkey.toBytes()))
						return deny("Token account mint does not match the instruction");
					const nativeMint = token2022
						? "9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP"
						: "So11111111111111111111111111111111111111112";
					if (option(109) !== (mintKey!.pubkey.toBase58() === nativeMint))
						return deny("Token native reserve does not match the mint");
					if (
						option(109) &&
						BigInt(account.lamports) < view.getBigUint64(113, true) + view.getBigUint64(64, true)
					)
						return deny("Wrapped SOL reserve accounting is invalid");
				}
				return { data, view, option };
			};
			const mint = parse(mintKey!.pubkey, true),
				source = parse(sourceKey!.pubkey, false),
				destination = parse(destinationKey!.pubkey, false);
			if (mint.data[44] !== call.data[9]) deny("TransferChecked decimals do not match the mint");
			if (
				!equal(source.data.slice(32, 64), vault.toBytes()) ||
				source.option(72) ||
				source.view.getBigUint64(121, true) !== 0n ||
				(source.option(129) && !equal(source.data.slice(133, 165), vault.toBytes()))
			)
				deny("Token source must be exclusively controlled by the vault");
			if (
				policy.recipients.kind === "owners" &&
				!policy.recipients.addresses.some((owner) => equal(owner, destination.data.slice(32, 64)))
			)
				deny("Token destination owner is outside the scoped permission");
			const name = sourceKey!.pubkey.toBase58();
			const amount =
				(spent.get(name) ?? 0n) +
				new DataView(call.data.buffer, call.data.byteOffset, call.data.byteLength).getBigUint64(
					1,
					true,
				);
			if (amount > source.view.getBigUint64(64, true))
				deny("Token source balance is insufficient for the batch");
			spent.set(name, amount);
		}
	}
	async function signerAuthorization(
		parent: PasskeyWalletState,
		kind: 13 | 14 | 16 | 17 | 18 | 19 | 20 | 21 | 40 | 41 | 42,
		action: Uint8Array,
		signal?: AbortSignal,
	): Promise<PasskeyWalletAuthorization> {
		aborted(signal);
		const slot = await connection.getSlot({ commitment: "confirmed", minContextSlot });
		aborted(signal);
		const time = await connection.getBlockTime(slot);
		aborted(signal);
		if (time === null) throw new Error("RPC did not provide the on-chain time");
		return {
			programAddress: program.toBytes(),
			walletAddress: walletAddress.toBytes(),
			domain,
			nonce: isPasskeyWalletRevocation(kind) ? parent.ownerSequence : parent.nonce,
			expiry: BigInt(time) + 300n,
			kind,
			action,
		};
	}
	async function confirmedSigner(
		signature: string,
		address: PublicKey,
		selected: {
			adapter: ReturnType<typeof getPasskeyWalletAlgorithmAdapter>;
			publicKey: Uint8Array;
		},
		status: "pending" | "active" | "prepared",
		signal?: AbortSignal,
	) {
		try {
			const record = exactSigner(
				await readSigner(address, await activatedState(signal), signal),
				selected,
			);
			if (record.status !== status) throw new Error(`Confirmed signer must be ${status}`);
			return record;
		} catch (cause) {
			throw new PasskeyWalletTransactionError(
				"Signer transaction confirmed but its state could not be verified",
				signature,
				"confirmed",
				cause,
			);
		}
	}
	async function approveRoot(...args: Parameters<typeof approveRootOwned>): Promise<string> {
		const selected = args[5];
		return selected?.adapter.algorithm === PasskeyWalletAlgorithm.Winternitz &&
			selected.signAssertion
			? recovery.exclusive(() => approveRootOwned(...args), args[2])
			: approveRootOwned(...args);
	}
	async function approveRootOwned(
		authorization: PasskeyWalletAuthorization,
		instruction: (
			content: Uint8Array,
		) => PasskeyWalletInstruction | Promise<PasskeyWalletInstruction>,
		signal?: AbortSignal,
		beforeApprovalSubmit?: () => Promise<void>,
		additionalSigners: Keypair[] = [],
		selection?: ReturnType<typeof signerConfiguration>,
		operation?: {
			prefix?: TransactionInstruction[];
			validate: () => Promise<void>;
			kind: PasskeyWalletTransactionIntent["kind"];
			/** Scoped execution consumes a policy sequence instead of the shared wallet nonce. */
			scoped?: boolean;
			finalized?: boolean;
		},
	): Promise<string> {
		const selectedAdapter = selection?.adapter ?? adapter;
		const selectedAlgorithm = selectedAdapter.algorithm;
		const selectedPublicKey = selection?.publicKey ?? publicKey;
		const selectedRequest = selection ? selection.requestAssertion : requestAssertion;
		const selectedSign = selection ? selection.signAssertion : signer;
		const verificationAccounts = (value: PasskeyWalletInstruction) =>
			selectedAlgorithm === PasskeyWalletAlgorithm.Es256 &&
			equal(
				value.accounts.at(-1)?.address ?? new Uint8Array(),
				new PublicKey("Sysvar1nstructions1111111111111111111111111").toBytes(),
			)
				? value
				: selectedAdapter.withVerificationAccounts(value);
		if (authorization.nonce === (1n << 64n) - 1n)
			throw new Error("Wallet nonce is exhausted; request cannot execute");
		const oneTime = selectedAlgorithm === PasskeyWalletAlgorithm.Winternitz && !!selectedSign;
		let preparedContent: Uint8Array | undefined;
		let recoveryId: string | undefined;
		try {
			let assertion: PasskeyWalletAssertion;
			if (selectedRequest) {
				const challenge = await createPasskeyWalletChallenge(authorization);
				aborted(signal);
				assertion = await selectedRequest({
					...(selectedAlgorithm !== PasskeyWalletAlgorithm.MlDsa44
						? { algorithm: selectedAlgorithm }
						: {}),
					challenge: challenge.slice(),
					rpId,
					origin,
					...(signal ? { signal } : {}),
				});
			} else {
				// The authorization was assembled before entering the recovery lock. Recheck
				// its chain state under that lock before consuming a one-time key.
				if (oneTime) await validate();
				const requestedSequence = authorization.nonce;
				const prepared = await prepareSoftwareApproval({
					authorization,
					rpIdHash,
					origin,
					sign: selectedSign!,
					signal,
					encode: (value, proof) =>
						selectedAdapter.encodeAuthorization(value, proof, { rpIdHash, origin }),
					oneTime: oneTime
						? {
								recovery,
								retryId: selection?.authorizationRecoveryId,
								signerAddress: selection!.address.toBase58(),
								binding: JSON.stringify([
									rpId,
									origin,
									origins,
									base64url(domain),
									base64url(selectedPublicKey),
									selection!.address.toBase58(),
									operation?.scoped ?? false,
									operation?.finalized ?? false,
								]),
								signatureSize: selectedAdapter.signatureSize,
								preview: async (content) =>
									prepareTransaction(
										[
											...(operation?.prefix ?? []),
											toInstruction(verificationAccounts(await instruction(content))),
										],
										"11111111111111111111111111111111" as TransactionMessage["recentBlockhash"],
									).serialize(),
							}
						: undefined,
				});
				authorization = prepared.authorization;
				assertion = prepared.assertion;

				preparedContent = prepared.content;
				recoveryId = prepared.recoveryId;
				if (oneTime) {
					if (authorization.nonce !== requestedSequence)
						throw new WinternitzRevokeRequiredError(
							"The retained authorization sequence is no longer current; revoke this grant before using another key.",
						);
					await validate();
				}
			}
			aborted(signal);
			// Own all signed fields before either encoder crosses an asynchronous boundary.
			assertion = {
				authenticatorData: bytes(assertion.authenticatorData, undefined, "authenticator data"),
				clientDataJSON: bytes(assertion.clientDataJSON, undefined, "client JSON"),
				signature: bytes(assertion.signature, undefined, "signature"),
			};
			const content =
				preparedContent ??
				(await selectedAdapter.encodeAuthorization(authorization, assertion, {
					rpIdHash,
					origin,
				}));
			const verify = selectedAdapter.createVerifyInstruction
				? toInstruction(
						await selectedAdapter.createVerifyInstruction({
							publicKey: selectedPublicKey,
							assertion,
						}),
					)
				: undefined;
			// Prove an inline approval fits before activation can initialize a wallet.
			// Blockhashes have fixed wire length, so the placeholder preserves the size.
			{
				const root = await instruction(content);
				prepareTransaction(
					[
						...(operation?.prefix ?? []),
						...(verify ? [verify] : []),
						toInstruction(verificationAccounts(root)),
					],
					"11111111111111111111111111111111" as TransactionMessage["recentBlockhash"],
				);
			}
			if (beforeApprovalSubmit) await beforeApprovalSubmit();
			async function validate() {
				const latest = await state(signal);
				if (
					!latest ||
					(!operation?.scoped &&
						(isPasskeyWalletRevocation(authorization.kind)
							? latest.ownerSequence
							: latest.nonce) !== authorization.nonce) ||
					(authorization.kind === 9 && latest.activated)
				) {
					if (oneTime && recoveryId)
						throw new WinternitzRevokeRequiredError(
							"The retained Winternitz authorization is no longer valid for the wallet nonce. Revoke the grant with the root passkey; never sign a replacement message with this key.",
						);
					throw new Error("Wallet nonce changed while preparing approval; request a new approval");
				}
				if (authorization.kind !== 9 && !latest.activated)
					throw new Error("Activate the wallet before executing or managing grants");
				if (operation) await operation.validate();
			}
			const execute = async () => {
				await validate();
				return submit(
					[
						compute(),
						...(operation?.prefix ?? []),
						...(verify ? [verify] : []),
						toInstruction(verificationAccounts(await instruction(content))),
					],
					additionalSigners,
					signal,
					operation?.kind ??
						(authorization.kind === 9
							? "activate"
							: authorization.kind === 10
								? "execute"
								: "transfer"),
					validate,
					operation?.finalized ?? false,
				);
			};
			return await execute();
		} catch (error) {
			if (
				error instanceof PasskeyWalletTransactionError ||
				error instanceof WinternitzRevokeRequiredError ||
				error instanceof PasskeyWalletAuthorizationConfirmedError ||
				error instanceof PasskeyWalletAuthorizationRecoveryError
			)
				throw error;
			if (recoveryId) throw new PasskeyWalletAuthorizationRecoveryError(recoveryId, error);
			throw error;
		} finally {
			if (oneTime) recovery.endAuthorization();
		}
	}
	async function executeVaultInstructions(
		instructions: TransactionInstruction[],
		input: PasskeyWalletExecutionOptions,
		signers: Keypair[],
		selection?: ReturnType<typeof signerConfiguration>,
	): Promise<string> {
		aborted(input.signal);
		if (input.authority !== vault.toBase58())
			throw new TypeError("Execution authority must equal the wallet vault");
		const required = new Set(
			instructions.flatMap((ix) =>
				ix.keys
					.filter(
						(key) => key.isSigner && !key.pubkey.equals(vault) && !key.pubkey.equals(payerAddress),
					)
					.map((key) => key.pubkey.toBase58()),
			),
		);
		const supplied = new Set(signers.map((key) => key.publicKey.toBase58()));
		if (
			supplied.size !== signers.length ||
			supplied.size !== required.size ||
			[...supplied].some((key) => !required.has(key))
		)
			throw new TypeError(
				"Additional signers must exactly match the approved external CPI signers",
			);
		const action = {
			instructions: instructions.map((ix) => ({
				targetProgram: ix.programId.toBytes(),
				accounts: ix.keys.map((key) => ({
					address: key.pubkey.toBytes(),
					isSigner: key.isSigner,
					isWritable: key.isWritable,
				})),
				data: ix.data,
			})),
		};
		if (selection) {
			const parent = await activatedState(input.signal);
			const record = exactSigner(
				await readSigner(selection.address, parent, input.signal),
				selection,
				"active",
			);
			if (!record.policyAddress)
				throw new Error("Grant execution requires an immutable scoped policy");
			const permission = permissionCanExecute(
				await readPermission(selection.address, input.signal),
				selection,
				instructions,
			);
			const address = selection.address.toBytes();
			const single =
				instructions.length === 1 &&
				!instructions[0]!.keys.some((key) => key.isSigner && !key.pubkey.equals(vault));
			const singleAction = action.instructions[0]!;
			const encoded = single
				? encodePasskeyWalletScopedExecuteAction({ signerAddress: address, action: singleAction })
				: await encodePasskeyWalletScopedBatchExecuteAction({ signerAddress: address, action });
			const scoped = {
				algorithm: selection.adapter.algorithm,
				programAddress: program.toBytes(),
				walletAddress: walletAddress.toBytes(),
				signerAddress: address,
				vaultAddress: vault.toBytes(),
				policyAddress: new PublicKey(permission.policyAddress).toBytes(),
				controlAddress: new PublicKey(permission.controlAddress).toBytes(),
			};
			// Check the full account contract before a credential prompt or one-time signature.
			if (single) validateScopedExecution({ ...scoped, action: singleAction });
			else await validateScopedBatchExecution({ ...scoped, action });
			return approveRoot(
				permissionAuthorization(
					permission.permission.sequence,
					single ? 16 : 17,
					encoded,
					permission.chainTime,
				),
				(content) =>
					single
						? createPasskeyWalletInlineScopedExecuteInstruction({
								...scoped,
								action: singleAction,
								authorizationPayload: content,
							})
						: createPasskeyWalletInlineScopedBatchExecuteInstruction({
								...scoped,
								action,
								authorizationPayload: content,
							}),
				input.signal,
				undefined,
				signers,
				selection,
				{
					kind: "execute",
					scoped: true,
					finalized: true,
					validate: async () => {
						const latest = permissionCanExecute(
							await readPermission(selection.address, input.signal),
							selection,
							instructions,
						);
						if (
							latest.permission.sequence !== permission.permission.sequence ||
							latest.permission.grantId !== permission.permission.grantId ||
							!equal(latest.permission.policyHash, permission.permission.policyHash)
						)
							throw new Error(
								"Scoped sequence or policy changed while preparing approval; request a new approval",
							);
					},
				},
			);
		}
		const encoded = await encodePasskeyWalletBatchAction(action);
		// Validate account boundaries before asking for a native assertion.
		await validateRootBatchExecution({
			programAddress: program.toBytes(),
			walletAddress: walletAddress.toBytes(),
			vaultAddress: vault.toBytes(),
			action,
		});
		const before = await activatedState(input.signal);
		aborted(input.signal);
		const slot = await connection.getSlot({ commitment: "confirmed", minContextSlot });
		aborted(input.signal);
		const time = await connection.getBlockTime(slot);
		if (time === null) throw new Error("RPC did not provide the on-chain time");
		return approveRoot(
			{
				programAddress: program.toBytes(),
				walletAddress: walletAddress.toBytes(),
				domain,
				nonce: before.nonce,
				expiry: BigInt(time) + 300n,
				kind: 10,
				action: encoded,
			},
			(content) =>
				createPasskeyWalletInlineBatchExecuteInstruction({
					programAddress: program.toBytes(),
					walletAddress: walletAddress.toBytes(),
					vaultAddress: vault.toBytes(),
					action,
					authorizationPayload: content,
				}),
			input.signal,
			undefined,
			signers,
		);
	}
	function enrollment(
		input: Omit<PasskeyWalletScopedEnrollmentOptions, "policy">,
		policy: PasskeyWalletPermissionPolicyV3,
		commitment: PermissionCommitment = "finalized",
	): () => Promise<PasskeyWalletSignerSnapshot & { readonly signature?: string }> {
		if (input.algorithm === undefined) throw new TypeError("Signer algorithm is required");
		const secret = Uint8Array.from(input.signer.secretKey);
		const selectedAdapter = getPasskeyWalletAlgorithmAdapter(input.algorithm);
		const key = selectedAdapter.validatePublicKey(input.publicKey);
		const signal = input.signal;
		return async () => {
			const recordKeypair = await Keypair.fromSecretKey(secret);
			const address = recordKeypair.publicKey;
			const control = await readPermissionControl(signal);
			const parent = control.parent;
			if (policy.validUntil <= control.chainTime)
				throw new Error("Permission policy is already expired");
			const selected = { adapter: selectedAdapter, publicKey: key };
			const existing = await readSigner(address, parent, signal);
			if (existing && exactSigner(existing, selected).status !== "prepared") {
				if (!existing.policyAddress)
					throw new Error("Existing signer has no scoped policy; enroll a fresh scoped address");
				const current = await readPermission(address, signal);
				if (
					!current ||
					!equal(
						encodePasskeyWalletPermissionPolicy(current.permission.policy),
						encodePasskeyWalletPermissionPolicy(policy),
					)
				)
					throw new Error(
						"Existing scoped signer does not match this policy or its policy is closed",
					);
				return existing;
			}
			const common = {
				programAddress: program.toBytes(),
				walletAddress: walletAddress.toBytes(),
				signerAddress: address.toBytes(),
				algorithm: selectedAdapter.algorithm,
				publicKey: key,
			};

			const prefix: TransactionInstruction[] = [];
			let beforeEnrollment: (() => Promise<void>) | undefined;
			const validatePermissionEnrollment = async () => {
				const current = await readPermissionControl(signal, commitment);
				if (
					current.parent.nonce !== parent.nonce ||
					current.epoch !== control.epoch ||
					current.chainTime >= policy.validUntil ||
					current.chainTime >= control.chainTime + 300n
				)
					throw new Error(
						"Permission enrollment nonce, epoch or expiry changed; request a new approval",
					);
			};
			if (!existing) {
				aborted(signal);
				const rent = await connection.getMinimumBalanceForRentExemption(
					selectedAdapter.accountSize,
				);
				prefix.push(
					SystemProgram.createAccount({
						fromPubkey: payerAddress,
						newAccountPubkey: address,
						lamports: rent,
						space: selectedAdapter.accountSize,
						programId: program,
					}),
				);
			}
			if (selectedAdapter.algorithm === PasskeyWalletAlgorithm.MlDsa44 && !existing) {
				const preparePrefix = prefix.splice(0);
				const build = async () => createPasskeyWalletInlinePrepareSignerInstruction(common);
				prepareTransaction(
					[compute(), ...preparePrefix, toInstruction(await build())],
					"11111111111111111111111111111111" as TransactionMessage["recentBlockhash"],
				);
				const validate = async () => {
					await validatePermissionEnrollment();
					if (await readSigner(address, await activatedState(signal), signal))
						throw new Error(
							"Signer address appeared while preparing its key; read the same record before retrying",
						);
				};
				const prepare = async () => {
					await validate();
					return submit(
						[compute(), ...preparePrefix, toInstruction(await build())],
						[recordKeypair],
						signal,
						"prepareSigner",
						validate,
						commitment === "finalized",
					);
				};
				const prepareSigner = async () => {
					// Revalidate the approved permission snapshot before preparation.
					await validatePermissionEnrollment();
					const signature = await prepare();
					await confirmedSigner(signature, address, selected, "prepared", signal);
				};
				// Preparation consumes no nonce. Prepare only after root approval is accepted.
				beforeEnrollment = prepareSigner;
			}
			const pdas = await permissionAddresses(address);
			const scopedCommon = {
				...common,
				rootAlgorithm: algorithm,
				policy,
				grantId: parent.nonce,
				policyAddress: pdas.policyAddress,
				controlAddress: pdas.controlAddress,
				payerAddress: payerAddress.toBytes(),
				vaultAddress: vault.toBytes(),
			};
			const action = encodePasskeyWalletEnrollScopedSignerAction(scopedCommon);
			const authorization = permissionAuthorization(parent.nonce, 18, action, control.chainTime);
			const signature = await approveRoot(
				authorization,
				(content) =>
					createPasskeyWalletInlineEnrollScopedSignerInstruction({
						...scopedCommon,
						authorizationPayload: content,
					}),
				signal,
				beforeEnrollment,
				[recordKeypair],
				undefined,
				{
					kind: "enrollScopedSigner",
					finalized: commitment === "finalized",
					prefix,
					validate: async () => {
						await validatePermissionEnrollment();
						const latest = await readSigner(address, await activatedState(signal), signal);
						if (selectedAdapter.algorithm === PasskeyWalletAlgorithm.MlDsa44) {
							if (exactSigner(latest, selected).status !== "prepared")
								throw new Error("ML-DSA signer must still be prepared before enrollment");
						} else if (latest)
							throw new Error(
								"Signer address appeared while preparing enrollment; read the same record before retrying",
							);
					},
				},
			);
			return Object.freeze({
				...(await confirmedSigner(signature, address, selected, "pending", signal)),
				signature,
			});
		};
	}
	async function activateSelected(
		selected: ReturnType<typeof signerConfiguration>,
		signal?: AbortSignal,
		commitment: PermissionCommitment = "finalized",
	) {
		let parent = await activatedState(signal);
		let record = exactSigner(await readSigner(selected.address, parent, signal), selected);
		if (record.policyAddress) {
			const response = await permissionAccounts(
				[walletAddress, selected.address, SYSVAR_CLOCK_PUBKEY],
				signal,
				commitment,
			);
			parent = response.parent;
			permissionClock(response.value[2]);
			record = exactSigner(
				{
					...decodePasskeyWalletSignerState(
						permissionAccount(response.value[1], "Signer record").data,
						{
							walletAddress: walletAddress.toBytes(),
							walletState: parent,
						},
					),
					signerAddress: selected.address.toBase58(),
				},
				selected,
			);
			if (!record.policyAddress) throw new Error("Signer policy binding changed before activation");
		}
		if (record.status === "active") return undefined;
		exactSigner(record, selected, "pending");
		const common = {
			programAddress: program.toBytes(),
			walletAddress: walletAddress.toBytes(),
			signerAddress: selected.address.toBytes(),
		};
		const signature = await approveRoot(
			await signerAuthorization(
				parent,
				14,
				encodePasskeyWalletActivateSignerAction(common),
				signal,
			),
			(content) =>
				createPasskeyWalletInlineActivateSignerInstruction({
					...common,
					authorizationPayload: content,
				}),
			signal,
			undefined,
			[],
			selected,
			{
				kind: "activateSigner",
				finalized: record.policyAddress !== null,
				validate: async () => {
					exactSigner(
						await readSigner(selected.address, await activatedState(signal), signal),
						selected,
						"pending",
					);
				},
			},
		);
		await confirmedSigner(signature, selected.address, selected, "active", signal);
		return signature;
	}
	async function confirmedPermission(
		signature: string | undefined,
		address: PublicKey,
		policy: PasskeyWalletPermissionPolicy,
		commitment: PermissionCommitment = "finalized",
	) {
		try {
			const snapshot = await readPermission(address, undefined, commitment);
			if (
				!snapshot ||
				!equal(
					encodePasskeyWalletPermissionPolicy(snapshot.permission.policy),
					encodePasskeyWalletPermissionPolicy(policy),
				)
			)
				throw new Error("Scoped enrollment does not match the approved policy");
			return snapshot;
		} catch (cause) {
			if (signature)
				throw new PasskeyWalletTransactionError(
					"Scoped transaction confirmed but its state could not be verified",
					signature,
					"confirmed",
					cause,
				);
			throw cause;
		}
	}
	async function managePermissions(
		kind: 19 | 20 | 21,
		addresses: PublicKey[],
		refund: PublicKey,
		signal?: AbortSignal,
	) {
		const initial = await readPermissionControl(signal);
		if (initial.epoch === null) throw new Error("Wallet has no scoped permission control");
		const snapshots = await Promise.all(
			addresses.map((address) => readPermissionSnapshot(address, signal)),
		);
		const grants: { signerAddress: Uint8Array; policyAddress: Uint8Array }[] = [];
		for (const [index, snapshot] of snapshots.entries()) {
			if (!snapshot) {
				if (kind === 20) {
					const record = await readAuthorityRecord(addresses[index]!, initial.parent, signal);
					if (record?.policyAddress) continue;
				}
				throw new Error("Scoped signer policy is missing or closed");
			}
			if (kind === 20 && !permanentlyInactive(snapshot))
				throw new Error("Policy must be permanently inactive before closure");
			grants.push({
				signerAddress: addresses[index]!.toBytes(),
				policyAddress: new PublicKey(snapshot.policyAddress).toBytes(),
			});
		}
		if (
			kind !== 21 &&
			(grants.length === 0 ||
				(kind === 19 &&
					snapshots.every(
						(value) => value?.signer.status === "revoked" && value.permission.status === "revoked",
					)))
		)
			return undefined;
		const newEpoch = initial.epoch + 1n;
		const common = {
			programAddress: program.toBytes(),
			walletAddress: walletAddress.toBytes(),
			rootAlgorithm: algorithm,
			controlAddress: initial.controlAddress.toBytes(),
			grants,
			refundAddress: refund.toBytes(),
			newEpoch,
		};
		if (
			kind === 20 &&
			[
				walletAddress,
				vault,
				program,
				initial.controlAddress,
				...addresses,
				...grants.map((grant) => new PublicKey(grant.policyAddress)),
			].some((key) => key.equals(refund))
		)
			throw new TypeError("Refund must differ from protected permission accounts");
		const action =
			kind === 19
				? encodePasskeyWalletRevokeScopedSignersAction({
						signerAddresses: grants.map((value) => value.signerAddress),
					})
				: kind === 20
					? encodePasskeyWalletCloseInactivePoliciesAction({
							signerAddresses: grants.map((value) => value.signerAddress),
							refundAddress: refund.toBytes(),
						})
					: encodePasskeyWalletRevokeAllScopedAction({ newEpoch });
		const validate = async () => {
			const current = await readPermissionControl(signal);
			if (
				(isPasskeyWalletRevocation(kind)
					? current.parent.ownerSequence !== initial.parent.ownerSequence
					: current.parent.nonce !== initial.parent.nonce) ||
				current.epoch !== initial.epoch
			)
				throw new Error("Permission root nonce or control epoch changed; request a new approval");
			for (const grant of grants) {
				const snapshot = await readPermissionSnapshot(new PublicKey(grant.signerAddress), signal);
				if (!snapshot || (kind === 20 && !permanentlyInactive(snapshot)))
					throw new Error("Scoped policy changed while preparing root approval");
			}
		};
		const signature = await approveRoot(
			permissionAuthorization(
				isPasskeyWalletRevocation(kind) ? initial.parent.ownerSequence : initial.parent.nonce,
				kind,
				action,
				initial.chainTime,
			),
			(content) =>
				kind === 19
					? createPasskeyWalletInlineRevokeScopedSignersInstruction({
							...common,
							authorizationPayload: content,
						})
					: kind === 20
						? createPasskeyWalletInlineCloseInactivePoliciesInstruction({
								...common,
								authorizationPayload: content,
							})
						: createPasskeyWalletInlineRevokeAllScopedInstruction({
								...common,
								authorizationPayload: content,
							}),
			signal,
			undefined,
			[],
			undefined,
			{
				kind:
					kind === 19
						? "revokeScopedSigners"
						: kind === 20
							? "closeInactivePolicies"
							: "revokeAllScoped",
				finalized: true,
				validate,
			},
		);
		try {
			if (kind === 21) {
				if ((await readPermissionControl()).epoch !== newEpoch)
					throw new Error("Control epoch does not match the confirmed revocation");
			} else
				for (const grant of grants) {
					const snapshot = await readPermissionSnapshot(new PublicKey(grant.signerAddress));
					if (
						kind === 20
							? snapshot !== null
							: !snapshot ||
								snapshot.signer.status !== "revoked" ||
								snapshot.permission.status !== "revoked"
					)
						throw new Error("Confirmed permission operation state does not match");
				}
		} catch (cause) {
			throw new PasskeyWalletTransactionError(
				"Permission transaction confirmed but its state could not be verified",
				signature,
				"confirmed",
				cause,
			);
		}
		return signature;
	}
	function enrollNativeAuthority(
		input: PasskeyWalletNativeEnrollmentOptions,
	): Promise<PasskeyWalletNativePermissionSnapshot & { readonly signature?: string }> {
		const secret = Uint8Array.from(input.signer.secretKey),
			authority = new PublicKey(input.authorityAddress),
			signal = input.signal;
		const policy = decodePasskeyWalletPermissionPolicy(
			encodePasskeyWalletPermissionPolicy(input.policy),
		);
		assertPasskeyWalletPermissionPolicyV3(policy);
		return mutate(async () => {
			const recordKeypair = await Keypair.fromSecretKey(secret),
				address = recordKeypair.publicKey;
			const initial = await readPermissionControl(signal),
				pdas = await permissionAddresses(address);
			const fields = {
				programAddress: program.toBytes(),
				walletAddress: walletAddress.toBytes(),
				signerAddress: address.toBytes(),
				authorityAddress: authority.toBytes(),
				policy,
				grantId: initial.parent.nonce,
				policyAddress: pdas.policyAddress,
				controlAddress: pdas.controlAddress,
				payerAddress: payerAddress.toBytes(),
				vaultAddress: vault.toBytes(),
				rootAlgorithm: algorithm,
			};
			if (
				[
					program,
					walletAddress,
					vault,
					address,
					new PublicKey(pdas.policyAddress),
					new PublicKey(pdas.controlAddress),
				].some((key) => key.equals(authority))
			)
				throw new TypeError("Native authority aliases a protected account");
			const action = encodePasskeyWalletEnrollNativeAuthorityAction(fields);
			if (policy.validUntil <= initial.chainTime)
				throw new Error("Permission policy is already expired");
			const existing = await readAuthorityRecord(address, initial.parent, signal);
			if (existing) {
				if (
					!("authority" in existing) ||
					!equal(existing.authorityAddress, authority.toBytes()) ||
					existing.status === "revoked"
				)
					throw new Error("Existing authority record cannot be reused for this enrollment");
				const snapshot = await readNativePermission(address, signal);
				if (
					!snapshot ||
					!equal(
						encodePasskeyWalletPermissionPolicy(snapshot.permission.policy),
						encodePasskeyWalletPermissionPolicy(policy),
					)
				)
					throw new Error("Existing native grant has a different or closed policy");
				return snapshot;
			}
			const validate = async () => {
				const current = await readPermissionControl(signal);
				if (
					current.parent.nonce !== initial.parent.nonce ||
					current.epoch !== initial.epoch ||
					current.chainTime >= policy.validUntil ||
					current.chainTime >= initial.chainTime + 300n
				)
					throw new Error(
						"Native enrollment nonce, epoch or expiry changed; request a new approval",
					);
				if (await readAuthorityRecord(address, current.parent, signal))
					throw new Error("Native record appeared while preparing enrollment");
			};
			const signature = await approveRoot(
				permissionAuthorization(initial.parent.nonce, 18, action, initial.chainTime),
				(content) =>
					createPasskeyWalletInlineEnrollNativeAuthorityInstruction({
						...fields,
						authorizationPayload: content,
					}),
				signal,
				undefined,
				[recordKeypair],
				undefined,
				{
					kind: "enrollScopedSigner",
					finalized: true,
					validate,
					prefix: [
						SystemProgram.createAccount({
							fromPubkey: payerAddress,
							newAccountPubkey: address,
							lamports: await connection.getMinimumBalanceForRentExemption(416),
							space: 416,
							programId: program,
						}),
					],
				},
			);
			try {
				const snapshot = await readNativePermission(address, signal);
				if (
					!snapshot ||
					snapshot.signer.status !== "active" ||
					snapshot.permission.status !== "active" ||
					snapshot.permission.sequence !== 0n ||
					snapshot.permission.grantId !== initial.parent.nonce ||
					!equal(snapshot.signer.authorityAddress, authority.toBytes()) ||
					!equal(
						encodePasskeyWalletPermissionPolicy(snapshot.permission.policy),
						encodePasskeyWalletPermissionPolicy(policy),
					)
				)
					throw new Error("Confirmed enrollment has no matching native grant");
				return Object.freeze({ ...snapshot, signature });
			} catch (cause) {
				throw new PasskeyWalletTransactionError(
					"Native enrollment confirmed but its state could not be verified",
					signature,
					"confirmed",
					cause,
				);
			}
		});
	}
	async function listNativePermissionGrants(signal?: AbortSignal) {
		await readPermissionControl(signal);
		const response = await finalizedRpc(
			() =>
				connection.getProgramAccounts(program, {
					commitment: "finalized",
					minContextSlot,
					withContext: true,
					filters: [
						{ memcmp: { offset: 0, bytes: base58(new TextEncoder().encode("VGGRT001")) } },
						{ memcmp: { offset: 16, bytes: walletAddress.toBase58() } },
						{ memcmp: { offset: 11, bytes: base58(Uint8Array.of(4)) } },
					],
				}),
			signal,
		);
		aborted(signal);
		if (response.context.slot < minContextSlot)
			throw new Error("RPC returned a stale native permission discovery snapshot");
		minContextSlot = response.context.slot;
		const seen = new Set<string>(),
			records: PasskeyWalletNativePermissionSnapshot[] = [];
		const addresses = await Promise.all(
			response.value.map(async ({ pubkey, account }) => {
				permissionAccount(account, "Native permission policy");
				if (seen.has(pubkey.toBase58()))
					throw new Error("RPC returned a duplicate native permission policy");
				seen.add(pubkey.toBase58());
				if (
					account.data.length !== 1536 ||
					account.data[11] !== 4 ||
					!equal(account.data.slice(0, 8), new TextEncoder().encode("VGGRT001")) ||
					!equal(account.data.slice(16, 48), walletAddress.toBytes())
				)
					throw new Error("Invalid discovered native permission policy");
				const address = new PublicKey(account.data.slice(56, 88));
				if (!equal((await permissionAddresses(address)).policyAddress, pubkey.toBytes()))
					throw new Error("Noncanonical discovered native permission PDA");
				return address;
			}),
		);
		// Each finalized read advances minContextSlot. Keep reads ordered so an older
		// concurrent response cannot cross the shared freshness floor.
		for (const address of addresses) {
			// react-doctor-disable-next-line react-doctor/async-await-in-loop -- Each finalized snapshot advances the shared RPC minContextSlot required by the next read.
			const record = await readNativePermission(address, signal);
			if (record) records.push(record);
		}
		return Object.freeze(records);
	}
	function executeNativeGrant(
		input: PasskeyWalletExecutionOptions & {
			signerAddress: string;
			authoritySigner: Keypair | PasskeyWalletNativeAuthoritySigner;
			instructions: readonly TransactionInstruction[];
		},
	) {
		const address = new PublicKey(input.signerAddress),
			secret =
				"secretKey" in input.authoritySigner
					? Uint8Array.from(input.authoritySigner.secretKey)
					: undefined,
			authorityAddress = new PublicKey(
				"secretKey" in input.authoritySigner
					? input.authoritySigner.publicKey
					: input.authoritySigner.address,
			),
			nativeAuthoritySign =
				"secretKey" in input.authoritySigner
					? undefined
					: input.authoritySigner.signTransaction.bind(input.authoritySigner),
			calls = snapshotExecutionInstructions(input.instructions),
			signal = input.signal;
		if (input.authority !== vault.toBase58())
			throw new TypeError("Execution authority must equal the wallet vault");
		if (input.additionalSigners?.length)
			throw new TypeError(
				"Native scoped execution only permits the selected authority and vault signers",
			);
		return mutate(async () => {
			const [authoritySigner, initial] = await Promise.all([
				secret ? Keypair.fromSecretKey(secret) : undefined,
				readNativePermission(address, signal),
			]);
			if (!initial) throw new Error("Native grant is missing or closed");
			if (!equal(initial.signer.authorityAddress, authorityAddress.toBytes()))
				throw new TypeError("Native signer does not match immutable grant authority");
			permissionCalls(initial, calls);
			await preflightTransferAccounts(initial, calls, signal);
			const expiry =
				initial.chainTime + 300n < initial.permission.policy.validUntil
					? initial.chainTime + 300n
					: initial.permission.policy.validUntil;
			const fields = {
				programAddress: program.toBytes(),
				walletAddress: walletAddress.toBytes(),
				signerAddress: address.toBytes(),
				authorityAddress: authorityAddress.toBytes(),
				policyAddress: new PublicKey(initial.policyAddress).toBytes(),
				controlAddress: new PublicKey(initial.controlAddress).toBytes(),
				vaultAddress: vault.toBytes(),
				sequence: initial.permission.sequence,
				expiry,
			};
			const actions = calls.map((call) => ({
				targetProgram: call.programId.toBytes(),
				accounts: call.keys.map((meta) => ({
					address: meta.pubkey.toBytes(),
					isWritable: meta.isWritable,
					isSigner: meta.isSigner,
				})),
				data: Uint8Array.from(call.data),
			}));
			const instruction =
				actions.length === 1
					? createPasskeyWalletNativeExecuteInstruction({ ...fields, action: actions[0]! })
					: await createPasskeyWalletNativeBatchExecuteInstruction({
							...fields,
							action: { instructions: actions },
						});
			return submit(
				[compute(), toInstruction(instruction)],
				authoritySigner ? [authoritySigner] : [],
				signal,
				"execute",
				async () => {
					const latest = await readNativePermission(address, signal);
					if (
						!latest ||
						!equal(latest.signer.authorityAddress, authorityAddress.toBytes()) ||
						latest.permission.sequence !== initial.permission.sequence ||
						latest.permission.grantId !== initial.permission.grantId ||
						!equal(latest.permission.policyHash, initial.permission.policyHash) ||
						latest.chainTime >= expiry
					)
						throw new Error("Native grant sequence, authority, policy or execution expiry changed");
					permissionCalls(latest, calls);
					const authorityAccount = await connection.getAccountInfo(authorityAddress, {
						commitment: "finalized",
						minContextSlot,
					});
					aborted(signal);
					if (
						authorityAccount &&
						(authorityAccount.executable || authorityAccount.owner.equals(program))
					)
						throw new TypeError(
							"Native authority cannot be executable or owned by the wallet program",
						);
				},
				true,
				nativeAuthoritySign,
			);
		});
	}

	async function discoverPermissionGrants(signal?: AbortSignal) {
		await readPermissionControl(signal);
		const response = await finalizedRpc(
			() =>
				connection.getProgramAccounts(program, {
					commitment: "finalized",
					minContextSlot,
					withContext: true,
					filters: [
						{ memcmp: { offset: 0, bytes: base58(new TextEncoder().encode("VGGRT001")) } },
						{ memcmp: { offset: 16, bytes: walletAddress.toBase58() } },
					],
				}),
			signal,
		);
		aborted(signal);
		if (response.context.slot < minContextSlot)
			throw new Error("RPC returned a stale permission discovery snapshot");
		minContextSlot = response.context.slot;
		const seen = new Set<string>();
		const records: (PasskeyWalletPermissionSnapshot | PasskeyWalletNativePermissionSnapshot)[] = [];
		for (const { pubkey, account } of response.value) {
			permissionAccount(account, "Permission policy");
			if (seen.has(pubkey.toBase58()))
				throw new Error("RPC returned a duplicate permission policy");
			seen.add(pubkey.toBase58());
			if (
				account.data.length !== 1536 ||
				!equal(account.data.slice(0, 8), new TextEncoder().encode("VGGRT001")) ||
				!equal(account.data.slice(16, 48), walletAddress.toBytes())
			)
				throw new Error("Invalid discovered permission policy");
			const address = new PublicKey(account.data.slice(56, 88));
			if (!equal((await permissionAddresses(address)).policyAddress, pubkey.toBytes()))
				throw new Error("Noncanonical discovered permission PDA");
			const record = await readPermissionSnapshot(address, signal);
			if (record) records.push(record);
		}
		return Object.freeze(records);
	}
	function executeSignatureGrant(
		input: PasskeyWalletExecutionOptions & {
			signer: PasskeyWalletSignerConfiguration;
			instructions: readonly TransactionInstruction[];
		},
	) {
		const selected = signerConfiguration(input.signer);
		const instructions = snapshotExecutionInstructions(input.instructions);
		const { authority, signal } = input;
		const signerSecrets = (input.additionalSigners ?? []).map((key) =>
			Uint8Array.from(key.secretKey),
		);
		return mutate(async () =>
			executeVaultInstructions(
				instructions,
				{ authority, signal },
				await Promise.all(signerSecrets.map((secret) => Keypair.fromSecretKey(secret))),
				selected,
			),
		);
	}
	function grantSnapshot(
		snapshot: PasskeyWalletPermissionSnapshot | PasskeyWalletNativePermissionSnapshot,
	): PasskeyWalletGrantSnapshot {
		return "authority" in snapshot.signer
			? Object.freeze({ ...(snapshot as PasskeyWalletNativePermissionSnapshot), kind: "native" })
			: Object.freeze({ ...(snapshot as PasskeyWalletPermissionSnapshot), kind: "signature" });
	}
	async function executeOwnerInstructions(
		input: PasskeyWalletExecutionOptions & { instructions: readonly TransactionInstruction[] },
	) {
		const instructions = snapshotExecutionInstructions(input.instructions);
		const executionOptions = { authority: input.authority, signal: input.signal };
		const signerSecrets = (input.additionalSigners ?? []).map((key) =>
			Uint8Array.from(key.secretKey),
		);
		return mutate(async () =>
			executeVaultInstructions(
				instructions,
				executionOptions,
				await Promise.all(signerSecrets.map((secret) => Keypair.fromSecretKey(secret))),
			),
		);
	}
	const client: PasskeyWalletClient = {
		listRecoveries: () => recovery.list(),
		getRecovery: (id) => recovery.get(id),
		reconcileRecovery: (id) => mutate(() => recovery.reconcile(id), true),
		execute: (input) => {
			const authorization = input.authorization;
			if (authorization?.kind === "owner") return executeOwnerInstructions(input);
			if (authorization?.kind !== "grant")
				throw new TypeError("Execution requires owner or grant authorization");
			const proof = authorization.proof;
			if (proof?.kind === "signature")
				return executeSignatureGrant({ ...input, signer: proof.signer });
			if (proof?.kind === "native")
				return executeNativeGrant({
					...input,
					signerAddress: proof.signerAddress,
					authoritySigner: proof.authoritySigner,
				});
			throw new TypeError("Grant execution requires a signature or native proof");
		},
		createGrant: async (input) => {
			if (input.kind === "signature")
				return Object.freeze({ ...(await client.createPermissionGrant(input)), kind: "signature" });
			if (input.kind === "native")
				return Object.freeze({
					...(await client.createNativePermissionGrant(input)),
					kind: "native",
				});
			throw new TypeError("Grant kind must be signature or native");
		},
		getGrant: async (input) => {
			const snapshot = await readPermissionSnapshot(
				new PublicKey(input.signerAddress),
				input.signal,
			);
			return snapshot ? grantSnapshot(snapshot) : null;
		},
		listGrants: async (signal) => {
			return Object.freeze((await discoverPermissionGrants(signal)).map(grantSnapshot));
		},
		revokeGrant: (input) =>
			client.revokeScopedSigners({
				signerAddresses: [input.signerAddress],
				...(input.signal ? { signal: input.signal } : {}),
			}),
		enrollNativeAuthority,
		createNativePermissionGrant: async (input) => {
			const result = await enrollNativeAuthority(input);
			const signature = "signature" in result ? result.signature : undefined;
			return Object.freeze({ ...result, ...(signature ? { enrollmentSignature: signature } : {}) });
		},
		getNativePermissionGrant: (input) =>
			readNativePermission(new PublicKey(input.signerAddress), input.signal),
		listNativePermissionGrants,
		preflight: async (input) => {
			const authority = input.authority;
			const selected = input.signer
				? {
						address: new PublicKey(input.signer.signerAddress),
						adapter: getPasskeyWalletAlgorithmAdapter(input.signer.algorithm),
						publicKey: Uint8Array.from(input.signer.publicKey),
					}
				: undefined;
			const additionalAddresses = (input.additionalSigners ?? []).map((key) =>
				key.publicKey.toBase58(),
			);
			let calls: TransactionInstruction[] = [];
			let inputDenial: PreflightDenial | undefined;
			try {
				calls = snapshotExecutionInstructions(input.instructions);
			} catch (cause) {
				inputDenial = new PreflightDenial(
					"INVALID_INSTRUCTIONS",
					cause instanceof Error ? cause.message : "Instructions are invalid",
				);
			}
			const permission = selected ? await readPermission(selected.address, input.signal) : null;
			const context = permission ?? (await readPermissionControl(input.signal));
			const result = (denial?: PreflightDenial): PasskeyWalletPreflightAssessment =>
				Object.freeze({
					allowed: denial === undefined,
					...(denial ? { reason: denial.reason, message: denial.message } : {}),
					permission,
					observedSlot: context.observedSlot,
					chainTime: context.chainTime,
				});
			try {
				if (inputDenial) throw inputDenial;
				if ("parent" in context && context.parent.nonce === (1n << 64n) - 1n)
					throw new PreflightDenial("PERMISSION_INACTIVE", "Wallet nonce is exhausted");
				if (authority !== vault.toBase58())
					throw new PreflightDenial(
						"INVALID_INSTRUCTIONS",
						"Execution authority must equal the wallet vault",
					);
				const required = new Set<string>();
				for (const call of calls) {
					for (const key of call.keys) {
						if (key.isSigner && !key.pubkey.equals(vault) && !key.pubkey.equals(payerAddress))
							required.add(key.pubkey.toBase58());
					}
				}
				if (
					new Set(additionalAddresses).size !== additionalAddresses.length ||
					required.size !== additionalAddresses.length ||
					additionalAddresses.some((address) => !required.has(address))
				)
					throw new PreflightDenial(
						"INVALID_INSTRUCTIONS",
						"Additional signers must exactly match the approved external CPI signers",
					);
				if (selected) {
					if (permission) permissionCanExecute(permission, selected, calls);
					else
						throw new PreflightDenial(
							"POLICY_MISSING",
							"Grant execution requires an immutable scoped policy",
						);
				}
				const action = {
					instructions: calls.map((call) => ({
						targetProgram: call.programId.toBytes(),
						accounts: call.keys.map((key) => ({
							address: key.pubkey.toBytes(),
							isSigner: key.isSigner,
							isWritable: key.isWritable,
						})),
						data: call.data,
					})),
				};
				const common = {
					programAddress: program.toBytes(),
					walletAddress: walletAddress.toBytes(),
					vaultAddress: vault.toBytes(),
				};
				if (selected) {
					const signerAccounts = { ...common, signerAddress: selected.address.toBytes() };
					if (permission)
						await validateScopedBatchExecution({
							...signerAccounts,
							algorithm: selected.adapter.algorithm,
							policyAddress: new PublicKey(permission.policyAddress).toBytes(),
							controlAddress: new PublicKey(permission.controlAddress).toBytes(),
							action,
						});
				} else await validateRootBatchExecution({ ...common, action });
				if (permission?.permission.policy.mode === "direct-transfers")
					await preflightTransferAccounts(permission, calls, input.signal);
				return result();
			} catch (cause) {
				if (cause instanceof PreflightDenial) return result(cause);
				if (cause instanceof TypeError || cause instanceof RangeError)
					return result(new PreflightDenial("INVALID_INSTRUCTIONS", cause.message));
				throw cause;
			}
		},
		enrollScopedSigner: (input) => {
			const policy = decodePasskeyWalletPermissionPolicy(
				encodePasskeyWalletPermissionPolicy(input.policy),
			);
			assertPasskeyWalletPermissionPolicyV3(policy);
			const enroll = enrollment(input, policy),
				address = input.signer.publicKey;
			return mutate(async () => {
				const record = await enroll();
				const signature = "signature" in record ? record.signature : undefined;
				return Object.freeze({
					...(await confirmedPermission(signature, address, policy)),
					...(signature ? { signature } : {}),
				});
			});
		},
		createPermissionGrant: (input) => {
			const policy = decodePasskeyWalletPermissionPolicy(
				encodePasskeyWalletPermissionPolicy(input.policy),
			);
			assertPasskeyWalletPermissionPolicyV3(policy);
			// Only the combined operation pipelines confirmed dependencies. Activation
			// and its returned same-bank permission snapshot still require finality.
			const enroll = enrollment(input, policy, "confirmed"),
				selected = signerConfiguration(input.credential),
				address = input.signer.publicKey,
				signal = input.signal;
			if (
				!address.equals(selected.address) ||
				input.algorithm !== selected.adapter.algorithm ||
				!equal(input.publicKey, selected.publicKey)
			)
				throw new TypeError("Activation credential must match the exact enrolled signer and key");
			return mutate(async () => {
				const record = await enroll();
				const enrollmentSignature = "signature" in record ? record.signature : undefined;
				await confirmedPermission(enrollmentSignature, address, policy, "confirmed");
				const activationSignature = await activateSelected(selected, signal, "confirmed");
				return Object.freeze({
					...(await confirmedPermission(activationSignature, address, policy)),
					...(enrollmentSignature ? { enrollmentSignature } : {}),
					...(activationSignature ? { activationSignature } : {}),
				});
			});
		},
		getPermissionGrant: (input) => readPermission(new PublicKey(input.signerAddress), input.signal),
		listPermissionGrants: async (signal) =>
			Object.freeze(
				(await discoverPermissionGrants(signal)).filter(
					(record): record is PasskeyWalletPermissionSnapshot => !("authority" in record.signer),
				),
			),
		revokeScopedSigners: (input) => {
			const addresses = sortedPermissionSigners(input.signerAddresses),
				signal = input.signal;
			return mutate(() => managePermissions(19, addresses, payerAddress, signal));
		},
		revokeAllScoped: (signal) =>
			mutate(async () => (await managePermissions(21, [], payerAddress, signal))!),
		closeInactivePolicies: (input) => {
			const addresses = sortedPermissionSigners(input.signerAddresses),
				refund = new PublicKey(input.refundAddress ?? payerAddress.toBase58()),
				signal = input.signal;
			return mutate(() => managePermissions(20, addresses, refund, signal));
		},
		...createPasskeyWalletSubaccountClient({
			program,
			wallet: walletAddress,
			vault,
			payer: payerAddress,
			mutate,
			activatedState,
			readAccount: async (address, signal) => {
				aborted(signal);
				const account = await connection.getAccountInfo(address, {
					commitment: "confirmed",
					minContextSlot,
				});
				aborted(signal);
				return account;
			},
			listAccounts: async (signal) => {
				aborted(signal);
				const response = await connection.getProgramAccounts(program, {
					commitment: "confirmed",
					minContextSlot,
					withContext: true,
					filters: [
						{ dataSize: 128 },
						{ memcmp: { offset: 0, bytes: base58(new TextEncoder().encode("VGSUB001")) } },
						{ memcmp: { offset: 16, bytes: walletAddress.toBase58() } },
					],
				});
				aborted(signal);
				if (response.context.slot < minContextSlot)
					throw new Error("RPC returned a stale subaccount discovery snapshot");
				minContextSlot = response.context.slot;
				return response.value;
			},
			rent: async (size, signal) => {
				aborted(signal);
				const rent = await connection.getMinimumBalanceForRentExemption(size);
				aborted(signal);
				return rent;
			},
			authorize: async (request) =>
				approveRoot(
					await signerAuthorization(
						request.parentState,
						request.kind,
						request.action,
						request.signal,
					),
					(content) => request.build(content),
					request.signal,
					undefined,
					request.additionalSigners,
					undefined,
					{
						prefix: request.prefix,
						validate: request.validate,
						kind:
							request.kind === 40
								? "createSubaccount"
								: request.kind === 41
									? "setSubaccountEnabled"
									: "executeSubaccount",
					},
				),
		}),
		listSigners: async (signal) => {
			const parent = await activatedState(signal);
			aborted(signal);
			const response = await connection.getProgramAccounts(program, {
				commitment: "confirmed",
				minContextSlot,
				withContext: true,
				filters: [
					{ memcmp: { offset: 0, bytes: base58(new TextEncoder().encode("VGSIG001")) } },
					{ memcmp: { offset: 288, bytes: walletAddress.toBase58() } },
				],
			});
			aborted(signal);
			if (response.context.slot < minContextSlot)
				throw new Error("RPC returned a stale signer discovery snapshot");
			const addresses = new Set<string>();
			const records: PasskeyWalletSignerSnapshot[] = [];
			for (const { pubkey, account } of response.value) {
				const address = pubkey.toBase58();
				if (addresses.has(address)) throw new Error("RPC returned a duplicate signer record");
				addresses.add(address);
				if (!account.owner.equals(program) || account.executable)
					throw new Error("Signer record has the wrong owner or executable flag");
				if (account.data[12] === 4) {
					decodePasskeyWalletNativeAuthorityState(account.data, {
						walletAddress: walletAddress.toBytes(),
						walletState: parent,
					});
					continue;
				}
				records.push(
					Object.freeze({
						...decodePasskeyWalletSignerState(account.data, {
							walletAddress: walletAddress.toBytes(),
							walletState: parent,
						}),
						signerAddress: address,
					}),
				);
			}
			minContextSlot = response.context.slot;
			return Object.freeze(records);
		},
		getSigner: async (input) => {
			const address = new PublicKey(input.signerAddress);
			const signal = input.signal;
			return readSigner(address, await activatedState(signal), signal);
		},
		activateSigner: (input) => {
			const selected = signerConfiguration(input);
			return mutate(() => activateSelected(selected, input.signal));
		},
		revokeSigner: (input) => {
			const address = new PublicKey(input.signerAddress);
			const signal = input.signal;
			return mutate(async () => {
				const parent = await activatedState(signal);
				const record = await readAuthorityRecord(address, parent, signal);
				if (!record) throw new Error("Signer record does not exist");
				if (record.status === "revoked") return undefined;
				if (record.status === "prepared")
					throw new Error(
						"Prepared signers have no grant authority; close the prepared record instead",
					);
				const common = {
					programAddress: program.toBytes(),
					walletAddress: walletAddress.toBytes(),
					signerAddress: address.toBytes(),
				};
				const signature = await approveRoot(
					await signerAuthorization(
						parent,
						13,
						encodePasskeyWalletRevokeSignerAction(common),
						signal,
					),
					(content) =>
						createPasskeyWalletInlineRevokeSignerInstruction({
							...common,
							authorizationPayload: content,
						}),
					signal,
					undefined,
					[],
					undefined,
					{
						kind: "revokeSigner",
						validate: async () => {
							const latest = await readAuthorityRecord(
								address,
								await activatedState(signal),
								signal,
							);
							if (!latest || latest.status === "revoked" || !sameAuthorityIdentity(latest, record))
								throw new Error("Signer changed while preparing revocation");
						},
					},
				);
				try {
					const latest = await readAuthorityRecord(address, await activatedState(signal), signal);
					if (latest?.status !== "revoked" || !sameAuthorityIdentity(latest, record))
						throw new Error("Confirmed revocation has no matching revoked signer");
				} catch (cause) {
					throw new PasskeyWalletTransactionError(
						"Revocation confirmed but its state could not be verified",
						signature,
						"confirmed",
						cause,
					);
				}
				return signature;
			});
		},
		executeTransaction: async (input) => {
			const transaction = snapshotUnsignedTransaction(input.transaction);
			const executionOptions = { authority: input.authority, signal: input.signal };
			const signerSecrets = (input.additionalSigners ?? []).map((key) =>
				Uint8Array.from(key.secretKey),
			);
			return mutate(async () => {
				if (executionOptions.authority !== vault.toBase58())
					throw new TypeError("Execution authority must equal the wallet vault");
				const [, signers, instructions] = await Promise.all([
					deployment(executionOptions.signal),
					Promise.all(signerSecrets.map((secret) => Keypair.fromSecretKey(secret))),
					importExecutionInstructions(transaction, async (key) => {
						aborted(executionOptions.signal);
						const result = await connection.getAddressLookupTable(key, {
							commitment: "confirmed",
							minContextSlot,
						});
						aborted(executionOptions.signal);
						if (
							result.context.slot < minContextSlot ||
							!result.value ||
							!result.value.key.equals(key)
						)
							throw new Error("RPC did not return the required address lookup table");
						return result.value;
					}),
				]);
				return executeVaultInstructions(instructions, executionOptions, signers);
			});
		},
		vaultAddress: vault.toBase58(),
		walletStateAddress: walletAddress.toBase58(),
		programAddress: program.toBase58(),
		reconcileTransaction: async (input) => {
			const { signature, lastValidBlockHeight, signal } = input;
			if (
				input.requiredCommitment !== undefined &&
				input.requiredCommitment !== "confirmed" &&
				input.requiredCommitment !== "finalized"
			)
				throw new TypeError("Required commitment must be confirmed or finalized");
			const retained =
				submittedTransaction?.signature === signature ? submittedTransaction : undefined;
			if (retained?.requiredCommitment === "finalized" && input.requiredCommitment === "confirmed")
				throw new TypeError("Required commitment cannot downgrade the blocked transaction");
			const requiredCommitment =
				input.requiredCommitment ?? retained?.requiredCommitment ?? "finalized";
			if (
				!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature) ||
				typeof lastValidBlockHeight !== "bigint" ||
				lastValidBlockHeight < 0n
			)
				throw new TypeError(
					"Provide a transaction signature and nonnegative last valid block height",
				);
			if (
				uncertain === signature &&
				submittedTransaction?.signature === signature &&
				lastValidBlockHeight !== submittedTransaction.lastValidBlockHeight
			)
				throw new Error("Last valid block height does not match the blocked transaction");
			const terminal = (outcome: "confirmed" | "failed") => {
				if (uncertain === signature) uncertain = undefined;
				if (submittedTransaction?.signature === signature) submittedTransaction = undefined;
				return outcome;
			};
			const readStatus = async () => {
				aborted(signal);
				const response = await connection.getSignatureStatuses([signature], {
					searchTransactionHistory: true,
				});
				aborted(signal);
				if (
					response.value.length !== 1 ||
					typeof response.context.slot !== "bigint" ||
					response.context.slot < minContextSlot
				)
					throw new Error("RPC returned an invalid transaction status snapshot");
				const status = response.value[0];
				if (
					status &&
					(typeof status.slot !== "bigint" ||
						status.slot < 0n ||
						status.slot > response.context.slot ||
						(status.err !== null &&
							typeof status.err !== "string" &&
							(typeof status.err !== "object" || Array.isArray(status.err))))
				)
					throw new Error("RPC returned an invalid transaction status");
				return status;
			};
			let status = await readStatus();
			if (status === null) {
				const height = await finalizedRpc(
					() =>
						connection.getBlockHeight({
							commitment: "finalized",
							minContextSlot,
						}),
					signal,
				);
				aborted(signal);
				if (typeof height !== "bigint" || height < 0n)
					throw new Error("RPC returned an invalid finalized block height");
				if (height <= lastValidBlockHeight) return "pending";
				// Check history after observing expiry so a transaction that landed during
				// the first status read is not mistaken for a dropped transaction.
				status = await readStatus();
				if (status === null) {
					return terminal("failed");
				}
			}
			if (
				!status ||
				status.err === undefined ||
				typeof status.slot !== "bigint" ||
				status.slot < 0n ||
				!["processed", "confirmed", "finalized"].includes(status.confirmationStatus ?? "")
			)
				throw new Error("RPC returned an invalid transaction status");
			if (requiredCommitment === "finalized" && status.confirmationStatus !== "finalized")
				return "pending";
			if (status.confirmationStatus !== "confirmed" && status.confirmationStatus !== "finalized")
				return "pending";
			minContextSlot = status.slot > minContextSlot ? status.slot : minContextSlot;
			return terminal(status.err === null ? "confirmed" : "failed");
		},
		initialize: (signal?: AbortSignal) => mutate(() => initializeWallet(signal)),
		activate: (signal?: AbortSignal) =>
			mutate(async () => {
				await deployment(signal);
				const before = await state(signal);
				if (before?.activated) return undefined;
				if (!before) requireInitializationSigner();
				aborted(signal);
				const slot = await connection.getSlot({ commitment: "confirmed", minContextSlot });
				aborted(signal);
				const time = await connection.getBlockTime(slot);
				if (time === null) throw new Error("RPC did not provide the on-chain time");
				const action = await encodePasskeyWalletActivationAction({
					domain,
					rpIdHash,
					origins,

					algorithm,
					publicKey,
					genesisHash: new PublicKey(genesisHash).toBytes(),
					ceremonyContext: crypto.getRandomValues(new Uint8Array(32)),
				});
				const signature = await approveRoot(
					{
						programAddress: program.toBytes(),
						walletAddress: walletAddress.toBytes(),
						domain,
						nonce: before?.nonce ?? 0n,
						expiry: BigInt(time) + 300n,
						kind: 9,
						action,
					},
					(content) =>
						createPasskeyWalletInlineActivateInstruction({
							programAddress: program.toBytes(),
							walletAddress: walletAddress.toBytes(),
							authorizationPayload: content,
						}),
					signal,
					() => initializeWallet(signal),
				);
				try {
					if (!(await state(signal))?.activated)
						throw new Error("Confirmed activation has no activated wallet state");
				} catch (cause) {
					throw new PasskeyWalletTransactionError(
						"Activation confirmed but its state could not be verified",
						signature,
						"confirmed",
						cause,
					);
				}
				return signature;
			}),
		getBalance: async () => {
			await deployment();
			await state();
			return connection.getBalance(vault, { commitment: "confirmed", minContextSlot });
		},
		getWalletState: async (signal) => {
			aborted(signal);
			await deployment(signal);
			const response = await connection.getMultipleAccountsInfoAndContext(
				[walletAddress, SYSVAR_CLOCK_PUBKEY],
				{ commitment: "confirmed", minContextSlot },
			);
			aborted(signal);
			if (
				typeof response.context?.slot !== "bigint" ||
				response.context.slot < minContextSlot ||
				!Array.isArray(response.value) ||
				response.value.length !== 2
			)
				throw new Error("RPC returned an invalid wallet snapshot");
			const decoded = validateState(response.value[0] ?? null);
			if (!decoded) throw new Error("Initialize the passkey wallet before reading its state");
			const chainTime = permissionClock(response.value[1]);
			minContextSlot = response.context.slot;
			return Object.freeze({
				programAddress: program.toBase58(),
				walletStateAddress: walletAddress.toBase58(),
				genesisHash,
				observedSlot: response.context.slot,
				nonce: decoded.nonce,
				chainTime,
				state: decoded,
			});
		},
		requestAirdrop: () =>
			mutate(async () => {
				await deployment();
				await state();
				let signature: string;
				try {
					signature = await connection.requestAirdrop(vault, 1_000_000_000, "confirmed");
				} catch (cause) {
					unknownAirdrop = true;
					throw new Error(
						"Airdrop request did not return a signature; check the vault before requesting again",
						{ cause },
					);
				}
				if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)) {
					unknownAirdrop = true;
					throw new Error("Faucet returned an invalid signature; the airdrop outcome is unknown");
				}
				await confirm(signature);
				return signature;
			}),
		sendSol: (input: Parameters<PasskeyWalletClient["sendSol"]>[0]) => {
			const { signal, amount: value, recipient: recipientAddress } = input;
			return mutate(async () => {
				aborted(signal);
				const amount = parseAmount(value);
				const recipient = new PublicKey(recipientAddress);
				if (recipient.equals(vault) || recipient.equals(walletAddress) || recipient.equals(program))
					throw new Error("Choose a recipient other than the wallet, vault or program");
				const before = await activatedState(signal);
				const transfer = SystemProgram.transfer({
					fromPubkey: vault,
					toPubkey: recipient,
					lamports: amount,
				});
				const action = {
					targetProgram: SystemProgram.programId.toBytes(),
					accounts: transfer.keys.map((key) => ({
						address: key.pubkey.toBytes(),
						isSigner: key.isSigner,
						isWritable: key.isWritable,
					})),
					data: transfer.data,
				};
				aborted(signal);
				const slot = await connection.getSlot({ commitment: "confirmed", minContextSlot });
				aborted(signal);
				const time = await connection.getBlockTime(slot);
				if (time === null) throw new Error("RPC did not provide the on-chain time");
				const authorization = {
					programAddress: program.toBytes(),
					walletAddress: walletAddress.toBytes(),
					domain,
					nonce: before.nonce,
					expiry: BigInt(time) + 300n,
					kind: 2 as const,
					action: encodePasskeyWalletCpiAction(action),
				};
				return approveRoot(
					authorization,
					(content) =>
						createPasskeyWalletInlineExecuteInstruction({
							programAddress: program.toBytes(),
							walletAddress: walletAddress.toBytes(),
							vaultAddress: vault.toBytes(),
							action,
							authorizationPayload: content,
						}),
					signal,
				);
			});
		},
	};
	return Object.freeze(client);
}
function toInstruction(instruction: PasskeyWalletInstruction): TransactionInstruction {
	return new TransactionInstruction({
		programId: new PublicKey(instruction.programAddress),
		keys: instruction.accounts.map((key) => ({
			pubkey: new PublicKey(key.address),
			isSigner: key.isSigner,
			isWritable: key.isWritable,
		})),
		data: instruction.data,
	});
}
function aborted(signal?: AbortSignal): void {
	if (signal?.aborted) throw new DOMException("Wallet operation cancelled", "AbortError");
}
function parseAmount(value: string): bigint {
	if (typeof value !== "string" || !/^(0|[1-9]\d*)(?:\.\d+)?$/.test(value))
		throw new Error("Enter a SOL amount with up to 9 nonzero decimal places");
	let amount: bigint;
	try {
		amount = sol(value);
	} catch (cause) {
		throw new Error(
			"Enter a SOL amount with up to 9 nonzero decimal places that fits u64 lamports",
			{ cause },
		);
	}
	if (amount <= 0n) throw new Error("SOL amount must be positive and fit u64 lamports");
	return amount;
}

function base58(value: Uint8Array): string {
	let number = 0n;
	for (const byte of value) number = (number << 8n) | BigInt(byte);
	let result = "";
	while (number) {
		result = BASE58[Number(number % 58n)]! + result;
		number /= 58n;
	}
	for (const byte of value) {
		if (byte) break;
		result = `1${result}`;
	}
	return result;
}

function compute(): TransactionInstruction {
	return ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 });
}
