import type { VegakeyDevnetWallet } from "@vegakey/widget";
import type { PlaygroundNetwork } from "../network-environment";

const wallets = new Map<PlaygroundNetwork, VegakeyDevnetWallet>();
export function getCachedPlaygroundWallet(
	network: PlaygroundNetwork,
): VegakeyDevnetWallet | undefined {
	return wallets.get(network);
}

/** Mainnet authority must come from a trusted provider, never a browser test key. */
export async function getPlaygroundWallet(
	network: PlaygroundNetwork,
): Promise<VegakeyDevnetWallet> {
	const wallet = await loadWallet(network);
	wallets.set(network, wallet);
	return wallet;
}

async function loadWallet(network: PlaygroundNetwork): Promise<VegakeyDevnetWallet> {
	switch (network) {
		case "localnet":
			return import("./localnet-wallet").then(({ getPlaygroundLocalnetWallet }) =>
				getPlaygroundLocalnetWallet(),
			);
		case "devnet":
			return import("./devnet-wallet").then(({ getPlaygroundDevnetWallet }) =>
				getPlaygroundDevnetWallet(),
			);
		case "testnet":
			return import("./testnet-wallet").then(({ getPlaygroundTestnetWallet }) =>
				getPlaygroundTestnetWallet(),
			);
		case "mainnet":
			throw new Error("Connect a trusted Mainnet account provider to open your wallet.");
	}
}
