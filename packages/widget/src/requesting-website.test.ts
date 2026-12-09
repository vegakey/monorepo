import { describe, expect, it } from "vitest";
import { requestingWebsite } from "./requesting-website";

describe("requesting website display", () => {
	it.each([
		["https://login.eu.example.com", "example.com", "login.eu.example.com"],
		["https://login.example.co.uk", "example.co.uk", "login.example.co.uk"],
		["https://login.alice.github.io", "alice.github.io", "login.alice.github.io"],
		["https://alice.github.io", "alice.github.io", "alice.github.io"],
		["https://playground.vegakey.localhost", "vegakey.localhost", "playground.vegakey.localhost"],
		["http://localhost:3000", "localhost:3000", "localhost:3000"],
		["http://127.0.0.1:3000", "127.0.0.1:3000", "127.0.0.1:3000"],
		["http://[2001:db8::1]:3000", "[2001:db8::1]:3000", "[2001:db8::1]:3000"],
		["https://login.example.com:8443", "example.com:8443", "login.example.com:8443"],
		["https://login.example.com:443", "example.com", "login.example.com"],
		[
			"https://user:secret@login.example.com:8443/private?token=secret#fragment",
			"example.com:8443",
			"login.example.com:8443",
		],
	])("defaults %s to %s and applies explicit false identically", (origin, host, fullHost) => {
		expect(requestingWebsite(origin)).toEqual({ host, fullHost });
		expect(requestingWebsite(origin, false)).toEqual({ host, fullHost });
		expect(requestingWebsite(origin, true)).toEqual({ host: fullHost, fullHost });
	});

	it("shows the complete hostname only when requested while removing URL-only details", () => {
		expect(
			requestingWebsite(
				"https://user:secret@login.eu.example.com:8443/private?token=secret#fragment",
				true,
			),
		).toEqual({ host: "login.eu.example.com:8443", fullHost: "login.eu.example.com:8443" });
	});

	it.each([
		undefined,
		"",
		"javascript:alert(1)",
		"data:text/html,hello",
		"blob:https://shop.example/identifier",
		"file:///private/account",
		"https://",
		"//shop.example",
		"not a URL",
	])("omits unsafe or invalid URL %s under both policies", (origin) => {
		expect(requestingWebsite(origin)).toBeNull();
		expect(requestingWebsite(origin, true)).toBeNull();
	});
});
