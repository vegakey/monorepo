export const RAILWAY_HEALTHCHECK_HOST = "healthcheck.railway.app";

export function commaList(value: string | undefined, fallback: readonly string[]): string[] {
	if (value === undefined) {
		return [...fallback];
	}
	const entries = value
		.split(",")
		.map((entry) => entry.trim())
		.filter(Boolean);
	if (entries.length === 0) {
		throw new TypeError("Comma-separated configuration must not be empty.");
	}
	return entries;
}

export function absoluteUrl(value: string, name: string, loopbackLabel = "localhost"): string {
	const url = new URL(value);
	if (
		(url.protocol !== "http:" && url.protocol !== "https:") ||
		url.search ||
		url.hash ||
		url.hostname.includes("*") ||
		url.username ||
		url.password
	) {
		throw new TypeError(`${name} must be an absolute HTTP(S) URL without query or fragment.`);
	}
	if (url.protocol !== "https:" && !isLoopbackOrigin(url.origin)) {
		throw new TypeError(`${name} must use HTTPS outside ${loopbackLabel}.`);
	}
	return url.toString().replace(/\/$/, "");
}

export function originOnly(value: string, name: string, loopbackLabel = "localhost"): string {
	const normalized = absoluteUrl(value, name, loopbackLabel);
	const url = new URL(normalized);
	if (url.pathname !== "/" && url.pathname !== "") {
		throw new TypeError(`${name} must not include a path.`);
	}
	return url.origin;
}

export function requireOrigin(
	value: string,
	origin: string,
	name: string,
	originName: string,
): void {
	if (new URL(value).origin !== origin) {
		throw new TypeError(`${name} must use the same origin as ${originName}.`);
	}
}

export function isLoopbackOrigin(origin: string): boolean {
	return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(origin).hostname);
}

export function loopbackOriginAliases(origin: string): string[] {
	const url = new URL(origin);
	if (!isLoopbackOrigin(url.origin)) {
		return [url.origin];
	}
	const port = url.port ? `:${url.port}` : "";
	return ["127.0.0.1", "localhost", "[::1]"].map(
		(hostname) => `${url.protocol}//${hostname}${port}`,
	);
}
