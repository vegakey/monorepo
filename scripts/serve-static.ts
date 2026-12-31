import { realpath } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { matchesStaticProxyPath, proxyStaticRequest, readStaticProxyConfig } from "./static-proxy";
import {
	isSurfpoolProxyPath,
	proxySurfpoolRequest,
	readSurfpoolProxyConfig,
	SURFPOOL_REQUEST_LIMIT,
} from "./surfpool-proxy";

import { createTokenDirectoryHandler, TOKEN_DIRECTORY_PATH } from "./token-directory";

interface HeaderRule {
	readonly headers: ReadonlyMap<string, string>;
	readonly pattern: string;
}

const rootInput = process.env.STATIC_ROOT?.trim() || process.argv[2]?.trim();
if (!rootInput) {
	throw new Error("Provide STATIC_ROOT or pass the static directory as the first argument.");
}

const root = await realpath(resolve(rootInput));
const indexCandidatePath = resolve(root, "index.html");
if (!(await Bun.file(indexCandidatePath).exists())) {
	throw new Error(
		`Static index was not found at ${indexCandidatePath}. Add index.html to STATIC_ROOT.`,
	);
}
const indexPath = await realpath(indexCandidatePath);
if (!isWithinRoot(indexPath)) {
	throw new Error(
		`Static index resolves outside ${root}. Choose a STATIC_ROOT that contains index.html.`,
	);
}
const indexFile = Bun.file(indexPath);

const host = process.env.HOST?.trim() || "0.0.0.0";
const port = parsePort(process.env.PORT);
const canonicalPath = normalizeCanonicalPath(process.env.STATIC_CANONICAL_PATH);
const downloadHost = parseDownloadHost(process.env.STATIC_DOWNLOAD_HOST);
const headerRules = await readHeaderRules(resolve(root, "_headers"));
const notFoundFile = await resolveOptionalStaticFile(
	root,
	process.env.STATIC_NOT_FOUND_FILE,
	"STATIC_NOT_FOUND_FILE",
);
const staticProxy = readStaticProxyConfig(process.env);
const surfpoolProxy = readSurfpoolProxyConfig(process.env);
const tokenDirectory = createTokenDirectoryHandler({ apiKey: process.env.TOKENS_XYZ_API_KEY });

const server = Bun.serve({
	hostname: host,
	maxRequestBodySize: surfpoolProxy ? SURFPOOL_REQUEST_LIMIT : 4_096,
	port,
	async fetch(request) {
		const url = new URL(request.url);

		if (url.pathname === "/_health") {
			return new Response("ok", {
				headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" },
			});
		}

		if (downloadHost && url.hostname.toLowerCase().replace(/\.$/, "") === downloadHost) {
			if (
				(request.method !== "GET" && request.method !== "HEAD") ||
				!isDownloadPath(url.pathname)
			) {
				return new Response("Not Found", { status: 404 });
			}
			const path = resolve(root, `.${url.pathname}`);
			if (!(await Bun.file(path).exists())) return new Response("Not Found", { status: 404 });
			const realPath = await realpath(path);
			if (!isWithinRoot(realPath)) return new Response("Not Found", { status: 404 });
			return fileResponse(request, Bun.file(realPath), url.pathname, headerRules);
		}

		if (url.pathname === TOKEN_DIRECTORY_PATH) return tokenDirectory(request);

		// Reserve this namespace before the configurable account gateway and SPA fallback.
		if (isSurfpoolProxyPath(url.pathname)) {
			return surfpoolProxy
				? proxySurfpoolRequest(request, surfpoolProxy)
				: new Response("Not Found", { status: 404 });
		}

		if (staticProxy && matchesStaticProxyPath(url.pathname, staticProxy.paths)) {
			return proxyStaticRequest(request, staticProxy);
		}

		if (request.method !== "GET" && request.method !== "HEAD") {
			return new Response("Method Not Allowed", {
				headers: { Allow: "GET, HEAD" },
				status: 405,
			});
		}

		if (canonicalPath && url.pathname === "/") {
			return new Response(null, {
				headers: { Location: `${canonicalPath}${url.search}` },
				status: 302,
			});
		}

		const pathname = safePathname(url.pathname);
		if (!pathname) return new Response("Bad Request", { status: 400 });

		const requestedPath = resolve(root, `.${pathname}`);
		if (!isWithinRoot(requestedPath)) return new Response("Not Found", { status: 404 });

		const requestedFile = Bun.file(requestedPath);
		if (pathname !== "/" && (await requestedFile.exists())) {
			const realRequestedPath = await realpath(requestedPath);
			if (!isWithinRoot(realRequestedPath)) return new Response("Not Found", { status: 404 });
			return fileResponse(
				request,
				Bun.file(realRequestedPath),
				pathname,
				headerRules,
				realRequestedPath === indexPath,
			);
		}

		if (!hasFileExtension(pathname)) {
			const directoryIndexPath = resolve(requestedPath, "index.html");
			const directoryIndex = Bun.file(directoryIndexPath);
			if (isWithinRoot(directoryIndexPath) && (await directoryIndex.exists())) {
				const realDirectoryIndexPath = await realpath(directoryIndexPath);
				if (!isWithinRoot(realDirectoryIndexPath)) {
					return new Response("Not Found", { status: 404 });
				}
				return fileResponse(request, Bun.file(realDirectoryIndexPath), pathname, headerRules, true);
			}
		}

		if (notFoundFile) {
			return fileResponse(request, notFoundFile, pathname, headerRules, true, 404);
		}
		if (pathname !== "/" && hasFileExtension(pathname)) {
			return new Response("Not Found", { status: 404 });
		}
		return fileResponse(request, indexFile, pathname, headerRules, true);
	},
});

