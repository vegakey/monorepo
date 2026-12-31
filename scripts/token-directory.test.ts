import { describe, expect, test } from "bun:test";
import { createTokenDirectoryHandler, TOKEN_DIRECTORY_PATH } from "./token-directory";
import { playgroundTokenDirectoryPlugin } from "../apps/playground/token-directory";
import type { Connect, ViteDevServer, PreviewServer } from "vite";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SOL = "So11111111111111111111111111111111111111112";
const request = (query = "usd") =>
	new Request(`http://localhost${TOKEN_DIRECTORY_PATH}?q=${encodeURIComponent(query)}`);
const variant = (mint = USDC, extra = {}) => ({ mint, advisory: null, ...extra });
const asset = (variants: unknown[], extra = {}) => ({
	name: "US Dollar",
	symbol: "USD",
	advisories: [],
	variants,
	...extra,
});
const response = (results: unknown[]) => Response.json({ results });
const mockFetch = (callback: (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>) =>
	callback as typeof fetch;

describe("server token directory", () => {
	test("flattens variants using mint metadata, validates addresses and strips all extra fields", async () => {
		let calls = 0;
		const handler = createTokenDirectoryHandler({
			apiKey: "server-secret",
			fetch: mockFetch(async (input, init) => {
				calls++;
				const url = new URL(String(input));
				expect(url.origin + url.pathname).toBe("https://api.tokens.xyz/v1/assets/search");
				expect(Object.fromEntries(url.searchParams)).toEqual({
					q: "usd",
					limit: "10",
					variants: "all",
				});
				expect(new Headers(init?.headers).get("x-api-key")).toBe("server-secret");
				expect(init?.redirect).toBe("error");
				return response([
					asset([
						variant(USDC, { name: "USDC", symbol: "USDC", decimals: 6 }),
						variant(SOL),
						variant(USDC),
						variant("1".repeat(33)),
						variant("0".repeat(32)),
						variant("1".repeat(44)),
						variant("1".repeat(32), { chain: "ethereum" }),
					]),
				]);
			}),
		});
		const result = await handler(request("  usd  "));
		expect(await result.json()).toEqual({
			mints: [
				{ mint: USDC, name: "USDC", symbol: "USDC", iconUrl: null },
				{ mint: SOL, name: "US Dollar", symbol: "USD", iconUrl: null },
			],
		});
		expect(result.headers.get("cache-control")).toBe("no-store");
		await handler(request());
		expect(calls).toBe(1);
	});

	test("omits any advisory, including asset entries and later duplicate variants", async () => {
		const handler = createTokenDirectoryHandler({
			apiKey: "key",
			fetch: mockFetch(async () =>
				response([
					asset([variant(USDC), variant(SOL)]),
					asset([variant(USDC, { advisory: { status: "caution" } })], {
						advisories: [{ mint: SOL, status: "future-status" }],
					}),
				]),
			),
		});
		expect(await (await handler(request())).json()).toEqual({ mints: [] });
	});

	test("bounds results and labels and tolerates absent display metadata", async () => {
		const variants = Array.from({ length: 25 }, (_, index) =>
			variant(`${"1".repeat(31)}${"23456789ABCDEFGHJKLMNPQRST"[index]}`, {
				name: "a".repeat(200),
				symbol: "b".repeat(100),
			}),
		);
		const handler = createTokenDirectoryHandler({
			apiKey: "key",
			fetch: mockFetch(async () => response([asset(variants)])),
		});
		const body = await (await handler(request())).json();
		expect(body.mints).toHaveLength(20);
		expect(body.mints[0].name).toHaveLength(80);
		expect(body.mints[0].symbol).toHaveLength(24);
		const fallback = createTokenDirectoryHandler({
			apiKey: "key",
			fetch: mockFetch(async () => response([{ advisories: [], variants: [variant()] }])),
		});
		expect(await (await fallback(request())).json()).toEqual({
			mints: [{ mint: USDC, name: USDC, symbol: USDC.slice(0, 8), iconUrl: null }],
		});
	});

	test("accepts a rich variants=all payload larger than 256 KiB within the 1 MiB bound", async () => {
		const market = {
			source: "birdeye",
			price: 1,
			liquidity: 10000000,
			volume24hUSD: 1000000,
			volume1hUSD: 1000,
			trade1h: 50,
			trade24h: 500,
			uniqueWallet1h: 40,
			uniqueWallet24h: 400,
			marketCap: 100000000,
			fdv: 100000000,
			holder: 10000,
			totalSupply: 100000000,
			circulatingSupply: 100000000,
			priceChange24hPercent: 0,
			priceChange1hPercent: 0,
			decimals: 6,
			logoURI: "https://tokens.xyz/token.webp",
			lastTradeAt: 123456789,
			asOf: 123456789,
			lastFetchedAt: 123456789,
		};
		const payload = {
			results: [
				asset(
					Array.from({ length: 800 }, () =>
						variant(USDC, { name: "USD Coin", symbol: "USDC", market }),
					),
				),
			],
		};
		const encoded = JSON.stringify(payload);
		expect(new TextEncoder().encode(encoded).length).toBeGreaterThan(262144);
		const handler = createTokenDirectoryHandler({
			apiKey: "key",
			fetch: mockFetch(async () => new Response(encoded)),
		});
		expect(await (await handler(request())).json()).toEqual({
			mints: [{ mint: USDC, name: "USD Coin", symbol: "USDC", iconUrl: market.logoURI }],
		});
	});

	test.each([
		[
			"variant",
			{
				logoURI: "https://icons.test/variant.webp",
				market: { logoURI: "https://icons.test/market.webp" },
			},
			"https://icons.test/asset.webp",
			"https://icons.test/variant.webp",
		],
		[
			"market",
			{ market: { logoURI: "https://icons.test/market.webp" } },
			"https://icons.test/asset.webp",
			"https://icons.test/market.webp",
		],
		[
			"invalid variant",
			{
				logoURI: "http://icons.test/variant.webp",
				market: { logoURI: "https://icons.test/market.webp" },
			},
			"https://icons.test/asset.webp",
			"https://icons.test/market.webp",
		],
		[
			"invalid market",
			{ logoURI: null, market: { logoURI: "javascript:alert(1)" } },
			"https://icons.test/asset.webp",
			"https://icons.test/asset.webp",
		],
		[
			"absent market",
			{ market: null },
			"https://icons.test/asset.webp",
			"https://icons.test/asset.webp",
		],
		[
			"malformed market",
			{ market: [{ logoURI: "https://icons.test/market.webp" }] },
			"https://icons.test/asset.webp",
			"https://icons.test/asset.webp",
		],
	])(
		"uses the first valid icon for %s metadata without fetching images",
		async (_, metadata, imageUrl, expected) => {
			let calls = 0;
			const handler = createTokenDirectoryHandler({
				apiKey: "server-secret",
				fetch: mockFetch(async (input) => {
					calls++;
					expect(new URL(String(input)).hostname).toBe("api.tokens.xyz");
					return response([asset([variant(USDC, metadata)], { imageUrl })]);
				}),
			});
			const body = await (await handler(request())).json();
			expect(body.mints[0].iconUrl).toBe(expected);
			expect(JSON.stringify(body)).not.toContain("server-secret");
			expect(calls).toBe(1);
		},
	);

	test.each([
		undefined,
		null,
		42,
		{},
		"",
		"/icon.webp",
		"//icons.test/icon.webp",
		"http://icons.test/icon.webp",
		"data:image/svg+xml,<svg/>",
		"javascript:alert(1)",
		"https:icons.test/icon.webp",
		"https:///",
		"https://user:password@icons.test/icon.webp",
		"https://user@icons.test/icon.webp",
		"https://:password@icons.test/icon.webp",
		" https://icons.test/icon.webp",
		"https://icons.test/icon.webp ",
		"https://icons.test/white space.webp",
		"https://icons.test/\nicon.webp",
		"https://icons.test/\u007ficon.webp",
		"https://icons.test\\icon.webp",
		`https://icons.test/${"a".repeat(2030)}`,
	])("returns null for invalid icon URL %j at every metadata source", async (invalid) => {
		for (const [metadata, imageUrl] of [
			[{ logoURI: invalid }, undefined],
			[{ market: { logoURI: invalid } }, undefined],
			[{}, invalid],
		] as const) {
			const handler = createTokenDirectoryHandler({
				apiKey: "key",
				fetch: mockFetch(async () => response([asset([variant(USDC, metadata)], { imageUrl })])),
			});
			expect((await (await handler(request())).json()).mints[0].iconUrl).toBeNull();
		}
	});

	test.each([
		"https://icons.test/icon.webp?size=256&format=webp",
		"HTTPS://icons.test/icon.webp",
		`https://icons.test/${"a".repeat(2030 - 1)}`,
	])("preserves a valid bounded absolute HTTPS icon URL %s", async (url) => {
		const handler = createTokenDirectoryHandler({
			apiKey: "key",
			fetch: mockFetch(async () => response([asset([variant(USDC, { logoURI: url })])])),
		});
		expect((await (await handler(request())).json()).mints[0].iconUrl).toBe(url);
	});

	test("fails closed when mandatory advisory fields are missing", async () => {
		const handler = createTokenDirectoryHandler({
			apiKey: "key",
			fetch: mockFetch(async () =>
				response([{ variants: [variant(USDC)] }, asset([{ mint: SOL }])]),
			),
		});
		expect(await (await handler(request())).json()).toEqual({ mints: [] });
	});

	test("validates method and query before fetching and returns actionable missing-key failure", async () => {
		const handler = createTokenDirectoryHandler();
		for (const suffix of [
			"",
			"?q=x",
			"?q=usd&q=sol",
			"?q=usd&key=secret",
			`?q=${"x".repeat(101)}`,
			"?q=%00usd",
		]) {
			expect(
				(await handler(new Request(`http://localhost${TOKEN_DIRECTORY_PATH}${suffix}`))).status,
			).toBe(400);
		}
		const post = await handler(
			new Request(`http://localhost${TOKEN_DIRECTORY_PATH}?q=usd`, { method: "POST" }),
		);
		expect(post.status).toBe(405);
		expect(post.headers.get("allow")).toBe("GET");
		expect(
			(await handler(new Request(request(), { headers: { "content-length": "1" } }))).status,
		).toBe(400);
		const result = await handler(request());
		expect(result.status).toBe(503);
		expect(await result.text()).toContain("TOKENS_XYZ_API_KEY");
	});

	test("sanitizes upstream errors, redirects, malformed payloads and oversized bodies", async () => {
		for (const makeResponse of [
			() => new Response("secret", { status: 401 }),
			() => new Response("secret", { status: 302, headers: { Location: "https://evil.test" } }),
			() => Response.json({ wrong: [] }),
			() => new Response("not json secret"),
			() => new Response("secret", { headers: { "content-length": "1048577" } }),
			() => new Response("x".repeat(1048577)),
		]) {
			const handler = createTokenDirectoryHandler({
				apiKey: "secret",
				fetch: mockFetch(async () => makeResponse()),
			});
			const result = await handler(request());
			expect(result.status).toBe(502);
			expect(await result.text()).not.toContain("secret");
		}
		const handler = createTokenDirectoryHandler({
			apiKey: "secret",
			fetch: mockFetch(async () => {
				throw new Error("secret");
			}),
		});
		expect(await (await handler(request())).text()).not.toContain("secret");
	});

	test("coalesces identical searches, rejects a fifth distinct inflight call and caches success", async () => {
		let calls = 0;
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const handler = createTokenDirectoryHandler({
			apiKey: "key",
			fetch: mockFetch(async () => {
				calls++;
				await gate;
				return response([]);
			}),
		});
		const pending = [
			handler(request()),
			handler(request()),
			handler(request("sol")),
			handler(request("btc")),
			handler(request("eth")),
		];
		expect((await handler(request("xyz"))).status).toBe(429);
		expect(calls).toBe(4);
		release();
		expect((await Promise.all(pending)).every((result) => result.status === 200)).toBe(true);
		await handler(request());
		expect(calls).toBe(4);
	});

	test("bounds upstream calls per minute and expires cached entries", async () => {
		let time = 1_000;
		let calls = 0;
		const handler = createTokenDirectoryHandler({
			apiKey: "key",
			now: () => time,
			fetch: mockFetch(async () => {
				calls++;
				return response([]);
			}),
		});
		for (let index = 0; index < 60; index++)
			expect((await handler(request(`q${index}`))).status).toBe(200);
		expect((await handler(request("new-query"))).status).toBe(429);
		expect((await handler(request("q0"))).status).toBe(200);
		time += 60_001;
		expect((await handler(request("q0"))).status).toBe(200);
		expect(calls).toBe(61);
	});

	test("backs off on upstream quota errors and times out stalled requests", async () => {
		let calls = 0;
		const handler = createTokenDirectoryHandler({
			apiKey: "key",
			fetch: mockFetch(async () => {
				calls++;
				return new Response("secret", { status: 429 });
			}),
		});
		expect((await handler(request())).status).toBe(429);
		expect((await handler(request("sol"))).status).toBe(429);
		expect(calls).toBe(1);
		let signal: AbortSignal | null | undefined;
		const stalled = createTokenDirectoryHandler({
			apiKey: "key",
			timeoutMs: 5,
			fetch: mockFetch(async (_, init) => {
				signal = init?.signal;
				return new Promise(() => {});
			}),
		});
		expect((await stalled(request())).status).toBe(504);
		expect(signal?.aborted).toBe(true);
	});
});

test("Vite installs the shared handler before fallback in dev and preview", async () => {
	const plugin = playgroundTokenDirectoryPlugin({});
	const middleware: Connect.NextHandleFunction[] = [];
	const server = {
		middlewares: {
			use(handler: Connect.NextHandleFunction) {
				middleware.push(handler);
			},
		},
	};
	(plugin.configureServer as (server: ViteDevServer) => void)(server as unknown as ViteDevServer);
	(plugin.configurePreviewServer as (server: PreviewServer) => void)(
		server as unknown as PreviewServer,
	);
	expect(middleware).toHaveLength(2);
	for (const handle of middleware) {
		const headers: Record<string, string> = {};
		let nextCalls = 0;
		const result = await new Promise<{ status: number; body: string }>((resolve) => {
			const res = {
				statusCode: 0,
				setHeader(name: string, value: string) {
					headers[name] = value;
				},
				end(body: string) {
					resolve({ status: this.statusCode, body });
				},
			};
			handle(
				{ url: `${TOKEN_DIRECTORY_PATH}?q=usd`, method: "GET", headers: {} } as never,
				res as never,
				() => {
					nextCalls++;
				},
			);
		});
		expect(result.status).toBe(503);
		expect(result.body).toContain("TOKENS_XYZ_API_KEY");
		expect(headers["cache-control"]).toBe("no-store");
		expect(nextCalls).toBe(0);
		handle({ url: "/other", headers: {} } as never, {} as never, () => {
			nextCalls++;
		});
		expect(nextCalls).toBe(1);
	}
});
