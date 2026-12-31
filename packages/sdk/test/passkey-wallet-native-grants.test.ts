// @vitest-environment node
import { createHash } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import * as wallet from "../src/passkey-wallet";
import { base64url, concat, u16, u64 } from "../src/passkey-wallet/bytes";

const key = (value: number, length = 32) => new Uint8Array(length).fill(value);
const text = (value: string) => new TextEncoder().encode(value);
const until = 2_000_000_000n;
const domain = key(20);
const rpIdHash = key(21);
const origins = ["https://wallet.example", "https://account.example"];
const common = {
	programAddress: key(1),
	walletAddress: key(2),
	signerAddress: key(3),
	policyAddress: key(4),
	controlAddress: key(5),
	vaultAddress: key(6),
	authorityAddress: key(11),
};
const policy = () =>
	wallet.permissions.transfers({
		nativeSol: { total: wallet.sol("1") },
		validUntil: until,
		maxTransactions: 10,
	});

/** Fixed v3 wire fixture, independent of the policy encoder. */
function policyWire() {
	return concat(
		Uint8Array.of(3, 0),
		u64(0n, "from"),
		u64(until, "until"),
		u64(10n, "transactions"),
		Uint8Array.of(2),
		u64(1_000_000_000n, "native"),
		new Uint8Array(6),
	);
}
function recordData(policyAddress: Uint8Array = common.policyAddress) {
	const data = new Uint8Array(416);
	data.set(text("VGSIG001"));
	data[9] = 251;
	data[10] = 1;
	data[11] = 1;
	data[12] = 4;
	data.set(domain, 24);
	data.set(rpIdHash, 56);
	const encoded = text(origins.join("\n"));
	new DataView(data.buffer).setUint16(88, encoded.length, true);
	data.set(encoded, 90);
	data.set(common.walletAddress, 288);
	data.set(policyAddress, 320);
	data.set(common.authorityAddress, 384);
	return data;
}
function parentState() {
	const adapter = wallet.getPasskeyWalletAlgorithmAdapter(wallet.PasskeyWalletAlgorithm.Es256);
	const data = new Uint8Array(adapter.accountSize);
	data.set(recordData().slice(0, 288));
	data.set(text("VGWAL001"));
	data[10] = 0;
	data[12] = 1;
	data[13] = 1;
	new DataView(data.buffer).setBigUint64(16, 1n, true);
	data.set(concat(Uint8Array.of(2), key(12)), 384);
	return wallet.decodePasskeyWalletState(data);
}
function cryptoRecord(policyAddress: Uint8Array = common.policyAddress) {
	const adapter = wallet.getPasskeyWalletAlgorithmAdapter(wallet.PasskeyWalletAlgorithm.Es256);
	const data = new Uint8Array(adapter.accountSize);
	data.set(recordData(policyAddress).slice(0, 384));
	data[12] = 1;
	data.set(concat(Uint8Array.of(2), key(12)), 384);
	return data;
}
function call(): wallet.PasskeyWalletCpiAction {
	return {
		targetProgram: key(7),
		accounts: [
			{ address: common.vaultAddress, isSigner: true, isWritable: true },
			{ address: key(8), isSigner: false, isWritable: true },
		],
		data: Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0),
	};
}
const execution = () => ({ ...common, sequence: 7n, expiry: until, action: call() });
const enrollment = () => ({ ...common, grantId: 7n, policy: policy() });
const meta = (address: Uint8Array, isWritable = false, isSigner = false) => ({
	address,
	isWritable,
	isSigner,
});
const prefix = () => [
	meta(common.walletAddress, true),
	meta(common.authorityAddress, false, true),
	meta(common.signerAddress),
	meta(common.policyAddress, true),
	meta(common.controlAddress),
	meta(common.vaultAddress, true),
];
function executeWire(tag: number, inner: Uint8Array, sequence = 7n, expiry = until) {
	const header = new Uint8Array(19);
	const view = new DataView(header.buffer);
	header[0] = tag;
	view.setBigUint64(1, sequence, true);
	view.setBigInt64(9, expiry, true);
	view.setUint16(17, inner.length, true);
	return concat(header, inner);
}
async function proof(action: Uint8Array, nonce = 7n) {
	const authorization = {
		programAddress: common.programAddress,
		walletAddress: common.walletAddress,
		domain,
		nonce,
		expiry: until,
		kind: 18 as const,
		action,
	};
	const authenticatorData = new Uint8Array(37);
	authenticatorData.set(rpIdHash);
	authenticatorData[32] = 5;
	return wallet.encodePasskeyWalletAuthorization(
		authorization,
		{
			authenticatorData,
			clientDataJSON: text(
				JSON.stringify({
					type: "webauthn.get",
					origin: origins[0],
					challenge: base64url(await wallet.createPasskeyWalletChallenge(authorization)),
				}),
			),
			signature: key(12, 2420),
		},
		{ rpIdHash, origin: origins[0]! },
	);
}
async function permissionFixture(signerAddress: Uint8Array = common.signerAddress) {
	const pdas = await wallet.derivePasskeyWalletPermissionAddresses({ ...common, signerAddress });
	const signerData = recordData(pdas.policyAddress);
	const controlData = new Uint8Array(64);
	controlData.set(text("VGGC0001"));
	controlData[8] = 1;
	controlData[9] = pdas.controlBump;
	controlData.set(common.walletAddress, 16);
	new DataView(controlData.buffer).setBigUint64(48, 3n, true);
	const data = new Uint8Array(1536);
	data.set(text("VGGRT001"));
	data[8] = 1;
	data[9] = 1;
	data[10] = pdas.policyBump;
	data[11] = 4;
	data[14] = 1;
	data.set(common.walletAddress, 16);
	data.set(signerAddress, 56);
	const view = new DataView(data.buffer);
	view.setUint16(12, policyWire().length, true);
	view.setBigUint64(48, 7n, true);
	view.setBigInt64(96, until, true);
	view.setBigUint64(104, 9n, true);
	view.setBigUint64(112, 8n, true);
	view.setBigUint64(128, 900_000_000n, true);
	view.setBigUint64(232, 3n, true);
	data.set(
		new Uint8Array(
			createHash("sha256").update("vegakey-grant-policy-v1").update(policyWire()).digest(),
		),
		200,
	);
	data.set(policyWire(), 256);
	return { data, binding: { ...common, ...pdas, signerAddress, signerData, controlData } };
}

