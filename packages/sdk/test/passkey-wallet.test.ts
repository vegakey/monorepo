// @vitest-environment node
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import nodeFixture from "./fixtures/passkey-wallet.json";
import * as walletApi from "../src/passkey-wallet";
import {
	createPasskeyWalletChallenge,
	createPasskeyWalletInlineExecuteInstruction,
	createPasskeyWalletInlineMultiOriginInitializeInstruction,
	decodePasskeyWalletState,
	encodePasskeyWalletAssertionMessage,
	encodePasskeyWalletAuthorization,
	encodePasskeyWalletChallenge,
	encodePasskeyWalletCpiAction,
	encodePasskeyWalletMultiOriginInitialization,
	getPasskeyWalletVaultSeeds,
	requestPasskeyWalletAssertion,
	type PasskeyWalletAuthorization,
} from "../src/passkey-wallet";

const key = (n: number) => new Uint8Array(32).fill(n);
const hex = (value: Uint8Array) => Buffer.from(value).toString("hex");
const fromHex = (value: string) => new Uint8Array(Buffer.from(value, "hex"));
const origin = "https://wallet.example";
const policy = () => ({ origin, rpIdHash: key(9) });
function fixture(): PasskeyWalletAuthorization {
	return {
		programAddress: key(1),
		walletAddress: key(2),
		domain: key(3),
		nonce: 0x0102030405060708n,
		expiry: 1700000000n,
		kind: 2,
		action: encodePasskeyWalletCpiAction({
			targetProgram: key(4),
			accounts: [
				{ address: key(5), isSigner: true, isWritable: true },
				{ address: key(6), isSigner: false, isWritable: true },
			],
			data: Uint8Array.of(7, 8, 9),
		}),
	};
}
async function assertion(input: PasskeyWalletAuthorization) {
	const challenge = Buffer.from(await createPasskeyWalletChallenge(input)).toString("base64url");
	const authenticatorData = new Uint8Array(37);
	authenticatorData.set(key(9));
	authenticatorData[32] = 5;
	const clientDataJSON = new TextEncoder().encode(
		JSON.stringify({ type: "webauthn.get", challenge, origin, crossOrigin: false }),
	);
	return { authenticatorData, clientDataJSON, signature: new Uint8Array(2420) };
}

