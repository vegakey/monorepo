import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { createPasskeyWalletSponsorship } from "@vegakey/sdk/passkey-wallet/sponsorship";
import { createAccountWalletChain, type AccountWalletChainConfig } from "./account-wallet-chain";
import { createAccountWalletSend } from "./account-wallet-send";

const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const OTHER_PUBLIC_GENESIS = new Set([
	"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
	"4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
]);
export type AccountWalletRuntimeNetwork = "devnet" | "localnet";

function canonicalPublicKey(value: string): boolean {
	try {
		return new PublicKey(value).toBase58() === value;
	} catch {
		return false;
	}
}

async function getGenesisHash(rpcUrl: string): Promise<string> {
	return new Connection(rpcUrl, {
		fetch: ((url, init) =>
			fetch(url, { ...init, signal: AbortSignal.timeout(5000) })) as typeof fetch,
	}).getGenesisHash();
}

async function readKey(path: string) {
	const value: unknown = JSON.parse(await readFile(path, "utf8"));
	if (
		!Array.isArray(value) ||
		value.length !== 64 ||
		value.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)
	)
		throw new Error("Invalid account wallet account key file");
	return Keypair.fromSecretKey(Uint8Array.from(value));
}

/** Lazy construction lets identity routes work while wallet configuration is unavailable. */
export function accountWalletRuntimeFromEnvironment(
	env: Readonly<Record<string, string | undefined>>,
	localDevelopment: boolean,
	dependencies = {
		readKey,
		getGenesisHash,
		createSponsorship: createPasskeyWalletSponsorship,
		createChain: createAccountWalletChain,
		createSend: createAccountWalletSend,
	},
) {
	const networks = new Map<AccountWalletRuntimeNetwork, ReturnType<typeof createRuntime>>();
	return {
		...createRuntime(env),
		forNetwork(network: AccountWalletRuntimeNetwork) {
			if (network !== "devnet" && network !== "localnet")
				throw new Error("Unsupported account wallet network");
			let runtime = networks.get(network);
			if (!runtime) {
				const selected: Record<string, string | undefined> = {};
				const prefix = `VEGAKEY_ACCOUNT_WALLET_${network.toUpperCase()}_`;
				for (const [name, value] of Object.entries(env)) {
					if (network === "localnet" && name.startsWith("VEGAKEY_ACCOUNT_WALLET_"))
						selected[name] = value;
				}
				for (const [name, value] of Object.entries(env)) {
					if (name.startsWith(prefix))
						selected[`VEGAKEY_ACCOUNT_WALLET_${name.slice(prefix.length)}`] = value;
				}
				// Credentials and instruction compatibility may be shared. RPC, genesis,
				// domain and Clock settings remain specific to the selected deployment.
				for (const name of [
					"PROGRAM_ADDRESS",
					"PERMISSION_VERSION",
					"PROOF_TRANSPORT",
					"SPONSOR_URL",
					"SPONSOR_KEY",
					"SPONSOR_ADDRESS",
					"PAYER_SEED",
					"PAYER_PATH",
				])
					selected[`VEGAKEY_ACCOUNT_WALLET_${name}`] ??= env[`VEGAKEY_ACCOUNT_WALLET_${name}`];
				if (network === "devnet") {
					selected.VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH ??= DEVNET_GENESIS;
					selected.VEGAKEY_ACCOUNT_WALLET_RPC_URL =
						selected.VEGAKEY_ACCOUNT_WALLET_RPC_URL?.trim() || "https://api.devnet.solana.com";
				}
				runtime = createRuntime(selected, network);
				networks.set(network, runtime);
			}
			return runtime;
		},
	};
	function createRuntime(
		settings: Readonly<Record<string, string | undefined>>,
		network?: AccountWalletRuntimeNetwork,
	) {
		let pending: ReturnType<typeof initialize> | undefined;
		const get = () => {
			pending ??= initialize().catch((error) => {
				pending = undefined;
				throw error;
			});
			return pending;
		};
		return { chain: async () => (await get()).chain, send: async () => (await get()).send };
		async function initialize() {
			const env = settings;
			const rpcUrl =
				env.VEGAKEY_ACCOUNT_WALLET_RPC_URL?.trim() ||
				(localDevelopment && network !== "devnet" ? "http://127.0.0.1:8899" : undefined);
			if (!rpcUrl) throw new Error("VEGAKEY_ACCOUNT_WALLET_RPC_URL is required");
			const endpoint = new URL(rpcUrl);
			if (
				!["http:", "https:"].includes(endpoint.protocol) ||
				endpoint.username ||
				endpoint.password ||
				endpoint.hash
			)
				throw new Error("Invalid account wallet RPC URL");
			let programAddress = env.VEGAKEY_ACCOUNT_WALLET_PROGRAM_ADDRESS?.trim();
			if (!programAddress && localDevelopment) {
				const program = await dependencies.readKey(
					fileURLToPath(
						new URL(
							"../../../../../programs/vega/target/deploy/vegakey_passkey_wallet-keypair.json",
							import.meta.url,
						),
					),
				);
				programAddress = program.publicKey.toBase58();
			}
			if (!programAddress) throw new Error("VEGAKEY_ACCOUNT_WALLET_PROGRAM_ADDRESS is required");
			if (new PublicKey(programAddress).toBase58() !== programAddress)
				throw new Error("Invalid account wallet program address");
			let genesisHash = env.VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH?.trim();
			let actualGenesisHash: string | undefined;
			if (!genesisHash && localDevelopment)
				genesisHash = actualGenesisHash = await dependencies.getGenesisHash(rpcUrl);
			if (!genesisHash || new PublicKey(genesisHash).toBase58() !== genesisHash)
				throw new Error("A full account wallet genesis hash is required");
			if (OTHER_PUBLIC_GENESIS.has(genesisHash))
				throw new Error("The account wallet bridge supports Localnet and Devnet only");
			const devnet = genesisHash === DEVNET_GENESIS;
			if (network && (network === "devnet") !== devnet)
				throw new Error("Account wallet deployment does not match the selected network");
			const domain =
				env.VEGAKEY_ACCOUNT_WALLET_DOMAIN?.trim() ||
				createHash("sha256")
					.update(`vegakey-account-wallet-v1\0${programAddress}\0${genesisHash}`)
					.digest("base64");
			const proofTransport = env.VEGAKEY_ACCOUNT_WALLET_PROOF_TRANSPORT?.trim();
			if (proofTransport !== undefined && proofTransport !== "inline")
				throw new Error("Invalid account wallet proof transport");
			const permissionClockMode = env.VEGAKEY_ACCOUNT_WALLET_CLOCK_MODE;
			if (permissionClockMode !== undefined && permissionClockMode !== "surfpool")
				throw new Error("Invalid account wallet permission Clock mode");
			if (devnet && permissionClockMode)
				throw new Error("Surfpool Clock mode requires an offline Localnet deployment");
			const version = env.VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION;
			if (version !== undefined && !["0", "3"].includes(version))
				throw new Error("Invalid account wallet permission version");
			const expectedSponsorAddress = env.VEGAKEY_ACCOUNT_WALLET_SPONSOR_ADDRESS?.trim();
			if (expectedSponsorAddress !== undefined && !canonicalPublicKey(expectedSponsorAddress))
				throw new Error("Invalid account wallet sponsor address");
			actualGenesisHash ??= await dependencies.getGenesisHash(rpcUrl);
			if (actualGenesisHash !== genesisHash)
				throw new Error("Account wallet RPC genesis does not match its configured deployment");
			const sponsorUrl = env.VEGAKEY_ACCOUNT_WALLET_SPONSOR_URL?.trim();
			const payerSeed = env.VEGAKEY_ACCOUNT_WALLET_PAYER_SEED;
			const payerPath = env.VEGAKEY_ACCOUNT_WALLET_PAYER_PATH?.trim();
			let funding;
			if (payerSeed !== undefined) {
				if (payerPath || sponsorUrl)
					throw new Error(
						"Account wallet payer seed cannot be combined with a payer path or sponsor URL",
					);
				if (payerSeed.length !== 64 || !/^[0-9a-f]{64}$/.test(payerSeed))
					throw new Error("VEGAKEY_ACCOUNT_WALLET_PAYER_SEED must be 64 lowercase hex characters");
				funding = { payer: await Keypair.fromSeed(Buffer.from(payerSeed, "hex")) };
			} else if (sponsorUrl) {
				const authenticationKey = env.VEGAKEY_ACCOUNT_WALLET_SPONSOR_KEY?.trim();
				if (!authenticationKey) throw new Error("VEGAKEY_ACCOUNT_WALLET_SPONSOR_KEY is required");
				const sponsor = await dependencies.createSponsorship({
					url: sponsorUrl,
					authenticationKey,
					network: devnet ? "devnet" : "localnet",
				});
				if (expectedSponsorAddress !== undefined && sponsor.address !== expectedSponsorAddress)
					throw new Error("Account wallet sponsor address does not match its configured payer");
				funding = { sponsor };
			} else {
				const path =
					payerPath ||
					(localDevelopment && !devnet
						? fileURLToPath(
								new URL("../../../../../programs/vega/.surfpool/payer.json", import.meta.url),
							)
						: undefined);
				if (!path)
					throw new Error("An account wallet fee sponsor, payer seed or payer path is required");
				funding = { payer: await dependencies.readKey(path) };
			}
			const config: AccountWalletChainConfig = {
				...(version !== undefined ? { permissionVersion: Number(version) as 0 | 3 } : {}),
				rpcUrl,
				programAddress,
				genesisHash,
				domain,
				...funding,
				initialFunding: !devnet,
				...(permissionClockMode ? { permissionClockMode } : {}),
				proofTransport: "inline",
			};
			return {
				chain: await dependencies.createChain(config),
				send: dependencies.createSend(config),
			};
		}
	}
}
