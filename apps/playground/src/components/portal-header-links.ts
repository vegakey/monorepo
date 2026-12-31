const LOCAL_STORE_URL = "http://localhost:5174/";
const PRODUCTION_STORE_URL = "https://store.vegakey.org/";
const LOCAL_DOCUMENTATION_URL = "https://docs.vegakey.localhost/";
const PRODUCTION_DOCUMENTATION_URL = "https://docs.vegakey.org/";
const LOCAL_ACCOUNT_URL = "http://127.0.0.1:4191/";
const PRODUCTION_ACCOUNT_URL = "https://account.vegakey.org/";

function isLoopback(hostname: string): boolean {
	return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
}

export function resolveAccountUrl(
	hostname: string,
	configuredOrigin?: string | undefined,
	pageOrigin?: string | undefined,
): string {
	if (configuredOrigin?.trim()) return new URL("/", configuredOrigin).toString();
	if (
		hostname === "playground.vegakey.localhost" ||
		hostname.endsWith(".playground.vegakey.localhost")
	) {
		const account = new URL(pageOrigin ?? `https://${hostname}`);
		account.hostname = hostname.replace(
			/playground\.vegakey\.localhost$/,
			"account.vegakey.localhost",
		);
		return new URL("/", account).toString();
	}
	return isLoopback(hostname) ? LOCAL_ACCOUNT_URL : PRODUCTION_ACCOUNT_URL;
}

export function resolveStoreUrl(hostname: string, configuredOrigin?: string | undefined): string {
	return configuredOrigin?.trim()
		? new URL("/", configuredOrigin).toString()
		: isLoopback(hostname)
			? LOCAL_STORE_URL
			: PRODUCTION_STORE_URL;
}

export function resolveDocumentationUrl(hostname: string, pageOrigin?: string): string {
	if (
		hostname === "playground.vegakey.localhost" ||
		hostname.endsWith(".playground.vegakey.localhost")
	) {
		const docs = new URL(pageOrigin ?? `https://${hostname}`);
		docs.hostname = hostname.replace(/playground\.vegakey\.localhost$/, "docs.vegakey.localhost");
		return new URL("/", docs).toString();
	}
	return isLoopback(hostname) ? LOCAL_DOCUMENTATION_URL : PRODUCTION_DOCUMENTATION_URL;
}
