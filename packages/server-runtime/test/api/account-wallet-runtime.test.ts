import { Keypair } from "@solana/web3.js";
import type { createPasskeyWalletSponsorship } from "@vegakey/sdk/passkey-wallet/sponsorship";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { createAccountWalletChain } from "../../src/api/auth/account-wallet-chain";
import { accountWalletRuntimeFromEnvironment } from "../../src/api/auth/account-wallet-runtime";
import type { createAccountWalletSend } from "../../src/api/auth/account-wallet-send";

const seed = "ab".repeat(32);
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
});