describe("native grant authority records", () => {
	it("decodes active native authority with the exact copied parent policy and snapshots storage", () => {
		const data = recordData();
		const state = wallet.decodePasskeyWalletNativeAuthorityState(data, {
			walletAddress: common.walletAddress,
			walletState: parentState(),
		});
		expect(state).toEqual({
			authority: "solana",
			authorityAddress: common.authorityAddress,
			status: "active",
			parentWalletAddress: common.walletAddress,
			vaultBump: 251,
			domain,
			rpIdHash,
			origin: origins[0],
			origins,
			originMode: 1,
			policyAddress: common.policyAddress,
		});
		data.fill(0);
		expect(state.authorityAddress).toEqual(common.authorityAddress);
		expect(state.policyAddress).toEqual(common.policyAddress);
		expect(state.domain).toEqual(domain);
		const revoked = recordData();
		revoked[10] = 2;
		expect(wallet.decodePasskeyWalletNativeAuthorityState(revoked).status).toBe("revoked");
	});

	it("keeps native authority outside crypto algorithms, crypto records and wallet roots", () => {
		expect(Object.values(wallet.PasskeyWalletAlgorithm)).not.toContain("solana");
		expect(() => wallet.getPasskeyWalletAlgorithmAdapter("solana" as never)).toThrow();
		expect(() => wallet.decodePasskeyWalletSignerState(recordData())).toThrow();
		expect(() => wallet.decodePasskeyWalletState(recordData())).toThrow();
		expect(() => wallet.decodePasskeyWalletNativeAuthorityState(cryptoRecord())).toThrow();
		const root = recordData();
		root.set(text("VGWAL001"));
		expect(() => wallet.decodePasskeyWalletNativeAuthorityState(root)).toThrow();
		expect(() => wallet.decodePasskeyWalletState(root)).toThrow();
	});

	it("rejects incomplete enrollment, missing immutable bindings and noncanonical account storage", () => {
		for (const offset of [0, 8, 10, 11, 12, 13, 14, 23, 282, 287, 352, 383]) {
			const data = recordData();
			data[offset] = 255;
			expect(
				() => wallet.decodePasskeyWalletNativeAuthorityState(data),
				`offset ${offset}`,
			).toThrow();
		}
		for (const status of [0, 3]) {
			const data = recordData();
			data[10] = status;
			expect(() => wallet.decodePasskeyWalletNativeAuthorityState(data)).toThrow();
		}
		for (const [start, end] of [
			[24, 56],
			[56, 88],
			[288, 320],
			[320, 352],
			[384, 416],
		]) {
			const data = recordData();
			data.fill(0, start, end);
			expect(() => wallet.decodePasskeyWalletNativeAuthorityState(data)).toThrow();
		}
		for (const data of [recordData().slice(0, -1), concat(recordData(), Uint8Array.of(0))])
			expect(() => wallet.decodePasskeyWalletNativeAuthorityState(data)).toThrow();
		for (const origin of [
			"",
			`${origins[0]}\n${origins[0]}`,
			"https://wallet.example/",
			"https://*.example",
			`${origins[0]}\n`,
		]) {
			const data = recordData();
			data.fill(0, 90, 282);
			data.set(text(origin), 90);
			new DataView(data.buffer).setUint16(88, text(origin).length, true);
			expect(() => wallet.decodePasskeyWalletNativeAuthorityState(data)).toThrow();
		}
		const padding = recordData();
		padding[281] = 1;
		expect(() => wallet.decodePasskeyWalletNativeAuthorityState(padding)).toThrow();
	});

	it("checks every copied parent policy field including origin order", () => {
		const parent = parentState();
		for (const expected of [
			{ walletAddress: key(30), walletState: parent },
			{ walletAddress: common.walletAddress, walletState: { ...parent, vaultBump: 250 } },
			{ walletAddress: common.walletAddress, walletState: { ...parent, domain: key(30) } },
			{ walletAddress: common.walletAddress, walletState: { ...parent, rpIdHash: key(30) } },
			{
				walletAddress: common.walletAddress,
				walletState: { ...parent, origins: origins.toReversed() },
			},
		])
			expect(() =>
				wallet.decodePasskeyWalletNativeAuthorityState(recordData(), expected),
			).toThrow();
	});
});

