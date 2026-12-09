import { PasskeyWalletAlgorithm } from "../src/passkey-wallet";
// @vitest-environment node
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import * as wallet from "../src/passkey-wallet";
import { base64url, concat } from "../src/passkey-wallet/bytes";

const key = (value: number, length = 32) => new Uint8Array(length).fill(value);
const common = { programAddress: key(1), walletAddress: key(2), signerAddress: key(3) };
const domain = key(4);
const rpIdHash = key(5);
const origins = ["https://wallet.example", "https://account.example"];
const algorithms: readonly wallet.PasskeyWalletAlgorithm[] = [
	PasskeyWalletAlgorithm.MlDsa44,
	PasskeyWalletAlgorithm.Es256,
	PasskeyWalletAlgorithm.Falcon512,
];
function publicKey(algorithm: wallet.PasskeyWalletAlgorithm): Uint8Array {
	const adapter = wallet.getPasskeyWalletAlgorithmAdapter(algorithm);
	const value = key(7, adapter.publicKeySize);
	if (algorithm === PasskeyWalletAlgorithm.Es256) value[0] = 2;
	if (algorithm === PasskeyWalletAlgorithm.Falcon512) value[0] = 9;
	return value;
}
function stateData(algorithm: wallet.PasskeyWalletAlgorithm, signer = true): Uint8Array {
	const adapter = wallet.getPasskeyWalletAlgorithmAdapter(algorithm);
	const value = new Uint8Array(adapter.accountSize);
	value.set(new TextEncoder().encode(signer ? "VGSIG001" : "VGWAL001"));
	value[9] = 251;
	value[11] = 1;
	value[12] = adapter.id;
	if (signer) {
		value.set(common.walletAddress, 288);
		value.set(key(30), 320);
	} else {
		value[13] = 1;
		new DataView(value.buffer).setBigUint64(16, 1n, true);
	}
	value.set(domain, 24);
	value.set(rpIdHash, 56);
	const originBytes = new TextEncoder().encode(origins.join("\n"));
	new DataView(value.buffer).setUint16(88, originBytes.length, true);
	value.set(originBytes, 90);
	value.fill(11, 384, adapter.preparedKeyEnd);
	if (adapter.storesPublicKey) {
		value.fill(0, 384);
		value.set(publicKey(algorithm), 384);
	} else {
		const identity = adapter.rootIdentityFromPublicKey(publicKey(algorithm));
		value.set(identity, value.length - identity.length);
	}
	return value;
}
const cpi: wallet.PasskeyWalletCpiAction = {
	targetProgram: key(8),
	accounts: [{ address: key(9), isSigner: true, isWritable: true }],
	data: Uint8Array.of(10),
};
const execute = {
	...common,
	vaultAddress: key(9),
	policyAddress: key(20),
	controlAddress: key(21),
	algorithm: PasskeyWalletAlgorithm.MlDsa44,
	action: cpi,
};
function authorization(
	kind: wallet.PasskeyWalletAuthorization["kind"],
	action: Uint8Array,
): wallet.PasskeyWalletAuthorization {
	return { ...common, domain, nonce: 7n, expiry: 1800000000n, kind, action };
}
async function proof(
	kind: wallet.PasskeyWalletAuthorization["kind"],
	action: Uint8Array,
	algorithm: wallet.PasskeyWalletAlgorithm = PasskeyWalletAlgorithm.MlDsa44,
) {
	const input = authorization(kind, action);
	const authenticatorData = new Uint8Array(37);
	authenticatorData.set(rpIdHash);
	authenticatorData[32] = 5;
	const signature =
		algorithm === PasskeyWalletAlgorithm.Es256
			? Uint8Array.of(0x30, 6, 2, 1, 1, 2, 1, 1)
			: algorithm === PasskeyWalletAlgorithm.Falcon512
				? concat(Uint8Array.of(0x39), new Uint8Array(40))
				: key(12, 2420);
	const assertion = {
		authenticatorData,
		clientDataJSON: new TextEncoder().encode(
			JSON.stringify({
				type: "webauthn.get",
				origin: origins[0],
				challenge: base64url(await wallet.createPasskeyWalletChallenge(input)),
			}),
		),
		signature,
	};
	return {
		assertion,
		payload: await wallet
			.getPasskeyWalletAlgorithmAdapter(algorithm)
			.encodeAuthorization(input, assertion, { rpIdHash, origin: origins[0]! }),
	};
}

