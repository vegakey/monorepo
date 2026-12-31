// @vitest-environment node
import { createRequire } from "node:module";
import { falcon512padded } from "@noble/post-quantum/falcon.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { describe, expect, it, vi } from "vitest";
import {
	createPasskeyWalletWinternitzDigest,
	PasskeyWalletAlgorithm,
	type WinternitzDelegateLock,
	type WinternitzDelegateRecord,
	type WinternitzDelegateStore,
} from "@vegakey/sdk/passkey-wallet";
import {
	accountDelegateConfiguration,
	createAccountDelegate,
} from "./account-program-grant-credential";
import { createDelegateProtection } from "./account-delegate-protection";
import type {
	AccountWinternitzOptions,
	SavedAccountDelegate,
} from "./account-program-grant-storage";

// Resolve the independent verifier from the SDK's own installed dependency.
const sdkRequire = createRequire(new URL("../../../packages/sdk/package.json", import.meta.url));
const { Signature, VerifyingKey } = await import(
	sdkRequire.resolve("@blueshift-gg/solana-winternitz")
);
const rpId = "vegakey.test";
const signal = () => new AbortController().signal;
const message = (byte: number) => new Uint8Array(69).fill(byte);

function savedDelegate(
	signing: SavedAccountDelegate["options"]["signing"],
	keys: Awaited<ReturnType<typeof createAccountDelegate>>,
): SavedAccountDelegate {
	return {
		options: {
			signing,
			keySource: "burner",
			permission: "sol-recipient-budget",
			duration: "1h",
			transactionLimit: "10",
		},
		policy: new Uint8Array(),
		signerSecret: new Uint8Array(64),
		...keys,
	};
}

function boundary() {
	return {
		credentials: { create: vi.fn(), get: vi.fn() },
		unlock: vi.fn(),
		check: vi.fn(async () => {}),
	};
}
function configure(
	saved: SavedAccountDelegate,
	b: ReturnType<typeof boundary>,
	extra: {
		winternitz?: AccountWinternitzOptions;
		getCurrentPublicKey?(signal?: AbortSignal): Promise<Uint8Array>;
	} = {},
) {
	return accountDelegateConfiguration({
		saved,
		signerAddress: "signer",
		rpId,
		origin: `https://${rpId}`,
		...b,
		...extra,
	});
}
function expectNoPasskey(b: ReturnType<typeof boundary>) {
	expect(b.credentials.create).not.toHaveBeenCalled();
	expect(b.credentials.get).not.toHaveBeenCalled();
	expect(b.unlock).not.toHaveBeenCalled();
}

const unexpected = async () => {
	throw new Error("encrypted store accessed");
};
const lock: WinternitzDelegateLock = async (_name, abort, action) => {
	abort?.throwIfAborted();
	return action();
};

function winternitzFixture() {
	const records = new Map<string, WinternitzDelegateRecord>();
	let failWrite = 0;
	let writes = 0;
	const burnerStore: WinternitzDelegateStore = {
		read: async (id) => structuredClone(records.get(id) ?? null),
		create: async (id, record) => {
			if (records.has(id)) throw new Error("duplicate key");
			records.set(id, structuredClone(record));
		},
		write: async (id, record) => {
			if (++writes === failWrite) throw new Error("proof commit failed");
			records.set(id, structuredClone(record));
		},
	};
	const store = { read: vi.fn(unexpected), create: vi.fn(unexpected), write: vi.fn(unexpected) };
	return {
		records,
		options: { burnerStore, store, lock },
		fail: (write: number) => {
			failWrite = write;
		},
		writes: () => writes,
		expectSeparate: () => {
			expect(store.read).not.toHaveBeenCalled();
			expect(store.create).not.toHaveBeenCalled();
			expect(store.write).not.toHaveBeenCalled();
		},
	};
}
function verifyWinternitz(publicKey: Uint8Array, input: Uint8Array, proof: Uint8Array) {
	expect(proof).toHaveLength(890);
	expect(() =>
		VerifyingKey.fromBytes(publicKey).verify(
			createPasskeyWalletWinternitzDigest(input, proof.subarray(0, 41)),
			Signature.fromBytes(proof.subarray(41)),
		),
	).not.toThrow();
	expect(() =>
		VerifyingKey.fromBytes(publicKey).verify(
			createPasskeyWalletWinternitzDigest(message(99), proof.subarray(0, 41)),
			Signature.fromBytes(proof.subarray(41)),
		),
	).toThrow();
}

