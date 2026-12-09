/** Server-only tokens.xyz adapter. Never import this module into browser code. */
export const TOKEN_DIRECTORY_PATH = "/__vegakey/tokens/search";
const UPSTREAM = "https://api.tokens.xyz/v1/assets/search";
const MAX_BODY_BYTES = 1_048_576;
const MAX_ICON_URL_LENGTH = 2_048;
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export interface DirectoryMint {
	readonly mint: string;
	readonly name: string;
	readonly symbol: string;
	readonly iconUrl: string | null;
}
interface Options {
	readonly apiKey?: string | undefined;
	readonly fetch?: typeof fetch;
	readonly now?: () => number;
	readonly timeoutMs?: number;
}
type SearchResult = { mints: DirectoryMint[] };
class DirectoryError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

function json(value: unknown, status = 200): Response {
	return Response.json(value, {
		status,
		headers: {
			"Cache-Control": "no-store",
			"X-Content-Type-Options": "nosniff",
			...(status === 405 ? { Allow: "GET" } : {}),
			...(status === 429 ? { "Retry-After": "30" } : {}),
		},
	});
}

/** Each instance owns a bounded, process-local quota and cache. */
export function createTokenDirectoryHandler(options: Options = {}) {
	const apiKey = options.apiKey?.trim();
	const fetcher = options.fetch ?? fetch;
	const now = options.now ?? Date.now;
	const cache = new Map<string, { expires: number; value: SearchResult }>();
	const inflight = new Map<string, Promise<SearchResult>>();
	let starts: number[] = [];
	let cooldownUntil = 0;

	async function search(query: string): Promise<SearchResult> {
		const controller = new AbortController();
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			const work = async () => {
				const url = new URL(UPSTREAM);
				url.search = new URLSearchParams({ q: query, limit: "10", variants: "all" }).toString();
				const response = await fetcher(url, {
					headers: { "x-api-key": apiKey!, Accept: "application/json" },
					redirect: "error",
					signal: controller.signal,
				});
				if (!response.ok) {
					await response.body?.cancel();
					if (response.status === 429) {
						cooldownUntil = now() + 30_000;
						throw new DirectoryError(429, "Mint search is busy. Try again shortly.");
					}
					throw new DirectoryError(502, "Mint search is unavailable. Try again shortly.");
				}
				return flattenMints(await readJson(response));
			};
			const timeout = new Promise<never>((_, reject) => {
				timer = setTimeout(() => {
					controller.abort();
					reject(new DirectoryError(504, "Mint search timed out. Try again shortly."));
				}, options.timeoutMs ?? 5_000);
			});
			return await Promise.race([work(), timeout]);
		} catch (error) {
			cooldownUntil = Math.max(cooldownUntil, now() + 5_000);
			throw error instanceof DirectoryError
				? error
				: new DirectoryError(502, "Mint search is unavailable. Try again shortly.");
		} finally {
			clearTimeout(timer);
			controller.abort();
		}
	}

	return async (
		request: Pick<Request, "url" | "method" | "headers" | "body">,
	): Promise<Response> => {
		const url = new URL(request.url);
		if (url.pathname !== TOKEN_DIRECTORY_PATH) return json({ error: "Not found." }, 404);
		if (request.method !== "GET") return json({ error: "Use GET for mint search." }, 405);
		const queries = url.searchParams.getAll("q");
		const query = queries[0]?.trim() ?? "";
		if (
			url.search.length > 1_024 ||
			queries.length !== 1 ||
			[...url.searchParams.keys()].some((key) => key !== "q") ||
			query.length < 2 ||
			query.length > 100 ||
			[...query].some(isControl) ||
			request.body !== null ||
			request.headers.has("transfer-encoding") ||
			(request.headers.has("content-length") && request.headers.get("content-length") !== "0")
		)
			return json({ error: "Provide one search query between 2 and 100 characters." }, 400);
		if (!apiKey)
			return json(
				{ error: "Mint search is not configured. Set TOKENS_XYZ_API_KEY on the server." },
				503,
			);
		const cached = cache.get(query);
		if (cached && cached.expires > now()) return json(cached.value);
		if (cached) cache.delete(query);
		let pending = inflight.get(query);
		if (!pending) {
			starts = starts.filter((time) => time > now() - 60_000);
			if (cooldownUntil > now() || inflight.size >= 4 || starts.length >= 60) {
				return json({ error: "Mint search is busy. Try again shortly." }, 429);
			}
			starts.push(now());
			pending = search(query)
				.then((value) => {
					if (cache.size >= 128) cache.delete(cache.keys().next().value!);
					cache.set(query, { value, expires: now() + 60_000 });
					return value;
				})
				.finally(() => inflight.delete(query));
			inflight.set(query, pending);
		}
		try {
			return json(await pending);
		} catch (error) {
			return json({ error: (error as DirectoryError).message }, (error as DirectoryError).status);
		}
	};
}

