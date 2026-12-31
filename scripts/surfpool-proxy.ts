/** Server-only gateway. The browser can select neither the upstream nor its path. */
export const SURFPOOL_REQUEST_LIMIT = 65_536;
const RESPONSE_LIMIT = 8 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const PREFIX = "/__vegakey/localnet";
const PUBLIC_GENESIS = new Set([
	"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
	"EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
	"4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
]);

export interface SurfpoolProxyConfig {
	readonly origin: string;
	/** Local development only: a loopback sponsorship server rather than the hosted gateway. */
	readonly sponsorshipOrigin?: string;
}

export function readSurfpoolProxyConfig(
	env: Readonly<Record<string, string | undefined>>,
): SurfpoolProxyConfig | undefined {
	const value = env.VEGAKEY_SURFPOOL_ORIGIN?.trim();
	if (!value) return undefined;
	const origin = new URL(value);
	if (
		!["http:", "https:"].includes(origin.protocol) ||
		origin.username ||
		origin.password ||
		origin.pathname !== "/" ||
		origin.search ||
		origin.hash
	) {
		throw new Error(
			"VEGAKEY_SURFPOOL_ORIGIN must be an HTTP(S) origin without credentials or a path.",
		);
	}
	return { origin: origin.origin };
}

export function isSurfpoolProxyPath(pathname: string): boolean {
	return pathname === PREFIX || pathname.startsWith(`${PREFIX}/`);
}

export async function proxySurfpoolRequest(
	request: Request,
	config: SurfpoolProxyConfig,
): Promise<Response> {
	const url = new URL(request.url);
	const configuration = url.pathname === `${PREFIX}/config`;
	const sponsorship = url.pathname === `${PREFIX}/sponsorship`;
	if (!configuration && !sponsorship && url.pathname !== `${PREFIX}/rpc`) return reply(404);
	if (url.search) return reply(400);
	const method = configuration ? "GET" : "POST";
	if (request.method !== method) return reply(405, { Allow: method });
	if (sponsorship && request.headers.get("x-vegakey-network") !== "localnet") return reply(403);
	// Same-origin fetches need no browser authority. Cross-site requests cannot use this gateway.
	const origin = request.headers.get("origin");
	if (
		(origin && !matchesBrowserOrigin(origin, url)) ||
		request.headers.get("sec-fetch-site") === "cross-site"
	) {
		return reply(403);
	}
	if (
		!configuration &&
		request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !==
			"application/json"
	) {
		return reply(415);
	}
	const signal = AbortSignal.any([request.signal, AbortSignal.timeout(TIMEOUT_MS)]);
	try {
		let body: Uint8Array | undefined;
		if (!configuration) {
			const declaredLength = request.headers.get("content-length");
			if (
				declaredLength &&
				(!/^\d+$/.test(declaredLength) || Number(declaredLength) > SURFPOOL_REQUEST_LIMIT)
			) {
				return reply(413);
			}
			try {
				body = await readBounded(request.body, SURFPOOL_REQUEST_LIMIT, signal);
			} catch (error) {
				if (error instanceof BodyLimitError) return reply(413);
				throw error;
			}
			try {
				const input: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
				const calls = Array.isArray(input) ? input : [input];
				if (!calls.length || calls.some((call) => !isRpcCall(call))) return reply(400);
				if (sponsorship && (Array.isArray(input) || !isSponsorshipCall(input))) return reply(400);
			} catch {
				return reply(400);
			}
		}
		const target = sponsorship
			? new URL("/sponsorship", config.sponsorshipOrigin ?? config.origin)
			: new URL(configuration ? "/config" : "/rpc", config.origin);
		const response = await fetch(target, {
			method,
			// Construct headers from scratch. Cookies, auth and forwarding headers never leave this host.
			headers: {
				Accept: "application/json",
				"Content-Type": "application/json",
				...(sponsorship ? { "x-vegakey-network": "localnet" } : {}),
			},
			...(body ? { body: body as BodyInit } : {}),
			redirect: "manual",
			signal,
		});
		if (!response.ok) {
			void response.body?.cancel();
			return reply(502);
		}
		const bytes = await readBounded(response.body, configuration ? 4096 : RESPONSE_LIMIT, signal);
		if (configuration) {
			const input: unknown = JSON.parse(new TextDecoder().decode(bytes));
			if (!isConfiguration(input)) return reply(502);
			// Return only the public contract even if the private gateway includes extra fields.
			return json(
				JSON.stringify({
					programAddress: input.programAddress,
					genesisHash: input.genesisHash,
					rpcPath: `${PREFIX}/rpc`,
					...(input.sponsorshipPath ? { sponsorshipPath: input.sponsorshipPath } : {}),
				}),
			);
		}
		return json(bytes as BodyInit);
	} catch {
		return reply(signal.aborted ? 504 : 502);
	}
}