console.log(`Serving ${root} on http://${server.hostname}:${server.port}`);
if (staticProxy) {
	console.log(`Static gateway enabled for ${staticProxy.paths.join(", ")}`);
}

function parsePort(value: string | undefined): number {
	const input = value?.trim() || "8080";
	if (!/^\d+$/.test(input)) {
		throw new Error(`PORT must be an integer from 1 to 65535; received ${value ?? ""}.`);
	}
	const parsedPort = Number(input);
	if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65_535) {
		throw new Error(`PORT must be an integer from 1 to 65535; received ${value ?? ""}.`);
	}
	return parsedPort;
}

function parseDownloadHost(value: string | undefined): string | undefined {
	if (value === undefined) return undefined;
	const hostname = value.trim().toLowerCase();
	if (
		hostname.length > 253 ||
		!hostname.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
	) {
		throw new Error("STATIC_DOWNLOAD_HOST must be a hostname without a scheme, port, or path.");
	}
	return hostname;
}

function isDownloadPath(pathname: string): boolean {
	return (
		pathname === "/install.sh" ||
		/^\/downloads\/vega-(?:aarch64|x86_64)-(?:apple-darwin|unknown-linux-(?:gnu|musl))$/.test(
			pathname,
		)
	);
}

function normalizeCanonicalPath(value: string | undefined): string | undefined {
	const path = value?.trim();
	if (!path) return undefined;
	if (!path.startsWith("/") || path.startsWith("//")) {
		throw new Error("STATIC_CANONICAL_PATH must be an absolute path beginning with one slash.");
	}
	return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

function safePathname(value: string): string | undefined {
	try {
		const pathname = decodeURIComponent(value);
		return pathname.includes("\0") ? undefined : pathname;
	} catch {
		return undefined;
	}
}

function isWithinRoot(path: string): boolean {
	return path === root || path.startsWith(`${root}${sep}`);
}

function hasFileExtension(pathname: string): boolean {
	const name = pathname.slice(pathname.lastIndexOf("/") + 1);
	return name.includes(".");
}

async function fileResponse(
	request: Request,
	file: ReturnType<typeof Bun.file>,
	pathname: string,
	rules: readonly HeaderRule[],
	isIndex = false,
	status = 200,
): Promise<Response> {
	const headers = responseHeaders(pathname, rules, isIndex);
	if (!headers.has("Content-Type") && file.type) headers.set("Content-Type", file.type);
	if (isIndex) {
		const source = await file.text();
		const html = injectVegakeyRuntimeConfig(source, process.env);
		if (html !== source) {
			headers.set("Content-Type", "text/html; charset=utf-8");
			return new Response(request.method === "HEAD" ? null : html, { headers, status });
		}
	}
	return new Response(file, { headers, status });
}

function injectVegakeyRuntimeConfig(
	html: string,
	environment: Readonly<Record<string, string | undefined>>,
): string {
	const attributes = [
		["data-vegakey-account-origin", environment.VEGAKEY_ACCOUNT_ORIGIN],
		["data-vegakey-api-origin", environment.VEGAKEY_API_ORIGIN],
		["data-vegakey-playground-origin", environment.VEGAKEY_PLAYGROUND_ORIGIN],
	]
		.flatMap(([name, value]) => {
			const origin = normalizedPublicOrigin(value);
			return origin ? [` ${name}="${escapeHtmlAttribute(origin)}"`] : [];
		})
		.join("");
	if (!attributes) return html;
	return html.replace(/<html\b/i, (tag) => `${tag}${attributes}`);
}

function normalizedPublicOrigin(value: string | undefined): string | undefined {
	const input = value?.trim();
	if (!input) return undefined;
	try {
		const url = new URL(input);
		if (
			(url.protocol !== "https:" && !isLoopbackHttp(url)) ||
			url.username ||
			url.password ||
			url.pathname !== "/" ||
			url.search ||
			url.hash
		) {
			return undefined;
		}
		return url.origin;
	} catch {
		return undefined;
	}
}

function escapeHtmlAttribute(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll('"', "&quot;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");
}

function isLoopbackHttp(url: URL): boolean {
	return (
		url.protocol === "http:" &&
		(url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]")
	);
}

async function resolveOptionalStaticFile(
	staticRoot: string,
	value: string | undefined,
	variableName: string,
): Promise<ReturnType<typeof Bun.file> | undefined> {
	const input = value?.trim();
	if (!input) return undefined;

	const path = resolve(staticRoot, input);
	if (!isWithinRoot(path)) {
		throw new Error(`${variableName} must resolve inside ${staticRoot}.`);
	}
	const file = Bun.file(path);
	if (!(await file.exists())) {
		throw new Error(`${variableName} was not found at ${path}.`);
	}
	const realPath = await realpath(path);
	if (!isWithinRoot(realPath)) {
		throw new Error(`${variableName} resolves outside ${staticRoot}.`);
	}
	return Bun.file(realPath);
}

function responseHeaders(
	pathname: string,
	rules: readonly HeaderRule[],
	isIndex: boolean,
): Headers {
	const headers = new Headers({
		"Cache-Control": isIndex ? "no-store" : cacheControlFor(pathname),
		"X-Content-Type-Options": "nosniff",
	});

	for (const rule of rules) {
		if (!matchesPattern(pathname, rule.pattern)) continue;
		for (const [name, value] of rule.headers) headers.set(name, value);
	}

	return headers;
}

function cacheControlFor(pathname: string): string {
	const filename = pathname.slice(pathname.lastIndexOf("/") + 1);
	return /[-.][A-Za-z0-9_-]{8,}\./.test(filename)
		? "public, max-age=31536000, immutable"
		: "public, max-age=3600";
}

function matchesPattern(pathname: string, pattern: string): boolean {
	if (pattern === "/*" || pattern === "*") return true;
	if (pattern.endsWith("*")) return pathname.startsWith(pattern.slice(0, -1));
	return pathname === pattern;
}

async function readHeaderRules(path: string): Promise<readonly HeaderRule[]> {
	const file = Bun.file(path);
	if (!(await file.exists())) return [];

	const rules: HeaderRule[] = [];
	let pattern: string | undefined;
	let headers = new Map<string, string>();

	const finishRule = () => {
		if (pattern) rules.push({ headers, pattern });
		pattern = undefined;
		headers = new Map<string, string>();
	};

	for (const rawLine of (await file.text()).split(/\r?\n/)) {
		const line = rawLine.trimEnd();
		if (!line.trim() || line.trimStart().startsWith("#")) continue;

		if (!/^\s/.test(rawLine)) {
			finishRule();
			pattern = line.trim();
			continue;
		}

		const separator = line.indexOf(":");
		if (!pattern || separator < 1) continue;
		headers.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
	}

	finishRule();
	return rules;
}
