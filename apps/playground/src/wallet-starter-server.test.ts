// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleApi } from "../../../examples/shared/server";
const env = {
	APP_ORIGIN: "https://app.example.test",
	ACCOUNT_ORIGIN: "https://account.example.test",
	WALLET_ASSERTION_ORIGIN: "https://account.example.test",
	WALLET_RPC_URL: "https://rpc.example.test",
	WALLET_NETWORK: "localnet",
	WALLET_GENESIS_HASH: "genesis",
	WALLET_PROGRAM_ADDRESS: "program",
	SPONSOR_URL: "https://sponsor.example.test",
	SPONSOR_KEY: "server-secret",
	SPONSOR_SIGNER_ADDRESS: "signer",
};
function call(method: string, origin = env.APP_ORIGIN, params: unknown = []) {
	return new Request(`${env.APP_ORIGIN}/api/sponsor`, {
		method: "POST",
		headers: {
			origin,
			"content-type": "application/json",
			cookie: "do-not-forward",
			"x-vegakey-network": "localnet",
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	});
}
describe("starter sponsorship boundary", () => {
	beforeEach(() => {
		for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
	});
	it("publishes only deployment configuration", async () => {
		const response = await handleApi(new Request(`${env.APP_ORIGIN}/api/config`));
		const text = await response.text();
		expect(text).toContain("genesis");
		expect(text).not.toContain("server-secret");
		expect(text).not.toContain("SPONSOR");
	});
	it("rejects foreign origins and submission methods before upstream work", async () => {
		const fetcher = vi.fn();
		vi.stubGlobal("fetch", fetcher);
		expect((await handleApi(call("getPayerSigner", "https://other.test"))).status).toBe(403);
		expect((await handleApi(call("sendTransaction"))).status).toBe(400);
		expect(fetcher).not.toHaveBeenCalled();
	});
	it("discovers a payer using only the server secret", async () => {
		const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
			Response.json({ jsonrpc: "2.0", id: 1, result: { signer_address: "signer" } }),
		);
		vi.stubGlobal("fetch", fetcher);
		expect((await handleApi(call("getPayerSigner"))).status).toBe(200);
		expect(fetcher).toHaveBeenCalledWith(
			env.SPONSOR_URL,
			expect.objectContaining({
				headers: {
					"content-type": "application/json",
					"x-api-key": "server-secret",
					"x-vegakey-network": "localnet",
				},
				redirect: "error",
			}),
		);
		expect(JSON.stringify(fetcher.mock.calls)).not.toContain("do-not-forward");
	});
	it("rejects a network different from the configured sponsor before upstream work", async () => {
		const fetcher = vi.fn();
		vi.stubGlobal("fetch", fetcher);
		const request = call("getPayerSigner");
		request.headers.set("x-vegakey-network", "devnet");
		expect((await handleApi(request)).status).toBe(403);
		expect(fetcher).not.toHaveBeenCalled();
	});
	it("rejects malformed wires after reading configured chain rent and never asks the sponsor to sign", async () => {
		const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
			Response.json({ result: 1000 }),
		);
		vi.stubGlobal("fetch", fetcher);
		expect(
			(
				await handleApi(
					call("signTransaction", env.APP_ORIGIN, { signer_key: "signer", transaction: "garbage" }),
				)
			).status,
		).toBe(403);
		expect(fetcher).toHaveBeenCalledTimes(6);
		expect(fetcher.mock.calls.every((invocation) => invocation[0] === env.WALLET_RPC_URL)).toBe(
			true,
		);
	});
});
