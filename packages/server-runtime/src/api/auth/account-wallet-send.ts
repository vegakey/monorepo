import { createHash, ECDH } from "node:crypto";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import {
	Keypair,
	PublicKey,
	SystemProgram,
	Connection,
	TransactionInstruction,
	VersionedTransaction,
	SYSVAR_CLOCK_PUBKEY,
} from "@solana/web3.js";
import {
	AccountWalletUnsupportedJournalError,
	assertAccountWalletChainDeployment,
	validateAccountWalletChainDeployment,
	validateAccountWalletChainState,
	type AccountWalletChainConfig,
	type AccountWalletChainAlgorithm,
} from "./account-wallet-chain";
import {
	accountWalletMessage,
	validateAccountWalletMessage,
	validateAccountWalletTransaction,
	requireAccountWalletV1,
} from "./account-wallet-transaction";
import {
	PasskeyWalletAlgorithm,
	createPasskeyWalletChallenge,
	createPasskeyWalletInlineExecuteInstruction,
	encodePasskeyWalletAuthorization,
	encodePasskeyWalletEs256Authorization,
	createPasskeyWalletEs256VerifyInstruction,
	withPasskeyWalletEs256InstructionsSysvar,
	encodePasskeyWalletCpiAction,
	encodePasskeyWalletRevokeScopedSignersAction,
	createPasskeyWalletInlineRevokeScopedSignersInstruction,
	encodePasskeyWalletEnrollScopedSignerAction,
	createPasskeyWalletInlineEnrollScopedSignerInstruction,
	decodePasskeyWalletPermissionPolicy,
	getPasskeyWalletAlgorithmAdapter,
	hashPasskeyWalletPermissionPolicy,
	getPasskeyWalletPermissionSeeds,
	getPasskeyWalletPermissionControlSeeds,
	type PasskeyWalletInstruction,
} from "@vegakey/sdk/passkey-wallet";
import {
	readAccountWalletPermissions,
	type AccountWalletPermissionSnapshot,
} from "./account-wallet-permissions";
import { fetchAccountWalletRpc } from "./account-wallet-rpc";

export interface AccountWalletRevokeTarget {
	signerAddress: string;
	policyAddress: string;
	grantId: string;
	policyHash: string;
}
export interface AccountWalletRevokeInput extends AccountWalletRevokeTarget {
	origin: string;
}

export interface AccountWalletCreateGrant {
	publicKey: string;
	signerAddress: string;
	policyAddress: string;
	policyBase64: string;
	policyHash: string;
}
export interface AccountWalletCreateInput {
	publicKey: string;
	policyBase64: string;
	origin: string;
}
/** The record key allocates an account. It is never the delegated signing key. */
interface AccountWalletCreateRecord extends AccountWalletCreateGrant {
	controlAddress: string;
	recordSecretBase64: string;
	recordRentLamports: string;
}
export function accountWalletCreatedGrant(
	intent: AccountWalletSendIntent,
): AccountWalletCreateGrant {
	if (intent.action !== "create" || !intent.create)
		throw new Error("Wallet create action is required.");
	const { publicKey, signerAddress, policyAddress, policyBase64, policyHash } = intent.create;
	return { publicKey, signerAddress, policyAddress, policyBase64, policyHash };
}

/** Secrets and journals are server-only. Never return this object to a browser. */
export interface AccountWalletSendState {
	/** Omission retains the ML-DSA default used by existing inline journals. */
	algorithm?: AccountWalletChainAlgorithm;
	/** Required to equal inline before this persisted wallet can be used. */
	proofTransport?: "inline";
	walletAddress: string;
	vaultAddress: string;
	rawPublicKeyBase64: string;
	rpId: string;
	origins: readonly string[];
	domain: string;
	programAddress: string;
	genesisHash: string;
	rpcUrl: string;
	payerAddress: string;
}

export interface AccountWalletSendTransaction {
	signature: string;
	wireBase64: string;
	lastValidBlockHeight: string;
}

export interface AccountWalletSendIntent {
	version: 1;
	/** Omission means send. Root mutations share one durable proof and wire journal. */
	action?: "send" | "revoke" | "create";
	revoke?: AccountWalletRevokeTarget;
	create?: AccountWalletCreateRecord;
	/** Missing only on previously prepared ML-DSA sends. */
	algorithm?: AccountWalletChainAlgorithm;
	/** Retained records without an explicit inline marker cannot be resumed. */
	proofTransport?: "inline";
	binding: string;
	recipient: string;
	lamports: string;
	origin: string;
	nonce: string;
	expiry: string;
	challenge: string;
	/** Original signed WebAuthn bytes in the program authorization envelope. */
	authorizationBase64?: string;
	/** Binds original browser signature bytes, including DER before ES256 normalization. */
	nativeAssertionHash?: string;
	journal: {
		step: string;
		transaction: AccountWalletSendTransaction;
		finalized?: true;
	}[];
}
export interface AccountWalletRevokeIntent extends AccountWalletSendIntent {
	action: "revoke";
	revoke: AccountWalletRevokeTarget;
}

/** Implementations use the configured deployment and validate finalized wallet state. */
export interface AccountWalletSendTransport {
	payerAddress: PublicKey;
	/** Reconstruct retained signed messages from the immutable approved operation. */
	validateJournal?(intent: AccountWalletSendIntent): Promise<void>;
	/** Check format before entering an ambiguous broadcast failure boundary. */
	assertCanBroadcast?(transaction: AccountWalletSendTransaction): void;
	/** Verifies executable program, owner, root key, domain, RP, origins and vault derivation. */
	readState(): Promise<{ nonce: bigint; ownerSequence: bigint; chainTime: bigint }>;
	/** Verified finalized authority only, with no display metadata enrichment. */
	readPermissions?(): Promise<AccountWalletPermissionSnapshot>;
	/** Exact signature's finalized err:null slot, available after reconcile confirms it. */
	finalizedSignatureSlot?(transaction: AccountWalletSendTransaction): Promise<string | null>;
	getSignerRent?(): Promise<bigint>;
	/** Signs only. It must never broadcast. */
	build(
		instructions: TransactionInstruction[],
		signers: Keypair[],
	): Promise<AccountWalletSendTransaction>;
	/** Exact signature history at finalized commitment, with finalized height for expiry. */
	reconcile(
		transaction: AccountWalletSendTransaction,
	): Promise<"confirmed" | "pending" | "failed" | "expired">;
	/** Broadcasts only the supplied signed bytes. */
	broadcast(transaction: AccountWalletSendTransaction): Promise<void>;
}

export type SaveAccountWalletSend = (next: AccountWalletSendIntent) => Promise<void>;
export type AccountWalletSendResult = {
	status: "confirmed" | "pending";
	signature?: string;
	observedSlot?: string;
	finalizedSlot?: string;
	snapshot?: AccountWalletPermissionSnapshot;
};

export class AccountWalletFreshApprovalRequired extends Error {
	readonly code = "wallet_fresh_approval_required";
	constructor(message = "Request a new native approval before continuing.") {
		super(message);
		this.name = "AccountWalletFreshApprovalRequired";
	}
}

