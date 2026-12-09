import {
	ComputeBudgetProgram,
	Connection,
	PublicKey,
	TransactionInstruction,
	TransactionMessage,
	VersionedTransaction,
} from "@solana/web3.js";
import type { VegakeyAccountChain, VegakeyAccountClient, VegakeyAccountSession } from "./accounts";

/** Independently authenticate each request and authorize the exact message and chain. */
export interface VegakeySolanaTransactionSigner {
	/** Session context is not a credential. Return the fully signed, unchanged wire transaction. */
	signTransaction(input: {
		session: VegakeyAccountSession;
		chain: VegakeyAccountChain;
		transaction: Uint8Array;
	}): Promise<Uint8Array>;
}

export interface VegakeySolanaClientOptions {
	accounts: VegakeyAccountClient;
	chain: VegakeyAccountChain;
	/** Host-owned RPC connection configured for the session's chain. */
	connection: Connection;
	signer?: VegakeySolanaTransactionSigner;
}

export interface VegakeySolanaPrepareInput {
	/** Explicit because the account address may be a PDA rather than a fee-paying signer. */
	feePayer: PublicKey;
	instructions: readonly TransactionInstruction[];
}

export interface VegakeySolanaPreparedTransaction {
	transaction: VersionedTransaction;
	blockhash: Awaited<ReturnType<Connection["getLatestBlockhash"]>>["blockhash"];
	lastValidBlockHeight: bigint;
}

export interface VegakeySolanaClient {
	getPublicKey(): PublicKey;
	getBalance(): Promise<bigint>;
	getAccountInfo(): ReturnType<Connection["getAccountInfo"]>;
	prepareTransaction(input: VegakeySolanaPrepareInput): Promise<VegakeySolanaPreparedTransaction>;
	simulateTransaction(
		transaction: VersionedTransaction,
	): ReturnType<Connection["simulateTransaction"]>;
	signTransaction(transaction: VersionedTransaction): Promise<VersionedTransaction>;
	/** Calls sendRawTransaction once. Host transport may retry. Does not confirm execution. */
	signAndSendTransaction(transaction: VersionedTransaction): Promise<{ signature: string }>;
	/** Releases this adapter only. Does not sign out or close the account client. */
	close(): void;
}

export type VegakeySolanaErrorCode =
	| "SESSION_REQUIRED"
	| "SESSION_EXPIRED"
	| "CLIENT_CLOSED"
	| "STALE_OPERATION"
	| "CHAIN_MISMATCH"
	| "RPC_ERROR"
	| "INVALID_TRANSACTION"
	| "SIGNER_UNAVAILABLE"
	| "SIGNER_ERROR"
	| "INVALID_SIGNER_RESPONSE";

export class VegakeySolanaError extends Error {
	override readonly name = "VegakeySolanaError";
	constructor(
		readonly code: VegakeySolanaErrorCode,
		message: string,
		options?: ErrorOptions,
	) {
		super(message, options);
	}
}

/** Create after sign-in. Recreate after sign-out, session expiry or account changes. */
export function createVegakeySolanaClient(
	options: VegakeySolanaClientOptions,
): VegakeySolanaClient {
	return new SolanaClient(options);
}

class SolanaClient implements VegakeySolanaClient {
	private readonly options: Readonly<VegakeySolanaClientOptions>;
	private readonly session: VegakeyAccountSession;
	private readonly commitment;
	private readonly unsubscribe: () => void;
	private invalidated = false;
	private closed = false;

	constructor(options: VegakeySolanaClientOptions) {
		this.options = { ...options };
		const state = options.accounts.getState();
		if (state.status === "closed")
			throw new VegakeySolanaError("CLIENT_CLOSED", "This account client is closed.");
		if (!state.session)
			throw new VegakeySolanaError("SESSION_REQUIRED", "Sign in before connecting to Solana.");
		if (
			!["solana:mainnet", "solana:devnet", "solana:testnet"].includes(options.chain) ||
			state.session.account.chain !== options.chain
		)
			throw new VegakeySolanaError(
				"CHAIN_MISMATCH",
				"The Solana chain must match the account session.",
			);
		this.session = state.session;
		this.commitment = options.connection.commitment ?? "confirmed";
		this.unsubscribe = options.accounts.subscribe(() => {
			if (options.accounts.getState().session !== this.session) this.invalidated = true;
		});
	}

	getPublicKey(): PublicKey {
		this.assertCurrent();
		return new PublicKey(this.session.account.address);
	}

	async getBalance(): Promise<bigint> {
		return this.rpc(() => this.options.connection.getBalance(this.getPublicKey(), this.commitment));
	}

	async getAccountInfo(): ReturnType<Connection["getAccountInfo"]> {
		return this.rpc(() =>
			this.options.connection.getAccountInfo(this.getPublicKey(), this.commitment),
		);
	}

