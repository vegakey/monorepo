import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import type {
	SolanaSignMessageFeature,
	SolanaSignMessageMethod,
	SolanaSignTransactionFeature,
	SolanaSignTransactionMethod,
} from "@solana/wallet-standard-features";
import { VEGAKEY_WORLD_MARK_SVG } from "@vegakey/design-system";
import type {
	StandardConnectFeature,
	StandardConnectMethod,
	StandardDisconnectFeature,
	StandardEventsFeature,
	StandardEventsListeners,
	Wallet,
	WalletAccount,
	WalletIcon,
} from "@wallet-standard/core";
import type { VegakeyAccountChain, VegakeyAccountClient, VegakeyAccountSession } from "./accounts";
import type { VegakeySolanaTransactionSigner } from "./solana";
import { createWalletRegistration } from "./wallet/discovery";

/** Independently authenticate the session and approve the exact message. Return an Ed25519 signature. */
export type VegakeyWalletMessageSigner = (input: {
	session: VegakeyAccountSession;
	chain: VegakeyAccountChain;
	message: Uint8Array;
}) => Promise<Uint8Array>;

export interface VegakeyWalletOptions {
	accounts: VegakeyAccountClient;
	chain: VegakeyAccountChain;
	/** Must control the session account's Ed25519 key. Passkey approval alone is insufficient. */
	signer: VegakeySolanaTransactionSigner;
	/** Open host-owned account UI and establish an accounts session. Defaults to accounts.signIn(). */
	connect?: () => Promise<unknown>;
	/** Only advertise message signing when a trusted Ed25519 signer is supplied. */
	signMessage?: VegakeyWalletMessageSigner;
}

export type VegakeyWalletFeatures = StandardConnectFeature &
	StandardDisconnectFeature &
	StandardEventsFeature & {
		// Wallet Standard's published type union predates Solana v1.
		"solana:signTransaction": Omit<
			SolanaSignTransactionFeature["solana:signTransaction"],
			"supportedTransactionVersions"
		> & { readonly supportedTransactionVersions: readonly [1] };
	} & Partial<SolanaSignMessageFeature>;

export interface VegakeyWallet extends Wallet {
	readonly name: "Vegakey";
	readonly features: VegakeyWalletFeatures;
	/** Clear wallet access and release observers. Does not sign out or close the account client. */
	dispose(): void;
}

export type VegakeyWalletErrorCode =
	| "INVALID_INPUT"
	| "CLIENT_CLOSED"
	| "SESSION_REQUIRED"
	| "CHAIN_MISMATCH"
	| "STALE_OPERATION"
	| "INVALID_ACCOUNT"
	| "INVALID_TRANSACTION"
	| "SIGNER_ERROR"
	| "INVALID_SIGNER_RESPONSE";

export class VegakeyWalletError extends Error {
	override readonly name = "VegakeyWalletError";
	constructor(
		readonly code: VegakeyWalletErrorCode,
		message: string,
		options?: ErrorOptions,
	) {
		super(message, options);
	}
}

/** Creates a provider without registering it or opening account UI. */
export function createVegakeyWallet(options: VegakeyWalletOptions): VegakeyWallet {
	return Object.freeze(new AccountWallet(options));
}

/** Registers Vegakey for Wallet Standard discovery. dispose() also unregisters it. */
export function registerVegakeyWallet(options: VegakeyWalletOptions): VegakeyWallet {
	const wallet = new AccountWallet(options);
	const registration = createWalletRegistration(wallet);
	wallet.setUnregister(registration.dispose);
	registration.start();
	return Object.freeze(wallet);
}

const EMPTY_ACCOUNTS: readonly WalletAccount[] = Object.freeze([]);
type SigningContext = { session: VegakeyAccountSession; account: WalletAccount; revision: number };

class AccountWallet implements VegakeyWallet {
	readonly version = "1.0.0";
	readonly name = "Vegakey";
	readonly icon: WalletIcon = `data:image/svg+xml;base64,${btoa(VEGAKEY_WORLD_MARK_SVG)}`;
	readonly chains: readonly VegakeyAccountChain[];
	readonly features: VegakeyWalletFeatures;
	#options: Readonly<VegakeyWalletOptions>;
	#listeners = new Set<StandardEventsListeners["change"]>();
	#unsubscribe: () => void;
	#unregister: (() => void) | undefined;
	#session: VegakeyAccountSession | null = null;
	#observedSession: VegakeyAccountSession | null;
	#accounts = EMPTY_ACCOUNTS;
	#revision = 0;
	#disposed = false;
	#connecting: Promise<{ accounts: readonly WalletAccount[] }> | undefined;

