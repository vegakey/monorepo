import { PasskeyWalletAlgorithm } from "../src/passkey-wallet";
// @vitest-environment node
import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createPasskeyWalletChallenge,
	createPasskeyWalletInlineEs256InitializeInstruction,
	createPasskeyWalletEs256VerifyInstruction,
	createPasskeyWalletInlineRevokeSignerInstruction,
	decodePasskeyWalletState,
	encodePasskeyWalletAuthorization,
	encodePasskeyWalletEs256Authorization,
	encodePasskeyWalletEs256Initialization,
	normalizePasskeyWalletEs256Signature,
	PASSKEY_WALLET_INSTRUCTIONS_SYSVAR,
	PASSKEY_WALLET_SECP256R1_PROGRAM,
	requestPasskeyWalletAssertion,
	withPasskeyWalletEs256InstructionsSysvar,
	type PasskeyWalletAuthorization,
} from "../src/passkey-wallet";

const key = (value: number) => new Uint8Array(32).fill(value);
const origin = "https://wallet.example";
const rpIdHash = new Uint8Array(createHash("sha256").update("wallet.example").digest());
const order = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const jwk = pair.publicKey.export({ format: "jwk" });
const publicKey = new Uint8Array([
	2 | (Buffer.from(jwk.y!, "base64url")[31]! & 1),
	...Buffer.from(jwk.x!, "base64url"),
]);
const authorization = (): PasskeyWalletAuthorization => ({
	programAddress: key(1),
	walletAddress: key(2),
	domain: key(3),
	nonce: 0x0807060504030201n,
	expiry: 1800000300n,
	kind: 13,
	action: key(4),
});
function derInteger(value: bigint): Buffer {
	let hex = value.toString(16);
	if (hex.length % 2) hex = `0${hex}`;
	let out = Buffer.from(hex, "hex");
	if (out[0]! & 128) out = Buffer.concat([Buffer.from([0]), out]);
	return Buffer.concat([Buffer.from([2, out.length]), out]);
}
function der(r: bigint, s: bigint): Uint8Array {
	const contents = Buffer.concat([derInteger(r), derInteger(s)]);
	return new Uint8Array(Buffer.concat([Buffer.from([48, contents.length]), contents]));
}
async function proof(input = authorization()) {
	const authenticatorData = new Uint8Array(37);
	authenticatorData.set(rpIdHash);
	authenticatorData[32] = 0x1d;
	new DataView(authenticatorData.buffer).setUint32(33, 123456, false);
	const challenge = Buffer.from(await createPasskeyWalletChallenge(input)).toString("base64url");
	const clientDataJSON = new TextEncoder().encode(
		`{ "origin":"${origin}",\n"challenge":"${challenge}", "type":"webauthn.get", "crossOrigin":false }`,
	);
	const message = Buffer.concat([
		authenticatorData,
		createHash("sha256").update(clientDataJSON).digest(),
	]);
	return {
		authenticatorData,
		clientDataJSON,
		signature: new Uint8Array(sign("sha256", message, pair.privateKey)),
	};
}
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("native ES256 passkey wallet wire", () => {
	it("accepts Chrome's additional signed client JSON field without weakening known-field checks", async () => {
		const input = authorization();
		const assertion = await proof(input);
		const known = JSON.parse(new TextDecoder().decode(assertion.clientDataJSON));
		const clientDataJSON = new TextEncoder().encode(
			JSON.stringify({
				...known,
				other_keys_can_be_added_here:
					"do not compare clientDataJSON against a template. See https://goo.gl/yabPex",
			}),
		);
		const message = Buffer.concat([
			assertion.authenticatorData,
			createHash("sha256").update(clientDataJSON).digest(),
		]);
		const signed = {
			...assertion,
			clientDataJSON,
			signature: new Uint8Array(sign("sha256", message, pair.privateKey)),
		};
		const payload = await encodePasskeyWalletEs256Authorization(input, signed, {
			rpIdHash,
			origin,
		});
		expect(payload.slice(91, -64)).toEqual(clientDataJSON);
		expect(
			verify(
				"sha256",
				message,
				{ key: pair.publicKey, dsaEncoding: "ieee-p1363" },
				payload.slice(-64),
			),
		).toBe(true);
		const precompile = await createPasskeyWalletEs256VerifyInstruction({
			publicKey,
			assertion: signed,
		});
		expect(precompile.data.slice(150)).toEqual(
			new Uint8Array(createHash("sha256").update(clientDataJSON).digest()),
		);
		const nested = new TextEncoder().encode(
			JSON.stringify({
				...known,
				browser: { type: "metadata", crossOrigin: true },
				additions: [1, false, null],
			}),
		);
		await expect(
			encodePasskeyWalletEs256Authorization(
				input,
				{ ...signed, clientDataJSON: nested },
				{ rpIdHash, origin },
			),
		).resolves.toBeInstanceOf(Uint8Array);
		const depthEight = JSON.stringify(known).replace(
			/}$/,
			',"nested":' + "[".repeat(7) + "0" + "]".repeat(7) + "}",
		);
		await expect(
			encodePasskeyWalletEs256Authorization(
				input,
				{ ...signed, clientDataJSON: new TextEncoder().encode(depthEight) },
				{ rpIdHash, origin },
			),
		).resolves.toBeInstanceOf(Uint8Array);
		for (const invalid of [
			JSON.stringify({ ...known, topOrigin: origin }),
			JSON.stringify({ ...known, topOrigin: null }),
			JSON.stringify({ ...known, crossOrigin: true }),
			JSON.stringify({ ...known, origin: "https://attacker.example" }),
			JSON.stringify({ ...known, challenge: "substituted" }),
			JSON.stringify(known).replace(/}$/, ',"origin":"https://attacker.example"}'),
			JSON.stringify(known).replace(/}$/, ',"challenge":"substituted"}'),
			JSON.stringify(known).replace(/}$/, ',"other_keys_can_be_added_here":}'),
			JSON.stringify(known).replace(/}$/, ',"nested":' + "[".repeat(8) + "0" + "]".repeat(8) + "}"),
		])
			await expect(
				encodePasskeyWalletEs256Authorization(
					input,
					{ ...signed, clientDataJSON: new TextEncoder().encode(invalid) },
					{ rpIdHash, origin },
				),
			).rejects.toThrow();
	});
	it("initializes a short P-256 payload with tag 136 and a signing wallet account", async () => {
		const origins = [origin, "https://account.example"];
		const payload = encodePasskeyWalletEs256Initialization({
			domain: key(3),
			rpIdHash,
			origins,
			publicKey,
		});
		const blob = origins.join("\n");
		expect(payload.length).toBe(99 + blob.length);
		expect(new DataView(payload.buffer).getUint16(64, true)).toBe(blob.length);
		expect(new TextDecoder().decode(payload.slice(66, -33))).toBe(blob);
		expect(payload.slice(-33)).toEqual(publicKey);
		const initialize = await createPasskeyWalletInlineEs256InitializeInstruction({
			programAddress: key(1),
			walletAddress: key(2),
			initializationPayload: payload,
		});
		expect(initialize.data).toEqual(new Uint8Array([136, ...payload]));
		expect(initialize.accounts.map(({ isSigner, isWritable }) => [isSigner, isWritable])).toEqual([
			[true, true],
		]);
		for (const invalidOrigins of [
			[],
			[origin, origin],
			Array(9).fill(origin),
			["https://wallet.example/"],
		]) {
			expect(() =>
				encodePasskeyWalletEs256Initialization({
					domain: key(3),
					rpIdHash,
					origins: invalidOrigins,
					publicKey,
				}),
			).toThrow();
		}
		const truncated = payload.slice(0, -1);
		expect(() =>
			createPasskeyWalletInlineEs256InitializeInstruction({
				programAddress: key(1),
				walletAddress: key(2),
				initializationPayload: truncated,
			}),
		).toThrow();
	});

	it("strictly parses DER and normalizes high S without changing r", () => {
		const compact = normalizePasskeyWalletEs256Signature(der(128n, order - 1n));
		expect(Buffer.from(compact.slice(0, 32)).toString("hex")).toBe("00".repeat(31) + "80");
		expect(Buffer.from(compact.slice(32)).toString("hex")).toBe("00".repeat(31) + "01");
		expect(normalizePasskeyWalletEs256Signature(der(128n, 1n))).toEqual(compact);
		for (const invalid of [
			der(0n, 1n),
			der(order, 1n),
			der(1n, 0n),
			der(1n, order),
			Uint8Array.of(48, 6, 2, 1, 128, 2, 1, 1),
			Uint8Array.of(48, 7, 2, 2, 0, 1, 2, 1, 1),
			Uint8Array.of(48, 6, 2, 0, 2, 2, 1, 1),
			Uint8Array.of(48, 0x81, 6, 2, 1, 1, 2, 1, 1),
			new Uint8Array([...der(1n, 1n), 0]),
			new Uint8Array(64),
			new Uint8Array(2420),
		])
			expect(() => normalizePasskeyWalletEs256Signature(invalid)).toThrow();
	});

	it("retains original signed bytes and verifies the normalized signature with Node P-256", async () => {
		const input = authorization();
		const assertion = await proof(input);
		const payload = await encodePasskeyWalletEs256Authorization(input, assertion, {
			rpIdHash,
			origin,
		});
		const view = new DataView(payload.buffer);
		expect(view.getBigUint64(0, true)).toBe(input.nonce);
		expect(view.getBigInt64(8, true)).toBe(input.expiry);
		expect(view.getUint16(16, true)).toBe(32);
		expect(view.getUint16(50, true)).toBe(37);
		expect(payload.slice(52, 89)).toEqual(assertion.authenticatorData);
		expect(view.getUint16(89, true)).toBe(assertion.clientDataJSON.length);
		expect(payload.slice(91, -64)).toEqual(assertion.clientDataJSON);
		const message = Buffer.concat([
			assertion.authenticatorData,
			createHash("sha256").update(assertion.clientDataJSON).digest(),
		]);
		expect(
			verify(
				"sha256",
				message,
				{ key: pair.publicKey, dsaEncoding: "ieee-p1363" },
				payload.slice(-64),
			),
		).toBe(true);
		expect(BigInt(`0x${Buffer.from(payload.slice(-32)).toString("hex")}`)).toBeLessThanOrEqual(
			order / 2n,
		);
		await expect(
			encodePasskeyWalletAuthorization(input, assertion, { rpIdHash, origin }),
		).rejects.toThrow("ML-DSA signature");
		await expect(
			encodePasskeyWalletEs256Authorization(
				input,
				{ ...assertion, signature: new Uint8Array(2420) },
				{ rpIdHash, origin },
			),
		).rejects.toThrow();
		await expect(
			encodePasskeyWalletEs256Authorization({ ...input, nonce: input.nonce + 1n }, assertion, {
				rpIdHash,
				origin,
			}),
		).rejects.toThrow("challenge or policy");
		await expect(
			encodePasskeyWalletEs256Authorization(input, assertion, { rpIdHash: key(99), origin }),
		).rejects.toThrow("matching RP");
	});

	it("builds exactly 182 canonical precompile bytes with key before signature and no accounts", async () => {
		const assertion = await proof();
		const value = await createPasskeyWalletEs256VerifyInstruction({ publicKey, assertion });
		expect(value.programAddress).toEqual(PASSKEY_WALLET_SECP256R1_PROGRAM);
		expect(value.accounts).toEqual([]);
		expect(value.data.length).toBe(182);
		expect([...value.data.slice(0, 16)]).toEqual([
			1, 0, 49, 0, 255, 255, 16, 0, 255, 255, 113, 0, 69, 0, 255, 255,
		]);
		expect(value.data.slice(16, 49)).toEqual(publicKey);
		expect(value.data.slice(49, 113)).toEqual(
			normalizePasskeyWalletEs256Signature(assertion.signature),
		);
		expect(value.data.slice(113, 150)).toEqual(assertion.authenticatorData);
		expect(value.data.slice(150)).toEqual(
			new Uint8Array(createHash("sha256").update(assertion.clientDataJSON).digest()),
		);
		const authorizationPayload = await encodePasskeyWalletEs256Authorization(
			authorization(),
			assertion,
			{ rpIdHash, origin },
		);
		const root = createPasskeyWalletInlineRevokeSignerInstruction({
			programAddress: key(1),
			walletAddress: key(2),
			signerAddress: key(4),
			authorizationPayload,
		});
		const extended = withPasskeyWalletEs256InstructionsSysvar(root);
		expect(extended.accounts.slice(0, -1)).toEqual(root.accounts);
		expect(extended.accounts.at(-1)).toEqual({
			address: PASSKEY_WALLET_INSTRUCTIONS_SYSVAR,
			isSigner: false,
			isWritable: false,
		});
		expect(root.accounts).toHaveLength(2);
		// A CPI may itself read Instructions. Its account stays in place and the root
		// verifier still receives its own final readonly meta.
		const cpiRoot = {
			...root,
			accounts: [
				...root.accounts,
				{ address: PASSKEY_WALLET_INSTRUCTIONS_SYSVAR, isSigner: false, isWritable: false },
			],
		};
		expect(withPasskeyWalletEs256InstructionsSysvar(cpiRoot).accounts).toHaveLength(4);
	});

	it("snapshots all mutable inputs before awaiting hashes", async () => {
		const input = authorization();
		const assertion = await proof(input);
		const policy = { rpIdHash: rpIdHash.slice(), origin };
		const expected = await encodePasskeyWalletEs256Authorization(input, assertion, policy);
		const expectedVerify = await createPasskeyWalletEs256VerifyInstruction({
			publicKey,
			assertion,
		});
		const ownedKey = publicKey.slice();
		const pending = encodePasskeyWalletEs256Authorization(input, assertion, policy);
		const pendingVerify = createPasskeyWalletEs256VerifyInstruction({
			publicKey: ownedKey,
			assertion,
		});
		input.domain.fill(0);
		input.walletAddress.fill(0);
		input.programAddress.fill(0);
		assertion.authenticatorData.fill(0);
		assertion.clientDataJSON.fill(0);
		assertion.signature.fill(0);
		policy.rpIdHash.fill(0);
		policy.origin = "https://other.example";
		ownedKey.fill(0);
		expect(await pending).toEqual(expected);
		expect(await pendingVerify).toEqual(expectedVerify);
	});

	it("decodes ES256 state and rejects algorithm confusion or nonzero key padding", () => {
		const state = new Uint8Array(20928);
		state.set(new TextEncoder().encode("VGWAL001"));
		state[11] = 1;
		state[12] = 1;
		state.set(key(3), 24);
		state.set(rpIdHash, 56);
		new DataView(state.buffer).setUint16(88, origin.length, true);
		state.set(new TextEncoder().encode(origin), 90);
		state.set(publicKey, 384);
		const decoded = decodePasskeyWalletState(state);
		expect(decoded.algorithm).toBe(PasskeyWalletAlgorithm.Es256);
		expect(decoded.publicKey).toEqual(publicKey);
		expect(decoded.preparedVerifyingKey).toHaveLength(20544);
		for (const [offset, value] of [
			[11, 0],
			[12, 2],
			[13, 1],
			[384, 4],
			[417, 1],
			[20927, 1],
		]) {
			const invalid = state.slice();
			invalid[offset!] = value!;
			expect(() => decodePasskeyWalletState(invalid)).toThrow();
		}
		state[11] = 1;
		state[12] = 0;
		state.fill(7, 384);
		expect(decodePasskeyWalletState(state).algorithm).toBe(PasskeyWalletAlgorithm.MlDsa44);
		expect(decodePasskeyWalletState(state).publicKey).toBeNull();
	});

	it("requests native UP/UV fields and returns original DER without normalizing signed data", async () => {
		const assertion = await proof();
		const nativeSignature = der(128n, order - 1n);
		const credentialId = Uint8Array.of(1, 2, 3);
		const rawId = credentialId.slice().buffer;
		const get = vi.fn(async (_options: CredentialRequestOptions) => ({
			type: "public-key",
			rawId,
			response: {
				authenticatorData: assertion.authenticatorData.buffer,
				clientDataJSON: assertion.clientDataJSON.buffer,
				signature: nativeSignature.buffer,
			},
		}));
		vi.stubGlobal("navigator", { credentials: { get } });
		const input = {
			algorithm: PasskeyWalletAlgorithm.Es256,
			rpId: "wallet.example",
			challenge: key(4),
			credentialId,
		};
		const pending = requestPasskeyWalletAssertion(input);
		input.challenge.fill(0);
		input.credentialId.fill(0);
		const result = await pending;
		expect(get.mock.calls[0]![0]).toMatchObject({
			publicKey: {
				challenge: key(4),
				rpId: "wallet.example",
				userVerification: "required",
				allowCredentials: [{ id: Uint8Array.of(1, 2, 3), type: "public-key" }],
			},
		});
		expect(result.signature).toEqual(nativeSignature);
		expect(result.authenticatorData).toEqual(assertion.authenticatorData);
		expect(result.clientDataJSON).toEqual(assertion.clientDataJSON);
		await expect(
			requestPasskeyWalletAssertion({ challenge: key(4), rpId: "wallet.example" }),
		).rejects.toThrow("ML-DSA signature");
	});
});