export class AccountWalletGrantValidationError extends Error {
	readonly code = "invalid_wallet_grant";
}

function decode(value: string): Uint8Array {
	const bytes = Buffer.from(value, "base64");
	if (bytes.toString("base64") !== value) throw new Error("Invalid wallet base64 value.");
	return new Uint8Array(bytes);
}

function assertionBytes(value: string): Uint8Array {
	const bytes = Buffer.from(value, "base64url");
	if (!value || bytes.toString("base64url") !== value)
		throw new Error("Invalid native assertion encoding.");
	return new Uint8Array(bytes);
}

function hash(value: string): string {
	return createHash("sha256").update(value).digest("base64url");
}

function rootAlgorithm(state: {
	algorithm?: AccountWalletChainAlgorithm;
}): PasskeyWalletAlgorithm.Es256 | PasskeyWalletAlgorithm.MlDsa44 {
	const algorithm = state.algorithm ?? "ml-dsa-44";
	if (algorithm !== "es256" && algorithm !== "ml-dsa-44")
		throw new Error("Unsupported wallet root algorithm.");
	return algorithm === "es256" ? PasskeyWalletAlgorithm.Es256 : PasskeyWalletAlgorithm.MlDsa44;
}

function binding(state: AccountWalletSendState): string {
	// Preserve hashes in existing ML-DSA journals when state metadata becomes explicit.
	const algorithm = rootAlgorithm(state);
	return hash(
		JSON.stringify([
			state.walletAddress,
			state.vaultAddress,
			state.rawPublicKeyBase64,
			state.rpId,
			state.origins,
			state.domain,
			state.programAddress,
			state.genesisHash,
			state.rpcUrl,
			state.payerAddress,
			...(algorithm === "es256" ? [algorithm] : []),
			proofTransport(state),
		]),
	);
}

function proofTransport(value: { proofTransport?: unknown }): "inline" {
	const activation = "activation" in value ? value.activation : undefined;
	const records = [value, ...(activation && typeof activation === "object" ? [activation] : [])];
	if (
		value.proofTransport !== "inline" ||
		records.some((record) =>
			["payloadAddress", "payloadSecretBase64"].some(
				(key) => key in record && (record as Record<string, unknown>)[key] !== undefined,
			),
		)
	)
		throw new AccountWalletUnsupportedJournalError(
			"This retained wallet operation does not use inline proofs. Keep its transaction journal and resolve its outcome before requesting a new approval.",
		);
	return "inline";
}

function assertInlineIntent(intent: AccountWalletSendIntent): void {
	proofTransport(intent);
	if (intent.journal.length > 1 || intent.journal.some((entry) => entry.step !== "execute"))
		throw new AccountWalletUnsupportedJournalError(
			"This retained wallet journal contains obsolete proof work. Keep its transaction journal and resolve its outcome before requesting a new approval.",
		);
}

function lamports(amount: string): bigint {
	if (
		typeof amount !== "string" ||
		!/^(0|[1-9]\d*)(?:\.\d{1,9})?$/.test(amount) ||
		amount.length > 30
	)
		throw new Error("Enter a SOL amount with up to 9 decimal places.");
	const [whole, fraction = ""] = amount.split(".");
	const value = BigInt(whole!) * 1_000_000_000n + BigInt(fraction.padEnd(9, "0"));
	if (value <= 0n || value > 0xffffffffffffffffn)
		throw new Error("SOL amount must be positive and fit u64 lamports.");
	return value;
}

function action(state: AccountWalletSendState, recipient: string, amount: bigint) {
	const destination = new PublicKey(recipient);
	if (
		destination.toBase58() !== recipient ||
		[
			state.vaultAddress,
			state.walletAddress,
			state.programAddress,
			SystemProgram.programId.toBase58(),
		].includes(recipient)
	)
		throw new Error("Choose a valid recipient other than the wallet, vault or program.");
	const transfer = SystemProgram.transfer({
		fromPubkey: new PublicKey(state.vaultAddress),
		toPubkey: destination,
		lamports: amount,
	});
	return {
		targetProgram: SystemProgram.programId.toBytes(),
		accounts: transfer.keys.map((key) => ({
			address: key.pubkey.toBytes(),
			isSigner: key.isSigner,
			isWritable: key.isWritable,
		})),
		data: transfer.data,
	};
}

function authorization(state: AccountWalletSendState, intent: AccountWalletSendIntent) {
	if (intent.action === "create") {
		const record = intent.create;
		if (
			!record ||
			intent.revoke !== undefined ||
			intent.recipient !== "" ||
			intent.lamports !== "0"
		)
			throw new Error("Invalid wallet create action.");
		return {
			programAddress: new PublicKey(state.programAddress).toBytes(),
			walletAddress: new PublicKey(state.walletAddress).toBytes(),
			domain: decode(state.domain),
			nonce: BigInt(intent.nonce),
			expiry: BigInt(intent.expiry),
			kind: 18 as const,
			action: enrollmentAction(record, intent.nonce),
		};
	}
	if (intent.create !== undefined) throw new Error("Invalid wallet action.");
	if (intent.action === "revoke") {
		const target = revokeTarget(intent.revoke);
		if (intent.recipient !== "" || intent.lamports !== "0")
			throw new Error("Invalid wallet revoke action.");
		return {
			programAddress: new PublicKey(state.programAddress).toBytes(),
			walletAddress: new PublicKey(state.walletAddress).toBytes(),
			domain: decode(state.domain),
			nonce: BigInt(intent.nonce),
			expiry: BigInt(intent.expiry),
			kind: 19 as const,
			action: encodePasskeyWalletRevokeScopedSignersAction({
				signerAddresses: [new PublicKey(target.signerAddress).toBytes()],
			}),
		};
	}
	if ((intent.action !== undefined && intent.action !== "send") || intent.revoke !== undefined)
		throw new Error("Invalid wallet action.");
	if (
		!/^(0|[1-9]\d*)$/.test(intent.lamports) ||
		BigInt(intent.lamports) <= 0n ||
		BigInt(intent.lamports) > 0xffffffffffffffffn
	)
		throw new Error("Invalid wallet send amount.");
	return {
		programAddress: new PublicKey(state.programAddress).toBytes(),
		walletAddress: new PublicKey(state.walletAddress).toBytes(),
		domain: decode(state.domain),
		nonce: BigInt(intent.nonce),
		expiry: BigInt(intent.expiry),
		kind: 2 as const,
		action: encodePasskeyWalletCpiAction(action(state, intent.recipient, BigInt(intent.lamports))),
	};
}

function revokeTarget(value: AccountWalletRevokeTarget | undefined): AccountWalletRevokeTarget {
	if (
		!value ||
		new PublicKey(value.signerAddress).toBase58() !== value.signerAddress ||
		new PublicKey(value.policyAddress).toBase58() !== value.policyAddress ||
		!/^(0|[1-9]\d*)$/.test(value.grantId) ||
		BigInt(value.grantId) > 0xffffffffffffffffn ||
		!/^[0-9a-f]{64}$/.test(value.policyHash)
	)
		throw new Error("Invalid wallet revoke target.");
	return value;
}

