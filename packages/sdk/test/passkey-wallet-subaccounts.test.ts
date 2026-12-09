// @vitest-environment node
import { describe, expect, it } from "vitest";
import { concat, u16, u64 } from "../src/passkey-wallet/bytes";
import { encodePasskeyWalletCpiAction } from "../src/passkey-wallet";
import * as sub from "../src/passkey-wallet/subaccounts";

const key = (n: number) => new Uint8Array(32).fill(n);
const common = { programAddress: key(1), walletAddress: key(2), subaccountAddress: key(3) };
const cpi = {
	targetProgram: key(5),
	accounts: [{ address: key(6), isWritable: true, isSigner: true }],
	data: Uint8Array.of(7, 8),
};
const execution = { ...common, vaultAddress: key(6), action: cpi };
// Structural envelope fixture; cryptographic verification belongs to the program.
const proof = (action: Uint8Array) =>
	concat(
		u64(9n, "nonce"),
		u64(10n, "expiry"),
		u16(action.length, "action length"),
		action,
		u16(37, "auth length"),
		new Uint8Array(37),
		u16(2, "client length"),
		new TextEncoder().encode("{}"),
		new Uint8Array(2420).fill(11),
	);

describe("subaccount record", () => {
	function record() {
		const data = new Uint8Array(128);
		data.set(new TextEncoder().encode("VGSUB001"));
		data[8] = 254;
		data[9] = 1;
		data.set(common.walletAddress, 16);
		new DataView(data.buffer).setBigUint64(48, 0xffffffffffffffffn, true);
		return data;
	}
	it("decodes the exact layout, checks parent binding and snapshots storage", () => {
		const data = record();
		const state = sub.decodePasskeyWalletSubaccountState(data, {
			walletAddress: common.walletAddress,
		});
		expect(state).toEqual({
			vaultBump: 254,
			enabled: true,
			parentWalletAddress: common.walletAddress,
			createdNonce: 0xffffffffffffffffn,
		});
		data[9] = 0;
		expect(sub.decodePasskeyWalletSubaccountState(data).enabled).toBe(false);
		data.fill(0);
		expect(state.parentWalletAddress).toEqual(common.walletAddress);
		expect(() =>
			sub.decodePasskeyWalletSubaccountState(record(), { walletAddress: key(9) }),
		).toThrow("parent wallet");
	});
	it("rejects wrong length, magic, booleans, reserved bytes and zero parent", () => {
		for (const offset of [0, 7, 9, 10, 15, 56, 127]) {
			const data = record();
			data[offset] = 2;
			expect(() => sub.decodePasskeyWalletSubaccountState(data)).toThrow();
		}
		for (const data of [
			record().slice(1),
			concat(record(), Uint8Array.of(0)),
			record().fill(0, 16, 48),
		])
			expect(() => sub.decodePasskeyWalletSubaccountState(data)).toThrow();
	});
});

