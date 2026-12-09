// @vitest-environment node
import { generateKeyPairSync, sign } from "node:crypto";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	encodePasskeyWalletAssertionMessage,
	encodePasskeyWalletAuthorization,
	PasskeyWalletAlgorithm,
	type PasskeyWalletAssertion,
} from "@vegakey/sdk/passkey-wallet";
import {
	accountDelegateConfiguration,
	assertAccountDelegateCustody,
	base64,
	createAccountDelegate,
} from "./account-program-grant-credential";
import { createDelegateProtection, encryptDelegateSecret } from "./account-delegate-protection";
import type { SavedAccountDelegate } from "./account-program-grant-storage";

vi.mock("@noble/post-quantum/ml-dsa.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@noble/post-quantum/ml-dsa.js")>();
	return { ...actual, ml_dsa44: { ...actual.ml_dsa44, keygen: vi.fn(actual.ml_dsa44.keygen) } };
});

afterEach(() => vi.restoreAllMocks());

const rpId = "vegakey.test";
const origin = `https://${rpId}`;
const abort = () => new AbortController().signal;
const nativeKeys = generateKeyPairSync("ml-dsa-44");
const spki = new Uint8Array(nativeKeys.publicKey.export({ type: "spki", format: "der" }));
const rawKey = spki.slice(-1312);
const idBytes = Uint8Array.of(251, 255, 1);
const credentialId = Buffer.from(idBytes).toString("base64url");
type MutableAssertion = {
	-readonly [Field in keyof PasskeyWalletAssertion]: PasskeyWalletAssertion[Field];
};
const options: SavedAccountDelegate["options"] = {
	signing: PasskeyWalletAlgorithm.MlDsa44,
	permission: "sol-recipient-budget",
	duration: "1h",
	transactionLimit: "10",
};

function savedNative(overrides: Partial<SavedAccountDelegate> = {}): SavedAccountDelegate {
	return {
		options: { ...options },
		policy: new Uint8Array(),
		signerSecret: new Uint8Array(64),
		publicKey: rawKey.slice(),
		credentialId,
		...overrides,
	};
}

function configuration(saved: SavedAccountDelegate, get = vi.fn(), unlock = vi.fn()) {
	return accountDelegateConfiguration({
		saved,
		signerAddress: "signer-record",
		rpId,
		origin,
		credentials: { get },
		check: async () => {},
		unlock,
	});
}

describe("new browser delegate creation", () => {
	it.each([
		PasskeyWalletAlgorithm.Falcon512,
		PasskeyWalletAlgorithm.MlDsa44,
		PasskeyWalletAlgorithm.Winternitz,
	])("rejects %s before requesting a credential or PRF unlock", async (algorithm) => {
		const credentials = { create: vi.fn(), get: vi.fn() };
		const unlock = vi.fn();
		for (const source of [undefined] as const) {
			await expect(
				createAccountDelegate(algorithm, rpId, abort(), credentials, undefined, unlock, source),
			).rejects.toThrow("explicit burner or passkey-protected key");
		}
		expect(credentials.create).not.toHaveBeenCalled();
		expect(credentials.get).not.toHaveBeenCalled();
		expect(unlock).not.toHaveBeenCalled();
		expect(ml_dsa44.keygen).not.toHaveBeenCalled();
	});
});

describe("retained explicit PRF delegate custody", () => {
	it("validates saved encrypted ML-DSA without accepting mixed custody", async () => {
		const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
			"encrypt",
			"decrypt",
		]);
		const keys = ml_dsa44.keygen();
		const encryptedSecretKey = await encryptDelegateSecret(
			key,
			keys.secretKey,
			JSON.stringify(["delegate-secret-v1", "ml-dsa-44", base64(keys.publicKey)]),
		);
		keys.secretKey.fill(0);
		const saved = savedNative({
			publicKey: keys.publicKey,
			protection: createDelegateProtection(),
			encryptedSecretKey,
			options: { ...options, keySource: "prf" },
		});
		delete saved.credentialId;
		expect(() => assertAccountDelegateCustody(saved)).not.toThrow();
		for (const change of [
			{ credentialId },
			{ secretKey: new Uint8Array(2560) },
			{ winternitzKeyHandle: "foreign" },
			{ publicKey: new Uint8Array(33) },
			{ protection: { version: 1 as const, salt: new Uint8Array(31) } },
		]) {
			expect(() => assertAccountDelegateCustody({ ...saved, ...change })).toThrow(
				"PRF delegate custody",
			);
		}
	});
});

