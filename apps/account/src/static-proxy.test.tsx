import { afterEach, describe, expect, it, vi } from "vitest";

import {
	matchesStaticProxyPath,
	proxyStaticRequest,
	readStaticProxyConfig,
} from "../../../scripts/static-proxy";

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("account static gateway", () => {
	it("requires an explicit origin and a narrow path allow-list", () => {
		expect(
			readStaticProxyConfig({
				STATIC_PROXY_ORIGIN: "https://api.vegakey.example",
				STATIC_PROXY_PATHS: "/api/v1/account,/auth/continue",
			}),
		).toEqual({
			origin: "https://api.vegakey.example",
			paths: ["/api/v1/account", "/auth/continue"],
		});
		expect(() =>
			readStaticProxyConfig({ STATIC_PROXY_ORIGIN: "https://api.vegakey.example" }),
		).toThrow("must be configured together");
		expect(() =>
			readStaticProxyConfig({
				STATIC_PROXY_ORIGIN: "https://api.vegakey.example/path",
				STATIC_PROXY_PATHS: "/api/v1/account",
			}),
		).toThrow("must be an HTTP(S) origin");
	});

	it("matches only the configured account routes", () => {
		const paths = ["/api/v1/account", "/auth/continue", "/auth/consent", "/api/auth/update-user"];
		expect(matchesStaticProxyPath("/api/v1/account/password", paths)).toBe(true);
		expect(matchesStaticProxyPath("/auth/continue", paths)).toBe(true);
		expect(matchesStaticProxyPath("/auth/consent", paths)).toBe(true);
		expect(matchesStaticProxyPath("/api/auth/update-user", paths)).toBe(true);
		expect(matchesStaticProxyPath("/api/v1/accounting", paths)).toBe(false);
		expect(matchesStaticProxyPath("/api/auth/update-users", paths)).toBe(false);
		expect(matchesStaticProxyPath("/api/auth/oauth2/token", paths)).toBe(false);
	});

	it("forwards the account request and preserves the auth response cookie", async () => {
		const upstream = vi.fn().mockResolvedValue(
			new Response(JSON.stringify({ status: true }), {
				headers: {
					connection: "keep-alive",
					"content-encoding": "gzip",
					"content-type": "application/json",
					"set-cookie":
						"__Secure-better-auth.session_token=signed-session; Path=/; HttpOnly; Secure; SameSite=Lax",
					"transfer-encoding": "chunked",
				},
			}),
		);
		vi.stubGlobal("fetch", upstream);
		const config = {
			origin: "https://api.vegakey.example",
			paths: ["/api/v1/account"],
		};
		const response = await proxyStaticRequest(
			new Request("https://account.vegakey.example/api/v1/account/password?source=oauth", {
				body: JSON.stringify({ mode: "sign-in" }),
				headers: {
					"content-type": "application/json",
					cookie: "__Secure-better-auth.session_token=existing",
					host: "account.vegakey.example",
				},
				method: "POST",
			}),
			config,
		);

		expect(upstream).toHaveBeenCalledTimes(1);
		const [target, init] = upstream.mock.calls[0] as unknown as [URL, RequestInit];
		expect(target.toString()).toBe(
			"https://api.vegakey.example/api/v1/account/password?source=oauth",
		);
		expect(new Headers(init.headers).has("host")).toBe(false);
		expect(new Headers(init.headers).get("cookie")).toBe(
			"__Secure-better-auth.session_token=existing",
		);
		expect(new Headers(init.headers).get("accept-encoding")).toBe("identity");
		expect(response.headers.get("set-cookie")).toContain(
			"__Secure-better-auth.session_token=signed-session",
		);
		expect(response.headers.has("connection")).toBe(false);
		expect(response.headers.has("content-encoding")).toBe(false);
		expect(response.headers.has("transfer-encoding")).toBe(false);
		await expect(response.json()).resolves.toEqual({ status: true });
	});
});
