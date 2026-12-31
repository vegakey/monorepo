/** Initialization transport for a server-owned native passkey enrollment.
 * The caller verifies an init-bound native assertion before reconcile and holds
 * its durable per-account lock throughout. save must commit before resolving.
 * Wallet Ed25519 secrets authorize initialization only, never spending.
 */
import { ECDH, createHash, randomBytes } from "node:crypto";
import {
	Connection,
	Keypair,
	PublicKey,
	SystemProgram,
	TransactionInstruction,
	TransactionMessage,
	VersionedTransaction,
	SYSVAR_CLOCK_PUBKEY,
	SYSVAR_INSTRUCTIONS_PUBKEY,
	SolanaJSONRPCError,
	SolanaJSONRPCErrorCode,
} from "@solana/web3.js";
import {
	PasskeyWalletAlgorithm,
	PASSKEY_WALLET_ACCOUNT_SIZE,
	createPasskeyWalletInlineMultiOriginInitializeInstruction,
	createPasskeyWalletInlineEs256InitializeInstruction,
	createPasskeyWalletInlineActivateInstruction,
	decodePasskeyWalletState,
	encodePasskeyWalletMultiOriginInitialization,
	encodePasskeyWalletEs256Initialization,
	getPasskeyWalletVaultSeeds,
	encodePasskeyWalletActivationAction,
	createPasskeyWalletChallenge,
	encodePasskeyWalletAuthorization,
	encodePasskeyWalletEs256Authorization,
	createPasskeyWalletEs256VerifyInstruction,
	withPasskeyWalletEs256InstructionsSysvar,
	type PasskeyWalletInstruction,
	type PasskeyWalletState,
	type PasskeyWalletAuthorization,
} from "@vegakey/sdk/passkey-wallet";

import {
	readAccountWalletPermissions,
	type AccountWalletPermissionSnapshot,
} from "./account-wallet-permissions";
import {
	accountWalletMessage,
	validateAccountWalletMessage,
	validateAccountWalletTransaction,
	requireAccountWalletV1,
} from "./account-wallet-transaction";
import {
	createAccountWalletSponsorship,
	type AccountWalletSponsorship,
} from "./account-wallet-sponsorship";
import { fetchAccountWalletRpc } from "./account-wallet-rpc";

export interface AccountWalletChainSponsor {
	readonly address: string;
	signTransaction(transaction: Uint8Array): Promise<Uint8Array>;
}
export interface AccountWalletCapabilities {
	permissionVersion: 0 | 3;
	policyEnrollment: boolean;
}
export interface AccountWalletChainConfig {
	/** Trusted deployed instruction set. Never derive this from wallet or policy bytes. */
	permissionVersion?: 0 | 3;
	rpcUrl: string;
	programAddress: string;
	genesisHash: string;
	/** Canonical base64 of the nonzero 32-byte deployment namespace. */
	domain: string;
	payer?: Keypair;
	sponsor?: AccountWalletChainSponsor;
	/** Initialization and activation proofs are carried inline. */
	proofTransport?: "inline";
	/** New offline Localnet wallets receive 1 SOL once after activation. */
	initialFunding?: boolean;
	/** Bounds a single invocation. A pending result retains every signed wire. */
	maxRounds?: number;
	rpcTimeoutMs?: number;
	maxDurationMs?: number;
	/** Trusted offline Surfpool grant reads only. Never persisted in wallet journals. */
	permissionClockMode?: "surfpool";
}
export interface AccountWalletChainTransaction {
	step: string;
	signature: string;
	wireBase64: string;
	lastValidBlockHeight: string;
	status: "signed" | "finalized" | "failed" | "expired";
	slot?: string;
}
export type AccountWalletChainAlgorithm = "es256" | "ml-dsa-44";
export interface AccountWalletChainActivation {
	generation: number;
	ceremonyContextBase64: string;
	/** Immutable exact origin-list encoding. */
	originMode?: 1;
	challenge: string;
	expiry: string;
	nonce: string;
	assertion?: {
		authenticatorDataBase64: string;
		clientDataJSONBase64: string;
		signatureBase64: string;
	};
}
export interface AccountWalletChainState {
	version: 1;
	/** Required for current journals; missing transport markers are rejected on read. */
	proofTransport?: "inline";
	/** Root signature algorithm; omission selects ML-DSA-44. */
	algorithm?: AccountWalletChainAlgorithm;
	programAddress: string;
	genesisHash: string;
	rpcUrl: string;
	domain: string;
	payerAddress: string;
	walletAddress: string;
	vaultAddress: string;
	/** Init-only account keys. Keep these in trusted durable storage. */
	walletSecretBase64: string;
	/** Faucet staging key for initial Localnet funding, absent from older wallets. */
	localnetFundingSecretBase64?: string;
	localnetFundingTransactions?: AccountWalletChainTransaction[];
	/** Canonical SEC1 compressed P-256 (33 bytes) or raw ML-DSA-44 (1,312 bytes). */
	rawPublicKeyBase64: string;
	rpId: string;
	origins: string[];
	transactions: AccountWalletChainTransaction[];
	activation?: AccountWalletChainActivation;
}
export interface AccountWalletChainReceipt {
	walletAddress: string;
	vaultAddress: string;
	signature: string;
	slot: string;
}
export type AccountWalletChainResult =
	| { status: "pending" }
	| { status: "approval_required" }
	| { status: "finalized"; receipt: AccountWalletChainReceipt };
export interface AccountWalletGrantReadOptions {
	/** Skip display-only RPC enrichment without changing verified grant authority. */
	displayMetadata?: "full" | "none";
}
export interface AccountWalletChain {
	/** Authenticated grant-only signing. Never submits transactions. */
	sponsorGrant?: AccountWalletSponsorship;
	/** Trusted construction metadata used to select the durable network binding. */
	getDeployment?(): { genesisHash: string };
	getCapabilities?(state: AccountWalletChainState): AccountWalletCapabilities;
	/** Read-only finalized scoped policies. Never reconciles or spends. */
	getGrants?(
		state: AccountWalletChainState,
		options?: AccountWalletGrantReadOptions,
	): Promise<AccountWalletPermissionSnapshot>;
	prepare(input: {
		algorithm?: AccountWalletChainAlgorithm;
		rawPublicKeyBase64: string;
		rpId: string;
		origins: readonly string[];
		ceremonyContextBase64?: string;
	}): Promise<AccountWalletChainState>;
	prepareApproval(
		state: AccountWalletChainState,
		save: (state: AccountWalletChainState) => Promise<void>,
		options?: { ceremonyContextBase64: string },
	): Promise<AccountWalletChainState>;
	reconcile(
		state: AccountWalletChainState,
		save: (state: AccountWalletChainState) => Promise<void>,
	): Promise<AccountWalletChainResult>;
	fundLocalnet?(
		state: AccountWalletChainState,
		save: (state: AccountWalletChainState) => Promise<void>,
	): Promise<"pending" | "funded">;
	getBalance(state: AccountWalletChainState): Promise<bigint>;
}