function intentBinding(state: AccountWalletSendState, intent: AccountWalletSendIntent): string {
	if (intent.action === "create") {
		if (!intent.create) throw new Error("Missing wallet create record.");
		const record = intent.create;
		return hash(
			JSON.stringify([
				binding(state),
				"create",
				record.signerAddress,
				record.policyAddress,
				record.policyBase64,
				record.policyHash,
				record.publicKey,
				record.controlAddress,
				record.recordSecretBase64,
				record.recordRentLamports,
			]),
		);
	}
	if (intent.action !== "revoke") return binding(state);
	const target = revokeTarget(intent.revoke);
	return hash(
		JSON.stringify([
			binding(state),
			"revoke",
			target.signerAddress,
			target.policyAddress,
			target.grantId,
			target.policyHash,
		]),
	);
}

/** Journal reconstruction accepts only the current policy contract. */
function decodePolicy(encoded: string) {
	const policy = decodePasskeyWalletPermissionPolicy(decode(encoded));
	if (policy.version !== 3) throw new Error("Unsupported permission policy version.");
	return policy;
}
function enrollmentAction(record: NonNullable<AccountWalletSendIntent["create"]>, nonce: string) {
	const policy = decodePolicy(record.policyBase64);
	const input = {
		signerAddress: new PublicKey(record.signerAddress).toBytes(),
		grantId: BigInt(nonce),
		algorithm: PasskeyWalletAlgorithm.Es256 as const,
		publicKey: decode(record.publicKey),
	};
	return encodePasskeyWalletEnrollScopedSignerAction({ ...input, policy });
}

function createPolicy(encoded: string) {
	let policy;
	try {
		policy = decodePolicy(encoded);
	} catch {
		throw new AccountWalletGrantValidationError("Supply a canonical permission policy.");
	}
	if (policy.version !== 3 || policy.mode === "full-execution" || policy.maxTransactions === 0n)
		throw new AccountWalletGrantValidationError(
			"Choose direct transfers or trusted programs with a finite transaction limit.",
		);
	return policy;
}

async function createSnapshot(
	transport: AccountWalletSendTransport,
	intent: AccountWalletSendIntent,
) {
	if (!transport.readPermissions || !intent.create)
		throw new Error("Wallet create authority is unavailable.");
	const snapshot = await transport.readPermissions();
	if (!/^(0|[1-9]\d*)$/.test(snapshot.chainTime) || !/^(0|[1-9]\d*)$/.test(snapshot.observedSlot))
		throw new Error("Invalid finalized permission clock.");
	const policy = decodePolicy(intent.create.policyBase64);
	if (policy.validUntil <= BigInt(snapshot.chainTime))
		throw new AccountWalletFreshApprovalRequired(
			"The permission policy expired. Request a new approval.",
		);
	if (
		snapshot.grants.some(
			(grant) =>
				grant.signerAddress === intent.create!.signerAddress ||
				grant.policyAddress === intent.create!.policyAddress,
		)
	)
		throw new AccountWalletFreshApprovalRequired(
			"The signer record already exists. Check its retained enrollment.",
		);
	return snapshot;
}

async function revokeSnapshot(
	transport: AccountWalletSendTransport,
	intent: AccountWalletSendIntent,
	terminalIfUnavailable = false,
	minObservedSlot?: string,
) {
	if (!transport.readPermissions) throw new Error("Wallet revoke authority is unavailable.");
	const target = revokeTarget(intent.revoke);
	const snapshot = await transport.readPermissions();
	if (
		minObservedSlot !== undefined &&
		(!/^(0|[1-9]\d*)$/.test(snapshot.observedSlot) ||
			BigInt(snapshot.observedSlot) < BigInt(minObservedSlot))
	)
		throw new Error("Finalized revoke is not reflected in both permission accounts.");
	const matches = snapshot.grants.filter((grant) => grant.signerAddress === target.signerAddress);
	const grant = matches[0];
	if (
		matches.length !== 1 ||
		!grant ||
		grant.policyAddress !== target.policyAddress ||
		grant.grantId !== target.grantId ||
		grant.policyHash !== target.policyHash
	)
		throw new (terminalIfUnavailable ? AccountWalletFreshApprovalRequired : Error)(
			"Wallet revoke target does not match finalized permission authority.",
		);
	return { snapshot, grant };
}

/** The approved nonce belongs to the owner lane only for revocation. */
function approvalNonce(
	snapshot: { nonce: bigint; ownerSequence: bigint },
	intent: AccountWalletSendIntent,
): bigint {
	return intent.action === "revoke" ? snapshot.ownerSequence : snapshot.nonce;
}

async function confirmedResult(
	transport: AccountWalletSendTransport,
	intent: AccountWalletSendIntent,
	transaction: AccountWalletSendTransaction,
): Promise<AccountWalletSendResult> {
	const latest = await transport.readState();
	if (approvalNonce(latest, intent) <= BigInt(intent.nonce))
		throw new Error("Finalized wallet action did not advance the wallet nonce.");
	if (intent.action === "create") {
		if (!transport.finalizedSignatureSlot || !transport.readPermissions || !intent.create)
			throw new Error("Wallet enrollment finality is unavailable.");
		const finalizedSlot = await transport.finalizedSignatureSlot(transaction);
		if (finalizedSlot === null || !/^(0|[1-9]\d*)$/.test(finalizedSlot))
			throw new Error("Wallet enrollment signature is not finalized successfully.");
		const snapshot = await transport.readPermissions();
		const record = intent.create;
		const matches = snapshot.grants.filter((grant) => grant.signerAddress === record.signerAddress);
		const grant = matches[0];
		if (
			!/^(0|[1-9]\d*)$/.test(snapshot.observedSlot) ||
			BigInt(snapshot.observedSlot) < BigInt(finalizedSlot)
		)
			throw new Error("Finalized enrollment is not reflected in both permission accounts.");
		if (
			matches.length !== 1 ||
			!grant ||
			grant.policyAddress !== record.policyAddress ||
			grant.policyBase64 !== record.policyBase64 ||
			grant.policyHash !== record.policyHash ||
			grant.algorithm !== "es256" ||
			grant.grantId !== intent.nonce ||
			grant.grantStatus !== "active" ||
			!["pending", "active"].includes(grant.signerStatus)
		)
			throw new AccountWalletFreshApprovalRequired(
				"The finalized enrollment is no longer available. Review its current authority before continuing.",
			);
		return {
			status: "confirmed",
			signature: transaction.signature,
			finalizedSlot,
			observedSlot: snapshot.observedSlot,
		};
	}
	if (intent.action !== "revoke") return { status: "confirmed", signature: transaction.signature };
	if (!transport.finalizedSignatureSlot) throw new Error("Wallet revoke finality is unavailable.");
	const finalizedSlot = await transport.finalizedSignatureSlot(transaction);
	if (finalizedSlot === null || !/^(0|[1-9]\d*)$/.test(finalizedSlot))
		throw new Error("Wallet revoke signature is not finalized successfully.");
	// The exact execution is terminal. A subsequently closed policy cannot keep
	// blocking the wallet, but it cannot supply the required revoked receipt either.
	const { snapshot, grant } = await revokeSnapshot(transport, intent, true, finalizedSlot);
	if (
		!/^(0|[1-9]\d*)$/.test(snapshot.observedSlot) ||
		BigInt(snapshot.observedSlot) < BigInt(finalizedSlot) ||
		grant.signerStatus !== "revoked" ||
		grant.grantStatus !== "revoked"
	)
		throw new Error("Finalized revoke is not reflected in both permission accounts.");
	return {
		status: "confirmed",
		signature: transaction.signature,
		finalizedSlot,
		observedSlot: snapshot.observedSlot,
		snapshot,
	};
}

