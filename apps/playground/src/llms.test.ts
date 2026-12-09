import { describe, expect, it } from "vitest";

import { buildPlaygroundLlmsTxt } from "../llms";

describe("playground llms.txt", () => {
	it("describes the account integration and honest demonstrator boundary", () => {
		const text = buildPlaygroundLlmsTxt({});

		expect(text).toContain("# Vegakey Account Playground");
		expect(text).toContain("createVegakeyAccountClient from @vegakey/sdk");
		expect(text).toContain("VegakeyAccountSurface and VegakeyAccountButton");
		expect(text).toContain("creates no wallet or agent permission");
		expect(text).toContain("real demo passkey");
		expect(text).toContain("SDK and React examples");
		expect(text).toContain("Payment request, Payment ready, Deposit, Receive funds");
		expect(text).toContain("Demo payment never sends funds");
		expect(text).toContain("no default account provider");
		expect(text).toContain("do not by themselves establish on-chain permissions");
	});

	it("does not advertise legacy commerce endpoints or invented production domains", () => {
		const text = buildPlaygroundLlmsTxt({
			VEGAKEY_API_ORIGIN: "https://api.vegakey.example",
			VEGAKEY_MCP_ORIGIN: "https://mcp.vegakey.example",
		});

		expect(text).not.toMatch(/https?:\/\//);
		expect(text).not.toMatch(/checkout|search_catalog|create_buy_link|openapi|x402/i);
	});
});
