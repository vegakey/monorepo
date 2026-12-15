import { createPrivateKey, createPublicKey } from "node:crypto";
import { encode58 } from "../surfpool/kora-policy";
import { fundDevelopmentWallet, type FundWalletOptions } from "./fund-wallet";

const PUBLIC_GENESIS_HASHES = new Set([
	"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
	"EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
	"4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
]);

/** Fund the configured API payer before the new development deployment goes live. */
export async function fundAccountWallet(
	env: Readonly<Record<string, string | undefined>> = process.env,
	options: Pick<FundWalletOptions, "fetch" | "wait" | "maxStatusChecks"> = {},
) {
	const seed = env.VEGAKEY_ACCOUNT_WALLET_PAYER_SEED;
	if (!seed || !/^[0-9a-f]{64}$/.test(seed))
		throw new Error("A persistent account wallet payer seed is required for deployment funding.");
	if (env.VEGAKEY_ACCOUNT_WALLET_PAYER_PATH || env.VEGAKEY_ACCOUNT_WALLET_SPONSOR_URL)
		throw new Error(
			"Deployment funding requires exactly the configured account wallet seed payer.",
		);
	if (
		env.VEGAKEY_ACCOUNT_WALLET_PROGRAM_ADDRESS !== env.VEGAKEY_DEPLOY_PROGRAM_ADDRESS ||
		env.VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH !== env.VEGAKEY_DEPLOY_GENESIS_HASH ||
		PUBLIC_GENESIS_HASHES.has(env.VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH ?? "")
	)
		throw new Error("Account wallet funding requires the pinned offline development deployment.");
	let origin: string;
	try {
		const rpc = new URL(env.VEGAKEY_ACCOUNT_WALLET_RPC_URL ?? "");
		if (env.VEGAKEY_ACCOUNT_WALLET_RPC_URL !== `${rpc.origin}/rpc`)
			throw new Error("Invalid RPC path");
		origin = rpc.origin;
	} catch {
		throw new Error(
			"Account wallet funding requires the configured private Surfpool /rpc endpoint.",
		);
	}
	const key = createPrivateKey({
		key: Buffer.concat([
			Buffer.from("302e020100300506032b657004220420", "hex"),
			Buffer.from(seed, "hex"),
		]),
		format: "der",
		type: "pkcs8",
	});
	const address = encode58(
		createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32),
	);
	return fundDevelopmentWallet(address, {
		...options,
		env: { ...env, VEGAKEY_DEPLOY_SURFPOOL_ORIGIN: origin },
		privateGateway: true,
	});
}

if (import.meta.main) {
	try {
		const result = await fundAccountWallet();
		console.info({
			event: "account_wallet_payer_funded",
			address: result.address,
			status: result.status,
			balanceLamports: result.balanceLamports,
		});
	} catch (error) {
		console.error(error instanceof Error ? error.message : "Account wallet payer funding failed.");
		process.exitCode = 1;
	}
}
