// @vitest-environment node
import { createRequire } from "node:module";
import { falcon512padded } from "@noble/post-quantum/falcon.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { describe, expect, it, vi } from "vitest";
import {
	createPasskeyWalletWinternitzDigest,
	PasskeyWalletAlgorithm,
	type WinternitzDelegateLock,
} from "@vegakey/sdk/passkey-wallet";
import type { DelegateUnlock } from "./account-delegate-protection";
import {
	accountDelegateConfiguration,
	assertAccountDelegateCustody,
	createAccountDelegate,
} from "./account-program-grant-credential";
import type {
	AccountWinternitzOptions,
	ProtectedWinternitzStore,
	SavedAccountDelegate,
} from "./account-program-grant-storage";

const sdkRequire = createRequire(new URL("../../../packages/sdk/package.json", import.meta.url));
const { p256 } = await import(sdkRequire.resolve("@noble/curves/nist.js"));
const { Signature, VerifyingKey } = await import(
	sdkRequire.resolve("@blueshift-gg/solana-winternitz")
);
const scope = "testnet:deployment:wallet:grant-record";
const rpId = "vegakey.test";
const signal = () => new AbortController().signal;
const message = (byte = 1) => new Uint8Array(69).fill(byte);
const lock: WinternitzDelegateLock = async (_name, abort, action) => {
	abort?.throwIfAborted();
	return action();
};

async function boundary() {
	const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
		"encrypt",
		"decrypt",
	]);
	return {
		key,
		unlock: vi.fn<DelegateUnlock>(async () => key),
		check: vi.fn(async () => {}),
		credentials: { create: vi.fn(), get: vi.fn() },
	};
}
function journal() {
	const records = new Map<string, Awaited<ReturnType<ProtectedWinternitzStore["read"]>>>();
	let writes = 0;
	let failWrite = 0;
	const store: ProtectedWinternitzStore = {
		read: vi.fn(async (handle) => structuredClone(records.get(handle) ?? null)),
		create: vi.fn(async (handle, record) => {
			if (records.has(handle)) throw new Error("duplicate key");
			records.set(handle, structuredClone(record));
		}),
		write: vi.fn(async (handle, record) => {
			if (++writes === failWrite) throw new Error("journal commit failed");
			records.set(handle, structuredClone(record));
		}),
	};
	const unexpected = vi.fn(async () => {
		throw new Error("burner store accessed");
	});
	return {
		records,
		options: {
			store,
			lock,
			burnerStore: { read: unexpected, create: unexpected, write: unexpected },
		},
		fail: (write: number) => {
			failWrite = write;
		},
		writes: () => writes,
		unexpected,
	};
}
async function create(
	algorithm: PasskeyWalletAlgorithm,
	b: Awaited<ReturnType<typeof boundary>>,
	winternitz?: AccountWinternitzOptions,
): Promise<SavedAccountDelegate> {
	const keys = await createAccountDelegate(
		algorithm,
		rpId,
		signal(),
		b.credentials,
		winternitz,
		b.unlock,
		"prf",
		{ scope, check: b.check },
	);
	expect(Object.keys(keys).toSorted()).toEqual(["prfCredential", "publicKey"]);
	return {
		options: {
			signing: algorithm,
			keySource: "prf",
			permission: "identity",
			duration: "1h",
			transactionLimit: "10",
		},
		policy: new Uint8Array(),
		signerSecret: new Uint8Array(64),
		...keys,
	};
}
function configure(
	saved: SavedAccountDelegate,
	b: Awaited<ReturnType<typeof boundary>>,
	extra: Partial<Parameters<typeof accountDelegateConfiguration>[0]> = {},
) {
	return accountDelegateConfiguration({
		saved,
		signerAddress: "grant-record",
		rpId,
		origin: `https://${rpId}`,
		scope,
		...b,
		...extra,
	});
}
function verify(
	algorithm: PasskeyWalletAlgorithm,
	key: Uint8Array,
	input: Uint8Array,
	proof: Uint8Array,
) {
	if (algorithm === "winternitz") {
		expect(proof).toHaveLength(890);
		expect(() =>
			VerifyingKey.fromBytes(key).verify(
				createPasskeyWalletWinternitzDigest(input, proof.subarray(0, 41)),
				Signature.fromBytes(proof.subarray(41)),
			),
		).not.toThrow();
		return;
	}
	const valid =
		algorithm === "falcon-512"
			? falcon512padded.verify(proof, input, key)
			: algorithm === "ml-dsa-44"
				? ml_dsa44.verify(proof, input, key)
				: p256.verify(proof, input, key, { format: "der", prehash: true });
	expect(valid).toBe(true);
}