const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const SYSVAR_OWNER = new PublicKey("Sysvar1111111111111111111111111111111111111");
const PUBLIC_GENESIS_HASHES = new Set([
	"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
	"EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
	"4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
]);
const INITIAL_WALLET_LAMPORTS = 1_000_000_000n;
// The staging key pays its own transfer fee, independently of any sponsor.
const FUNDING_AIRDROP_LAMPORTS = 1_001_000_000;
export class AccountWalletActivationPendingError extends Error {
	readonly code = "wallet_activation_pending";
	constructor() {
		super("An existing wallet transaction still needs reconciliation before fresh approval");
		this.name = "AccountWalletActivationPendingError";
	}
}
/** The RPC bank is behind a required finalized journal slot, not a failed proof. */
class AccountWalletRpcContextPendingError extends Error {}
/** Web3 exposes both its compatibility errors and the typed RPC's SolanaError. */
export function accountWalletRpcErrorCode(error: unknown): number | undefined {
	if (error instanceof SolanaJSONRPCError && typeof error.code === "number") return error.code;
	// Match the typed RPC's isSolanaError contract without importing a transitive
	// dependency: Error identity/name plus its numeric context discriminant.
	if (
		error instanceof Error &&
		error.name === "SolanaError" &&
		"context" in error &&
		error.context !== null &&
		typeof error.context === "object" &&
		"__code" in error.context &&
		typeof error.context.__code === "number"
	)
		return error.context.__code;
	return undefined;
}
/** Inspect the typed transport discriminant, never its private URL or message. */
export function accountWalletRpcHttpStatus(error: unknown): number | undefined {
	if (accountWalletRpcErrorCode(error) !== 8100002 || !(error instanceof Error)) return undefined;
	if (!("context" in error) || !error.context || typeof error.context !== "object")
		return undefined;
	if (!("statusCode" in error.context)) return undefined;
	const status = error.context.statusCode;
	return typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599
		? status
		: undefined;
}
/** Known unavailable RPC observations cannot authorize new approval or journal progression. */
export function isAccountWalletRpcTransientError(error: unknown): boolean {
	if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"))
		return true;
	return (
		[429, 502, 503, 504].includes(accountWalletRpcHttpStatus(error) ?? 0) ||
		accountWalletRpcErrorCode(error) === SolanaJSONRPCErrorCode.JSON_RPC_SERVER_ERROR_NODE_UNHEALTHY
	);
}
/** A retained operation must be resolved without changing its signed journal. */
export class AccountWalletUnsupportedJournalError extends Error {
	readonly code = "wallet_journal_migration_required";
	constructor(message: string) {
		super(message);
		this.name = "AccountWalletUnsupportedJournalError";
	}
}
const b64 = (value: Uint8Array) => Buffer.from(value).toString("base64");
function unbase64(value: string, length?: number): Uint8Array {
	if (typeof value !== "string") throw new Error("Invalid base64 data");
	const bytes = Buffer.from(value, "base64");
	if (bytes.toString("base64") !== value || (length !== undefined && bytes.length !== length))
		throw new Error("Invalid base64 data or length");
	return bytes;
}
function hash(value: Uint8Array | string): Uint8Array {
	return createHash("sha256").update(value).digest();
}
function rootAlgorithm(
	value: AccountWalletChainAlgorithm | undefined,
): PasskeyWalletAlgorithm.Es256 | PasskeyWalletAlgorithm.MlDsa44 {
	if (value === undefined) return PasskeyWalletAlgorithm.MlDsa44;
	if (value !== "es256" && value !== "ml-dsa-44")
		throw new Error("Unsupported wallet root algorithm");
	return value === "es256" ? PasskeyWalletAlgorithm.Es256 : PasskeyWalletAlgorithm.MlDsa44;
}
function equal(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && a.every((byte, index) => byte === b[index]);
}
function rootPublicKey(state: {
	algorithm?: AccountWalletChainAlgorithm;
	rawPublicKeyBase64: string;
}): Uint8Array {
	const algorithm = rootAlgorithm(state.algorithm);
	const raw = unbase64(state.rawPublicKeyBase64, algorithm === "es256" ? 33 : 1312);
	if (algorithm === "es256") {
		try {
			if (
				(raw[0] !== 2 && raw[0] !== 3) ||
				!equal(
					ECDH.convertKey(raw, "prime256v1", undefined, undefined, "compressed") as Uint8Array,
					raw,
				)
			)
				throw new Error("Noncanonical P-256 point");
		} catch (cause) {
			throw new Error("Invalid ES256 root key", { cause });
		}
	}
	return raw;
}
function base58(value: Uint8Array): string {
	const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
	let integer = 0n;
	for (const byte of value) integer = (integer << 8n) | BigInt(byte);
	let result = "";
	while (integer) {
		result = alphabet[Number(integer % 58n)]! + result;
		integer /= 58n;
	}
	for (const byte of value) {
		if (byte) break;
		result = `1${result}`;
	}
	return result;
}
function instruction(value: PasskeyWalletInstruction): TransactionInstruction {
	return new TransactionInstruction({
		programId: new PublicKey(value.programAddress),
		data: value.data,
		keys: value.accounts.map((key) => ({
			pubkey: new PublicKey(key.address),
			isSigner: key.isSigner,
			isWritable: key.isWritable,
		})),
	});
}

/** Executable program check shared with the separate root-approved send transport. */
export async function assertAccountWalletChainDeployment(
	connection: Connection,
	state: Pick<AccountWalletChainState, "programAddress" | "genesisHash">,
): Promise<void> {
	// The convenience getAccountInfo wrapper replaces typed transport errors with
	// plain Error. Read the context response directly to preserve the RPC failure.
	const { value: account } = await connection.getAccountInfoAndContext(
		new PublicKey(state.programAddress),
		"finalized",
	);
	validateAccountWalletChainDeployment(account);
}

