export const DEFAULT_ACCOUNT_ORIGIN = "https://account.vegakey.org";
export const DEFAULT_INSTALL_ORIGIN = "https://vegakey.org";

export function localAccountOrigin(accountOrigin: string): string | null {
	try {
		const url = new URL(accountOrigin);
		const host = url.hostname;
		const loopback =
			host === "localhost" ||
			host.endsWith(".localhost") ||
			host === "[::1]" ||
			/^127(?:\.\d{1,3}){3}$/.test(host);
		return loopback && (url.protocol === "http:" || url.protocol === "https:") ? url.origin : null;
	} catch {
		return null;
	}
}

export function agentLoginCommand(
	agent: string,
	accountOrigin = typeof window === "undefined" ? DEFAULT_ACCOUNT_ORIGIN : window.location.origin,
): string {
	const origin = localAccountOrigin(accountOrigin);
	return `vega agent login --agent ${agent}${origin ? ` --account-url ${origin}` : ""}`;
}
