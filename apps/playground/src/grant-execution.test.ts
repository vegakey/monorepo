// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { falcon512padded } from "@noble/post-quantum/falcon.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { Keypair, PublicKey, VersionedTransaction } from "@solana/web3.js";
import type { Connection } from "@solana/web3.js";
import {
	PasskeyWalletAlgorithm,
	compilePasskeyWalletPermissionPolicy,
	derivePasskeyWalletPermissionAddresses,
	getPasskeyWalletAlgorithmAdapter,
	permissions,
} from "@vegakey/sdk/passkey-wallet";
import type {
	PasskeyWalletClient,
	PasskeyWalletClientOptions,
	PasskeyWalletNativePermissionSnapshot,
	PasskeyWalletPermissionSnapshot,
	PasskeyWalletTransactionIntent,
} from "@vegakey/sdk/passkey-wallet/client";
import type { AccountProgramGrantDependencies } from "./account-program-grant";
import * as accountGrantModule from "./account-program-grant";
import type { AccountGrantRecord, SavedAccountDelegate } from "./account-program-grant-storage";
import { base64, createAccountDelegate } from "./account-program-grant-credential";
import { createDelegateUnlock, type EncryptedDelegateSecret } from "./account-delegate-protection";
import type { ProtectedWinternitzStore } from "./account-program-grant-storage";
import type { PlaygroundGrantOptions } from "./grant-examples";
import {
	createGrantExecutionService,
	prepareLocalGrantExecutionProgram,
	prepareLocalGrantExecutionWallet,
} from "./grant-execution";
import { PLAYGROUND_GRANT_WALLET_PROGRAM } from "../../../programs/playground-grant-caller/client";
import { withGrantExecutionContext } from "./grant-execution-context";
import { createBurnerDelegate } from "./account-delegate-burner";

const address = (byte: number) => new PublicKey(new Uint8Array(32).fill(byte)).toBase58();
const origin = "https://playground.vegakey.localhost";
const rpId = "vegakey.localhost";
const protectorBinding = {
	version: 1 as const,
	credentialId: "DQ4P",
	rpId,
	origin,
	credentialTransports: ["internal" as const],
};
const identity = { id: "account-a", email: null, name: "Account" };
const recipient = address(20);
const signal = () => new AbortController().signal;
const transactionIntent = (kind: PasskeyWalletTransactionIntent["kind"] = "execute") => ({
	kind,
	signature: "retained-execution-signature",
	lastValidBlockHeight: 99n,
	requiredCommitment: "finalized" as const,
	transaction: Uint8Array.of(1, 2, 3),
});

/** Model the SDK's proof -> durable journal -> broadcast ordering independently. */
async function fixture(native = false, programAddress: string = address(2)) {
	const allocation = await Keypair.generate();
	const authority = await Keypair.generate();
	const binding = {
		accountId: identity.id,
		passkeyId: "root",
		credentialId: "AQID",
		algorithm: PasskeyWalletAlgorithm.Es256 as const,
		publicKey: base64(Uint8Array.of(2, ...new Uint8Array(32).fill(1))),
		domain: base64(new Uint8Array(32).fill(8)),
		programAddress,
		walletAddress: address(3),
		address: address(4),
		genesisHash: address(5),
		network: "localnet" as const,
		rpId,
		origins: [origin],
	};
	const options: PlaygroundGrantOptions = {
		signing: PasskeyWalletAlgorithm.Es256,
		permission: "sol-recipient-budget",
		recipient,
		duration: "1h",
		transactionLimit: "10",
		...(native
			? ({ authority: { kind: "solana", address: authority.publicKey.toBase58() } } as const)
			: {}),
	};
	const policy = permissions.transfers({
		validFrom: 10n,
		validUntil: 3610n,
		maxTransactions: 10n,
		nativeSol: { total: 10_000_000_000n },
		recipients: { kind: "owners", addresses: [new PublicKey(recipient).toBytes()] },
	});
	const compiled = await compilePasskeyWalletPermissionPolicy(policy);
	const publicKey = native
		? authority.publicKey.toBytes()
		: Uint8Array.of(2, ...new Uint8Array(32).fill(9));
	const signerAddress = allocation.publicKey.toBase58();
	const pdas = await derivePasskeyWalletPermissionAddresses({
		programAddress: new PublicKey(binding.programAddress).toBytes(),
		walletAddress: new PublicKey(binding.walletAddress).toBytes(),
		signerAddress: allocation.publicKey.toBytes(),
	});
	const saved: SavedAccountDelegate = {
		options,
		policy: compiled.bytes,
		signerSecret: allocation.secretKey,
		publicKey,
		...(native ? {} : { credentialId: "BAUG" }),
	};
	let stored: AccountGrantRecord = {
		version: 1,
		binding: JSON.stringify([
			binding.accountId,
			binding.passkeyId,
			binding.credentialId,
			binding.algorithm,
			binding.publicKey,
			binding.programAddress,
			binding.walletAddress,
			binding.address,
			binding.genesisHash,
			binding.domain,
			binding.rpId,
			binding.origins,
			binding.network,
		]),
		completed: { [signerAddress]: saved },
	};
	const commonSigner = {
		signerAddress,
		status: "active" as const,
		parentWalletAddress: new PublicKey(binding.walletAddress).toBytes(),
		vaultBump: 255,
		domain: new Uint8Array(32).fill(8),
		rpIdHash: new Uint8Array(32),
		origin,
		origins: [origin],
		originMode: 1 as const,
		policyAddress: pdas.policyAddress,
	};
	const permission = {
		status: "active" as const,
		bump: pdas.policyBump,
		walletAddress: new PublicKey(binding.walletAddress).toBytes(),
		signerAddress: allocation.publicKey.toBytes(),
		grantId: 0n,
		policyHash: compiled.hash,
		policy,
		remainingTransactions: 10n,
		remainingInstructions: null,
		remainingNative: 10_000_000_000n,
		remainingTokens: [],
		sequence: 0n,
		enrollmentEpoch: 0n,
	};
	let snapshot = {
		signer: native
			? {
					...commonSigner,
					authority: "solana",
					authorityAddress: publicKey,
				}
			: {
					...commonSigner,
					algorithm: options.signing,
					publicKey,
					currentPublicKey: null,
					keyIdentity: getPasskeyWalletAlgorithmAdapter(options.signing).rootIdentityFromPublicKey(
						publicKey,
					),
					rootIdentity: getPasskeyWalletAlgorithmAdapter(options.signing).rootIdentityFromPublicKey(
						publicKey,
					),
					publicKeyHash: null,
					preparedVerifyingKey: new Uint8Array(),
				},
		permission: native
			? { ...permission, authority: "solana", authorityAddress: publicKey }
			: { ...permission, algorithm: options.signing },
		policyAddress: new PublicKey(pdas.policyAddress).toBase58(),
		controlAddress: new PublicKey(pdas.controlAddress).toBase58(),
		controlEpoch: 0n,
		chainTime: 10n,
		observedSlot: 1n,
		walletNonce: 1n,
		executable: true,
	} as PasskeyWalletPermissionSnapshot | PasskeyWalletNativePermissionSnapshot;
	let currentIdentity = identity;
	let clientOptions!: PasskeyWalletClientOptions;
	let beforeBroadcastValidation: (() => Promise<void>) | undefined;
	const writes: AccountGrantRecord[] = [];
	const broadcasts = vi.fn(async () => transactionIntent().signature);
	const logs = [
		"Program 11111111111111111111111111111111 invoke [2]",
		"Program 11111111111111111111111111111111 success",
	];
	const credentials = {
		create: vi.fn(),
		get: vi.fn(
			async (_input?: CredentialRequestOptions) =>
				({
					type: "public-key",
					id: "BAUG",
					rawId: Uint8Array.of(4, 5, 6).buffer,
					response: {
						authenticatorData: Uint8Array.of(7).buffer,
						clientDataJSON: Uint8Array.of(8).buffer,
						signature: Uint8Array.of(9).buffer,
					},
				}) as unknown as PublicKeyCredential,
		),
	};
	const softwareProofs: {
		algorithm: string;
		signerAddress: string;
		signature: Uint8Array;
		message: Uint8Array;
	}[] = [];
	const execute = vi.fn(async (input: Parameters<PasskeyWalletClient["execute"]>[0]) => {
		if (input.authorization.kind !== "grant" || input.authorization.proof.kind !== "signature")
			throw new Error("Expected signature grant authorization");
		const signer = input.authorization.proof.signer;
		if (signer.signAssertion) {
			const message = new Uint8Array(69).fill(42);
			const signature = await signer.signAssertion(message, input.signal);
			softwareProofs.push({
				algorithm: signer.algorithm,
				signerAddress: signer.signerAddress!,
				signature,
				message,
			});
		} else
			await signer.requestAssertion!({
				algorithm: signer.algorithm,
				challenge: Uint8Array.of(42),
				rpId,
				origin,
				...(input.signal ? { signal: input.signal } : {}),
			});
		await clientOptions.beforeTransactionSubmit!(transactionIntent());
		await beforeBroadcastValidation?.();
		await clientOptions.beforeTransactionBroadcast?.(transactionIntent());
		return broadcasts();
	});
	const client = {
		walletStateAddress: binding.walletAddress,
		vaultAddress: binding.address,
		programAddress: binding.programAddress,
		getPermissionGrant: vi.fn(async () => snapshot),
		getNativePermissionGrant: vi.fn(async () => snapshot),
		preflight: vi.fn(async () => ({
			allowed: true,
			permission: snapshot,
			observedSlot: 1n,
			chainTime: 10n,
		})),
		execute,
		reconcileTransaction: vi.fn(async () => "confirmed" as "confirmed" | "pending" | "failed"),
		revokeScopedSigners: vi.fn(),
		revokeSigner: vi.fn(),
	} as unknown as PasskeyWalletClient;
	const deps: AccountProgramGrantDependencies = {
		network: "localnet",
		rpcUrl: "/__vegakey/localnet/rpc",
		origin,
		store: {
			read: vi.fn(async () => structuredClone(stored)),
			write: vi.fn(async (_scope, record) => {
				stored = structuredClone(record);
				writes.push(structuredClone(record));
			}),
		},
		getSession: vi.fn(async () => currentIdentity),
		getWallet: vi.fn(async () => structuredClone(binding)),
		lock: async (_name, _signal, action) => action(),
		credentials,
		fetch: vi.fn(async (_url, init) => {
			if (init?.body) {
				const request = JSON.parse(String(init.body)) as { id: number; method: string };
				const result =
					request.method === "getGenesisHash"
						? binding.genesisHash
						: request.method === "getBalance"
							? { context: { slot: Number(snapshot.observedSlot) }, value: 20_000_000_000 }
							: request.method === "getTransaction"
								? { meta: { err: null, logMessages: logs } }
								: null;
				return Response.json({ jsonrpc: "2.0", id: request.id, result });
			}
			return Response.json({
				rpcPath: "/__vegakey/localnet/rpc",
				sponsorshipPath: "/__vegakey/localnet/sponsorship",
				programAddress: binding.programAddress,
				genesisHash: binding.genesisHash,
			});
		}),
		createClient: vi.fn(async (value) => {
			clientOptions = value;
			return client;
		}),
		createDelegate: vi.fn(),
		selectPrfBinding: vi.fn(async () => structuredClone(protectorBinding)),
		createSponsor: vi.fn(async () => ({ address: address(30), signTransaction: vi.fn() })),
		connection: vi.fn(() => ({
			getBalance: vi.fn(
				async () => 20_000_000_000n as Awaited<ReturnType<Connection["getBalance"]>>,
			),
			requestAirdrop: vi.fn(),
			getSignatureStatuses: vi.fn(async () => ({
				context: { slot: 1n },
				value: [
					{ slot: 1n, confirmations: null, err: null, confirmationStatus: "finalized" as const },
				],
			})),
			getAccountInfo: vi.fn(async () => null),
		})),
	};
	return {
		deps,
		client,
		execute,
		softwareProofs,
		credentials,
		broadcasts,
		writes,
		binding,
		saved,
		options,
		policy,
		allocation,
		authority,
		signerAddress,
		logs,
		input: () => ({ options, expectedIdentity: identity, signerAddress, signal: signal() }),
		submit: () => ({
			options,
			expectedIdentity: identity,
			signerAddress,
			signal: signal(),
			mode: "single" as const,
			recipient,
			amountSol: "0.01",
			scenario: "valid" as const,
		}),
		stored: () => stored,
		snapshot: () => snapshot,
		setSnapshot: (value: typeof snapshot) => {
			snapshot = value;
		},
		clientOptions: () => clientOptions,
		setBeforeBroadcastValidation: (action: () => Promise<void>) => {
			beforeBroadcastValidation = action;
		},
		switchIdentity: () => {
			currentIdentity = { ...identity, id: "account-b" };
		},
	};
}

