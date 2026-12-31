import { describe, expect, test } from "bun:test";
import { AccountRole, createNoopSigner, getAddressDecoder, type AccountMeta } from "@solana/kit";
import * as generated from "../clients/typescript/src/generated";
import * as sdk from "../../../packages/sdk/src/passkey-wallet";

const key = (n: number) => new Uint8Array(32).fill(n);
const address = (n: number) => getAddressDecoder().decode(key(n));
const common = {
	programAddress: key(1),
	walletAddress: key(2),
	subaccountAddress: key(4),
};
const config = { programAddress: address(1) };
const subaccount = createNoopSigner(address(4));
const root = { wallet: address(2), subaccount };
const action: sdk.PasskeyWalletCpiAction = {
	targetProgram: key(6),
	accounts: [
		{ address: key(5), isSigner: true, isWritable: true },
		{ address: key(7), isSigner: false, isWritable: false },
	],
	data: Uint8Array.of(8, 9, 10),
};
const execute = { ...common, vaultAddress: key(5), action };
const tail: AccountMeta[] = [
	{ address: address(5), role: AccountRole.WRITABLE },
	{ address: address(6), role: AccountRole.READONLY },
	{ address: address(5), role: AccountRole.WRITABLE },
	{ address: address(7), role: AccountRole.READONLY },
];
const sysvar: AccountMeta = {
	address: getAddressDecoder().decode(sdk.PASSKEY_WALLET_INSTRUCTIONS_SYSVAR),
	role: AccountRole.READONLY,
};
function parity(
	actual: { data: ArrayLike<number>; programAddress: string; accounts: readonly AccountMeta[] },
	expected: sdk.PasskeyWalletInstruction,
) {
	expect<unknown>(new Uint8Array(actual.data)).toEqual(expected.data);
	expect(actual.programAddress).toBe(getAddressDecoder().decode(expected.programAddress));
	expect(
		actual.accounts.map((a) => ({
			address: a.address,
			isWritable: (a.role & 1) !== 0,
			isSigner: (a.role & 2) !== 0,
		})),
	).toEqual(
		expected.accounts.map((a) => ({ ...a, address: getAddressDecoder().decode(a.address) })),
	);
}
function envelope(bytes: Uint8Array) {
	return new Uint8Array(
		generated.getAuthorizationEs256Encoder().encode({
			nonce: 0x0102030405060708n,
			expiry: 1700000000n,
			action: bytes,
			authenticatorData: new Uint8Array(37),
			clientDataJson: Uint8Array.of(123),
			signature: new Uint8Array(64),
		}),
	);
}