describe("ML-DSA native and retained software custody", () => {
	it.each([
		["plaintext", { secretKey: new Uint8Array(2560) }],
		["protection", { protection: createDelegateProtection() }],
		[
			"ciphertext",
			{
				encryptedSecretKey: { version: 1, iv: new Uint8Array(12), ciphertext: new Uint8Array(32) },
			},
		],
		["Winternitz handle", { winternitzKeyHandle: "retained-key" }],
	] satisfies [string, Partial<SavedAccountDelegate>][])(
		"rejects native custody mixed with %s before either signer is called",
		(_name, extra) => {
			const get = vi.fn();
			const unlock = vi.fn();
			const saved = savedNative(extra);
			const retained = structuredClone(saved);
			expect(() => configuration(saved, get, unlock)).toThrow("saved device passkey");
			expect(get).not.toHaveBeenCalled();
			expect(unlock).not.toHaveBeenCalled();
			expect(saved).toEqual(retained);
		},
	);

	it.each(["", `${credentialId}=`, "!invalid"])("rejects malformed retained native ID %s", (id) => {
		expect(() => assertAccountDelegateCustody(savedNative({ credentialId: id }))).toThrow();
	});

	it("does not reinterpret missing software protection as native custody", () => {
		const saved = savedNative();
		delete saved.credentialId;
		const get = vi.fn();
		const unlock = vi.fn();
		expect(() => configuration(saved, get, unlock)).toThrow("older unencrypted");
		expect(get).not.toHaveBeenCalled();
		expect(unlock).not.toHaveBeenCalled();
	});

	it.each([undefined, "prf"] as const)(
		"retains real encrypted software ML-DSA signing after a storage reload (%s)",
		async (keySource) => {
			const keys = ml_dsa44.keygen();
			const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
				"encrypt",
				"decrypt",
			]);
			const protection = createDelegateProtection();
			const encryptedSecretKey = await encryptDelegateSecret(
				key,
				keys.secretKey,
				JSON.stringify(["delegate-secret-v1", "ml-dsa-44", base64(keys.publicKey)]),
			);
			keys.secretKey.fill(0);
			const saved = savedNative({
				publicKey: keys.publicKey,
				protection,
				encryptedSecretKey,
				options: { ...options, ...(keySource ? { keySource } : {}) },
			});
			delete saved.credentialId;
			const retained = structuredClone(saved);
			const unlock = vi.fn(
				async (_protection: unknown, _signal?: AbortSignal, _message?: Uint8Array) => key,
			);
			const get = vi.fn();
			const config = configuration(structuredClone(saved), get, unlock);
			expect(config.requestAssertion).toBeUndefined();
			const message = new TextEncoder().encode("retained software delegate approval");
			const proof = await config.signAssertion!(message, abort());
			expect(ml_dsa44.verify(proof, message, keys.publicKey)).toBe(true);
			expect(ml_dsa44.verify(proof, Uint8Array.of(1), keys.publicKey)).toBe(false);
			expect(unlock).toHaveBeenCalledOnce();
			expect(unlock.mock.calls[0]![0]).toEqual(protection);
			expect(unlock.mock.calls[0]![2]).toEqual(message);
			expect(get).not.toHaveBeenCalled();
			expect(saved).toEqual(retained);
		},
	);
});