describe("read-only saved burner catalog", () => {
	async function burnerFixture() {
		const f = await fixture();
		Object.assign(f.saved, await createBurnerDelegate(PasskeyWalletAlgorithm.Falcon512, signal()));
		delete f.saved.credentialId;
		f.options.signing = PasskeyWalletAlgorithm.Falcon512;
		f.options.keySource = "burner";
		return f;
	}

	it("lists different algorithms and policies using only immutable public option copies", async () => {
		const f = await burnerFixture();
		const second = await Keypair.generate();
		const secondAddress = second.publicKey.toBase58();
		const secondOptions: PlaygroundGrantOptions = {
			signing: PasskeyWalletAlgorithm.MlDsa44,
			keySource: "burner",
			permission: "sol-budget",
			duration: "24h",
			transactionLimit: "unlimited",
		};
		f.stored().completed[secondAddress] = {
			...f.saved,
			...(await createBurnerDelegate(PasskeyWalletAlgorithm.MlDsa44, signal())),
			signerSecret: second.secretKey,
			options: { ...secondOptions },
		};
		// Unknown persisted fields must never ride along on the returned options.
		Object.assign(f.saved.options, { secretKey: f.saved.secretKey, credentialId: "private" });
		const before = structuredClone(f.stored());
		const result = await createGrantExecutionService(f.deps).listBurners(f.input());
		expect(result).toEqual([
			{
				signerAddress: f.signerAddress,
				hasGrant: true,
				options: {
					signing: PasskeyWalletAlgorithm.Falcon512,
					keySource: "burner",
					permission: "sol-recipient-budget",
					recipient,
					duration: "1h",
					transactionLimit: "10",
				},
			},
			{ signerAddress: secondAddress, options: secondOptions, hasGrant: true },
		]);
		expect(Object.isFrozen(result)).toBe(true);
		expect(Object.isFrozen(result[0])).toBe(true);
		expect(Object.isFrozen(result[0]!.options)).toBe(true);
		expect(f.stored()).toEqual(before);
		f.saved.options.duration = "7d";
		expect(result[0]!.options.duration).toBe("1h");
		expect(f.deps.store.read).toHaveBeenCalledExactlyOnceWith(
			JSON.stringify([
				origin,
				identity.id,
				f.binding.genesisHash,
				f.binding.programAddress,
				f.binding.walletAddress,
			]),
		);
		for (const fn of [
			f.deps.store.write,
			f.deps.createDelegate,
			f.deps.createClient,
			f.deps.createSponsor,
			f.deps.connection,
			f.deps.fetch,
			f.credentials.get,
			f.credentials.create,
			f.execute,
			f.broadcasts,
			f.client.reconcileTransaction,
		])
			expect(fn).not.toHaveBeenCalled();
		await expect(
			createGrantExecutionService(f.deps).refresh({
				...f.input(),
				options: secondOptions,
			}),
		).rejects.toThrow("does not match");
		expect(f.credentials.get).not.toHaveBeenCalled();
	});

	it("excludes legacy plaintext, passkey and native records", async () => {
		const f = await burnerFixture();
		const legacy = structuredClone(f.saved);
		delete legacy.options.keySource;
		f.stored().completed[address(61)] = legacy;
		const passkey = await fixture();
		f.stored().completed[passkey.signerAddress] = passkey.saved;
		const native = await fixture(true);
		f.stored().completed[native.signerAddress] = native.saved;
		f.stored().ongoing = legacy;
		delete f.stored().completed[f.signerAddress];
		const before = structuredClone(f.stored());
		expect(await createGrantExecutionService(f.deps).listBurners(f.input())).toEqual([]);
		expect(f.stored()).toEqual(before);
		expect(f.deps.store.write).not.toHaveBeenCalled();
	});

	it.each(["custody", "allocation"] as const)(
		"rejects malformed ongoing burner %s",
		async (field) => {
			const f = await burnerFixture();
			f.stored().ongoing = structuredClone(f.saved);
			delete f.stored().completed[f.signerAddress];
			if (field === "custody") delete f.stored().ongoing!.secretKey;
			else f.stored().ongoing!.signerSecret = new Uint8Array(64);
			await expect(createGrantExecutionService(f.deps).listBurners(f.input())).rejects.toThrow();
			expect(f.deps.store.write).not.toHaveBeenCalled();
		},
	);

	it("includes ongoing burner custody without a grant and keeps it unavailable to execution", async () => {
		const f = await burnerFixture();
		f.stored().ongoing = structuredClone(f.saved);
		delete f.stored().completed[f.signerAddress];
		const service = createGrantExecutionService(f.deps);
		expect(await service.listBurners(f.input())).toEqual([
			{ signerAddress: f.signerAddress, options: f.options, hasGrant: false },
		]);
		expect(await service.refresh(f.input())).toBeNull();
		expect((await service.submit(f.submit())).status).toBe("client-blocked");
		expect(f.deps.fetch).not.toHaveBeenCalled();
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.deps.store.write).not.toHaveBeenCalled();
	});

	it("deduplicates ongoing custody with completed grants taking precedence", async () => {
		const f = await burnerFixture();
		f.stored().ongoing = structuredClone(f.saved);
		f.stored().ongoing!.options.duration = "7d";
		expect(await createGrantExecutionService(f.deps).listBurners(f.input())).toEqual([
			{ signerAddress: f.signerAddress, options: f.options, hasGrant: true },
		]);
	});

	it("includes explicit Winternitz custody without opening either key journal", async () => {
		const f = await burnerFixture();
		f.options.signing = PasskeyWalletAlgorithm.Winternitz;
		f.saved.publicKey = Uint8Array.of(0, ...new Uint8Array(40).fill(7));
		f.saved.winternitzKeyHandle = "burner-journal";
		delete f.saved.secretKey;
		const store = { read: vi.fn(), create: vi.fn(), write: vi.fn() };
		f.deps.winternitz = { store, burnerStore: store };
		expect(await createGrantExecutionService(f.deps).listBurners(f.input())).toEqual([
			{ signerAddress: f.signerAddress, options: f.options, hasGrant: true },
		]);
		for (const fn of Object.values(store)) expect(fn).not.toHaveBeenCalled();
	});

	it.each([
		"binding",
		"version",
		"completed",
		"algorithm",
		"custody",
		"allocation",
		"policy",
	] as const)("rejects malformed completed %s without returning a selection", async (field) => {
		const f = await burnerFixture();
		if (field === "binding") f.stored().binding = "foreign-wallet";
		if (field === "version") Object.assign(f.stored(), { version: 2 });
		if (field === "completed") Object.assign(f.stored(), { completed: [] });
		if (field === "algorithm") f.options.signing = PasskeyWalletAlgorithm.MlDsa44;
		if (field === "custody") f.saved.credentialId = "BAUG";
		if (field === "allocation") f.saved.signerSecret = (await Keypair.generate()).secretKey;
		if (field === "policy") f.saved.policy = Uint8Array.of(255);
		await expect(createGrantExecutionService(f.deps).listBurners(f.input())).rejects.toThrow();
		expect(f.deps.store.write).not.toHaveBeenCalled();
		expect(f.deps.fetch).not.toHaveBeenCalled();
		expect(f.credentials.get).not.toHaveBeenCalled();
	});

	it("rejects the wrong displayed account before opening storage", async () => {
		const f = await burnerFixture();
		await expect(
			createGrantExecutionService(f.deps).listBurners({
				signal: signal(),
				expectedIdentity: { ...identity, id: "other-account" },
			}),
		).rejects.toThrow("changed");
		expect(f.deps.store.read).not.toHaveBeenCalled();
	});

	it("rejects a wallet belonging to another account before opening storage", async () => {
		const f = await burnerFixture();
		f.binding.accountId = "other-account";
		await expect(createGrantExecutionService(f.deps).listBurners(f.input())).rejects.toThrow(
			"changed",
		);
		expect(f.deps.store.read).not.toHaveBeenCalled();
	});

	it.each(["identity", "wallet", "root", "network", "origin", "abort"] as const)(
		"withholds metadata when %s changes during the store read",
		async (field) => {
			const f = await burnerFixture();
			const controller = new AbortController();
			const read = f.deps.store.read;
			f.deps.store.read = async (scope) => {
				const value = await read(scope);
				if (field === "identity") f.switchIdentity();
				if (field === "wallet") f.binding.walletAddress = address(60);
				if (field === "root") f.binding.credentialId = "BwgJ";
				if (field === "network") f.deps.network = "devnet";
				if (field === "origin") f.deps.origin = "https://other.vegakey.localhost";
				if (field === "abort") controller.abort(new Error("cancelled"));
				return value;
			};
			await expect(
				createGrantExecutionService(f.deps).listBurners({
					expectedIdentity: identity,
					signal: controller.signal,
				}),
			).rejects.toThrow(field === "abort" ? "cancelled" : "changed");
			expect(f.deps.fetch).not.toHaveBeenCalled();
			expect(f.deps.store.write).not.toHaveBeenCalled();
		},
	);

	it("rejects account changes during wallet resolution or lock release", async () => {
		for (const boundary of ["wallet", "release"] as const) {
			const f = await burnerFixture();
			if (boundary === "wallet") {
				const getWallet = f.deps.getWallet;
				f.deps.getWallet = async (input) => {
					const value = await getWallet(input);
					f.switchIdentity();
					return value;
				};
			} else {
				f.deps.lock = async (_name, _signal, action) => {
					const result = await action();
					f.switchIdentity();
					return result;
				};
			}
			await expect(createGrantExecutionService(f.deps).listBurners(f.input())).rejects.toThrow(
				"changed",
			);
		}
	});

	it("handles absent storage and pre-aborted requests without writes", async () => {
		const f = await burnerFixture();
		vi.mocked(f.deps.store.read).mockResolvedValue(null);
		expect(await createGrantExecutionService(f.deps).listBurners(f.input())).toEqual([]);
		vi.mocked(f.deps.getSession).mockClear();
		const controller = new AbortController();
		controller.abort(new Error("cancelled"));
		await expect(
			createGrantExecutionService(f.deps).listBurners({ signal: controller.signal }),
		).rejects.toThrow("cancelled");
		expect(f.deps.getSession).not.toHaveBeenCalled();
		expect(f.deps.store.write).not.toHaveBeenCalled();
	});
});

