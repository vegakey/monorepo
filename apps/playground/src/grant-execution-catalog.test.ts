// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
	PasskeyWalletAlgorithm,
	compilePasskeyWalletPermissionPolicy,
	permissions,
} from "@vegakey/sdk/passkey-wallet";
import {
	accountGrantExecutionBindings,
	type AccountProgramGrantDependencies,
} from "./account-program-grant";
import * as accountGrantModule from "./account-program-grant";
import * as protection from "./account-delegate-protection";
import { base64 } from "./account-program-grant-credential";
import type { AccountGrantRecord, SavedAccountDelegate } from "./account-program-grant-storage";
import type { PlaygroundGrantOptions } from "./grant-examples";
import { createGrantExecutionService, listGrantExecutionAccounts } from "./grant-execution";

const address = (byte: number) => new PublicKey(new Uint8Array(32).fill(byte)).toBase58();
const origin = "https://playground.vegakey.localhost";
const identity = { id: "account-a", email: null, name: "Account" };
const signal = () => new AbortController().signal;
const options: PlaygroundGrantOptions = {
	signing: PasskeyWalletAlgorithm.Es256,
	permission: "sol-recipient-budget",
	recipient: address(20),
	duration: "1h",
	transactionLimit: "10",
};

async function fixture() {
	const wallet = {
		accountId: identity.id,
		passkeyId: "root",
		credentialId: "AQID",
		algorithm: PasskeyWalletAlgorithm.Es256,
		publicKey: base64(Uint8Array.of(2, ...new Uint8Array(32).fill(1))),
		domain: base64(new Uint8Array(32).fill(8)),
		programAddress: address(2),
		walletAddress: address(3),
		address: address(4),
		genesisHash: address(5),
		network: "localnet" as const,
		rpId: "vegakey.localhost",
		origins: [origin],
	};
	const policy = await compilePasskeyWalletPermissionPolicy(
		permissions.transfers({
			validFrom: 10n,
			validUntil: 3610n,
			maxTransactions: 10n,
			nativeSol: { total: 10_000_000_000n },
			recipients: { kind: "owners", addresses: [new PublicKey(options.recipient!).toBytes()] },
		}),
	);
	const bound = accountGrantExecutionBindings.binding(wallet, wallet.network, origin);
	const stored: AccountGrantRecord = {
		version: 1,
		binding: accountGrantExecutionBindings.bindingKey(bound),
		completed: {},
	};
	let currentIdentity = identity;
	const unavailable = vi.fn(async () => {
		throw new Error("Catalog attempted a mutation, prompt or RPC");
	});
	const keyStore = {
		read: vi.fn(unavailable),
		create: vi.fn(unavailable),
		write: vi.fn(unavailable),
	};
	const deps: AccountProgramGrantDependencies = {
		network: wallet.network,
		origin,
		rpcUrl: "/__vegakey/localnet/rpc",
		getSession: vi.fn(async () => currentIdentity),
		// Return the same mutable binding to exercise the immutable snapshot.
		getWallet: vi.fn(async () => wallet),
		store: { read: vi.fn(async () => stored), write: vi.fn(unavailable) },
		lock: vi.fn(async (_name, _signal, action) => action()),
		credentials: { get: vi.fn(unavailable), create: vi.fn(unavailable) },
		fetch: vi.fn(unavailable),
		createClient: vi.fn(unavailable),
		createDelegate: vi.fn(unavailable),
		connectWallet: vi.fn(unavailable),
		createSponsor: vi.fn(unavailable),
		connection: vi.fn(() => {
			throw new Error("Catalog attempted a connection");
		}),
		winternitz: { store: keyStore, burnerStore: keyStore },
	};
	async function add(
		selected: PlaygroundGrantOptions = options,
		custody: Partial<SavedAccountDelegate> = {},
	) {
		const allocation = await Keypair.generate();
		const saved: SavedAccountDelegate = {
			options: structuredClone(selected),
			policy: policy.bytes.slice(),
			signerSecret: allocation.secretKey,
			publicKey: selected.authority
				? new PublicKey(selected.authority.address).toBytes()
				: selected.signing === "es256"
					? Uint8Array.of(2, ...new Uint8Array(32).fill(9))
					: new Uint8Array(selected.signing === "ml-dsa-44" ? 1312 : 897).fill(9),
			...custody,
		};
		const signerAddress = allocation.publicKey.toBase58();
		stored.completed[signerAddress] = saved;
		return { saved, signerAddress };
	}
	return {
		deps,
		wallet,
		stored,
		add,
		keyStore,
		unavailable,
		switchIdentity: () => {
			currentIdentity = { ...identity, id: "account-b" };
		},
		input: () => ({ expectedIdentity: identity, signal: signal() }),
		assertReadOnly: () => {
			for (const fn of [
				unavailable,
				deps.store.write,
				deps.connectWallet,
				deps.createClient,
				deps.createDelegate,
				deps.createSponsor,
				deps.connection,
				deps.fetch,
				deps.credentials.get,
				deps.credentials.create,
				...Object.values(keyStore),
			])
				expect(fn).not.toHaveBeenCalled();
		},
	};
}

