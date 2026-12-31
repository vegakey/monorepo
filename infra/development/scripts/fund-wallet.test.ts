import { describe, expect, test } from "bun:test";
import { fundDevelopmentWallet } from "./fund-wallet";
import { developmentWalletConfig } from "../deployment/wallet-deployment";

const env = {
	VEGAKEY_DEPLOY_PROGRAM_ADDRESS: "1".repeat(31) + "2",
	VEGAKEY_DEPLOY_GENESIS_HASH: "1".repeat(31) + "3",
	VEGAKEY_DEPLOY_SURFPOOL_DATA_DIR: "/data/test-ledger",
	VEGAKEY_DEPLOY_SURFPOOL_ORIGIN: "https://surfpool.example.org",
};
const wallet = developmentWalletConfig(env);
const address = "11111111111111111111111111111111";
const signature = "1".repeat(64);

function gateway(
	options: {
		config?: Record<string, unknown>;
		genesis?: string;
		program?: Record<string, unknown>;
		balances?: number[];
		statuses?: unknown[];
		airdrop?: unknown;
		throwOn?: string;
	} = {},
) {
	const calls: { url: string; method: string; params: unknown[] }[] = [];
	let balanceReads = 0;
	let statusReads = 0;
	const request = (async (input, init) => {
		const url = String(input);
		expect(url.startsWith("https://surfpool.example.org/")).toBe(true);
		expect(init?.redirect).toBe("error");
		expect(init?.signal).toBeInstanceOf(AbortSignal);
		if (url.endsWith("/config")) {
			calls.push({ url, method: "config", params: [] });
			return Response.json(options.config ?? wallet);
		}
		expect(url).toBe("https://surfpool.example.org/rpc");
		const body = JSON.parse(String(init?.body));
		calls.push({ url, method: body.method, params: body.params });
		if (options.throwOn === body.method) throw new Error("Connection lost");
		let result: unknown;
		switch (body.method) {
			case "getGenesisHash":
				result = options.genesis ?? wallet.genesisHash;
				break;
			case "getAccountInfo":
				result = {
					value: options.program ?? {
						executable: true,
						owner: "BPFLoaderUpgradeab1e11111111111111111111111",
					},
				};
				break;
			case "getBalance": {
				const balances = options.balances ?? [0, 5_000_000_000];
				result = { value: balances[Math.min(balanceReads++, balances.length - 1)] };
				break;
			}
			case "requestAirdrop":
				result = options.airdrop ?? signature;
				break;
			case "getSignatureStatuses": {
				const statuses = options.statuses ?? [{ confirmationStatus: "finalized", err: null }];
				result = { value: [statuses[Math.min(statusReads++, statuses.length - 1)]] };
				break;
			}
			default:
				throw new Error(`Unexpected RPC method ${body.method}`);
		}
		return Response.json({ jsonrpc: "2.0", id: body.id, result });
	}) as typeof fetch;
	return {
		calls,
		request,
		airdrops: () => calls.filter((call) => call.method === "requestAirdrop"),
	};
}

