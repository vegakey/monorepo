/** Subaccount orchestration uses the parent's pinned RPC and root approval lifecycle. */
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import type { PasskeyWalletInstruction, PasskeyWalletState } from "../passkey-wallet";
import { PasskeyWalletTransactionError } from "../passkey-wallet-client";
import { equal } from "./bytes";
import { createSubaccountExecuteDescriptor } from "./scoped-descriptors";
import {
	decodePasskeyWalletSubaccountState,
	encodePasskeyWalletSubaccountCreateAction,
	encodePasskeyWalletSubaccountToggleAction,
	encodePasskeyWalletSubaccountExecuteAction,
	createPasskeyWalletInlineSubaccountCreateInstruction,
	createPasskeyWalletInlineSubaccountToggleInstruction,
	createPasskeyWalletInlineSubaccountExecuteInstruction,
	type PasskeyWalletSubaccountState,
} from "./subaccounts";

export interface PasskeyWalletSubaccountSnapshot extends PasskeyWalletSubaccountState {
	readonly subaccountAddress: string;
	readonly vaultAddress: string;
}
export interface PasskeyWalletSubaccountAccount {
	readonly owner: PublicKey;
	readonly executable: boolean;
	readonly data: Uint8Array;
}
export interface PasskeyWalletSubaccountApproval {
	readonly kind: 40 | 41 | 42;
	readonly action: Uint8Array;
	readonly parentState: PasskeyWalletState;
	readonly build: (authorizationPayload: Uint8Array) => PasskeyWalletInstruction;
	readonly additionalSigners: Keypair[];
	readonly prefix: TransactionInstruction[];
	readonly validate: () => Promise<void>;
	readonly signal?: AbortSignal | undefined;
}
/** Every RPC hook must enforce the parent's chain pin, context slot and abort policy.
 * authorize must reuse approveRoot, including its before-submit validate hook.
 */
export interface PasskeyWalletSubaccountClientContext {
	readonly program: PublicKey;
	readonly wallet: PublicKey;
	readonly vault: PublicKey;
	readonly payer: PublicKey;
	readonly mutate: <T>(operation: () => Promise<T>) => Promise<T>;
	readonly activatedState: (signal?: AbortSignal) => Promise<PasskeyWalletState>;
	readonly readAccount: (
		address: PublicKey,
		signal?: AbortSignal,
	) => Promise<PasskeyWalletSubaccountAccount | null>;
	readonly listAccounts: (
		signal?: AbortSignal,
	) => Promise<readonly { pubkey: PublicKey; account: PasskeyWalletSubaccountAccount }[]>;
	readonly rent: (
		size: number,
		signal?: AbortSignal,
	) => Promise<Parameters<typeof SystemProgram.createAccount>[0]["lamports"]>;
	readonly authorize: (request: PasskeyWalletSubaccountApproval) => Promise<string>;
}
export interface PasskeyWalletSubaccountClient {
	getSubaccount(input: {
		subaccountAddress: string;
		signal?: AbortSignal;
	}): Promise<PasskeyWalletSubaccountSnapshot | null>;
	listSubaccounts(signal?: AbortSignal): Promise<readonly PasskeyWalletSubaccountSnapshot[]>;
	createSubaccount(input: {
		subaccount: Keypair;
		signal?: AbortSignal;
	}): Promise<PasskeyWalletSubaccountSnapshot & { readonly signature?: string }>;
	setSubaccountEnabled(input: {
		subaccountAddress: string;
		enabled: boolean;
		signal?: AbortSignal;
	}): Promise<string | undefined>;
	executeSubaccount(input: {
		subaccountAddress: string;
		instruction: TransactionInstruction;
		signal?: AbortSignal;
	}): Promise<string>;
}

function unchanged(
	before: PasskeyWalletSubaccountSnapshot,
	after: PasskeyWalletSubaccountSnapshot | null,
) {
	if (
		!after ||
		after.createdNonce !== before.createdNonce ||
		after.vaultBump !== before.vaultBump ||
		after.enabled !== before.enabled
	)
		throw new Error("Subaccount changed while preparing approval");
	return after;
}
async function confirmed<T>(signature: string, verify: () => Promise<T>): Promise<T> {
	try {
		return await verify();
	} catch (cause) {
		throw new PasskeyWalletTransactionError(
			"Subaccount transaction confirmed but its state could not be verified",
			signature,
			"confirmed",
			cause,
		);
	}
}

