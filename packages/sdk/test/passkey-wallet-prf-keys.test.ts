// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { falcon512padded } from "@noble/post-quantum/falcon.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { p256 } from "@noble/curves/nist.js";
import {
	PasskeyWalletAlgorithm,
	normalizePasskeyWalletEs256Signature,
} from "../src/passkey-wallet";
import {
	createPasskeyWalletPrfCredential,
	createPasskeyWalletPrfSigner,
	type DelegateUnlock,
	type EncryptedDelegateSecret,
	type PasskeyWalletPrfCredential,
	type ProtectedWinternitzStore,
} from "../src/passkey-wallet-keys";
import type { WinternitzDelegateLock } from "../src/passkey-wallet/winternitz";

const scope = "testnet:wallet:individual-grant";
const message = (value = 1) => new Uint8Array(69).fill(value);
const lock: WinternitzDelegateLock = async (_name, _signal, action) => action();
async function fixture() {
	const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
		"encrypt",
		"decrypt",
	]);
	const unlock = vi.fn<DelegateUnlock>(async () => key);
	return { key, unlock };
}
function configuration(credential: PasskeyWalletPrfCredential, unlock: DelegateUnlock) {
	return createPasskeyWalletPrfSigner({ credential, scope, signerAddress: "grant-record", unlock });
}
afterEach(() => vi.restoreAllMocks());

