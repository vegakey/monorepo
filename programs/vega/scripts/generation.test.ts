import { describe, expect, test } from "bun:test";
import { createNoopSigner, getAddressDecoder, AccountRole, type AccountMeta } from "@solana/kit";
import * as generated from "../clients/typescript/src/generated";
import * as sdk from "../../../packages/sdk/src/passkey-wallet";
import { base64url } from "../../../packages/sdk/src/passkey-wallet/bytes";
import { compareTree, temporary } from "./lib/files";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
	createWalletIdl,
	PROTOCOL_ALGORITHMS,
	DELEGATE_ALGORITHMS,
	NATIVE_AUTHORITY,
} from "./lib/wallet-idl";

const key = (n: number) => new Uint8Array(32).fill(n);
const address = (n: number) => getAddressDecoder().decode(key(n));
const config = { programAddress: address(1) };
const wallet = createNoopSigner(address(2));
function parity(
	actual: { data: ArrayLike<number>; programAddress: string; accounts: readonly AccountMeta[] },
	expected: sdk.PasskeyWalletInstruction,
) {
	expect<unknown>(new Uint8Array(actual.data)).toEqual(expected.data);
	expect(actual.programAddress).toBe(getAddressDecoder().decode(expected.programAddress));
	expect(
		actual.accounts.map((a) => ({
			address: a.address,
			isSigner: (a.role & 2) !== 0,
			isWritable: (a.role & 1) !== 0,
		})),
	).toEqual(
		expected.accounts.map((a) => ({ ...a, address: getAddressDecoder().decode(a.address) })),
	);
}
const common = { programAddress: key(1), walletAddress: key(2) };
const origin = "https://example.com";
const policy = {
	domain: key(4),
	rpIdHash: key(5),
	origin,
	publicKey: new Uint8Array(1312).fill(6),
};
const esPolicy = {
	...policy,
	origins: [origin],
	publicKey: Uint8Array.from([2, ...new Uint8Array(32).fill(6)]),
};
const falconPolicy = {
	...esPolicy,
	publicKey: Uint8Array.from([9, ...new Uint8Array(896).fill(6)]),
};
const enc = new TextEncoder();

function authorization(action: Uint8Array): Uint8Array {
	return new Uint8Array(
		generated.getAuthorizationEs256Encoder().encode({
			nonce: 8n,
			expiry: 1000n,
			action,
			authenticatorData: new Uint8Array(37),
			clientDataJson: Uint8Array.of(123),
			signature: new Uint8Array(64),
		}),
	);
}

describe("native runtime authority wire contract", () => {
	test("native enrollment is scoped and never widens cryptographic root APIs", () => {
		const root = createWalletIdl().program;
		expect(NATIVE_AUTHORITY.id).toBe(4);
		expect(Object.values(PROTOCOL_ALGORITHMS).map((a) => a.id)).toEqual([0, 1, 2]);
		expect(Object.values(DELEGATE_ALGORITHMS).map((a) => a.id)).toEqual([0, 1, 2, 3]);
		const names: string[] = (root.definedTypes ?? []).map((t) => t.name);
		expect(names).toContain("scopedSignerEnrollmentNativeAction");
		for (const name of [
			"initializationNative",
			"authorizationNative",
			"scopedSignerAuthorizationNative",
			"signerEnrollmentNativeAction",
		])
			expect(names).not.toContain(name);
		for (const tag of [151, 152])
			expect(() => generated.identifyPasskeyWalletInstruction(Uint8Array.of(tag))).toThrow();
		const canonicalPolicy = new Uint8Array(26);
		canonicalPolicy[0] = 3;
		canonicalPolicy[1] = 2;
		const value = {
			signer: key(8),
			grantId: 0x0102030405060708n,
			algorithm: 4,
			publicKey: key(6),
			policy: canonicalPolicy,
		};
		const bytes = new Uint8Array(
			generated.getScopedSignerEnrollmentNativeActionEncoder().encode(value),
		);
		expect(bytes.length).toBe(32 + 8 + 1 + 32 + 2 + 26);
		expect(bytes.slice(32, 41)).toEqual(Uint8Array.of(8, 7, 6, 5, 4, 3, 2, 1, 4));
		expect(bytes.slice(41, 73)).toEqual(key(6));
		expect(bytes.slice(73, 75)).toEqual(Uint8Array.of(26, 0));
		expect(
			generated.getScopedSignerEnrollmentNativeActionDecoder().decode(bytes).publicKey,
		).toEqual(key(6));
		for (const invalid of [
			{ ...value, algorithm: 0 },
			{ ...value, publicKey: new Uint8Array(31) },
			{ ...value, policy: new Uint8Array(25) },
		])
			expect(() =>
				generated.getScopedSignerEnrollmentNativeActionEncoder().encode(invalid),
			).toThrow();
		expect(() =>
			generated.getScopedSignerEnrollmentNativeActionDecoder().decode(Uint8Array.of(...bytes, 0)),
		).toThrow();
	});

	test("native signer records enforce marker, scoped pointer and active status", () => {
		const bytes = new Uint8Array(416);
		bytes.set(enc.encode("VGSIG001"));
		bytes[10] = 1;
		bytes[11] = 1;
		bytes[12] = 4;
		bytes.set(key(2), 288);
		bytes.set(key(9), 320);
		bytes.set(key(6), 384);
		expect(generated.identifyPasskeyWalletAccount(bytes)).toBe(
			generated.PasskeyWalletAccount.NativeSigner,
		);
		expect(generated.getNativeSignerDecoder().decode(bytes).authority).toEqual(key(6));
		const revoked = bytes.slice();
		revoked[10] = 2;
		expect(generated.getNativeSignerDecoder().decode(revoked).status).toBe(2);
		for (const [offset, value] of [
			[8, 1],
			[10, 0],
			[10, 3],
			[11, 0],
			[12, 0],
			[12, 3],
			[13, 1],
			[282, 1],
			[352, 1],
		]) {
			const bad = bytes.slice();
			bad[offset!] = value!;
			expect(() => generated.getNativeSignerDecoder().decode(bad)).toThrow();
		}
		for (const offset of [320, 384]) {
			const bad = bytes.slice();
			bad.fill(0, offset, offset + 32);
			expect(() => generated.getNativeSignerDecoder().decode(bad)).toThrow();
		}
		for (const invalid of [bytes.slice(1), Uint8Array.of(...bytes, 0)])
			expect(() => generated.getNativeSignerDecoder().decode(invalid)).toThrow();
		expect(() => generated.getWalletDecoder().decode(bytes)).toThrow();
		expect(() => generated.getSignerDecoder().decode(bytes)).toThrow();
	});

	test("native execution uses exact sequence/expiry bytes and an actual authority signer", () => {
		const input = {
			wallet,
			authority: createNoopSigner(address(6)),
			signer: address(8),
			policy: address(9),
			control: address(10),
			vault: address(4),
			sequence: 0x0102030405060708n,
			expiry: 1000n,
			action: Uint8Array.of(7, 8, 9),
		};
		const tail: AccountMeta[] = [
			{ address: address(7), role: AccountRole.READONLY },
			{ address: address(11), role: AccountRole.WRITABLE },
		];
		for (const [tag, build, decode] of [
			[
				23,
				generated.getExecuteNativeSignerInstruction,
				generated.getExecuteNativeSignerInstructionDataDecoder,
			],
			[
				24,
				generated.getExecuteNativeSignerBatchInstruction,
				generated.getExecuteNativeSignerBatchInstructionDataDecoder,
			],
		] as const) {
			const instruction = build(input, { ...config, remainingAccounts: tail });
			expect(instruction.programAddress).toBe(address(1));
			expect(new Uint8Array(instruction.data)).toEqual(
				Uint8Array.of(tag, 8, 7, 6, 5, 4, 3, 2, 1, 232, 3, 0, 0, 0, 0, 0, 0, 3, 0, 7, 8, 9),
			);
			expect(instruction.accounts.slice(0, 6).map((a) => [a.address, a.role])).toEqual([
				[address(2), AccountRole.WRITABLE],
				[address(6), AccountRole.READONLY_SIGNER],
				[address(8), AccountRole.READONLY],
				[address(9), AccountRole.WRITABLE],
				[address(10), AccountRole.READONLY],
				[address(4), AccountRole.WRITABLE],
			]);
			expect(instruction.accounts.slice(6)).toEqual(tail);
			expect(decode().decode(instruction.data).action).toEqual(input.action);
			for (const action of [new Uint8Array(), new Uint8Array(1588)])
				expect(() => build({ ...input, action }, config)).toThrow();
			const trailing = Uint8Array.of(...instruction.data, 0);
			expect(() => decode().decode(trailing)).toThrow();
			const wrongTag = new Uint8Array(instruction.data);
			wrongTag[0] = tag | 128;
			expect(() => decode().decode(wrongTag)).toThrow();
		}
		const envelope = {
			sequence: input.sequence,
			expiry: input.expiry,
			action: new Uint8Array(1587),
		};
		const bytes = generated.getNativeSignerExecutionEncoder().encode(envelope);
		expect(bytes.length).toBe(18 + 1587);
		expect(generated.getNativeSignerExecutionDecoder().decode(bytes).action.length).toBe(1587);
		expect(() =>
			generated
				.getNativeSignerExecutionEncoder()
				.encode({ ...envelope, action: new Uint8Array(1588) }),
		).toThrow();
	});

	test("native enrollment, single and batch codecs match the portable SDK", async () => {
		const input = {
			programAddress: key(1),
			walletAddress: key(2),
			signerAddress: key(8),
			policyAddress: key(9),
			controlAddress: key(10),
			vaultAddress: key(4),
			authorityAddress: key(6),
			sequence: 0x0102030405060708n,
			expiry: 1000n,
		};
		const permission = sdk.permissions.fullExecution({ validUntil: 1000n });
		expect<unknown>(
			new Uint8Array(
				generated.getScopedSignerEnrollmentNativeActionEncoder().encode({
					signer: input.signerAddress,
					grantId: 7n,
					algorithm: 4,
					publicKey: input.authorityAddress,
					policy: sdk.encodePasskeyWalletPermissionPolicy(permission),
				}),
			),
		).toEqual(
			sdk.encodePasskeyWalletEnrollNativeAuthorityAction({
				...input,
				grantId: 7n,
				policy: permission,
			}),
		);
		const call = {
			targetProgram: key(7),
			accounts: [
				{ address: input.vaultAddress, isSigner: true, isWritable: true },
				{ address: key(11), isSigner: false, isWritable: true },
			],
			data: Uint8Array.of(2, 3),
		};
		const batch = {
			instructions: [call, { ...call, data: Uint8Array.of(4, 5) }],
		};
		for (const [expected, build, encodedAction] of [
			[
				sdk.createPasskeyWalletNativeExecuteInstruction({ ...input, action: call }),
				generated.getExecuteNativeSignerInstruction,
				sdk.encodePasskeyWalletCpiAction(call),
			],
			[
				await sdk.createPasskeyWalletNativeBatchExecuteInstruction({ ...input, action: batch }),
				generated.getExecuteNativeSignerBatchInstruction,
				await sdk.encodePasskeyWalletBatchAction(batch),
			],
		] as const) {
			const remainingAccounts: AccountMeta[] = expected.accounts.slice(6).map((meta) => ({
				address: getAddressDecoder().decode(meta.address),
				role: meta.isWritable ? AccountRole.WRITABLE : AccountRole.READONLY,
			}));
			parity(
				build(
					{
						wallet,
						authority: createNoopSigner(address(6)),
						signer: address(8),
						policy: address(9),
						control: address(10),
						vault: address(4),
						sequence: input.sequence,
						expiry: input.expiry,
						action: encodedAction,
					},
					{ ...config, remainingAccounts },
				),
				expected,
			);
		}
		for (const operation of [16, 17, 23, 24]) {
			const event = new Uint8Array(83);
			event.set(enc.encode("VGEVENT1"));
			event[8] = 1;
			event[9] = 12;
			event[82] = operation;
			expect(generated.getSignerUsedEventDecoder().decode(event).operation).toBe(operation);
		}
	});
});

