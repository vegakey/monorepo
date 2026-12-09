export interface VegakeyAgentConnectionOptions {
	/** Trusted account portal origin. Never take this value from URL parameters. */
	readonly accountUrl: string;
}

export const AGENT_CODE_CHARACTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function agentConnectionOrigin(accountUrl: string): string {
	const url = new URL(accountUrl);
	const loopback =
		url.hostname === "localhost" ||
		url.hostname.endsWith(".localhost") ||
		url.hostname === "[::1]" ||
		/^127(?:\.\d{1,3}){3}$/.test(url.hostname);
	if (
		(url.protocol !== "https:" && !(loopback && url.protocol === "http:")) ||
		url.username ||
		url.password ||
		!/^([a-z0-9.-]+|\[::1\])$/i.test(url.hostname) ||
		url.pathname !== "/" ||
		url.search ||
		url.hash
	) {
		throw new Error("Supply an HTTPS account portal origin or a local development origin.");
	}
	return url.origin;
}

export function agentConnectionUrl(origin: string, code: string): string {
	if (!new RegExp(`^[${AGENT_CODE_CHARACTERS}]{8}$`).test(code)) {
		throw new Error("Enter the eight-character agent code from your terminal.");
	}
	return `${origin}/agents#device=${code.slice(0, 4)}-${code.slice(4)}`;
}