describe("additional signer state", () => {
	it.each(algorithms)(
		"decodes %s identities, policy and immutable key storage without decoding a wallet",
		(algorithm) => {
			const data = stateData(algorithm);
			const parent = wallet.decodePasskeyWalletState(
				stateData(PasskeyWalletAlgorithm.Es256, false),
			);
			const state = wallet.decodePasskeyWalletSignerState(data, {
				walletAddress: common.walletAddress,
				walletState: parent,
			});
			expect(state.status).toBe("pending");
			expect(state.algorithm).toBe(algorithm);
			expect(state.parentWalletAddress).toEqual(common.walletAddress);
			expect(state.origins).toEqual(origins);
			expect(state.originMode).toBe(1);
			expect(state.policyAddress).toEqual(key(30));
			expect(state.vaultBump).toBe(251);
			expect(state.rootIdentity).toEqual(state.keyIdentity);
			expect(wallet.validatePasskeyWalletSignerPublicKey(state, publicKey(algorithm))).toEqual(
				publicKey(algorithm),
			);
			const changedKey = publicKey(algorithm);
			changedKey[20] = changedKey[20]! ^ 1;
			expect(() => wallet.validatePasskeyWalletSignerPublicKey(state, changedKey)).toThrow(
				"immutable identity",
			);
			if (algorithm !== PasskeyWalletAlgorithm.Es256) {
				const identity = new Uint8Array(
					createHash(
						algorithm === PasskeyWalletAlgorithm.MlDsa44 ? "shake256" : "sha256",
						algorithm === PasskeyWalletAlgorithm.MlDsa44 ? { outputLength: 64 } : undefined,
					)
						.update(publicKey(algorithm))
						.digest(),
				);
				expect(state.keyIdentity).toEqual(identity);
				expect(state.publicKeyHash).toEqual(identity);
			} else expect(state.publicKey).toEqual(publicKey(algorithm));
			expect(state.currentPublicKey).toBeNull();
			expect(() => wallet.decodePasskeyWalletState(data)).toThrow("header");
			expect(() => wallet.decodePasskeyWalletSignerState(stateData(algorithm, false))).toThrow(
				"header",
			);
			data.fill(0);
			expect(state.domain).toEqual(domain);
			expect(state.preparedVerifyingKey.some(Boolean)).toBe(true);
		},
	);

	it("preserves active and revoked tombstones and checks the expected parent policy", () => {
		const data = stateData(PasskeyWalletAlgorithm.Falcon512);
		for (const [status, name] of [
			[1, "active"],
			[2, "revoked"],
		] as const) {
			data[10] = status;
			expect(wallet.decodePasskeyWalletSignerState(data).status).toBe(name);
		}
		const parent = wallet.decodePasskeyWalletState(stateData(PasskeyWalletAlgorithm.Es256, false));
		for (const expected of [
			{ walletAddress: key(22), walletState: parent },
			{ walletAddress: common.walletAddress, walletState: { ...parent, vaultBump: 250 } },
			{ walletAddress: common.walletAddress, walletState: { ...parent, domain: key(23) } },
			{ walletAddress: common.walletAddress, walletState: { ...parent, rpIdHash: key(23) } },
			{
				walletAddress: common.walletAddress,
				walletState: { ...parent, origins: origins.toReversed() },
			},
		])
			expect(() => wallet.decodePasskeyWalletSignerState(data, expected)).toThrow(
				"parent wallet policy",
			);
	});

	it("decodes prepared ML-DSA records without granting active status and rejects other prepared algorithms", () => {
		const prepared = stateData(PasskeyWalletAlgorithm.MlDsa44);
		prepared[10] = 3;
		prepared.fill(0, 320, 352);
		expect(wallet.decodePasskeyWalletSignerState(prepared).status).toBe("prepared");
		for (const algorithm of [
			PasskeyWalletAlgorithm.Es256,
			PasskeyWalletAlgorithm.Falcon512,
		] as const) {
			const invalid = stateData(algorithm);
			invalid[10] = 3;
			expect(() => wallet.decodePasskeyWalletSignerState(invalid)).toThrow("header");
		}
		prepared.set(key(30), 320);
		expect(() => wallet.decodePasskeyWalletSignerState(prepared)).toThrow("policy binding");
	});

	it.each(algorithms)("retains the immutable scoped policy pointer for %s", (algorithm) => {
		const data = stateData(algorithm);
		data.set(key(30), 320);
		const state = wallet.decodePasskeyWalletSignerState(data);
		expect(state.policyAddress).toEqual(key(30));
		data.fill(0, 320, 352);
		expect(state.policyAddress).toEqual(key(30));
		expect(() => wallet.decodePasskeyWalletSignerState(data)).toThrow("scoped policy binding");
	});

	it.each(algorithms)(
		"rejects malformed %s headers, reserved storage, policy and exact account length",
		(algorithm) => {
			for (const offset of [0, 8, 10, 11, 12, 13, 14, 15, 16, 23, 282, 287, 352, 367, 383]) {
				const data = stateData(algorithm);
				data[offset] = offset === 10 ? 4 : offset === 12 ? 3 : offset === 11 ? 0 : 255;
				expect(() => wallet.decodePasskeyWalletSignerState(data), `offset ${offset}`).toThrow();
			}
			for (const [start, end] of [
				[24, 56],
				[56, 88],
				[288, 320],
			] as const) {
				const data = stateData(algorithm);
				data.fill(0, start, end);
				expect(() => wallet.decodePasskeyWalletSignerState(data)).toThrow();
			}
			const data = stateData(algorithm);
			for (const invalid of [
				data.slice(0, -1),
				concat(data, Uint8Array.of(0)),
				new Uint8Array(383),
			])
				expect(() => wallet.decodePasskeyWalletSignerState(invalid)).toThrow("size");
			for (const storage of [
				"",
				`${origins[0]}\n${origins[0]}`,
				"https://wallet.example/",
				"https://wallet.example\n",
				"https://*.example",
			]) {
				const invalid = data.slice();
				const encoded = new TextEncoder().encode(storage);
				invalid.fill(0, 90, 282);
				invalid.set(encoded, 90);
				new DataView(invalid.buffer).setUint16(88, encoded.length, true);
				expect(() => wallet.decodePasskeyWalletSignerState(invalid)).toThrow();
			}
			const padding = data.slice();
			padding[281] = 1;
			expect(() => wallet.decodePasskeyWalletSignerState(padding)).toThrow("origin storage");
			if (algorithm === PasskeyWalletAlgorithm.Es256) {
				const badKey = data.slice();
				badKey[384] = 4;
				expect(() => wallet.decodePasskeyWalletSignerState(badKey)).toThrow("SEC1");
				const badPadding = data.slice();
				badPadding[417] = 1;
				expect(() => wallet.decodePasskeyWalletSignerState(badPadding)).toThrow("key storage");
			}
		},
	);
});