describe("grant execution custody and transaction recovery", () => {
	it("reports a nonexecutable active grant as exhausted before requesting a proof", async () => {
		const f = await fixture();
		const value = f.snapshot() as PasskeyWalletPermissionSnapshot;
		f.setSnapshot({
			...value,
			executable: false,
			permission: { ...value.permission, remainingNative: 0n },
		});
		const service = createGrantExecutionService(f.deps);
		expect(await service.refresh(f.input())).toMatchObject({
			status: "exhausted",
			executable: false,
		});
		expect((await service.submit(f.submit())).status).toBe("client-blocked");
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.execute).not.toHaveBeenCalled();
	});

	it("rejects a balance observed before the finalized grant snapshot", async () => {
		const f = await fixture();
		const rpc = f.deps.fetch;
		f.deps.fetch = vi.fn(async (url, init) => {
			const request = init?.body
				? (JSON.parse(String(init.body)) as { id: number; method: string; params: unknown[] })
				: undefined;
			if (request?.method === "getBalance") {
				expect(request.params[1]).toMatchObject({
					commitment: "finalized",
					minContextSlot: Number(f.snapshot().observedSlot),
				});
				return Response.json({
					jsonrpc: "2.0",
					id: request.id,
					result: { context: { slot: 0 }, value: 20_000_000_000 },
				});
			}
			return rpc(url, init);
		});
		await expect(createGrantExecutionService(f.deps).refresh(f.input())).rejects.toThrow(
			"RPC returned an invalid vault balance",
		);
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.execute).not.toHaveBeenCalled();
	});

	it("loads the exact completed grant and its current finalized counters without signing", async () => {
		const f = await fixture();
		const result = await createGrantExecutionService(f.deps).refresh(f.input());
		expect(result).toMatchObject({
			signerAddress: f.signerAddress,
			vaultAddress: f.binding.address,
			remainingNative: 10_000_000_000n,
			remainingTransactions: 10n,
			sequence: 0n,
		});
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.broadcasts).not.toHaveBeenCalled();
	});

	it.each(["single", "batch"] as const)(
		"executes a valid %s through the selected delegate without root approval",
		async (mode) => {
			const f = await fixture();
			const result = await createGrantExecutionService(f.deps).submit({ ...f.submit(), mode });
			expect(result.status).toBe("finalized");
			expect(f.execute).toHaveBeenCalledOnce();
			expect(f.execute.mock.calls[0]![0].instructions).toHaveLength(mode === "single" ? 1 : 2);
			expect(f.broadcasts).toHaveBeenCalledOnce();
			expect(f.credentials.get).toHaveBeenCalledOnce();
			expect(f.credentials.get.mock.calls[0]![0]).toMatchObject({
				publicKey: {
					allowCredentials: [{ type: "public-key", id: Uint8Array.of(4, 5, 6) }],
					userVerification: "required",
				},
			});
			expect(f.deps.createDelegate).not.toHaveBeenCalled();
			expect(f.writes.some((record) => record.intent?.kind === "execute")).toBe(true);
		},
	);

	for (const change of ["identity", "binding"] as const) {
		const mutate = (f: Awaited<ReturnType<typeof fixture>>) => {
			if (change === "identity") f.switchIdentity();
			else f.binding.credentialId = "BwgJ";
		};
		it(`blocks broadcast if ${change} changes while the delegate proof is open`, async () => {
			const f = await fixture();
			const get = f.credentials.get.getMockImplementation()!;
			f.credentials.get.mockImplementation(async () => {
				mutate(f);
				return get();
			});
			const result = await createGrantExecutionService(f.deps).submit(f.submit());
			expect(result.status).toBe("client-blocked");
			expect(f.broadcasts).not.toHaveBeenCalled();
			expect(f.stored().intent).toBeUndefined();
		});
		it(`preserves the signed intent if ${change} changes during its durable write`, async () => {
			const f = await fixture();
			const write = f.deps.store.write;
			f.deps.store.write = async (scope, record) => {
				await write(scope, record);
				if (record.intent) mutate(f);
			};
			await createGrantExecutionService(f.deps).submit(f.submit());
			expect(f.broadcasts).not.toHaveBeenCalled();
			expect(f.stored().intent).toMatchObject(transactionIntent());
		});
		it(`blocks broadcast if ${change} changes during final SDK validation after journaling`, async () => {
			const f = await fixture();
			f.setBeforeBroadcastValidation(async () => {
				mutate(f);
			});
			await createGrantExecutionService(f.deps).submit(f.submit());
			expect(f.credentials.get).toHaveBeenCalledOnce();
			expect(f.writes.some((record) => record.intent?.kind === "execute")).toBe(true);
			expect(f.stored().intent).toMatchObject(transactionIntent());
			expect(f.broadcasts).not.toHaveBeenCalled();
		});
	}

	it("does not broadcast when the durable intent write fails", async () => {
		const f = await fixture();
		f.deps.store.write = vi.fn(async () => {
			throw new Error("storage did not commit");
		});
		await createGrantExecutionService(f.deps).submit(f.submit());
		expect(f.broadcasts).not.toHaveBeenCalled();
		expect(f.stored().intent).toBeUndefined();
	});

	it("blocks a new proof while an exact retained transaction is pending", async () => {
		const f = await fixture();
		f.stored().intent = transactionIntent();
		vi.mocked(f.client.reconcileTransaction).mockResolvedValue("pending");
		const result = await createGrantExecutionService(f.deps).submit(f.submit());
		expect(result.status).toBe("unknown");
		expect(result.signature).toBe(transactionIntent().signature);
		expect(f.client.reconcileTransaction).toHaveBeenCalledWith(
			expect.objectContaining({
				signature: transactionIntent().signature,
				lastValidBlockHeight: 99n,
				requiredCommitment: "finalized",
			}),
		);
		expect(f.stored().intent).toMatchObject(transactionIntent());
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.execute).not.toHaveBeenCalled();
	});

	it("keeps an unknown broadcast outcome for reload recovery instead of signing another execution", async () => {
		const f = await fixture();
		f.broadcasts.mockRejectedValue(new Error("RPC disconnected after submission"));
		vi.mocked(f.client.reconcileTransaction).mockResolvedValue("pending");
		const first = await createGrantExecutionService(f.deps).submit(f.submit());
		expect(first.status).toBe("unknown");
		expect(first.signature).toBe(transactionIntent().signature);
		expect(f.stored().intent).toMatchObject(transactionIntent());
		await createGrantExecutionService(f.deps).submit(f.submit());
		expect(f.execute).toHaveBeenCalledOnce();
		expect(f.credentials.get).toHaveBeenCalledOnce();
	});

	it.each(["getTransaction", "getBalance"])(
		"retains the receipt if %s fails after confirmed execution and recovers without another proof",
		async (method) => {
			const f = await fixture();
			const rpc = f.deps.fetch;
			let readFails = true;
			f.deps.fetch = vi.fn(async (url, init) => {
				const request = init?.body
					? (JSON.parse(String(init.body)) as { method: string })
					: undefined;
				if (readFails && f.broadcasts.mock.calls.length > 0 && request?.method === method)
					throw new Error("Receipt read unavailable");
				return rpc(url, init);
			});
			const first = await createGrantExecutionService(f.deps).submit(f.submit());
			expect(first.status).toBe("finalized");
			expect(first.signature).toBe(transactionIntent().signature);
			expect(f.stored().intent).toMatchObject(transactionIntent());
			readFails = false;
			const recovered = await createGrantExecutionService(f.deps).submit(f.submit());
			expect(recovered.status).toBe("finalized");
			expect(recovered.signature).toBe(transactionIntent().signature);
			expect(recovered.logs).toEqual(f.logs);
			expect(f.stored().intent).toBeUndefined();
			expect(f.execute).toHaveBeenCalledOnce();
			expect(f.credentials.get).toHaveBeenCalledOnce();
			expect(f.broadcasts).toHaveBeenCalledOnce();
		},
	);

	it("recovers a confirmed saved execution without signing the requested transfer again", async () => {
		const f = await fixture();
		f.stored().intent = transactionIntent();
		vi.mocked(f.client.reconcileTransaction).mockResolvedValue("confirmed");
		const result = await createGrantExecutionService(f.deps).submit(f.submit());
		expect(result.status).toBe("finalized");
		expect(result.signature).toBe(transactionIntent().signature);
		expect(result.logs).toEqual(f.logs);
		expect(f.stored().intent).toBeUndefined();
		expect(f.execute).not.toHaveBeenCalled();
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.broadcasts).not.toHaveBeenCalled();
	});

	it("recovers an execution journal with the historical custody-free options key", async () => {
		const f = await fixture();
		// Literal pre-burner metadata must remain readable after the upgrade.
		f.stored().intent = Object.assign(transactionIntent(), {
			execution: {
				signature: transactionIntent().signature,
				signerAddress: f.signerAddress,
				optionsKey: JSON.stringify(["es256", "sol-recipient-budget", "1h", "10", recipient]),
			},
		});
		vi.mocked(f.client.reconcileTransaction).mockResolvedValue("confirmed");
		const result = await createGrantExecutionService(f.deps).submit(f.submit());
		expect(result.status).toBe("finalized");
		expect(result.signature).toBe(transactionIntent().signature);
		expect(f.stored().intent).toBeUndefined();
		expect(f.execute).not.toHaveBeenCalled();
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.broadcasts).not.toHaveBeenCalled();
	});

	it("returns a recovered terminal receipt during refresh without signing or broadcasting", async () => {
		const f = await fixture();
		await withGrantExecutionContext(f.deps, f.input(), "execute", async (context) =>
			context.journal(transactionIntent()),
		);
		const result = await createGrantExecutionService(f.deps).refresh(f.input());
		expect(result?.signerAddress).toBe(f.signerAddress);
		expect(result?.receipt).toMatchObject({
			status: "finalized",
			signature: transactionIntent().signature,
			logs: f.logs,
			after: { signerAddress: f.signerAddress },
		});
		expect(f.stored().intent).toMatchObject(transactionIntent());
		const acknowledged = await createGrantExecutionService(f.deps).submit(f.submit());
		expect(acknowledged.signature).toBe(transactionIntent().signature);
		expect(f.stored().intent).toBeUndefined();
		expect(f.execute).not.toHaveBeenCalled();
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.broadcasts).not.toHaveBeenCalled();
	});

	it.each(["identity changes", "session read fails"])(
		"preserves the recovered receipt if %s after clearing a post-broadcast error",
		async (change) => {
			const f = await fixture();
			f.broadcasts.mockRejectedValue(new Error("RPC disconnected after submission"));
			const write = f.deps.store.write;
			f.deps.store.write = async (scope, record) => {
				await write(scope, record);
				if (!record.intent && f.broadcasts.mock.calls.length > 0) {
					if (change === "identity changes") f.switchIdentity();
					else
						f.deps.getSession = vi.fn(async () => {
							throw new Error("Session read unavailable");
						});
				}
			};
			const result = await createGrantExecutionService(f.deps).submit(f.submit());
			expect(result.status).toBe("finalized");
			expect(result.signature).toBe(transactionIntent().signature);
			expect(result.before).toBeUndefined();
			expect(result.after).toBeUndefined();
			expect(f.stored().intent).toBeUndefined();
			expect(f.credentials.get).toHaveBeenCalledOnce();
			expect(f.broadcasts).toHaveBeenCalledOnce();
		},
	);

	it("retains another grant's terminal receipt if refresh cannot load the selected grant", async () => {
		const f = await fixture();
		await withGrantExecutionContext(f.deps, f.input(), "execute", async (context) =>
			context.journal(transactionIntent()),
		);
		const other = await fixture();
		f.stored().completed[other.signerAddress] = other.saved;
		f.setSnapshot(other.snapshot());
		vi.mocked(f.client.getPermissionGrant).mockRejectedValueOnce(new Error("Snapshot unavailable"));
		const service = createGrantExecutionService(f.deps);
		await expect(
			service.refresh({ ...f.input(), signerAddress: other.signerAddress }),
		).rejects.toThrow("Snapshot unavailable");
		expect(f.stored().intent).toMatchObject(transactionIntent());
		const recovered = await service.submit({ ...f.submit(), signerAddress: other.signerAddress });
		expect(recovered.signature).toBe(transactionIntent().signature);
		expect(recovered.before).toBeUndefined();
		expect(recovered.after).toBeUndefined();
		expect(f.stored().intent).toBeUndefined();
		expect(f.execute).not.toHaveBeenCalled();
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.broadcasts).not.toHaveBeenCalled();
	});

	it("does not attribute another signer's retained execution to the currently selected grant", async () => {
		const f = await fixture();
		await withGrantExecutionContext(f.deps, f.input(), "execute", async (context) =>
			context.journal(transactionIntent()),
		);
		const other = await fixture();
		f.stored().completed[other.signerAddress] = other.saved;
		f.setSnapshot(other.snapshot());
		const result = await createGrantExecutionService(f.deps).submit({
			...f.submit(),
			signerAddress: other.signerAddress,
		});
		expect(result.status).toBe("finalized");
		expect(result.signature).toBe(transactionIntent().signature);
		expect(result.after?.signerAddress).not.toBe(other.signerAddress);
		expect(result.before?.signerAddress).not.toBe(other.signerAddress);
		expect(f.execute).not.toHaveBeenCalled();
		expect(f.credentials.get).not.toHaveBeenCalled();
	});

	it("never falls back to root execution after the delegate refuses its proof", async () => {
		const f = await fixture();
		f.credentials.get.mockRejectedValue(new DOMException("Cancelled", "NotAllowedError"));
		const result = await createGrantExecutionService(f.deps).submit(f.submit());
		expect(result.status).toBe("client-blocked");
		expect(f.credentials.get).toHaveBeenCalledOnce();
		expect(f.broadcasts).not.toHaveBeenCalled();
	});

	it("reports counters from a fresh post-execution read", async () => {
		const f = await fixture();
		const execute = f.execute.getMockImplementation()!;
		f.execute.mockImplementation(async (input) => {
			const signature = await execute(input);
			const snapshot = f.snapshot() as PasskeyWalletPermissionSnapshot;
			f.setSnapshot({
				...snapshot,
				observedSlot: 48n,
				permission: {
					...snapshot.permission,
					sequence: 7n,
					remainingNative: 123n,
					remainingTransactions: 2n,
				},
			});
			return signature;
		});
		const result = await createGrantExecutionService(f.deps).submit(f.submit());
		expect(result.before).toMatchObject({ sequence: 0n, remainingNative: 10_000_000_000n });
		expect(result.after).toMatchObject({
			sequence: 7n,
			remainingNative: 123n,
			remainingTransactions: 2n,
			observedSlot: 48n,
		});
		expect(f.client.getPermissionGrant).toHaveBeenCalledTimes(2);
	});

	it("classifies an actual program simulation log separately from a client block", async () => {
		const f = await fixture();
		const logs = [
			"Program 11111111111111111111111111111111 invoke [2]",
			"Program 11111111111111111111111111111111 failed: custom program error: 0x1",
		];
		f.execute.mockRejectedValue(
			Object.assign(new Error("Transaction simulation failed"), { logs }),
		);
		const result = await createGrantExecutionService(f.deps).submit(f.submit());
		expect(result.status).toBe("simulation-rejected");
		expect(result.logs).toEqual(logs);
		expect(result.cpiPrograms).toContain("11111111111111111111111111111111");
		expect(f.broadcasts).not.toHaveBeenCalled();
		expect(f.stored().intent).toBeUndefined();
	});

	it("does not invent program logs for invalid client input", async () => {
		const f = await fixture();
		const result = await createGrantExecutionService(f.deps).submit({
			...f.submit(),
			amountSol: "invalid",
		});
		expect(result.status).toBe("client-blocked");
		expect(result.logs).toEqual([]);
		expect(result.cpiPrograms).toEqual([]);
		expect(f.execute).not.toHaveBeenCalled();
		expect(f.credentials.get).not.toHaveBeenCalled();
	});
});