describe("root approval of native grant enrollment", () => {
	it("encodes the exact marker4 enrollment wire and admits a program authority PDA", async () => {
		const input = enrollment();
		const expected = concat(
			common.signerAddress,
			u64(7n, "grant"),
			Uint8Array.of(4),
			common.authorityAddress,
			u16(policyWire().length, "policy"),
			policyWire(),
		);
		expect(wallet.encodePasskeyWalletEnrollNativeAuthorityAction(input)).toEqual(expected);
		expect(() => wallet.validatePasskeyWalletPermissionAction(18, expected)).not.toThrow();
		const [pda] = await PublicKey.findProgramAddress(
			[text("native-grant")],
			new PublicKey(key(30)),
		);
		expect(PublicKey.isOnCurve(pda.toBytes())).toBe(false);
		expect(
			wallet
				.encodePasskeyWalletEnrollNativeAuthorityAction({
					...input,
					authorityAddress: pda.toBytes(),
				})
				.slice(41, 73),
		).toEqual(pda.toBytes());
		for (const changed of [
			{ signerAddress: key(0) },
			{ authorityAddress: key(0) },
			{ authorityAddress: key(1, 31) },
			{ grantId: -1n },
			{ grantId: 1n << 64n },
			{ policy: { ...input.policy, version: 2, maxInstructions: 10n } },
		])
			expect(() =>
				wallet.encodePasskeyWalletEnrollNativeAuthorityAction({ ...input, ...changed } as never),
			).toThrow();
	});

	it("uses inline146 without requiring native authority possession at enrollment", async () => {
		const input = {
			...enrollment(),
			rootAlgorithm: wallet.PasskeyWalletAlgorithm.MlDsa44,
			payerAddress: key(10),
		};
		const action = wallet.encodePasskeyWalletEnrollNativeAuthorityAction(input);
		const payload = await proof(action);
		const inline = wallet.createPasskeyWalletInlineEnrollNativeAuthorityInstruction({
			...input,
			authorizationPayload: payload,
		});
		expect(inline.data).toEqual(concat(Uint8Array.of(146), payload));
		expect(inline.accounts).toEqual([
			meta(common.walletAddress, true),
			meta(common.signerAddress, true, true),
			meta(common.policyAddress, true),
			meta(common.controlAddress, true),
			meta(key(10), true, true),
			meta(key(0)),
		]);
	});

	it("rejects changed native authority, record, policy or grant id under the original root proof", async () => {
		const input = {
			...enrollment(),
			rootAlgorithm: wallet.PasskeyWalletAlgorithm.MlDsa44,
			payerAddress: key(10),
		};
		const action = wallet.encodePasskeyWalletEnrollNativeAuthorityAction(input);
		const authorizationPayload = await proof(action);
		for (const changed of [
			{ authorityAddress: key(30) },
			{ signerAddress: key(30) },
			{ grantId: 8n },
			{ policy: wallet.permissions.fullExecution({ validUntil: until }) },
		])
			expect(() =>
				wallet.createPasskeyWalletInlineEnrollNativeAuthorityInstruction({
					...input,
					...changed,
					authorizationPayload,
				}),
			).toThrow();
		expect(() =>
			wallet.createPasskeyWalletInlineEnrollNativeAuthorityInstruction({
				...input,
				authorizationPayload: concat(authorizationPayload, Uint8Array.of(0)),
			}),
		).toThrow();
		const wrongNonce = await proof(action, 8n);
		expect(() =>
			wallet.createPasskeyWalletInlineEnrollNativeAuthorityInstruction({
				...input,
				authorizationPayload: wrongNonce,
			}),
		).toThrow(/nonce/i);
	});

	it("keeps the ES256 root sysvar and rejects protected aliases before inline enrollment", async () => {
		const input = {
			...enrollment(),
			rootAlgorithm: wallet.PasskeyWalletAlgorithm.Es256,
			payerAddress: key(10),
		};
		const instruction = wallet.createPasskeyWalletInlineEnrollNativeAuthorityInstruction({
			...input,
			authorizationPayload: await proof(
				wallet.encodePasskeyWalletEnrollNativeAuthorityAction(input),
			),
		});
		expect(instruction.accounts.at(-1)).toEqual(
			meta(new PublicKey("Sysvar1nstructions1111111111111111111111111").toBytes()),
		);
		for (const authorityAddress of [
			common.programAddress,
			common.walletAddress,
			common.signerAddress,
			common.policyAddress,
			common.controlAddress,
			common.vaultAddress,
		]) {
			// The exact root approval cannot make a protected address a native delegate.
			const action = concat(
				common.signerAddress,
				u64(7n, "grant"),
				Uint8Array.of(4),
				authorityAddress,
				u16(policyWire().length, "policy"),
				policyWire(),
			);
			const authorizationPayload = await proof(action);
			expect(() =>
				wallet.createPasskeyWalletInlineEnrollNativeAuthorityInstruction({
					...input,
					authorityAddress,
					authorizationPayload,
				}),
			).toThrow();
		}
	});
});