function executionInstruction(
	state: AccountWalletSendState,
	intent: AccountWalletSendIntent,
	content: Uint8Array,
): PasskeyWalletInstruction {
	const common = {
		programAddress: new PublicKey(state.programAddress).toBytes(),
		walletAddress: new PublicKey(state.walletAddress).toBytes(),
	};
	if (intent.action === "create") {
		const record = intent.create!;
		const policy = decodePolicy(record.policyBase64);
		const input = {
			...common,
			rootAlgorithm: rootAlgorithm(state),
			signerAddress: new PublicKey(record.signerAddress).toBytes(),
			policyAddress: new PublicKey(record.policyAddress).toBytes(),
			controlAddress: new PublicKey(record.controlAddress).toBytes(),
			payerAddress: new PublicKey(state.payerAddress).toBytes(),
			vaultAddress: new PublicKey(state.vaultAddress).toBytes(),
			grantId: BigInt(intent.nonce),
			algorithm: PasskeyWalletAlgorithm.Es256 as const,
			publicKey: decode(record.publicKey),
		};
		return createPasskeyWalletInlineEnrollScopedSignerInstruction({
			...input,
			policy,
			authorizationPayload: content,
		});
	}
	if (intent.action === "revoke") {
		const target = revokeTarget(intent.revoke);
		const input = {
			...common,
			rootAlgorithm: rootAlgorithm(state),
			grants: [
				{
					signerAddress: new PublicKey(target.signerAddress).toBytes(),
					policyAddress: new PublicKey(target.policyAddress).toBytes(),
				},
			],
		};
		return createPasskeyWalletInlineRevokeScopedSignersInstruction({
			...input,
			authorizationPayload: content,
		});
	}
	const input = {
		...common,
		vaultAddress: new PublicKey(state.vaultAddress).toBytes(),
		action: action(state, intent.recipient, BigInt(intent.lamports)),
	};
	return createPasskeyWalletInlineExecuteInstruction({ ...input, authorizationPayload: content });
}

function instruction(value: PasskeyWalletInstruction): TransactionInstruction {
	return new TransactionInstruction({
		programId: new PublicKey(value.programAddress),
		keys: value.accounts.map((key) => ({
			pubkey: new PublicKey(key.address),
			isSigner: key.isSigner,
			isWritable: key.isWritable,
		})),
		data: Buffer.from(value.data),
	});
}

async function createRecordAllocation(
	state: AccountWalletSendState,
	intent: AccountWalletSendIntent,
) {
	if (intent.action !== "create")
		return { instructions: [] as TransactionInstruction[], signers: [] as Keypair[] };
	const record = intent.create!;
	const signer = await Keypair.fromSecretKey(decode(record.recordSecretBase64));
	if (
		signer.publicKey.toBase58() !== record.signerAddress ||
		!/^[1-9]\d*$/.test(record.recordRentLamports) ||
		BigInt(record.recordRentLamports) > 0xffffffffffffffffn
	)
		throw new Error("Invalid wallet signer allocation.");
	return {
		instructions: [
			SystemProgram.createAccount({
				fromPubkey: new PublicKey(state.payerAddress),
				newAccountPubkey: signer.publicKey,
				lamports: BigInt(record.recordRentLamports),
				space: getPasskeyWalletAlgorithmAdapter(PasskeyWalletAlgorithm.Es256).accountSize,
				programId: new PublicKey(state.programAddress),
			}),
		],
		signers: [signer],
	};
}

/** Caller must serialize all sends per wallet with its durable cross-worker account lock.
 * Verify the enrolled native assertion and consume its ceremony before calling executeSend.
 * save must commit the complete intent before resolving. Pending operations block new sends.
 */
