import { describe, expect, test } from "bun:test";
import { fundAccountWallet } from "./fund-account-wallet";
import { encode58 } from "../surfpool/kora-policy";

const seed = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";
const address = encode58(
	Buffer.from("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", "hex"),
);
const env = {
	VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: seed,
	VEGAKEY_ACCOUNT_WALLET_RPC_URL: "http://surfpool.railway.internal:8080/rpc",
	VEGAKEY_ACCOUNT_WALLET_PROGRAM_ADDRESS: "1".repeat(31) + "2",
	VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH: "1".repeat(31) + "3",
	VEGAKEY_DEPLOY_PROGRAM_ADDRESS: "1".repeat(31) + "2",
	VEGAKEY_DEPLOY_GENESIS_HASH: "1".repeat(31) + "3",
	VEGAKEY_DEPLOY_SURFPOOL_DATA_DIR: "/data/test-ledger",
};

function gateway(initialBalance = 0, finalized = true) {
	const calls: { method: string; params: unknown[] }[] = [];
	let funded = initialBalance;
	const request = (async (input, init) => {
		const url = String(input);
		expect(url.startsWith("http://surfpool.railway.internal:8080/")).toBe(true);
		expect(init?.signal).toBeInstanceOf(AbortSignal);
		if (url.endsWith("/config"))
			return Response.json({
				programAddress: env.VEGAKEY_DEPLOY_PROGRAM_ADDRESS,
				genesisHash: env.VEGAKEY_DEPLOY_GENESIS_HASH,
			});
		const body = JSON.parse(String(init?.body));
		calls.push(body);
		let result: unknown;
		switch (body.method) {
			case "getGenesisHash":
				result = env.VEGAKEY_DEPLOY_GENESIS_HASH;
				break;
			case "getAccountInfo":
				result = {
					value: { executable: true, owner: "BPFLoaderUpgradeab1e11111111111111111111111" },
				};
				break;
			case "getBalance":
				expect(body.params[0]).toBe(address);
				result = { value: funded };
				break;
			case "requestAirdrop":
				expect(body.params).toEqual([address, 5_000_000_000]);
				funded += body.params[1];
				result = "1".repeat(64);
				break;
			case "getSignatureStatuses":
				result = {
					value: [{ confirmationStatus: finalized ? "finalized" : "confirmed", err: null }],
				};
				break;
			default:
				throw new Error(`Unexpected method: ${body.method}`);
		}
		return Response.json({ jsonrpc: "2.0", id: body.id, result });
	}) as typeof fetch;
	return { calls, request };
}

