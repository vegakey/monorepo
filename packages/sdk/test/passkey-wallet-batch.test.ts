// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	createPasskeyWalletChallenge,
	createPasskeyWalletInlineBatchExecuteInstruction,
	encodePasskeyWalletAuthorization,
	encodePasskeyWalletBatchAction,
	encodePasskeyWalletScopedExecuteAction,
	encodePasskeyWalletScopedBatchExecuteAction,
	validatePasskeyWalletBatchAction,
	withPasskeyWalletEs256InstructionsSysvar,
	type PasskeyWalletBatchAction,
} from "../src/passkey-wallet";
import { base64url } from "../src/passkey-wallet/bytes";

const key = (value: number) => new Uint8Array(32).fill(value);
const hex = (value: Uint8Array) => Buffer.from(value).toString("hex");
const common = { programAddress: key(1), walletAddress: key(2), vaultAddress: key(6) };
function batch(): PasskeyWalletBatchAction {
	return {
		instructions: [
			{
				targetProgram: key(4),
				accounts: [
					{ address: key(6), isSigner: true, isWritable: true },
					{ address: key(7), isSigner: false, isWritable: true },
				],
				data: Uint8Array.of(1, 2, 3),
			},
			{
				targetProgram: key(4),
				accounts: [
					{ address: key(6), isSigner: true, isWritable: false },
					{ address: key(8), isSigner: false, isWritable: true },
				],
				data: Uint8Array.of(9),
			},
		],
	};
}
async function proof(action: Uint8Array) {
	const authorization = {
		...common,
		domain: key(3),
		nonce: 7n,
		expiry: 1700000000n,
		kind: 10 as const,
		action,
	};
	const auth = new Uint8Array(37);
	auth.set(key(5));
	auth[32] = 5;
	return encodePasskeyWalletAuthorization(
		authorization,
		{
			authenticatorData: auth,
			clientDataJSON: new TextEncoder().encode(
				JSON.stringify({
					type: "webauthn.get",
					challenge: base64url(await createPasskeyWalletChallenge(authorization)),
					origin: "https://wallet.example",
				}),
			),
			signature: new Uint8Array(2420),
		},
		{ rpIdHash: key(5), origin: "https://wallet.example" },
	);
}