describe("generated subaccount and SDK compatibility", () => {
	test("all action codecs match SDK bytes including nested CPI flags and length prefixes", () => {
		expect<unknown>(
			new Uint8Array(
				generated.getCreateSubaccountActionEncoder().encode({ subaccount: key(4), vaultBump: 253 }),
			),
		).toEqual(sdk.encodePasskeyWalletSubaccountCreateAction({ ...common, vaultBump: 253 }));
		for (const enabled of [false, true]) {
			expect<unknown>(
				new Uint8Array(
					generated
						.getSetSubaccountEnabledActionEncoder()
						.encode({ subaccount: key(4), enabled: Number(enabled) }),
				),
			).toEqual(sdk.encodePasskeyWalletSubaccountToggleAction({ ...common, enabled }));
		}
		const bytes = new Uint8Array(
			generated.getSubaccountCpiActionEncoder().encode({
				subaccount: key(4),
				action: {
					targetProgram: key(6),
					accounts: [
						{ key: key(5), flags: 3 },
						{ key: key(7), flags: 0 },
					],
					data: action.data,
				},
			}),
		);
		expect<unknown>(bytes).toEqual(sdk.encodePasskeyWalletSubaccountExecuteAction(execute));
		expect(bytes[64]).toBe(2);
		expect(bytes.slice(131, 133)).toEqual(Uint8Array.of(3, 0));
	});

	test("inline builders preserve tags, signer privileges, exact signed envelope and account tails", () => {
		const create = { ...common, vaultBump: 253 };
		const toggle = { ...common, enabled: false };
		const createPayload = envelope(sdk.encodePasskeyWalletSubaccountCreateAction(create));
		const togglePayload = envelope(sdk.encodePasskeyWalletSubaccountToggleAction(toggle));
		const executePayload = envelope(sdk.encodePasskeyWalletSubaccountExecuteAction(execute));
		const values = [
			[
				168,
				createPayload,
				generated.getInlineCreateSubaccountInstruction(
					{ ...root, authorizationPayload: createPayload },
					config,
				),
				sdk.createPasskeyWalletInlineSubaccountCreateInstruction({
					...create,
					authorizationPayload: createPayload,
				}),
			],
			[
				169,
				togglePayload,
				generated.getInlineSetSubaccountEnabledInstruction(
					{ ...root, authorizationPayload: togglePayload },
					config,
				),
				sdk.createPasskeyWalletInlineSubaccountToggleInstruction({
					...toggle,
					authorizationPayload: togglePayload,
				}),
			],
			[
				170,
				executePayload,
				generated.getInlineExecuteSubaccountInstruction(
					{ ...root, authorizationPayload: executePayload },
					{ ...config, remainingAccounts: [...tail, sysvar] },
				),
				sdk.withPasskeyWalletEs256InstructionsSysvar(
					sdk.createPasskeyWalletInlineSubaccountExecuteInstruction({
						...execute,
						authorizationPayload: executePayload,
					}),
				),
			],
		] as const;
		for (const [tag, payload, actual, expected] of values) {
			parity(actual, expected);
			expect<unknown>(new Uint8Array(actual.data)).toEqual(Uint8Array.of(tag, ...payload));
			expect(actual.accounts[1]!.address).toBe(subaccount.address);
			expect(actual.accounts[1]!.role).toBe(
				tag === 168
					? AccountRole.WRITABLE_SIGNER
					: tag === 169
						? AccountRole.WRITABLE
						: AccountRole.READONLY,
			);
		}
		expect(values[2][2].accounts.slice(2)).toEqual([...tail, sysvar]);
		parity(
			generated.getInlineCreateSubaccountInstruction(
				{ ...root, authorizationPayload: createPayload },
				{ ...config, remainingAccounts: [sysvar] },
			),
			sdk.withPasskeyWalletEs256InstructionsSysvar(values[0][3]),
		);
		expect(() =>
			generated.getInlineCreateSubaccountInstruction(
				{ ...root, authorizationPayload: createPayload },
				undefined as never,
			),
		).toThrow();
		expect(
			generated.getInlineExecuteSubaccountInstruction(
				{ ...root, authorizationPayload: executePayload },
				{ programAddress: address(9) },
			).programAddress,
		).toBe(address(9));
	});

	test("record decoders agree on fields and reject malformed storage", () => {
		const bytes = new Uint8Array(128);
		bytes.set(new TextEncoder().encode("VGSUB001"));
		bytes[8] = 253;
		bytes[9] = 1;
		bytes.set(key(2), 16);
		new DataView(bytes.buffer).setBigUint64(48, 0x0102030405060708n, true);
		for (const enabled of [0, 1]) {
			bytes[9] = enabled;
			const decoded = generated.getSubaccountDecoder().decode(bytes);
			const portable = sdk.decodePasskeyWalletSubaccountState(bytes, { walletAddress: key(2) });
			expect(decoded.wallet).toEqual(portable.parentWalletAddress);
			expect(decoded.vaultBump).toBe(portable.vaultBump);
			expect(decoded.enabled === 1).toBe(portable.enabled);
			expect(decoded.createdNonce).toBe(portable.createdNonce);
			expect(new Uint8Array(generated.getSubaccountEncoder().encode(decoded))).toEqual(bytes);
		}
		expect(generated.identifyPasskeyWalletAccount(bytes)).toBe(
			generated.PasskeyWalletAccount.Subaccount,
		);
		const malformed = [bytes.slice(0, -1), Uint8Array.of(...bytes, 0)];
		for (const offset of [0, 7, 9, 10, 15, 56, 127]) {
			const bad = bytes.slice();
			bad[offset] = 255;
			malformed.push(bad);
		}
		const zeroWallet = bytes.slice();
		zeroWallet.fill(0, 16, 48);
		malformed.push(zeroWallet);
		for (const bad of malformed) {
			expect(() => generated.getSubaccountDecoder().decode(bad)).toThrow();
			expect(() => sdk.decodePasskeyWalletSubaccountState(bad)).toThrow();
		}
		expect(() =>
			sdk.decodePasskeyWalletSubaccountState(bytes, { walletAddress: key(8) }),
		).toThrow();
	});

	test("event decoders enforce v1 headers, fixed lengths and changed enabled flag", () => {
		for (const [kind, size, decoder] of [
			[40, 115, generated.getSubaccountChangedEventDecoder],
			[41, 149, generated.getSubaccountExecutedEventDecoder],
		] as const) {
			const bytes = new Uint8Array(size);
			bytes.set(new TextEncoder().encode("VGEVENT1"));
			bytes[8] = 1;
			bytes[9] = kind;
			expect(decoder().decode(bytes).kind).toBe(kind);
			expect(() => decoder().decode(bytes.slice(0, -1))).toThrow();
			expect(() => decoder().decode(Uint8Array.of(...bytes, 0))).toThrow();
			for (const offset of [0, 8, 9]) {
				const bad = bytes.slice();
				bad[offset] = 255;
				expect(() => decoder().decode(bad)).toThrow();
			}
			if (kind === 40) {
				bytes[114] = 2;
				expect(() => decoder().decode(bytes)).toThrow();
			}
		}
	});
});