describe("native runtime signing and owner revocation", () => {
	it("preserves a raw program receipt if the account changes after clearing its journal", async () => {
		const f = await fixture(true, PLAYGROUND_GRANT_WALLET_PROGRAM.toBase58());
		const rpc = f.deps.fetch;
		let submittedSignature: string | undefined;
		let simulations = 0;
		f.deps.fetch = vi.fn(async (url, init) => {
			if (String(url).endsWith("/grant-caller/config"))
				return Response.json({
					walletProgramAddress: f.binding.programAddress,
					genesisHash: f.binding.genesisHash,
					permissionless: true,
					sha256: "a".repeat(64),
					programAddress: address(42),
				});
			const request = init?.body
				? (JSON.parse(String(init.body)) as { id: number; method: string; params: unknown[] })
				: undefined;
			if (request?.method === "getLatestBlockhash")
				return Response.json({
					jsonrpc: "2.0",
					id: request.id,
					result: { value: { blockhash: address(41), lastValidBlockHeight: 99 } },
				});
			if (request?.method === "simulateTransaction") {
				const wire = Uint8Array.from(atob(String(request.params[0])), (value) =>
					value.charCodeAt(0),
				);
				const transaction = VersionedTransaction.deserialize(wire);
				for (const [index, signature] of transaction.signatures.entries())
					await expect(
						transaction.message.staticAccountKeys[index]!.verifySignature(
							signature,
							transaction.message.serialize(),
						),
					).resolves.toBe(true);
				simulations++;
				return Response.json({
					jsonrpc: "2.0",
					id: request.id,
					result: { value: { err: null, logs: f.logs } },
				});
			}
			if (request?.method === "sendTransaction") {
				const intent = f.stored().intent!;
				expect(request.params[0]).toBe(base64(intent.transaction));
				submittedSignature = intent.signature;
				return Response.json({ jsonrpc: "2.0", id: request.id, result: submittedSignature });
			}
			return rpc(url, init);
		});
		const dependencies = vi
			.spyOn(accountGrantModule, "createAccountProgramGrantDependencies")
			.mockResolvedValue(f.deps);
		let program: { address: string };
		try {
			program = await prepareLocalGrantExecutionProgram("localnet");
		} finally {
			dependencies.mockRestore();
		}
		f.options.authority = { kind: "solana", address: program.address };
		const publicKey = new PublicKey(program.address).toBytes();
		Object.assign(f.saved, { publicKey });
		const value = f.snapshot() as PasskeyWalletNativePermissionSnapshot;
		f.setSnapshot({
			...value,
			signer: { ...value.signer, authorityAddress: publicKey },
			permission: { ...value.permission, authorityAddress: publicKey },
		});
		const write = f.deps.store.write;
		f.deps.store.write = async (scope, record) => {
			await write(scope, record);
			if (!record.intent && submittedSignature) f.switchIdentity();
		};
		const result = await createGrantExecutionService(f.deps).submit(f.submit());
		expect(simulations, result.message).toBe(1);
		expect(submittedSignature).toBeDefined();
		expect(result.status).toBe("finalized");
		expect(result.signature).toBe(submittedSignature);
		expect(result.before).toBeUndefined();
		expect(result.after).toBeUndefined();
		expect(f.stored().intent).toBeUndefined();
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.client.execute).not.toHaveBeenCalled();
	});

	it.each([true, false])(
		"uses verified signed bytes at the native simulation boundary (rejected: %s)",
		async (rejected) => {
			const f = await fixture(true);
			const dependencies = vi
				.spyOn(accountGrantModule, "createAccountProgramGrantDependencies")
				.mockResolvedValue(f.deps);
			try {
				await prepareLocalGrantExecutionWallet("localnet");
			} finally {
				dependencies.mockRestore();
			}
			const rpc = f.deps.fetch;
			const simulated: Uint8Array[] = [];
			const submitted: string[] = [];
			const logs = [
				`Program ${f.binding.programAddress} invoke [1]`,
				`Program ${f.binding.programAddress} ${rejected ? "failed: custom program error: 0x1" : "success"}`,
			];
			f.deps.fetch = vi.fn(async (url, init) => {
				const request = init?.body
					? (JSON.parse(String(init.body)) as { id: number; method: string; params: unknown[] })
					: undefined;
				if (request?.method === "getLatestBlockhash")
					return Response.json({
						jsonrpc: "2.0",
						id: request.id,
						result: {
							context: { slot: 1 },
							value: { blockhash: address(41), lastValidBlockHeight: 99 },
						},
					});
				if (request?.method === "simulateTransaction") {
					expect(request.params[1]).toMatchObject({
						encoding: "base64",
						sigVerify: true,
						commitment: "confirmed",
					});
					const wire = Uint8Array.from(atob(String(request.params[0])), (value) =>
						value.charCodeAt(0),
					);
					const transaction = VersionedTransaction.deserialize(wire);
					expect(transaction.version).toBe(1);
					for (const [index, signature] of transaction.signatures.entries()) {
						await expect(
							transaction.message.staticAccountKeys[index]!.verifySignature(
								signature,
								transaction.message.serialize(),
							),
						).resolves.toBe(true);
					}
					simulated.push(wire);
					return Response.json({
						jsonrpc: "2.0",
						id: request.id,
						result: {
							value: { err: rejected ? { InstructionError: [0, { Custom: 1 }] } : null, logs },
						},
					});
				}
				if (request?.method === "sendTransaction") submitted.push(String(request.params[0]));
				return rpc(url, init);
			});
			const authoritySigner = {
				address: f.authority.publicKey.toBase58(),
				signTransaction: vi.fn(async (wire: Uint8Array) => {
					const transaction = VersionedTransaction.deserialize(wire);
					await transaction.sign([f.authority]);
					return transaction.serialize();
				}),
			};
			const result = await createGrantExecutionService({ ...f.deps, authoritySigner }).submit({
				...f.submit(),
				scenario: "stale",
			});
			expect(result.status).toBe(rejected ? "simulation-rejected" : "client-blocked");
			expect(result.logs).toEqual(logs);
			expect(result.cpiPrograms).toEqual([]);
			expect(authoritySigner.signTransaction).toHaveBeenCalledOnce();
			expect(simulated).toHaveLength(1);
			expect(submitted).toEqual([]);
			expect(f.stored().intent).toBeUndefined();
			expect(f.client.execute).not.toHaveBeenCalled();
			expect(f.credentials.get).not.toHaveBeenCalled();
		},
	);

	it.each(["single", "batch"] as const)(
		"uses the enrolled runtime wallet callback for a %s",
		async (mode) => {
			const f = await fixture(true);
			const wire = Uint8Array.of(40, 41, 42);
			const authoritySigner = {
				address: f.authority.publicKey.toBase58(),
				signTransaction: vi.fn(async (bytes: Uint8Array) => bytes),
			};
			vi.mocked(f.client.execute).mockImplementation(async (input) => {
				expect(input.authorization).toEqual({
					kind: "grant",
					proof: { kind: "native", signerAddress: f.signerAddress, authoritySigner },
				});
				expect(input.instructions).toHaveLength(mode === "single" ? 1 : 2);
				expect(input.authority).toBe(f.binding.address);
				await authoritySigner.signTransaction(wire);
				await f.clientOptions().beforeTransactionSubmit!(transactionIntent());
				return f.broadcasts();
			});
			const result = await createGrantExecutionService({ ...f.deps, authoritySigner }).submit({
				...f.submit(),
				mode,
			});
			expect(result.status).toBe("finalized");
			expect(result.logs).toEqual(f.logs);
			expect(authoritySigner.signTransaction).toHaveBeenCalledExactlyOnceWith(wire);
			expect(authoritySigner.address).not.toBe(f.allocation.publicKey.toBase58());
			expect(f.execute).toHaveBeenCalledOnce();
			expect(f.credentials.get).not.toHaveBeenCalled();
			expect(f.credentials.create).not.toHaveBeenCalled();
			expect(f.stored().completed[f.signerAddress]).not.toHaveProperty("secretKey");
		},
	);

	it("blocks native execution without custody of its enrolled runtime signer", async () => {
		const f = await fixture(true);
		const result = await createGrantExecutionService(f.deps).submit(f.submit());
		expect(result.status).toBe("client-blocked");
		expect(result.logs).toEqual([]);
		expect(f.client.execute).not.toHaveBeenCalled();
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.broadcasts).not.toHaveBeenCalled();
	});

	it("revokes the exact scoped record with root approval and refreshes its state", async () => {
		const f = await fixture();
		f.credentials.get.mockResolvedValue({
			type: "public-key",
			id: "AQID",
			rawId: Uint8Array.of(1, 2, 3).buffer,
			response: {
				authenticatorData: Uint8Array.of(7).buffer,
				clientDataJSON: Uint8Array.of(8).buffer,
				signature: Uint8Array.of(9).buffer,
			},
		} as unknown as PublicKeyCredential);
		vi.mocked(f.client.revokeSigner).mockImplementation(async (input) => {
			expect(input.signerAddress).toBe(f.signerAddress);
			await f.clientOptions().requestAssertion!({ challenge: Uint8Array.of(42), rpId, origin });
			await f.clientOptions().beforeTransactionSubmit!({
				...transactionIntent("revokeSigner"),
				requiredCommitment: "confirmed",
			});
			const snapshot = f.snapshot() as PasskeyWalletPermissionSnapshot;
			f.setSnapshot({
				...snapshot,
				signer: { ...snapshot.signer, status: "revoked" },
				permission: { ...snapshot.permission, status: "revoked" },
				executable: false,
			});
			return f.broadcasts();
		});
		const result = await createGrantExecutionService(f.deps).revoke(f.input());
		expect(result.status).toBe("finalized");
		expect(result.after).toMatchObject({ status: "revoked", executable: false });
		expect(f.credentials.get).toHaveBeenCalledOnce();
		expect(f.credentials.get.mock.calls[0]![0]).toMatchObject({
			publicKey: { allowCredentials: [{ type: "public-key", id: Uint8Array.of(1, 2, 3) }] },
		});
		expect(f.execute).not.toHaveBeenCalled();
		expect(f.stored().completed[f.signerAddress]).toBeDefined();
		expect(f.stored().intent).toBeUndefined();
		expect(f.client.reconcileTransaction).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({ requiredCommitment: "finalized" }),
		);
	});
});

