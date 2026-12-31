import { getDomain } from "tldts";

/** Formats display metadata without changing the host's trusted requesting origin. */
export function requestingWebsite(
	origin: string | undefined,
	showSubdomains = false,
): { host: string; fullHost: string } | null {
	if (!origin) return null;
	try {
		const url = new URL(origin);
		if ((url.protocol !== "https:" && url.protocol !== "http:") || url.origin === "null") {
			return null;
		}
		const hostname = showSubdomains
			? url.hostname
			: (getDomain(url.hostname, { allowPrivateDomains: true }) ?? url.hostname);
		return {
			host: `${hostname}${url.port ? `:${url.port}` : ""}`,
			fullHost: url.host,
		};
	} catch {
		return null;
	}
}