describe("explicit development fee payer funding", () => {
	test("missing deployment pins and gateway origin fail before network requests", async () => {
		for (const name of Object.keys(env)) {
			const mock = gateway();
			await expect(
				fundDevelopmentWallet(address, {
					env: { ...env, [name]: undefined },
					fetch: mock.request,
				}),
			).rejects.toThrow(name);
			expect(mock.calls).toHaveLength(0);
		}
	});

	test("requires an HTTPS gateway origin without credentials, paths, queries or fragments", async () => {
		for (const origin of [
			"",
			"http://surfpool.example.org",
			"https://user:secret@surfpool.example.org",
			"https://surfpool.example.org/rpc",
			"https://surfpool.example.org/../",
			"https://surfpool.example.org?ledger=other",
			"https://surfpool.example.org?",
			"https://surfpool.example.org#fragment",
			"https://surfpool.example.org#",
			" https://surfpool.example.org",
			"malformed",
		]) {
			const mock = gateway();
			await expect(
				fundDevelopmentWallet(address, {
					env: { ...env, VEGAKEY_DEPLOY_SURFPOOL_ORIGIN: origin },
					fetch: mock.request,
				}),
			).rejects.toThrow("VEGAKEY_DEPLOY_SURFPOOL_ORIGIN");
			expect(mock.calls).toHaveLength(0);
		}
	});

	test("checks the configured ledger and finalization before reporting the funded balance", async () => {
		const mock = gateway({
			statuses: [
				{ confirmationStatus: "confirmed", err: null },
				{ confirmationStatus: "finalized", err: null },
			],
		});
		const waits: number[] = [];
		const result = await fundDevelopmentWallet(address, {
			env,
			fetch: mock.request,
			wait: async (ms) => {
				waits.push(ms);
			},
		});
		expect(result).toEqual({
			status: "airdropped",
			address,
			signature,
			balanceLamports: 5_000_000_000,
		});
		expect(mock.airdrops()).toHaveLength(1);
		expect(mock.airdrops()[0]!.params).toEqual([address, 5_000_000_000]);
		expect(waits).toEqual([500]);
		const methods = mock.calls.map((call) => call.method);
		expect(methods.indexOf("getAccountInfo")).toBeLessThan(methods.indexOf("requestAirdrop"));
		expect(methods.filter((method) => method === "getSignatureStatuses")).toHaveLength(2);
		expect(methods.filter((method) => method === "getBalance")).toHaveLength(2);
	});

	test("does not request another airdrop when the finalized balance is sufficient", async () => {
		const mock = gateway({ balances: [1_000_000_000] });
		expect(await fundDevelopmentWallet(address, { env, fetch: mock.request })).toEqual({
			status: "funded",
			address,
			balanceLamports: 1_000_000_000,
		});
		expect(mock.airdrops()).toHaveLength(0);
	});

	test("rejects invalid public addresses before contacting the gateway", async () => {
		for (const invalid of [
			"",
			"https://rpc.example",
			"0".repeat(32),
			"1".repeat(31),
			"1".repeat(33),
		]) {
			const mock = gateway();
			await expect(fundDevelopmentWallet(invalid, { env, fetch: mock.request })).rejects.toThrow(
				"public address",
			);
			expect(mock.calls).toHaveLength(0);
		}
	});

	test("rejects mismatched config, RPC genesis and program ownership before funding", async () => {
		for (const options of [
			{ config: { ...wallet, programAddress: address } },
			{ config: { ...wallet, genesisHash: address } },
			{ genesis: "1".repeat(31) + "4" },
			{ program: { executable: false, owner: "BPFLoaderUpgradeab1e11111111111111111111111" } },
			{ program: { executable: true, owner: address } },
		]) {
			const mock = gateway(options);
			await expect(fundDevelopmentWallet(address, { env, fetch: mock.request })).rejects.toThrow();
			expect(mock.airdrops()).toHaveLength(0);
		}
	});

	test("does not retry an airdrop after an uncertain submission", async () => {
		const mock = gateway({ throwOn: "requestAirdrop" });
		await expect(fundDevelopmentWallet(address, { env, fetch: mock.request })).rejects.toThrow(
			"outcome is unknown",
		);
		expect(mock.airdrops()).toHaveLength(1);
	});

	test("rechecks the ledger after reading the low balance and before requesting funds", async () => {
		const mock = gateway();
		let genesisReads = 0;
		const request = (async (input, init) => {
			if (init?.body) {
				const body = JSON.parse(String(init.body));
				if (body.method === "getGenesisHash" && ++genesisReads === 3)
					return Response.json({ jsonrpc: "2.0", id: body.id, result: address });
			}
			return mock.request(input, init);
		}) as typeof fetch;
		await expect(fundDevelopmentWallet(address, { env, fetch: request })).rejects.toThrow(
			"genesis mismatch",
		);
		expect(mock.airdrops()).toHaveLength(0);
	});

	test("treats an invalid returned signature as an uncertain submission", async () => {
		const mock = gateway({ airdrop: "invalid" });
		await expect(fundDevelopmentWallet(address, { env, fetch: mock.request })).rejects.toThrow(
			"outcome is unknown",
		);
		expect(mock.airdrops()).toHaveLength(1);
	});

	test("requires reconciliation when finalization stays pending", async () => {
		const mock = gateway({ statuses: [{ confirmationStatus: "confirmed", err: null }] });
		await expect(
			fundDevelopmentWallet(address, {
				env,
				fetch: mock.request,
				wait: async () => {},
				maxStatusChecks: 2,
			}),
		).rejects.toThrow(`Airdrop ${signature} needs reconciliation`);
		expect(mock.airdrops()).toHaveLength(1);
	});

	test("does not report success on failed status, lost status response or a low final balance", async () => {
		for (const options of [
			{ statuses: [{ confirmationStatus: "finalized", err: { InstructionError: [0, "error"] } }] },
			{ throwOn: "getSignatureStatuses" },
			{ balances: [0, 1] },
		]) {
			const mock = gateway(options);
			await expect(fundDevelopmentWallet(address, { env, fetch: mock.request })).rejects.toThrow(
				"needs reconciliation",
			);
			expect(mock.airdrops()).toHaveLength(1);
		}
	});
});