function isRpcCall(input: unknown): boolean {
	return (
		typeof input === "object" &&
		input !== null &&
		!Array.isArray(input) &&
		"jsonrpc" in input &&
		input.jsonrpc === "2.0" &&
		"method" in input &&
		typeof input.method === "string" &&
		input.method.length > 0
	);
}

function isSponsorshipCall(input: unknown): boolean {
	return (
		typeof input === "object" &&
		input !== null &&
		"id" in input &&
		(typeof input.id === "number" || typeof input.id === "string") &&
		"method" in input &&
		(input.method === "getPayerSigner" || input.method === "signTransaction")
	);
}

function matchesBrowserOrigin(origin: string, requestUrl: URL): boolean {
	if (origin === requestUrl.origin) return true;
	try {
		const browser = new URL(origin);
		// Hosting terminates HTTPS before Bun. Keep the exact host/port and permit only
		// the secure external scheme, without trusting client-supplied forwarded headers.
		return (
			requestUrl.protocol === "http:" &&
			browser.protocol === "https:" &&
			browser.host === requestUrl.host &&
			browser.origin === origin
		);
	} catch {
		return false;
	}
}

function isConfiguration(input: unknown): input is {
	programAddress: string;
	genesisHash: string;
	sponsorshipPath?: string;
} {
	return (
		typeof input === "object" &&
		input !== null &&
		"rpcPath" in input &&
		input.rpcPath === `${PREFIX}/rpc` &&
		"programAddress" in input &&
		isAddress(input.programAddress) &&
		"genesisHash" in input &&
		isAddress(input.genesisHash) &&
		!PUBLIC_GENESIS.has(input.genesisHash) &&
		(!("sponsorshipPath" in input) || input.sponsorshipPath === `${PREFIX}/sponsorship`)
	);
}

/** Canonical base58 encoding of exactly 32 bytes, without a client SDK dependency. */
function isAddress(value: unknown): value is string {
	if (typeof value !== "string" || value.length < 32 || value.length > 44) return false;
	const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
	let decoded = 0n;
	for (const character of value) {
		const digit = alphabet.indexOf(character);
		if (digit < 0) return false;
		decoded = decoded * 58n + BigInt(digit);
	}
	let length = value.match(/^1*/)?.[0].length ?? 0;
	while (decoded > 0n) {
		length++;
		decoded >>= 8n;
	}
	return length === 32;
}

class BodyLimitError extends Error {}

async function readBounded(
	stream: ReadableStream<Uint8Array> | null,
	limit: number,
	signal: AbortSignal,
): Promise<Uint8Array> {
	if (!stream) return new Uint8Array();
	const reader = stream.getReader();
	const abort = () => {
		void reader.cancel().catch(() => {});
	};
	signal.addEventListener("abort", abort, { once: true });
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		while (true) {
			signal.throwIfAborted();
			const { done, value } = await reader.read();
			signal.throwIfAborted();
			if (done) break;
			size += value.byteLength;
			if (size > limit) throw new BodyLimitError();
			chunks.push(value);
		}
		const bytes = new Uint8Array(size);
		let offset = 0;
		for (const chunk of chunks) {
			bytes.set(chunk, offset);
			offset += chunk.byteLength;
		}
		return bytes;
	} finally {
		signal.removeEventListener("abort", abort);
		void reader.cancel().catch(() => {});
	}
}

function json(body: BodyInit): Response {
	return new Response(body, {
		headers: {
			"Content-Type": "application/json",
			"Cache-Control": "no-store",
			"X-Content-Type-Options": "nosniff",
		},
	});
}

function reply(status: number, headers?: HeadersInit): Response {
	return new Response(null, { status, headers: { "Cache-Control": "no-store", ...headers } });
}
