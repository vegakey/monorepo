import { createHash } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import type { createPasskeyWalletSponsorship } from "@vegakey/sdk/passkey-wallet/sponsorship";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { createAccountWalletChain } from "../../src/api/auth/account-wallet-chain";
import { accountWalletRuntimeFromEnvironment } from "../../src/api/auth/account-wallet-runtime";
import type { createAccountWalletSend } from "../../src/api/auth/account-wallet-send";

const seed = "ab".repeat(32);
const devnetGenesis = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const devnetRpc = "https://api.devnet.solana.com";
const settings = {
	VEGAKEY_ACCOUNT_WALLET_RPC_URL: "https://rpc.example.test/offline",
	VEGAKEY_ACCOUNT_WALLET_PROGRAM_ADDRESS: (
		await Keypair.fromSeed(new Uint8Array(32).fill(1))
	).publicKey.toBase58(),
	VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH: (
		await Keypair.fromSeed(new Uint8Array(32).fill(2))
	).publicKey.toBase58(),
	VEGAKEY_ACCOUNT_WALLET_DOMAIN: Buffer.alloc(32, 3).toString("base64"),
};

const dependencies = {
	readKey: vi.fn<(path: string) => Promise<Keypair>>(),
	getGenesisHash: vi.fn<(rpcUrl: string) => Promise<string>>(),
	createSponsorship: vi.fn<typeof createPasskeyWalletSponsorship>(),
	createChain: vi.fn<typeof createAccountWalletChain>(),
	createSend: vi.fn<typeof createAccountWalletSend>(),
};
function createRuntime(
	env: Readonly<Record<string, string | undefined>>,
	localDevelopment: boolean,
) {
	return accountWalletRuntimeFromEnvironment(env, localDevelopment, dependencies);
}

