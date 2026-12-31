import { PublicKey, TransactionInstruction } from "@solana/web3.js";

export interface NativeWalletTokenTransferInput {
	/** Canonical SPL Token or Token-2022 program address. */
	programAddress: string;
	mint: string;
	decimals: number;
	/** Existing token accounts. This helper does not create associated token accounts. */
	source: string;
	destination: string;
	/** Positive raw token units, bounded by u64. */
	amount: bigint;
}

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

function canonicalKey(value: string, field: string): PublicKey {
	try {
		if (typeof value === "string") {
			const key = new PublicKey(value);
			if (key.toBase58() === value) return key;
		}
	} catch {
		// Report the field consistently for malformed and noncanonical keys.
	}
	throw new Error(`Invalid native wallet token ${field}: expected a canonical address.`);
}

/**
 * Build one TransferChecked instruction using explicit existing token accounts.
 * The caller must validate actual accounts and Token-2022 extensions through raw preflight.
 */
export function buildNativeWalletTokenTransfer(
	input: NativeWalletTokenTransferInput,
	authority: string,
): TransactionInstruction {
	const { programAddress, mint, decimals, source, destination, amount } = input;
	if (programAddress !== TOKEN_PROGRAM && programAddress !== TOKEN_2022_PROGRAM)
		throw new Error("Invalid native wallet token program: expected SPL Token or Token-2022.");
	const programId = canonicalKey(programAddress, "program");
	const sourceKey = canonicalKey(source, "source");
	const mintKey = canonicalKey(mint, "mint");
	const destinationKey = canonicalKey(destination, "destination");
	const authorityKey = canonicalKey(authority, "authority");
	if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255)
		throw new Error("Invalid native wallet token decimals: expected an integer from 0 to 255.");
	if (typeof amount !== "bigint" || amount <= 0n || amount > 0xffffffffffffffffn)
		throw new Error("Invalid native wallet token amount: expected a positive u64 bigint.");
	const data = new Uint8Array(10);
	data[0] = 12;
	new DataView(data.buffer).setBigUint64(1, amount, true);
	data[9] = decimals;
	return new TransactionInstruction({
		programId,
		keys: [
			{ pubkey: sourceKey, isWritable: true, isSigner: false },
			{ pubkey: mintKey, isWritable: false, isSigner: false },
			{ pubkey: destinationKey, isWritable: true, isSigner: false },
			{ pubkey: authorityKey, isWritable: false, isSigner: true },
		],
		data,
	});
}