describe("native grant execution", () => {
	it("commits exact sequence, expiry and CPI bytes with only the authority signing externally", () => {
		const input = execution();
		const value = wallet.createPasskeyWalletNativeExecuteInstruction(input);
		const inner = concat(
			key(7),
			Uint8Array.of(2),
			common.vaultAddress,
			Uint8Array.of(3),
			key(8),
			Uint8Array.of(2),
			u16(input.action.data.length, "data"),
			input.action.data,
		);
		expect(inner).toEqual(wallet.encodePasskeyWalletCpiAction(input.action));
		expect(value.data).toEqual(executeWire(23, inner));
		expect(value.programAddress).toEqual(common.programAddress);
		expect(value.accounts).toEqual([
			...prefix(),
			meta(key(7)),
			meta(common.vaultAddress, true),
			meta(key(8), true),
		]);
		expect(value.accounts.filter((account) => account.isSigner)).toEqual([
			meta(common.authorityAddress, false, true),
		]);
		const changedSequence = wallet.createPasskeyWalletNativeExecuteInstruction({
			...input,
			sequence: 8n,
		});
		expect(changedSequence.data).toEqual(executeWire(23, inner, 8n));
		const changedCall = { ...input.action, data: Uint8Array.of(9) };
		expect(
			wallet.createPasskeyWalletNativeExecuteInstruction({ ...input, action: changedCall }).data,
		).toEqual(executeWire(23, wallet.encodePasskeyWalletCpiAction(changedCall)));
	});

	it("deduplicates a native batch table while preserving exact per-call flags and call order", async () => {
		const first = call();
		const second = {
			...call(),
			accounts: [meta(common.vaultAddress), meta(key(9), true)],
			data: Uint8Array.of(9),
		};
		const action = { instructions: [first, second] };
		const value = await wallet.createPasskeyWalletNativeBatchExecuteInstruction({
			...execution(),
			action,
		});
		expect(value.data).toEqual(
			executeWire(24, await wallet.encodePasskeyWalletBatchAction(action)),
		);
		expect(value.accounts).toEqual([
			...prefix(),
			meta(key(7)),
			meta(common.vaultAddress, true),
			meta(key(8), true),
			meta(key(9), true),
		]);
		expect(value.accounts.filter((account) => account.isSigner)).toEqual([
			meta(common.authorityAddress, false, true),
		]);
		const reordered = { instructions: [second, first] };
		expect(
			(
				await wallet.createPasskeyWalletNativeBatchExecuteInstruction({
					...execution(),
					action: reordered,
				})
			).data,
		).not.toEqual(value.data);
	});

	it("snapshots batch addresses, sequence and call bytes before asynchronous table hashing", async () => {
		const input = {
			...execution(),
			...Object.fromEntries(
				Object.entries(common).map(([name, address]) => [name, address.slice()]),
			),
		};
		const action = {
			instructions: [
				{
					...call(),
					accounts: call().accounts.map((account) => ({
						...account,
						address: account.address.slice(),
					})),
					data: Uint8Array.of(9),
				},
			],
		};
		const expected = await wallet.createPasskeyWalletNativeBatchExecuteInstruction({
			...input,
			action,
		});
		const pending = wallet.createPasskeyWalletNativeBatchExecuteInstruction({ ...input, action });
		for (const address of Object.values(input)) if (address instanceof Uint8Array) address.fill(42);
		action.instructions[0]!.data.fill(42);
		action.instructions[0]!.accounts[0]!.address.fill(42);
		expect(await pending).toEqual(expected);
	});

	it("rejects all protected keys as CPI programs or accounts in both execution paths", async () => {
		for (const address of [
			common.programAddress,
			common.walletAddress,
			common.authorityAddress,
			common.signerAddress,
			common.policyAddress,
			common.controlAddress,
		]) {
			for (const action of [
				{ ...call(), targetProgram: address },
				{ ...call(), accounts: [meta(address)] },
			]) {
				expect(() =>
					wallet.createPasskeyWalletNativeExecuteInstruction({ ...execution(), action }),
				).toThrow();
				await expect(
					wallet.createPasskeyWalletNativeBatchExecuteInstruction({
						...execution(),
						action: { instructions: [call(), action] },
					}),
				).rejects.toThrow();
			}
		}
		for (const action of [
			{ ...call(), targetProgram: common.vaultAddress },
			{ ...call(), accounts: [meta(key(8), false, true)] },
			{ ...call(), accounts: [meta(key(8)), meta(key(8), true)] },
		]) {
			expect(() =>
				wallet.createPasskeyWalletNativeExecuteInstruction({ ...execution(), action }),
			).toThrow();
			await expect(
				wallet.createPasskeyWalletNativeBatchExecuteInstruction({
					...execution(),
					action: { instructions: [action] },
				}),
			).rejects.toThrow();
		}
	});

	it("rejects aliased execution prefix keys including authority aliases to the program", async () => {
		const fields = [
			"walletAddress",
			"authorityAddress",
			"signerAddress",
			"policyAddress",
			"controlAddress",
			"vaultAddress",
		] as const;
		for (let i = 0; i < fields.length; i++)
			for (let j = 0; j < i; j++) {
				const input = { ...execution(), [fields[i]!]: common[fields[j]!] };
				expect(() => wallet.createPasskeyWalletNativeExecuteInstruction(input)).toThrow();
				await expect(
					wallet.createPasskeyWalletNativeBatchExecuteInstruction({
						...input,
						action: { instructions: [call()] },
					}),
				).rejects.toThrow();
			}
		expect(() =>
			wallet.createPasskeyWalletNativeExecuteInstruction({
				...execution(),
				authorityAddress: common.programAddress,
			}),
		).toThrow();
	});

	it("enforces unsigned sequence, signed expiry and the exact 1587-byte inner action bound", async () => {
		for (const changed of [
			{ sequence: -1n },
			{ sequence: 1n << 64n },
			{ expiry: 1n << 63n },
			{ expiry: -(1n << 63n) - 1n },
		]) {
			expect(() =>
				wallet.createPasskeyWalletNativeExecuteInstruction({ ...execution(), ...changed }),
			).toThrow();
			await expect(
				wallet.createPasskeyWalletNativeBatchExecuteInstruction({
					...execution(),
					...changed,
					action: { instructions: [call()] },
				}),
			).rejects.toThrow();
		}
		const action = {
			targetProgram: key(7),
			accounts: Array.from({ length: 16 }, (_, index) => meta(key(30 + index))),
			data: new Uint8Array(1024),
		};
		expect(
			wallet.createPasskeyWalletNativeExecuteInstruction({ ...execution(), action }).data.length,
		).toBe(19 + 1587);
		const batch = {
			instructions: [
				{ targetProgram: key(7), accounts: [], data: new Uint8Array(1024) },
				{ targetProgram: key(7), accounts: [], data: new Uint8Array(521) },
			],
		};
		expect(
			(
				await wallet.createPasskeyWalletNativeBatchExecuteInstruction({
					...execution(),
					action: batch,
				})
			).data.length,
		).toBe(19 + 1587);
		batch.instructions[1]!.data = new Uint8Array(522);
		await expect(
			wallet.createPasskeyWalletNativeBatchExecuteInstruction({ ...execution(), action: batch }),
		).rejects.toThrow();
	});

	it("accepts 32 unique batch keys and rejects a 33rd key", async () => {
		const action = {
			instructions: [
				{
					targetProgram: key(7),
					accounts: Array.from({ length: 31 }, (_, index) => meta(key(30 + index))),
					data: new Uint8Array(),
				},
			],
		};
		const value = await wallet.createPasskeyWalletNativeBatchExecuteInstruction({
			...execution(),
			action,
		});
		expect(value.accounts.length).toBe(6 + 32);
		expect(value.data[19]).toBe(32);
		action.instructions[0]!.accounts.push(meta(key(61)));
		await expect(
			wallet.createPasskeyWalletNativeBatchExecuteInstruction({ ...execution(), action }),
		).rejects.toThrow();
	});
});

