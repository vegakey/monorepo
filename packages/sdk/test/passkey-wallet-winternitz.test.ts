// @vitest-environment node
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Connection } from "@solana/web3.js";
import * as wallet from "../src/passkey-wallet";
import { createPasskeyWalletClient } from "../src/passkey-wallet-client";

const key = (value: number, size = 32) => new Uint8Array(size).fill(value);
const text = (value: string) => new TextEncoder().encode(value);
const initial = key(7, 41);
const current = key(8, 41);
const adapter = wallet.getPasskeyWalletAlgorithmAdapter(wallet.PasskeyWalletAlgorithm.Winternitz);
const origin = "https://wallet.example";
function record() {
	const data = new Uint8Array(466);
	data.set(text("VGSIG001"));
	data[10] = 1;
	data[11] = 1;
	data[12] = 3;
	data.set(key(1), 24);
	data.set(key(2), 56);
	new DataView(data.buffer).setUint16(88, origin.length, true);
	data.set(text(origin), 90);
	data.set(key(3), 288);
	data.set(key(4), 320);
	data.set(initial, 384);
	data.set(current, 425);
	return data;
}
afterEach(() => vi.restoreAllMocks());
describe("Winternitz delegate wire", () => {
	it("decodes rotated state while preserving immutable enrollment identity", () => {
		const data = record();
		const decoded = wallet.decodePasskeyWalletSignerState(data);
		expect(decoded.publicKey).toEqual(initial);
		expect(decoded.keyIdentity).toEqual(initial);
		expect(decoded.currentPublicKey).toEqual(current);
		expect(decoded.publicKeyHash).toBeNull();
		expect(wallet.validatePasskeyWalletSignerPublicKey(decoded, initial)).toEqual(initial);
		expect(() => wallet.validatePasskeyWalletSignerPublicKey(decoded, current)).toThrow(
			"immutable identity",
		);
		data.fill(0);
		expect(decoded.currentPublicKey).toEqual(current);
		for (const offset of [384, 425]) {
			const invalid = record();
			invalid.fill(0, offset, offset + 41);
			expect(() => wallet.decodePasskeyWalletSignerState(invalid)).toThrow("nonzero");
		}
		for (const size of [465, 467])
			expect(() => wallet.decodePasskeyWalletSignerState(new Uint8Array(size))).toThrow();
	});
	it("rejects root construction, decoding and native browser use", async () => {
		expect(adapter).toMatchObject({
			id: 3,
			initializationTag: null,
			delegateOnly: true,
			accountSize: 466,
		});
		const initialization = {
			publicKey: initial,
			domain: key(1),
			rpIdHash: key(2),
			origins: [origin],
		};
		expect(() => adapter.encodeInitialization(initialization)).toThrow("delegate-only");
		const instruction = {
			programAddress: key(1),
			walletAddress: key(2),
			payloadAddress: key(3),
			initializationPayload: key(4),
		};
		expect(() => adapter.createInlineInitializeInstruction(instruction)).toThrow("delegate-only");
		const data = record();
		data.set(text("VGWAL001"));
		expect(() => wallet.decodePasskeyWalletState(data)).toThrow("delegate-only");
		await expect(
			wallet.createPasskeyWalletActivationPolicyCommitment({
				...initialization,
				algorithm: adapter.algorithm,
				rootIdentity: initial,
			}),
		).rejects.toThrow("delegate-only");
		await expect(
			wallet.requestPasskeyWalletAssertion({
				algorithm: adapter.algorithm,
				challenge: key(1),
				rpId: "wallet.example",
			}),
		).rejects.toThrow("browser assertions are unsupported");
		const network = vi.spyOn(Connection.prototype, "getAccountInfo");
		const sign = vi.fn();
		await expect(
			createPasskeyWalletClient({ algorithm: adapter.algorithm, signAssertion: sign } as never),
		).rejects.toThrow("delegate-only");
		expect(network).not.toHaveBeenCalled();
		expect(sign).not.toHaveBeenCalled();
	});
	it("commits next key into the domain-separated digest and bounds the proof exactly", () => {
		const message = key(11, 69);
		const expected = new Uint8Array(
			createHash("sha256")
				.update(Buffer.concat([text("vegakey-winternitz-delegate-v1"), message, current]))
				.digest(),
		);
		expect(wallet.createPasskeyWalletWinternitzDigest(message, current)).toEqual(expected);
		expect(wallet.createPasskeyWalletWinternitzDigest(message, initial)).not.toEqual(expected);
		const proof = wallet.encodePasskeyWalletWinternitzSignature({
			nextPublicKey: current,
			signature: key(12, 849),
		});
		expect(proof).toHaveLength(890);
		expect(proof.slice(0, 41)).toEqual(current);
		expect(() => wallet.validatePasskeyWalletWireSignature(proof)).not.toThrow();
		for (const size of [0, 848, 850])
			expect(() =>
				wallet.encodePasskeyWalletWinternitzSignature({
					nextPublicKey: current,
					signature: key(12, size),
				}),
			).toThrow();
		for (const size of [889, 891])
			expect(() => adapter.validateWireSignature(key(12, size))).toThrow();
		expect(() => adapter.validateWireSignature(new Uint8Array(890))).toThrow("nonzero");
		expect(() => wallet.createPasskeyWalletWinternitzDigest(key(1, 68), current)).toThrow();
		expect(() => wallet.createPasskeyWalletWinternitzDigest(message, new Uint8Array(41))).toThrow();
		for (const other of [
			wallet.PasskeyWalletAlgorithm.MlDsa44,
			wallet.PasskeyWalletAlgorithm.Es256,
			wallet.PasskeyWalletAlgorithm.Falcon512,
		])
			expect(() =>
				wallet.getPasskeyWalletAlgorithmAdapter(other).validateWireSignature(proof),
			).toThrow();
	});
	it("encodes enrollment marker 3 and the common assertion envelope for delegate kinds only", async () => {
		const scopedEnrollment = wallet.encodePasskeyWalletEnrollScopedSignerAction({
			signerAddress: key(3),
			grantId: 1n,
			algorithm: adapter.algorithm,
			publicKey: initial,
			policy: wallet.permissions.fullExecution({ validUntil: 1800000000n }),
		});
		expect(scopedEnrollment[40]).toBe(3);
		expect(() => wallet.validatePasskeyWalletAction(18, scopedEnrollment)).not.toThrow();
		const input: wallet.PasskeyWalletAuthorization = {
			programAddress: key(1),
			walletAddress: key(2),
			domain: key(3),
			nonce: 1n,
			expiry: 1800000000n,
			kind: 14,
			action: key(4),
		};
		const assertion = {
			authenticatorData: Uint8Array.of(...key(2), 5, 0, 0, 0, 0),
			clientDataJSON: text(
				JSON.stringify({
					type: "webauthn.get",
					origin,
					challenge: Buffer.from(await wallet.createPasskeyWalletChallenge(input)).toString(
						"base64url",
					),
				}),
			),
			signature: wallet.encodePasskeyWalletWinternitzSignature({
				nextPublicKey: current,
				signature: key(12, 849),
			}),
		};
		const payload = await adapter.encodeAuthorization(input, assertion, {
			rpIdHash: key(2),
			origin,
		});
		expect(payload.slice(-890)).toEqual(assertion.signature);
		expect(() =>
			wallet.createPasskeyWalletInlineActivateSignerInstruction({
				programAddress: key(1),
				walletAddress: key(2),
				signerAddress: key(4),
				authorizationPayload: payload,
			}),
		).not.toThrow();
		const execute = {
			programAddress: key(1),
			walletAddress: key(2),
			signerAddress: key(3),
			vaultAddress: key(5),
			policyAddress: key(7),
			controlAddress: key(8),
			algorithm: adapter.algorithm,
			action: { targetProgram: key(6), accounts: [], data: new Uint8Array() },
		};
		for (const batch of [false, true]) {
			const action = batch
				? await wallet.encodePasskeyWalletScopedBatchExecuteAction({
						signerAddress: key(3),
						action: { instructions: [execute.action] },
					})
				: wallet.encodePasskeyWalletScopedExecuteAction({
						signerAddress: key(3),
						action: execute.action,
					});
			const auth = { ...input, kind: (batch ? 17 : 16) as 16 | 17, action };
			const proof = await adapter.encodeAuthorization(
				auth,
				{
					...assertion,
					clientDataJSON: text(
						JSON.stringify({
							type: "webauthn.get",
							origin,
							challenge: Buffer.from(await wallet.createPasskeyWalletChallenge(auth)).toString(
								"base64url",
							),
						}),
					),
				},
				{ rpIdHash: key(2), origin },
			);
			const instruction = batch
				? await wallet.createPasskeyWalletInlineScopedBatchExecuteInstruction({
						...execute,
						action: { instructions: [execute.action] },
						authorizationPayload: proof,
					})
				: wallet.createPasskeyWalletInlineScopedExecuteInstruction({
						...execute,
						authorizationPayload: proof,
					});
			expect(
				instruction.accounts.find((account) =>
					Buffer.from(account.address).equals(Buffer.from(key(3))),
				)?.isWritable,
			).toBe(true);
		}
		await expect(
			adapter.encodeAuthorization({ ...input, kind: 13, action: key(4) }, assertion, {
				rpIdHash: key(2),
				origin,
			}),
		).rejects.toThrow("delegate activation and execution only");
	});
});