describe("subaccount actions and transports", () => {
	it("encodes record prefixes, strict bump and enabled fields", () => {
		expect(sub.encodePasskeyWalletSubaccountCreateAction({ ...common, vaultBump: 254 })).toEqual(
			concat(common.subaccountAddress, Uint8Array.of(254)),
		);
		for (const enabled of [true, false])
			expect(sub.encodePasskeyWalletSubaccountToggleAction({ ...common, enabled })).toEqual(
				concat(common.subaccountAddress, Uint8Array.of(Number(enabled))),
			);
		expect(sub.encodePasskeyWalletSubaccountExecuteAction(execution)).toEqual(
			concat(common.subaccountAddress, encodePasskeyWalletCpiAction(cpi)),
		);
		for (const vaultBump of [-1, 256, 1.5, NaN])
			expect(() =>
				sub.encodePasskeyWalletSubaccountCreateAction({ ...common, vaultBump }),
			).toThrow();
		expect(() =>
			sub.encodePasskeyWalletSubaccountToggleAction({
				...common,
				enabled: 1 as unknown as boolean,
			}),
		).toThrow("boolean");
		expect(() =>
			sub.encodePasskeyWalletSubaccountCreateAction({
				...common,
				subaccountAddress: new Uint8Array(32),
				vaultBump: 1,
			}),
		).toThrow("nonzero");
		expect(() =>
			sub.encodePasskeyWalletSubaccountExecuteAction({
				...execution,
				action: { ...cpi, accounts: [...cpi.accounts, ...cpi.accounts] },
			}),
		).toThrow("unique");
	});
	it("sets management privileges and puts the exact proof in inline data", () => {
		const create = { ...common, vaultBump: 254 };
		const toggle = { ...common, enabled: false };
		const cases = [
			[
				sub.createPasskeyWalletInlineSubaccountCreateInstruction({
					...create,
					authorizationPayload: proof(sub.encodePasskeyWalletSubaccountCreateAction(create)),
				}),
				168,
			],
			[
				sub.createPasskeyWalletInlineSubaccountToggleInstruction({
					...toggle,
					authorizationPayload: proof(sub.encodePasskeyWalletSubaccountToggleAction(toggle)),
				}),
				169,
			],
		] as const;
		for (const [inline, tag] of cases) {
			expect(inline.accounts).toEqual([
				{ address: common.walletAddress, isWritable: true, isSigner: false },
				{ address: common.subaccountAddress, isWritable: true, isSigner: tag === 168 },
			]);
			expect(inline.data[0]).toBe(tag);
		}
	});
	it("preserves ordered CPI accounts while removing outer vault signer privilege", () => {
		const payload = proof(sub.encodePasskeyWalletSubaccountExecuteAction(execution));
		const inline = sub.createPasskeyWalletInlineSubaccountExecuteInstruction({
			...execution,
			authorizationPayload: payload,
		});
		expect(inline.data).toEqual(concat(Uint8Array.of(170), payload));
		expect(inline.accounts).toEqual([
			{ address: common.walletAddress, isWritable: true, isSigner: false },
			{ address: common.subaccountAddress, isWritable: false, isSigner: false },
			{ address: execution.vaultAddress, isWritable: true, isSigner: false },
			{ address: cpi.targetProgram, isWritable: false, isSigner: false },
			{ address: execution.vaultAddress, isWritable: true, isSigner: false },
		]);
		const action = { ...cpi, accounts: [] };
		const readonly = sub.createPasskeyWalletInlineSubaccountExecuteInstruction({
			...execution,
			action,
			authorizationPayload: proof(
				sub.encodePasskeyWalletSubaccountExecuteAction({ ...execution, action }),
			),
		});
		expect(readonly.accounts[2]!.isWritable).toBe(false);
	});
	it("rejects malformed envelopes and mismatched selected record, bump, toggle or CPI", () => {
		const input = { ...common, vaultBump: 254 };
		const payload = proof(sub.encodePasskeyWalletSubaccountCreateAction(input));
		const badAuthenticator = payload.slice();
		new DataView(badAuthenticator.buffer).setUint16(51, 38, true);
		const badClient = payload.slice();
		new DataView(badClient.buffer).setUint16(90, 1025, true);
		const badAction = payload.slice();
		new DataView(badAction.buffer).setUint16(16, 34, true);
		for (const invalid of [
			badAction,
			badAuthenticator,
			badClient,
			payload.slice(0, -1),
			concat(payload, Uint8Array.of(0)),
			new Uint8Array(8193),
		])
			expect(() =>
				sub.createPasskeyWalletInlineSubaccountCreateInstruction({
					...input,
					authorizationPayload: invalid,
				}),
			).toThrow();
		for (const changed of [
			{ ...input, vaultBump: 253 },
			{ ...input, subaccountAddress: key(12) },
		])
			expect(() =>
				sub.createPasskeyWalletInlineSubaccountCreateInstruction({
					...changed,
					authorizationPayload: payload,
				}),
			).toThrow("does not match");
		expect(() =>
			sub.createPasskeyWalletInlineSubaccountToggleInstruction({
				...common,
				enabled: false,
				authorizationPayload: proof(
					sub.encodePasskeyWalletSubaccountToggleAction({ ...common, enabled: true }),
				),
			}),
		).toThrow("does not match");
		expect(() =>
			sub.createPasskeyWalletInlineSubaccountExecuteInstruction({
				...execution,
				action: { ...cpi, data: Uint8Array.of(99) },
				authorizationPayload: proof(sub.encodePasskeyWalletSubaccountExecuteAction(execution)),
			}),
		).toThrow("does not match");
	});
	it("rejects protected aliases, other CPI signers and self targets", () => {
		for (const protectedAddress of [common.walletAddress, common.subaccountAddress]) {
			for (const overrides of [
				{ vaultAddress: protectedAddress },
				{ action: { ...cpi, targetProgram: protectedAddress } },
				{
					action: {
						...cpi,
						accounts: [{ address: protectedAddress, isSigner: false, isWritable: false }],
					},
				},
			])
				expect(() =>
					sub.createPasskeyWalletInlineSubaccountExecuteInstruction({
						...execution,
						authorizationPayload: proof(sub.encodePasskeyWalletSubaccountExecuteAction(execution)),
						...overrides,
					}),
				).toThrow("protected");
		}
		expect(() =>
			sub.createPasskeyWalletInlineSubaccountExecuteInstruction({
				...execution,
				authorizationPayload: proof(sub.encodePasskeyWalletSubaccountExecuteAction(execution)),
				action: {
					...cpi,
					accounts: [{ address: common.programAddress, isSigner: false, isWritable: false }],
				},
			}),
		).toThrow("protected");
		expect(() =>
			sub.createPasskeyWalletInlineSubaccountExecuteInstruction({
				...execution,
				authorizationPayload: proof(sub.encodePasskeyWalletSubaccountExecuteAction(execution)),
				action: { ...cpi, targetProgram: common.programAddress },
			}),
		).toThrow("own CPI target");
		expect(() =>
			sub.createPasskeyWalletInlineSubaccountExecuteInstruction({
				...execution,
				authorizationPayload: proof(sub.encodePasskeyWalletSubaccountExecuteAction(execution)),
				action: { ...cpi, accounts: [{ address: key(12), isSigner: true, isWritable: false }] },
			}),
		).toThrow("Only the subaccount vault");
		expect(() =>
			sub.createPasskeyWalletInlineSubaccountCreateInstruction({
				...common,
				subaccountAddress: common.walletAddress,
				vaultBump: 1,
				authorizationPayload: proof(
					sub.encodePasskeyWalletSubaccountCreateAction({
						subaccountAddress: common.walletAddress,
						vaultBump: 1,
					}),
				),
			}),
		).toThrow("differ");
	});
});