describe("native ML-DSA assertion proof profile", () => {
	async function proofFixture() {
		const authorization = {
			programAddress: new Uint8Array(32).fill(1),
			walletAddress: new Uint8Array(32).fill(2),
			domain: new Uint8Array(32).fill(3),
			nonce: 7n,
			expiry: 1800000000n,
			kind: 14 as const,
			action: new Uint8Array(32).fill(4),
		};
		const { createPasskeyWalletChallenge } = await import("@vegakey/sdk/passkey-wallet");
		const challenge = await createPasskeyWalletChallenge(authorization);
		const rpIdHash = new Uint8Array(
			await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rpId)),
		);
		const authenticatorData = Uint8Array.of(...rpIdHash, 0x1d, 0, 0, 0, 123);
		const clientDataJSON = new TextEncoder().encode(
			`{ "type": "webauthn.get", "origin": "${origin}",\n "challenge": "${Buffer.from(challenge).toString("base64url")}", "crossOrigin": false }`,
		);
		const message = await encodePasskeyWalletAssertionMessage({
			authenticatorData,
			clientDataJSON,
		});
		const signature = new Uint8Array(sign(null, message, nativeKeys.privateKey));
		const assertion: MutableAssertion = { authenticatorData, clientDataJSON, signature };
		return { authorization, challenge, assertion, policy: { rpIdHash, origin } };
	}

	it("pins the saved delegate and preserves authentic native assertion bytes with no PRF", async () => {
		const f = await proofFixture();
		const get = vi.fn(
			async (_input?: CredentialRequestOptions) =>
				({
					type: "public-key",
					id: credentialId,
					rawId: idBytes.slice().buffer,
					response: {
						authenticatorData: f.assertion.authenticatorData.slice().buffer,
						clientDataJSON: f.assertion.clientDataJSON.slice().buffer,
						signature: f.assertion.signature.slice().buffer,
					},
				}) as unknown as PublicKeyCredential,
		);
		const unlock = vi.fn();
		const saved = savedNative();
		const config = configuration(saved, get, unlock);
		saved.credentialId = "AQID";
		expect(config.signAssertion).toBeUndefined();
		// SDK historically omits algorithm on native ML-DSA requests.
		const result = await config.requestAssertion!({
			challenge: f.challenge,
			rpId,
			origin,
			signal: abort(),
		});
		expect(result).toEqual(f.assertion);
		expect(get.mock.calls[0]![0]?.publicKey).toMatchObject({
			allowCredentials: [{ type: "public-key", id: idBytes }],
			userVerification: "required",
		});
		expect(get.mock.calls[0]![0]?.publicKey).not.toHaveProperty("extensions");
		expect(unlock).not.toHaveBeenCalled();
		expect(
			ml_dsa44.verify(result.signature, await encodePasskeyWalletAssertionMessage(result), rawKey),
		).toBe(true);
		expect(
			await encodePasskeyWalletAuthorization(f.authorization, result, f.policy),
		).toBeInstanceOf(Uint8Array);
	});

	it.each([
		[
			"extended authenticator data",
			(a: MutableAssertion) => {
				a.authenticatorData = Uint8Array.of(...a.authenticatorData, 0xa0);
				a.authenticatorData[32]! |= 0x80;
			},
		],
		[
			"missing UV",
			(a: MutableAssertion) => {
				a.authenticatorData[32] = 1;
			},
		],
		[
			"wrong RP hash",
			(a: MutableAssertion) => {
				a.authenticatorData[0]! ^= 1;
			},
		],
		[
			"short signature",
			(a: MutableAssertion) => {
				a.signature = a.signature.slice(0, -1);
			},
		],
		[
			"oversized client data",
			(a: MutableAssertion) => {
				a.clientDataJSON = new Uint8Array(1025).fill(32);
			},
		],
	] as const)("rejects %s without normalizing signed fields", async (_name, mutate) => {
		const f = await proofFixture();
		mutate(f.assertion);
		await expect(
			encodePasskeyWalletAuthorization(f.authorization, f.assertion, f.policy),
		).rejects.toThrow();
	});
});