export function createAccountWalletSendDriver(options: {
	/** Trusted deployment capability. Omission disables all enrollment broadcasts. */
	permissionVersion?: 0 | 3;
	transport(
		state: AccountWalletSendState,
	): AccountWalletSendTransport | Promise<AccountWalletSendTransport>;
}) {
	const driver = {
		/** Read-only recovery for browser status polling. It never signs or broadcasts. */
		async reconcileSend(
			state: AccountWalletSendState,
			intent: AccountWalletSendIntent,
		): Promise<AccountWalletSendResult> {
			proofTransport(state);
			assertInlineIntent(intent);
			if (intent.action === "create") decodePolicy(intent.create!.policyBase64);
			if (
				intent.version !== 1 ||
				rootAlgorithm(intent) !== rootAlgorithm(state) ||
				proofTransport(intent) !== proofTransport(state) ||
				intent.binding !== intentBinding(state, intent) ||
				!state.origins.includes(intent.origin)
			)
				throw new Error("Wallet send intent does not match the initialized wallet.");
			const auth = authorization(state, intent);
			if (
				Buffer.from(await createPasskeyWalletChallenge(auth)).toString("base64url") !==
				intent.challenge
			)
				throw new Error("Wallet send action changed after approval preparation.");
			const transport = await options.transport(state);
			await transport.validateJournal?.(intent);
			let snapshot = await transport.readState();
			const execute = intent.journal.find((entry) => entry.step === "execute");
			const latest = execute ?? intent.journal.at(-1);
			if (latest) {
				const outcome = await transport.reconcile(latest.transaction);
				if (outcome === "pending")
					return { status: "pending", signature: latest.transaction.signature };
				if (outcome === "confirmed" && execute)
					// Confirmation owns the fresh snapshot after history raised the context floor.
					return confirmedResult(transport, intent, execute.transaction);
				snapshot = await transport.readState();
				if (outcome === "failed" || outcome === "expired") {
					if (approvalNonce(snapshot, intent) !== auth.nonce)
						throw new AccountWalletFreshApprovalRequired(
							"Wallet nonce changed. Review the wallet before requesting a new approval.",
						);
					throw new AccountWalletFreshApprovalRequired();
				}
			}
			if (approvalNonce(snapshot, intent) !== auth.nonce || snapshot.chainTime >= auth.expiry)
				throw new AccountWalletFreshApprovalRequired();
			// No signed execution exists.
			if (intent.action === "create" && options.permissionVersion !== 3)
				throw new AccountWalletGrantValidationError(
					"This wallet deployment does not support new policy enrollment.",
				);
			if (intent.action === "revoke") await revokeSnapshot(transport, intent, true);
			if (intent.action === "create") await createSnapshot(transport, intent);
			return { status: "pending" };
		},

		async prepareSend(
			state: AccountWalletSendState,
			input: { recipient: string; amount: string; origin: string },
		) {
			proofTransport(state);
			if (!state.origins.includes(input.origin)) throw new Error("Wallet origin is unavailable.");
			const amount = lamports(input.amount);
			action(state, input.recipient, amount);
			const transport = await options.transport(state);
			const snapshot = await transport.readState();
			if (snapshot.nonce >= 0xffffffffffffffffn) throw new Error("Wallet nonce is exhausted.");
			const transportKind = proofTransport(state);
			const intent: AccountWalletSendIntent = {
				version: 1,
				algorithm: rootAlgorithm(state),
				proofTransport: transportKind,
				binding: binding(state),
				recipient: input.recipient,
				lamports: amount.toString(),
				origin: input.origin,
				nonce: snapshot.nonce.toString(),
				expiry: (snapshot.chainTime + 300n).toString(),
				challenge: "",
				journal: [],
			};
			intent.challenge = Buffer.from(
				await createPasskeyWalletChallenge(authorization(state, intent)),
			).toString("base64url");
			return { challenge: intent.challenge, intent };
		},

		async executeSend(
			state: AccountWalletSendState,
			saved: AccountWalletSendIntent,
			response: AuthenticationResponseJSON,
			save: SaveAccountWalletSend,
		): Promise<AccountWalletSendResult> {
			// Never mutate the caller's snapshot: a failed durable write cannot advance local progress.
			let intent = structuredClone(saved);
			proofTransport(state);
			assertInlineIntent(intent);
			if (intent.action === "create" && options.permissionVersion !== 3)
				throw new AccountWalletGrantValidationError(
					"This wallet deployment does not support new policy enrollment.",
				);
			if (intent.action === "create") createPolicy(intent.create!.policyBase64);
			if (
				intent.version !== 1 ||
				rootAlgorithm(intent) !== rootAlgorithm(state) ||
				proofTransport(intent) !== proofTransport(state) ||
				intent.binding !== intentBinding(state, intent) ||
				!state.origins.includes(intent.origin)
			)
				throw new Error("Wallet send intent does not match the initialized wallet.");
			const auth = authorization(state, intent);
			if (
				Buffer.from(await createPasskeyWalletChallenge(auth)).toString("base64url") !==
				intent.challenge
			)
				throw new Error("Wallet send action changed after approval preparation.");
			const assertion = {
				authenticatorData: assertionBytes(response.response.authenticatorData),
				clientDataJSON: assertionBytes(response.response.clientDataJSON),
				signature: assertionBytes(response.response.signature),
			};
			const nativeAssertionHash = hash(
				JSON.stringify([
					Buffer.from(assertion.authenticatorData).toString("base64"),
					Buffer.from(assertion.clientDataJSON).toString("base64"),
					Buffer.from(assertion.signature).toString("base64"),
				]),
			);
			if (
				intent.nativeAssertionHash !== undefined &&
				intent.nativeAssertionHash !== nativeAssertionHash
			)
				throw new Error("The native approval changed during send recovery.");
			const algorithm = rootAlgorithm(state);
			const content = await (
				algorithm === "es256"
					? encodePasskeyWalletEs256Authorization
					: encodePasskeyWalletAuthorization
			)(auth, assertion, {
				rpIdHash: new Uint8Array(createHash("sha256").update(state.rpId).digest()),
				origin: intent.origin,
			});
			const encoded = Buffer.from(content).toString("base64");
			if (intent.authorizationBase64 !== undefined && intent.authorizationBase64 !== encoded)
				throw new Error("The native approval changed during send recovery.");
			const persist = async (next: AccountWalletSendIntent) => {
				await save(structuredClone(next));
				intent = next;
			};
			if (intent.authorizationBase64 === undefined || intent.nativeAssertionHash === undefined)
				await persist({ ...intent, authorizationBase64: encoded, nativeAssertionHash });
			const transport = await options.transport(state);
			await transport.validateJournal?.(intent);
			const execute = intent.journal.find((entry) => entry.step === "execute");
			// Reconcile the spend before comparing nonce: our finalized spend advances it.
			if (execute) {
				await transport.readState();
				const outcome = await transport.reconcile(execute.transaction);
				if (outcome === "confirmed") {
					return confirmedResult(transport, intent, execute.transaction);
				}
				if (outcome === "failed" || outcome === "expired") {
					const latest = await transport.readState();
					if (approvalNonce(latest, intent) !== auth.nonce)
						throw new AccountWalletFreshApprovalRequired(
							"Wallet nonce changed. Review the wallet before requesting a new approval.",
						);
					throw new AccountWalletFreshApprovalRequired();
				}
				transport.assertCanBroadcast?.(execute.transaction);
				try {
					await transport.broadcast(execute.transaction);
				} catch {
					/* exact wire remains durable */
				}
				return { status: "pending", signature: execute.transaction.signature };
			}

			const snapshot = await transport.readState();
			if (approvalNonce(snapshot, intent) !== auth.nonce || snapshot.chainTime >= auth.expiry)
				throw new AccountWalletFreshApprovalRequired();
			if (intent.action === "revoke") await revokeSnapshot(transport, intent, true);
			if (intent.action === "create") await createSnapshot(transport, intent);
			const step = async (
				name: string,
				build: () => Promise<{ instructions: TransactionInstruction[]; signers: Keypair[] }>,
			): Promise<AccountWalletSendResult> => {
				let entry = intent.journal.find((item) => item.step === name);
				if (!entry) {
					if (intent.action === "revoke" && name === "execute")
						await revokeSnapshot(transport, intent, true);
					if (intent.action === "create" && name === "execute")
						await createSnapshot(transport, intent);
					const request = await build();
					const transaction = await transport.build(request.instructions, request.signers);
					entry = { step: name, transaction };
					await persist({ ...intent, journal: [...intent.journal, entry] });
				}
				// Always read exact history, even when a previous worker recorded finalization.
				let outcome = await transport.reconcile(entry.transaction);
				if (outcome === "pending") {
					transport.assertCanBroadcast?.(entry.transaction);
					try {
						await transport.broadcast(entry.transaction);
					} catch {
						return { status: "pending", signature: entry.transaction.signature };
					}
					outcome = await transport.reconcile(entry.transaction);
				}
				if (outcome === "failed" || outcome === "expired") {
					const latest = await transport.readState();
					if (approvalNonce(latest, intent) !== auth.nonce)
						throw new AccountWalletFreshApprovalRequired(
							"Wallet nonce changed. Review the wallet before requesting a new approval.",
						);
					throw new AccountWalletFreshApprovalRequired();
				}
				if (outcome === "pending")
					return { status: "pending", signature: entry.transaction.signature };
				return confirmedResult(transport, intent, entry.transaction);
			};
			return (await step("execute", async () => {
				let executeInstruction = executionInstruction(state, intent, content);
				const allocation = await createRecordAllocation(state, intent);
				const instructions: TransactionInstruction[] = [...allocation.instructions];
				if (algorithm === "es256") {
					instructions.push(
						instruction(
							await createPasskeyWalletEs256VerifyInstruction({
								publicKey: decode(state.rawPublicKeyBase64),
								assertion,
							}),
						),
					);
					if (intent.action !== "revoke" && intent.action !== "create")
						executeInstruction = withPasskeyWalletEs256InstructionsSysvar(executeInstruction);
				}
				instructions.push(instruction(executeInstruction));
				return { instructions, signers: allocation.signers };
			}))!;
		},
	};
	return {
		...driver,
		async prepareCreate(state: AccountWalletSendState, input: AccountWalletCreateInput) {
			if (options.permissionVersion !== 3)
				throw new AccountWalletGrantValidationError(
					"This wallet deployment does not support new policy enrollment.",
				);
			proofTransport(state);
			if (!state.origins.includes(input.origin)) throw new Error("Wallet origin is unavailable.");
			// ES256 here is an explicitly delegated software key, not a native passkey.
			let publicKey;
			try {
				publicKey = getPasskeyWalletAlgorithmAdapter(
					PasskeyWalletAlgorithm.Es256,
				).validatePublicKey(decode(input.publicKey));
				ECDH.convertKey(publicKey, "prime256v1", undefined, undefined, "compressed");
			} catch {
				throw new AccountWalletGrantValidationError(
					"Supply a canonical base64 compressed ES256 public key.",
				);
			}
			const policy = createPolicy(input.policyBase64);
			const transport = await options.transport(state);
			if (!transport.readPermissions || !transport.getSignerRent)
				throw new Error("Wallet enrollment is unavailable.");
			const snapshot = await transport.readPermissions();
			if (!/^(0|[1-9]\d*)$/.test(snapshot.chainTime))
				throw new Error("Invalid finalized permission clock.");
			const chainTime = BigInt(snapshot.chainTime);
			if (policy.validUntil <= chainTime || policy.validUntil > chainTime + 30n * 24n * 60n * 60n)
				throw new AccountWalletGrantValidationError(
					"Permission expiry must be within the next 30 days of the finalized chain clock.",
				);
			const latest = await transport.readState();
			if (latest.nonce < 0n || latest.nonce >= 0xffffffffffffffffn)
				throw new Error("Wallet nonce is invalid or exhausted.");
			const signer = await Keypair.generate();
			const program = new PublicKey(state.programAddress);
			const wallet = new PublicKey(state.walletAddress);
			const [[policyAddress], [controlAddress]] = await Promise.all([
				PublicKey.findProgramAddress(
					[...getPasskeyWalletPermissionSeeds(wallet.toBytes(), signer.publicKey.toBytes())],
					program,
				),
				PublicKey.findProgramAddress(
					[...getPasskeyWalletPermissionControlSeeds(wallet.toBytes())],
					program,
				),
			]);
			const transportKind = proofTransport(state);
			const intent: AccountWalletSendIntent = {
				version: 1,
				action: "create",
				algorithm: rootAlgorithm(state),
				proofTransport: transportKind,
				binding: "",
				recipient: "",
				lamports: "0",
				origin: input.origin,
				nonce: latest.nonce.toString(),
				expiry: (chainTime + 300n).toString(),
				challenge: "",
				journal: [],
				create: {
					signerAddress: signer.publicKey.toBase58(),
					policyAddress: policyAddress.toBase58(),
					controlAddress: controlAddress.toBase58(),
					publicKey: Buffer.from(publicKey).toString("base64"),
					policyBase64: input.policyBase64,
					policyHash: Buffer.from(await hashPasskeyWalletPermissionPolicy(policy)).toString("hex"),
					recordSecretBase64: Buffer.from(signer.secretKey).toString("base64"),
					recordRentLamports: (await transport.getSignerRent()).toString(),
				},
			};
			intent.binding = intentBinding(state, intent);
			intent.challenge = Buffer.from(
				await createPasskeyWalletChallenge(authorization(state, intent)),
			).toString("base64url");
			return { challenge: intent.challenge, intent };
		},
		async executeCreate(
			state: AccountWalletSendState,
			intent: AccountWalletSendIntent,
			response: AuthenticationResponseJSON,
			save: SaveAccountWalletSend,
		) {
			if (intent.action !== "create") throw new Error("Wallet create action is required.");
			return driver.executeSend(state, intent, response, save);
		},
		async reconcileCreate(state: AccountWalletSendState, intent: AccountWalletSendIntent) {
			if (intent.action !== "create") throw new Error("Wallet create action is required.");
			return driver.reconcileSend(state, intent);
		},
		async prepareRevoke(state: AccountWalletSendState, input: AccountWalletRevokeInput) {
			proofTransport(state);
			if (!state.origins.includes(input.origin)) throw new Error("Wallet origin is unavailable.");
			const target = revokeTarget(input);
			const transport = await options.transport(state);
			const transportKind = proofTransport(state);
			const intent: AccountWalletRevokeIntent = {
				version: 1,
				action: "revoke",
				revoke: {
					signerAddress: target.signerAddress,
					policyAddress: target.policyAddress,
					grantId: target.grantId,
					policyHash: target.policyHash,
				},
				algorithm: rootAlgorithm(state),
				proofTransport: transportKind,
				binding: "",
				recipient: "",
				lamports: "0",
				origin: input.origin,
				nonce: "",
				expiry: "",
				challenge: "",
				journal: [],
			};
			const { grant } = await revokeSnapshot(transport, intent);
			const snapshot = await transport.readState();
			if (
				snapshot.nonce < 0n ||
				snapshot.nonce >= 0xffffffffffffffffn ||
				snapshot.ownerSequence < 0n ||
				snapshot.ownerSequence >= 0xffffffffffffffffn
			)
				throw new Error("Wallet nonce is invalid or exhausted.");
			if (grant.signerStatus === "revoked" && grant.grantStatus === "revoked")
				throw new Error("The permission is already revoked.");
			intent.nonce = snapshot.ownerSequence.toString();
			intent.expiry = (BigInt(snapshot.chainTime) + 300n).toString();
			intent.binding = intentBinding(state, intent);
			intent.challenge = Buffer.from(
				await createPasskeyWalletChallenge(authorization(state, intent)),
			).toString("base64url");
			return { challenge: intent.challenge, intent };
		},
		async executeRevoke(
			state: AccountWalletSendState,
			intent: AccountWalletSendIntent,
			response: AuthenticationResponseJSON,
			save: SaveAccountWalletSend,
		) {
			if (intent.action !== "revoke") throw new Error("Wallet revoke action is required.");
			return driver.executeSend(state, intent, response, save);
		},
		async reconcileRevoke(state: AccountWalletSendState, intent: AccountWalletSendIntent) {
			if (intent.action !== "revoke") throw new Error("Wallet revoke action is required.");
			return driver.reconcileSend(state, intent);
		},
	};
}