describe("saved execution authority validation", () => {
	it("rejects changed finalized policy bytes even when its reported hash still matches", async () => {
		const f = await fixture();
		const snapshot = f.snapshot() as PasskeyWalletPermissionSnapshot;
		const changed = permissions.transfers({
			validFrom: 10n,
			validUntil: 3610n,
			maxTransactions: 10n,
			nativeSol: { total: 1n },
		});
		f.setSnapshot({ ...snapshot, permission: { ...snapshot.permission, policy: changed } });
		const result = await createGrantExecutionService(f.deps).submit(f.submit());
		expect(result.status).toBe("client-blocked");
		expect(f.execute).not.toHaveBeenCalled();
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.broadcasts).not.toHaveBeenCalled();
	});

	it.each(["policy", "algorithm", "allocation", "binding"] as const)(
		"rejects a changed saved %s before requesting a proof",
		async (field) => {
			const f = await fixture();
			if (field === "policy")
				f.saved.policy = (
					await compilePasskeyWalletPermissionPolicy(
						permissions.transfers({
							validFrom: 10n,
							validUntil: 3610n,
							maxTransactions: 10n,
							nativeSol: { total: 1n },
						}),
					)
				).bytes;
			if (field === "algorithm") f.saved.options.signing = PasskeyWalletAlgorithm.Falcon512;
			if (field === "allocation") f.saved.signerSecret = (await Keypair.generate()).secretKey;
			if (field === "binding") f.stored().binding = "another binding";
			const result = await createGrantExecutionService(f.deps).submit(f.submit());
			expect(result.status).toBe("client-blocked");
			expect(f.credentials.get).not.toHaveBeenCalled();
			expect(f.execute).not.toHaveBeenCalled();
			expect(f.broadcasts).not.toHaveBeenCalled();
		},
	);

	it.each(["record", "policy", "secret"] as const)(
		"rejects mismatched native %s authority before signing",
		async (field) => {
			const f = await fixture(true);
			const snapshot = f.snapshot() as PasskeyWalletNativePermissionSnapshot;
			if (field === "record")
				f.setSnapshot({
					...snapshot,
					signer: { ...snapshot.signer, authorityAddress: new PublicKey(address(31)).toBytes() },
				});
			if (field === "policy")
				f.setSnapshot({
					...snapshot,
					permission: {
						...snapshot.permission,
						authorityAddress: new PublicKey(address(31)).toBytes(),
					},
				});
			if (field === "secret") f.saved.secretKey = new Uint8Array(32).fill(1);
			const result = await createGrantExecutionService(f.deps).submit(f.submit());
			expect(result.status).toBe("client-blocked");
			expect(f.client.execute).not.toHaveBeenCalled();
			expect(f.credentials.get).not.toHaveBeenCalled();
		},
	);

	it("refuses ambiguous matching records rather than selecting an arbitrary delegate", async () => {
		const f = await fixture();
		const second = await Keypair.generate();
		f.stored().completed[second.publicKey.toBase58()] = {
			...f.saved,
			signerSecret: second.secretKey,
		};
		const { signerAddress: _selected, ...input } = f.submit();
		const result = await createGrantExecutionService(f.deps).submit(input);
		expect(result.status).toBe("client-blocked");
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.broadcasts).not.toHaveBeenCalled();
	});
});