describe("explicit burner delegate custody", () => {
	it.each([PasskeyWalletAlgorithm.Falcon512, PasskeyWalletAlgorithm.MlDsa44])(
		"creates and reloads a real plaintext %s signer without passkey custody",
		async (algorithm) => {
			const b = boundary();
			const keys = await createAccountDelegate(
				algorithm,
				rpId,
				signal(),
				b.credentials,
				undefined,
				b.unlock,
				"burner",
			);
			expect(keys.secretKey?.length).toBeGreaterThan(0);
			expect(keys).not.toHaveProperty("credentialId");
			expect(keys).not.toHaveProperty("protection");
			expect(keys).not.toHaveProperty("encryptedSecretKey");
			const saved = savedDelegate(algorithm, keys);
			const retained = structuredClone(saved);
			const config = configure(structuredClone(saved), b);
			expect(config.requestAssertion).toBeUndefined();
			const proof = await config.signAssertion!(message(1), signal());
			const verifier = algorithm === PasskeyWalletAlgorithm.Falcon512 ? falcon512padded : ml_dsa44;
			expect(verifier.verify(proof, message(1), saved.publicKey)).toBe(true);
			expect(verifier.verify(proof, message(2), saved.publicKey)).toBe(false);
			expect(saved).toEqual(retained);
			expect(b.check).toHaveBeenCalledTimes(2);
			expectNoPasskey(b);
			// Removing the explicit marker never upgrades retained plaintext to a burner.
			delete saved.options.keySource;
			expect(() => configure(saved, b)).toThrow("older unencrypted");
			expectNoPasskey(b);
		},
	);

	it.each([
		["native credential", { credentialId: "AQID" }],
		["PRF protection", { protection: createDelegateProtection() }],
		[
			"encrypted secret",
			{
				encryptedSecretKey: { version: 1, iv: new Uint8Array(12), ciphertext: new Uint8Array(32) },
			},
		],
		["Winternitz handle", { winternitzKeyHandle: "foreign" }],
	] satisfies [string, Partial<SavedAccountDelegate>][])(
		"rejects burner mixed with %s before signing",
		(_name, extra) => {
			const b = boundary();
			const saved = savedDelegate(PasskeyWalletAlgorithm.MlDsa44, {
				publicKey: new Uint8Array(1312),
				secretKey: new Uint8Array(2560),
				...extra,
			});
			expect(() => configure(saved, b)).toThrow("saved burner key");
			expect(b.check).not.toHaveBeenCalled();
			expectNoPasskey(b);
		},
	);

	it.each(["es256", "authority"])("rejects %s authority mixed with burner custody", (kind) => {
		const b = boundary();
		const saved = savedDelegate(PasskeyWalletAlgorithm.MlDsa44, {
			publicKey: new Uint8Array(1312),
			secretKey: new Uint8Array(2560),
		});
		if (kind === "es256") saved.options.signing = PasskeyWalletAlgorithm.Es256;
		else saved.options.authority = { kind: "solana", address: "authority" };
		expect(() => configure(saved, b)).toThrow("saved burner key");
		expectNoPasskey(b);
	});
});

describe("Winternitz burner journal", () => {
	it("verifies real proofs, reloads committed retries and rotates only with the chain", async () => {
		const f = winternitzFixture(),
			b = boundary();
		const keys = await createAccountDelegate(
			PasskeyWalletAlgorithm.Winternitz,
			rpId,
			signal(),
			b.credentials,
			f.options,
			b.unlock,
			"burner",
		);
		const saved = savedDelegate(PasskeyWalletAlgorithm.Winternitz, keys);
		const handle = keys.winternitzKeyHandle!;
		expect(keys.secretKey).toBeUndefined();
		expect(keys.protection).toBeUndefined();
		expect(f.records.get(handle)?.secret).toBeDefined();
		let chainKey = keys.publicKey.slice();
		const reload = () =>
			configure(structuredClone(saved), b, {
				winternitz: f.options,
				getCurrentPublicKey: async () => chainKey.slice(),
			});
		const proof = await reload().signAssertion!(message(1), signal());
		verifyWinternitz(keys.publicKey, message(1), proof);
		expect(f.records.get(handle)?.secret).toBeUndefined();
		expect(f.records.get(handle)?.pending?.proof).toEqual(proof);
		const committed = structuredClone(f.records.get(handle));
		expect(await reload().signAssertion!(message(1), signal())).toEqual(proof);
		await expect(reload().signAssertion!(message(2), signal())).rejects.toThrow(
			"different message",
		);
		expect(f.records.get(handle)).toEqual(committed);
		expect(f.writes()).toBe(2);
		chainKey = proof.slice(0, 41);
		await expect(reload().signAssertion!(message(1), signal())).rejects.toThrow("already advanced");
		expect(f.records.get(handle)?.history).toHaveLength(1);
		expect(f.records.get(handle)?.pending).toBeUndefined();
		expect(f.records.get(handle)?.secret).toBeDefined();
		const nextProof = await reload().signAssertion!(message(2), signal());
		verifyWinternitz(chainKey, message(2), nextProof);
		expect(nextProof.subarray(0, 41)).not.toEqual(chainKey);
		expect(f.records.get(handle)?.initialPublicKey).toEqual(keys.publicKey);
		chainKey = nextProof.slice(0, 41);
		await expect(reload().signAssertion!(message(1), signal())).rejects.toThrow("already advanced");
		expect(f.records.get(handle)?.history).toHaveLength(2);
		expectNoPasskey(b);
		f.expectSeparate();
	});

	it("keeps the old key burnt when proof commit fails and refuses every retry", async () => {
		const f = winternitzFixture(),
			b = boundary();
		const keys = await createAccountDelegate(
			PasskeyWalletAlgorithm.Winternitz,
			rpId,
			signal(),
			b.credentials,
			f.options,
			b.unlock,
			"burner",
		);
		const saved = savedDelegate(PasskeyWalletAlgorithm.Winternitz, keys);
		const reload = () =>
			configure(structuredClone(saved), b, {
				winternitz: f.options,
				getCurrentPublicKey: async () => keys.publicKey,
			});
		f.fail(2);
		await expect(reload().signAssertion!(message(1), signal())).rejects.toThrow(
			"proof commit failed",
		);
		const burnt = structuredClone(f.records.get(keys.winternitzKeyHandle!)!);
		expect(burnt.secret).toBeUndefined();
		expect(burnt.pending?.nextSecret).toBeDefined();
		expect(burnt.pending?.proof).toBeUndefined();
		await expect(reload().signAssertion!(message(1), signal())).rejects.toThrow(
			"cannot sign safely",
		);
		await expect(reload().signAssertion!(message(2), signal())).rejects.toThrow(
			"cannot sign safely",
		);
		expect(f.records.get(keys.winternitzKeyHandle!)).toEqual(burnt);
		expect(f.writes()).toBe(2);
		expectNoPasskey(b);
		f.expectSeparate();
	});
});