/** Apply the deployment check to an account from an atomic finalized snapshot. */
export function validateAccountWalletChainDeployment(
	account: Awaited<ReturnType<Connection["getAccountInfo"]>>,
): void {
	if (!account?.executable || !account.owner.equals(LOADER))
		throw new Error("Wallet program must be executable and owned by the upgradeable loader");
}

/** Finalized immutable root/policy validation. Public policy reads grant no authority. */
export async function readAccountWalletChainState(
	connection: Connection,
	state: Pick<
		AccountWalletChainState,
		| "walletAddress"
		| "vaultAddress"
		| "rawPublicKeyBase64"
		| "rpId"
		| "domain"
		| "programAddress"
		| "genesisHash"
	> & { origins: readonly string[]; algorithm?: AccountWalletChainAlgorithm },
	minContextSlot = 0n,
	options: { allowUnactivated?: boolean } = {},
): Promise<PasskeyWalletState> {
	await assertAccountWalletChainDeployment(connection, state);
	const { value: account } = await connection.getAccountInfoAndContext(
		new PublicKey(state.walletAddress),
		{
			commitment: "finalized",
			minContextSlot,
		},
	);
	const decoded = await validateAccountWalletChainState(account, state, options);
	await assertAccountWalletChainDeployment(connection, state);
	return decoded;
}

/** Applies the immutable root contract to an account from an existing finalized bank. */
export async function validateAccountWalletChainState(
	account: Awaited<ReturnType<Connection["getAccountInfo"]>>,
	state: Parameters<typeof readAccountWalletChainState>[1],
	options: { allowUnactivated?: boolean } = {},
): Promise<PasskeyWalletState> {
	const program = new PublicKey(state.programAddress);
	const wallet = new PublicKey(state.walletAddress);
	const [vault, bump] = await PublicKey.findProgramAddress(
		[...getPasskeyWalletVaultSeeds(wallet.toBytes())],
		program,
	);
	if (vault.toBase58() !== state.vaultAddress) throw new Error("Wallet vault binding mismatch");
	if (!account || account.executable || !account.owner.equals(program))
		throw new Error("Finalized wallet state has wrong owner or is missing");
	const algorithm = rootAlgorithm(state.algorithm);
	const decoded = decodePasskeyWalletState(account.data);
	const raw = rootPublicKey(state);
	const rootMatches =
		algorithm === "es256"
			? decoded.publicKey !== null &&
				equal(decoded.publicKey, raw) &&
				!account.data.slice(417).some(Boolean)
			: equal(
					decoded.preparedVerifyingKey.slice(-64),
					createHash("shake256", { outputLength: 64 }).update(raw).digest(),
				);
	if (
		account.data[11] !== 1 ||
		account.data[12] !== (algorithm === "es256" ? 1 : 0) ||
		decoded.algorithm !== algorithm ||
		decoded.busy ||
		decoded.vaultBump !== bump ||
		!equal(decoded.domain, unbase64(state.domain, 32)) ||
		!equal(decoded.rpIdHash, hash(state.rpId)) ||
		JSON.stringify(decoded.origins) !== JSON.stringify(state.origins) ||
		!rootMatches
	)
		throw new Error("Finalized wallet root or policy mismatch");
	if (!options.allowUnactivated && (!decoded.activated || decoded.nonce === 0n))
		throw new Error("Finalized wallet has no native activation proof");
	return decoded;
}