describe("indexed passkey CPI bundles", () => {
	it("preserves the retained v1 signer-prefixed single and batch execute wire", async () => {
		const signer = "03".repeat(32);
		// Independent pre-v2 Rust table fixture. Execute actions contain no policy version or cap byte.
		expect(
			hex(
				await encodePasskeyWalletScopedBatchExecuteAction({
					signerAddress: key(3),
					action: batch(),
				}),
			),
		).toBe(
			signer +
				"04e44a5f4330803b8a01a4bc52578c50b03e000a60de1efbe60582ed5c635020e0020002010302020300010203000201010302010009",
		);
		expect(
			hex(
				encodePasskeyWalletScopedExecuteAction({
					signerAddress: key(3),
					action: batch().instructions[0]!,
				}),
			),
		).toBe(
			signer +
				"04".repeat(32) +
				"02" +
				"06".repeat(32) +
				"03" +
				"07".repeat(32) +
				"02" +
				"0300010203",
		);
	});
	it.each([17, 255])("encodes %i calls inline", async (count) => {
		const action = {
			instructions: Array.from({ length: count }, () => ({
				targetProgram: key(4),
				accounts: [],
				data: new Uint8Array(),
			})),
		};
		const encoded = await encodePasskeyWalletBatchAction(action);
		expect(encoded[33]).toBe(count);
		expect(() => validatePasskeyWalletBatchAction(encoded)).not.toThrow();
		const content = await proof(encoded);
		const inline = await createPasskeyWalletInlineBatchExecuteInstruction({
			...common,
			action,
			authorizationPayload: content,
		});
		expect(inline.data[0]).toBe(138);
		expect(inline.data.slice(1)).toEqual(content);
	});
	it("matches the independent Rust table and challenge fixture", async () => {
		const action = await encodePasskeyWalletBatchAction(batch());
		expect(hex(action)).toBe(
			"04e44a5f4330803b8a01a4bc52578c50b03e000a60de1efbe60582ed5c635020e0020002010302020300010203000201010302010009",
		);
		expect(
			hex(
				await createPasskeyWalletChallenge({
					...common,
					domain: key(3),
					nonce: 7n,
					expiry: 1700000000n,
					kind: 10,
					action,
				}),
			),
		).toBe("e547b4f12c02c52d06a5fbc568063fadb32e0a5c57ccc3fc9b9acbe38f96bf32");
	});
	it("deduplicates the outer table and preserves per-call privileges and repeated account positions", async () => {
		const input = batch();
		const first = input.instructions[0]!;
		const repeated = {
			instructions: [
				{ ...first, accounts: [...first.accounts, first.accounts[0]!] },
				input.instructions[1]!,
			],
		};
		const action = await encodePasskeyWalletBatchAction(repeated);
		expect(action[0]).toBe(4);
		expect(Array.from(action.slice(34, 42))).toEqual([0, 3, 1, 3, 2, 2, 1, 3]);
		const value = await createPasskeyWalletInlineBatchExecuteInstruction({
			...common,
			authorizationPayload: await proof(action),
			action: repeated,
		});
		expect(value.accounts.map((meta) => hex(meta.address))).toEqual(
			[2, 6, 4, 6, 7, 8].map((byte) => hex(key(byte))),
		);
		expect(value.accounts.every((meta) => !meta.isSigner)).toBe(true);
		expect(value.accounts[3]!.isWritable).toBe(true);
	});
	it("forwards external signer requirements only when the signed meta requests them", async () => {
		const action = {
			instructions: [
				{
					targetProgram: key(4),
					accounts: [{ address: key(9), isSigner: true, isWritable: false }],
					data: new Uint8Array(),
				},
			],
		};
		const value = await createPasskeyWalletInlineBatchExecuteInstruction({
			...common,
			authorizationPayload: await proof(await encodePasskeyWalletBatchAction(action)),
			action,
		});
		expect(value.accounts.at(-1)).toEqual({ address: key(9), isSigner: true, isWritable: false });
	});
	it("carries an exact proof inline and rejects any substitution of its bundle", async () => {
		const action = batch();
		const content = await proof(await encodePasskeyWalletBatchAction(action));
		const value = await createPasskeyWalletInlineBatchExecuteInstruction({
			...common,
			action,
			authorizationPayload: content,
		});
		expect(value.data[0]).toBe(138);
		expect(value.data.slice(1)).toEqual(content);
		expect(value.accounts.map((meta) => hex(meta.address))).toEqual(
			[2, 6, 4, 6, 7, 8].map((byte) => hex(key(byte))),
		);
		expect(withPasskeyWalletEs256InstructionsSysvar(value).accounts).toHaveLength(7);
		const changed = { instructions: action.instructions.toReversed() };
		await expect(
			createPasskeyWalletInlineBatchExecuteInstruction({
				...common,
				action: changed,
				authorizationPayload: content,
			}),
		).rejects.toThrow("does not match");
		content.fill(0);
		expect(value.data.slice(1).some(Boolean)).toBe(true);
	});
	it("snapshots addresses, flags and data before hashing asynchronously", async () => {
		const instruction = {
			targetProgram: key(4),
			accounts: [{ address: key(6), isSigner: true, isWritable: true }],
			data: Uint8Array.of(7),
		};
		const expected = await encodePasskeyWalletBatchAction({ instructions: [instruction] });
		const pending = encodePasskeyWalletBatchAction({ instructions: [instruction] });
		instruction.targetProgram.fill(9);
		instruction.accounts[0]!.address.fill(9);
		instruction.accounts[0]!.isWritable = false;
		instruction.data.fill(9);
		expect(await pending).toEqual(expected);
	});
	it("binds changed programs, table keys, flags, instruction order and data to distinct approvals", async () => {
		const original = batch();
		const expected = await encodePasskeyWalletBatchAction(original);
		const first = original.instructions[0]!;
		const cases = [
			{ instructions: [{ ...first, targetProgram: key(10) }, original.instructions[1]!] },
			{
				instructions: [
					{ ...first, accounts: [{ ...first.accounts[0]!, address: key(10) }, first.accounts[1]!] },
					original.instructions[1]!,
				],
			},
			{
				instructions: [
					{ ...first, accounts: [{ ...first.accounts[0]!, isSigner: false }, first.accounts[1]!] },
					original.instructions[1]!,
				],
			},
			{ instructions: [original.instructions[1]!, first] },
			{ instructions: [{ ...first, data: Uint8Array.of(1, 2, 4) }, original.instructions[1]!] },
		];
		for (const value of cases)
			expect(await encodePasskeyWalletBatchAction(value)).not.toEqual(expected);
	});
	it("rejects wallet and program aliases", async () => {
		for (const forbidden of [1, 2]) {
			const action = {
				instructions: [
					{
						targetProgram: key(4),
						accounts: [{ address: key(forbidden), isSigner: false, isWritable: false }],
						data: new Uint8Array(),
					},
				],
			};
			await expect(
				createPasskeyWalletInlineBatchExecuteInstruction({
					...common,
					authorizationPayload: await proof(await encodePasskeyWalletBatchAction(action)),
					action,
				}),
			).rejects.toThrow();
		}
	});
	it("rejects malformed indexes, counts, flags, lengths and trailing bytes", async () => {
		const valid = await encodePasskeyWalletBatchAction(batch());
		for (const [offset, value] of [
			[0, 0],
			[0, 65],
			[33, 0],
			[33, 17],
			[34, 4],
			[35, 65],
			[36, 4],
			[37, 4],
			[40, 255],
			[41, 255],
		]) {
			const changed = valid.slice();
			changed[offset!] = value!;
			expect(() => validatePasskeyWalletBatchAction(changed)).toThrow();
		}
		for (let length = 0; length < valid.length; length++)
			expect(() => validatePasskeyWalletBatchAction(valid.slice(0, length))).toThrow();
		expect(() => validatePasskeyWalletBatchAction(new Uint8Array([...valid, 0]))).toThrow();
	});
	it("enforces independent instruction, account, data and aggregate action bounds", async () => {
		const first = batch().instructions[0]!;
		await expect(encodePasskeyWalletBatchAction({ instructions: [] })).rejects.toThrow();
		await expect(
			encodePasskeyWalletBatchAction({ instructions: Array(256).fill(first) }),
		).rejects.toThrow();
		await expect(
			encodePasskeyWalletBatchAction({ instructions: [{ ...first, data: new Uint8Array(1025) }] }),
		).rejects.toThrow();
		await expect(
			encodePasskeyWalletBatchAction({
				instructions: [
					{ ...first, data: new Uint8Array(1024) },
					{ ...first, data: new Uint8Array(1024) },
				],
			}),
		).rejects.toThrow();
		const accounts = Array.from({ length: 64 }, (_, value) => ({
			address: key(value + 10),
			isSigner: false,
			isWritable: false,
		}));
		await expect(
			encodePasskeyWalletBatchAction({ instructions: [{ ...first, accounts }] }),
		).rejects.toThrow("64 unique");
		const max = await encodePasskeyWalletBatchAction({
			instructions: [{ ...first, accounts: accounts.slice(0, 63) }],
		});
		expect(max[0]).toBe(64);
	});
});
