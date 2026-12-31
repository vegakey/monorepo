import { PublicKey } from "@solana/web3.js";

export const PLAYGROUND_GRANT_AUTHORITY_SEED = "playground-authority-v1";
export const PLAYGROUND_GRANT_WALLET_PROGRAM = new PublicKey(
	"54rAjxvhWJXsNns9a8dbapVLmsHppxbe9MmYSuZSE7E8",
);
export const PLAYGROUND_GRANT_GENESIS_HASH = "H2wXSzxAzWyzcwXs9c6aVye2yb1Rrqb11mmWz44sajnn";
export const PLAYGROUND_GRANT_RPC_URL = "http://127.0.0.1:8899";

/** Common address surface shared by the root and SDK web3 runtimes. */
export interface PlaygroundGrantAddress {
	toBytes(): Uint8Array;
	toBase58(): string;
}

export interface PlaygroundGrantInstructionFields<
	Address extends PlaygroundGrantAddress,
	Data extends Uint8Array = Uint8Array,
> {
	programId: Address;
	keys: { pubkey: Address; isSigner: boolean; isWritable: boolean }[];
	data: Data;
}

function equalAddress(a: PlaygroundGrantAddress, b: PlaygroundGrantAddress): boolean {
	const left = a.toBytes();
	const right = b.toBytes();
	return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

export async function derivePlaygroundGrantAuthority(
	wallet: PlaygroundGrantAddress,
	callerProgram: PlaygroundGrantAddress,
): Promise<PublicKey> {
	return (
		await PublicKey.findProgramAddress(
			[new TextEncoder().encode(PLAYGROUND_GRANT_AUTHORITY_SEED), wallet.toBytes()],
			new PublicKey(callerProgram.toBytes()),
		)
	)[0];
}

/** Construct the result with the caller's own TransactionInstruction runtime. */
export async function wrapPlaygroundNativeInstruction<
	Address extends PlaygroundGrantAddress,
	Data extends Uint8Array,
>(
	native: PlaygroundGrantInstructionFields<Address, Data>,
	callerProgram: Address,
): Promise<PlaygroundGrantInstructionFields<Address, Data>> {
	if (!equalAddress(native.programId, PLAYGROUND_GRANT_WALLET_PROGRAM))
		throw new Error("The playground caller requires the pinned local wallet program");
	if (![23, 24].includes(native.data[0] ?? 0) || native.data.length < 19)
		throw new Error("The playground caller accepts only native instructions 23 and 24");
	if (native.keys.length < 6 || native.keys.length > 32)
		throw new Error("The playground caller supports 6 through 32 wallet accounts");
	const wallet = native.keys[0]!;
	const authority = await derivePlaygroundGrantAuthority(wallet.pubkey, callerProgram);
	if (!equalAddress(native.keys[1]!.pubkey, authority))
		throw new Error("The native authority must be the caller PDA for this wallet");
	if (native.keys.some((key, i) => i !== 1 && equalAddress(key.pubkey, authority)))
		throw new Error("The authority cannot appear in another account slot");
	return {
		programId: callerProgram,
		keys: [
			{ pubkey: native.programId, isSigner: false, isWritable: false },
			...native.keys.map((key, index) => ({
				...key,
				isSigner: index === 1 ? false : key.isSigner,
			})),
		],
		data: native.data,
	};
}
