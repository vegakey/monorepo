import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchAccountWalletRpc } from "../../src/api/auth/account-wallet-rpc";

afterEach(() => vi.restoreAllMocks());
const url = "https://rpc.example.test/private-path";
const request = (method: string) => ({ method: "POST", body: JSON.stringify({ method }) });

describe("bounded account wallet read retries", () => {
	it("returns a healthy read immediately with one fetch", async () => {
		const response = new Response("ready");
		const rpc = vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
		expect(await fetchAccountWalletRpc(url, request("getAccountInfo"), 1000)).toBe(response);
		expect(rpc).toHaveBeenCalledTimes(1);
	});
	it("recovers HTTP429 on the same read and shares one abort deadline", async () => {
		const response = new Response("ready");
		const rpc = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(new Response("busy", { status: 429 }))
			.mockResolvedValue(response);
		expect(await fetchAccountWalletRpc(url, request("getLatestBlockhash"), 1000)).toBe(response);
		expect(rpc).toHaveBeenCalledTimes(2);
		expect(rpc.mock.calls[0]![1]!.signal).toBe(rpc.mock.calls[1]![1]!.signal);
	});
	it("stops after three attempts and preserves the last unavailable response", async () => {
		const rpc = vi
			.spyOn(globalThis, "fetch")
			.mockImplementation(async () => new Response("busy", { status: 503 }));
		expect((await fetchAccountWalletRpc(url, request("getAccountInfo"), 1500)).status).toBe(503);
		expect(rpc).toHaveBeenCalledTimes(3);
	});
	it.each(["sendTransaction", "requestAirdrop", "unknownMethod"])(
		"never retries %s",
		async (method) => {
			const response = new Response("busy", { status: 429 });
			const rpc = vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
			expect(await fetchAccountWalletRpc(url, request(method), 1000)).toBe(response);
			expect(rpc).toHaveBeenCalledTimes(1);
		},
	);
	it("keeps Retry-After within the original timeout budget", async () => {
		const response = new Response("busy", { status: 429, headers: { "retry-after": "10" } });
		const rpc = vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
		expect(await fetchAccountWalletRpc(url, request("getAccountInfo"), 1000)).toBe(response);
		expect(rpc).toHaveBeenCalledTimes(1);
	});
	it("aborts the backoff without another fetch", async () => {
		const abort = new AbortController();
		const rpc = vi
			.spyOn(globalThis, "fetch")
			.mockImplementation(async () => new Response("busy", { status: 429 }));
		const pending = fetchAccountWalletRpc(
			url,
			{ ...request("getAccountInfo"), signal: abort.signal },
			1000,
		);
		setTimeout(() => abort.abort(), 10);
		await expect(pending).rejects.toMatchObject({ name: "AbortError" });
		expect(rpc).toHaveBeenCalledTimes(1);
	});
});