describe("Winternitz negative execution safety", () => {
	it.each([
		{ scenario: "over-budget" as const },
		{ scenario: "wrong-recipient" as const },
		{ scenario: "stale" as const },
		{ scenario: "wrong-signer" as const },
		{ scenario: "valid" as const, amountSol: "11" },
		{ scenario: "valid" as const, recipient: address(21) },
	])("blocks unsafe input %j before entering the one-time signing callback", async (request) => {
		const f = await fixture();
		f.options.signing = PasskeyWalletAlgorithm.Winternitz;
		f.saved.publicKey = new Uint8Array(41).fill(7);
		delete f.saved.credentialId;
		f.saved.winternitzKeyHandle = "retained-one-time-key";
		f.saved.protection = { version: 1, salt: new Uint8Array(32).fill(8) };
		const snapshot = f.snapshot() as PasskeyWalletPermissionSnapshot;
		f.setSnapshot({
			...snapshot,
			permission: { ...snapshot.permission, algorithm: PasskeyWalletAlgorithm.Winternitz },
			signer: {
				...snapshot.signer,
				algorithm: PasskeyWalletAlgorithm.Winternitz,
				publicKey: f.saved.publicKey,
				currentPublicKey: f.saved.publicKey,
				keyIdentity: f.saved.publicKey,
				rootIdentity: f.saved.publicKey,
			},
		});
		const store = { read: vi.fn(), create: vi.fn(), write: vi.fn() };
		f.deps.winternitz = { store, lock: async (_name, _signal, action) => action() };
		vi.mocked(f.client.preflight).mockResolvedValue({
			allowed: false,
			message: "The approved policy rejects this transfer.",
			permission: snapshot,
			observedSlot: 1n,
			chainTime: 10n,
		});
		const result = await createGrantExecutionService(f.deps).submit({ ...f.submit(), ...request });
		expect(result.status).toBe("client-blocked");
		expect(f.execute).not.toHaveBeenCalled();
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(store.read).not.toHaveBeenCalled();
		expect(store.write).not.toHaveBeenCalled();
		expect(f.broadcasts).not.toHaveBeenCalled();
	});
});

