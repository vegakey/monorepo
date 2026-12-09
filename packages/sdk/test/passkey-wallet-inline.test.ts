// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	createPasskeyWalletChallenge,
	createPasskeyWalletInlineActivateInstruction,
	createPasskeyWalletInlineEs256InitializeInstruction,
	createPasskeyWalletInlineExecuteInstruction,
	createPasskeyWalletInlineMultiOriginInitializeInstruction,
	encodePasskeyWalletAuthorization,
	encodePasskeyWalletCpiAction,
	encodePasskeyWalletEs256Initialization,
	encodePasskeyWalletMultiOriginInitialization,
	withPasskeyWalletEs256InstructionsSysvar,
	PASSKEY_WALLET_INSTRUCTIONS_SYSVAR,
	type PasskeyWalletAuthorization,
} from "../src/passkey-wallet";
import { base64url } from "../src/passkey-wallet/bytes";

const key = (value: number) => new Uint8Array(32).fill(value);
const common = { programAddress: key(1), walletAddress: key(2) };
const origin = "https://wallet.example";
const policy = { domain: key(3), rpIdHash: key(4) };
async function proof(kind: PasskeyWalletAuthorization["kind"], action: Uint8Array) {
	const authorization = {
		...common,
		domain: policy.domain,
		nonce: 7n,
		expiry: 1800000000n,
		kind,
		action,
	};
	const authenticatorData = new Uint8Array(37);
	authenticatorData.set(policy.rpIdHash);
	authenticatorData[32] = 5;
	const assertion = {
		authenticatorData,
		clientDataJSON: new TextEncoder().encode(
			JSON.stringify({
				type: "webauthn.get",
				challenge: base64url(await createPasskeyWalletChallenge(authorization)),
				origin,
			}),
		),
		signature: new Uint8Array(2420).fill(9),
	};
	return encodePasskeyWalletAuthorization(authorization, assertion, { ...policy, origin });
}

describe("inline passkey wallet byte contract", () => {
	it("carries exact initialization bytes and only the writable wallet signer for tags 7 and 8", () => {
		const publicKey = new Uint8Array(1312).fill(7);
		const es256Key = new Uint8Array(33).fill(7);
		es256Key[0] = 2;
		const cases = [
			[
				7,
				createPasskeyWalletInlineMultiOriginInitializeInstruction,
				encodePasskeyWalletMultiOriginInitialization({
					...policy,
					origins: [origin, "https://app.example"],
					publicKey,
				}),
			],
			[
				8,
				createPasskeyWalletInlineEs256InitializeInstruction,
				encodePasskeyWalletEs256Initialization({
					...policy,
					origins: [origin],
					publicKey: es256Key,
				}),
			],
		] as const;
		for (const [tag, builder, initializationPayload] of cases) {
			const value = builder({ ...common, initializationPayload });
			expect(value.data[0]).toBe(0x80 | tag);
			expect(value.data.slice(1)).toEqual(initializationPayload);
			expect(value.accounts).toEqual([
				{ address: common.walletAddress, isWritable: true, isSigner: true },
			]);
			initializationPayload.fill(0);
			expect(value.data.slice(1).some(Boolean)).toBe(true);
		}
	});

	it("retains low-tag challenges and exact root proofs without a payload account", async () => {
		const action = {
			targetProgram: key(5),
			accounts: [
				{ address: key(6), isSigner: true, isWritable: true },
				{ address: key(7), isSigner: false, isWritable: true },
			],
			data: Uint8Array.of(8),
		};
		const executeProof = await proof(2, encodePasskeyWalletCpiAction(action));
		const execute = createPasskeyWalletInlineExecuteInstruction({
			...common,
			vaultAddress: key(6),
			action,
			authorizationPayload: executeProof,
		});
		expect(execute.data[0]).toBe(0x82);
		expect(execute.data.slice(1)).toEqual(executeProof);
		expect(execute.accounts.map((meta) => meta.address)).toEqual([
			key(2),
			key(6),
			key(5),
			key(6),
			key(7),
		]);
		expect(execute.accounts.every((meta) => !meta.isSigner)).toBe(true);
		for (const [kind, builder, actionBytes] of [
			[9, createPasskeyWalletInlineActivateInstruction, new Uint8Array(96).fill(1)],
		] as const) {
			const authorizationPayload = await proof(kind, actionBytes);
			const value = builder({ ...common, authorizationPayload });
			expect(value.data[0]).toBe(0x80 | kind);
			expect(value.data.slice(1)).toEqual(authorizationPayload);
			expect(value.accounts).toEqual([{ address: key(2), isWritable: true, isSigner: false }]);
			const es256 = withPasskeyWalletEs256InstructionsSysvar(value);
			expect(es256.accounts.at(-1)).toEqual({
				address: PASSKEY_WALLET_INSTRUCTIONS_SYSVAR,
				isWritable: false,
				isSigner: false,
			});
			expect(es256.data).toEqual(value.data);
		}
		expect(() =>
			createPasskeyWalletInlineExecuteInstruction({
				...common,
				vaultAddress: key(6),
				action: { ...action, data: Uint8Array.of(9) },
				authorizationPayload: executeProof,
			}),
		).toThrow("does not match");
	});

	it("rejects truncated, trailing and oversized authorization envelopes", async () => {
		const payload = await proof(9, new Uint8Array(96).fill(1));
		for (const authorizationPayload of [
			payload.slice(0, -1),
			new Uint8Array([...payload, 0]),
			new Uint8Array(8193),
		]) {
			expect(() =>
				createPasskeyWalletInlineActivateInstruction({ ...common, authorizationPayload }),
			).toThrow();
		}
		const invalid = payload.slice();
		new DataView(invalid.buffer).setUint16(18 + 96, 38, true);
		expect(() =>
			createPasskeyWalletInlineActivateInstruction({ ...common, authorizationPayload: invalid }),
		).toThrow("authenticator length");
	});
});
