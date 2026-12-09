import { PLAYGROUND_NETWORKS, type PlaygroundNetwork } from "../network-environment";

export const playgroundNetwork: PlaygroundNetwork = import.meta.env.VITE_VEGAKEY_NETWORK;
export const playgroundNetworkLabel = PLAYGROUND_NETWORKS[playgroundNetwork].label;
export const playgroundRpcUrl = PLAYGROUND_NETWORKS[playgroundNetwork].rpcUrl;
export const playgroundLocalnetEnabled = playgroundNetwork === "localnet";
export const playgroundTestWalletEnabled = playgroundNetwork !== "mainnet";