describe("PRF-protected SDK grant keys", () => {
	it.each([
		[PasskeyWalletAlgorithm.Falcon512, 897, 1281],
		[PasskeyWalletAlgorithm.MlDsa44, 1312, 2560],
		[PasskeyWalletAlgorithm.Es256, 33, 32],
	] as const)(
		"generates, encrypts, reloads and verifies a %s signature",
		async (algorithm, publicSize, secretSize) => {
			const f = await fixture();
			const credential = await createPasskeyWalletPrfCredential({
				algorithm,
				scope,
				unlock: f.unlock,
			});
			expect(credential.publicKey).toHaveLength(publicSize);
			expect(credential.encryptedSecretKey!.ciphertext).toHaveLength(secretSize + 16);
			expect(credential).not.toHaveProperty("secretKey");
			expect(credential).not.toHaveProperty("prf");
			expect(f.unlock).toHaveBeenCalledOnce();
			const signer = configuration(structuredClone(credential), f.unlock);
			const signature = await signer.signAssertion!(message());
			expect(f.unlock).toHaveBeenCalledTimes(2);
			expect(f.unlock.mock.calls[1]![2]).toEqual(message());
			const valid =
				algorithm === PasskeyWalletAlgorithm.Falcon512
					? falcon512padded.verify(signature, message(), credential.publicKey)
					: algorithm === PasskeyWalletAlgorithm.MlDsa44
						? ml_dsa44.verify(signature, message(), credential.publicKey)
						: p256.verify(signature, message(), credential.publicKey, {
								format: "der",
								prehash: true,
							});
			expect(valid).toBe(true);
			if (algorithm === PasskeyWalletAlgorithm.Es256)
				expect(normalizePasskeyWalletEs256Signature(signature)).toHaveLength(64);
			await signer.signAssertion!(message(2));
			expect(f.unlock).toHaveBeenCalledTimes(3);
		},
	);

	it("generates independent keys even with the same unlock key and scope", async () => {
		const f = await fixture();
		const input = { algorithm: PasskeyWalletAlgorithm.Es256, scope, unlock: f.unlock };
		const a = await createPasskeyWalletPrfCredential(input);
		const b = await createPasskeyWalletPrfCredential(input);
		expect(a.publicKey).not.toEqual(b.publicKey);
		expect(a.protection.salt).not.toEqual(b.protection.salt);
	});

	it("rejects another grant scope before prompting", async () => {
		const f = await fixture();
		const credential = await createPasskeyWalletPrfCredential({
			algorithm: PasskeyWalletAlgorithm.Es256,
			scope,
			unlock: f.unlock,
		});
		f.unlock.mockClear();
		expect(() =>
			createPasskeyWalletPrfSigner({
				credential,
				scope: "other-grant",
				signerAddress: "other-record",
				unlock: f.unlock,
			}),
		).toThrow("scope");
		expect(f.unlock).not.toHaveBeenCalled();
	});

	it("rejects ciphertext, public key and algorithm substitution and a wrong wrapping key", async () => {
		const f = await fixture();
		const credential = await createPasskeyWalletPrfCredential({
			algorithm: PasskeyWalletAlgorithm.Es256,
			scope,
			unlock: f.unlock,
		});
		const badCipher = structuredClone(credential);
		badCipher.encryptedSecretKey!.ciphertext[0]! ^= 1;
		await expect(configuration(badCipher, f.unlock).signAssertion!(message())).rejects.toThrow();
		const badKey = { ...credential, publicKey: p256.keygen().publicKey };
		await expect(configuration(badKey, f.unlock).signAssertion!(message())).rejects.toThrow();
		const badAlgorithm = {
			...credential,
			algorithm: PasskeyWalletAlgorithm.Falcon512,
			publicKey: falcon512padded.keygen().publicKey,
		} as PasskeyWalletPrfCredential;
		await expect(configuration(badAlgorithm, f.unlock).signAssertion!(message())).rejects.toThrow();
		const other = await fixture();
		await expect(
			configuration(credential, other.unlock).signAssertion!(message()),
		).rejects.toThrow();
	});

	it("clears decrypted private bytes on success and cancellation after decrypt", async () => {
		const f = await fixture();
		const credential = await createPasskeyWalletPrfCredential({
			algorithm: PasskeyWalletAlgorithm.Es256,
			scope,
			unlock: f.unlock,
		});
		const original = crypto.subtle.decrypt.bind(crypto.subtle);
		let plaintext: ArrayBuffer | undefined;
		let afterDecrypt: (() => void) | undefined;
		vi.spyOn(crypto.subtle, "decrypt").mockImplementation(async (...args) => {
			plaintext = await original(...args);
			afterDecrypt?.();
			return plaintext;
		});
		await configuration(credential, f.unlock).signAssertion!(message());
		expect(new Uint8Array(plaintext!).every((byte) => byte === 0)).toBe(true);
		const controller = new AbortController();
		afterDecrypt = () => controller.abort();
		await expect(
			configuration(credential, f.unlock).signAssertion!(message(), controller.signal),
		).rejects.toThrow();
		expect(new Uint8Array(plaintext!).every((byte) => byte === 0)).toBe(true);
	});

	it("owns saved metadata and fails closed on an aborted prompt or missing PRF", async () => {
		const f = await fixture();
		const credential = await createPasskeyWalletPrfCredential({
			algorithm: PasskeyWalletAlgorithm.Es256,
			scope,
			unlock: f.unlock,
		});
		const signer = configuration(credential, f.unlock);
		credential.publicKey.fill(0);
		credential.encryptedSecretKey!.ciphertext.fill(0);
		const signature = await signer.signAssertion!(message());
		expect(p256.verify(signature, message(), signer.publicKey, { format: "der" })).toBe(true);
		const controller = new AbortController();
		f.unlock.mockImplementation(async () => {
			controller.abort();
			return f.key;
		});
		await expect(signer.signAssertion!(message(), controller.signal)).rejects.toThrow();
		f.unlock.mockRejectedValue(new Error("PRF unavailable"));
		await expect(
			createPasskeyWalletPrfCredential({
				algorithm: PasskeyWalletAlgorithm.Es256,
				scope,
				unlock: f.unlock,
			}),
		).rejects.toThrow("PRF unavailable");
	});

	it("retains encrypted Winternitz state across retries and chain-confirmed rotations", async () => {
		const f = await fixture();
		const records = new Map<string, EncryptedDelegateSecret>();
		let fail = false;
		const store: ProtectedWinternitzStore = {
			read: async (handle) => structuredClone(records.get(handle) ?? null),
			create: async (handle, record) => {
				if (records.has(handle)) throw new Error("duplicate");
				records.set(handle, structuredClone(record));
			},
			write: async (handle, record) => {
				if (fail) throw new Error("disk failed");
				records.set(handle, structuredClone(record));
			},
		};
		const credential = await createPasskeyWalletPrfCredential({
			algorithm: PasskeyWalletAlgorithm.Winternitz,
			scope,
			unlock: f.unlock,
			winternitz: { store, lock },
		});
		expect(credential).not.toHaveProperty("encryptedSecretKey");
		expect(Object.keys([...records.values()][0]!).toSorted()).toEqual([
			"ciphertext",
			"iv",
			"version",
		]);
		let chain = credential.publicKey.slice();
		const signer = () =>
			createPasskeyWalletPrfSigner({
				credential,
				scope,
				signerAddress: "record",
				unlock: f.unlock,
				winternitz: { store, lock, getCurrentPublicKey: async () => chain.slice() },
			});
		fail = true;
		await expect(signer().signAssertion!(message())).rejects.toThrow("disk failed");
		fail = false;
		const proof = await signer().signAssertion!(message());
		expect(proof).toHaveLength(890);
		expect(await signer().signAssertion!(message())).toEqual(proof);
		await expect(signer().signAssertion!(message(2))).rejects.toThrow("different message");
		chain = proof.slice(0, 41);
		const next = await signer().signAssertion!(message(2));
		expect(next).not.toEqual(proof);
		chain = credential.publicKey.slice();
		await expect(signer().signAssertion!(message(3))).rejects.toThrow("Revoke this grant");
	});
});
