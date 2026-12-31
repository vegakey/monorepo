import {
	PublicKey,
	TransactionInstruction,
	TransactionMessage,
	VersionedTransaction,
	type Blockhash,
} from "@solana/web3.js";

/** These resources are part of the signed message, including payload-account transactions. */
export const ACCOUNT_WALLET_TRANSACTION_RESOURCES = Object.freeze({
	computeUnitLimit: 1_400_000,
	loadedAccountsDataSizeLimit: 64 * 1024 * 1024,
	priorityFeeLamports: 0n,
});
export const ACCOUNT_WALLET_TRANSACTION_MAX_BYTES = 4096;

export function accountWalletMessage(
	payerKey: PublicKey,
	recentBlockhash: Blockhash,
	instructions: TransactionInstruction[],
) {
	return new TransactionMessage({ payerKey, recentBlockhash, instructions }).compileToV1Message(
		ACCOUNT_WALLET_TRANSACTION_RESOURCES,
	);
}

export function equalWalletBytes(left: Uint8Array, right: Uint8Array): boolean {
	return left.length === right.length && left.every((value, index) => value === right[index]);
}

export function requireAccountWalletV1(transaction: VersionedTransaction): void {
	if (transaction.message.version !== 1)
		throw new Error(
			"Retained wallet transactions require v1 before broadcast; reconcile the original signature first.",
		);
	const config = transaction.message.transactionConfig;
	if (
		config?.computeUnitLimit !== ACCOUNT_WALLET_TRANSACTION_RESOURCES.computeUnitLimit ||
		config.loadedAccountsDataSizeLimit !==
			ACCOUNT_WALLET_TRANSACTION_RESOURCES.loadedAccountsDataSizeLimit ||
		config.priorityFeeLamports !== ACCOUNT_WALLET_TRANSACTION_RESOURCES.priorityFeeLamports
	)
		throw new Error("Wallet transaction resources changed after preparation.");
}

/** Legacy v0 wires may only be inspected to settle an already submitted signature. */
export async function validateAccountWalletTransaction(
	transaction: VersionedTransaction,
	wire: Uint8Array,
	payer: PublicKey,
): Promise<void> {
	if (
		(transaction.version !== 0 && transaction.version !== 1) ||
		wire.length > ACCOUNT_WALLET_TRANSACTION_MAX_BYTES ||
		!equalWalletBytes(transaction.serialize(), wire) ||
		!transaction.message.staticAccountKeys[0]?.equals(payer) ||
		transaction.signatures.length !== transaction.message.header.numRequiredSignatures ||
		transaction.signatures.length === 0
	)
		throw new Error("Invalid wallet journal wire.");
	if (transaction.version === 1) requireAccountWalletV1(transaction);
	const message = transaction.message.serialize();
	const valid = await Promise.all(
		transaction.signatures.map((signature, index) =>
			transaction.message.staticAccountKeys[index]!.verifySignature(signature, message),
		),
	);
	if (valid.some((value) => !value)) throw new Error("Invalid wallet journal signatures.");
}

/** Recompilation binds every account flag, instruction, blockhash and resource field. */
export function validateAccountWalletMessage(
	transaction: VersionedTransaction,
	payer: PublicKey,
	instructions: TransactionInstruction[],
): void {
	if (transaction.version !== 1) return;
	const expected = accountWalletMessage(payer, transaction.message.recentBlockhash, instructions);
	if (!equalWalletBytes(expected.serialize(), transaction.message.serialize()))
		throw new Error("Wallet journal message does not match its approved operation.");
}