	async prepareTransaction(
		input: VegakeySolanaPrepareInput,
	): Promise<VegakeySolanaPreparedTransaction> {
		this.assertCurrent();
		// Snapshot mutable instruction data before the RPC request.
		const payerKey = new PublicKey(input.feePayer.toBytes());
		const instructions = input.instructions.map(
			(instruction) =>
				new TransactionInstruction({
					programId: new PublicKey(instruction.programId.toBytes()),
					keys: instruction.keys.map((key) => ({
						...key,
						pubkey: new PublicKey(key.pubkey.toBytes()),
					})),
					data: Uint8Array.from(instruction.data),
				}),
		);
		if (instructions.some((value) => value.programId.equals(ComputeBudgetProgram.programId)))
			throw new VegakeySolanaError(
				"INVALID_TRANSACTION",
				"Solana v1 uses message resource limits. Remove Compute Budget instructions.",
			);
		const lifetime = await this.rpc(() =>
			this.options.connection.getLatestBlockhash(this.commitment),
		);
		this.assertCurrent();
		const message = new TransactionMessage({
			payerKey,
			instructions,
			recentBlockhash: lifetime.blockhash,
		}).compileToV1Message({
			computeUnitLimit: 1_400_000,
			loadedAccountsDataSizeLimit: 64 * 1024 * 1024,
			priorityFeeLamports: 0n,
		});
		const transaction = new VersionedTransaction(message);
		validateTransaction(transaction);
		return { ...lifetime, transaction };
	}

	async simulateTransaction(
		transaction: VersionedTransaction,
	): ReturnType<Connection["simulateTransaction"]> {
		this.assertCurrent();
		validateTransaction(transaction);
		const snapshot = VersionedTransaction.deserialize(transaction.serialize());
		return this.rpc(() =>
			this.options.connection.simulateTransaction(snapshot, {
				commitment: this.commitment,
				sigVerify: false,
			}),
		);
	}

	async signTransaction(transaction: VersionedTransaction): Promise<VersionedTransaction> {
		this.assertCurrent();
		validateTransaction(transaction);
		const signer = this.options.signer;
		if (!signer)
			throw new VegakeySolanaError(
				"SIGNER_UNAVAILABLE",
				"Provide a trusted Solana transaction signer.",
			);
		const wire = Uint8Array.from(transaction.serialize());
		const message = VersionedTransaction.deserialize(wire).message.serialize();
		this.assertCurrent();
		let result: Uint8Array;
		try {
			result = await signer.signTransaction({
				session: this.session,
				chain: this.options.chain,
				transaction: wire,
			});
		} catch (cause) {
			this.assertCurrent();
			throw new VegakeySolanaError("SIGNER_ERROR", "The Solana signing request failed.", { cause });
		}
		this.assertCurrent();
		let signed: VersionedTransaction;
		try {
			if (!(result instanceof Uint8Array)) throw new Error("Expected transaction bytes.");
			signed = VersionedTransaction.deserialize(Uint8Array.from(result));
			validateTransaction(signed);
			if (!equalBytes(message, signed.message.serialize())) throw new Error("The message changed.");
			const count = signed.message.header.numRequiredSignatures;
			if (count === 0 || signed.signatures.length !== count) throw new Error("Missing signatures.");
			const valid = await Promise.all(
				signed.signatures.map((signature, index) =>
					signed.message.staticAccountKeys[index]!.verifySignature(signature, message),
				),
			);
			if (valid.some((value) => !value)) throw new Error("Invalid signatures.");
		} catch (cause) {
			this.assertCurrent();
			throw new VegakeySolanaError(
				"INVALID_SIGNER_RESPONSE",
				"The signer must return the unchanged transaction with all valid signatures.",
				{ cause },
			);
		}
		this.assertCurrent();
		return signed;
	}

	async signAndSendTransaction(transaction: VersionedTransaction): Promise<{ signature: string }> {
		const signed = await this.signTransaction(transaction);
		const signature = await this.rpc(() =>
			this.options.connection.sendRawTransaction(signed.serialize(), {
				skipPreflight: false,
				preflightCommitment: this.commitment,
				maxRetries: 0n,
			}),
		);
		this.assertCurrent();
		return { signature };
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.unsubscribe();
	}

	private assertCurrent(): void {
		const state = this.options.accounts.getState();
		if (this.closed || state.status === "closed")
			throw new VegakeySolanaError("CLIENT_CLOSED", "This Solana client is closed.");
		if (this.session.expiresAt <= Date.now())
			throw new VegakeySolanaError(
				"SESSION_EXPIRED",
				"The account session expired. Sign in again.",
			);
		if (this.invalidated || state.session !== this.session)
			throw new VegakeySolanaError(
				"STALE_OPERATION",
				"The account session changed. Reconnect to Solana.",
			);
	}

	private async rpc<T>(request: () => Promise<T>): Promise<T> {
		this.assertCurrent();
		try {
			const result = await request();
			this.assertCurrent();
			return result;
		} catch (cause) {
			this.assertCurrent();
			throw new VegakeySolanaError("RPC_ERROR", "The Solana RPC request failed.", { cause });
		}
	}
}

function validateTransaction(transaction: VersionedTransaction): void {
	const message = transaction.message;
	if (
		message.version !== 1 ||
		message.transactionConfig?.computeUnitLimit === undefined ||
		message.transactionConfig.loadedAccountsDataSizeLimit === undefined ||
		message.transactionConfig.priorityFeeLamports === undefined
	)
		throw new VegakeySolanaError(
			"INVALID_TRANSACTION",
			"Provide a Solana v1 transaction with explicit resource limits and priority fee.",
		);
	if (transaction.serialize().length > 4096)
		throw new VegakeySolanaError(
			"INVALID_TRANSACTION",
			"Solana v1 transactions must fit 4,096 bytes.",
		);
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
	return left.length === right.length && left.every((value, index) => value === right[index]);
}