function base58(value: Uint8Array): string {
	const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
	let number = 0n;
	for (const byte of value) number = number * 256n + BigInt(byte);
	let result = "";
	while (number) {
		result = alphabet[Number(number % 58n)]! + result;
		number /= 58n;
	}
	for (const byte of value) {
		if (byte) break;
		result = `1${result}`;
	}
	return result;
}

function equal(left: Uint8Array, right: Uint8Array): boolean {
	return left.length === right.length && left.every((value, index) => value === right[index]);
}

function derScalar(bytes: Uint8Array): Buffer {
	let value = Buffer.from(bytes);
	while (value.length > 1 && value[0] === 0) value = value.subarray(1);
	if (value[0]! >= 128) value = Buffer.concat([Buffer.from([0]), value]);
	return Buffer.concat([Buffer.from([2, value.length]), value]);
}

/** Recover the exact native proof from its retained program envelope for read-only checks. */
async function retainedAuthorization(
	state: AccountWalletSendState,
	intent: AccountWalletSendIntent,
) {
	if (!intent.authorizationBase64)
		throw new Error("Wallet journal has no retained native approval.");
	const content = decode(intent.authorizationBase64);
	const view = new DataView(content.buffer, content.byteOffset, content.byteLength);
	let offset = 16;
	const field = () => {
		const length = view.getUint16(offset, true);
		offset += 2;
		const value = content.slice(offset, offset + length);
		offset += length;
		if (value.length !== length) throw new Error("Invalid retained wallet authorization.");
		return value;
	};
	field(); // The action is checked by re-encoding the immutable approved operation below.
	const authenticatorData = field();
	const clientDataJSON = field();
	const compact = content.slice(offset);
	const algorithm = rootAlgorithm(state);
	let signature: Uint8Array = compact;
	if (algorithm === "es256") {
		if (compact.length !== 64) throw new Error("Invalid retained ES256 signature.");
		const sequence = Buffer.concat([derScalar(compact.slice(0, 32)), derScalar(compact.slice(32))]);
		signature = Buffer.concat([Buffer.from([0x30, sequence.length]), sequence]);
	}
	const assertion = { authenticatorData, clientDataJSON, signature };
	const expected = await (
		algorithm === "es256" ? encodePasskeyWalletEs256Authorization : encodePasskeyWalletAuthorization
	)(authorization(state, intent), assertion, {
		rpIdHash: new Uint8Array(createHash("sha256").update(state.rpId).digest()),
		origin: intent.origin,
	});
	if (!equal(content, expected)) throw new Error("Wallet journal native approval changed.");
	return { content, assertion };
}

