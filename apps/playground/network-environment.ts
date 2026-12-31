export type PlaygroundNetwork = "localnet" | "devnet" | "testnet" | "mainnet";

/** Public profiles shared by the Vite server and browser. No server configuration belongs here. */
export const PLAYGROUND_NETWORKS = {
	localnet: {
		network: "localnet",
		label: "Solana Localnet",
		rpcUrl: "/__vegakey/localnet/rpc",
	},
	devnet: {
		network: "devnet",
		label: "Solana Devnet",
		rpcUrl: "https://api.devnet.solana.com",
	},
	testnet: {
		network: "testnet",
		label: "Solana Testnet",
		rpcUrl: "https://api.testnet.solana.com",
	},
	mainnet: {
		network: "mainnet",
		label: "Solana Mainnet",
		rpcUrl: "https://api.mainnet-beta.solana.com",
	},
} as const satisfies Record<
	PlaygroundNetwork,
	{ network: PlaygroundNetwork; label: string; rpcUrl: string }
>;

export const PLAYGROUND_DEVNET_RPC_PATH = "/__vegakey/devnet/rpc";

/** Vite forwards Devnet RPC without a cross-origin browser preflight. */
export function resolvePlaygroundRpcUrl(network: PlaygroundNetwork, development: boolean) {
	return network === "devnet" && development
		? PLAYGROUND_DEVNET_RPC_PATH
		: PLAYGROUND_NETWORKS[network].rpcUrl;
}

/** The test-network selector never overrides a Mainnet or Testnet deployment. */
export function resolvePlaygroundNetwork(
	configured: PlaygroundNetwork,
	search: string,
	preferred?: string | null,
) {
	if (configured !== "localnet" && configured !== "devnet") return configured;
	const selected = new URLSearchParams(search).get("network");
	if (selected === "localnet" || selected === "devnet") return selected;
	return preferred === "localnet" || preferred === "devnet" ? preferred : configured;
}

export function resolvePlaygroundEnvironment({
	command,
	mode,
	network,
	hostedLocalnet,
}: {
	command: "serve" | "build";
	mode: string;
	network?: string | undefined;
	hostedLocalnet?: string | undefined;
}) {
	const selected =
		network ??
		(mode === "development" || mode === "production"
			? command === "serve"
				? "localnet"
				: "mainnet"
			: mode);
	if (!Object.hasOwn(PLAYGROUND_NETWORKS, selected)) {
		throw new Error(
			`Unknown playground network ${JSON.stringify(selected)}. Choose localnet, devnet, testnet or mainnet.`,
		);
	}
	const profile = PLAYGROUND_NETWORKS[selected as PlaygroundNetwork];
	if (command === "build" && profile.network === "localnet" && hostedLocalnet !== "true") {
		throw new Error(
			"Localnet requires the development RPC proxy or an explicit hosted build. Set VEGAKEY_PLAYGROUND_HOSTED_LOCALNET=true only with the hosted Surfpool gateway.",
		);
	}
	return profile;
}
