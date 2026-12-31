/** Shared RPC and remote-signing endpoint policy. Local HTTP is for development. */
function secureTransport(url: URL): boolean {
	return (
		url.protocol === "https:" ||
		(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
	);
}

export function validatePasskeyWalletEndpoint(value: string): string {
	const url = new URL(value);
	if (url.username || url.password || value.includes("#") || !secureTransport(url))
		throw new TypeError("Use an HTTPS endpoint or loopback HTTP without credentials or a fragment");
	return url.href;
}

/** Exact origin serialization and RP binding shared by native and agent grants. */
export function isPasskeyWalletRpOrigin(origin: string, rpId: string): boolean {
	const url = new URL(origin);
	return (
		url.origin === origin &&
		secureTransport(url) &&
		(url.hostname === rpId || url.hostname.endsWith(`.${rpId}`))
	);
}
