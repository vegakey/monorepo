// @vitest-environment node
import { falcon512padded } from "@noble/post-quantum/falcon.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { describe, expect, it, vi } from "vitest";
import {
	PasskeyWalletAlgorithm,
	createPasskeyWalletChallenge,
	encodePasskeyWalletCpiAction,
	encodePasskeyWalletEnrollScopedSignerAction,
	encodePasskeyWalletRevokeScopedSignersAction,
	encodePasskeyWalletAssertionMessage,
	permissions,
} from "../src/passkey-wallet";
import { createPasskeyWalletPrfCredential } from "../src/passkey-wallet-keys";
import {
	createPasskeyWalletPrfRootCredential,
	createPasskeyWalletPrfRootSigner,
	type PasskeyWalletPrfRootCredential,
} from "../src/passkey-wallet/prf-root";

const scope = JSON.stringify([
	"https://playground.example",
	"local-genesis",
	"wallet-program",
	"wallet-allocation",
	"immutable-root-policy",
]);
const algorithms = [PasskeyWalletAlgorithm.MlDsa44, PasskeyWalletAlgorithm.Falcon512] as const;

async function wrappingKey() {
	return crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

async function rootMessage(kind: 9 | 2 | 18 | 19) {
	const action =
		kind === 9
			? new Uint8Array(96).fill(4)
			: kind === 2
				? encodePasskeyWalletCpiAction({
						targetProgram: new Uint8Array(32).fill(4),
						accounts: [],
						data: new Uint8Array(),
					})
				: kind === 18
					? encodePasskeyWalletEnrollScopedSignerAction({
							signerAddress: new Uint8Array(32).fill(4),
							grantId: 1n,
							algorithm: PasskeyWalletAlgorithm.MlDsa44,
							publicKey: new Uint8Array(1312).fill(5),
							policy: permissions.fullExecution({
								validFrom: 1_800_000_000n,
								validUntil: 1_800_003_600n,
							}),
						})
					: encodePasskeyWalletRevokeScopedSignersAction({
							signerAddresses: [new Uint8Array(32).fill(4)],
						});
	const challenge = await createPasskeyWalletChallenge({
		programAddress: new Uint8Array(32).fill(1),
		walletAddress: new Uint8Array(32).fill(2),
		domain: new Uint8Array(32).fill(3),
		nonce: 7n,
		expiry: 1_900_000_000n,
		kind,
		action,
	});
	const auth = new Uint8Array(37).fill(5);
	auth[32] = 5;
	return encodePasskeyWalletAssertionMessage({
		authenticatorData: auth,
		clientDataJSON: new TextEncoder().encode(
			JSON.stringify({
				type: "webauthn.get",
				challenge: Buffer.from(challenge).toString("base64url"),
				origin: "https://playground.example",
				crossOrigin: false,
			}),
		),
	});
}

describe("explicit PRF software wallet roots", () => {
	it.each(algorithms)(
		"restores %s ciphertext and signs root activation, spending and grant actions",
		async (algorithm) => {
			const key = await wrappingKey();
			const unlock = vi.fn(async () => key);
			const saved = await createPasskeyWalletPrfRootCredential({ algorithm, scope, unlock });
			const other = await createPasskeyWalletPrfRootCredential({ algorithm, scope, unlock });
			expect(saved.publicKey).not.toEqual(other.publicKey);
			expect(saved.purpose).toBe("wallet-root");
			expect(saved.custody).toBe("passkey-prf");
			expect(Object.keys(saved).toSorted()).toEqual([
				"algorithm",
				"custody",
				"encryptedSecretKey",
				"protection",
				"publicKey",
				"purpose",
				"scope",
				"version",
			]);
			const restored = structuredClone(saved);
			const signer = createPasskeyWalletPrfRootSigner({ credential: restored, scope, unlock });
			expect(Object.keys(signer).toSorted()).toEqual(["algorithm", "publicKey", "signAssertion"]);
			expect(signer.publicKey).toEqual(saved.publicKey);
			expect(signer.algorithm).toBe(algorithm);
			// Mutation of storage after reconstruction cannot replace the captured root.
			restored.publicKey.fill(0);
			restored.encryptedSecretKey.ciphertext.fill(0);
			unlock.mockClear();
			for (const kind of [9, 2, 18, 19] as const) {
				const message = await rootMessage(kind);
				const signature = await signer.signAssertion(message);
				const implementation =
					algorithm === PasskeyWalletAlgorithm.MlDsa44 ? ml_dsa44 : falcon512padded;
				expect(implementation.verify(signature, message, saved.publicKey)).toBe(true);
				const changed = message.slice();
				changed[0] = changed[0]! ^ 1;
				expect(implementation.verify(signature, changed, saved.publicKey)).toBe(false);
			}
			expect(unlock).toHaveBeenCalledTimes(4);
		},
	);

	it.each([PasskeyWalletAlgorithm.Es256, PasskeyWalletAlgorithm.Winternitz, "unknown"])(
		"rejects unsupported root %s before unlocking",
		async (algorithm) => {
			const unlock = vi.fn();
			await expect(
				createPasskeyWalletPrfRootCredential({ algorithm: algorithm as never, scope, unlock }),
			).rejects.toThrow("ML-DSA-44 or Falcon-512");
			expect(unlock).not.toHaveBeenCalled();
		},
	);

	it("separates root custody from grant custody and rejects a changed trusted scope before unlocking", async () => {
		const key = await wrappingKey();
		const unlock = vi.fn(async () => key);
		const algorithm = PasskeyWalletAlgorithm.MlDsa44;
		const grant = await createPasskeyWalletPrfCredential({ algorithm, scope, unlock });
		const root = await createPasskeyWalletPrfRootCredential({ algorithm, scope, unlock });
		unlock.mockClear();
		expect(() =>
			createPasskeyWalletPrfRootSigner({
				credential: grant as PasskeyWalletPrfRootCredential,
				scope,
				unlock,
			}),
		).toThrow("not a wallet root");
		expect(() =>
			createPasskeyWalletPrfRootSigner({
				credential: {
					...grant,
					purpose: "wallet-root",
					algorithm,
				} as PasskeyWalletPrfRootCredential,
				scope,
				unlock,
			}),
		).toThrow("scope");
		expect(() =>
			createPasskeyWalletPrfRootSigner({
				credential: root,
				scope: `${scope}/other-wallet`,
				unlock,
			}),
		).toThrow("scope");
		expect(() =>
			createPasskeyWalletPrfRootSigner({
				credential: { ...root, algorithm: PasskeyWalletAlgorithm.Winternitz } as never,
				scope,
				unlock,
			}),
		).toThrow("ML-DSA-44 or Falcon-512");
		expect(unlock).not.toHaveBeenCalled();
	});

	it("fails closed for altered ciphertext, wrong protector, cancellation and changed authority", async () => {
		const key = await wrappingKey();
		const unlock = vi.fn(async () => key);
		const root = await createPasskeyWalletPrfRootCredential({
			algorithm: PasskeyWalletAlgorithm.MlDsa44,
			scope,
			unlock,
		});
		const message = await rootMessage(2);
		const corrupt = structuredClone(root);
		corrupt.encryptedSecretKey.ciphertext[0] = corrupt.encryptedSecretKey.ciphertext[0]! ^ 1;
		await expect(
			createPasskeyWalletPrfRootSigner({ credential: corrupt, scope, unlock }).signAssertion(
				message,
			),
		).rejects.toThrow();
		const wrong = await wrappingKey();
		await expect(
			createPasskeyWalletPrfRootSigner({
				credential: root,
				scope,
				unlock: async () => wrong,
			}).signAssertion(message),
		).rejects.toThrow();
		const aborted = new AbortController();
		aborted.abort(new Error("cancelled"));
		unlock.mockClear();
		await expect(
			createPasskeyWalletPrfRootSigner({ credential: root, scope, unlock }).signAssertion(
				message,
				aborted.signal,
			),
		).rejects.toThrow("cancelled");
		expect(unlock).not.toHaveBeenCalled();
		let allowed = true;
		const changed = createPasskeyWalletPrfRootSigner({
			credential: root,
			scope,
			unlock: async () => {
				allowed = false;
				return key;
			},
			check: async () => {
				if (!allowed) throw new Error("authority changed");
			},
		});
		await expect(changed.signAssertion(message)).rejects.toThrow("authority changed");
	});
});