describe("SDK PRF grant custody", () => {
	it.each(Object.values(PasskeyWalletAlgorithm))(
		"creates, signs and reloads %s with encrypted custody",
		async (algorithm) => {
			const b = await boundary(),
				j = journal();
			const saved = await create(algorithm, b, j.options);
			expect(b.unlock).toHaveBeenCalledOnce();
			const original = structuredClone(saved);
			const extra = {
				winternitz: j.options,
				getCurrentPublicKey: async () => saved.publicKey.slice(),
			};
			const signer = configure(structuredClone(saved), b, extra);
			expect(signer.requestAssertion).toBeUndefined();
			const proof = await signer.signAssertion!(message(), signal());
			verify(algorithm, saved.publicKey, message(), proof);
			expect(b.unlock).toHaveBeenCalledTimes(2);
			expect(b.unlock.mock.calls[1]![2]).toEqual(message());
			const reloadedProof = await configure(structuredClone(saved), b, extra).signAssertion!(
				message(),
				signal(),
			);
			verify(algorithm, saved.publicKey, message(), reloadedProof);
			expect(b.unlock).toHaveBeenCalledTimes(3);
			expect(b.check).toHaveBeenCalled();
			expect(saved).toEqual(original);
			expect(b.credentials.create).not.toHaveBeenCalled();
			expect(b.credentials.get).not.toHaveBeenCalled();
			expect(j.unexpected).not.toHaveBeenCalled();
			if (algorithm === "winternitz") {
				expect(reloadedProof).toEqual(proof);
				expect(Object.keys([...j.records.values()][0]!).toSorted()).toEqual([
					"ciphertext",
					"iv",
					"version",
				]);
			} else expect(j.records.size).toBe(0);
		},
	);

	it("requires explicit PRF custody, unlock and trusted scope without creating a native credential", async () => {
		const b = await boundary();
		await expect(
			createAccountDelegate(
				PasskeyWalletAlgorithm.Es256,
				rpId,
				signal(),
				b.credentials,
				undefined,
				b.unlock,
				undefined,
				{ scope },
			),
		).rejects.toThrow("existing wallet root");
		await expect(
			createAccountDelegate(
				PasskeyWalletAlgorithm.MlDsa44,
				rpId,
				signal(),
				b.credentials,
				undefined,
				b.unlock,
			),
		).rejects.toThrow("explicit burner or passkey-protected key");
		await expect(
			createAccountDelegate(
				PasskeyWalletAlgorithm.Es256,
				rpId,
				signal(),
				b.credentials,
				undefined,
				undefined,
				"prf",
				{ scope },
			),
		).rejects.toThrow("unlock and grant scope");
		await expect(
			createAccountDelegate(
				PasskeyWalletAlgorithm.Es256,
				rpId,
				signal(),
				b.credentials,
				undefined,
				b.unlock,
				"prf",
			),
		).rejects.toThrow("unlock and grant scope");
		await expect(
			createAccountDelegate(
				PasskeyWalletAlgorithm.Es256,
				rpId,
				signal(),
				b.credentials,
				undefined,
				b.unlock,
				"prf",
				{ scope: "" },
			),
		).rejects.toThrow("scope");
		expect(b.unlock).not.toHaveBeenCalled();
		expect(b.credentials.create).not.toHaveBeenCalled();
	});

	it("rejects mixed custody, malformed metadata and downgrade attempts before unlock", async () => {
		const b = await boundary();
		const saved = await create(PasskeyWalletAlgorithm.Es256, b);
		b.unlock.mockClear();
		const mutations: ((record: SavedAccountDelegate) => void)[] = [
			(s) => {
				s.options.keySource = "burner";
			},
			(s) => {
				delete s.options.keySource;
			},
			(s) => {
				s.options.authority = { kind: "solana", address: "native-authority" };
			},
			(s) => {
				s.credentialId = "AQID";
			},
			(s) => {
				s.secretKey = new Uint8Array(32);
			},
			(s) => {
				s.protection = s.prfCredential!.protection;
			},
			(s) => {
				s.encryptedSecretKey = s.prfCredential!.encryptedSecretKey!;
			},
			(s) => {
				s.winternitzKeyHandle = "legacy-journal";
			},
			(s) => {
				Object.assign(s, { prfCredential: undefined });
			},
			(s) => {
				Object.assign(s, { prfCredential: null });
			},
			(s) => {
				Object.assign(s, { prfBinding: undefined });
			},
			(s) => {
				Object.assign(s, { prfBinding: null });
			},
			(s) => {
				Object.assign(s, {
					prfBinding: { version: 1, credentialId: "!", rpId, origin: `https://${rpId}` },
				});
			},
			(s) => {
				Object.assign(s.prfCredential!, { version: 2 });
			},
			(s) => {
				Object.assign(s.prfCredential!, { custody: "native" });
			},
			(s) => {
				Object.assign(s.prfCredential!, { credentialId: "AQID" });
			},
			(s) => {
				Object.assign(s.prfCredential!, { secretKey: new Uint8Array(32) });
			},
			(s) => {
				s.options.signing = PasskeyWalletAlgorithm.MlDsa44;
			},
			(s) => {
				Object.assign(s.prfCredential!, { algorithm: "unknown" });
			},
			(s) => {
				s.publicKey[1]! ^= 1;
			},
			(s) => {
				Object.assign(s.prfCredential!, { protection: { version: 1, salt: new Uint8Array(31) } });
			},
			(s) => {
				Object.assign(s.prfCredential!.encryptedSecretKey!, { iv: new Uint8Array(11) });
			},
			(s) => {
				Object.assign(s.prfCredential!.encryptedSecretKey!, { ciphertext: new Uint8Array(16) });
			},
			(s) => {
				Object.assign(s.prfCredential!, { winternitzKeyHandle: "mixed" });
			},
		];
		for (const mutate of mutations) {
			const bad = structuredClone(saved);
			mutate(bad);
			expect(() => assertAccountDelegateCustody(bad)).toThrow();
			expect(() => configure(bad, b)).toThrow();
		}
		expect(() => configure(saved, b, { scope: "other-grant" })).toThrow("scope");
		expect(() => configure(saved, b, { scope: "" })).toThrow("scope");
		expect(b.unlock).not.toHaveBeenCalled();
		expect(b.credentials.get).not.toHaveBeenCalled();
	});

	it("authenticates ciphertext, grant binding and wrapping key and propagates unsupported unlock", async () => {
		const b = await boundary();
		const saved = await create(PasskeyWalletAlgorithm.Es256, b);
		const corrupt = structuredClone(saved);
		corrupt.prfCredential!.encryptedSecretKey!.ciphertext[0]! ^= 1;
		await expect(configure(corrupt, b).signAssertion!(message())).rejects.toThrow();
		const changedScope = structuredClone(saved);
		Object.assign(changedScope.prfCredential!, { scope: "other-grant" });
		await expect(
			configure(changedScope, b, { scope: "other-grant" }).signAssertion!(message()),
		).rejects.toThrow();
		const changedKey = structuredClone(saved);
		const publicKey = p256.getPublicKey(p256.keygen().secretKey, true);
		changedKey.publicKey = publicKey.slice();
		Object.assign(changedKey.prfCredential!, { publicKey });
		await expect(configure(changedKey, b).signAssertion!(message())).rejects.toThrow();
		const other = await boundary();
		await expect(configure(saved, other).signAssertion!(message())).rejects.toThrow();
		b.unlock.mockRejectedValue(new Error("PRF unavailable"));
		await expect(create(PasskeyWalletAlgorithm.Es256, b)).rejects.toThrow("PRF unavailable");
		await expect(configure(saved, b).signAssertion!(message())).rejects.toThrow("PRF unavailable");
		expect(b.credentials.create).not.toHaveBeenCalled();
	});

	it("checks cancellation and operation guards around each unlock", async () => {
		const b = await boundary();
		const saved = await create(PasskeyWalletAlgorithm.Es256, b);
		const controller = new AbortController();
		b.unlock.mockImplementation(async () => {
			controller.abort();
			return b.key;
		});
		await expect(
			configure(saved, b).signAssertion!(message(), controller.signal),
		).rejects.toThrow();
		b.unlock.mockClear();
		b.check.mockRejectedValue(new Error("grant changed"));
		await expect(configure(saved, b).signAssertion!(message())).rejects.toThrow("grant changed");
		expect(b.unlock).not.toHaveBeenCalled();
	});
});

