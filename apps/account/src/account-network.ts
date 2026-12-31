export type AccountNetwork = "devnet" | "localnet";

const preferenceKey = "vegakey-account-network";

export function resolveAccountNetwork(
	search: string,
	preferred: string | null,
	hostname: string,
): AccountNetwork {
	const selected = new URLSearchParams(search).get("network");
	if (selected === "devnet" || selected === "localnet") return selected;
	if (preferred === "devnet" || preferred === "localnet") return preferred;
	return ["localhost", "127.0.0.1", "[::1]"].includes(hostname) || hostname.endsWith(".localhost")
		? "localnet"
		: "devnet";
}

function preferredNetwork() {
	try {
		return typeof window === "undefined" ? null : window.localStorage.getItem(preferenceKey);
	} catch {
		return null;
	}
}

// Pin requests to this document's network. Switching creates a fresh document,
// clearing wallet snapshots and in-progress approvals together.
export const accountNetwork = resolveAccountNetwork(
	typeof window === "undefined" ? "" : window.location.search,
	preferredNetwork(),
	typeof window === "undefined" ? "localhost" : window.location.hostname,
);

if (typeof window !== "undefined") {
	try {
		window.localStorage.setItem(preferenceKey, accountNetwork);
	} catch {
		// Explicit URL selection also works without browser storage.
	}
}

export function accountNetworkHref(href: string, network: AccountNetwork = accountNetwork) {
	const url = new URL(href, "https://account.invalid");
	url.searchParams.set("network", network);
	return `${url.pathname}${url.search}${url.hash}`;
}

export function changeAccountNetwork(network: AccountNetwork) {
	if (network === accountNetwork) return;
	window.location.assign(accountNetworkHref(window.location.href, network));
}

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function createAccountWalletFetch(
	fetcher: typeof fetch,
	network: AccountNetwork = accountNetwork,
): typeof fetch {
	return async (input, init) => {
		if (typeof input !== "string" || !/^\/api\/v1\/account\/wallet(?:[/?#]|$)/.test(input))
			return fetcher(input, init);
		const response = await fetcher(accountNetworkHref(input, network), init);
		if (response.ok) {
			const value: unknown = await response
				.clone()
				.json()
				.catch(() => null);
			for (const candidate of [value, record(value) ? value.wallet : undefined]) {
				if (record(candidate) && "network" in candidate && candidate.network !== network)
					throw new Error(
						"Your wallet is unavailable on the selected network. Select its network to continue.",
					);
			}
		}
		return response;
	};
}

export const accountWalletFetch = createAccountWalletFetch((input, init) =>
	globalThis.fetch(input, init),
);