	constructor(options: VegakeyWalletOptions) {
		if (
			!options?.accounts ||
			typeof options.signer?.signTransaction !== "function" ||
			!["solana:mainnet", "solana:devnet", "solana:testnet"].includes(options.chain) ||
			(options.connect !== undefined && typeof options.connect !== "function") ||
			(options.signMessage !== undefined && typeof options.signMessage !== "function")
		)
			throw new VegakeyWalletError(
				"INVALID_INPUT",
				"Provide an account client, Solana chain and trusted signer.",
			);
		this.#options = { ...options };
		this.chains = Object.freeze([options.chain]);
		this.#observedSession = options.accounts.getState().session;
		this.features = Object.freeze({
			"standard:connect": Object.freeze({ version: "1.0.0", connect: this.#connect }),
			"standard:disconnect": Object.freeze({ version: "1.0.0", disconnect: this.#disconnect }),
			"standard:events": Object.freeze({ version: "1.0.0", on: this.#on }),
			"solana:signTransaction": Object.freeze({
				version: "1.0.0",
				supportedTransactionVersions: Object.freeze([1] as const),
				signTransaction: this.#signTransaction,
			}),
			...(options.signMessage
				? {
						"solana:signMessage": Object.freeze({
							version: "1.1.0" as const,
							signMessage: this.#signMessage,
						}),
					}
				: {}),
		});
		this.#unsubscribe = options.accounts.subscribe(() => this.#refresh(true));
	}

	get accounts(): readonly WalletAccount[] {
		this.#refresh();
		return this.#accounts;
	}

	setUnregister(unregister: () => void): void {
		if (this.#disposed) unregister();
		else this.#unregister = unregister;
	}

	dispose(): void {
		if (this.#disposed) return;
		this.#disposed = true;
		this.#invalidate();
		this.#unsubscribe();
		this.#unregister?.();
		this.#unregister = undefined;
		this.#listeners.clear();
	}

	#on: StandardEventsFeature["standard:events"]["on"] = (_event, listener) => {
		this.#assertOpen();
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	};

	#connect: StandardConnectMethod = async (input) => {
		this.#assertOpen();
		this.#refresh();
		if (this.#session) return { accounts: this.#accounts };
		const existing = this.#options.accounts.getState().session;
		if (existing) return this.#expose(existing);
		if (input?.silent) return { accounts: EMPTY_ACCOUNTS };
		if (this.#connecting) return this.#connecting;
		const revision = this.#revision;
		const operation = (async () => {
			const result = this.#options.connect
				? await this.#options.connect()
				: await this.#options.accounts.signIn();
			this.#assertRevision(revision);
			const session = this.#options.accounts.getState().session;
			if (!session || (!this.#options.connect && result !== session)) {
				throw new VegakeyWalletError(
					"SESSION_REQUIRED",
					"Establish an account session before connecting.",
				);
			}
			return this.#expose(session);
		})();
		this.#connecting = operation;
		try {
			return await operation;
		} finally {
			if (this.#connecting === operation) this.#connecting = undefined;
		}
	};

	#disconnect = async (): Promise<void> => {
		this.#assertOpen();
		this.#invalidate();
	};

	#refresh = (notification = false): void => {
		if (this.#disposed) return;
		const state = this.#options.accounts.getState();
		const next =
			state.status === "signed-in" && state.session && state.session.expiresAt > Date.now()
				? state.session
				: null;
		const previous = this.#observedSession;
		this.#observedSession = next;
		const identityInvalidation =
			notification && !next && (state.isRestoring || state.pendingOperations?.includes("signOut"));
		if ((previous && previous !== next) || identityInvalidation || state.status === "closed") {
			this.#invalidate();
		}
	};

	#expose(session: VegakeyAccountSession): { accounts: readonly WalletAccount[] } {
		this.#assertOpen();
		if (session.expiresAt <= Date.now() || this.#options.accounts.getState().session !== session) {
			throw new VegakeyWalletError(
				"STALE_OPERATION",
				"The account session changed. Connect again.",
			);
		}
		if (session.account.chain !== this.#options.chain) {
			throw new VegakeyWalletError(
				"CHAIN_MISMATCH",
				"The account session must match the wallet chain.",
			);
		}
		if (this.#session === session) return { accounts: this.#accounts };
		const publicKey = new PublicKey(session.account.address).toBytes();
		const account: WalletAccount = Object.freeze({
			address: session.account.address,
			get publicKey() {
				return Uint8Array.from(publicKey);
			},
			chains: this.chains,
			features: Object.freeze(
				this.#options.signMessage
					? (["solana:signTransaction", "solana:signMessage"] as const)
					: (["solana:signTransaction"] as const),
			),
			label: "Vegakey",
			icon: this.icon,
		});
		this.#session = session;
		this.#observedSession = session;
		this.#accounts = Object.freeze([account]);
		const revision = this.#revision;
		this.#emit();
		this.#assertRevision(revision);
		return { accounts: this.#accounts };
	}

	#invalidate(): void {
		this.#revision++;
		this.#session = null;
		if (this.#accounts.length) {
			this.#accounts = EMPTY_ACCOUNTS;
			this.#emit();
		}
	}

	#emit(): void {
		const change = Object.freeze({ accounts: this.#accounts });
		for (const listener of [...this.#listeners]) {
			if (change.accounts !== this.#accounts) break;
			try {
				listener(change);
			} catch {
				/* Observers cannot change the operation outcome. */
			}
		}
	}

	#assertOpen(): void {
		if (this.#disposed || this.#options.accounts.getState().status === "closed") {
			throw new VegakeyWalletError("CLIENT_CLOSED", "This wallet or account client is closed.");
		}
	}

	#assertRevision(revision: number): void {
		this.#assertOpen();
		this.#refresh();
		if (this.#revision !== revision) {
			throw new VegakeyWalletError(
				"STALE_OPERATION",
				"The wallet connection changed during this request.",
			);
		}
	}

	#context(account: WalletAccount): SigningContext {
		this.#assertOpen();
		this.#refresh();
		if (!this.#session)
			throw new VegakeyWalletError("SESSION_REQUIRED", "Connect Vegakey before signing.");
		if (this.#accounts[0] !== account) {
			throw new VegakeyWalletError(
				"INVALID_ACCOUNT",
				"Use the account issued by this wallet connection.",
			);
		}
		return { session: this.#session, account, revision: this.#revision };
	}

	#assertContext(context: SigningContext): void {
		this.#assertRevision(context.revision);
		if (this.#session !== context.session || this.#accounts[0] !== context.account) {
			throw new VegakeyWalletError(
				"STALE_OPERATION",
				"The account session changed during this request.",
			);
		}
	}

	#signTransaction: SolanaSignTransactionMethod = async (...inputs) => {
		// Snapshot and validate the whole batch before invoking any external signer.
		const requests = inputs.map((input) => {
			const context = this.#context(input.account);
			if (input.chain !== undefined && input.chain !== this.#options.chain) {
				throw new VegakeyWalletError(
					"CHAIN_MISMATCH",
					"The transaction must use the configured wallet chain.",
				);
			}
			const wire = snapshot(input.transaction, "INVALID_TRANSACTION");
			const transaction = parseTransaction(wire, "INVALID_TRANSACTION");
			const index = transaction.message.staticAccountKeys
				.slice(0, transaction.message.header.numRequiredSignatures)
				.findIndex((key) => key.toBase58() === context.session.account.address);
			if (index === -1)
				throw new VegakeyWalletError(
					"INVALID_TRANSACTION",
					"The wallet account must be a required Ed25519 signer.",
				);
			return { context, wire, transaction, index, message: transaction.message.serialize() };
		});
		const outputs = [];
		for (const request of requests) {
			this.#assertContext(request.context);
			let result: Uint8Array;
			try {
				result = await this.#options.signer.signTransaction({
					session: request.context.session,
					chain: this.#options.chain,
					transaction: Uint8Array.from(request.wire),
				});
			} catch (cause) {
				this.#assertContext(request.context);
				throw new VegakeyWalletError("SIGNER_ERROR", "The transaction signing request failed.", {
					cause,
				});
			}
			this.#assertContext(request.context);
			try {
				const signedWire = snapshot(result, "INVALID_SIGNER_RESPONSE");
				const signed = parseTransaction(signedWire, "INVALID_SIGNER_RESPONSE");
				if (!equalBytes(request.message, signed.message.serialize()))
					throw new Error("The transaction message changed.");
				for (const [index, signature] of request.transaction.signatures.entries()) {
					if (
						index !== request.index &&
						signature.some((byte) => byte !== 0) &&
						!equalBytes(signature, signed.signatures[index]!)
					) {
						throw new Error("An existing signature changed.");
					}
				}
				if (
					!(await signed.message.staticAccountKeys[request.index]!.verifySignature(
						signed.signatures[request.index]!,
						request.message,
					))
				) {
					throw new Error("The account signature is invalid.");
				}
				this.#assertContext(request.context);
				outputs.push({ signedTransaction: signedWire });
			} catch (cause) {
				this.#assertContext(request.context);
				throw new VegakeyWalletError(
					"INVALID_SIGNER_RESPONSE",
					"Return the unchanged transaction with a valid account signature and preserved existing signatures.",
					{ cause },
				);
			}
		}
		for (const request of requests) this.#assertContext(request.context);
		return outputs;
	};

	#signMessage: SolanaSignMessageMethod = async (...inputs) => {
		const requests = inputs.map((input) => ({
			context: this.#context(input.account),
			message: snapshot(input.message, "INVALID_INPUT"),
		}));
		const outputs = [];
		for (const request of requests) {
			this.#assertContext(request.context);
			let result: Uint8Array;
			try {
				result = await this.#options.signMessage!({
					session: request.context.session,
					chain: this.#options.chain,
					message: Uint8Array.from(request.message),
				});
			} catch (cause) {
				this.#assertContext(request.context);
				throw new VegakeyWalletError("SIGNER_ERROR", "The message signing request failed.", {
					cause,
				});
			}
			this.#assertContext(request.context);
			try {
				const signature = snapshot(result, "INVALID_SIGNER_RESPONSE");
				if (
					signature.length !== 64 ||
					!(await new PublicKey(request.context.session.account.address).verifySignature(
						signature,
						request.message,
					))
				) {
					throw new Error("The account signature is invalid.");
				}
				this.#assertContext(request.context);
				outputs.push({
					signedMessage: request.message,
					signature,
					signatureType: "ed25519" as const,
				});
			} catch (cause) {
				this.#assertContext(request.context);
				throw new VegakeyWalletError(
					"INVALID_SIGNER_RESPONSE",
					"Return a valid Ed25519 signature of the exact message from the account.",
					{ cause },
				);
			}
		}
		for (const request of requests) this.#assertContext(request.context);
		return outputs;
	};
}

function snapshot(value: Uint8Array, code: VegakeyWalletErrorCode): Uint8Array {
	if (!(value instanceof Uint8Array))
		throw new VegakeyWalletError(code, "Provide bytes as a Uint8Array.");
	return Uint8Array.from(value);
}

function parseTransaction(wire: Uint8Array, code: VegakeyWalletErrorCode): VersionedTransaction {
	try {
		if (wire.length > 4096) throw new Error("The transaction exceeds the 4,096-byte limit.");
		const transaction = VersionedTransaction.deserialize(wire);
		const message = transaction.message;
		const header = message.header;
		const staticCount = message.staticAccountKeys.length;
		const accountCount = staticCount;
		if (
			message.version !== 1 ||
			message.transactionConfig?.computeUnitLimit === undefined ||
			message.transactionConfig.loadedAccountsDataSizeLimit === undefined ||
			message.transactionConfig.priorityFeeLamports === undefined ||
			header.numRequiredSignatures === 0 ||
			header.numRequiredSignatures > staticCount ||
			header.numReadonlySignedAccounts >= header.numRequiredSignatures ||
			header.numReadonlyUnsignedAccounts > staticCount - header.numRequiredSignatures ||
			transaction.signatures.length !== header.numRequiredSignatures ||
			accountCount > 256 ||
			message.compiledInstructions.some(
				(instruction) =>
					instruction.programIdIndex >= staticCount ||
					instruction.accountKeyIndexes.some((index) => index >= accountCount),
			) ||
			!equalBytes(wire, transaction.serialize())
		)
			throw new Error("Malformed transaction encoding.");
		return transaction;
	} catch (cause) {
		throw new VegakeyWalletError(
			code,
			"Provide a canonical Solana v1 wire transaction within 4,096 bytes with explicit resource limits and priority fee.",
			{ cause },
		);
	}
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
	return left.length === right.length && left.every((value, index) => value === right[index]);
}