describe("passkey wallet v1 byte contract", () => {
	it("exports only inline root transport and origin-list initialization", () => {
		for (const name of [
			"PASSKEY_WALLET_PAYLOAD_ACCOUNT_SIZE",
			"encodePasskeyWalletInitialization",
			"createPasskeyWalletInlineInitializeInstruction",
			"createPasskeyWalletInitializeInstruction",
			"createPasskeyWalletMultiOriginInitializeInstruction",
			"createPasskeyWalletEs256InitializeInstruction",
			"createPasskeyWalletFalconInitializeInstruction",
			"createPasskeyWalletExecuteInstruction",
			"createPasskeyWalletUploadInstruction",
			"createPasskeyWalletClosePayloadInstruction",
			"encodePasskeyWalletGrantAction",
			"createPasskeyWalletGrantInstruction",
			"createPasskeyWalletInlineGrantInstruction",
			"createPasskeyWalletRevokeInstruction",
			"createPasskeyWalletInlineRevokeInstruction",
			"createPasskeyWalletSessionTransferInstruction",
		])
			expect(walletApi).not.toHaveProperty(name);
	});

	it.each([
		[13, key(4)],
		[19, Uint8Array.of(1, ...key(4))],
		[21, Uint8Array.of(1, 0, 0, 0, 0, 0, 0, 0)],
	] as const)(
		"domain-separates revocation kind %i from pre-upgrade approvals",
		async (kind, action) => {
			const input = { ...fixture(), kind, action };
			const suffix = Buffer.concat([
				Buffer.from(input.programAddress),
				Buffer.from(input.walletAddress),
				Buffer.from(input.domain),
				Buffer.from("0807060504030201", "hex"),
				Buffer.from("00f1536500000000", "hex"),
				Buffer.from([kind, action.length, 0]),
				Buffer.from(action),
			]);
			const expected = Buffer.concat([Buffer.from("vegakey-passkey-wallet-revocation-v1"), suffix]);
			expect(Buffer.from(encodePasskeyWalletChallenge(input))).toEqual(expected);
			const challenge = Buffer.from(await createPasskeyWalletChallenge(input));
			expect(challenge).toEqual(createHash("sha256").update(expected).digest());
			expect(challenge).not.toEqual(
				createHash("sha256")
					.update(Buffer.concat([Buffer.from("vegakey-passkey-wallet-v1"), suffix]))
					.digest(),
			);
		},
	);
	it("reconstructs the Node ML-DSA fixture initialization, action, challenge and authorization payload", async () => {
		// This synthetic credential is also consumed by the program VM test. Its
		// standard Node ML-DSA signature is preserved rather than regenerated here.
		const programAddress = fromHex(nodeFixture.program);
		const walletAddress = fromHex(nodeFixture.wallet);
		const domain = fromHex(nodeFixture.domain);
		const rpIdHash = fromHex(nodeFixture.rpIdHash);
		expect(createHash("sha256").update(nodeFixture.rpId).digest("hex")).toBe(nodeFixture.rpIdHash);
		const initializationPayload = encodePasskeyWalletMultiOriginInitialization({
			domain,
			rpIdHash,
			origins: [nodeFixture.origin],
			publicKey: fromHex(nodeFixture.publicKey),
		});
		expect(hex(initializationPayload)).toBe(nodeFixture.initialization);
		expect(createHash("sha256").update(initializationPayload).digest("hex")).toBe(
			nodeFixture.initializationHash,
		);
		const initialize = await createPasskeyWalletInlineMultiOriginInitializeInstruction({
			programAddress,
			walletAddress,
			initializationPayload,
		});
		expect(hex(initialize.data)).toBe("87" + nodeFixture.initialization);
		const transferData = new Uint8Array(12);
		const transferView = new DataView(transferData.buffer);
		transferView.setUint32(0, 2, true);
		transferView.setBigUint64(4, BigInt(nodeFixture.amount), true);
		const action = encodePasskeyWalletCpiAction({
			targetProgram: new Uint8Array(32),
			accounts: [
				{ address: fromHex(nodeFixture.vault), isSigner: true, isWritable: true },
				{ address: fromHex(nodeFixture.recipient), isSigner: false, isWritable: true },
			],
			data: transferData,
		});
		expect(hex(action)).toBe(nodeFixture.action);
		const authorization: PasskeyWalletAuthorization = {
			programAddress,
			walletAddress,
			domain,
			nonce: BigInt(nodeFixture.nonce),
			expiry: BigInt(nodeFixture.expiry),
			kind: 2,
			action,
		};
		expect(hex(await createPasskeyWalletChallenge(authorization))).toBe(nodeFixture.challenge);
		const proof = {
			authenticatorData: fromHex(nodeFixture.authenticatorData),
			clientDataJSON: fromHex(nodeFixture.clientDataJSON),
			signature: fromHex(nodeFixture.signature),
		};
		const payload = await encodePasskeyWalletAuthorization(authorization, proof, {
			rpIdHash,
			origin: nodeFixture.origin,
		});
		expect(hex(payload)).toBe(nodeFixture.payload);
		expect(payload.length).toBe(2732);
		expect(initializationPayload.length).toBe(1405);
		const message = await encodePasskeyWalletAssertionMessage(proof);
		expect(hex(message)).toBe(
			nodeFixture.authenticatorData +
				createHash("sha256").update(proof.clientDataJSON).digest("hex"),
		);
	});

	it("matches the shared Rust challenge fixture and an independent Node SHA-256", async () => {
		// Same vector is asserted in the program's Rust tests. Fixed bytes catch domain,
		// account ordering, flags, length framing and integer endianness changes.
		const expected = "ddf00e3ae9aa5b5f62665f3b5a834c7df73d8c9b93db3de90c004ce13d112ae1";
		expect(hex(await createPasskeyWalletChallenge(fixture()))).toBe(expected);
		expect(createHash("sha256").update(encodePasskeyWalletChallenge(fixture())).digest("hex")).toBe(
			expected,
		);
		const preimage = encodePasskeyWalletChallenge(fixture());
		expect(preimage.length).toBe(244);
		expect(hex(preimage.slice(121, 140))).toBe("080706050403020100f1536500000000026800");
	});
	it("binds every CPI account flag, address and data byte", async () => {
		const input = fixture();
		const baseline = hex(await createPasskeyWalletChallenge(input));
		for (const offset of [0, 33, 65, 66, 98, 103]) {
			const action = new Uint8Array(input.action);
			action[offset] = action[offset]! ^ 1;
			expect(hex(await createPasskeyWalletChallenge({ ...input, action }))).not.toBe(baseline);
		}
		expect(hex(await createPasskeyWalletChallenge({ ...input, nonce: input.nonce + 1n }))).not.toBe(
			baseline,
		);
		expect(hex(await createPasskeyWalletChallenge({ ...input, walletAddress: key(8) }))).not.toBe(
			baseline,
		);
	});
	it("snapshots address and action storage before awaiting WebCrypto", async () => {
		const input = fixture();
		const pending = createPasskeyWalletChallenge(input);
		input.action.fill(0);
		input.domain.fill(0);
		input.walletAddress.fill(0);
		input.programAddress.fill(0);
		expect(hex(await pending)).toBe(
			"ddf00e3ae9aa5b5f62665f3b5a834c7df73d8c9b93db3de90c004ce13d112ae1",
		);
	});
	it("encodes initialization and vault seeds without deriving an address", () => {
		const payload = encodePasskeyWalletMultiOriginInitialization({
			domain: key(1),
			rpIdHash: key(2),
			origins: [origin],
			publicKey: new Uint8Array(1312),
		});
		expect(payload.length).toBe(66 + origin.length + 1312);
		expect(payload[64]).toBe(origin.length);
		expect(payload[65]).toBe(0);
		const seeds = getPasskeyWalletVaultSeeds(key(3));
		expect(new TextDecoder().decode(seeds[0])).toBe("vegakey-vault-v1");
		expect(seeds[1]).toEqual(key(3));
		for (const invalid of [
			"https://wallet.example/",
			"https://wallet.example/path",
			"http://wallet.example",
			"https://user@wallet.example",
			"https://wallet.example:443",
			"https://wállët.example",
		]) {
			expect(() =>
				encodePasskeyWalletMultiOriginInitialization({
					domain: key(1),
					rpIdHash: key(2),
					origins: [invalid],
					publicKey: new Uint8Array(1312),
				}),
			).toThrow();
		}
	});
	it("keeps ordered inline execute accounts and binds the exact proof action", async () => {
		const input = fixture();
		const action = {
			targetProgram: key(4),
			accounts: [
				{ address: key(5), isSigner: true, isWritable: true },
				{ address: key(6), isSigner: false, isWritable: true },
			],
			data: Uint8Array.of(7, 8, 9),
		};
		const authorizationPayload = await encodePasskeyWalletAuthorization(
			input,
			await assertion(input),
			policy(),
		);
		const common = {
			programAddress: key(1),
			walletAddress: key(2),
			vaultAddress: key(5),
			authorizationPayload,
		};
		const ix = createPasskeyWalletInlineExecuteInstruction({ ...common, action });
		expect(ix.data).toEqual(new Uint8Array([130, ...authorizationPayload]));
		expect(ix.accounts.map((a) => a.address[0])).toEqual([2, 5, 4, 5, 6]);
		expect(ix.accounts.every((a) => !a.isSigner)).toBe(true);
		expect(ix.accounts[1]!.isWritable).toBe(true);
		expect(() =>
			createPasskeyWalletInlineExecuteInstruction({
				...common,
				action: { ...action, data: Uint8Array.of(8) },
			}),
		).toThrow();
		expect(() =>
			createPasskeyWalletInlineExecuteInstruction({
				...common,
				action: { ...action, accounts: [{ address: key(7), isSigner: true, isWritable: false }] },
			}),
		).toThrow(/Only the vault/);
	});

	it("copies inline initialization bytes and accounts", () => {
		const input = {
			programAddress: key(1),
			walletAddress: key(2),
			initializationPayload: encodePasskeyWalletMultiOriginInitialization({
				domain: key(1),
				rpIdHash: key(2),
				origins: [origin],
				publicKey: new Uint8Array(1312),
			}),
		};
		const expected = input.initializationPayload.slice();
		const ix = createPasskeyWalletInlineMultiOriginInitializeInstruction(input);
		input.initializationPayload.fill(0);
		input.programAddress.fill(0);
		input.walletAddress.fill(0);
		expect(ix.data).toEqual(new Uint8Array([135, ...expected]));
		expect(ix.programAddress).toEqual(key(1));
		expect(ix.accounts).toEqual([{ address: key(2), isWritable: true, isSigner: true }]);
	});
	it("rejects malformed widths, duplicate keys, hidden action suffixes and wallet CPI access", () => {
		const input = fixture();
		for (const nonce of [-1n, 1n << 64n])
			expect(() => encodePasskeyWalletChallenge({ ...input, nonce })).toThrow();
		for (const expiry of [-(1n << 63n) - 1n, 1n << 63n])
			expect(() => encodePasskeyWalletChallenge({ ...input, expiry })).toThrow();
		expect(() => encodePasskeyWalletChallenge({ ...input, domain: new Uint8Array(32) })).toThrow();
		expect(() => encodePasskeyWalletChallenge({ ...input, programAddress: key(4) })).toThrow();
		expect(() => encodePasskeyWalletChallenge({ ...input, walletAddress: key(5) })).toThrow();
		expect(() =>
			encodePasskeyWalletChallenge({ ...input, action: Uint8Array.from([...input.action, 0]) }),
		).toThrow();
		const bad = new Uint8Array(input.action);
		bad[65] = 4;
		expect(() => encodePasskeyWalletChallenge({ ...input, action: bad })).toThrow();
		expect(() =>
			encodePasskeyWalletCpiAction({
				targetProgram: key(4),
				accounts: [
					{ address: key(5), isSigner: false, isWritable: false },
					{ address: key(5), isSigner: false, isWritable: false },
				],
				data: new Uint8Array(),
			}),
		).toThrow();
		expect(() =>
			encodePasskeyWalletMultiOriginInitialization({
				domain: key(1),
				rpIdHash: key(2),
				origins: [origin],
				publicKey: new Uint8Array(1311),
			}),
		).toThrow();
	});
	it("binds assertion JSON to the exact challenge, origin, RP hash and UV", async () => {
		const input = fixture();
		const proof = await assertion(input);
		const payload = await encodePasskeyWalletAuthorization(input, proof, policy());
		expect(new DataView(payload.buffer).getBigUint64(0, true)).toBe(input.nonce);
		expect(payload.slice(-2420)).toEqual(proof.signature);
		await expect(
			encodePasskeyWalletAuthorization({ ...input, nonce: input.nonce + 1n }, proof, policy()),
		).rejects.toThrow();
		await expect(
			encodePasskeyWalletAuthorization(input, proof, {
				...policy(),
				origin: "https://other.example",
			}),
		).rejects.toThrow();
		await expect(
			encodePasskeyWalletAuthorization(input, proof, { ...policy(), rpIdHash: key(8) }),
		).rejects.toThrow();
		const noUv = new Uint8Array(proof.authenticatorData);
		noUv[32] = 1;
		await expect(
			encodePasskeyWalletAuthorization(input, { ...proof, authenticatorData: noUv }, policy()),
		).rejects.toThrow();
		for (const json of [
			new TextDecoder()
				.decode(proof.clientDataJSON)
				.replace('"crossOrigin":false', '"crossOrigin":true'),
			new TextDecoder()
				.decode(proof.clientDataJSON)
				.replace('"type":', '"type":"webauthn.get","type":'),
			new TextDecoder()
				.decode(proof.clientDataJSON)
				.replace('"crossOrigin":false', '"topOrigin":false'),
		]) {
			await expect(
				encodePasskeyWalletAuthorization(
					input,
					{ ...proof, clientDataJSON: new TextEncoder().encode(json) },
					policy(),
				),
			).rejects.toThrow();
		}
	});

	it("enforces the exact37-byte authenticator profile and backup flag consistency", async () => {
		const input = fixture();
		const proof = await assertion(input);
		for (const flags of [0, 1, 4, 7, 0x25, 0x45, 0x85, 0x15]) {
			const auth = new Uint8Array(proof.authenticatorData);
			auth[32] = flags;
			await expect(
				encodePasskeyWalletAuthorization(input, { ...proof, authenticatorData: auth }, policy()),
			).rejects.toThrow();
			await expect(
				encodePasskeyWalletAssertionMessage({ ...proof, authenticatorData: auth }),
			).rejects.toThrow();
		}
		for (const length of [0, 36, 38, 256]) {
			const auth = new Uint8Array(length);
			auth.set(proof.authenticatorData.slice(0, length));
			await expect(
				encodePasskeyWalletAuthorization(input, { ...proof, authenticatorData: auth }, policy()),
			).rejects.toThrow();
		}
		for (const flags of [5, 13, 29]) {
			const auth = new Uint8Array(proof.authenticatorData);
			auth[32] = flags;
			await expect(
				encodePasskeyWalletAuthorization(input, { ...proof, authenticatorData: auth }, policy()),
			).resolves.toBeInstanceOf(Uint8Array);
		}
	});
	it("snapshots the assertion, policy and action across async challenge verification", async () => {
		const input = fixture();
		const proof = await assertion(input);
		const rules = policy();
		const expected = await encodePasskeyWalletAuthorization(input, proof, rules);
		const pending = encodePasskeyWalletAuthorization(input, proof, rules);
		input.action.fill(0);
		proof.authenticatorData.fill(0);
		proof.clientDataJSON.fill(0);
		proof.signature.fill(9);
		rules.rpIdHash.fill(0);
		expect(await pending).toEqual(expected);
	});
	it("uses original JSON bytes in the ML-DSA message", async () => {
		const proof = await assertion(fixture());
		const pending = encodePasskeyWalletAssertionMessage(proof);
		const expectedHash = createHash("sha256").update(proof.clientDataJSON).digest();
		proof.clientDataJSON.fill(0);
		const message = await pending;
		expect(message.slice(0, 37)).toEqual(proof.authenticatorData);
		expect(message.slice(37)).toEqual(new Uint8Array(expectedHash));
	});
	it("decodes exact wallet state offsets and returns independent prepared key bytes", () => {
		const data = new Uint8Array(20928);
		data.set(new TextEncoder().encode("VGWAL001"));
		data[9] = 254;
		data[11] = 1;
		const view = new DataView(data.buffer);
		view.setBigUint64(16, 0xffffffffffffffffn, true);
		data.set(key(1), 24);
		data.set(key(2), 56);
		view.setUint16(88, origin.length, true);
		data.set(new TextEncoder().encode(origin), 90);
		view.setBigUint64(368, 42n, true);
		data[384] = 42;
		const state = decodePasskeyWalletState(data);
		data[384] = 0;
		expect(state.vaultBump).toBe(254);
		expect(state.nonce).toBe(0xffffffffffffffffn);
		expect(state.ownerSequence).toBe(42n);
		expect(state.preparedVerifyingKey.length).toBe(20544);
		expect(state.preparedVerifyingKey[0]).toBe(42);
		expect(() => decodePasskeyWalletState(data.slice(1))).toThrow();
		data[11] = 2;
		expect(() => decodePasskeyWalletState(data)).toThrow();
	});

	it("commits and decodes an immutable list of exact origins with canonical inline tag 135", async () => {
		const origins = [origin, "https://account.example"];
		const init = encodePasskeyWalletMultiOriginInitialization({
			domain: key(1),
			rpIdHash: key(2),
			origins,
			publicKey: new Uint8Array(1312),
		});
		const encoded = new TextEncoder().encode(origins.join("\n"));
		expect(init.slice(66, 66 + encoded.length)).toEqual(encoded);
		const instruction = await createPasskeyWalletInlineMultiOriginInitializeInstruction({
			programAddress: key(3),
			walletAddress: key(4),
			initializationPayload: init,
		});
		expect(instruction.data[0]).toBe(135);
		expect(instruction.data.slice(1)).toEqual(init);
		const data = new Uint8Array(20928);
		data.set(new TextEncoder().encode("VGWAL001"));
		data[11] = 1;
		data.set(init.slice(0, 64), 24);
		new DataView(data.buffer).setUint16(88, encoded.length, true);
		data.set(encoded, 90);
		const state = decodePasskeyWalletState(data);
		expect(state.origins).toEqual(origins);
		expect(state.origin).toBe(origin);
		data[11] = 0;
		expect(() => decodePasskeyWalletState(data)).toThrow();
		for (const invalid of [
			[],
			[origin, origin],
			[origin, "https://account.example/"],
			[origin, "http://account.example"],
			Array.from({ length: 9 }, (_, n) => `https://${n}.example`),
		]) {
			expect(() =>
				encodePasskeyWalletMultiOriginInitialization({
					domain: key(1),
					rpIdHash: key(2),
					origins: invalid,
					publicKey: new Uint8Array(1312),
				}),
			).toThrow();
		}
	});

	it("requests a snapshotted challenge with required user verification", async () => {
		const authData = new Uint8Array(37);
		authData[32] = 5;
		const get = vi.fn(async (_options: CredentialRequestOptions) => ({
			type: "public-key",
			rawId: Uint8Array.of(2, 3).buffer,
			response: {
				authenticatorData: authData.buffer,
				clientDataJSON: new ArrayBuffer(2),
				signature: new ArrayBuffer(2420),
			},
		}));
		vi.stubGlobal("navigator", { credentials: { get } });
		try {
			const challenge = key(1);
			const credentialId = Uint8Array.of(2, 3);
			const pending = requestPasskeyWalletAssertion({
				challenge,
				rpId: "wallet.example",
				credentialId,
			});
			challenge.fill(9);
			credentialId.fill(9);
			const proof = await pending;
			const options = get.mock.calls[0]![0] as CredentialRequestOptions;
			expect(new Uint8Array(options.publicKey!.challenge as ArrayBuffer)).toEqual(key(1));
			expect(options.publicKey!.userVerification).toBe("required");
			expect(options.publicKey!.allowCredentials![0]!.id).toEqual(Uint8Array.of(2, 3));
			expect(proof.signature.length).toBe(2420);
			await expect(
				requestPasskeyWalletAssertion({
					challenge: key(1),
					rpId: "wallet.example",
					credentialId: Uint8Array.of(4),
				}),
			).rejects.toThrow(/credential ID/);
		} finally {
			vi.unstubAllGlobals();
		}
	});
	it("bundles for browsers with no runtime dependency and removes unused builders", async () => {
		const require = createRequire(import.meta.url);
		const buildRequire = createRequire(require.resolve("tsup"));
		const { buildSync } = buildRequire("esbuild");
		const result = buildSync({
			stdin: {
				contents:
					'export { getPasskeyWalletVaultSeeds } from "./packages/sdk/src/passkey-wallet.ts"',
				resolveDir: process.cwd(),
			},
			bundle: true,
			platform: "browser",
			format: "esm",
			treeShaking: true,
			write: false,
			metafile: true,
		});
		const outputs = Object.values(result.metafile.outputs) as {
			inputs: Record<string, { bytesInOutput: number }>;
		}[];
		expect(
			outputs
				.flatMap((output) => Object.entries(output.inputs))
				.filter(([path]) => path.includes("node_modules"))
				.every(([, input]) => input.bytesInOutput === 0),
		).toBe(true);
		expect(result.outputFiles[0].text).not.toMatch(
			/createPasskeyWalletChallenge|navigator|subtle|solana|noble|react|node:crypto/,
		);
	});
});