export async function createAccountWalletChain(
	options: AccountWalletChainConfig,
): Promise<AccountWalletChain> {
	if ((options.payer === undefined) === (options.sponsor === undefined))
		throw new Error("Provide exactly one payer or sponsor");
	if (options.proofTransport !== undefined && options.proofTransport !== "inline")
		throw new Error("Unsupported wallet proof transport");
	const program = new PublicKey(options.programAddress);
	const genesisHash = new PublicKey(options.genesisHash).toBase58();
	if (options.initialFunding && PUBLIC_GENESIS_HASHES.has(genesisHash))
		throw new Error("Initial wallet funding requires an offline Localnet deployment");
	const rpcUrl = options.rpcUrl;
	const domain = unbase64(options.domain, 32);
	if (!domain.some(Boolean)) throw new Error("Deployment domain must be nonzero");
	const payer = options.payer;
	const sponsor = options.sponsor;
	const sponsorSign = sponsor?.signTransaction.bind(sponsor);
	const payerAddress = payer?.publicKey ?? new PublicKey(sponsor!.address);
	const rounds = options.maxRounds ?? 16;
	const timeout = options.rpcTimeoutMs ?? 5_000;
	const maxDuration = options.maxDurationMs ?? 15_000;
	const permissionClockMode = options.permissionClockMode;
	if (permissionClockMode !== undefined && permissionClockMode !== "surfpool")
		throw new Error("Invalid account wallet permission Clock mode");
	if (
		!Number.isInteger(rounds) ||
		rounds < 1 ||
		rounds > 64 ||
		!Number.isInteger(timeout) ||
		timeout < 1 ||
		timeout > 30_000 ||
		!Number.isInteger(maxDuration) ||
		maxDuration < 1 ||
		maxDuration > 60_000
	)
		throw new Error("Invalid transport bounds");
	const connection = new Connection(rpcUrl, {
		commitment: "finalized",
		disableRetryOnRateLimit: true,
		fetch: ((url, init) => fetchAccountWalletRpc(url, init, timeout)) as typeof fetch,
	});
	async function pin(): Promise<void> {
		await assertAccountWalletChainDeployment(connection, {
			genesisHash,
			programAddress: program.toBase58(),
		});
	}
	function deploymentBinding(state: AccountWalletChainState) {
		if (state.proofTransport !== "inline")
			throw new AccountWalletUnsupportedJournalError(
				"Unsupported retained wallet proof transport. Preserve the journal and reconcile its original transactions with the previous deployment before migrating.",
			);
		for (const value of [state, state.activation]) {
			if (
				value &&
				["payloadAddress", "payloadSecretBase64"].some(
					(key) => key in value && (value as unknown as Record<string, unknown>)[key] !== undefined,
				)
			)
				throw new AccountWalletUnsupportedJournalError(
					"Unsupported retained payload account binding. Preserve the journal and reconcile its original transactions before migrating.",
				);
		}
		if (state.activation?.originMode !== undefined && state.activation.originMode !== 1)
			throw new AccountWalletUnsupportedJournalError(
				"Unsupported retained wallet origin encoding. Preserve the approval journal and use an origin-list wallet.",
			);
		if (
			state.version !== 1 ||
			state.programAddress !== program.toBase58() ||
			state.genesisHash !== genesisHash ||
			state.rpcUrl !== rpcUrl ||
			state.domain !== b64(domain) ||
			state.payerAddress !== payerAddress.toBase58()
		)
			throw new Error("Wallet deployment binding mismatch");
	}
	async function binding(state: AccountWalletChainState) {
		deploymentBinding(state);
		const wallet = await Keypair.fromSecretKey(unbase64(state.walletSecretBase64, 64));
		const funding = state.localnetFundingSecretBase64
			? await Keypair.fromSecretKey(unbase64(state.localnetFundingSecretBase64, 64))
			: undefined;
		if (funding && PUBLIC_GENESIS_HASHES.has(genesisHash))
			throw new Error("Initial wallet funding requires an offline Localnet deployment");

		const [vault, bump] = await PublicKey.findProgramAddress(
			[...getPasskeyWalletVaultSeeds(wallet.publicKey.toBytes())],
			program,
		);
		if (
			state.walletAddress !== wallet.publicKey.toBase58() ||
			state.vaultAddress !== vault.toBase58()
		)
			throw new Error("Wallet account key binding mismatch");
		if (
			!state.rpId ||
			state.origins.some((origin) => {
				const host = new URL(origin).hostname;
				return host !== state.rpId && !host.endsWith(`.${state.rpId}`);
			})
		)
			throw new Error("Wallet RP policy mismatch");
		const algorithm = rootAlgorithm(state.algorithm);
		const raw = rootPublicKey(state);
		const rpIdHash = hash(state.rpId);
		const encodeInitialization =
			algorithm === "es256"
				? encodePasskeyWalletEs256Initialization
				: encodePasskeyWalletMultiOriginInitialization;
		const initialization = encodeInitialization({
			domain,
			rpIdHash,
			origins: state.origins,
			publicKey: raw,
		});
		// A saved wire fixes the transport even if a caller changes the state marker.
		for (const record of [...state.transactions, ...(state.localnetFundingTransactions ?? [])]) {
			const wire = unbase64(record.wireBase64);
			const tx = VersionedTransaction.deserialize(wire);
			if (
				base58(tx.signatures[0]!) !== record.signature ||
				!/^(0|[1-9][0-9]*)$/.test(record.lastValidBlockHeight)
			)
				throw new Error("Invalid wallet transaction journal");
			if (record.step === "fund-vault") {
				if (!funding) throw new Error("Wallet funding key is missing");
				await validateAccountWalletTransaction(tx, wire, funding.publicKey);
				validateAccountWalletMessage(tx, funding.publicKey, [fundingTransfer(funding, vault)]);
				if (
					!equal(tx.serialize(), wire) ||
					tx.signatures.length !== 1 ||
					base58(tx.signatures[0]!) !== record.signature ||
					!(await funding.publicKey.verifySignature(tx.signatures[0]!, tx.message.serialize()))
				)
					throw new Error("Invalid initial wallet funding transaction");
				continue;
			}
			await validateAccountWalletTransaction(tx, wire, payerAddress);
			if (tx.version !== 1) throw new Error("Wallet journal proof transport binding mismatch");
			const instructions = tx.message.compiledInstructions;
			const proof = instructions.at(-1);
			const initializing = record.step === "initialize";
			const walletIndex = proof?.accountKeyIndexes[0];
			if (
				!equal(tx.serialize(), wire) ||
				wire.length > 4096 ||
				base58(tx.signatures[0]!) !== record.signature ||
				!tx.message.staticAccountKeys[0]?.equals(payerAddress) ||
				!proof ||
				!tx.message.staticAccountKeys[proof.programIdIndex]?.equals(program) ||
				walletIndex === undefined ||
				!tx.message.staticAccountKeys[walletIndex]?.equals(wallet.publicKey) ||
				!tx.message.isAccountWritable(walletIndex) ||
				(initializing
					? instructions.length !== 2 ||
						proof.accountKeyIndexes.length !== 1 ||
						!tx.message.isAccountSigner(walletIndex) ||
						proof.data[0] !== (0x80 | (algorithm === "es256" ? 8 : 7)) ||
						!equal(proof.data.slice(1), initialization) ||
						!tx.message.staticAccountKeys[instructions[0]!.programIdIndex]?.equals(
							SystemProgram.programId,
						)
					: !/^activation:[1-9][0-9]*:activate$/.test(record.step) ||
						proof.data[0] !== 0x89 ||
						instructions.length !== (algorithm === "es256" ? 2 : 1) ||
						proof.accountKeyIndexes.length !== (algorithm === "es256" ? 2 : 1) ||
						(algorithm === "es256" &&
							!tx.message.staticAccountKeys[proof.accountKeyIndexes[1]!]?.equals(
								SYSVAR_INSTRUCTIONS_PUBKEY,
							)))
			)
				throw new Error("Invalid inline wallet journal wire");
			const message = tx.message.serialize();
			const valid = await Promise.all(
				tx.signatures.map((signature, index) =>
					tx.message.staticAccountKeys[index]!.verifySignature(signature, message),
				),
			);
			if (valid.length !== tx.message.header.numRequiredSignatures || valid.some((value) => !value))
				throw new Error("Invalid inline wallet journal signatures");
			await validateJournalMessage(state, record, tx, {
				wallet,
				initialization,
				algorithm,
			});
		}

		return { wallet, vault, bump, raw, rpIdHash, initialization, algorithm, funding };
	}
	function fundingTransfer(funding: Keypair, vault: PublicKey) {
		return SystemProgram.transfer({
			fromPubkey: funding.publicKey,
			toPubkey: vault,
			lamports: INITIAL_WALLET_LAMPORTS,
		});
	}
	async function validateJournalMessage(
		state: AccountWalletChainState,
		record: AccountWalletChainTransaction,
		tx: VersionedTransaction,
		expected: {
			wallet: Keypair;
			initialization: Uint8Array;
			algorithm: AccountWalletChainAlgorithm;
		},
	) {
		const activation = /^activation:([1-9][0-9]*):(.*)$/.exec(record.step);
		// Older generations are settled from their original signature only. They
		// cannot be broadcast after a new activation ceremony replaces their proof.
		if (activation && Number(activation[1]) !== state.activation?.generation) return;
		const local = activation ? activation[2]! : record.step;
		const proof = activation ? await activationPayload(state) : undefined;
		const content = proof?.encoded ?? expected.initialization;
		const actual = TransactionMessage.decompile(tx.message).instructions;
		const rent = () => {
			const create = actual[0];
			if (!create || create.data.length !== 52) throw new Error("Invalid wallet account creation");
			return new DataView(
				create.data.buffer,
				create.data.byteOffset,
				create.data.byteLength,
			).getBigUint64(4, true);
		};
		let instructions: TransactionInstruction[];
		if (local === "initialize" && !activation) {
			const input = {
				programAddress: program.toBytes(),
				walletAddress: expected.wallet.publicKey.toBytes(),
				initializationPayload: content,
			};
			const initialize = (
				expected.algorithm === "es256"
					? createPasskeyWalletInlineEs256InitializeInstruction
					: createPasskeyWalletInlineMultiOriginInitializeInstruction
			)(input);
			instructions = [
				SystemProgram.createAccount({
					fromPubkey: payerAddress,
					newAccountPubkey: expected.wallet.publicKey,
					lamports: rent(),
					space: PASSKEY_WALLET_ACCOUNT_SIZE,
					programId: program,
				}),
				instruction(initialize),
			];
		} else if (local === "activate" && proof) {
			let activate = createPasskeyWalletInlineActivateInstruction({
				programAddress: program.toBytes(),
				walletAddress: expected.wallet.publicKey.toBytes(),
				authorizationPayload: proof.encoded,
			});
			instructions = [];
			if (expected.algorithm === "es256") {
				instructions.push(
					instruction(
						await createPasskeyWalletEs256VerifyInstruction({
							publicKey: rootPublicKey(state),
							assertion: proof.assertion,
						}),
					),
				);
				activate = withPasskeyWalletEs256InstructionsSysvar(activate);
			}
			instructions.push(instruction(activate));
		} else throw new Error("Wallet journal proof transport binding mismatch");
		validateAccountWalletMessage(tx, payerAddress, instructions);
	}
	async function verifyState(state: AccountWalletChainState, minContextSlot = 0n): Promise<void> {
		await binding(state);
		await readAccountWalletChainState(connection, state, minContextSlot);
	}
	async function signed(
		instructions: TransactionInstruction[],
		signers: Keypair[],
		step: string,
		funding?: Keypair,
	): Promise<AccountWalletChainTransaction> {
		await pin();
		const block = await connection.getLatestBlockhash("finalized");
		let tx = new VersionedTransaction(
			accountWalletMessage(funding?.publicKey ?? payerAddress, block.blockhash, instructions),
		);
		await tx.sign([
			...new Map(
				[...(funding ? [funding] : payer ? [payer] : []), ...signers].map((key) => [
					key.publicKey.toBase58(),
					key,
				]),
			).values(),
		]);
		const message = tx.message.serialize();
		const retained = tx.signatures.map((signature) => signature.slice());
		let wire = tx.serialize();
		if (wire.length > 4096) throw new Error("Initialization transaction exceeds packet limit");
		if (sponsorSign && !funding) {
			const returned = Uint8Array.from(await sponsorSign(wire.slice()));
			tx = VersionedTransaction.deserialize(returned);
			wire = tx.serialize();
			if (
				!equal(wire, returned) ||
				!equal(tx.message.serialize(), message) ||
				tx.signatures.length !== retained.length ||
				retained.some(
					(signature, index) => signature.some(Boolean) && !equal(signature, tx.signatures[index]!),
				)
			)
				throw new Error("Sponsor changed the transaction or existing signatures");
		}
		if (wire.length > 4096) throw new Error("Initialization transaction exceeds packet limit");
		const valid = await Promise.all(
			tx.signatures.map((signature, index) =>
				tx.message.staticAccountKeys[index]!.verifySignature(signature, message),
			),
		);
		if (valid.length !== tx.message.header.numRequiredSignatures || valid.some((value) => !value))
			throw new Error("Initialization transaction has invalid signatures");
		return {
			step,
			signature: base58(tx.signatures[0]!),
			wireBase64: b64(wire),
			lastValidBlockHeight: block.lastValidBlockHeight.toString(),
			status: "signed",
		};
	}
	async function status(
		record: AccountWalletChainTransaction,
	): Promise<{ status: "signed" | "finalized" | "failed" | "expired"; slot?: string }> {
		await pin();
		const read = async () => {
			const response = await connection.getSignatureStatuses([record.signature], {
				searchTransactionHistory: true,
			});
			if (response.value.length !== 1) throw new Error("Invalid transaction history response");
			return response.value[0];
		};
		let observed = await read();
		if (observed == null) {
			const height = await connection.getBlockHeight("finalized");
			if (height > BigInt(record.lastValidBlockHeight)) {
				// react-doctor-disable-next-line react-doctor/server-sequential-independent-await -- Read history again after finalized block height proves this exact blockhash expired.
				observed = await read();
				if (observed == null) {
					await pin();
					return { status: "expired" };
				}
			}
		}
		await pin();
		if (observed?.confirmationStatus !== "finalized") return { status: "signed" };
		if (observed.err === undefined) throw new Error("Invalid finalized transaction status");
		return {
			status: observed.err === null ? "finalized" : "failed",
			slot: observed.slot.toString(),
		};
	}

	async function readClock(): Promise<bigint> {
		const { value: clock } = await connection.getAccountInfoAndContext(
			SYSVAR_CLOCK_PUBKEY,
			"finalized",
		);
		if (!clock || clock.executable || !clock.owner.equals(SYSVAR_OWNER) || clock.data.length !== 40)
			throw new Error("Invalid finalized Clock sysvar");
		return new DataView(
			clock.data.buffer,
			clock.data.byteOffset,
			clock.data.byteLength,
		).getBigInt64(32, true);
	}
	async function chainTime(): Promise<bigint> {
		await pin();
		const now = await readClock();
		await pin();
		return now;
	}
	async function finalizedWalletAccount(state: AccountWalletChainState, minContextSlot: bigint) {
		try {
			// getAccountInfo wraps errors in a plain Error, discarding the RPC code
			// (and abort/timeout type). Keep the context response and typed failure.
			const response = await connection.getAccountInfoAndContext(
				new PublicKey(state.walletAddress),
				{ commitment: "finalized", minContextSlot },
			);
			if (typeof response.context.slot !== "bigint" || response.context.slot < 0n)
				throw new Error("Invalid finalized wallet context slot");
			if (response.context.slot < minContextSlot) throw new AccountWalletRpcContextPendingError();
			return response.value;
		} catch (error) {
			if (
				accountWalletRpcErrorCode(error) ===
				SolanaJSONRPCErrorCode.JSON_RPC_SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED
			)
				throw new AccountWalletRpcContextPendingError();
			throw error;
		}
	}
	function finalizedJournalSlot(state: AccountWalletChainState): bigint {
		let slot = 0n;
		for (const record of state.transactions) {
			if (record.status !== "finalized") continue;
			if (typeof record.slot !== "string" || !/^(0|[1-9][0-9]*)$/.test(record.slot))
				throw new Error("Invalid finalized wallet journal slot");
			const finalized = BigInt(record.slot);
			if (finalized > slot) slot = finalized;
		}
		return slot;
	}
	async function snapshot(
		state: AccountWalletChainState,
		needActivationClock = false,
	): Promise<{
		current: PasskeyWalletState | null;
		receipt: AccountWalletChainResult | undefined;
		activationTime: bigint | undefined;
	}> {
		// One deployment bracket owns this read-only stage. It must close before
		// returning readiness or allowing any subsequent journal mutation.
		await pin();
		// A load-balanced finalized read can otherwise precede a transaction
		// already finalized in this durable operation and falsely require approval.
		const account = await finalizedWalletAccount(state, finalizedJournalSlot(state));
		const initialized = state.transactions.some(
			(tx) => tx.step === "initialize" && tx.status === "finalized",
		);
		const current =
			account || initialized
				? await validateAccountWalletChainState(account, state, { allowUnactivated: true })
				: null;
		if (
			state.transactions.some(
				(tx) => /^activation:[1-9][0-9]*:activate$/.test(tx.step) && tx.status === "finalized",
			) &&
			!current?.activated
		)
			throw new Error("Finalized activation transaction has no activated wallet state");
		const receipt = current?.activated ? await activatedReceipt(state) : undefined;
		const activationTime =
			needActivationClock &&
			!receipt &&
			state.activation?.assertion &&
			BigInt(state.activation.nonce) === (current?.nonce ?? 0n)
				? await readClock()
				: undefined;
		await pin();
		return { current, receipt, activationTime };
	}
	async function activationAuthorization(
		state: AccountWalletChainState,
		activation: AccountWalletChainActivation,
	): Promise<PasskeyWalletAuthorization> {
		if (
			!Number.isSafeInteger(activation.generation) ||
			activation.generation < 1 ||
			!/^(0|[1-9][0-9]*)$/.test(activation.nonce) ||
			!/^[1-9][0-9]*$/.test(activation.expiry)
		)
			throw new Error("Invalid activation approval binding");
		const action = await encodePasskeyWalletActivationAction({
			domain,
			rpIdHash: hash(state.rpId),
			origins: state.origins,
			algorithm: rootAlgorithm(state.algorithm),
			publicKey: rootPublicKey(state),
			genesisHash: new PublicKey(genesisHash).toBytes(),
			ceremonyContext: unbase64(activation.ceremonyContextBase64, 32),
			originMode: activation.originMode ?? 1,
		});
		return {
			programAddress: program.toBytes(),
			walletAddress: new PublicKey(state.walletAddress).toBytes(),
			domain,
			nonce: BigInt(activation.nonce),
			expiry: BigInt(activation.expiry),
			kind: 9,
			action,
		};
	}
	async function freshApproval(
		state: AccountWalletChainState,
		current: PasskeyWalletState | null,
		ceremonyContextBase64 = b64(randomBytes(32)),
	): Promise<AccountWalletChainState> {
		const activation: AccountWalletChainActivation = {
			generation: (state.activation?.generation ?? 0) + 1,
			ceremonyContextBase64,
			originMode: 1,
			challenge: "",
			nonce: (current?.nonce ?? 0n).toString(),
			expiry: ((await chainTime()) + 300n).toString(),
		};
		activation.challenge = Buffer.from(
			await createPasskeyWalletChallenge(await activationAuthorization(state, activation)),
		).toString("base64url");
		return { ...state, activation };
	}
	async function activationPayload(state: AccountWalletChainState) {
		const approval = state.activation;
		if (!approval?.assertion) throw new Error("Native activation assertion is missing");
		const auth = await activationAuthorization(state, approval);
		if (
			Buffer.from(await createPasskeyWalletChallenge(auth)).toString("base64url") !==
			approval.challenge
		)
			throw new Error("Activation challenge changed after approval");
		const assertion = {
			authenticatorData: unbase64(approval.assertion.authenticatorDataBase64),
			clientDataJSON: unbase64(approval.assertion.clientDataJSONBase64),
			signature: unbase64(approval.assertion.signatureBase64),
		};
		const client = JSON.parse(
			new TextDecoder("utf-8", { fatal: true }).decode(assertion.clientDataJSON),
		);
		if (!state.origins.includes(client.origin))
			throw new Error("Activation assertion origin is outside the immutable policy");
		const policy = { rpIdHash: hash(state.rpId), origin: client.origin as string };
		const encoded =
			rootAlgorithm(state.algorithm) === "es256"
				? await encodePasskeyWalletEs256Authorization(auth, assertion, policy)
				: await encodePasskeyWalletAuthorization(auth, assertion, policy);
		return { encoded, assertion, auth };
	}
	async function activatedReceipt(
		state: AccountWalletChainState,
	): Promise<AccountWalletChainResult> {
		const record = state.transactions.findLast(
			(tx) => /^activation:[1-9][0-9]*:activate$/.test(tx.step) && tx.status === "finalized",
		);
		if (!record || !state.activation)
			throw new Error("Activated wallet has no durable native activation receipt");
		const initialization = state.transactions.findLast(
			(tx) => tx.step === "initialize" && tx.status === "finalized",
		);
		if (!initialization) throw new Error("Activated wallet has no durable initialization receipt");
		// Called only inside snapshot's deployment bracket. Both durable signatures
		// must independently establish finalized success in this invocation.
		const response = await connection.getSignatureStatuses(
			[initialization.signature, record.signature],
			{ searchTransactionHistory: true },
		);
		if (response.value.length !== 2) throw new Error("Invalid transaction history response");
		for (const observed of response.value) {
			if (observed?.confirmationStatus !== "finalized") return { status: "pending" };
			if (observed.err === undefined || typeof observed.slot !== "bigint" || observed.slot < 0n)
				throw new Error("Invalid finalized transaction status");
			if (observed.err !== null) return { status: "pending" };
		}
		const slot = response.value[1]!.slot.toString();
		const minContextSlot = response.value.reduce(
			(latest, observed) => (observed!.slot > latest ? observed!.slot : latest),
			finalizedJournalSlot(state),
		);
		const account = await finalizedWalletAccount(state, minContextSlot);
		const current = await validateAccountWalletChainState(account, state);
		if (current.nonce <= BigInt(state.activation.nonce))
			throw new Error("Finalized activation did not consume its approved nonce");
		return {
			status: "finalized",
			receipt: {
				walletAddress: state.walletAddress,
				vaultAddress: state.vaultAddress,
				signature: record.signature,
				slot,
			},
		};
	}
	async function reconcile(
		input: AccountWalletChainState,
		save: (state: AccountWalletChainState) => Promise<void>,
		fundingOnly = false,
	): Promise<AccountWalletChainResult> {
		const deadline = Date.now() + maxDuration;
		try {
			let state = structuredClone(input);
			const expected = await binding(state);
			const journal = () =>
				fundingOnly ? (state.localnetFundingTransactions ?? []) : state.transactions;
			const withJournal = (transactions: AccountWalletChainTransaction[]) =>
				fundingOnly
					? { ...state, localnetFundingTransactions: transactions }
					: { ...state, transactions };
			const persist = async (next: AccountWalletChainState) => {
				await save(structuredClone(next));
				state = next;
			};
			const final = (step: string) =>
				state.transactions.some((tx) => tx.step === step && tx.status === "finalized");
			const submit = async (record: AccountWalletChainTransaction) => {
				requireAccountWalletV1(VersionedTransaction.deserialize(unbase64(record.wireBase64)));
				const generation = /^activation:([1-9][0-9]*):/.exec(record.step);
				if (generation && Number(generation[1]) !== state.activation?.generation)
					throw new Error("A superseded activation transaction cannot be broadcast");
				await pin();
				// Persistence and live-session checks must finish before this exact wire can be broadcast.
				await save(structuredClone(state));
				try {
					if (
						(await connection.sendRawTransaction(unbase64(record.wireBase64), {
							maxRetries: 0n,
							skipPreflight: false,
							preflightCommitment: "finalized",
						})) !== record.signature
					)
						return false;
				} catch {
					return false;
				}
				const observed = await status(record);
				if (observed.status === "signed") return false;
				await persist(
					withJournal(
						journal().map((tx) =>
							tx.signature === record.signature ? { ...tx, ...observed } : tx,
						),
					),
				);
				return true;
			};
			// Journal progression is sequential: a successor may only use finalized predecessor state.
			for (let round = 0; round < rounds && Date.now() < deadline; round++) {
				// react-doctor-disable-next-line react-doctor/js-index-maps -- The durable journal changes after each awaited transition; re-read its current pending attempt in this loop bounded to at most 64 rounds.
				const unknown = journal().find((tx) => tx.status === "signed");
				if (unknown) {
					const observed = await status(unknown);
					if (observed.status === "signed") {
						if (!(await submit(unknown))) return { status: "pending" };
					} else
						await persist(
							withJournal(
								journal().map((tx) =>
									tx.signature === unknown.signature ? { ...tx, ...observed } : tx,
								),
							),
						);
					continue;
				}
				const { current, receipt, activationTime } = await snapshot(state, !fundingOnly);
				if (receipt) {
					if (receipt.status !== "finalized" || !fundingOnly || !expected.funding) return receipt;
					const funding = expected.funding;
					const fundingAddress = funding.publicKey;
					const funded = journal().findLast(
						(tx) => tx.step === "fund-vault" && tx.status === "finalized",
					);
					if (funded)
						return (await status(funded)).status === "finalized" ? receipt : { status: "pending" };
					await pin();
					const balance = await connection.getBalance(fundingAddress, "finalized");
					if (balance < BigInt(FUNDING_AIRDROP_LAMPORTS)) {
						await pin();
						// Only this isolated staging address receives retryable faucet calls.
						// The journaled transfer below always credits the vault exactly once.
						try {
							await connection.requestAirdrop(
								fundingAddress,
								FUNDING_AIRDROP_LAMPORTS,
								"finalized",
							);
						} catch {
							return { status: "pending" };
						}
						if (
							(await connection.getBalance(fundingAddress, "finalized")) <
							BigInt(FUNDING_AIRDROP_LAMPORTS)
						)
							return { status: "pending" };
					}
					const record = await signed(
						[fundingTransfer(funding, expected.vault)],
						[],
						"fund-vault",
						funding,
					);
					await persist(withJournal([...journal(), record]));
					if (!(await submit(record))) return { status: "pending" };
					continue;
				}
				if (fundingOnly) return { status: "pending" };
				const approval = state.activation;
				if (
					!approval?.assertion ||
					BigInt(approval.nonce) !== (current?.nonce ?? 0n) ||
					activationTime === undefined ||
					activationTime > BigInt(approval.expiry)
				)
					return { status: "approval_required" };
				const proof = await activationPayload(state);
				const initSteps = ["initialize"];
				const prefix = `activation:${approval.generation}:`;
				const proofSteps = [`${prefix}activate`];
				const step = [...initSteps, ...proofSteps].find((name) => !final(name));
				if (!step)
					throw new Error("Finalized activation transaction has no activated wallet state");
				if (
					step === `${prefix}activate` &&
					state.transactions.some((tx) => tx.step === step && tx.status === "failed")
				)
					return { status: "approval_required" };
				let instructions: TransactionInstruction[];
				let signers: Keypair[];
				const activationStep = step.startsWith(prefix);
				const local = activationStep ? step.slice(prefix.length) : step;
				if (local === "initialize") {
					const rent = await connection.getMinimumBalanceForRentExemption(
						PASSKEY_WALLET_ACCOUNT_SIZE,
					);
					const initializationInput = {
						programAddress: program.toBytes(),
						walletAddress: expected.wallet.publicKey.toBytes(),
						initializationPayload: expected.initialization,
					};
					const initialize = (
						expected.algorithm === "es256"
							? createPasskeyWalletInlineEs256InitializeInstruction
							: createPasskeyWalletInlineMultiOriginInitializeInstruction
					)(initializationInput);
					instructions = [
						SystemProgram.createAccount({
							fromPubkey: payerAddress,
							newAccountPubkey: expected.wallet.publicKey,
							lamports: rent,
							space: PASSKEY_WALLET_ACCOUNT_SIZE,
							programId: program,
						}),
						instruction(initialize),
					];
					signers = [expected.wallet];
				} else if (local === "activate") {
					const activate = createPasskeyWalletInlineActivateInstruction({
						programAddress: program.toBytes(),
						walletAddress: expected.wallet.publicKey.toBytes(),
						authorizationPayload: proof.encoded,
					});
					instructions = [];
					if (expected.algorithm === "es256") {
						instructions.push(
							instruction(
								await createPasskeyWalletEs256VerifyInstruction({
									publicKey: expected.raw,
									assertion: proof.assertion,
								}),
							),
							instruction(withPasskeyWalletEs256InstructionsSysvar(activate)),
						);
					} else instructions.push(instruction(activate));
					signers = [];
				} else throw new Error("Invalid inline wallet journal step");
				const record = await signed(instructions, signers, step);
				await persist(withJournal([...journal(), record]));
				if (!(await submit(record))) return { status: "pending" };
			}
			return { status: "pending" };
		} catch (error) {
			if (error instanceof AccountWalletRpcContextPendingError) return { status: "pending" };
			if (isAccountWalletRpcTransientError(error)) return { status: "pending" };
			throw error;
		}
	}

	return {
		sponsorGrant: createAccountWalletSponsorship(options, async (readConnection, state) => {
			deploymentBinding(state);
			await readAccountWalletChainState(readConnection, state);
		}),
		getDeployment: () => ({ genesisHash }),
		async prepare(input) {
			const algorithm = rootAlgorithm(input.algorithm);
			const wallet = await Keypair.generate();
			const [vault] = await PublicKey.findProgramAddress(
				[...getPasskeyWalletVaultSeeds(wallet.publicKey.toBytes())],
				program,
			);
			const state: AccountWalletChainState = {
				version: 1,
				proofTransport: "inline",
				algorithm,
				programAddress: program.toBase58(),
				genesisHash,
				rpcUrl,
				domain: b64(domain),
				payerAddress: payerAddress.toBase58(),
				walletAddress: wallet.publicKey.toBase58(),
				vaultAddress: vault.toBase58(),
				walletSecretBase64: b64(wallet.secretKey),
				...(options.initialFunding
					? { localnetFundingSecretBase64: b64((await Keypair.generate()).secretKey) }
					: {}),
				rawPublicKeyBase64: input.rawPublicKeyBase64,
				rpId: input.rpId,
				origins: [...input.origins],
				transactions: [],
			};
			await binding(state);
			await pin();
			return freshApproval(state, null, input.ceremonyContextBase64);
		},
		async prepareApproval(input, save, approvalOptions) {
			let state = structuredClone(input);
			await binding(state);
			// Each finality read and durable save is a recovery barrier for this exact signed wire.
			for (const record of state.transactions.filter((tx) => tx.status === "signed")) {
				const observed = await status(record);
				if (observed.status === "signed") throw new AccountWalletActivationPendingError();
				const next = {
					...state,
					transactions: state.transactions.map((tx) =>
						tx.signature === record.signature ? { ...tx, ...observed } : tx,
					),
				};
				await save(structuredClone(next));
				state = next;
			}
			let observed: Awaited<ReturnType<typeof snapshot>>;
			try {
				observed = await snapshot(state);
			} catch (error) {
				if (error instanceof AccountWalletRpcContextPendingError)
					throw new AccountWalletActivationPendingError();
				throw error;
			}
			const { current, receipt } = observed;
			if (receipt) {
				if (receipt.status !== "finalized") throw new AccountWalletActivationPendingError();
				return state;
			}
			const next = await freshApproval(state, current, approvalOptions?.ceremonyContextBase64);
			await save(structuredClone(next));
			return next;
		},

		reconcile: (input, save) => reconcile(input, save),
		async fundLocalnet(input, save) {
			deploymentBinding(input);
			if (!input.localnetFundingSecretBase64) return "funded";
			return (await reconcile(input, save, true)).status === "finalized" ? "funded" : "pending";
		},
		getCapabilities(state) {
			deploymentBinding(state);
			return {
				permissionVersion: options.permissionVersion ?? 0,
				policyEnrollment: options.permissionVersion === 3,
			};
		},
		async getGrants(state, readOptions) {
			// Check trusted public configuration without reconstructing any signing key.
			deploymentBinding(state);
			const abort = new AbortController();
			const readConnection = new Connection(rpcUrl, {
				commitment: "finalized",
				disableRetryOnRateLimit: true,
				fetch: ((url, init) => {
					let body = init?.body;
					if (typeof body === "string") {
						const rpc = JSON.parse(body);
						if (["getProgramAccounts", "getSignaturesForAddress"].includes(rpc.method)) {
							// web3.js omits the RPC default finalized commitment. The
							// bounded discovery/history gateway requires it on the wire.
							rpc.params[1].commitment = "finalized";
							body = JSON.stringify(rpc);
						}
					}
					return fetch(url, {
						...init,
						...(body !== undefined ? { body } : {}),
						signal: AbortSignal.any([abort.signal, AbortSignal.timeout(timeout)]),
					});
				}) as typeof fetch,
			});
			try {
				return await readAccountWalletPermissions(
					readConnection,
					state,
					maxDuration,
					{
						rpcUrl,
						genesisHash,
						...(permissionClockMode ? { permissionClockMode } : {}),
					},
					readOptions,
				);
			} finally {
				abort.abort();
			}
		},
		async getBalance(state) {
			await verifyState(state);
			const balance = await connection.getBalance(new PublicKey(state.vaultAddress), "finalized");
			await pin();
			return balance;
		},
	};
}