describe("grant execution context boundaries", () => {
	it("pins Devnet grant sponsor discovery to the authenticated account wallet", async () => {
		const f = await fixture();
		f.deps.network = "devnet";
		Object.assign(f.binding, {
			network: "devnet",
			genesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
		});
		f.stored().binding = accountGrantModule.accountGrantExecutionBindings.bindingKey(
			accountGrantModule.accountGrantExecutionBindings.binding(f.binding, "devnet", origin),
		);
		await withGrantExecutionContext(
			f.deps,
			f.input(),
			"execute",
			async (context) => context.sponsor.address,
		);
		expect(f.deps.createSponsor).toHaveBeenCalledExactlyOnceWith({
			url: `${origin}/api/v1/account/wallet/sponsorship`,
			expectedAccountId: f.binding.accountId,
			walletAddress: f.binding.walletAddress,
			signal: expect.any(AbortSignal),
		});
	});
	it("cannot use a delegate callback after releasing its custody lock", async () => {
		const f = await fixture();
		const configuration = await withGrantExecutionContext(
			f.deps,
			f.input(),
			"execute",
			async (context) => context.configuration(),
		);
		await expect(
			configuration!.requestAssertion!({ challenge: Uint8Array.of(42), rpId, origin }),
		).rejects.toThrow();
		expect(f.credentials.get).not.toHaveBeenCalled();
	});

	it("does not contact the fee sponsor during a read-only refresh", async () => {
		const f = await fixture();
		await withGrantExecutionContext(f.deps, f.input(), "read", async (context) =>
			context.snapshot(),
		);
		expect(f.deps.createSponsor).not.toHaveBeenCalled();
		expect(f.credentials.get).not.toHaveBeenCalled();
	});

	it("cannot clear a journaled transaction while its outcome remains pending", async () => {
		const f = await fixture();
		vi.mocked(f.client.reconcileTransaction).mockResolvedValue("pending");
		await withGrantExecutionContext(f.deps, f.input(), "execute", async (context) => {
			await context.journal(transactionIntent());
			await expect(context.clearIntent(transactionIntent().signature)).rejects.toThrow(
				"confirmation",
			);
		});
		expect(f.stored().intent).toMatchObject(transactionIntent());
		expect(f.client.reconcileTransaction).toHaveBeenCalledWith(
			expect.objectContaining({
				signature: transactionIntent().signature,
				lastValidBlockHeight: 99n,
				requiredCommitment: "finalized",
			}),
		);
	});

	it("keeps unknown intent metadata visible to reads and blocks all new authority", async () => {
		const f = await fixture();
		const retained = {
			...transactionIntent(),
			kind: "future-operation",
		} as unknown as PasskeyWalletTransactionIntent;
		f.stored().intent = retained;
		const read = await withGrantExecutionContext(f.deps, f.input(), "read", async (context) => ({
			pending: context.pending,
			needsRecovery: context.needsRecovery,
		}));
		expect(read).toEqual({ pending: retained, needsRecovery: true });
		const run = vi.fn();
		await expect(withGrantExecutionContext(f.deps, f.input(), "execute", run)).rejects.toThrow(
			"confirmation",
		);
		expect(run).not.toHaveBeenCalled();
		expect(f.stored().intent).toEqual(retained);
		expect(f.client.reconcileTransaction).not.toHaveBeenCalled();
		expect(f.credentials.get).not.toHaveBeenCalled();
	});

	it.each(["transaction", "requiredCommitment"] as const)(
		"refuses to clear an intent whose %s changed",
		async (field) => {
			const f = await fixture();
			await withGrantExecutionContext(f.deps, f.input(), "execute", async (context) => {
				await context.journal(transactionIntent());
				if (field === "transaction") context.state.intent!.transaction[0] = 99;
				else context.state.intent = { ...context.state.intent!, requiredCommitment: "confirmed" };
				await expect(context.clearIntent(transactionIntent().signature)).rejects.toThrow(
					"confirmation",
				);
			});
			expect(f.stored().intent).toMatchObject(transactionIntent());
		},
	);

	it("shares the enrollment lock name and immutable scope", async () => {
		const f = await fixture();
		const names: string[] = [];
		f.deps.lock = async (name, _signal, run) => {
			names.push(name);
			return run();
		};
		await withGrantExecutionContext(f.deps, f.input(), "read", async () => undefined);
		const scope = JSON.stringify([
			origin,
			identity.id,
			f.binding.genesisHash,
			f.binding.programAddress,
			f.binding.walletAddress,
		]);
		expect(names).toEqual([`vegakey-account-program-grant:${scope}`]);
	});

	it.each(["identity", "binding"] as const)(
		"rejects a %s change while saved custody is loading",
		async (field) => {
			const f = await fixture();
			const read = f.deps.store.read;
			f.deps.store.read = async (scope) => {
				const value = await read(scope);
				if (field === "identity") f.switchIdentity();
				else f.binding.credentialId = "BwgJ";
				return value;
			};
			const run = vi.fn();
			await expect(withGrantExecutionContext(f.deps, f.input(), "execute", run)).rejects.toThrow(
				"changed",
			);
			expect(run).not.toHaveBeenCalled();
			expect(f.deps.createClient).not.toHaveBeenCalled();
			expect(f.credentials.get).not.toHaveBeenCalled();
		},
	);
});