describe("signer management and scoped execution", () => {
	it("prepares ML-DSA key storage directly without an authorization envelope", () => {
		const input = {
			...common,
			algorithm: PasskeyWalletAlgorithm.MlDsa44,
			publicKey: publicKey(PasskeyWalletAlgorithm.MlDsa44),
		};
		const action = wallet.encodePasskeyWalletPrepareSignerAction(input);
		const instruction = wallet.createPasskeyWalletInlinePrepareSignerInstruction(input);
		input.publicKey.fill(0);
		expect(action.length).toBe(1345);
		expect(instruction.data).toEqual(concat(Uint8Array.of(143), action));
		expect(instruction.accounts).toEqual([
			{ address: common.walletAddress, isWritable: true, isSigner: false },
			{ address: common.signerAddress, isWritable: true, isSigner: true },
		]);
		for (const algorithm of [PasskeyWalletAlgorithm.Es256, PasskeyWalletAlgorithm.Falcon512])
			expect(() =>
				wallet.createPasskeyWalletInlinePrepareSignerInstruction({
					...common,
					algorithm,
					publicKey: publicKey(algorithm),
				}),
			).toThrow("requires ML-DSA");
	});

	it("binds revoke and activate approvals to the selected record and operation", async () => {
		const action = wallet.encodePasskeyWalletRevokeSignerAction(common);
		expect(wallet.encodePasskeyWalletActivateSignerAction(common)).toEqual(action);
		expect(await wallet.createPasskeyWalletChallenge(authorization(13, action))).not.toEqual(
			await wallet.createPasskeyWalletChallenge(authorization(14, action)),
		);
		for (const [kind, build] of [
			[13, wallet.createPasskeyWalletInlineRevokeSignerInstruction],
			[14, wallet.createPasskeyWalletInlineActivateSignerInstruction],
		] as const) {
			const authorizationPayload = (await proof(kind, action)).payload;
			const instruction = build({ ...common, authorizationPayload });
			expect(instruction.data).toEqual(concat(Uint8Array.of(128 | kind), authorizationPayload));
			expect(instruction.accounts).toEqual([
				{ address: common.walletAddress, isWritable: true, isSigner: false },
				{ address: common.signerAddress, isWritable: true, isSigner: false },
			]);
			expect(() => build({ ...common, signerAddress: key(22), authorizationPayload })).toThrow(
				"does not match",
			);
			expect(() =>
				build({ ...common, signerAddress: common.walletAddress, authorizationPayload }),
			).toThrow("differ");
			for (const invalid of [action.slice(1), concat(action, Uint8Array.of(1)), new Uint8Array(32)])
				expect(() => wallet.encodePasskeyWalletChallenge(authorization(kind, invalid))).toThrow();
		}
	});

	it("closes inactive records with an optional scoped policy pointer", async () => {
		const action = wallet.encodePasskeyWalletCloseSignerAction(common);
		const authorizationPayload = (await proof(43, action)).payload;
		const input = { ...common, vaultAddress: key(9), authorizationPayload };
		const instruction = wallet.createPasskeyWalletInlineCloseSignerInstruction(input);
		expect(instruction.data).toEqual(concat(Uint8Array.of(171), authorizationPayload));
		expect(instruction.accounts).toEqual([
			{ address: common.walletAddress, isWritable: true, isSigner: false },
			{ address: common.signerAddress, isWritable: true, isSigner: false },
			{ address: new Uint8Array(32), isWritable: false, isSigner: false },
			{ address: key(9), isWritable: true, isSigner: false },
		]);
		expect(
			wallet.createPasskeyWalletInlineCloseSignerInstruction({ ...input, policyAddress: key(30) })
				.accounts[2]!.address,
		).toEqual(key(30));
		expect(() =>
			wallet.createPasskeyWalletInlineCloseSignerInstruction({
				...input,
				vaultAddress: common.signerAddress,
			}),
		).toThrow("differ");
		expect(() =>
			wallet.createPasskeyWalletInlineCloseSignerInstruction({ ...input, signerAddress: key(22) }),
		).toThrow("does not match");
		for (const invalid of [action.slice(1), concat(action, Uint8Array.of(1)), new Uint8Array(32)])
			expect(() => wallet.encodePasskeyWalletChallenge(authorization(43, invalid))).toThrow();
	});

	it("binds scoped challenges to the signer prefix, nonce, policy and exact action bytes", async () => {
		const action = wallet.encodePasskeyWalletScopedExecuteAction(execute);
		const input = authorization(16, action);
		const digest = await wallet.createPasskeyWalletChallenge(input);
		for (const changed of [
			{ ...input, signerAddress: key(24), action: concat(key(24), action.slice(32)) },
			{ ...input, nonce: 8n },
			{ ...input, domain: key(24) },
			{ ...input, programAddress: key(24) },
			{ ...input, walletAddress: key(24) },
			{ ...input, expiry: input.expiry + 1n },
			{ ...input, action: concat(action.slice(0, -1), Uint8Array.of(24)) },
		])
			expect(await wallet.createPasskeyWalletChallenge(changed)).not.toEqual(digest);
		const selfTarget = wallet.encodePasskeyWalletScopedExecuteAction({
			...execute,
			action: { ...cpi, targetProgram: common.programAddress },
		});
		expect(() => wallet.encodePasskeyWalletChallenge(authorization(16, selfTarget))).toThrow(
			"own CPI target",
		);
		const protectedAccount = wallet.encodePasskeyWalletScopedExecuteAction({
			...execute,
			action: {
				...cpi,
				accounts: [{ address: common.walletAddress, isSigner: false, isWritable: true }],
			},
		});
		expect(() => wallet.encodePasskeyWalletChallenge(authorization(16, protectedAccount))).toThrow(
			"wallet state",
		);
	});

	it.each(algorithms)(
		"preserves %s scoped single and batch proofs and account privileges",
		async (algorithm) => {
			const singleAction = wallet.encodePasskeyWalletScopedExecuteAction(execute);
			const singleProof = (await proof(16, singleAction, algorithm)).payload;
			const single = wallet.createPasskeyWalletInlineScopedExecuteInstruction({
				...execute,
				algorithm,
				authorizationPayload: singleProof,
			});
			const batchInput = {
				...execute,
				algorithm,
				action: { instructions: [cpi, { ...cpi, targetProgram: new Uint8Array(32) }] },
			};
			const batchAction = await wallet.encodePasskeyWalletScopedBatchExecuteAction(batchInput);
			const batchProof = (await proof(17, batchAction, algorithm)).payload;
			const batch = await wallet.createPasskeyWalletInlineScopedBatchExecuteInstruction({
				...batchInput,
				authorizationPayload: batchProof,
			});
			expect(single.data).toEqual(concat(Uint8Array.of(144), singleProof));
			expect(batch.data).toEqual(concat(Uint8Array.of(145), batchProof));
			const prefix = [
				common.walletAddress,
				common.signerAddress,
				execute.policyAddress,
				execute.controlAddress,
				execute.vaultAddress,
			];
			for (const instruction of [single, batch]) {
				expect(instruction.accounts.slice(0, 5).map((account) => account.address)).toEqual(prefix);
				expect(instruction.accounts[4]!.isWritable).toBe(true);
				expect(instruction.accounts.every((account) => !account.isSigner)).toBe(true);
				if (algorithm === PasskeyWalletAlgorithm.Es256)
					expect(instruction.accounts.at(-1)).toEqual({
						address: wallet.PASSKEY_WALLET_INSTRUCTIONS_SYSVAR,
						isWritable: false,
						isSigner: false,
					});
			}
			expect(single.accounts.slice(5, 7).map((account) => account.address)).toEqual([
				key(8),
				key(9),
			]);
			expect(() =>
				wallet.createPasskeyWalletInlineScopedExecuteInstruction({
					...execute,
					action: { ...cpi, data: Uint8Array.of(99) },
					authorizationPayload: singleProof,
				}),
			).toThrow("does not match");
			await expect(
				wallet.createPasskeyWalletInlineScopedBatchExecuteInstruction({
					...batchInput,
					action: { instructions: [{ ...cpi, data: Uint8Array.of(99) }] },
					authorizationPayload: batchProof,
				}),
			).rejects.toThrow("does not match");
		},
	);

	it("allows 1619 scoped action bytes while keeping the 1587-byte inner bound", async () => {
		const maxCpi = {
			targetProgram: key(8),
			accounts: Array.from({ length: 16 }, (_, index) => ({
				address: key(index + 30),
				isSigner: false,
				isWritable: true,
			})),
			data: new Uint8Array(1024),
		};
		const maxBatch = {
			instructions: [
				{ targetProgram: key(8), accounts: [], data: new Uint8Array(1024) },
				{ targetProgram: key(8), accounts: [], data: new Uint8Array(521) },
			],
		};
		const single = wallet.encodePasskeyWalletScopedExecuteAction({ ...execute, action: maxCpi });
		const batch = await wallet.encodePasskeyWalletScopedBatchExecuteAction({
			...execute,
			action: maxBatch,
		});
		for (const [kind, action] of [
			[16, single],
			[17, batch],
		] as const) {
			expect(action.length).toBe(1619);
			expect(() => wallet.encodePasskeyWalletChallenge(authorization(kind, action))).not.toThrow();
			expect(() =>
				wallet.encodePasskeyWalletChallenge(authorization(kind, concat(action, Uint8Array.of(0)))),
			).toThrow("1619");
			const payload = (await proof(kind, action)).payload;
			const instruction =
				kind === 16
					? wallet.createPasskeyWalletInlineScopedExecuteInstruction({
							...execute,
							action: maxCpi,
							authorizationPayload: payload,
						})
					: await wallet.createPasskeyWalletInlineScopedBatchExecuteInstruction({
							...execute,
							action: maxBatch,
							authorizationPayload: payload,
						});
			expect(instruction.data.slice(1)).toEqual(payload);
		}
	});

	it("rejects truncated, trailing, mismatched and oversized inline approvals", async () => {
		const action = wallet.encodePasskeyWalletScopedExecuteAction(execute);
		const payload = (await proof(16, action)).payload;
		const badAuthenticator = payload.slice();
		new DataView(badAuthenticator.buffer).setUint16(18 + action.length, 38, true);
		const badLength = payload.slice();
		new DataView(badLength.buffer).setUint16(16, 1620, true);
		for (const invalid of [
			payload.slice(0, -1),
			concat(payload, Uint8Array.of(0)),
			new Uint8Array(8193),
			badAuthenticator,
			badLength,
		])
			expect(() =>
				wallet.createPasskeyWalletInlineScopedExecuteInstruction({
					...execute,
					authorizationPayload: invalid,
				}),
			).toThrow();
		expect(() =>
			wallet.createPasskeyWalletInlineScopedExecuteInstruction({
				...execute,
				signerAddress: execute.vaultAddress,
				authorizationPayload: payload,
			}),
		).toThrow("differ");
		expect(() =>
			wallet.createPasskeyWalletInlineScopedExecuteInstruction({
				...execute,
				action: { ...cpi, accounts: [{ address: key(25), isSigner: true, isWritable: false }] },
				authorizationPayload: payload,
			}),
		).toThrow("Only the vault");
	});
});
