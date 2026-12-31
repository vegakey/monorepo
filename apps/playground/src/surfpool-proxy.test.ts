// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	isSurfpoolProxyPath,
	proxySurfpoolRequest,
	readSurfpoolProxyConfig,
	SURFPOOL_REQUEST_LIMIT,
} from "../../../scripts/surfpool-proxy";

const config = { origin: "http://surfpool.internal:8080" };
const publicConfig = {
	programAddress: "BPFLoaderUpgradeab1e11111111111111111111111",
	genesisHash: "11111111111111111111111111111111",
	rpcPath: "/__vegakey/localnet/rpc",
};
const call = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getGenesisHash" });
function request(path = "/rpc", init: RequestInit = {}): Request {
	if (path === "/sponsorship") {
		const headers = new Headers(init.headers);
		headers.set("x-vegakey-network", "localnet");
		init = { ...init, headers };
	}
	return new Request(`https://playground.example/__vegakey/localnet${path}`, init);
}
function rpc(body = call, headers: HeadersInit = {}, init: RequestInit = {}): Request {
	return request("/rpc", {
		method: "POST",
		body,
		headers: { "Content-Type": "application/json", ...headers },
		...init,
	});
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("hosted Surfpool gateway", () => {
	it("forwards only sign-only sponsorship methods to the fixed gateway", async () => {
		const upstream = vi
			.fn()
			.mockImplementation(() => Response.json({ jsonrpc: "2.0", id: 1, result: {} }));
		vi.stubGlobal("fetch", upstream);
		for (const method of ["getPayerSigner", "signTransaction"]) {
			const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {} });
			const response = await proxySurfpoolRequest(
				request("/sponsorship", {
					method: "POST",
					headers: { "content-type": "application/json", cookie: "private=1" },
					body,
				}),
				config,
			);
			expect(response.status).toBe(200);
			expect(upstream.mock.lastCall?.[0].href).toBe("http://surfpool.internal:8080/sponsorship");
			expect(new Headers(upstream.mock.lastCall?.[1].headers).has("cookie")).toBe(false);
			expect(new Headers(upstream.mock.lastCall?.[1].headers).get("x-vegakey-network")).toBe(
				"localnet",
			);
		}
		upstream.mockClear();
		for (const input of [
			{ jsonrpc: "2.0", id: 1, method: "signAndSendTransaction" },
			{ jsonrpc: "2.0", id: 1, method: "sendTransaction" },
			{ jsonrpc: "2.0", method: "signTransaction" },
			[{ jsonrpc: "2.0", id: 1, method: "getPayerSigner" }],
		]) {
			expect(
				(
					await proxySurfpoolRequest(
						request("/sponsorship", {
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify(input),
						}),
						config,
					)
				).status,
			).toBe(400);
		}
		expect(upstream).not.toHaveBeenCalled();
	});

	it("rejects missing or Devnet network context before contacting the public Localnet sponsor", async () => {
		const upstream = vi.fn();
		vi.stubGlobal("fetch", upstream);
		for (const network of [undefined, "devnet"]) {
			const headers = new Headers({ "content-type": "application/json" });
			if (network) headers.set("x-vegakey-network", network);
			const input = new Request("https://playground.example/__vegakey/localnet/sponsorship", {
				method: "POST",
				headers,
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getPayerSigner" }),
			});
			expect((await proxySurfpoolRequest(input, config)).status).toBe(403);
		}
		expect(upstream).not.toHaveBeenCalled();
	});

	it("publishes optional sponsorship only at the fixed same-origin path", async () => {
		const upstream = vi
			.fn()
			.mockResolvedValue(
				Response.json({ ...publicConfig, sponsorshipPath: "/__vegakey/localnet/sponsorship" }),
			);
		vi.stubGlobal("fetch", upstream);
		await expect((await proxySurfpoolRequest(request("/config"), config)).json()).resolves.toEqual({
			...publicConfig,
			sponsorshipPath: "/__vegakey/localnet/sponsorship",
		});
		for (const sponsorshipPath of ["https://evil.example", "/sponsorship", null, ""]) {
			upstream.mockResolvedValue(Response.json({ ...publicConfig, sponsorshipPath }));
			expect((await proxySurfpoolRequest(request("/config"), config)).status).toBe(502);
		}
	});

	it("uses the fixed loopback sponsorship gateway in local development", async () => {
		const upstream = vi.fn().mockResolvedValue(Response.json({ result: {} }));
		vi.stubGlobal("fetch", upstream);
		const input = request("/sponsorship", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getPayerSigner" }),
		});
		expect(
			(await proxySurfpoolRequest(input, { ...config, sponsorshipOrigin: "http://127.0.0.1:8082" }))
				.status,
		).toBe(200);
		expect(upstream.mock.lastCall?.[0].href).toBe("http://127.0.0.1:8082/sponsorship");
	});

	it("requires an explicit server origin with no credentials, path or query", () => {
		expect(readSurfpoolProxyConfig({})).toBeUndefined();
		expect(
			readSurfpoolProxyConfig({ VEGAKEY_SURFPOOL_ORIGIN: " http://surfpool.internal:8080/ " }),
		).toEqual(config);
		for (const origin of [
			"file:///rpc",
			"https://user:secret@surfpool.internal",
			"https://surfpool.internal/rpc",
			"https://surfpool.internal?url=http://evil.example",
			"https://surfpool.internal#rpc",
			"//evil.example",
		]) {
			expect(() => readSurfpoolProxyConfig({ VEGAKEY_SURFPOOL_ORIGIN: origin })).toThrow();
		}
	});

	it("reserves the localnet namespace while matching exact upstream routes only", async () => {
		const upstream = vi.fn();
		vi.stubGlobal("fetch", upstream);
		expect(isSurfpoolProxyPath("/__vegakey/localnet")).toBe(true);
		expect(isSurfpoolProxyPath("/__vegakey/localnet/rpc/evil")).toBe(true);
		expect(isSurfpoolProxyPath("/__vegakey/localnetwork/rpc")).toBe(false);
		for (const path of ["", "/rpc/", "/rpc/evil", "/config/evil", "/RPC", "/%72pc"]) {
			expect((await proxySurfpoolRequest(request(path), config)).status).toBe(404);
		}
		expect(
			(await proxySurfpoolRequest(request("/config?upstream=https://evil.example"), config)).status,
		).toBe(400);
		expect(
			(
				await proxySurfpoolRequest(
					request("/rpc?url=https://evil.example", { method: "POST" }),
					config,
				)
			).status,
		).toBe(400);
		expect(upstream).not.toHaveBeenCalled();
	});

	it("allows only GET config and POST JSON RPC", async () => {
		const upstream = vi.fn();
		vi.stubGlobal("fetch", upstream);
		for (const [path, method, allow] of [
			["/rpc", "GET", "POST"],
			["/config", "POST", "GET"],
			["/rpc", "OPTIONS", "POST"],
			["/config", "HEAD", "GET"],
		] as const) {
			const response = await proxySurfpoolRequest(request(path, { method }), config);
			expect(response.status).toBe(405);
			expect(response.headers.get("allow")).toBe(allow);
		}
		expect(
			(await proxySurfpoolRequest(rpc(call, { "Content-Type": "text/plain" }), config)).status,
		).toBe(415);
		for (const body of [
			"",
			"{",
			"[]",
			"null",
			"{}",
			'{"jsonrpc":"1.0","method":"getGenesisHash"}',
		]) {
			expect((await proxySurfpoolRequest(rpc(body), config)).status).toBe(400);
		}
		expect(upstream).not.toHaveBeenCalled();
	});

	it("rejects declared and streamed oversized bodies before forwarding", async () => {
		const upstream = vi.fn();
		vi.stubGlobal("fetch", upstream);
		expect(
			(
				await proxySurfpoolRequest(
					rpc(call, { "content-length": String(SURFPOOL_REQUEST_LIMIT + 1) }),
					config,
				)
			).status,
		).toBe(413);
		expect(
			(await proxySurfpoolRequest(rpc(" ".repeat(SURFPOOL_REQUEST_LIMIT + 1)), config)).status,
		).toBe(413);
		expect(upstream).not.toHaveBeenCalled();
	});

	it("forwards transaction envelopes larger than the former 4 KiB static limit", async () => {
		const upstream = vi.fn().mockResolvedValue(Response.json({ result: "signature" }));
		vi.stubGlobal("fetch", upstream);
		const body = JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "sendTransaction",
			params: ["A".repeat(8192), { encoding: "base64" }],
		});
		expect(body.length).toBeGreaterThan(4096);
		expect((await proxySurfpoolRequest(rpc(body), config)).status).toBe(200);
		const init = upstream.mock.calls[0]?.[1] as RequestInit;
		expect(new TextDecoder().decode(init.body as Uint8Array)).toBe(body);
	});

	it("blocks cross-site requests without forwarding", async () => {
		const upstream = vi.fn();
		vi.stubGlobal("fetch", upstream);
		expect(
			(await proxySurfpoolRequest(rpc(call, { origin: "https://evil.example" }), config)).status,
		).toBe(403);
		expect(
			(await proxySurfpoolRequest(rpc(call, { "sec-fetch-site": "cross-site" }), config)).status,
		).toBe(403);
		expect(upstream).not.toHaveBeenCalled();
	});

	it("accepts HTTPS on the same host after TLS termination without trusting forwarded hosts", async () => {
		const upstream = vi.fn().mockImplementation(() => Response.json({ result: "ok" }));
		vi.stubGlobal("fetch", upstream);
		const makeRequest = (origin: string) =>
			new Request("http://playground.example/__vegakey/localnet/rpc", {
				method: "POST",
				body: call,
				headers: { origin, "content-type": "application/json", "x-forwarded-host": "evil.example" },
			});
		expect(
			(await proxySurfpoolRequest(makeRequest("https://playground.example"), config)).status,
		).toBe(200);
		for (const origin of [
			"https://evil.example",
			"https://playground.example:8443",
			"null",
			"https://playground.example/path",
		]) {
			expect((await proxySurfpoolRequest(makeRequest(origin), config)).status).toBe(403);
		}
		expect(upstream).toHaveBeenCalledOnce();
	});

	it("uses fixed RPC targets and removes all browser and upstream authority headers", async () => {
		const upstream = vi.fn().mockResolvedValue(
			new Response('{"result":"ok"}', {
				headers: {
					"set-cookie": "secret=1",
					location: "https://evil.example",
					"access-control-allow-origin": "*",
					authorization: "private",
				},
			}),
		);
		vi.stubGlobal("fetch", upstream);
		const response = await proxySurfpoolRequest(
			rpc(call, {
				cookie: "session=private",
				authorization: "Bearer secret",
				"proxy-authorization": "secret",
				origin: "https://playground.example",
				host: "evil.example",
				"x-forwarded-host": "evil.example",
			}),
			config,
		);
		const [target, init] = upstream.mock.calls[0] as [URL, RequestInit];
		expect(target.href).toBe("http://surfpool.internal:8080/rpc");
		expect(init.redirect).toBe("manual");
		expect(init.signal).toBeInstanceOf(AbortSignal);
		expect(Object.fromEntries(new Headers(init.headers))).toEqual({
			accept: "application/json",
			"content-type": "application/json",
		});
		expect(new TextDecoder().decode(init.body as Uint8Array)).toBe(call);
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("no-store");
		for (const name of ["set-cookie", "location", "access-control-allow-origin", "authorization"])
			expect(response.headers.has(name)).toBe(false);
		await expect(response.json()).resolves.toEqual({ result: "ok" });
	});

	it("publishes only validated config fields from the fixed private /config target", async () => {
		const upstream = vi.fn().mockResolvedValue(
			Response.json({
				...publicConfig,
				privateKey: "must-not-leak",
				rpcUrl: "https://evil.example",
			}),
		);
		vi.stubGlobal("fetch", upstream);
		const response = await proxySurfpoolRequest(request("/config"), config);
		expect(upstream.mock.calls[0]?.[0].href).toBe("http://surfpool.internal:8080/config");
		await expect(response.json()).resolves.toEqual(publicConfig);
	});

	it("fails closed on malformed addresses, remote RPC paths and public genesis hashes", async () => {
		const upstream = vi.fn();
		vi.stubGlobal("fetch", upstream);
		for (const input of [
			null,
			{},
			{ ...publicConfig, programAddress: "not-an-address" },
			{ ...publicConfig, genesisHash: "1".repeat(33) },
			{ ...publicConfig, rpcPath: "https://evil.example/rpc" },
			...[
				"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
				"EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
				"4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
			].map((genesisHash) => ({ ...publicConfig, genesisHash })),
		]) {
			upstream.mockResolvedValueOnce(Response.json(input));
			expect((await proxySurfpoolRequest(request("/config"), config)).status).toBe(502);
		}
	});

	it("does not follow upstream redirects or expose failed response bodies", async () => {
		const upstream = vi.fn().mockResolvedValue(
			new Response("private details", {
				status: 302,
				headers: { location: "https://evil.example" },
			}),
		);
		vi.stubGlobal("fetch", upstream);
		const response = await proxySurfpoolRequest(request("/config"), config);
		expect(response.status).toBe(502);
		expect(await response.text()).toBe("");
		expect(upstream).toHaveBeenCalledOnce();
	});

	it("aborts slow body reads and bounds private config response size", async () => {
		const upstream = vi.fn().mockResolvedValue(new Response("x".repeat(4097)));
		vi.stubGlobal("fetch", upstream);
		expect((await proxySurfpoolRequest(request("/config"), config)).status).toBe(502);
		const timeout = new AbortController();
		vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
		const pending = proxySurfpoolRequest(
			new Request("https://playground.example/__vegakey/localnet/rpc", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: new ReadableStream(),
				duplex: "half",
			} as RequestInit),
			config,
		);
		timeout.abort();
		expect((await pending).status).toBe(504);
		expect(upstream).toHaveBeenCalledOnce();
	});
});