describe("native permission state binding", () => {
	it("retains independent grants for the same authority without mixing their policy state", async () => {
		const first = await permissionFixture();
		const second = await permissionFixture(key(30));
		const view = new DataView(second.data.buffer);
		view.setBigUint64(48, 8n, true);
		view.setBigUint64(104, 1n, true);
		view.setBigUint64(112, 5n, true);
		const firstState = await wallet.decodePasskeyWalletNativePermissionState(
			first.data,
			first.binding,
		);
		const secondState = await wallet.decodePasskeyWalletNativePermissionState(
			second.data,
			second.binding,
		);
		expect(secondState.authorityAddress).toEqual(firstState.authorityAddress);
		expect(second.binding.policyAddress).not.toEqual(first.binding.policyAddress);
		expect(firstState).toMatchObject({
			signerAddress: common.signerAddress,
			grantId: 7n,
			sequence: 9n,
			remainingTransactions: 8n,
		});
		expect(secondState).toMatchObject({
			signerAddress: key(30),
			grantId: 8n,
			sequence: 1n,
			remainingTransactions: 5n,
		});
		await expect(
			wallet.decodePasskeyWalletNativePermissionState(first.data, second.binding),
		).rejects.toThrow();
	});

	it("rejects unsupported policy versions for native and cryptographic authorities", async () => {
		for (const version of [1, 2]) {
			const { data, binding } = await permissionFixture();
			const encoded = wallet.encodePasskeyWalletPermissionPolicy(policy());
			encoded[0] = version;
			data.fill(0, 256);
			data.set(encoded, 256);
			data[14] = 3;
			const view = new DataView(data.buffer);
			view.setUint16(12, encoded.length, true);
			view.setBigUint64(120, 10n, true);
			data.set(
				new Uint8Array(
					createHash("sha256").update("vegakey-grant-policy-v1").update(encoded).digest(),
				),
				200,
			);
			await expect(wallet.decodePasskeyWalletNativePermissionState(data, binding)).rejects.toThrow(
				/version/,
			);
			const cryptoData = data.slice();
			cryptoData[11] = 1;
			await expect(
				wallet.decodePasskeyWalletPermissionState(cryptoData, {
					...binding,
					signerData: cryptoRecord(binding.policyAddress),
				}),
			).rejects.toThrow(/version/);
		}
	});

	it("binds native policy state to its immutable native record, PDA and control", async () => {
		const { data, binding } = await permissionFixture();
		const state = await wallet.decodePasskeyWalletNativePermissionState(data, binding);
		expect(state).toMatchObject({
			authority: "solana",
			authorityAddress: common.authorityAddress,
			status: "active",
			walletAddress: common.walletAddress,
			signerAddress: common.signerAddress,
			grantId: 7n,
			sequence: 9n,
			remainingTransactions: 8n,
			remainingInstructions: null,
			remainingNative: 900_000_000n,
			enrollmentEpoch: 3n,
			policy: policy(),
		});
		expect(state).not.toHaveProperty("algorithm");
		await expect(wallet.decodePasskeyWalletPermissionState(data, binding)).rejects.toThrow();
		const cryptoData = data.slice();
		cryptoData[11] = 1;
		const cryptoBinding = { ...binding, signerData: cryptoRecord(binding.policyAddress) };
		await expect(
			wallet.decodePasskeyWalletPermissionState(cryptoData, cryptoBinding),
		).resolves.toMatchObject({ algorithm: wallet.PasskeyWalletAlgorithm.Es256 });
		await expect(
			wallet.decodePasskeyWalletNativePermissionState(cryptoData, cryptoBinding),
		).rejects.toThrow();
		await expect(
			wallet.decodePasskeyWalletNativePermissionState(data, cryptoBinding),
		).rejects.toThrow();
		data[9] = 2;
		binding.signerData[10] = 2;
		expect((await wallet.decodePasskeyWalletNativePermissionState(data, binding)).status).toBe(
			"revoked",
		);
	});

	it("rejects detached state, incorrect PDA binding, changed policy bytes and impossible counters", async () => {
		const { data, binding } = await permissionFixture();
		for (const offset of [0, 8, 9, 10, 11, 14, 15, 16, 56, 88, 96, 120, 136, 200, 240, 256, 1535]) {
			const bad = data.slice();
			bad[offset] = bad[offset]! ^ 1;
			await expect(
				wallet.decodePasskeyWalletNativePermissionState(bad, binding),
				`grant offset ${offset}`,
			).rejects.toThrow();
		}
		for (const offset of [12, 288, 320, 352]) {
			const signerData = binding.signerData.slice();
			signerData[offset] = signerData[offset]! ^ 1;
			await expect(
				wallet.decodePasskeyWalletNativePermissionState(data, { ...binding, signerData }),
			).rejects.toThrow();
		}
		for (const field of [
			"programAddress",
			"walletAddress",
			"signerAddress",
			"policyAddress",
			"controlAddress",
		] as const)
			await expect(
				wallet.decodePasskeyWalletNativePermissionState(data, { ...binding, [field]: key(30) }),
			).rejects.toThrow();
		for (const [offset, value] of [
			[112, 11n],
			[128, 1_000_000_001n],
			[232, 4n],
		] as const) {
			const bad = data.slice();
			new DataView(bad.buffer).setBigUint64(offset, value, true);
			await expect(wallet.decodePasskeyWalletNativePermissionState(bad, binding)).rejects.toThrow();
		}
		const controlData = binding.controlData.slice();
		controlData[63] = 1;
		await expect(
			wallet.decodePasskeyWalletNativePermissionState(data, { ...binding, controlData }),
		).rejects.toThrow();
	});

	it("snapshots all authoritative buffers before asynchronous validation", async () => {
		const { data, binding } = await permissionFixture();
		const pending = wallet.decodePasskeyWalletNativePermissionState(data, binding);
		data.fill(42);
		binding.signerData.fill(42);
		binding.controlData.fill(42);
		binding.walletAddress = binding.walletAddress.slice();
		binding.walletAddress.fill(42);
		expect(await pending).toMatchObject({
			grantId: 7n,
			sequence: 9n,
			authorityAddress: common.authorityAddress,
			walletAddress: common.walletAddress,
		});
	});
});
