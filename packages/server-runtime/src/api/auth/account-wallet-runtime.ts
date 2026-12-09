import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { createPasskeyWalletSponsorship } from "@vegakey/sdk/passkey-wallet/sponsorship";
import { createAccountWalletChain, type AccountWalletChainConfig } from "./account-wallet-chain";
import { createAccountWalletSend } from "./account-wallet-send";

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
		createSponsorship: createPasskeyWalletSponsorship,
		createChain: createAccountWalletChain,
		createSend: createAccountWalletSend,
	},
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
		const rpcUrl =
			env.VEGAKEY_ACCOUNT_WALLET_RPC_URL?.trim() ||
			(localDevelopment ? "http://127.0.0.1:8899" : undefined);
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
		if (!genesisHash && localDevelopment) {
			const connection = new Connection(rpcUrl, {
				fetch: ((url, init) =>
					fetch(url, { ...init, signal: AbortSignal.timeout(5000) })) as typeof fetch,
			});
			genesisHash = await connection.getGenesisHash();
		}
		if (!genesisHash || new PublicKey(genesisHash).toBase58() !== genesisHash)
			throw new Error("A full account wallet genesis hash is required");
		if (
			[
				"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
				"EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
				"4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
			].includes(genesisHash)
		)
			throw new Error("The account wallet bridge currently requires an offline local deployment");
		const domain =
			env.VEGAKEY_ACCOUNT_WALLET_DOMAIN?.trim() ||
			(localDevelopment
				? createHash("sha256")
						.update(`vegakey-account-wallet-v1\0${programAddress}\0${genesisHash}`)
						.digest("base64")
				: undefined);
		if (!domain) throw new Error("VEGAKEY_ACCOUNT_WALLET_DOMAIN is required");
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
			funding = {
				sponsor: await dependencies.createSponsorship({ url: sponsorUrl, authenticationKey }),
			};
		} else {
			const path =
				payerPath ||
				(localDevelopment
					? fileURLToPath(
							new URL("../../../../../programs/vega/.surfpool/payer.json", import.meta.url),
						)
					: undefined);
			if (!path)
				throw new Error("An account wallet fee sponsor, payer seed or payer path is required");
			funding = { payer: await dependencies.readKey(path) };
		}
		const proofTransport = env.VEGAKEY_ACCOUNT_WALLET_PROOF_TRANSPORT?.trim();
		if (proofTransport !== undefined && proofTransport !== "inline")
			throw new Error("Invalid account wallet proof transport");
		const permissionClockMode = env.VEGAKEY_ACCOUNT_WALLET_CLOCK_MODE;
		if (permissionClockMode !== undefined && permissionClockMode !== "surfpool")
			throw new Error("Invalid account wallet permission Clock mode");
		const version = env.VEGAKEY_ACCOUNT_WALLET_PERMISSION_VERSION;
		if (version !== undefined && !["0", "3"].includes(version))
			throw new Error("Invalid account wallet permission version");
		const config: AccountWalletChainConfig = {
			...(version !== undefined ? { permissionVersion: Number(version) as 0 | 3 } : {}),
			rpcUrl,
			programAddress,
			genesisHash,
			domain,
			...funding,
			initialFunding: true,
			...(permissionClockMode ? { permissionClockMode } : {}),
			proofTransport: "inline",
		};
		return {
			chain: await dependencies.createChain(config),
			send: dependencies.createSend(config),
		};
	}
}