describe("account wallet runtime environment", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		dependencies.getGenesisHash.mockResolvedValue(settings.VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH);
	});

	it("requires explicit RPC configuration outside local development", async () => {
		const runtime = createRuntime(
			{
				...settings,
				VEGAKEY_ACCOUNT_WALLET_RPC_URL: undefined,
				VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: seed,
			},
			false,
		);
		await expect(runtime.chain()).rejects.toThrow("VEGAKEY_ACCOUNT_WALLET_RPC_URL is required");
		expect(dependencies.createChain).not.toHaveBeenCalled();
		expect(dependencies.createSend).not.toHaveBeenCalled();
	});

	it("derives the same payer across runtime instances and passes configuration to both factories", async () => {
		const env = { ...settings, VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: seed };
		const first = createRuntime(env, false);
		await Promise.all([first.chain(), first.send()]);
		await createRuntime(env, false).chain();
		expect(dependencies.createChain).toHaveBeenCalledTimes(2);
		expect(dependencies.createSend).toHaveBeenCalledTimes(2);
		const expectedAddress = (await Keypair.fromSeed(Buffer.from(seed, "hex"))).publicKey.toBase58();
		for (const [config] of vi.mocked(dependencies.createChain).mock.calls) {
			expect(config).toEqual({
				rpcUrl: settings.VEGAKEY_ACCOUNT_WALLET_RPC_URL,
				programAddress: settings.VEGAKEY_ACCOUNT_WALLET_PROGRAM_ADDRESS,
				genesisHash: settings.VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH,
				domain: settings.VEGAKEY_ACCOUNT_WALLET_DOMAIN,
				payer: expect.any(Keypair),
				initialFunding: true,
				proofTransport: "inline",
			});
			expect(config.payer?.publicKey.toBase58()).toBe(expectedAddress);
		}
		for (let index = 0; index < 2; index++) {
			expect(vi.mocked(dependencies.createSend).mock.calls[index]?.[0]).toBe(
				vi.mocked(dependencies.createChain).mock.calls[index]?.[0],
			);
		}
		expect(dependencies.readKey).not.toHaveBeenCalled();
		expect(dependencies.createSponsorship).not.toHaveBeenCalled();
	});

	it.each([
		"",
		"ab".repeat(31),
		"ab".repeat(33),
		"AB".repeat(32),
		"gg".repeat(32),
		` ${seed}`,
		`${seed}\n`,
	])("rejects a noncanonical seed (%#)", async (payerSeed) => {
		const runtime = createRuntime(
			{ ...settings, VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: payerSeed },
			false,
		);
		await expect(runtime.chain()).rejects.toThrow("must be 64 lowercase hex characters");
		expect(dependencies.createChain).not.toHaveBeenCalled();
		expect(dependencies.createSend).not.toHaveBeenCalled();
	});

	it.each(["", "strict", "true", "32", " surfpool", "surfpool\n"])(
		"rejects an invalid Clock mode (%j)",
		async (mode) => {
			await expect(
				createRuntime(
					{
						...settings,
						VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: seed,
						VEGAKEY_ACCOUNT_WALLET_CLOCK_MODE: mode,
					},
					false,
				).chain(),
			).rejects.toThrow("Invalid account wallet permission Clock mode");
			expect(dependencies.createChain).not.toHaveBeenCalled();
			expect(dependencies.createSend).not.toHaveBeenCalled();
		},
	);
	it.each([
		"ftp://surfpool.internal/rpc",
		"http://user@surfpool.internal/rpc",
		"http://user:password@surfpool.internal/rpc",
		"http://surfpool.internal/rpc#fragment",
	])("rejects an invalid RPC URL with Surfpool mode (%s)", async (rpcUrl) => {
		await expect(
			createRuntime(
				{
					...settings,
					VEGAKEY_ACCOUNT_WALLET_RPC_URL: rpcUrl,
					VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: seed,
					VEGAKEY_ACCOUNT_WALLET_CLOCK_MODE: "surfpool",
				},
				false,
			).chain(),
		).rejects.toThrow("Invalid account wallet RPC URL");
		expect(dependencies.createChain).not.toHaveBeenCalled();
	});
	it.each([
		{ VEGAKEY_ACCOUNT_WALLET_PAYER_PATH: "/persistent/payer.json" },
		{ VEGAKEY_ACCOUNT_WALLET_SPONSOR_URL: "https://sponsor.example.test" },
	])("rejects ambiguous seed funding (%#)", async (conflict) => {
		const runtime = createRuntime(
			{ ...settings, VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: seed, ...conflict },
			false,
		);
		await expect(runtime.chain()).rejects.toThrow("cannot be combined");
		expect(dependencies.readKey).not.toHaveBeenCalled();
		expect(dependencies.createSponsorship).not.toHaveBeenCalled();
		expect(dependencies.createChain).not.toHaveBeenCalled();
	});

	it("retains payer key file funding without a seed", async () => {
		const payer = await Keypair.fromSeed(new Uint8Array(32).fill(4));
		vi.mocked(dependencies.readKey).mockResolvedValue(payer);
		await createRuntime(
			{ ...settings, VEGAKEY_ACCOUNT_WALLET_PAYER_PATH: " /persistent/payer.json " },
			false,
		).chain();
		expect(dependencies.readKey).toHaveBeenCalledWith("/persistent/payer.json");
		expect(vi.mocked(dependencies.createChain).mock.calls[0]?.[0].payer?.publicKey.toBase58()).toBe(
			payer.publicKey.toBase58(),
		);
	});

	it("retains sponsor precedence over the payer path without a seed", async () => {
		const sponsor = {
			address: settings.VEGAKEY_ACCOUNT_WALLET_PROGRAM_ADDRESS,
			signTransaction: vi.fn(async (transaction: Uint8Array) => transaction),
		};
		vi.mocked(dependencies.createSponsorship).mockResolvedValue(sponsor);
		await createRuntime(
			{
				...settings,
				VEGAKEY_ACCOUNT_WALLET_PAYER_PATH: "/unused/payer.json",
				VEGAKEY_ACCOUNT_WALLET_SPONSOR_URL: " https://sponsor.example.test ",
				VEGAKEY_ACCOUNT_WALLET_SPONSOR_KEY: " private-sponsor-key ",
			},
			false,
		).send();
		expect(dependencies.createSponsorship).toHaveBeenCalledWith({
			url: "https://sponsor.example.test",
			authenticationKey: "private-sponsor-key",
			network: "localnet",
		});
		expect(vi.mocked(dependencies.createChain).mock.calls[0]?.[0].sponsor).toBe(sponsor);
		expect(vi.mocked(dependencies.createSend).mock.calls[0]?.[0].sponsor).toBe(sponsor);
		expect(dependencies.readKey).not.toHaveBeenCalled();
	});

	it("uses a seed instead of the implicit local development payer path", async () => {
		await createRuntime({ ...settings, VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: seed }, true).chain();
		expect(dependencies.readKey).not.toHaveBeenCalled();
		expect(vi.mocked(dependencies.createChain).mock.calls[0]?.[0].payer).toBeInstanceOf(Keypair);
	});

	it.each(["", " ", "not-a-public-key", "111111111111111111111111111111111"])(
		"rejects an invalid configured sponsor address before discovery (%j)",
		async (address) => {
			await expect(
				createRuntime(
					{
						...settings,
						VEGAKEY_ACCOUNT_WALLET_SPONSOR_URL: "https://sponsor.example.test",
						VEGAKEY_ACCOUNT_WALLET_SPONSOR_KEY: "shared-key",
						VEGAKEY_ACCOUNT_WALLET_SPONSOR_ADDRESS: address,
					},
					false,
				).chain(),
			).rejects.toThrow("Invalid account wallet sponsor address");
			expect(dependencies.getGenesisHash).not.toHaveBeenCalled();
			expect(dependencies.createSponsorship).not.toHaveBeenCalled();
			expect(dependencies.createChain).not.toHaveBeenCalled();
			expect(dependencies.createSend).not.toHaveBeenCalled();
		},
	);

	it("rejects a discovered sponsor mismatch for concurrent callers and retries discovery", async () => {
		dependencies.getGenesisHash.mockResolvedValue(devnetGenesis);
		const expected = {
			address: settings.VEGAKEY_ACCOUNT_WALLET_PROGRAM_ADDRESS,
			signTransaction: vi.fn(async (transaction: Uint8Array) => transaction),
		};
		dependencies.createSponsorship
			.mockResolvedValueOnce({ ...expected, address: settings.VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH })
			.mockResolvedValueOnce(expected);
		const runtime = createRuntime(
			{
				...settings,
				VEGAKEY_ACCOUNT_WALLET_SPONSOR_URL: "https://sponsor.example.test",
				VEGAKEY_ACCOUNT_WALLET_SPONSOR_KEY: "shared-key",
				VEGAKEY_ACCOUNT_WALLET_SPONSOR_ADDRESS: expected.address,
			},
			false,
		).forNetwork("devnet");
		const failed = await Promise.allSettled([runtime.chain(), runtime.send()]);
		for (const result of failed) {
			expect(result.status).toBe("rejected");
			if (result.status === "rejected")
				expect(result.reason.message).toContain(
					"sponsor address does not match its configured payer",
				);
		}
		expect(dependencies.createSponsorship).toHaveBeenCalledTimes(1);
		expect(dependencies.createChain).not.toHaveBeenCalled();
		expect(dependencies.createSend).not.toHaveBeenCalled();
		await Promise.all([runtime.chain(), runtime.send()]);
		expect(dependencies.createSponsorship).toHaveBeenCalledTimes(2);
		for (const [options] of dependencies.createSponsorship.mock.calls) {
			expect(options).toEqual({
				url: "https://sponsor.example.test",
				authenticationKey: "shared-key",
				network: "devnet",
			});
			expect(options).not.toHaveProperty("signerKey");
		}
		expect(dependencies.createChain).toHaveBeenCalledOnce();
		expect(dependencies.createSend).toHaveBeenCalledOnce();
		expect(dependencies.createChain.mock.calls[0]![0].sponsor).toBe(expected);
		expect(dependencies.createSend.mock.calls[0]![0].sponsor).toBe(expected);
	});

	it("shares the expected sponsor address across both networks and permits a Devnet override", async () => {
		dependencies.getGenesisHash.mockImplementation(async (url) =>
			url === devnetRpc ? devnetGenesis : settings.VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH,
		);
		const sharedSponsor = {
			address: settings.VEGAKEY_ACCOUNT_WALLET_PROGRAM_ADDRESS,
			signTransaction: vi.fn(async (transaction: Uint8Array) => transaction),
		};
		const devnetSponsor = {
			...sharedSponsor,
			address: settings.VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH,
		};
		dependencies.createSponsorship.mockResolvedValue(sharedSponsor);
		const env = {
			...settings,
			VEGAKEY_ACCOUNT_WALLET_SPONSOR_URL: "https://sponsor.example.test",
			VEGAKEY_ACCOUNT_WALLET_SPONSOR_KEY: "shared-key",
			VEGAKEY_ACCOUNT_WALLET_SPONSOR_ADDRESS: sharedSponsor.address,
		};
		const runtime = createRuntime(env, false);
		await runtime.forNetwork("localnet").chain();
		await runtime.forNetwork("devnet").chain();
		dependencies.createSponsorship.mockResolvedValueOnce(devnetSponsor);
		await createRuntime(
			{ ...env, VEGAKEY_ACCOUNT_WALLET_DEVNET_SPONSOR_ADDRESS: devnetSponsor.address },
			false,
		)
			.forNetwork("devnet")
			.chain();
		expect(dependencies.createChain.mock.calls.map(([config]) => config.sponsor)).toEqual([
			sharedSponsor,
			sharedSponsor,
			devnetSponsor,
		]);
		for (const [options] of dependencies.createSponsorship.mock.calls)
			expect(options).not.toHaveProperty("signerKey");
	});

	it("requires a funding option outside local development", async () => {
		await expect(createRuntime(settings, false).chain()).rejects.toThrow(
			"An account wallet fee sponsor, payer seed or payer path is required",
		);
		expect(dependencies.createChain).not.toHaveBeenCalled();
	});

	it("still requires authentication for sponsorship", async () => {
		await expect(
			createRuntime(
				{ ...settings, VEGAKEY_ACCOUNT_WALLET_SPONSOR_URL: "https://sponsor.example.test" },
				false,
			).send(),
		).rejects.toThrow("VEGAKEY_ACCOUNT_WALLET_SPONSOR_KEY is required");
		expect(dependencies.createSponsorship).not.toHaveBeenCalled();
	});

	it.each(["0", "3"])("preserves explicit deployment permission version %s", async (version) => {
		await createRuntime(
			{
				...settings,
				VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: seed,
				VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION: version,
			},
			false,
		).chain();
		expect(dependencies.createChain.mock.calls[0]![0].permissionVersion).toBe(Number(version));
	});
	it.each(["", "1", "2", "4", "v2", " 2", "2\\n"])(
		"rejects an invalid deployed permission version %j",
		async (version) => {
			await expect(
				createRuntime(
					{
						...settings,
						VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: seed,
						VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION: version,
					},
					false,
				).chain(),
			).rejects.toThrow("Invalid account wallet permission version");
		},
	);

	it.each([undefined, "inline"] as const)(
		"constructs inline drivers with compatibility setting %s",
		async (proofTransport) => {
			const chain = {
				prepare: vi.fn(),
				prepareApproval: vi.fn(),
				reconcile: vi.fn(),
				getBalance: vi.fn(),
			};
			const send = {
				prepareSend: vi.fn(),
				executeSend: vi.fn(),
				reconcileSend: vi.fn(),
			};
			dependencies.createChain.mockResolvedValue(chain);
			dependencies.createSend.mockReturnValue(send);
			const runtime = createRuntime(
				{
					...settings,
					VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: seed,
					VEGAKEY_ACCOUNT_WALLET_PROOF_TRANSPORT: proofTransport,
					VEGAKEY_ACCOUNT_WALLET_CLOCK_MODE: "surfpool",
					VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION: "3",
				},
				false,
			);
			expect(await runtime.chain()).toBe(chain);
			expect(await runtime.send()).toBe(send);
			expect(dependencies.createChain).toHaveBeenCalledOnce();
			expect(dependencies.createSend).toHaveBeenCalledOnce();
			const config = dependencies.createChain.mock.calls[0]![0];
			expect(config).toMatchObject({
				programAddress: settings.VEGAKEY_ACCOUNT_WALLET_PROGRAM_ADDRESS,
				domain: settings.VEGAKEY_ACCOUNT_WALLET_DOMAIN,
				proofTransport: "inline",
				permissionClockMode: "surfpool",
				permissionVersion: 3,
			});
			expect(dependencies.createSend).toHaveBeenCalledWith(config);
		},
	);
	it.each(["payload", "", "unsupported"])(
		"rejects unsupported proof transport %j before creating drivers or funding dependencies",
		async (proofTransport) => {
			const runtime = createRuntime(
				{
					...settings,
					VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: seed,
					VEGAKEY_ACCOUNT_WALLET_PROOF_TRANSPORT: proofTransport,
				},
				false,
			);
			await expect(runtime.chain()).rejects.toThrow(/proof transport|inline/i);
			await expect(runtime.send()).rejects.toThrow(/proof transport|inline/i);
			for (const dependency of Object.values(dependencies))
				expect(dependency).not.toHaveBeenCalled();
		},
	);

	it("routes both networks to isolated trusted runtimes and never stages public faucet funding", async () => {
		const devnetGenesis = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
		dependencies.getGenesisHash.mockImplementation(async (url) =>
			url === "https://devnet.example.test"
				? devnetGenesis
				: settings.VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH,
		);
		const runtime = createRuntime(
			{
				...settings,
				VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: seed,
				VEGAKEY_ACCOUNT_WALLET_CLOCK_MODE: "surfpool",
				VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION: "3",
				VEGAKEY_ACCOUNT_WALLET_DEVNET_RPC_URL: "https://devnet.example.test",
				VEGAKEY_ACCOUNT_WALLET_DEVNET_DOMAIN: Buffer.alloc(32, 9).toString("base64"),
				VEGAKEY_ACCOUNT_WALLET_DEVNET_PAYER_SEED: "cd".repeat(32),
			},
			false,
		);
		await runtime.forNetwork("localnet").chain();
		await Promise.all([runtime.forNetwork("devnet").chain(), runtime.forNetwork("devnet").send()]);
		expect(dependencies.createChain).toHaveBeenCalledTimes(2);
		const [local, devnet] = dependencies.createChain.mock.calls.map(([config]) => config);
		expect(local).toMatchObject({
			initialFunding: true,
			permissionClockMode: "surfpool",
			genesisHash: settings.VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH,
		});
		expect(devnet).toMatchObject({
			initialFunding: false,
			genesisHash: devnetGenesis,
			rpcUrl: "https://devnet.example.test",
			permissionVersion: 3,
		});
		expect(devnet).not.toHaveProperty("permissionClockMode");
		expect(devnet!.payer!.publicKey.toBase58()).not.toBe(local!.payer!.publicKey.toBase58());
	});

	it("shares sponsor credentials while keeping production network routing and domains isolated", async () => {
		dependencies.getGenesisHash.mockImplementation(async (url) =>
			url === devnetRpc ? devnetGenesis : settings.VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH,
		);
		const runtime = createRuntime(
			{
				...settings,
				VEGAKEY_ACCOUNT_WALLET_SPONSOR_URL: "https://sponsor.example.test",
				VEGAKEY_ACCOUNT_WALLET_SPONSOR_KEY: "shared-key",
				VEGAKEY_ACCOUNT_WALLET_CLOCK_MODE: "surfpool",
				VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION: "3",
				VEGAKEY_ACCOUNT_WALLET_PROOF_TRANSPORT: "inline",
			},
			false,
		);
		await runtime.forNetwork("localnet").chain();
		await runtime.forNetwork("devnet").chain();
		expect(dependencies.createSponsorship.mock.calls.map(([options]) => options)).toEqual([
			{ url: "https://sponsor.example.test", authenticationKey: "shared-key", network: "localnet" },
			{ url: "https://sponsor.example.test", authenticationKey: "shared-key", network: "devnet" },
		]);
		const [local, devnet] = dependencies.createChain.mock.calls.map(([config]) => config);
		expect(local).toMatchObject({
			rpcUrl: settings.VEGAKEY_ACCOUNT_WALLET_RPC_URL,
			genesisHash: settings.VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH,
			domain: settings.VEGAKEY_ACCOUNT_WALLET_DOMAIN,
			permissionClockMode: "surfpool",
		});
		expect(devnet).toMatchObject({
			rpcUrl: devnetRpc,
			genesisHash: devnetGenesis,
			programAddress: settings.VEGAKEY_ACCOUNT_WALLET_PROGRAM_ADDRESS,
			permissionVersion: 3,
			proofTransport: "inline",
			domain: createHash("sha256")
				.update(
					`vegakey-account-wallet-v1\0${settings.VEGAKEY_ACCOUNT_WALLET_PROGRAM_ADDRESS}\0${devnetGenesis}`,
				)
				.digest("base64"),
		});
		expect(devnet).not.toHaveProperty("permissionClockMode");
		expect(devnet!.domain).not.toBe(local!.domain);
		expect(dependencies.getGenesisHash).toHaveBeenCalledWith(devnetRpc);
	});

	it("shares an explicitly configured seed payer across both networks", async () => {
		dependencies.getGenesisHash.mockImplementation(async (url) =>
			url === devnetRpc ? devnetGenesis : settings.VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH,
		);
		const runtime = createRuntime({ ...settings, VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: seed }, false);
		await runtime.forNetwork("localnet").chain();
		await runtime.forNetwork("devnet").chain();
		const addresses = dependencies.createChain.mock.calls.map(([config]) =>
			config.payer!.publicKey.toBase58(),
		);
		expect(addresses).toEqual([
			(await Keypair.fromSeed(Buffer.from(seed, "hex"))).publicKey.toBase58(),
			addresses[0],
		]);
		expect(dependencies.readKey).not.toHaveBeenCalled();
	});

	it("uses the public Devnet RPC for an empty production override", async () => {
		dependencies.getGenesisHash.mockResolvedValue(devnetGenesis);
		await createRuntime(
			{
				...settings,
				VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: seed,
				VEGAKEY_ACCOUNT_WALLET_DEVNET_RPC_URL: " ",
			},
			false,
		)
			.forNetwork("devnet")
			.chain();
		expect(dependencies.getGenesisHash).toHaveBeenCalledWith(devnetRpc);
		expect(dependencies.createChain.mock.calls[0]![0].rpcUrl).toBe(devnetRpc);
	});

	it("inherits a configured payer path and permits a network override", async () => {
		dependencies.getGenesisHash.mockImplementation(async (url) =>
			url === devnetRpc ? devnetGenesis : settings.VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH,
		);
		dependencies.readKey.mockResolvedValue(await Keypair.fromSeed(Buffer.from(seed, "hex")));
		const shared = { ...settings, VEGAKEY_ACCOUNT_WALLET_PAYER_PATH: "/shared/payer.json" };
		await createRuntime(shared, false).forNetwork("devnet").chain();
		await createRuntime(
			{ ...shared, VEGAKEY_ACCOUNT_WALLET_DEVNET_PAYER_PATH: "/devnet/payer.json" },
			false,
		)
			.forNetwork("devnet")
			.chain();
		expect(dependencies.readKey.mock.calls).toEqual([
			["/shared/payer.json"],
			["/devnet/payer.json"],
		]);
	});

	it("honors network overrides for shared sponsorship and deployment settings", async () => {
		dependencies.getGenesisHash.mockResolvedValue(devnetGenesis);
		const programAddress = (
			await Keypair.fromSeed(new Uint8Array(32).fill(7))
		).publicKey.toBase58();
		await createRuntime(
			{
				...settings,
				VEGAKEY_ACCOUNT_WALLET_SPONSOR_URL: "https://shared-sponsor.example.test",
				VEGAKEY_ACCOUNT_WALLET_SPONSOR_KEY: "shared-key",
				VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION: "3",
				VEGAKEY_ACCOUNT_WALLET_PROOF_TRANSPORT: "unsupported",
				VEGAKEY_ACCOUNT_WALLET_DEVNET_RPC_URL: "https://devnet.example.test",
				VEGAKEY_ACCOUNT_WALLET_DEVNET_PROGRAM_ADDRESS: programAddress,
				VEGAKEY_ACCOUNT_WALLET_DEVNET_DOMAIN: Buffer.alloc(32, 9).toString("base64"),
				VEGAKEY_ACCOUNT_WALLET_DEVNET_SPONSOR_URL: "https://devnet-sponsor.example.test",
				VEGAKEY_ACCOUNT_WALLET_DEVNET_SPONSOR_KEY: "devnet-key",
				VEGAKEY_ACCOUNT_WALLET_DEVNET_PERMISSION_VERSION: "0",
				VEGAKEY_ACCOUNT_WALLET_DEVNET_PROOF_TRANSPORT: "inline",
			},
			false,
		)
			.forNetwork("devnet")
			.chain();
		expect(dependencies.createSponsorship).toHaveBeenCalledWith({
			url: "https://devnet-sponsor.example.test",
			authenticationKey: "devnet-key",
			network: "devnet",
		});
		expect(dependencies.createChain.mock.calls[0]![0]).toMatchObject({
			rpcUrl: "https://devnet.example.test",
			programAddress,
			domain: Buffer.alloc(32, 9).toString("base64"),
			permissionVersion: 0,
			proofTransport: "inline",
		});
	});

	it("derives a production domain when the selected Localnet domain is absent", async () => {
		await createRuntime(
			{
				...settings,
				VEGAKEY_ACCOUNT_WALLET_DOMAIN: undefined,
				VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: seed,
			},
			false,
		)
			.forNetwork("localnet")
			.chain();
		expect(dependencies.createChain.mock.calls[0]![0].domain).toBe(
			createHash("sha256")
				.update(
					`vegakey-account-wallet-v1\0${settings.VEGAKEY_ACCOUNT_WALLET_PROGRAM_ADDRESS}\0${settings.VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH}`,
				)
				.digest("base64"),
		);
	});

	it("derives the base sponsorship network from its genesis pin", async () => {
		dependencies.getGenesisHash.mockResolvedValue(devnetGenesis);
		await createRuntime(
			{
				...settings,
				VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH: devnetGenesis,
				VEGAKEY_ACCOUNT_WALLET_SPONSOR_URL: "https://sponsor.example.test",
				VEGAKEY_ACCOUNT_WALLET_SPONSOR_KEY: "shared-key",
			},
			false,
		).chain();
		expect(dependencies.createSponsorship.mock.calls[0]![0].network).toBe("devnet");
	});

	it("rejects an incorrect Devnet RPC before contacting the shared sponsor", async () => {
		await expect(
			createRuntime(
				{
					...settings,
					VEGAKEY_ACCOUNT_WALLET_SPONSOR_URL: "https://sponsor.example.test",
					VEGAKEY_ACCOUNT_WALLET_SPONSOR_KEY: "shared-key",
					VEGAKEY_ACCOUNT_WALLET_DEVNET_RPC_URL: settings.VEGAKEY_ACCOUNT_WALLET_RPC_URL,
				},
				false,
			)
				.forNetwork("devnet")
				.chain(),
		).rejects.toThrow("RPC genesis does not match");
		expect(dependencies.createSponsorship).not.toHaveBeenCalled();
		expect(dependencies.createChain).not.toHaveBeenCalled();
	});

	it("rejects an explicit non-Devnet genesis override instead of changing the Devnet pin", async () => {
		await expect(
			createRuntime(
				{
					...settings,
					VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: seed,
					VEGAKEY_ACCOUNT_WALLET_DEVNET_GENESIS_HASH: settings.VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH,
				},
				false,
			)
				.forNetwork("devnet")
				.chain(),
		).rejects.toThrow("does not match the selected network");
		expect(dependencies.getGenesisHash).not.toHaveBeenCalled();
	});

	it("rejects an explicit Devnet Surfpool Clock override", async () => {
		await expect(
			createRuntime(
				{
					...settings,
					VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: seed,
					VEGAKEY_ACCOUNT_WALLET_DEVNET_CLOCK_MODE: "surfpool",
				},
				false,
			)
				.forNetwork("devnet")
				.chain(),
		).rejects.toThrow("Surfpool Clock mode requires an offline Localnet");
		expect(dependencies.getGenesisHash).not.toHaveBeenCalled();
	});

	it("preserves conflicting inherited seed and sponsor rejection for Devnet", async () => {
		dependencies.getGenesisHash.mockResolvedValue(devnetGenesis);
		await expect(
			createRuntime(
				{
					...settings,
					VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: seed,
					VEGAKEY_ACCOUNT_WALLET_SPONSOR_URL: "https://sponsor.example.test",
					VEGAKEY_ACCOUNT_WALLET_SPONSOR_KEY: "shared-key",
				},
				false,
			)
				.forNetwork("devnet")
				.chain(),
		).rejects.toThrow("cannot be combined");
		expect(dependencies.createSponsorship).not.toHaveBeenCalled();
		expect(dependencies.createChain).not.toHaveBeenCalled();
	});

	it("requires configured public funding instead of borrowing the implicit Localnet development payer", async () => {
		dependencies.getGenesisHash.mockResolvedValue(devnetGenesis);
		await expect(createRuntime(settings, true).forNetwork("devnet").chain()).rejects.toThrow(
			"fee sponsor, payer seed or payer path",
		);
		expect(dependencies.readKey).not.toHaveBeenCalled();
		expect(dependencies.createChain).not.toHaveBeenCalled();
	});

	it("rejects an RPC on a different chain before creating drivers and permits retry", async () => {
		dependencies.getGenesisHash.mockResolvedValueOnce(
			"EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
		);
		const runtime = createRuntime({ ...settings, VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: seed }, false);
		await expect(runtime.chain()).rejects.toThrow("RPC genesis does not match");
		expect(dependencies.createChain).not.toHaveBeenCalled();
		await runtime.chain();
		expect(dependencies.createChain).toHaveBeenCalledOnce();
	});

	it("rejects a public deployment selected as Localnet", async () => {
		await expect(
			createRuntime(
				{
					...settings,
					VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
				},
				false,
			)
				.forNetwork("localnet")
				.chain(),
		).rejects.toThrow("does not match the selected network");
		expect(dependencies.createChain).not.toHaveBeenCalled();
	});

	it("honors an explicit Localnet override regardless of environment entry order", async () => {
		await createRuntime(
			{
				VEGAKEY_ACCOUNT_WALLET_LOCALNET_RPC_URL: "http://127.0.0.1:9900",
				...settings,
				VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: seed,
			},
			false,
		)
			.forNetwork("localnet")
			.chain();
		expect(dependencies.createChain.mock.calls[0]![0].rpcUrl).toBe("http://127.0.0.1:9900");
	});

	it.each([
		"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
		"4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
	])("continues to reject unsupported public deployment %s", async (genesisHash) => {
		await expect(
			createRuntime(
				{
					...settings,
					VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH: genesisHash,
					VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: seed,
				},
				false,
			).chain(),
		).rejects.toThrow("Localnet and Devnet only");
		expect(dependencies.createChain).not.toHaveBeenCalled();
		expect(dependencies.getGenesisHash).not.toHaveBeenCalled();
	});
});