describe("SDK PRF Winternitz journal ownership", () => {
	it("reloads the supplied encrypted store, retries a failed reservation and replays only the committed message", async () => {
		const b = await boundary(),
			j = journal();
		const saved = await create(PasskeyWalletAlgorithm.Winternitz, b, j.options);
		let chain = saved.publicKey.slice();
		const reload = () =>
			configure(structuredClone(saved), b, {
				winternitz: j.options,
				getCurrentPublicKey: async () => chain.slice(),
			});
		b.unlock.mockClear();
		expect(() => configure(saved, b, { winternitz: j.options })).toThrow("current chain key");
		expect(b.unlock).not.toHaveBeenCalled();
		j.fail(1);
		await expect(reload().signAssertion!(message())).rejects.toThrow("journal commit failed");
		j.fail(0);
		const proof = await reload().signAssertion!(message());
		verify(PasskeyWalletAlgorithm.Winternitz, chain, message(), proof);
		const committed = structuredClone(j.records);
		expect(await reload().signAssertion!(message())).toEqual(proof);
		await expect(reload().signAssertion!(message(2))).rejects.toThrow("different message");
		expect(j.records).toEqual(committed);
		chain = proof.slice(0, 41);
		const next = await reload().signAssertion!(message(2));
		verify(PasskeyWalletAlgorithm.Winternitz, chain, message(2), next);
		chain = saved.publicKey.slice();
		await expect(reload().signAssertion!(message(3))).rejects.toThrow("Revoke this grant");
		expect(j.unexpected).not.toHaveBeenCalled();
	});

	it("keeps a durable burn after proof commit failure and refuses signing again after reload", async () => {
		const b = await boundary(),
			j = journal();
		const saved = await create(PasskeyWalletAlgorithm.Winternitz, b, j.options);
		const reload = () =>
			configure(structuredClone(saved), b, {
				winternitz: j.options,
				getCurrentPublicKey: async () => saved.publicKey.slice(),
			});
		j.fail(2);
		await expect(reload().signAssertion!(message())).rejects.toThrow("journal commit failed");
		const burnt = structuredClone(j.records);
		await expect(reload().signAssertion!(message())).rejects.toThrow("cannot sign safely");
		await expect(reload().signAssertion!(message(2))).rejects.toThrow("cannot sign safely");
		expect(j.records).toEqual(burnt);
		expect(j.writes()).toBe(2);
	});
});
