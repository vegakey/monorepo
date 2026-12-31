import {
	PLAYGROUND_NETWORKS,
	resolvePlaygroundNetwork,
	resolvePlaygroundRpcUrl,
} from "../network-environment";

const preferenceKey = "vegakey-playground-network";
function preferredNetwork() {
	try {
		return typeof window === "undefined" ? null : window.localStorage.getItem(preferenceKey);
	} catch {
		return null;
	}
}

export const playgroundNetwork = resolvePlaygroundNetwork(
	import.meta.env.VITE_VEGAKEY_NETWORK,
	typeof window === "undefined" ? "" : window.location.search,
	preferredNetwork(),
);
// Keep each document pinned to its resolved network. A subsequent document
// without an explicit URL selection restores the last test-network choice.
if (
	typeof window !== "undefined" &&
	(playgroundNetwork === "devnet" || playgroundNetwork === "localnet")
) {
	try {
		window.localStorage.setItem(preferenceKey, playgroundNetwork);
	} catch {
		// The URL selector still works when browser storage is unavailable.
	}
}
export const playgroundNetworkLabel = PLAYGROUND_NETWORKS[playgroundNetwork].label;
export const playgroundRpcUrl = resolvePlaygroundRpcUrl(playgroundNetwork, import.meta.env.DEV);
export const playgroundLocalnetEnabled = playgroundNetwork === "localnet";
export const playgroundTestWalletEnabled = playgroundNetwork !== "mainnet";
