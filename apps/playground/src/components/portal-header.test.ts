import { describe, expect, it } from "vitest";

import { resolveAccountUrl, resolveDocumentationUrl, resolveStoreUrl } from "./portal-header-links";

describe("portal header store link", () => {
	it.each(["localhost", "127.0.0.1", "[::1]"])("uses the local store for %s", (hostname) => {
		expect(resolveStoreUrl(hostname)).toBe("http://localhost:5174/");
	});

	it("uses the production store for deployed playgrounds", () => {
		expect(resolveStoreUrl("playground.vegakey.org")).toBe("https://store.vegakey.org/");
	});

	it("prefers the Store origin injected by Railway", () => {
		expect(resolveStoreUrl("playground.vegakey.org", "https://store.example.test")).toBe(
			"https://store.example.test/",
		);
	});
});

describe("portal header documentation link", () => {
	it.each(["localhost", "127.0.0.1", "[::1]"])("uses the local docs site for %s", (hostname) => {
		expect(resolveDocumentationUrl(hostname)).toBe("https://docs.vegakey.localhost/");
	});

	it("uses the production docs site for deployed playgrounds", () => {
		expect(resolveDocumentationUrl("playground.vegakey.org")).toBe("https://docs.vegakey.org/");
	});

	it.each(["", "fix-docs."])("uses the matching %sPortless docs site", (prefix) => {
		expect(
			resolveDocumentationUrl(
				`${prefix}playground.vegakey.localhost`,
				`http://${prefix}playground.vegakey.localhost:1355`,
			),
		).toBe(`http://${prefix}docs.vegakey.localhost:1355/`);
	});
});

describe("portal header account link", () => {
	it.each(["", "fix-ui."])("links the %sPortless playground to its account site", (prefix) => {
		expect(resolveAccountUrl(`${prefix}playground.vegakey.localhost`)).toBe(
			`https://${prefix}account.vegakey.localhost/`,
		);
	});

	it("preserves the local proxy protocol and port", () => {
		expect(
			resolveAccountUrl(
				"playground.vegakey.localhost",
				undefined,
				"http://playground.vegakey.localhost:1355",
			),
		).toBe("http://account.vegakey.localhost:1355/");
	});

	it.each(["localhost", "127.0.0.1", "[::1]"])(
		"uses the local account portal for %s",
		(hostname) => {
			expect(resolveAccountUrl(hostname)).toBe("http://127.0.0.1:4191/");
		},
	);

	it("uses the deployed account portal for remote playgrounds", () => {
		expect(resolveAccountUrl("playground.vegakey.org")).toBe("https://account.vegakey.org/");
	});

	it.each(["localhost", "playground.vegakey.org"])(
		"prefers the trusted configured origin on %s",
		(hostname) => {
			expect(resolveAccountUrl(hostname, "https://account.example.test")).toBe(
				"https://account.example.test/",
			);
		},
	);

	it("resolves the root of the configured origin", () => {
		expect(
			resolveAccountUrl(
				"playground.vegakey.org",
				"https://account.example.test/nested?query=value#section",
			),
		).toBe("https://account.example.test/");
	});

	it("ignores a blank configured origin", () => {
		expect(resolveAccountUrl("localhost", "  ")).toBe("http://127.0.0.1:4191/");
	});
});