async function readJson(response: Response): Promise<unknown> {
	const length = response.headers.get("content-length");
	if (length && (!/^\d+$/.test(length) || Number(length) > MAX_BODY_BYTES)) {
		await response.body?.cancel();
		throw new Error("Invalid response size");
	}
	const reader = response.body?.getReader();
	if (!reader) throw new Error("Missing response body");
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > MAX_BODY_BYTES) throw new Error("Response too large");
			chunks.push(value);
		}
	} catch (error) {
		await reader.cancel();
		throw error;
	} finally {
		reader.releaseLock();
	}
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.length;
	}
	return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

function record(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}
function isMint(value: unknown): value is string {
	if (typeof value !== "string" || value.length < 32 || value.length > 44) return false;
	let number = 0n;
	for (const character of value) {
		const digit = BASE58.indexOf(character);
		if (digit < 0) return false;
		number = number * 58n + BigInt(digit);
	}
	let bytes = 0;
	while (number > 0n) {
		bytes++;
		number >>= 8n;
	}
	return bytes + (value.match(/^1*/)?.[0].length ?? 0) === 32;
}
function isControl(character: string): boolean {
	const code = character.charCodeAt(0);
	return code < 32 || code === 127;
}
function label(value: unknown, maximum: number): string | undefined {
	return typeof value === "string"
		? [...value]
				.filter((character) => !isControl(character))
				.join("")
				.trim()
				.slice(0, maximum) || undefined
		: undefined;
}
function iconUrl(value: unknown): string | null {
	if (
		typeof value !== "string" ||
		value.length > MAX_ICON_URL_LENGTH ||
		!/^https:\/\//i.test(value) ||
		[...value].some((character) => isControl(character) || /\s/.test(character)) ||
		value.includes("\\")
	)
		return null;
	try {
		const url = new URL(value);
		return url.protocol === "https:" && url.hostname && !url.username && !url.password
			? value
			: null;
	} catch {
		return null;
	}
}
function flattenMints(payload: unknown): SearchResult {
	const results = record(payload)?.results;
	if (!Array.isArray(results)) throw new Error("Invalid search response");
	const blocked = new Set<string>();
	const candidates: DirectoryMint[] = [];
	for (const value of results.slice(0, 10)) {
		const asset = record(value);
		if (!asset || !Array.isArray(asset.advisories) || !Array.isArray(asset.variants)) continue;
		for (const advisory of asset.advisories) {
			const mint = record(advisory)?.mint;
			if (typeof mint === "string") blocked.add(mint);
		}
		for (const item of asset.variants) {
			const variant = record(item);
			if (!variant || !isMint(variant.mint)) continue;
			if (variant.advisory !== null) {
				blocked.add(variant.mint);
				continue;
			}
			if (variant.chain !== undefined && variant.chain !== "solana") continue;
			candidates.push({
				mint: variant.mint,
				name: label(variant.name, 80) ?? label(asset.name, 80) ?? variant.mint,
				symbol: label(variant.symbol, 24) ?? label(asset.symbol, 24) ?? variant.mint.slice(0, 8),
				iconUrl:
					iconUrl(variant.logoURI) ??
					iconUrl(record(variant.market)?.logoURI) ??
					iconUrl(asset.imageUrl),
			});
		}
	}
	const seen = new Set<string>();
	return {
		mints: candidates
			.filter(({ mint }) => {
				if (blocked.has(mint) || seen.has(mint)) return false;
				seen.add(mint);
				return true;
			})
			.slice(0, 20),
	};
}
