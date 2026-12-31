export interface StaticProxyConfig {
	readonly origin: string;
	readonly paths: readonly string[];
}

export function readStaticProxyConfig(
	env: Readonly<Record<string, string | undefined>>,
): StaticProxyConfig | undefined {
	const explicitOrigin = env.STATIC_PROXY_ORIGIN?.trim();
	const pathInputs = env.STATIC_PROXY_PATHS?.split(",")
		.map((path) => path.trim())
		.filter(Boolean);
	if (!explicitOrigin && !pathInputs?.length) return undefined;
	if (explicitOrigin && !pathInputs?.length) {
		throw new Error("STATIC_PROXY_ORIGIN and STATIC_PROXY_PATHS must be configured together.");
	}
	const originInput = explicitOrigin || env.VEGAKEY_API_ORIGIN?.trim();
	if (!originInput || !pathInputs?.length) {
		throw new Error(
			"VEGAKEY_API_ORIGIN (or STATIC_PROXY_ORIGIN) and STATIC_PROXY_PATHS must be configured together.",
		);
	}

	const origin = new URL(originInput);
	if (
		!["http:", "https:"].includes(origin.protocol) ||
		origin.username ||
		origin.password ||
		origin.pathname !== "/" ||
		origin.search ||
		origin.hash
	) {
		throw new Error("STATIC_PROXY_ORIGIN must be an HTTP(S) origin without credentials.");
	}
	const paths = [...new Set(pathInputs.map(normalizeProxyPath))];
	return { origin: origin.origin, paths };
}

export function matchesStaticProxyPath(pathname: string, paths: readonly string[]): boolean {
	return paths.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

export async function proxyStaticRequest(
	request: Request,
	config: StaticProxyConfig,
): Promise<Response> {
	const sourceUrl = new URL(request.url);
	if (!matchesStaticProxyPath(sourceUrl.pathname, config.paths)) {
		return new Response("Not Found", { status: 404 });
	}
	const targetUrl = new URL(`${sourceUrl.pathname}${sourceUrl.search}`, config.origin);
	const headers = new Headers(request.headers);
	headers.set("accept-encoding", "identity");
	headers.delete("content-length");
	headers.delete("host");
	const body =
		request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer();
	const response = await fetch(targetUrl, {
		...(body ? { body } : {}),
		headers,
		method: request.method,
		redirect: "manual",
	});
	const responseBody = request.method === "HEAD" ? null : await response.arrayBuffer();
	const responseHeaders = new Headers(response.headers);
	for (const header of [
		"connection",
		"content-encoding",
		"content-length",
		"keep-alive",
		"proxy-authenticate",
		"proxy-authorization",
		"te",
		"trailer",
		"transfer-encoding",
		"upgrade",
	]) {
		responseHeaders.delete(header);
	}
	return new Response(responseBody, {
		headers: responseHeaders,
		status: response.status,
		statusText: response.statusText,
	});
}

function normalizeProxyPath(value: string): string {
	if (
		!value.startsWith("/") ||
		value.startsWith("//") ||
		value.includes("?") ||
		value.includes("#")
	) {
		throw new Error("STATIC_PROXY_PATHS entries must be absolute paths.");
	}
	return value.length > 1 ? value.replace(/\/+$/, "") : value;
}
