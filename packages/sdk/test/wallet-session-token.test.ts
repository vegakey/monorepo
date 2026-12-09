// @vitest-environment node
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
	buildNativeWalletTokenTransfer,
	type NativeWalletTokenTransferInput,
} from "../src/wallet-session-token";

const programs = [
	"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
	"TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
];
const address = (byte: number) => new PublicKey(new Uint8Array(32).fill(byte)).toBase58();
const authority = address(4);
function input(): NativeWalletTokenTransferInput {
	return {
		programAddress: programs[0]!,
		mint: address(2),
		decimals: 9,
		source: address(1),
		destination: address(3),
		amount: 0x0807060504030201n,
	};
}

describe("buildNativeWalletTokenTransfer", () => {
	it.each(programs)("encodes canonical TransferChecked for %s", (programAddress) => {
		const value = { ...input(), programAddress };
		const instruction = buildNativeWalletTokenTransfer(value, authority);
		expect(instruction.programId.toBase58()).toBe(programAddress);
		expect(Array.from(instruction.data)).toEqual([12, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
		expect(
			instruction.keys.map(({ pubkey, isWritable, isSigner }) => ({
				address: pubkey.toBase58(),
				isWritable,
				isSigner,
			})),
		).toEqual([
			{ address: value.source, isWritable: true, isSigner: false },
			{ address: value.mint, isWritable: false, isSigner: false },
			{ address: value.destination, isWritable: true, isSigner: false },
			{ address: authority, isWritable: false, isSigner: true },
		]);
	});

	it.each([0, 255])("accepts decimals boundary %s and maximum u64", (decimals) => {
		const instruction = buildNativeWalletTokenTransfer(
			{
				...input(),
				decimals,
				amount: 0xffffffffffffffffn,
			},
			authority,
		);
		expect(Array.from(instruction.data)).toEqual([
			12,
			255,
			255,
			255,
			255,
			255,
			255,
			255,
			255,
			decimals,
		]);
	});

	it("accepts one raw unit", () => {
		expect(
			Array.from(buildNativeWalletTokenTransfer({ ...input(), amount: 1n }, authority).data),
		).toEqual([12, 1, 0, 0, 0, 0, 0, 0, 0, 9]);
	});

	it.each([address(5), ` ${programs[0]}`, `${programs[0]} `, "", undefined])(
		"rejects unsupported or noncanonical program %s",
		(programAddress) => {
			expect(() =>
				buildNativeWalletTokenTransfer(
					{ ...input(), programAddress } as NativeWalletTokenTransferInput,
					authority,
				),
			).toThrow(/token program/);
		},
	);

	for (const field of ["source", "mint", "destination", "authority"] as const) {
		it.each(["", "invalid", "1", `${address(1)} `, new PublicKey(address(1)), undefined])(
			`rejects invalid or noncanonical ${field} %s`,
			(value) => {
				const transfer = input();
				if (field !== "authority") Object.assign(transfer, { [field]: value });
				expect(() =>
					buildNativeWalletTokenTransfer(
						transfer,
						field === "authority" ? (value as string) : authority,
					),
				).toThrow(new RegExp(`token ${field}`));
			},
		);
	}

	it.each([-1, 256, 1.5, NaN, Infinity, "9", undefined])(
		"rejects invalid decimals %s",
		(decimals) => {
			expect(() =>
				buildNativeWalletTokenTransfer(
					{ ...input(), decimals } as NativeWalletTokenTransferInput,
					authority,
				),
			).toThrow(/token decimals/);
		},
	);

	it.each([0n, -1n, 0x10000000000000000n, 1, "1", undefined])(
		"rejects invalid amount %s",
		(amount) => {
			expect(() =>
				buildNativeWalletTokenTransfer(
					{ ...input(), amount } as NativeWalletTokenTransferInput,
					authority,
				),
			).toThrow(/token amount/);
		},
	);

	it("does not mutate input or share output buffers and account metadata", () => {
		const value = Object.freeze(input());
		const first = buildNativeWalletTokenTransfer(value, authority);
		first.data[0] = 0;
		first.keys[0]!.isSigner = true;
		first.keys[0]!.pubkey = new PublicKey(address(9));
		const next = buildNativeWalletTokenTransfer(value, authority);
		expect(next.data[0]).toBe(12);
		expect(next.keys[0]!.isSigner).toBe(false);
		expect(next.keys[0]!.pubkey.toBase58()).toBe(value.source);
		expect(value).toEqual(input());
	});
});