async function sendJournalInstructions(
	state: AccountWalletSendState,
	intent: AccountWalletSendIntent,
	step: string,
): Promise<TransactionInstruction[]> {
	const { content, assertion } = await retainedAuthorization(state, intent);
	assertInlineIntent(intent);
	if (step !== "execute") throw new Error("Wallet journal proof transport binding mismatch.");
	let execute = executionInstruction(state, intent, content);
	const allocation = await createRecordAllocation(state, intent);
	const instructions: TransactionInstruction[] = [...allocation.instructions];
	if (rootAlgorithm(state) === "es256") {
		instructions.push(
			instruction(
				await createPasskeyWalletEs256VerifyInstruction({
					publicKey: decode(state.rawPublicKeyBase64),
					assertion,
				}),
			),
		);
		if (intent.action !== "revoke" && intent.action !== "create")
			execute = withPasskeyWalletEs256InstructionsSysvar(execute);
	}
	instructions.push(instruction(execute));
	return instructions;
}

/** Optional grant methods preserve send-only integrations and existing test transports. */
export type AccountWalletSend = Pick<
	ReturnType<typeof createAccountWalletSendDriver>,
	"prepareSend" | "executeSend" | "reconcileSend"
> &
	Partial<
		Pick<
			ReturnType<typeof createAccountWalletSendDriver>,
			| "prepareRevoke"
			| "executeRevoke"
			| "reconcileRevoke"
			| "prepareCreate"
			| "executeCreate"
			| "reconcileCreate"
		>
	>;

/** Concrete finalized Solana transport. The payer/sponsor pays fees and setup rent.
 * Spending authority remains the native assertion verified by the wallet program.
 */