describe("saved SDK PRF grant execution", () => {
	async function prfFixture(algorithm: PlaygroundGrantOptions["signing"], legacy = false) {
		const f = await fixture();
		const credentialId = legacy ? "AQID" : protectorBinding.credentialId;
		const rawId = legacy ? Uint8Array.of(1, 2, 3) : Uint8Array.of(13, 14, 15);
		const records = new Map<string, EncryptedDelegateSecret>();
		const durable: ProtectedWinternitzStore = {
			read: vi.fn(async (id) => structuredClone(records.get(id) ?? null)),
			create: vi.fn(async (id, record) => {
				records.set(id, structuredClone(record));
			}),
			write: vi.fn(async (id, record) => {
				records.set(id, structuredClone(record));
			}),
		};
		f.deps.winternitz = { store: durable, lock: async (_name, _signal, action) => action() };
		f.credentials.get.mockImplementation(async (input) => {
			const request = input!.publicKey!;
			expect(request.rpId).toBe(rpId);
			expect(request.userVerification).toBe("required");
			expect(request.allowCredentials).toEqual([
				{ type: "public-key", id: rawId, ...(legacy ? {} : { transports: ["internal"] }) },
			]);
			expect(request.extensions).toHaveProperty("prf");
			const authenticatorData = new Uint8Array(37);
			authenticatorData.set(
				new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rpId))),
			);
			authenticatorData[32] = 5; // user present and verified
			return {
				type: "public-key",
				id: credentialId,
				rawId: rawId.buffer,
				response: {
					authenticatorData: authenticatorData.buffer,
					clientDataJSON: new TextEncoder().encode(
						JSON.stringify({
							type: "webauthn.get",
							origin,
							challenge: base64(new Uint8Array(request.challenge as ArrayBuffer))
								.replace(/\+/g, "-")
								.replace(/\//g, "_")
								.replace(/=+$/, ""),
						}),
					).buffer,
					signature: Uint8Array.of(11).buffer,
				},
				getClientExtensionResults: () => ({
					prf: { results: { first: new Uint8Array(32).fill(23).buffer } },
				}),
			} as unknown as PublicKeyCredential;
		});
		const bindings = accountGrantModule.accountGrantExecutionBindings;
		const scope = bindings.delegateScope(
			bindings.grantScope(origin, identity.id, f.binding),
			f.stored().binding,
			f.signerAddress,
		);
		const unlock = createDelegateUnlock({
			credentialId,
			rpId,
			origin,
			...(legacy ? {} : { credentialTransports: protectorBinding.credentialTransports }),
			scope,
			credentials: f.credentials,
			check: async () => {},
		});
		const keys = await createAccountDelegate(
			algorithm,
			rpId,
			signal(),
			f.credentials,
			f.deps.winternitz,
			unlock,
			"prf",
			{ scope },
		);
		delete f.saved.credentialId;
		Object.assign(f.saved, keys);
		if (!legacy) f.saved.prfBinding = structuredClone(protectorBinding);
		Object.assign(f.options, { signing: algorithm, keySource: "prf" });
		const snapshot = f.snapshot() as PasskeyWalletPermissionSnapshot;
		const keyIdentity = getPasskeyWalletAlgorithmAdapter(algorithm).rootIdentityFromPublicKey(
			keys.publicKey,
		);
		f.setSnapshot({
			...snapshot,
			permission: { ...snapshot.permission, algorithm },
			signer: {
				...snapshot.signer,
				algorithm,
				publicKey: keys.publicKey,
				currentPublicKey: algorithm === PasskeyWalletAlgorithm.Winternitz ? keys.publicKey : null,
				keyIdentity,
				rootIdentity: keyIdentity,
			},
		});
		// Persist and reload nested SDK custody; execution receives no creation-time unlock or key.
		await f.deps.store.write("fixture", structuredClone(f.stored()));
		f.credentials.get.mockClear();
		return { ...f, durable, records };
	}

	it.each([
		PasskeyWalletAlgorithm.Falcon512,
		PasskeyWalletAlgorithm.MlDsa44,
		PasskeyWalletAlgorithm.Es256,
		PasskeyWalletAlgorithm.Winternitz,
	])("lists and executes the exact reloaded %s PRF signer", async (algorithm) => {
		const f = await prfFixture(algorithm);
		const before = structuredClone(f.stored());
		const service = createGrantExecutionService(f.deps);
		expect(await service.listGrants(f.input())).toEqual([
			{ signerAddress: f.signerAddress, options: f.options },
		]);
		expect(await service.refresh(f.input())).not.toBeNull();
		await withGrantExecutionContext(f.deps, f.input(), "read", async (context) => {
			await context.client.preflight({
				authority: f.binding.address,
				instructions: [],
				signer: { signerAddress: f.signerAddress, algorithm, publicKey: f.saved.publicKey },
			});
		});
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.stored()).toEqual(before);
		const result = await createGrantExecutionService(f.deps).submit(f.submit());
		expect(result.status, result.message).toBe("finalized");
		expect(f.credentials.get).toHaveBeenCalledOnce();
		expect(f.credentials.create).not.toHaveBeenCalled();
		expect(f.deps.createDelegate).not.toHaveBeenCalled();
		expect(f.deps.selectPrfBinding).not.toHaveBeenCalled();
		expect(f.broadcasts).toHaveBeenCalledOnce();
		expect(f.softwareProofs).toHaveLength(1);
		const proof = f.softwareProofs[0]!;
		expect(proof.algorithm).toBe(algorithm);
		expect(proof.signerAddress).toBe(f.signerAddress);
		const publicKey = before.completed[f.signerAddress]!.publicKey;
		if (algorithm === PasskeyWalletAlgorithm.Falcon512)
			expect(falcon512padded.verify(proof.signature, proof.message, publicKey)).toBe(true);
		else if (algorithm === PasskeyWalletAlgorithm.MlDsa44)
			expect(ml_dsa44.verify(proof.signature, proof.message, publicKey)).toBe(true);
		else if (algorithm === PasskeyWalletAlgorithm.Es256)
			expect(proof.signature.length).toBeGreaterThan(64);
		else {
			expect(proof.signature.length).toBeGreaterThan(0);
			expect(f.durable.write).toHaveBeenCalled();
			const encrypted = [...f.records.values()][0]!;
			expect(encrypted.ciphertext.length).toBeGreaterThan(890);
			expect(encrypted).not.toHaveProperty("pending");
		}
	});

	it("keeps legacy SDK records without a protector binding on their original root", async () => {
		const f = await prfFixture(PasskeyWalletAlgorithm.Es256, true);
		const before = structuredClone(f.stored().completed[f.signerAddress]!);
		expect(before.prfBinding).toBeUndefined();
		const result = await createGrantExecutionService(f.deps).submit(f.submit());
		expect(result.status, result.message).toBe("finalized");
		expect(f.credentials.get).toHaveBeenCalledOnce();
		expect(f.credentials.get.mock.calls[0]![0]?.publicKey?.allowCredentials?.[0]?.id).toEqual(
			Uint8Array.of(1, 2, 3),
		);
		expect(f.stored().completed[f.signerAddress]).toEqual(before);
		expect(f.deps.selectPrfBinding).not.toHaveBeenCalled();
		expect(f.credentials.create).not.toHaveBeenCalled();
	});

	it("revokes a protected grant with the wallet root without prompting its protector", async () => {
		const f = await prfFixture(PasskeyWalletAlgorithm.Es256);
		f.credentials.get.mockImplementation(async (input) => {
			expect(input?.publicKey?.extensions ?? {}).not.toHaveProperty("prf");
			expect(input?.publicKey?.allowCredentials?.[0]?.id).toEqual(Uint8Array.of(1, 2, 3));
			return {
				type: "public-key",
				id: "AQID",
				rawId: Uint8Array.of(1, 2, 3).buffer,
				response: {
					authenticatorData: Uint8Array.of(7).buffer,
					clientDataJSON: Uint8Array.of(8).buffer,
					signature: Uint8Array.of(9).buffer,
				},
			} as unknown as PublicKeyCredential;
		});
		vi.mocked(f.client.revokeSigner).mockImplementation(async () => {
			await f.clientOptions().requestAssertion!({ challenge: Uint8Array.of(42), rpId, origin });
			const transaction = {
				...transactionIntent("revokeSigner"),
				requiredCommitment: "confirmed" as const,
			};
			await f.clientOptions().beforeTransactionSubmit!(transaction);
			await f.clientOptions().beforeTransactionBroadcast?.(transaction);
			const snapshot = f.snapshot() as PasskeyWalletPermissionSnapshot;
			f.setSnapshot({
				...snapshot,
				signer: { ...snapshot.signer, status: "revoked" },
				permission: { ...snapshot.permission, status: "revoked" },
				executable: false,
			});
			return f.broadcasts();
		});
		const result = await createGrantExecutionService(f.deps).revoke(f.input());
		expect(result.status, result.message).toBe("finalized");
		expect(f.credentials.get).toHaveBeenCalledOnce();
		expect(f.deps.selectPrfBinding).not.toHaveBeenCalled();
		expect(f.credentials.create).not.toHaveBeenCalled();
		expect(f.softwareProofs).toEqual([]);
	});

	it.each([
		["wrong RP", { ...protectorBinding, rpId: "attacker.example" }],
		["wrong origin", { ...protectorBinding, origin: "https://attacker.example" }],
		["corrupt credential", { ...protectorBinding, credentialId: "%%%" }],
		["unsupported version", { ...protectorBinding, version: 2 }],
	])("rejects a saved %s protector before prompting or signing", async (_name, binding) => {
		const f = await prfFixture(PasskeyWalletAlgorithm.Es256);
		f.stored().completed[f.signerAddress]!.prfBinding = binding as typeof protectorBinding;
		const result = await createGrantExecutionService(f.deps).submit(f.submit());
		expect(result.status).toBe("client-blocked");
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.credentials.create).not.toHaveBeenCalled();
		expect(f.deps.selectPrfBinding).not.toHaveBeenCalled();
		expect(f.softwareProofs).toEqual([]);
		expect(f.broadcasts).not.toHaveBeenCalled();
	});

	it("aborts a protector binding mutation during its PRF prompt before signing", async () => {
		const f = await prfFixture(PasskeyWalletAlgorithm.Es256);
		const get = f.credentials.get.getMockImplementation()!;
		await withGrantExecutionContext(f.deps, f.input(), "execute", async (context) => {
			const configuration = context.configuration();
			f.credentials.get.mockImplementation(async (request) => {
				const credential = await get(request);
				context.saved.prfBinding = { ...context.saved.prfBinding!, credentialId: "EBES" };
				return credential;
			});
			await expect(
				configuration.signAssertion!(new Uint8Array(69).fill(42), signal()),
			).rejects.toThrow(/changed/i);
		});
		expect(f.credentials.get).toHaveBeenCalledOnce();
		expect(f.broadcasts).not.toHaveBeenCalled();
		expect(f.writes).toHaveLength(1); // fixture persistence only
		expect(f.stored().intent).toBeUndefined();
	});

	it("rejects unavailable PRF after reload without broadcast, replacement key or root fallback", async () => {
		const f = await prfFixture(PasskeyWalletAlgorithm.MlDsa44);
		const before = structuredClone(f.stored());
		const get = f.credentials.get.getMockImplementation()!;
		f.credentials.get.mockImplementation(
			async (request) =>
				({
					...(await get(request)),
					getClientExtensionResults: () => ({}),
				}) as PublicKeyCredential,
		);
		const result = await createGrantExecutionService(f.deps).submit(f.submit());
		expect(result.status).toBe("client-blocked");
		expect(result.message).toMatch(/PRF/i);
		expect(f.credentials.get).toHaveBeenCalledOnce();
		expect(f.credentials.create).not.toHaveBeenCalled();
		expect(f.deps.createDelegate).not.toHaveBeenCalled();
		expect(f.broadcasts).not.toHaveBeenCalled();
		expect(f.softwareProofs).toEqual([]);
		expect(f.stored()).toEqual(before);
	});

	it("rejects nested credential mutation during the PRF prompt before journaling or broadcast", async () => {
		const f = await prfFixture(PasskeyWalletAlgorithm.Es256);
		const get = f.credentials.get.getMockImplementation()!;
		await withGrantExecutionContext(f.deps, f.input(), "execute", async (context) => {
			const configuration = context.configuration();
			f.credentials.get.mockImplementation(async (request) => {
				const credential = await get(request);
				context.saved.prfCredential = {
					...context.saved.prfCredential!,
					scope: "changed-during-prompt",
				};
				return credential;
			});
			await configuration.signAssertion!(new Uint8Array(69).fill(42), signal()).catch(
				(error: unknown) => {
					expect(error).toBeInstanceOf(Error);
					expect((error as Error).message).toMatch(/changed/i);
				},
			);
			await expect(context.journal(transactionIntent())).rejects.toThrow("changed");
		});
		expect(f.credentials.get).toHaveBeenCalledOnce();
		expect(f.broadcasts).not.toHaveBeenCalled();
		expect(f.credentials.create).not.toHaveBeenCalled();
		expect(f.deps.createDelegate).not.toHaveBeenCalled();
		expect(f.stored().intent).toBeUndefined();
	});

	it("rejects a saved credential from another grant scope before prompting", async () => {
		const f = await prfFixture(PasskeyWalletAlgorithm.Es256);
		const saved = f.stored().completed[f.signerAddress]!;
		saved.prfCredential = { ...saved.prfCredential!, scope: "another-grant" };
		const result = await createGrantExecutionService(f.deps).submit(f.submit());
		expect(result.status).toBe("client-blocked");
		expect(result.message).toMatch(/scope/i);
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.credentials.create).not.toHaveBeenCalled();
		expect(f.deps.createDelegate).not.toHaveBeenCalled();
		expect(f.broadcasts).not.toHaveBeenCalled();
	});
});