test("retired instruction and event tags cannot be identified", () => {
	for (const tag of [
		...Array.from({ length: 128 }, (_, i) => i).filter(
			(candidate) => ![22, 23, 24].includes(candidate),
		),
		129,
		131,
		132,
		140,
		255,
	]) {
		expect(() => generated.identifyPasskeyWalletInstruction(Uint8Array.of(tag))).toThrow();
	}
	for (const kind of [0, 4, 5, 6, 7, 8, 9, 255]) {
		const bytes = new Uint8Array(162);
		bytes.set(enc.encode("VGEVENT1"));
		bytes[8] = 1;
		bytes[9] = kind;
		expect(() => generated.identifyPasskeyWalletEvent(bytes)).toThrow();
	}
});

describe("Codama byte and account compatibility", () => {
	test("inline initialization carries canonical multi-origin bytes", () => {
		const ml = sdk.encodePasskeyWalletMultiOriginInitialization({ ...policy, origins: [origin] });
		const es = sdk.encodePasskeyWalletEs256Initialization(esPolicy);
		expect<unknown>(
			generated.getInitializationMlDsaEncoder().encode({ ...policy, origins: enc.encode(origin) }),
		).toEqual(ml);
		expect<unknown>(
			generated
				.getInitializationEs256Encoder()
				.encode({ ...esPolicy, origins: enc.encode(origin) }),
		).toEqual(es);
		parity(
			generated.getInlineInitializeMultiOriginInstruction(
				{ wallet, initializationPayload: ml },
				config,
			),
			sdk.createPasskeyWalletInlineMultiOriginInitializeInstruction({
				...common,
				initializationPayload: ml,
			}),
		);
		parity(
			generated.getInlineInitializeEs256Instruction({ wallet, initializationPayload: es }, config),
			sdk.createPasskeyWalletInlineEs256InitializeInstruction({
				...common,
				initializationPayload: es,
			}),
		);
	});
	test("Falcon initialization codecs and inline transport match the SDK", async () => {
		const initializationPayload = sdk.encodePasskeyWalletFalcon512Initialization(falconPolicy);
		const value = { ...falconPolicy, origins: enc.encode(origin) };
		expect<unknown>(generated.getInitializationFalcon512Encoder().encode(value)).toEqual(
			initializationPayload,
		);
		expect(
			generated.getInitializationFalcon512Decoder().decode(initializationPayload).publicKey,
		).toEqual(falconPolicy.publicKey);
		parity(
			generated.getInlineInitializeFalcon512Instruction({ wallet, initializationPayload }, config),
			sdk.createPasskeyWalletInlineFalcon512InitializeInstruction({
				...common,
				initializationPayload,
			}),
		);
		expect(generated.identifyPasskeyWalletInstruction(Uint8Array.of(139))).toBe(
			generated.PasskeyWalletInstruction.InlineInitializeFalcon512,
		);
		for (const publicKey of [
			falconPolicy.publicKey.slice(1),
			new Uint8Array(898),
			new Uint8Array(897),
		]) {
			expect(() =>
				generated.getInitializationFalcon512Encoder().encode({ ...value, publicKey }),
			).toThrow();
		}
		expect(() =>
			generated
				.getInitializationFalcon512Decoder()
				.decode(new Uint8Array([...initializationPayload, 0])),
		).toThrow();
	});
	test("shared wallet magic identifies only exact size and immutable algorithm pairs", () => {
		const falcon = new Uint8Array(1440);
		falcon.set(enc.encode("VGWAL001"));
		falcon[11] = 1;
		falcon[12] = 2;
		falcon.set(key(4), 24);
		falcon.set(key(5), 56);
		new DataView(falcon.buffer).setUint16(88, origin.length, true);
		falcon.set(enc.encode(origin), 90);
		falcon.fill(7, 384, 1408);
		falcon.fill(8, 1408);
		expect(generated.identifyPasskeyWalletAccount(falcon)).toBe(
			generated.PasskeyWalletAccount.FalconWallet,
		);
		const decoded = generated.getFalconWalletDecoder().decode(falcon);
		for (const offset of [10, ...Array.from({ length: 80 }, (_, i) => 288 + i)]) {
			const bad = falcon.slice();
			bad[offset] = 1;
			expect(() => generated.getFalconWalletDecoder().decode(bad)).toThrow();
			expect(() => generated.identifyPasskeyWalletAccount(bad)).toThrow();
			expect(() => sdk.decodePasskeyWalletState(bad)).toThrow();
		}
		expect(decoded.preparedVerifyingKey).toEqual(new Uint8Array(1024).fill(7));
		expect(decoded.rawPublicKeyHash).toEqual(key(8));
		const portable = sdk.decodePasskeyWalletState(falcon);
		expect(decoded.preparedVerifyingKey).toEqual(portable.preparedVerifyingKey);
		expect(decoded.rawPublicKeyHash).toEqual(portable.rootIdentity);
		expect(portable.algorithm).toBe(sdk.PasskeyWalletAlgorithm.Falcon512);
		expect(() => generated.getWalletDecoder().decode(falcon)).toThrow();
		for (const size of [1439, 1441, 20928]) {
			const malformed = new Uint8Array(size);
			malformed.set(falcon.slice(0, Math.min(size, falcon.length)));
			expect(() => generated.identifyPasskeyWalletAccount(malformed)).toThrow();
			expect(() => generated.getFalconWalletDecoder().decode(malformed)).toThrow();
			expect(() => generated.getWalletDecoder().decode(malformed)).toThrow();
		}
		for (const algorithm of [0, 1, 3]) {
			const malformed = falcon.slice();
			malformed[12] = algorithm;
			expect(() => generated.identifyPasskeyWalletAccount(malformed)).toThrow();
			expect(() => generated.getFalconWalletDecoder().decode(malformed)).toThrow();
		}
	});
	test("inline root transports preserve caller-owned CPI order and ES256 sysvar last", () => {
		const action = {
			targetProgram: key(7),
			accounts: [
				{ address: key(4), isSigner: true, isWritable: true },
				{ address: key(6), isSigner: false, isWritable: false },
			],
			data: Uint8Array.of(9, 8),
		};
		const cpi = sdk.encodePasskeyWalletCpiAction(action);
		expect<unknown>(
			generated.getCpiActionEncoder().encode({
				targetProgram: key(7),
				accounts: [
					{ key: key(4), flags: 3 },
					{ key: key(6), flags: 0 },
				],
				data: action.data,
			}),
		).toEqual(cpi);
		const tail: AccountMeta[] = [
			{ address: address(4), role: AccountRole.WRITABLE },
			{ address: address(7), role: AccountRole.READONLY },
			{ address: address(4), role: AccountRole.WRITABLE },
			{ address: address(6), role: AccountRole.READONLY },
		];
		const executeConfig = { ...config, remainingAccounts: tail };
		for (const signatureSize of [64, 666]) {
			for (const [kind, actionBytes] of [
				[2, cpi],
				[9, new Uint8Array(96).fill(1)],
			] as const) {
				const authorizationPayload = new Uint8Array(
					(signatureSize === 64
						? generated.getAuthorizationEs256Encoder()
						: generated.getAuthorizationFalcon512Encoder()
					).encode({
						nonce: 8n,
						expiry: 1000n,
						action: actionBytes,
						authenticatorData: new Uint8Array(37),
						clientDataJson: Uint8Array.of(123),
						signature: new Uint8Array(signatureSize).fill(0x39),
					}),
				);
				const inline = { wallet: address(2), authorizationPayload };
				if (kind === 2)
					parity(
						generated.getInlineExecuteInstruction(inline, executeConfig),
						sdk.createPasskeyWalletInlineExecuteInstruction({
							...common,
							vaultAddress: key(4),
							action,
							authorizationPayload,
						}),
					);
				if (kind === 9)
					parity(
						generated.getInlineActivateInstruction(inline, config),
						sdk.createPasskeyWalletInlineActivateInstruction({ ...common, authorizationPayload }),
					);
			}
		}
		const sysvar = {
			address: getAddressDecoder().decode(sdk.PASSKEY_WALLET_INSTRUCTIONS_SYSVAR),
			role: AccountRole.READONLY,
		};
		const authorizationPayload = authorization(cpi);
		const portable = sdk.createPasskeyWalletInlineExecuteInstruction({
			...common,
			vaultAddress: key(4),
			action,
			authorizationPayload,
		});
		parity(
			generated.getInlineExecuteInstruction(
				{ wallet: address(2), authorizationPayload },
				{ ...config, remainingAccounts: [...tail, sysvar] },
			),
			sdk.withPasskeyWalletEs256InstructionsSysvar(portable),
		);
		expect(() =>
			generated.getInlineActivateInstruction(
				{ wallet: address(2), authorizationPayload },
				undefined as never,
			),
		).toThrow();
		expect(
			generated.getInlineActivateInstruction(
				{ wallet: address(2), authorizationPayload },
				{ programAddress: address(9) },
			).programAddress,
		).toBe(address(9));
	});
	test("batch action bytes and generated inline builder match the SDK fixture", async () => {
		const action = {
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
		const encoded = await sdk.encodePasskeyWalletBatchAction(action);
		const tableHash = Uint8Array.from(
			"e44a5f4330803b8a01a4bc52578c50b03e000a60de1efbe60582ed5c635020e0".match(/../g)!,
			(byte) => Number.parseInt(byte, 16),
		);
		expect<unknown>(
			generated.getBatchActionEncoder().encode({
				tableCount: 4,
				tableHash,
				instructions: [
					{
						programIndex: 0,
						accounts: [
							{ accountIndex: 1, flags: 3 },
							{ accountIndex: 2, flags: 2 },
						],
						data: Uint8Array.of(1, 2, 3),
					},
					{
						programIndex: 0,
						accounts: [
							{ accountIndex: 1, flags: 1 },
							{ accountIndex: 3, flags: 2 },
						],
						data: Uint8Array.of(9),
					},
				],
			}),
		).toEqual(encoded);
		expect<unknown>(encoded[0]).toBe(4);
		expect<unknown>(encoded.slice(1, 33)).toEqual(tableHash);

		const authorizationPayload = generated.getAuthorizationFalcon512Encoder().encode({
			nonce: 7n,
			expiry: 1700000000n,
			action: encoded,
			authenticatorData: new Uint8Array(37),
			clientDataJson: Uint8Array.of(123),
			signature: new Uint8Array(666).fill(0x39),
		});
		const inline = await sdk.createPasskeyWalletInlineBatchExecuteInstruction({
			...common,
			vaultAddress: key(6),
			action,
			authorizationPayload: new Uint8Array(authorizationPayload),
		});
		const inlineRemaining = inline.accounts.slice(1).map((meta) => ({
			address: address(Number(meta.address[0])),
			role:
				(meta.isSigner ? AccountRole.READONLY_SIGNER : AccountRole.READONLY) |
				(meta.isWritable ? AccountRole.WRITABLE : AccountRole.READONLY),
		}));
		parity(
			generated.getInlineExecuteBatchInstruction(
				{ wallet: address(2), authorizationPayload },
				{ ...config, remainingAccounts: inlineRemaining },
			),
			inline,
		);
		expect<unknown>(inline.data[0]).toBe(138);
		expect<unknown>(inline.data.slice(1)).toEqual(authorizationPayload);
	});
	test("batch codecs preserve counts above prior root and scoped caps through the u8 maximum", async () => {
		const permissions = await import("../../../packages/sdk/src/passkey-wallet/permissions");
		for (const count of [9, 17, 255]) {
			const action = {
				instructions: Array.from({ length: count }, () => ({
					targetProgram: key(4),
					accounts: [],
					data: new Uint8Array(),
				})),
			};
			const canonical = await sdk.encodePasskeyWalletBatchAction(action);
			const wire = {
				tableCount: 1,
				tableHash: canonical.slice(1, 33),
				instructions: action.instructions.map(() => ({
					programIndex: 0,
					accounts: [],
					data: new Uint8Array(),
				})),
			};
			expect<unknown>(new Uint8Array(generated.getBatchActionEncoder().encode(wire))).toEqual(
				canonical,
			);
			expect(generated.getBatchActionDecoder().decode(canonical).instructions.length).toBe(count);
			const scoped = await permissions.encodePasskeyWalletScopedBatchExecuteAction({
				signerAddress: key(8),
				action,
			});
			expect<unknown>(
				new Uint8Array(
					generated.getSignerBatchActionEncoder().encode({ signer: key(8), action: wire }),
				),
			).toEqual(scoped);
			expect(
				generated.getSignerBatchActionDecoder().decode(scoped).action.instructions.length,
			).toBe(count);
			if (count === 255)
				expect(() =>
					generated
						.getBatchActionEncoder()
						.encode({ ...wire, instructions: [...wire.instructions, wire.instructions[0]!] }),
				).toThrow();
		}
	});
	test("authorization codecs match the SDK including u16 lengths and raw fixed signatures", async () => {
		const approval = {
			programAddress: key(1),
			walletAddress: key(2),
			domain: key(4),
			nonce: 9n,
			expiry: 1700000000n,
			kind: 13 as const,
			action: key(8),
		};
		const challenge = await sdk.createPasskeyWalletChallenge(approval);
		const authenticatorData = new Uint8Array(37);
		authenticatorData.set(key(5));
		authenticatorData[32] = 5;
		const clientDataJSON = enc.encode(
			JSON.stringify({ type: "webauthn.get", origin, challenge: base64url(challenge) }),
		);
		const assertion = {
			authenticatorData,
			clientDataJSON,
			signature: new Uint8Array(2420).fill(7),
		};
		const ml = await sdk.encodePasskeyWalletAuthorization(approval, assertion, {
			rpIdHash: key(5),
			origin,
		});
		expect<unknown>(
			generated.getAuthorizationMlDsaEncoder().encode({
				...approval,
				authenticatorData,
				clientDataJson: clientDataJSON,
				signature: assertion.signature,
			}),
		).toEqual(ml);
		const der = Uint8Array.of(0x30, 6, 2, 1, 1, 2, 1, 1);
		const es = await sdk.encodePasskeyWalletEs256Authorization(
			approval,
			{ ...assertion, signature: der },
			{ rpIdHash: key(5), origin },
		);
		expect<unknown>(
			generated.getAuthorizationEs256Encoder().encode({
				...approval,
				authenticatorData,
				clientDataJson: clientDataJSON,
				signature: sdk.normalizePasskeyWalletEs256Signature(der),
			}),
		).toEqual(es);
		const compressed = new Uint8Array(650).fill(7);
		compressed[0] = 0x39;
		const falcon = await sdk.encodePasskeyWalletFalcon512Authorization(
			approval,
			{ ...assertion, signature: compressed },
			{ rpIdHash: key(5), origin },
		);
		const padded = new Uint8Array(666);
		padded.set(compressed);
		const fields = {
			...approval,
			authenticatorData,
			clientDataJson: clientDataJSON,
			signature: padded,
		};
		expect<unknown>(generated.getAuthorizationFalcon512Encoder().encode(fields)).toEqual(falcon);
		expect(generated.getAuthorizationFalcon512Decoder().decode(falcon).signature).toEqual(padded);
		for (const signature of [compressed, new Uint8Array(667), new Uint8Array(666)]) {
			expect(() =>
				generated.getAuthorizationFalcon512Encoder().encode({ ...fields, signature }),
			).toThrow();
		}
		expect(() =>
			generated.getAuthorizationFalcon512Decoder().decode(new Uint8Array([...falcon, 0])),
		).toThrow();
	});
	test("fixed state fields agree with portable decoder offsets", () => {
		const data = new Uint8Array(20928),
			view = new DataView(data.buffer);
		data.set(enc.encode("VGWAL001"));
		data[9] = 254;
		data[11] = 1;
		data[12] = 1;
		data[13] = 1;
		view.setBigUint64(16, 0x0102030405060708n, true);
		data.set(key(4), 24);
		data.set(key(5), 56);
		view.setUint16(88, origin.length, true);
		data.set(enc.encode(origin), 90);
		view.setBigUint64(368, 123n, true);
		data.set(esPolicy.publicKey, 384);
		const actual = generated.getWalletDecoder().decode(data),
			expected = sdk.decodePasskeyWalletState(data);
		expect(actual.nonce).toBe(expected.nonce);
		expect(actual.vaultBump).toBe(expected.vaultBump);
		expect(actual.domain).toEqual(expected.domain);
		expect(actual.rpIdHash).toEqual(expected.rpIdHash);
		expect(actual.reserved10).toBe(0);
		expect(actual.reserved288).toEqual(new Uint8Array(80));
		expect(actual.ownerSequence).toBe(expected.ownerSequence);
		for (const offset of [10, ...Array.from({ length: 80 }, (_, i) => 288 + i)]) {
			const bad = data.slice();
			bad[offset] = 1;
			expect(() => generated.getWalletDecoder().decode(bad)).toThrow();
			expect(() => generated.identifyPasskeyWalletAccount(bad)).toThrow();
			expect(() => sdk.decodePasskeyWalletState(bad)).toThrow();
		}
		expect(actual.rootStorage).toEqual(expected.preparedVerifyingKey);
	});
});

const events = [
	[1, 108, generated.parseWalletInitializedEvent, generated.getWalletInitializedEventDecoder],
	[2, 114, generated.parseWalletActivatedEvent, generated.getWalletActivatedEventDecoder],
	[3, 117, generated.parseRootExecutedEvent, generated.getRootExecutedEventDecoder],
	[10, 84, generated.parseBatchExecutedEvent, generated.getBatchExecutedEventDecoder],
] as const;
for (const [eventIndex, [kind, size, parse, decoder]] of events.entries())
	test(`event ${kind} validates header, version and exact size`, () => {
		const bytes = new Uint8Array(size);
		bytes.set(enc.encode("VGEVENT1"));
		bytes[8] = 1;
		bytes[9] = kind;
		expect(parse(bytes).kind).toBe(kind);
		expect(generated.identifyPasskeyWalletEvent(bytes)).toBe(eventIndex);
		expect(() => parse(bytes.slice(0, -1))).toThrow();
		expect(() => decoder().decode(new Uint8Array([...bytes, 0]))).toThrow();
		for (const [offset, value] of [
			[0, 0],
			[8, 2],
			[9, 255],
		]) {
			const bad = bytes.slice();
			bad[offset!] = value!;
			expect(() => decoder().decode(bad)).toThrow();
		}
	});

test("check comparison detects changed, missing and extra files without mutating output", async () => {
	await temporary(async (temp) => {
		const left = join(temp, "left"),
			right = join(temp, "right");
		await mkdir(left);
		await mkdir(right);
		await writeFile(join(left, "generated.ts"), "expected");
		await writeFile(join(right, "generated.ts"), "expected");
		await compareTree(left, right);
		await writeFile(join(right, "extra.ts"), "user extra");
		await expect(compareTree(left, right)).rejects.toThrow("extra.ts");
		expect(await readFile(join(right, "extra.ts"), "utf8")).toBe("user extra");
		await writeFile(join(left, "missing.ts"), "missing");
		await writeFile(join(right, "generated.ts"), "changed");
		await expect(compareTree(left, right)).rejects.toThrow("generated.ts");
	});
});

test("initialized event accepts Falcon algorithm 2 and rejects unknown algorithms", () => {
	const event = new Uint8Array(108);
	event.set(enc.encode("VGEVENT1"));
	event[8] = 1;
	event[9] = 1;
	event[74] = 2;
	event[75] = 1;
	expect(generated.getWalletInitializedEventDecoder().decode(event).algorithm).toBe(2);
	event[74] = 3;
	expect(() => generated.getWalletInitializedEventDecoder().decode(event)).toThrow();
});

test("inline signer transports preserve exact tags, privileges and execution tails", () => {
	const signer = createNoopSigner(address(8));
	const authorizationPayload = Uint8Array.of(7, 9);
	const tail = [
		{ address: address(4), role: AccountRole.WRITABLE },
		{ address: address(7), role: AccountRole.READONLY },
	];
	const builders = [
		[141, generated.getInlineRevokeSignerInstruction, AccountRole.WRITABLE],
		[142, generated.getInlineActivateSignerInstruction, AccountRole.WRITABLE],
		[144, generated.getInlineExecuteSignerInstruction, AccountRole.READONLY],
		[145, generated.getInlineExecuteSignerBatchInstruction, AccountRole.READONLY],
	] as const;
	for (const [tag, build, role] of builders) {
		const inline = build(
			{ wallet, signer: signer.address, authorizationPayload },
			{ ...config, remainingAccounts: tag >= 144 ? tail : [] },
		);
		expect(new Uint8Array(inline.data)).toEqual(Uint8Array.of(tag, 7, 9));
		expect(inline.accounts[1]).toMatchObject({ address: signer.address, role });
		expect(inline.accounts.slice(2)).toEqual(tag >= 144 ? tail : []);
	}
	const action = new Uint8Array([...key(8), 0, ...new Uint8Array(1312).fill(5)]);
	expect(
		new Uint8Array(
			generated
				.getSignerPreparationActionEncoder()
				.encode({ signer: key(8), algorithm: 0, publicKey: new Uint8Array(1312).fill(5) }),
		),
	).toEqual(action);
	expect(
		new Uint8Array(
			generated.getInlinePrepareSignerInstruction(
				{ wallet, signer, enrollmentAction: action },
				config,
			).data,
		),
	).toEqual(Uint8Array.of(143, ...action));
});

test("signer state is distinct from wallets and validates immutable storage fields", () => {
	for (const [size, algorithm, kind, decoder] of [
		[20928, 0, generated.PasskeyWalletAccount.Signer, generated.getSignerDecoder],
		[20928, 1, generated.PasskeyWalletAccount.Signer, generated.getSignerDecoder],
		[1440, 2, generated.PasskeyWalletAccount.FalconSigner, generated.getFalconSignerDecoder],
	] as const) {
		const bytes = new Uint8Array(size);
		bytes.set(enc.encode("VGSIG001"));
		bytes[9] = 254;
		bytes[10] = 1;
		bytes[11] = 1;
		bytes[12] = algorithm;
		bytes.set(key(2), 288);
		bytes.set(key(10), 320);
		expect(generated.identifyPasskeyWalletAccount(bytes)).toBe(kind);
		expect(decoder().decode(bytes).wallet).toEqual(key(2));
		const unscoped = bytes.slice();
		unscoped.fill(0, 320, 352);
		expect(() => decoder().decode(unscoped)).toThrow();
		if (algorithm === 0) {
			unscoped[10] = 3;
			expect(decoder().decode(unscoped).status).toBe(3);
		}
		expect(() => generated.getWalletDecoder().decode(bytes)).toThrow();
		expect(() => generated.getFalconWalletDecoder().decode(bytes)).toThrow();
		for (const offset of [8, 13, 16, 23, 282, 352, 383]) {
			const bad = bytes.slice();
			bad[offset] = 1;
			expect(() => decoder().decode(bad)).toThrow();
		}
		for (const status of [0, 1, 2, 3, 4]) {
			const bad = bytes.slice();
			bad[10] = status;
			if (status < 3) expect(decoder().decode(bad).status).toBe(status);
			else expect(() => decoder().decode(bad)).toThrow();
		}
		expect(() => decoder().decode(bytes.slice(0, -1))).toThrow();
	}
});

for (const [kind, decode] of [
	[11, generated.getSignerChangedEventDecoder],
	[12, generated.getSignerUsedEventDecoder],
] as const)
	test(`signer event ${kind} validates exact body and header`, () => {
		const bytes = new Uint8Array(83);
		bytes.set(enc.encode("VGEVENT1"));
		bytes[8] = 1;
		bytes[9] = kind;
		bytes[82] = kind === 11 ? 2 : 16;
		expect(decode().decode(bytes).kind).toBe(kind);
		expect(() => decode().decode(bytes.slice(0, -1))).toThrow();
		expect(() => decode().decode(Uint8Array.of(...bytes, 0))).toThrow();
		bytes[82] = 255;
		expect(() => decode().decode(bytes)).toThrow();
	});

test("scoped root schemas preserve tags, explicit program identity and account prefixes", () => {
	const signer = createNoopSigner(address(8)),
		payer = createNoopSigner(address(9));
	const input = {
		wallet,
		signer,
		policy: address(10),
		control: address(11),
		payer,
		systemProgram: address(0),
	};
	const tail = [{ address: address(12), role: AccountRole.READONLY }];
	const inline = generated.getInlineEnrollScopedSignerInstruction(
		{ ...input, authorizationPayload: Uint8Array.of(1, 2) },
		{ ...config, remainingAccounts: tail },
	);
	expect(new Uint8Array(inline.data)).toEqual(Uint8Array.of(146, 1, 2));
	expect(inline.accounts.map((a) => a.role)).toEqual([1, 3, 1, 1, 3, 0, 0]);
	const managementInput = { wallet, control: address(11), authorizationPayload: new Uint8Array() };
	for (const [tag, instruction] of [
		[147, generated.getInlineRevokeScopedSignersInstruction(managementInput, config)],
		[148, generated.getInlineCloseInactivePoliciesInstruction(managementInput, config)],
		[149, generated.getInlineRevokeAllScopedInstruction(managementInput, config)],
	] as const) {
		expect(new Uint8Array(instruction.data)).toEqual(Uint8Array.of(tag));
	}
});

test("only scoped enrollment authorization adds the 4096 action bound", () => {
	const fields = {
		nonce: 1n,
		expiry: 1000n,
		action: new Uint8Array(4096),
		authenticatorData: new Uint8Array(37),
		clientDataJson: Uint8Array.of(123),
		signature: new Uint8Array(666).fill(0x39),
	};
	const bytes = generated.getScopedSignerAuthorizationFalcon512Encoder().encode(fields);
	expect(generated.getScopedSignerAuthorizationFalcon512Decoder().decode(bytes).action.length).toBe(
		4096,
	);
	expect(() => generated.getAuthorizationFalcon512Encoder().encode(fields)).toThrow();
	expect(() =>
		generated
			.getScopedSignerAuthorizationFalcon512Encoder()
			.encode({ ...fields, action: new Uint8Array(4097) }),
	).toThrow();
	expect(() =>
		generated.getScopedSignerAuthorizationFalcon512Decoder().decode(Uint8Array.of(...bytes, 0)),
	).toThrow();
	const action = {
		signer: key(8),
		grantId: 0x0102030405060708n,
		algorithm: 1,
		publicKey: new Uint8Array(33),
		policy: new Uint8Array(26),
	};
	const wire = generated.getScopedSignerEnrollmentEs256ActionEncoder().encode(action);
	expect(wire.slice(32, 40)).toEqual(Uint8Array.of(8, 7, 6, 5, 4, 3, 2, 1));
	expect(wire.length).toBe(32 + 8 + 1 + 33 + 2 + 26);
	expect(() =>
		generated.getScopedSignerEnrollmentEs256ActionEncoder().encode({
			...action,
			policy: new Uint8Array(25),
		}),
	).toThrow();
	const short = wire.slice(0, -1);
	new DataView(short.buffer).setUint16(74, 25, true);
	expect(() => generated.getScopedSignerEnrollmentEs256ActionDecoder().decode(short)).toThrow();
	for (const publicKey of [new Uint8Array(32), new Uint8Array(34)])
		expect(() =>
			generated.getScopedSignerEnrollmentEs256ActionEncoder().encode({ ...action, publicKey }),
		).toThrow();
});

test("permission state codecs enforce fixed layouts, duplicated time and flags and zero padding", () => {
	const control = new Uint8Array(64);
	control.set(enc.encode("VGGC0001"));
	control[8] = 1;
	control[9] = 254;
	control.set(key(2), 16);
	new DataView(control.buffer).setBigUint64(48, 9n, true);
	expect(generated.getPermissionControlDecoder().decode(control).epoch).toBe(9n);
	for (const offset of [0, 8, 10, 56, 63]) {
		const bad = control.slice();
		bad[offset] = 2;
		expect(() => generated.getPermissionControlDecoder().decode(bad)).toThrow();
	}
	const bytes = new Uint8Array(1536),
		view = new DataView(bytes.buffer);
	bytes.set(enc.encode("VGGRT001"));
	bytes[8] = 1;
	bytes[9] = 1;
	bytes[10] = 254;
	bytes[11] = 1;
	view.setUint16(12, 26, true);
	bytes.set(key(2), 16);
	bytes.set(key(8), 56);
	view.setBigInt64(96, 1000n, true);
	bytes[256] = 3;
	bytes[257] = 2;
	view.setBigInt64(266, 1000n, true);
	const decoded = generated.getPermissionPolicyDecoder().decode(bytes);
	expect(decoded.wallet).toEqual(key(2));
	expect(decoded.signer).toEqual(key(8));
	expect(decoded.validUntil).toBe(1000n);
	expect(decoded.policyLength).toBe(26);
	for (const offset of [
		0, 8, 9, 11, 12, 14, 15, 88, 96, 112, 120, 128, 136, 192, 240, 256, 257, 290, 291, 1535,
	]) {
		const bad = bytes.slice();
		bad[offset] = 255;
		expect(() => generated.getPermissionPolicyDecoder().decode(bad)).toThrow();
	}
	expect(() => generated.getPermissionPolicyDecoder().decode(bytes.slice(0, -1))).toThrow();
});

test("permission policy wire header and mode bodies match SDK canonical compilation", async () => {
	const p = await import("../../../packages/sdk/src/passkey-wallet/permissions");
	const policies = [
		p.permissions.transfers({
			validUntil: 1000n,
			maxTransactions: 10,
			nativeSol: { total: p.sol("1") },
			tokens: p.none(),
			recipients: p.any(),
		}),
		p.permissions.trustedPrograms({
			validUntil: 1000n,
			maxTransactions: 5,
			rules: [{ program: key(8), instructionPrefix: Uint8Array.of(1, 2) }],
		}),
		p.permissions.fullExecution({ validUntil: 1000n }),
	];
	for (const canonicalPolicy of policies) {
		const bytes = p.encodePasskeyWalletPermissionPolicy(canonicalPolicy);
		const value = generated.getPermissionPolicyBytesDecoder().decode(bytes);
		expect(value.version).toBe(3);
		expect(value.validUntil).toBe(canonicalPolicy.validUntil);
		expect(value.modeBody).toEqual(bytes.slice(26));
		if (value.mode === 0) {
			const body = generated.getPermissionDirectBodyDecoder().decode(value.modeBody);
			expect<unknown>(
				new Uint8Array(generated.getPermissionDirectBodyEncoder().encode(body)),
			).toEqual(value.modeBody);
			expect(body.nativeLimit).toBe(1_000_000_000n);
		}
		if (value.mode === 1) {
			const body = generated.getPermissionTrustedBodyDecoder().decode(value.modeBody);
			expect<unknown>(
				new Uint8Array(generated.getPermissionTrustedBodyEncoder().encode(body)),
			).toEqual(value.modeBody);
			expect(body.rules[0]!.prefixLength).toBe(2);
		}

		expect<unknown>(
			new Uint8Array(generated.getPermissionPolicyBytesEncoder().encode(value)),
		).toEqual(bytes);
		expect(p.decodePasskeyWalletPermissionPolicy(bytes)).toEqual(canonicalPolicy);
	}
});

test("current v3 fixtures preserve canonical bytes and zero reserved counters in every mode", async () => {
	const p = await import("../../../packages/sdk/src/passkey-wallet/permissions");
	const fixtureCommon = {
		validFrom: 7n,
		validUntil: 1000n,
		maxTransactions: 10,
	};
	const policies = new Map([
		[
			"direct-capped",
			p.permissions.transfers({
				...fixtureCommon,
				nativeSol: { total: 123n },
				tokens: p.exactMints(
					[
						{ program: "spl-token", mint: key(3), totalRawAmount: 444n },
						{ program: "token-2022", mint: key(4) },
					],
					{ token2022Profile: 2 },
				),
				recipients: p.owners([key(9)]),
			}),
		],
		["direct-unlimited", p.permissions.transfers({ ...fixtureCommon, nativeSol: p.unlimited() })],
		[
			"direct-deny",
			p.permissions.transfers({
				...fixtureCommon,
				tokens: p.exactMints([{ program: "spl-token", mint: key(3), totalRawAmount: 444n }]),
			}),
		],
		[
			"trusted",
			p.permissions.trustedPrograms({
				...fixtureCommon,
				rules: [{ program: key(8), instructionPrefix: Uint8Array.of(1, 2) }],
			}),
		],
		["full", p.permissions.fullExecution(fixtureCommon)],
	]);
	const header = 26;
	const fixtures = await readFile(
		new URL("../clients/rust/tests/fixtures/permission-policies.txt", import.meta.url),
		"utf8",
	);
	expect(fixtures.trim().split("\n").length).toBe(policies.size);
	for (const line of fixtures.trim().split("\n")) {
		const [name, hex] = line.split("|");
		const canonical = new Uint8Array(Buffer.from(hex!, "hex"));
		const mode = canonical[1]!;
		expect(canonical[0]).toBe(3);
		expect<unknown>(canonical).toEqual(p.encodePasskeyWalletPermissionPolicy(policies.get(name!)!));
		const wire = generated.getPermissionPolicyBytesDecoder().decode(canonical);
		expect(wire.version).toBe(3);
		expect(wire.modeBody).toEqual(canonical.slice(header));
		expect("maxInstructions" in wire).toBe(false);
		for (const version of [1, 2, 4]) {
			const wrongVersion = canonical.slice();
			wrongVersion[0] = version;
			expect(() => generated.getPermissionPolicyBytesDecoder().decode(wrongVersion)).toThrow();
			expect(() =>
				generated.getPermissionPolicyBytesEncoder().encode({ ...wire, version }),
			).toThrow();
		}
		if (mode === 2) {
			expect(() =>
				generated.getPermissionPolicyBytesDecoder().decode(Uint8Array.of(...canonical, 0)),
			).toThrow();
			expect(() =>
				generated.getPermissionPolicyBytesEncoder().encode({ ...wire, modeBody: Uint8Array.of(0) }),
			).toThrow();
		}
		expect(() =>
			generated.getPermissionPolicyBytesEncoder().encode({ ...wire, version: 2 }),
		).toThrow();
		const bytes = new Uint8Array(1536),
			view = new DataView(bytes.buffer);
		bytes.set(enc.encode("VGGRT001"));
		bytes[8] = 1;
		bytes[9] = 1;
		bytes[11] = 1;
		bytes[14] = 1;
		view.setUint16(12, canonical.length, true);
		view.setBigInt64(88, 7n, true);
		view.setBigInt64(96, 1000n, true);
		view.setBigUint64(112, 9n, true);
		view.setBigUint64(120, 0n, true);
		if (name === "direct-capped") view.setBigUint64(128, 123n, true);
		if (name === "direct-capped" || name === "direct-deny") view.setBigUint64(136, 444n, true);
		bytes.set(canonical, 256);
		const decoded = generated.getPermissionPolicyDecoder().decode(bytes);
		expect(decoded.version).toBe(1);
		expect(decoded.remainingInstructions).toBe(0n);
		expect(decoded.policyStorage.slice(0, decoded.policyLength)).toEqual(canonical);
		// Every authority uses the same current policy format.
		for (const algorithm of [0, 1, 2, 3, 4]) {
			const authorityPolicy = bytes.slice();
			authorityPolicy[11] = algorithm;
			expect(generated.getPermissionPolicyDecoder().decode(authorityPolicy).algorithm).toBe(
				algorithm,
			);
			for (const version of [1, 2]) {
				authorityPolicy[256] = version;
				expect(() => generated.getPermissionPolicyDecoder().decode(authorityPolicy)).toThrow();
			}
		}
		const reject = (offset: number, value: bigint | number) => {
			const bad = bytes.slice();
			if (typeof value === "bigint") new DataView(bad.buffer).setBigUint64(offset, value, true);
			else bad[offset] = value;
			expect(() => generated.getPermissionPolicyDecoder().decode(bad)).toThrow();
		};
		reject(256, 1);
		reject(256, 2);
		reject(14, 3);
		reject(112, 11n);
		reject(120, 1n);
		reject(152, 1n);
		// Unlimited transactions have no counter; the instruction slot stays zero.
		const unlimited = bytes.slice(),
			unlimitedView = new DataView(unlimited.buffer);
		unlimited[14] = 0;
		unlimitedView.setBigUint64(256 + 18, 0n, true);
		unlimitedView.setBigUint64(112, 0n, true);
		unlimitedView.setBigUint64(120, 0n, true);
		expect(() => generated.getPermissionPolicyDecoder().decode(unlimited)).not.toThrow();
		for (const offset of [112, 120]) {
			const bad = unlimited.slice();
			new DataView(bad.buffer).setBigUint64(offset, 1n, true);
			expect(() => generated.getPermissionPolicyDecoder().decode(bad)).toThrow();
		}
		reject(256 + 18, (1n << 64n) - 1n);
		const body = 256 + header;
		if (mode === 0) {
			reject(body, 3);
			reject(body + 9, 3);
			reject(body + 11, 9);
			if (name === "direct-capped") {
				reject(128, 124n);
				reject(136, 445n);
				reject(144, 1n);
				reject(body, 1);
				reject(body + 1, 0n);
				reject(body + 9, 0);
				reject(body + 11, 8);
				reject(body + 45, 1);
				reject(body + 46, 0n);
			} else reject(128, 1n);
		} else {
			reject(128, 1n);
			reject(136, 1n);
			if (mode === 2) {
				const trailing = bytes.slice();
				new DataView(trailing.buffer).setUint16(12, header + 1, true);
				expect(() => generated.getPermissionPolicyDecoder().decode(trailing)).toThrow();
			}
		}
	}
});

test("scoped ML-DSA enrollment uses prepared identity and parent bindings reject alias substitution", () => {
	const value = {
		signer: key(8),
		grantId: 1n,
		algorithm: 0,
		publicKey: new Uint8Array(64),
		policy: new Uint8Array(26),
	};
	expect(generated.getScopedSignerEnrollmentMlDsaActionEncoder().encode(value).length).toBe(
		32 + 8 + 1 + 64 + 2 + 26,
	);
	expect(() =>
		generated
			.getScopedSignerEnrollmentMlDsaActionEncoder()
			.encode({ ...value, publicKey: new Uint8Array(1312) }),
	).toThrow();
	const bytes = new Uint8Array(1536),
		view = new DataView(bytes.buffer);
	bytes.set(enc.encode("VGGRT001"));
	bytes[8] = 1;
	bytes[9] = 1;
	bytes[11] = 1;
	view.setUint16(12, 26, true);
	bytes.set(key(2), 16);
	bytes.set(key(8), 56);
	view.setBigInt64(96, 1000n, true);
	bytes[256] = 3;
	bytes[257] = 2;
	view.setBigInt64(266, 1000n, true);
	const decodedPolicy = generated.getPermissionPolicyDecoder().decode(bytes);
	const context = {
		wallet: key(2),
		signer: key(8),
		policyAddress: key(10),
		signerPolicy: key(10),
		signerAlgorithm: 1,
		controlWallet: key(2),
		epoch: 0n,
	};
	expect(() => generated.assertPermissionPolicyParents(decodedPolicy, context)).not.toThrow();
	for (const bad of [
		{ wallet: key(3) },
		{ signer: key(3) },
		{ policyAddress: key(11) },
		{ signerPolicy: new Uint8Array(32) },
		{ signerAlgorithm: 0 },
		{ controlWallet: key(3) },
		{ epoch: 1n },
	])
		expect(() =>
			generated.assertPermissionPolicyParents(decodedPolicy, { ...context, ...bad }),
		).toThrow();
});

for (const [kind, size, decoder] of [
	[13, 258, generated.getGrantCreatedEventDecoder],
	[14, 258, generated.getGrantRevokedEventDecoder],
	[15, 258, generated.getGrantExecutedEventDecoder],
	[16, 258, generated.getGrantClosedEventDecoder],
	[17, 90, generated.getEpochChangedEventDecoder],
	[18, 258, generated.getExpiredGrantClosedEventDecoder],
] as const)
	test(`permission event ${kind} matches final runtime layout`, () => {
		const bytes = new Uint8Array(size),
			view = new DataView(bytes.buffer);
		bytes.set(enc.encode("VGEVENT1"));
		bytes[8] = 1;
		bytes[9] = kind;
		bytes.set(key(2), 10);
		if (kind === 17) {
			bytes.set(key(11), 42);
			view.setBigUint64(74, 9n, true);
			view.setBigUint64(82, 7n, true);
		} else {
			view.setBigUint64(42, 123n, true);
			bytes.set(key(8), 50);
			bytes.set(key(10), 82);
			view.setBigUint64(114, 9n, true);
			view.setBigUint64(122, 7n, true);
			view.setBigUint64(130, 3n, true);
			bytes.set(key(4), 138);
			view.setBigUint64(170, 2n, true);
		}
		const value = decoder().decode(bytes);
		expect(value.kind).toBe(kind);
		expect(value.wallet).toEqual(key(2));
		if ("grantId" in value) {
			expect(value.grantId).toBe(123n);
			expect(value.sharedNonce).toBe(7n);
			expect(value.sequence).toBe(3n);
			expect(value.remainingTransactions).toBe(2n);
		} else {
			expect(value.newEpoch).toBe(9n);
			expect(value.consumedSharedNonce).toBe(7n);
		}
		expect(() => decoder().decode(bytes.slice(0, -1))).toThrow();
		expect(() => decoder().decode(Uint8Array.of(...bytes, 0))).toThrow();
		bytes[8] = 2;
		expect(() => decoder().decode(bytes)).toThrow();
	});

test("expired policy cleanup matches the SDK and requires no authority signer", async () => {
	const p = await import("../../../packages/sdk/src/passkey-wallet/permissions");
	const input = {
		programAddress: key(1),
		walletAddress: key(2),
		signerAddress: key(8),
		policyAddress: key(10),
		vaultAddress: key(4),
	};
	const instruction = p.createPasskeyWalletCloseExpiredPolicyInstruction(input);
	parity(
		generated.getCloseExpiredPolicyInstruction(
			{ wallet, signer: address(8), policy: address(10), vault: address(4) },
			config,
		),
		instruction,
	);
	expect(instruction.data).toEqual(Uint8Array.of(22));
	expect(instruction.accounts.map(({ isWritable, isSigner }) => [isWritable, isSigner])).toEqual([
		[true, false],
		[false, false],
		[true, false],
		[true, false],
	]);
	for (const field of Object.keys(input) as (keyof typeof input)[]) {
		expect(() =>
			p.createPasskeyWalletCloseExpiredPolicyInstruction({
				...input,
				[field]: new Uint8Array(31),
			}),
		).toThrow();
	}
	for (const field of ["signerAddress", "policyAddress", "vaultAddress"] as const) {
		expect(() =>
			p.createPasskeyWalletCloseExpiredPolicyInstruction({
				...input,
				[field]: input.walletAddress,
			}),
		).toThrow();
	}
});

test("permission management codecs and account tails match SDK builders", async () => {
	const p = await import("../../../packages/sdk/src/passkey-wallet/permissions");
	const management = {
		...common,
		rootAlgorithm: sdk.PasskeyWalletAlgorithm.MlDsa44,
	};
	const signer = createNoopSigner(address(8)),
		payer = createNoopSigner(address(9));
	const input = {
		...management,
		signerAddress: key(8),
		policyAddress: key(10),
		controlAddress: key(11),
		payerAddress: key(9),
		vaultAddress: key(4),
		grantId: 8n,
		algorithm: sdk.PasskeyWalletAlgorithm.Es256,
		publicKey: esPolicy.publicKey,
		policy: p.permissions.fullExecution({ validUntil: 1000n }),
	};
	const enrollmentPayload = authorization(p.encodePasskeyWalletEnrollScopedSignerAction(input));
	parity(
		generated.getInlineEnrollScopedSignerInstruction(
			{
				wallet,
				authorizationPayload: enrollmentPayload,
				signer,
				policy: address(10),
				control: address(11),
				payer,
				systemProgram: address(0),
			},
			config,
		),
		p.createPasskeyWalletInlineEnrollScopedSignerInstruction({
			...input,
			authorizationPayload: enrollmentPayload,
		}),
	);
	const grants = [{ signerAddress: key(8), policyAddress: key(10) }];
	const revokePayload = authorization(
		p.encodePasskeyWalletRevokeScopedSignersAction({ signerAddresses: [key(8)] }),
	);
	const closePayload = authorization(
		p.encodePasskeyWalletCloseInactivePoliciesAction({
			signerAddresses: [key(8)],
			refundAddress: key(12),
		}),
	);
	const revokeAllPayload = authorization(
		p.encodePasskeyWalletRevokeAllScopedAction({ newEpoch: 9n }),
	);
	const tail = [
		{ address: address(8), role: AccountRole.WRITABLE },
		{ address: address(10), role: AccountRole.WRITABLE },
	];
	parity(
		generated.getInlineRevokeScopedSignersInstruction(
			{ wallet, authorizationPayload: revokePayload },
			{ ...config, remainingAccounts: tail },
		),
		p.createPasskeyWalletInlineRevokeScopedSignersInstruction({
			...management,
			grants,
			authorizationPayload: revokePayload,
		}),
	);
	parity(
		generated.getInlineCloseInactivePoliciesInstruction(
			{ wallet, control: address(11), authorizationPayload: closePayload },
			{
				...config,
				remainingAccounts: [
					{ address: address(8), role: AccountRole.READONLY },
					tail[1]!,
					{ address: address(12), role: AccountRole.WRITABLE },
				],
			},
		),
		p.createPasskeyWalletInlineCloseInactivePoliciesInstruction({
			...management,
			controlAddress: key(11),
			grants,
			refundAddress: key(12),
			authorizationPayload: closePayload,
		}),
	);
	parity(
		generated.getInlineRevokeAllScopedInstruction(
			{ wallet, control: address(11), authorizationPayload: revokeAllPayload },
			config,
		),
		p.createPasskeyWalletInlineRevokeAllScopedInstruction({
			...management,
			controlAddress: key(11),
			newEpoch: 9n,
			authorizationPayload: revokeAllPayload,
		}),
	);
	expect<unknown>(
		new Uint8Array(generated.getRevokeScopedSignersActionEncoder().encode({ signers: [key(8)] })),
	).toEqual(p.encodePasskeyWalletRevokeScopedSignersAction({ signerAddresses: [key(8)] }));
	expect<unknown>(
		new Uint8Array(
			generated
				.getCloseInactivePoliciesActionEncoder()
				.encode({ signers: [key(8)], refund: key(12) }),
		),
	).toEqual(
		p.encodePasskeyWalletCloseInactivePoliciesAction({
			signerAddresses: [key(8)],
			refundAddress: key(12),
		}),
	);
	expect<unknown>(
		new Uint8Array(generated.getRevokeAllScopedActionEncoder().encode({ newEpoch: 9n })),
	).toEqual(p.encodePasskeyWalletRevokeAllScopedAction({ newEpoch: 9n }));
	const permissionPolicy = p.permissions.fullExecution({ validUntil: 1000n });
	expect<unknown>(
		new Uint8Array(
			generated.getScopedSignerEnrollmentEs256ActionEncoder().encode({
				signer: key(8),
				grantId: 1n,
				algorithm: 1,
				publicKey: esPolicy.publicKey,
				policy: p.encodePasskeyWalletPermissionPolicy(permissionPolicy),
			}),
		),
	).toEqual(
		p.encodePasskeyWalletEnrollScopedSignerAction({
			signerAddress: key(8),
			grantId: 1n,
			algorithm: sdk.PasskeyWalletAlgorithm.Es256,
			publicKey: esPolicy.publicKey,
			policy: permissionPolicy,
		}),
	);
	for (const signers of [
		[],
		[key(8), key(8)],
		[key(9), key(8)],
		Array.from({ length: 9 }, (_, i) => key(i)),
	])
		expect(() => generated.getRevokeScopedSignersActionEncoder().encode({ signers })).toThrow();
});

test("Winternitz delegate wire keeps fixed proof and enrollment identities", () => {
	const proof = new Uint8Array(890).fill(7);
	const value = {
		nonce: 8n,
		expiry: 9n,
		action: key(8),
		authenticatorData: new Uint8Array(37),
		clientDataJson: enc.encode("{}"),
		signature: proof,
	};
	const bytes = new Uint8Array(generated.getAuthorizationWinternitzEncoder().encode(value));
	expect(bytes.slice(-890)).toEqual(proof);
	expect(bytes.length).toBe(18 + 32 + 2 + 37 + 2 + 2 + 890);
	expect(generated.getAuthorizationWinternitzDecoder().decode(bytes).signature).toEqual(proof);
	for (const signature of [proof.slice(1), new Uint8Array(891)])
		expect(() =>
			generated.getAuthorizationWinternitzEncoder().encode({ ...value, signature }),
		).toThrow();
	expect(() =>
		generated.getAuthorizationWinternitzDecoder().decode(new Uint8Array([...bytes, 0])),
	).toThrow();
	const enrollment = { signer: key(8), algorithm: 3, publicKey: new Uint8Array(41).fill(6) };
	const policy = new Uint8Array(26);
	policy[0] = 3;
	policy[1] = 2;
	const scoped = new Uint8Array(
		generated
			.getScopedSignerEnrollmentWinternitzActionEncoder()
			.encode({ ...enrollment, grantId: 8n, policy }),
	);
	expect(scoped.length).toBe(110);
	expect(scoped.slice(41, 82)).toEqual(enrollment.publicKey);
	expect(() =>
		generated
			.getScopedSignerEnrollmentWinternitzActionEncoder()
			.encode({ ...enrollment, grantId: 8n, policy, publicKey: new Uint8Array(40) }),
	).toThrow();
	expect("getInitializationWinternitzEncoder" in generated).toBe(false);
	expect("getScopedSignerAuthorizationWinternitzEncoder" in generated).toBe(false);
});

test("Winternitz delegate account preserves initial identity and exposes current key", () => {
	const bytes = new Uint8Array(466);
	bytes.set(enc.encode("VGSIG001"));
	bytes[11] = 1;
	bytes[12] = 3;
	bytes.set(key(10), 320);
	bytes.set(new Uint8Array(41).fill(4), 384);
	bytes.set(new Uint8Array(41).fill(5), 425);
	const value = generated.getWinternitzSignerDecoder().decode(bytes);
	expect(value.initialPublicKey).toEqual(new Uint8Array(41).fill(4));
	expect(value.currentPublicKey).toEqual(new Uint8Array(41).fill(5));
	expect(generated.identifyPasskeyWalletAccount(bytes)).toBe(
		generated.PasskeyWalletAccount.WinternitzSigner,
	);
	for (const offset of [8, 13, 282, 352]) {
		const bad = bytes.slice();
		bad[offset] = 1;
		expect(() => generated.getWinternitzSignerDecoder().decode(bad)).toThrow();
	}
	for (const status of [3, 4]) {
		const bad = bytes.slice();
		bad[10] = status;
		expect(() => generated.getWinternitzSignerDecoder().decode(bad)).toThrow();
	}
	expect(() => generated.getWalletDecoder().decode(bytes)).toThrow();
	expect(() => generated.getFalconWalletDecoder().decode(bytes)).toThrow();
	expect(() => generated.getWinternitzSignerDecoder().decode(bytes.slice(1))).toThrow();
});

test("Winternitz generated codecs match portable SDK delegate builders", async () => {
	const permissions = await import("../../../packages/sdk/src/passkey-wallet/permissions");
	const enrollment = {
		signerAddress: key(8),
		algorithm: sdk.PasskeyWalletAlgorithm.Winternitz,
		publicKey: new Uint8Array(41).fill(6),
	};
	const policy = permissions.permissions.fullExecution({ validUntil: 1000n });
	expect<Uint8Array>(
		new Uint8Array(
			generated.getScopedSignerEnrollmentWinternitzActionEncoder().encode({
				signer: key(8),
				grantId: 9n,
				algorithm: 3,
				publicKey: enrollment.publicKey,
				policy: permissions.encodePasskeyWalletPermissionPolicy(policy),
			}),
		),
	).toEqual(
		permissions.encodePasskeyWalletEnrollScopedSignerAction({ ...enrollment, grantId: 9n, policy }),
	);
	const approval = {
		programAddress: key(1),
		walletAddress: key(2),
		domain: key(4),
		nonce: 9n,
		expiry: 1700000000n,
		kind: 14 as const,
		action: key(8),
	};
	const challenge = await sdk.createPasskeyWalletChallenge(approval);
	const authenticatorData = new Uint8Array(37);
	authenticatorData.set(key(5));
	authenticatorData[32] = 5;
	const clientDataJSON = enc.encode(
		JSON.stringify({ type: "webauthn.get", origin, challenge: base64url(challenge) }),
	);
	const signature = new Uint8Array(890).fill(7);
	expect<Uint8Array>(
		new Uint8Array(
			generated
				.getAuthorizationWinternitzEncoder()
				.encode({ ...approval, authenticatorData, clientDataJson: clientDataJSON, signature }),
		),
	).toEqual(
		await sdk.encodePasskeyWalletWinternitzAuthorization(
			approval,
			{ authenticatorData, clientDataJSON, signature },
			{ rpIdHash: key(5), origin },
		),
	);
	for (const build of [
		generated.getInlineExecuteSignerInstruction,
		generated.getInlineExecuteSignerBatchInstruction,
	]) {
		expect<AccountRole>(
			build(
				{ wallet, signer: address(8), authorizationPayload: signature },
				{ ...config, signerWritable: true },
			).accounts[1]!.role,
		).toBe(AccountRole.WRITABLE);
	}
});