export function createAccountWalletSend(config: AccountWalletChainConfig): AccountWalletSend {
	if (config.proofTransport !== undefined && config.proofTransport !== "inline")
		throw new Error("Wallet proof transport must be inline.");
	if ((config.payer === undefined) === (config.sponsor === undefined))
		throw new Error("Provide exactly one payer or sponsor.");
	const payer = config.payer;
	const sponsor = config.sponsor;
	const payerAddress = payer?.publicKey ?? new PublicKey(sponsor!.address);
	const programAddress = new PublicKey(config.programAddress).toBase58();
	if (new PublicKey(config.genesisHash).toBase58() !== config.genesisHash)
		throw new Error("Provide a canonical full wallet genesis hash.");
	const timeout = config.rpcTimeoutMs ?? 5_000;
	if (!Number.isInteger(timeout) || timeout < 1 || timeout > 30_000)
		throw new Error("Invalid wallet RPC timeout.");
	const deployment = {
		rpcUrl: config.rpcUrl,
		programAddress,
		genesisHash: config.genesisHash,
		domain: config.domain,
		proofTransport: "inline" as const,
	};
	return createAccountWalletSendDriver({
		...(config.permissionVersion !== undefined
			? { permissionVersion: config.permissionVersion }
			: {}),
		transport(state) {
			if (
				state.programAddress !== deployment.programAddress ||
				state.rpcUrl !== deployment.rpcUrl ||
				state.genesisHash !== deployment.genesisHash ||
				state.domain !== deployment.domain ||
				proofTransport(state) !== deployment.proofTransport ||
				state.payerAddress !== payerAddress.toBase58()
			)
				throw new Error("Wallet send deployment binding mismatch.");
			const connection = new Connection(deployment.rpcUrl, {
				commitment: "finalized",
				disableRetryOnRateLimit: true,
				fetch: ((url, init) => {
					let body = init?.body;
					if (typeof body === "string") {
						const rpc = JSON.parse(body);
						if (rpc.method === "getProgramAccounts") {
							// Match the authority reader's bounded gateway contract even when
							// web3.js omits its default finalized commitment on the wire.
							rpc.params[1].commitment = "finalized";
							body = JSON.stringify(rpc);
						}
					}
					return fetchAccountWalletRpc(
						url,
						{
							...init,
							...(body !== undefined ? { body } : {}),
						},
						timeout,
					);
				}) as typeof fetch,
			});
			let minContextSlot = 0n;
			const finalizedSlots = new Map<string, string>();
			const pin = () => assertAccountWalletChainDeployment(connection, state);
			const checked = async <T>(read: () => Promise<T>): Promise<T> => {
				await pin();
				const result = await read();
				await pin();
				return result;
			};
			const readWire = (record: AccountWalletSendTransaction) => {
				const wire = decode(record.wireBase64);
				const transaction = VersionedTransaction.deserialize(wire);
				if (
					!equal(transaction.serialize(), wire) ||
					transaction.signatures.length === 0 ||
					base58(transaction.signatures[0]!) !== record.signature ||
					!/^(0|[1-9]\d*)$/.test(record.lastValidBlockHeight)
				)
					throw new Error("Wallet transaction journal is invalid.");
				return { wire, transaction };
			};
			return {
				payerAddress,
				async readPermissions() {
					// The authority reader needs only the immutable root binding. Init secrets
					// and receipts are deliberately absent from this root mutation service.
					const root = state;
					return readAccountWalletPermissions(
						connection,
						{
							...root,
							version: 1,
							proofTransport: "inline",
							origins: [...state.origins],
							walletSecretBase64: "",
							transactions: [],
						},
						config.maxDurationMs ?? 15_000,
						config,
						{ displayMetadata: "none" },
					);
				},
				async finalizedSignatureSlot(record) {
					return finalizedSlots.get(record.signature) ?? null;
				},
				assertCanBroadcast(record) {
					requireAccountWalletV1(readWire(record).transaction);
				},
				async validateJournal(intent) {
					const steps = new Set<string>();
					const entries = intent.journal.map((entry) => {
						if (steps.has(entry.step)) throw new Error("Duplicate wallet journal step.");
						steps.add(entry.step);
						const { wire, transaction } = readWire(entry.transaction);
						return { entry, wire, transaction };
					});
					// Local checks are independent. The complete journal must validate before
					// the caller can read chain state, reconcile, sign or broadcast anything.
					await Promise.all(
						entries.map(async ({ entry, wire, transaction }) => {
							await validateAccountWalletTransaction(transaction, wire, payerAddress);
							if (transaction.version === 1)
								validateAccountWalletMessage(
									transaction,
									payerAddress,
									await sendJournalInstructions(state, intent, entry.step),
								);
						}),
					);
				},
				async readState() {
					// Read authority and expiry from one finalized bank. A separate closing
					// deployment check still rejects a program change before returning authority.
					const response = await connection.getMultipleAccountsInfoAndContext(
						[
							new PublicKey(state.programAddress),
							new PublicKey(state.walletAddress),
							SYSVAR_CLOCK_PUBKEY,
						],
						{
							commitment: "finalized",
							minContextSlot,
						},
					);
					if (typeof response.context.slot !== "bigint" || response.context.slot < minContextSlot)
						throw new Error("Invalid finalized wallet context slot");
					if (response.value.length !== 3)
						throw new Error("Invalid finalized wallet account snapshot");
					const [program, account, clock] = response.value;
					validateAccountWalletChainDeployment(program ?? null);
					const decoded = await validateAccountWalletChainState(account ?? null, state);
					if (
						!clock ||
						clock.executable ||
						clock.owner.toBase58() !== "Sysvar1111111111111111111111111111111111111" ||
						clock.data.length !== 40
					)
						throw new Error("RPC did not provide the finalized Clock sysvar.");
					const chainTime = new DataView(
						clock.data.buffer,
						clock.data.byteOffset,
						clock.data.byteLength,
					).getBigInt64(32, true);
					await pin();
					return { nonce: decoded.nonce, ownerSequence: decoded.ownerSequence, chainTime };
				},
				getSignerRent: () =>
					checked(() =>
						connection.getMinimumBalanceForRentExemption(
							getPasskeyWalletAlgorithmAdapter(PasskeyWalletAlgorithm.Es256).accountSize,
							"finalized",
						),
					),
				async build(instructions, signers) {
					const { value: block } = await checked(() =>
						connection.getLatestBlockhashAndContext({ commitment: "finalized", minContextSlot }),
					);
					let transaction = new VersionedTransaction(
						accountWalletMessage(payerAddress, block.blockhash, instructions),
					);
					await transaction.sign([
						...new Map(
							[...(payer ? [payer] : []), ...signers].map((key) => [key.publicKey.toBase58(), key]),
						).values(),
					]);
					const message = transaction.message.serialize();
					const retained = transaction.signatures.map((signature) => signature.slice());
					let wire = transaction.serialize();
					if (wire.length > 4096)
						throw new Error("Wallet send transaction exceeds the Solana packet limit.");
					if (sponsor) {
						const returned = Uint8Array.from(await sponsor.signTransaction(wire.slice()));
						transaction = VersionedTransaction.deserialize(returned);
						wire = transaction.serialize();
						if (
							!equal(wire, returned) ||
							!equal(message, transaction.message.serialize()) ||
							transaction.signatures.length !== retained.length ||
							retained.some(
								(signature, index) =>
									signature.some(Boolean) && !equal(signature, transaction.signatures[index]!),
							)
						)
							throw new Error("Sponsor changed the transaction or existing signatures.");
					}
					if (wire.length > 4096)
						throw new Error("Wallet send transaction exceeds the Solana packet limit.");
					const valid = await Promise.all(
						transaction.signatures.map((signature, index) =>
							transaction.message.staticAccountKeys[index]!.verifySignature(signature, message),
						),
					);
					if (
						valid.length !== transaction.message.header.numRequiredSignatures ||
						valid.some((value) => !value)
					)
						throw new Error("Wallet transaction contains invalid signatures.");
					return {
						signature: base58(transaction.signatures[0]!),
						wireBase64: Buffer.from(wire).toString("base64"),
						lastValidBlockHeight: block.lastValidBlockHeight.toString(),
					};
				},
				async reconcile(record) {
					finalizedSlots.delete(record.signature);
					const { wire, transaction } = readWire(record);
					await validateAccountWalletTransaction(transaction, wire, payerAddress);
					const read = async () => {
						const result = await checked(() =>
							connection.getSignatureStatuses([record.signature], {
								searchTransactionHistory: true,
							}),
						);
						if (result.value.length !== 1) throw new Error("Invalid transaction history response.");
						return result.value[0];
					};
					let status = await read();
					if (
						status == null &&
						(await checked(() => connection.getBlockHeight("finalized"))) >
							BigInt(record.lastValidBlockHeight)
					) {
						status = await read();
						if (status == null) return "expired";
					}
					if (status?.confirmationStatus !== "finalized") return "pending";
					if (status.err === undefined) throw new Error("Invalid finalized transaction status.");
					if (
						(typeof status.slot !== "bigint" &&
							(typeof status.slot !== "number" || !Number.isSafeInteger(status.slot))) ||
						BigInt(status.slot) < 0n
					)
						throw new Error("Invalid finalized transaction slot.");
					minContextSlot =
						BigInt(status.slot) > minContextSlot ? BigInt(status.slot) : minContextSlot;
					if (status.err === null)
						finalizedSlots.set(record.signature, BigInt(status.slot).toString());
					return status.err === null ? "confirmed" : "failed";
				},
				async broadcast(record) {
					const { wire, transaction } = readWire(record);
					requireAccountWalletV1(transaction);
					await validateAccountWalletTransaction(transaction, wire, payerAddress);
					const signature = await checked(() =>
						connection.sendRawTransaction(wire, {
							maxRetries: 0n,
							skipPreflight: false,
							preflightCommitment: "finalized",
							minContextSlot,
						}),
					);
					if (signature !== record.signature)
						throw new Error("RPC returned a different wallet signature.");
				},
			};
		},
	});
}