export function createPasskeyWalletSubaccountClient(
	context: PasskeyWalletSubaccountClientContext,
): PasskeyWalletSubaccountClient {
	const { program, wallet, vault, payer } = context;
	const seed = new TextEncoder().encode("vegakey-subvault-v1");
	function safeAddress(address: PublicKey) {
		if ([program, wallet, vault, payer].some((key) => key.equals(address)))
			throw new TypeError("Subaccount record must differ from program, wallet, vault and payer");
	}
	async function derive(address: PublicKey, storedBump?: number) {
		safeAddress(address);
		const [derived, bump] =
			storedBump === undefined
				? await PublicKey.findProgramAddress([seed, address.toBytes()], program)
				: ([
						await PublicKey.createProgramAddress(
							[seed, address.toBytes(), Uint8Array.of(storedBump)],
							program,
						),
						storedBump,
					] as const);
		if ([program, wallet, vault, payer, address].some((key) => key.equals(derived)))
			throw new TypeError("Subaccount vault aliases a protected account");
		return { derived, bump };
	}
	async function decode(address: PublicKey, account: PasskeyWalletSubaccountAccount) {
		safeAddress(address);
		if (!account.owner.equals(program) || account.executable)
			throw new Error("Subaccount record has the wrong owner or executable flag");
		const state = decodePasskeyWalletSubaccountState(account.data, {
			walletAddress: wallet.toBytes(),
		});
		const { derived } = await derive(address, state.vaultBump);
		return Object.freeze({
			...state,
			subaccountAddress: address.toBase58(),
			vaultAddress: derived.toBase58(),
		});
	}
	async function read(address: PublicKey, signal?: AbortSignal) {
		safeAddress(address);
		const account = await context.readAccount(address, signal);
		return account ? decode(address, account) : null;
	}
	function common(address: PublicKey) {
		return {
			programAddress: program.toBytes(),
			walletAddress: wallet.toBytes(),
			subaccountAddress: address.toBytes(),
		};
	}
	return {
		getSubaccount: async ({ subaccountAddress, signal }) => {
			const address = new PublicKey(subaccountAddress);
			await context.activatedState(signal);
			return read(address, signal);
		},
		listSubaccounts: async (signal) => {
			await context.activatedState(signal);
			const records = await context.listAccounts(signal);
			const seen = new Set<string>();
			return Promise.all(
				records.map(({ pubkey, account }) => {
					const key = pubkey.toBase58();
					if (seen.has(key)) throw new Error("Duplicate subaccount record in RPC response");
					seen.add(key);
					return decode(pubkey, account);
				}),
			);
		},
		createSubaccount: (input) => {
			const secret = Uint8Array.from(input.subaccount.secretKey);
			const signal = input.signal;
			return context.mutate(async () => {
				const keypair = await Keypair.fromSecretKey(secret);
				const address = keypair.publicKey;
				const parentState = await context.activatedState(signal);
				const existing = await read(address, signal);
				if (existing) return existing;
				const { bump } = await derive(address);
				const fields = { ...common(address), vaultBump: bump };
				const prefix = [
					SystemProgram.createAccount({
						fromPubkey: payer,
						newAccountPubkey: address,
						lamports: await context.rent(128, signal),
						space: 128,
						programId: program,
					}),
				];
				const signature = await context.authorize({
					kind: 40,
					parentState,
					action: encodePasskeyWalletSubaccountCreateAction(fields),
					signal,
					prefix,
					additionalSigners: [keypair],
					build: (authorizationPayload) =>
						createPasskeyWalletInlineSubaccountCreateInstruction({
							...fields,
							authorizationPayload,
						}),
					validate: async () => {
						await context.activatedState(signal);
						if (await read(address, signal))
							throw new Error("Subaccount appeared while preparing creation");
					},
				});
				return confirmed(signature, async () => {
					await context.activatedState(signal);
					const result = await read(address, signal);
					if (
						!result ||
						!result.enabled ||
						result.createdNonce !== parentState.nonce ||
						result.vaultBump !== bump
					)
						throw new Error("Confirmed creation has no matching subaccount");
					return Object.freeze({ ...result, signature });
				});
			});
		},
		setSubaccountEnabled: ({ subaccountAddress, enabled, signal }) => {
			const address = new PublicKey(subaccountAddress);
			// Validate booleans before the first asynchronous operation.
			const fields = { ...common(address), enabled };
			const action = encodePasskeyWalletSubaccountToggleAction(fields);
			return context.mutate(async () => {
				const parentState = await context.activatedState(signal);
				const record = await read(address, signal);
				if (!record) throw new Error("Subaccount record does not exist");
				if (record.enabled === enabled) return undefined;
				const signature = await context.authorize({
					kind: 41,
					parentState,
					action,
					signal,
					prefix: [],
					additionalSigners: [],
					build: (authorizationPayload) =>
						createPasskeyWalletInlineSubaccountToggleInstruction({
							...fields,
							authorizationPayload,
						}),
					validate: async () => {
						await context.activatedState(signal);
						unchanged(record, await read(address, signal));
					},
				});
				await confirmed(signature, async () => {
					await context.activatedState(signal);
					unchanged({ ...record, enabled }, await read(address, signal));
				});
				return signature;
			});
		},
		executeSubaccount: ({ subaccountAddress, instruction, signal }) => {
			const address = new PublicKey(subaccountAddress);
			const action = {
				targetProgram: instruction.programId.toBytes(),
				accounts: instruction.keys.map((meta) => ({
					address: meta.pubkey.toBytes(),
					isSigner: meta.isSigner,
					isWritable: meta.isWritable,
				})),
				data: Uint8Array.from(instruction.data),
			};
			const encoded = encodePasskeyWalletSubaccountExecuteAction({ ...common(address), action });
			return context.mutate(async () => {
				const parentState = await context.activatedState(signal);
				const record = await read(address, signal);
				if (!record?.enabled) throw new Error("Subaccount is missing or disabled");
				if (
					action.accounts.some((meta) => equal(meta.address, vault.toBytes())) ||
					equal(action.targetProgram, vault.toBytes())
				)
					throw new TypeError("Subaccount CPI cannot include the parent vault");
				const fields = {
					...common(address),
					vaultAddress: new PublicKey(record.vaultAddress).toBytes(),
					action,
				};
				// Validate privileges before asking the root to approve.
				createSubaccountExecuteDescriptor(fields);
				return context.authorize({
					kind: 42,
					parentState,
					action: encoded,
					signal,
					prefix: [],
					additionalSigners: [],
					build: (authorizationPayload) =>
						createPasskeyWalletInlineSubaccountExecuteInstruction({
							...fields,
							authorizationPayload,
						}),
					validate: async () => {
						await context.activatedState(signal);
						unchanged(record, await read(address, signal));
					},
				});
			});
		},
	};
}