describe("completed grant execution catalog", () => {
	it("lists every saved custody type with exact public options, excluding ongoing records", async () => {
		const f = await fixture();
		const expected = [];
		const encrypted = {
			protection: { version: 1 as const, salt: new Uint8Array(32).fill(1) },
			encryptedSecretKey: {
				version: 1 as const,
				iv: new Uint8Array(12).fill(2),
				ciphertext: new Uint8Array(32).fill(3),
			},
		};
		const cases: [PlaygroundGrantOptions, Partial<SavedAccountDelegate>][] = [
			[{ ...options }, { credentialId: "BAUG" }],
			[{ ...options, signing: PasskeyWalletAlgorithm.MlDsa44 }, { credentialId: "BwgJ" }],
			[{ ...options, signing: PasskeyWalletAlgorithm.MlDsa44 }, encrypted],
			[{ ...options, signing: PasskeyWalletAlgorithm.Falcon512 }, encrypted],
			[
				{ ...options, signing: PasskeyWalletAlgorithm.Winternitz },
				{ ...encrypted, winternitzKeyHandle: "encrypted-journal" },
			],
			[
				{ ...options, signing: PasskeyWalletAlgorithm.MlDsa44, keySource: "burner" },
				{ secretKey: new Uint8Array(2560).fill(4) },
			],
			[
				{ ...options, signing: PasskeyWalletAlgorithm.Falcon512, keySource: "burner" },
				{ secretKey: new Uint8Array(1281).fill(5) },
			],
			[
				{ ...options, signing: PasskeyWalletAlgorithm.Winternitz, keySource: "burner" },
				{ winternitzKeyHandle: "burner-journal" },
			],
			[{ ...options, authority: { kind: "solana", address: address(40) } }, {}],
			// Historical plaintext can still be inspected/revoked; never relabel it as a burner.
			[
				{ ...options, signing: PasskeyWalletAlgorithm.Falcon512 },
				{ secretKey: new Uint8Array(1281).fill(6) },
			],
		];
		for (const [selected, custody] of cases) {
			const entry = await f.add(selected, custody);
			expected.push({ signerAddress: entry.signerAddress, options: structuredClone(selected) });
			Object.assign(entry.saved.options, { secretKey: "private", credentialId: "private" });
		}
		// Even malformed ongoing custody is outside this completed-only API.
		f.stored.ongoing = { options: { keySource: "burner" } } as SavedAccountDelegate;
		f.stored.intent = {
			kind: "execute",
			signature: "retained",
			lastValidBlockHeight: 20n,
			transaction: Uint8Array.of(1),
			requiredCommitment: "finalized",
		};
		const before = structuredClone(f.stored);
		const unlock = vi.spyOn(protection, "createDelegateUnlock");
		const decrypt = vi.spyOn(protection, "decryptDelegateSecret");
		try {
			const result = await createGrantExecutionService(f.deps).listGrants(f.input());
			expect(result).toEqual(expected);
			expect(Object.isFrozen(result)).toBe(true);
			for (const entry of result) {
				expect(Object.isFrozen(entry)).toBe(true);
				expect(Object.isFrozen(entry.options)).toBe(true);
				if (entry.options.authority) expect(Object.isFrozen(entry.options.authority)).toBe(true);
			}
			expect(JSON.stringify(result)).not.toContain("private");
			expect(f.stored).toEqual(before);
			const scope = accountGrantExecutionBindings.grantScope(
				origin,
				identity.id,
				accountGrantExecutionBindings.binding(f.wallet, f.wallet.network, origin),
			);
			expect(f.deps.store.read).toHaveBeenCalledExactlyOnceWith(scope);
			expect(f.deps.lock).toHaveBeenCalledExactlyOnceWith(
				`vegakey-account-program-grant:${scope}`,
				expect.any(AbortSignal),
				expect.any(Function),
			);
			for (const saved of Object.values(f.stored.completed)) {
				saved.options.duration = "7d";
				if (saved.options.authority) saved.options.authority.address = address(41);
			}
			expect(result).toEqual(expected);
			expect(unlock).not.toHaveBeenCalled();
			expect(decrypt).not.toHaveBeenCalled();
			f.assertReadOnly();
		} finally {
			unlock.mockRestore();
			decrypt.mockRestore();
		}
	});

	it("exports the same read-only catalog through the default service", async () => {
		const f = await fixture();
		const entry = await f.add(options, { credentialId: "BAUG" });
		const factory = vi
			.spyOn(accountGrantModule, "createAccountProgramGrantDependencies")
			.mockResolvedValue(f.deps);
		try {
			expect(await listGrantExecutionAccounts(f.input())).toEqual([
				{ signerAddress: entry.signerAddress, options },
			]);
			f.assertReadOnly();
		} finally {
			factory.mockRestore();
		}
	});

	it("pins an adapter's reused record before yielding to binding checks", async () => {
		const f = await fixture();
		const { saved, signerAddress } = await f.add(options, { credentialId: "BAUG" });
		let read = false;
		f.deps.store.read = vi.fn(async () => {
			read = true;
			return f.stored;
		});
		f.deps.getSession = vi.fn(async () => {
			if (read) {
				saved.options.duration = "7d";
				saved.signerSecret = new Uint8Array(64);
			}
			return identity;
		});
		expect(await createGrantExecutionService(f.deps).listGrants(f.input())).toEqual([
			{ signerAddress, options },
		]);
		f.assertReadOnly();
	});

	it.each([
		"binding",
		"version",
		"completed",
		"allocation",
		"options",
		"policy",
		"native",
	] as const)("rejects malformed completed %s before returning metadata", async (field) => {
		const f = await fixture();
		const { saved } = await f.add();
		if (field === "binding") f.stored.binding = "foreign-wallet";
		if (field === "version") Object.assign(f.stored, { version: 2 });
		if (field === "completed") Object.assign(f.stored, { completed: [] });
		if (field === "allocation") saved.signerSecret = (await Keypair.generate()).secretKey;
		if (field === "options") Object.assign(saved.options, { signing: "unsupported" });
		if (field === "policy") saved.policy = Uint8Array.of(255);
		if (field === "native") saved.options.authority = { kind: "solana", address: address(40) };
		await expect(createGrantExecutionService(f.deps).listGrants(f.input())).rejects.toThrow();
		f.assertReadOnly();
	});

	it.each(["identity", "wallet", "root", "network", "origin", "abort"] as const)(
		"withholds metadata when %s changes during storage read",
		async (field) => {
			const f = await fixture();
			await f.add();
			const controller = new AbortController();
			f.deps.store.read = vi.fn(async () => {
				if (field === "identity") f.switchIdentity();
				if (field === "wallet") f.wallet.walletAddress = address(60);
				if (field === "root") f.wallet.credentialId = "BwgJ";
				if (field === "network") f.deps.network = "devnet";
				if (field === "origin") f.deps.origin = "https://other.vegakey.localhost";
				if (field === "abort") controller.abort(new Error("cancelled"));
				return f.stored;
			});
			await expect(
				createGrantExecutionService(f.deps).listGrants({
					expectedIdentity: identity,
					signal: controller.signal,
				}),
			).rejects.toThrow(field === "abort" ? "cancelled" : "changed");
			f.assertReadOnly();
		},
	);

	it("withholds metadata after identity changes during wallet resolution or lock release", async () => {
		for (const boundary of ["wallet", "release"] as const) {
			const f = await fixture();
			await f.add();
			if (boundary === "wallet")
				f.deps.getWallet = vi.fn(async () => {
					f.switchIdentity();
					return f.wallet;
				});
			else
				f.deps.lock = async (_name, _signal, action) => {
					const result = await action();
					f.switchIdentity();
					return result;
				};
			await expect(createGrantExecutionService(f.deps).listGrants(f.input())).rejects.toThrow(
				"changed",
			);
			f.assertReadOnly();
		}
	});

	it("rejects a mismatched displayed identity or wallet account before opening storage", async () => {
		const f = await fixture();
		const service = createGrantExecutionService(f.deps);
		await expect(
			service.listGrants({ signal: signal(), expectedIdentity: { ...identity, id: "other" } }),
		).rejects.toThrow("changed");
		f.wallet.accountId = "other";
		await expect(service.listGrants(f.input())).rejects.toThrow("changed");
		expect(f.deps.store.read).not.toHaveBeenCalled();
		f.assertReadOnly();
	});

	it("returns no accounts for missing storage or ongoing-only grants and honors pre-abort", async () => {
		const f = await fixture();
		const { saved, signerAddress } = await f.add();
		f.stored.ongoing = saved;
		delete f.stored.completed[signerAddress];
		const service = createGrantExecutionService(f.deps);
		expect(await service.listGrants(f.input())).toEqual([]);
		vi.mocked(f.deps.store.read).mockResolvedValue(null);
		expect(await service.listGrants(f.input())).toEqual([]);
		vi.mocked(f.deps.getSession).mockClear();
		const controller = new AbortController();
		controller.abort(new Error("cancelled"));
		await expect(service.listGrants({ signal: controller.signal })).rejects.toThrow("cancelled");
		expect(f.deps.getSession).not.toHaveBeenCalled();
		f.assertReadOnly();
	});
});
