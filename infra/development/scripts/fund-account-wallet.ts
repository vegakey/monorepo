import { createPrivateKey, createPublicKey } from "node:crypto";
import { createPasskeyWalletSponsorship } from "../../../packages/sdk/src/passkey-wallet-sponsorship";
import { encode58 } from "../surfpool/kora-policy";
import { fundDevelopmentWallet, type FundWalletOptions } from "./fund-wallet";

const PUBLIC_GENESIS_HASHES = new Set([
	"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
	"EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
	"4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
]);

export async function fundAccountWallet(
	env: Readonly<Record<string, string | undefined>> = process.env,
	options: Pick<FundWalletOptions, "fetch" | "wait" | "maxStatusChecks"> = {},
) {
	const seed = env.VEGAKEY_ACCOUNT_WALLET_PAYER_SEED;
	const sponsorUrl = env.VEGAKEY_ACCOUNT_WALLET_SPONSOR_URL;
	if (env.VEGAKEY_ACCOUNT_WALLET_PAYER_PATH || (seed !== undefined && sponsorUrl))
		throw new Error(
			"Deployment funding requires exactly one configured seed payer or authenticated sponsor.",
		);
	if (!sponsorUrl && (!seed || !/^[0-9a-f]{64}$/.test(seed)))
		throw new Error(
			"A persistent account wallet payer seed or sponsor is required for deployment funding.",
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
	let address: string;
	if (sponsorUrl) {
		const sponsor = await createPasskeyWalletSponsorship({
			url: sponsorUrl,
			authenticationKey: env.VEGAKEY_ACCOUNT_WALLET_SPONSOR_KEY ?? "",
			network: "localnet",
			...(options.fetch ? { fetch: options.fetch } : {}),
		});
		address = sponsor.address;
		if (
			env.VEGAKEY_ACCOUNT_WALLET_SPONSOR_ADDRESS &&
			address !== env.VEGAKEY_ACCOUNT_WALLET_SPONSOR_ADDRESS
		)
			throw new Error("Account wallet sponsor does not match the retained deployment payer.");
	} else {
		const key = createPrivateKey({
			key: Buffer.concat([
				Buffer.from("302e020100300506032b657004220420", "hex"),
				Buffer.from(seed!, "hex"),
			]),
			format: "der",
			type: "pkcs8",
		});
		address = encode58(createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32));
	}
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
