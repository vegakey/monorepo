import {
	AddressLookupTableAccount,
	ComputeBudgetProgram,
	PublicKey,
	TransactionInstruction,
	TransactionMessage,
	VersionedTransaction,
} from "@solana/web3.js";

const TOP_LEVEL_PROGRAMS = new Set([
	ComputeBudgetProgram.programId.toBase58(),
	"Ed25519SigVerify111111111111111111111111111",
	"KeccakSecp256k11111111111111111111111111111",
	"Secp256r1SigVerify1111111111111111111111111",
]);

/** Capture instructions before any RPC or assertion callback can mutate them. */
export function snapshotExecutionInstructions(
	instructions: readonly TransactionInstruction[],
): TransactionInstruction[] {
	return instructions.map((instruction) => {
		if (TOP_LEVEL_PROGRAMS.has(instruction.programId.toBase58()))
			throw new TypeError(
				"Compute budget and precompile instructions cannot execute through CPI; extract execution instructions first",
			);
		return new TransactionInstruction({
			programId: new PublicKey(instruction.programId.toBytes()),
			keys: instruction.keys.map((key) => ({
				...key,
				pubkey: new PublicKey(key.pubkey.toBytes()),
			})),
			data: Uint8Array.from(instruction.data),
		});
	});
}

/** Imports instructions only. The original payer, lifetime and signatures are not reused. */
export function snapshotUnsignedTransaction(
	transaction: VersionedTransaction,
): VersionedTransaction {
	const snapshot = VersionedTransaction.deserialize(Uint8Array.from(transaction.serialize()));
	if (snapshot.signatures.some((signature) => signature.some((byte) => byte !== 0)))
		throw new TypeError(
			"Provide an unsigned transaction; execution rebuilds a new wallet transaction",
		);
	if (!["legacy", 0, 1].includes(snapshot.message.version))
		throw new TypeError("Provide a legacy, v0 or v1 transaction");
	return snapshot;
}

export async function importExecutionInstructions(
	transaction: VersionedTransaction,
	resolveLookupTable: (key: PublicKey) => Promise<AddressLookupTableAccount>,
): Promise<TransactionInstruction[]> {
	const tables =
		transaction.message.version === 0
			? await Promise.all(
					transaction.message.addressTableLookups.map((lookup) =>
						resolveLookupTable(lookup.accountKey),
					),
				)
			: [];
	return snapshotExecutionInstructions(
		TransactionMessage.decompile(transaction.message, {
			addressLookupTableAccounts: tables,
		}).instructions,
	);
}
