// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createWinternitzDelegateCredential,
	type WinternitzDelegateLock,
	PasskeyWalletAlgorithm,
} from "@vegakey/sdk/passkey-wallet";
import {
	accountDelegateConfiguration,
	createAccountDelegate,
} from "./account-program-grant-credential";
import type {
	SavedAccountDelegate,
	ProtectedWinternitzStore,
} from "./account-program-grant-storage";
import {
	createDelegateProtection,
	type EncryptedDelegateSecret,
} from "./account-delegate-protection";
import { encryptedWinternitzStore } from "./account-delegate-winternitz";

afterEach(() => vi.restoreAllMocks());
const lock: WinternitzDelegateLock = async (_name, _signal, action) => action();
async function fixture() {
	const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
		"encrypt",
		"decrypt",
	]);
	const unlock = vi.fn(async () => key);
	const records = new Map<string, EncryptedDelegateSecret>();
	const store: ProtectedWinternitzStore = {
		read: async (id) => structuredClone(records.get(id) ?? null),
		create: async (id, value) => {
			records.set(id, structuredClone(value));
		},
		write: async (id, value) => {
			records.set(id, structuredClone(value));
		},
	};
	return { store, lock, records, unlock, key };
}
async function legacyCredential(f: Awaited<ReturnType<typeof fixture>>) {
	const key = await createWinternitzDelegateCredential({
		store: encryptedWinternitzStore(f.key, async () => {}, f.store),
		lock: f.lock,
	});
	return {
		publicKey: key.publicKey,
		winternitzKeyHandle: key.keyHandle,
		protection: createDelegateProtection(),
	};
}
const abort = () => new AbortController().signal;
describe("Winternitz account delegate credentials", () => {
	it.each([undefined, "prf"] as const)(
		"retains the saved opaque handle and durable software callback (%s)",
		async (keySource) => {
			const f = await fixture();
			const credentials = { create: vi.fn(), get: vi.fn() };
			const keys = await legacyCredential(f);
			expect(keys.publicKey).toHaveLength(41);
			expect(keys.winternitzKeyHandle).toBeTypeOf("string");
			expect(keys).not.toHaveProperty("secretKey");
			expect(keys).not.toHaveProperty("credentialId");
			expect(f.records.has(keys.winternitzKeyHandle!)).toBe(true);
			expect(f.records.get(keys.winternitzKeyHandle!)).not.toHaveProperty("secret");
			expect(keys.protection?.salt).toHaveLength(32);
			const saved: SavedAccountDelegate = {
				options: {
					signing: PasskeyWalletAlgorithm.Winternitz,
					...(keySource ? { keySource } : {}),
					permission: "sol-recipient-budget",
					duration: "1h",
					transactionLimit: "10",
				},
				policy: new Uint8Array(),
				signerSecret: new Uint8Array(64),
				...keys,
			};
			const check = vi.fn(async () => {});
			const getCurrentPublicKey = vi.fn(async () => keys.publicKey);
			const config = accountDelegateConfiguration({
				saved,
				signerAddress: "signer",
				rpId: "vegakey.test",
				origin: "https://vegakey.test",
				credentials,
				check,
				getCurrentPublicKey,
				winternitz: f,
				unlock: f.unlock,
			});
			const proof = await config.signAssertion!(new Uint8Array(69).fill(1), abort());
			expect(proof).toHaveLength(890);
			expect(config.requestAssertion).toBeUndefined();
			expect(getCurrentPublicKey).toHaveBeenCalledOnce();
			expect(check).toHaveBeenCalled();
			expect(credentials.get).not.toHaveBeenCalled();
			expect(credentials.create).not.toHaveBeenCalled();
			expect(saved).not.toHaveProperty("secretKey");
			const journal = await encryptedWinternitzStore(f.key, async () => {}, f.store).read(
				keys.winternitzKeyHandle!,
			);
			expect(journal?.secret).toBeUndefined();
			expect(journal?.pending?.proof).toEqual(proof);
			// A reload gets a new callback and unlock, but returns the original committed proof.
			const reloaded = accountDelegateConfiguration({
				saved: structuredClone(saved),
				signerAddress: "signer",
				rpId: "vegakey.test",
				origin: "https://vegakey.test",
				credentials,
				check,
				getCurrentPublicKey,
				winternitz: f,
				unlock: f.unlock,
			});
			expect(await reloaded.signAssertion!(new Uint8Array(69).fill(1), abort())).toEqual(proof);
			expect(f.unlock).toHaveBeenCalledTimes(2);
			await expect(reloaded.signAssertion!(new Uint8Array(69).fill(2), abort())).rejects.toThrow(
				"different message",
			);
		},
	);

	it("rejects missing or foreign handles without falling through to ML-DSA", async () => {
		const f = await fixture();
		const saved = {
			options: { signing: "winternitz" },
			publicKey: new Uint8Array(41),
			secretKey: new Uint8Array(2560),
		} as SavedAccountDelegate;
		expect(() =>
			accountDelegateConfiguration({
				saved,
				signerAddress: "signer",
				rpId: "vegakey.test",
				origin: "https://vegakey.test",
				credentials: { get: vi.fn() },
				check: async () => {},
				getCurrentPublicKey: async () => saved.publicKey,
				winternitz: f,
			}),
		).toThrow("older unencrypted");
	});

	it("rejects a tampered journal before producing another proof", async () => {
		const f = await fixture();
		const keys = await legacyCredential(f);
		const handle = keys.winternitzKeyHandle!;
		const corrupted = structuredClone(f.records.get(handle)!);
		corrupted.ciphertext[0] = corrupted.ciphertext[0]! ^ 1;
		f.records.set(handle, corrupted);
		const saved = { options: { signing: "winternitz" }, ...keys } as SavedAccountDelegate;
		const getCurrentPublicKey = vi.fn(async () => keys.publicKey);
		const config = accountDelegateConfiguration({
			saved,
			signerAddress: "signer",
			rpId: "vegakey.test",
			origin: "https://vegakey.test",
			credentials: { get: vi.fn() },
			check: async () => {},
			getCurrentPublicKey,
			winternitz: f,
			unlock: f.unlock,
		});
		await expect(config.signAssertion!(new Uint8Array(69).fill(1), abort())).rejects.toThrow();
		expect(getCurrentPublicKey).not.toHaveBeenCalled();
		expect(f.records.get(handle)).toEqual(corrupted);
	});

	it("keeps a burned reservation when the encrypted proof commit fails", async () => {
		const f = await fixture();
		const keys = await legacyCredential(f);
		let commits = 0;
		const failing = {
			...f,
			store: {
				...f.store,
				write: async (handle: string, record: EncryptedDelegateSecret) => {
					if (++commits === 2) throw new Error("disk failed");
					await f.store.write(handle, record);
				},
			},
		};
		const saved = { options: { signing: "winternitz" }, ...keys } as SavedAccountDelegate;
		const config = accountDelegateConfiguration({
			saved,
			signerAddress: "signer",
			rpId: "vegakey.test",
			origin: "https://vegakey.test",
			credentials: { get: vi.fn() },
			check: async () => {},
			getCurrentPublicKey: async () => keys.publicKey,
			winternitz: failing,
			unlock: f.unlock,
		});
		await expect(config.signAssertion!(new Uint8Array(69).fill(1), abort())).rejects.toThrow(
			"disk failed",
		);
		const journal = await encryptedWinternitzStore(f.key, async () => {}, f.store).read(
			keys.winternitzKeyHandle!,
		);
		expect(journal?.secret).toBeUndefined();
		expect(journal?.pending?.proof).toBeUndefined();
		await expect(config.signAssertion!(new Uint8Array(69).fill(1), abort())).rejects.toThrow(
			"cannot sign safely",
		);
	});

	it("does not reinterpret an unknown algorithm as ML-DSA", async () => {
		await expect(
			createAccountDelegate("unknown" as PasskeyWalletAlgorithm, "vegakey.test", abort(), {
				create: vi.fn(),
			}),
		).rejects.toThrow("Unsupported");
	});
});