describe("account API deployment payer funding", () => {
	test("funds the exact configured payer and requires finalized funds", async () => {
		const mock = gateway();
		const result = await fundAccountWallet(env, { fetch: mock.request });
		expect(result.status).toBe("airdropped");
		expect(result.balanceLamports).toBe(5_000_000_000);
		expect(mock.calls.filter((x) => x.method === "requestAirdrop")).toHaveLength(1);
		expect(mock.calls.some((x) => x.method === "getSignatureStatuses")).toBe(true);
	});

	test("redeployment preserves a funded payer without another airdrop", async () => {
		const mock = gateway(2_000_000_000);
		expect((await fundAccountWallet(env, { fetch: mock.request })).status).toBe("funded");
		expect(mock.calls.some((x) => x.method === "requestAirdrop")).toBe(false);
	});

	test("funds the authenticated shared sponsor's Localnet payer without its seed", async () => {
		const mock = gateway();
		let discoveries = 0;
		const fetcher = (async (input, init) => {
			if (String(input) === "https://sponsor.example.org/sponsorship") {
				discoveries++;
				const headers = new Headers(init?.headers);
				expect(headers.get("x-api-key")).toBe("server-secret");
				expect(headers.get("x-vegakey-network")).toBe("localnet");
				const body = JSON.parse(String(init?.body));
				expect(body.method).toBe("getPayerSigner");
				return Response.json({
					jsonrpc: "2.0",
					id: body.id,
					result: {
						signer_address: address,
						payment_address: address,
					},
				});
			}
			return mock.request(input, init);
		}) as typeof fetch;
		const result = await fundAccountWallet(
			{
				...env,
				VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: undefined,
				VEGAKEY_ACCOUNT_WALLET_SPONSOR_URL: "https://sponsor.example.org/sponsorship",
				VEGAKEY_ACCOUNT_WALLET_SPONSOR_KEY: "server-secret",
				VEGAKEY_ACCOUNT_WALLET_SPONSOR_ADDRESS: address,
			},
			{ fetch: fetcher },
		);
		expect(discoveries).toBe(1);
		expect(result.address).toBe(address);
		expect(result.status).toBe("airdropped");
	});

	test("pending funding fails deployment rather than reporting readiness", async () => {
		const mock = gateway(0, false);
		await expect(
			fundAccountWallet(env, {
				fetch: mock.request,
				wait: async () => {},
				maxStatusChecks: 2,
			}),
		).rejects.toThrow("needs reconciliation");
		expect(mock.calls.filter((x) => x.method === "requestAirdrop")).toHaveLength(1);
	});

	test("rejects sponsor discovery failures before any Localnet funding", async () => {
		for (const key of [undefined, "rejected-key"]) {
			const mock = gateway();
			const fetcher = (async (input, init) => {
				if (String(input) === "https://sponsor.example.org/sponsorship")
					return new Response(null, { status: 401 });
				return mock.request(input, init);
			}) as typeof fetch;
			await expect(
				fundAccountWallet(
					{
						...env,
						VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: undefined,
						VEGAKEY_ACCOUNT_WALLET_SPONSOR_URL: "https://sponsor.example.org/sponsorship",
						VEGAKEY_ACCOUNT_WALLET_SPONSOR_KEY: key,
					},
					{ fetch: fetcher },
				),
			).rejects.toThrow();
			expect(mock.calls).toHaveLength(0);
		}
	});

	test("rejects an old gateway returning the public signer before funding", async () => {
		const mock = gateway();
		const fetcher = (async (input, init) => {
			if (String(input) === "https://sponsor.example.org/sponsorship") {
				const body = JSON.parse(String(init?.body));
				return Response.json({
					jsonrpc: "2.0",
					id: body.id,
					result: {
						signer_address: "1".repeat(32),
						payment_address: "1".repeat(32),
					},
				});
			}
			return mock.request(input, init);
		}) as typeof fetch;
		await expect(
			fundAccountWallet(
				{
					...env,
					VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: undefined,
					VEGAKEY_ACCOUNT_WALLET_SPONSOR_URL: "https://sponsor.example.org/sponsorship",
					VEGAKEY_ACCOUNT_WALLET_SPONSOR_KEY: "server-secret",
					VEGAKEY_ACCOUNT_WALLET_SPONSOR_ADDRESS: address,
				},
				{ fetch: fetcher },
			),
		).rejects.toThrow("retained deployment payer");
		expect(mock.calls).toHaveLength(0);
	});

	test("rejects invalid payer configuration, foreign pins and nonprivate gateways before funding", async () => {
		for (const override of [
			{ VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: "invalid" },
			{ VEGAKEY_ACCOUNT_WALLET_PAYER_PATH: "/private/payer.json" },
			{ VEGAKEY_ACCOUNT_WALLET_SPONSOR_URL: "https://sponsor.example.org" },
			{ VEGAKEY_ACCOUNT_WALLET_PROGRAM_ADDRESS: address },
			{ VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH: address },
			{ VEGAKEY_ACCOUNT_WALLET_RPC_URL: "https://surfpool.example.org/rpc" },
			{ VEGAKEY_ACCOUNT_WALLET_RPC_URL: "http://surfpool.railway.internal:8899/rpc" },
			{ VEGAKEY_ACCOUNT_WALLET_RPC_URL: `${env.VEGAKEY_ACCOUNT_WALLET_RPC_URL}?other=ledger` },
			{
				VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
				VEGAKEY_DEPLOY_GENESIS_HASH: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
			},
		]) {
			const mock = gateway();
			await expect(
				fundAccountWallet({ ...env, ...override }, { fetch: mock.request }),
			).rejects.toThrow();
			expect(mock.calls).toHaveLength(0);
		}
	});
});
