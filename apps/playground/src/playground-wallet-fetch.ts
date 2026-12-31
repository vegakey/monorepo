import { playgroundNetwork } from "./localnet-config";
import type { PlaygroundNetwork } from "../network-environment";

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class PlaygroundWalletNetworkError extends Error {
	constructor() {
		super(
			"Your wallet is unavailable on the selected network. Select your account wallet’s network to open it.",
		);
		this.name = "PlaygroundWalletNetworkError";
	}
}

/** Pin account wallet routing to this document's selected public network profile. */
export function createPlaygroundWalletFetch<Input extends RequestInfo | URL>(
	fetcher: (input: Input, init?: RequestInit) => Promise<Response>,
	network: PlaygroundNetwork = playgroundNetwork,
): (input: Input, init?: RequestInit) => Promise<Response> {
	return async (input, init) => {
		// Playground account routes are same-origin relative strings. Leave other
		// transports (including RPC and sponsorship requests) untouched.
		if (typeof input !== "string" || !/^\/api\/v1\/account\/wallet(?:[/?#]|$)/.test(input))
			return fetcher(input, init);
		const url = new URL(input, "http://playground.invalid");
		url.searchParams.set("network", network);
		const response = await fetcher(`${url.pathname}${url.search}${url.hash}` as Input, init);
		if (response.ok) {
			const value: unknown = await response
				.clone()
				.json()
				.catch(() => null);
			// Check setup metadata and returned bindings before the widget can finish
			// setup or request another native approval on a different network.
			for (const candidate of [value, record(value) ? value.wallet : undefined]) {
				if (record(candidate) && "network" in candidate && candidate.network !== network)
					throw new PlaygroundWalletNetworkError();
			}
		}
		return response;
	};
}
