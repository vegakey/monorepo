import { expect, test } from "bun:test";
import { developmentWalletConfig } from "../deployment/wallet-deployment.ts";
import {
	bootstrapDevelopmentCrank,
	MINIMUM_PAYER_LAMPORTS,
	TARGET_PAYER_LAMPORTS,
	type CrankBootstrapConfig,
	type Rpc,
} from "./bootstrap.ts";

const env = {
	VEGAKEY_DEPLOY_PROGRAM_ADDRESS: "1".repeat(31) + "2",
	VEGAKEY_DEPLOY_GENESIS_HASH: "1".repeat(31) + "3",
	VEGAKEY_DEPLOY_SURFPOOL_DATA_DIR: "/data/test-ledger",
	VEGAKEY_DEPLOY_CRANK_RPC_URL: "http://test-ledger.railway.internal:8898",
};
const wallet = developmentWalletConfig(env);
const config: CrankBootstrapConfig = {
	rpcUrl: env.VEGAKEY_DEPLOY_CRANK_RPC_URL,
	programAddress: wallet.programAddress,
	expectedGenesisHash: wallet.genesisHash,
};
const payerAddress = "1".repeat(31) + "4";
const signature = "1".repeat(64);

function fixture() {
	const state = {
		genesis: config.expectedGenesisHash,
		genesisReads: [] as string[],
		account: { executable: true, owner: "BPFLoaderUpgradeab1e11111111111111111111111" } as {
			executable: boolean;
			owner: string;
		} | null,
		balances: [TARGET_PAYER_LAMPORTS] as unknown[],
		statuses: [{ confirmationStatus: "finalized", err: null }] as unknown[],
		calls: [] as { method: string; params: unknown[] }[],
		waits: 0,
		discoveries: 0,
		sendError: false,
		scanError: false,
	};
	const rpc: Rpc = async (method, params = []) => {
		state.calls.push({ method, params });
		if (method === "getGenesisHash") return state.genesisReads.shift() ?? state.genesis;
		if (method === "getAccountInfo") return { value: state.account };
		if (method === "getBalance")
			return { value: state.balances.length > 1 ? state.balances.shift() : state.balances[0] };
		if (method === "requestAirdrop") {
			if (state.sendError) throw new Error("response lost");
			return signature;
		}
		if (method === "getSignatureStatuses")
			return { value: [state.statuses.length > 1 ? state.statuses.shift() : state.statuses[0]] };
		throw new Error(`Unexpected RPC ${method}`);
	};
	const run = (overrides: Partial<Parameters<typeof bootstrapDevelopmentCrank>[0]> = {}) =>
		bootstrapDevelopmentCrank({
			env,
			config,
			payerAddress,
			rpc,
			discoverExpiredPolicies: async () => {
				state.discoveries++;
				if (state.scanError) throw new Error("global scan denied");
				return [{ policyAddress: "expired-policy" }];
			},
			wait: async () => {
				state.waits++;
			},
			maxBalanceChecks: 3,
			...overrides,
		});
	const airdrops = () => state.calls.filter(({ method }) => method === "requestAirdrop");
	return { state, run, airdrops };
}

test("foreign pins and nonprivate RPC fail before any network call or funding", async () => {
	for (const changed of [
		{ programAddress: payerAddress },
		{ expectedGenesisHash: payerAddress },
		{ rpcUrl: "https://surfpool.example.org/rpc" },
		{ rpcUrl: "http://test-ledger.railway.internal:8080/rpc" },
		{ rpcUrl: `${env.VEGAKEY_DEPLOY_CRANK_RPC_URL}?other=ledger` },
		{ rpcUrl: "http://user:secret@test-ledger.railway.internal:8898" },
		{ rpcUrl: "http://another-ledger.railway.internal:8898" },
		{ rpcUrl: `${config.rpcUrl}/rpc` },
		{ rpcUrl: `${config.rpcUrl}/../` },
		{ rpcUrl: `${config.rpcUrl}#fragment` },
		{ rpcUrl: `${config.rpcUrl}?` },
		{ rpcUrl: "malformed" },
	]) {
		const { state, run } = fixture();
		await expect(run({ config: { ...config, ...changed } })).rejects.toThrow("pinned");
		expect(state.calls).toEqual([]);
		expect(state.discoveries).toBe(0);
	}
});

test("missing deployment environment fails before RPC or discovery", async () => {
	for (const name of Object.keys(env)) {
		const { state, run } = fixture();
		await expect(run({ env: { ...env, [name]: undefined } })).rejects.toThrow(name);
		expect(state.calls).toEqual([]);
		expect(state.discoveries).toBe(0);
	}
});

test("an unsafe expected private origin cannot authorize the same runtime URL", async () => {
	for (const rpcUrl of [
		"https://surfpool.example.org:8898",
		"http://test-ledger.railway.internal.evil.example:8898",
		"http://railway.internal:8898",
		"http://test-ledger.railway.internal:8080",
		`${config.rpcUrl}/rpc`,
		`${config.rpcUrl}/../`,
		`${config.rpcUrl}?`,
		`${config.rpcUrl}#`,
		"http://user:secret@test-ledger.railway.internal:8898",
		"malformed",
	]) {
		const { state, run } = fixture();
		await expect(
			run({
				config: { ...config, rpcUrl },
				env: { ...env, VEGAKEY_DEPLOY_CRANK_RPC_URL: rpcUrl },
			}),
		).rejects.toThrow("pinned");
		expect(state.calls).toEqual([]);
		expect(state.discoveries).toBe(0);
	}
});

test("live genesis and executable program are verified before payer funding", async () => {
	for (const invalid of ["genesis", "missing", "owner", "not-executable"]) {
		const { state, run, airdrops } = fixture();
		state.balances = [0];
		if (invalid === "genesis") state.genesis = payerAddress;
		if (invalid === "missing") state.account = null;
		if (invalid === "owner") state.account!.owner = payerAddress;
		if (invalid === "not-executable") state.account!.executable = false;
		await expect(run()).rejects.toThrow();
		expect(airdrops()).toEqual([]);
		expect(state.discoveries).toBe(0);
		expect(state.calls.some(({ method }) => method === "getBalance")).toBe(false);
	}
});

test("a changed live genesis immediately before airdrop prevents the mutation", async () => {
	const { state, run, airdrops } = fixture();
	state.balances = [0];
	state.genesisReads = [config.expectedGenesisHash, config.expectedGenesisHash, payerAddress];
	await expect(run()).rejects.toThrow("genesis");
	expect(airdrops()).toEqual([]);
	expect(state.discoveries).toBe(0);
});

test("a payer at the minimum is retained without airdrop and the global scan is preflighted", async () => {
	const { state, run, airdrops } = fixture();
	state.balances = [MINIMUM_PAYER_LAMPORTS];
	expect(await run()).toEqual({
		payerAddress,
		balanceLamports: MINIMUM_PAYER_LAMPORTS,
		discovered: 1,
	});
	expect(airdrops()).toEqual([]);
	expect(state.discoveries).toBe(1);
});

test("one exact top-up waits for finalized signature and finalized sufficient balance", async () => {
	const { state, run, airdrops } = fixture();
	state.balances = [50_000_000, 50_000_000, 50_000_000, TARGET_PAYER_LAMPORTS];
	state.statuses = [
		{ confirmationStatus: "confirmed", err: null },
		{ confirmationStatus: "finalized", err: null },
		{ confirmationStatus: "finalized", err: null },
	];
	expect(await run()).toEqual({
		payerAddress,
		balanceLamports: TARGET_PAYER_LAMPORTS,
		discovered: 1,
	});
	expect(airdrops()).toEqual([{ method: "requestAirdrop", params: [payerAddress, 950_000_000] }]);
	expect(state.waits).toBe(2);
	expect(state.discoveries).toBe(1);
	for (const { params } of state.calls.filter(({ method }) => method === "getBalance"))
		expect(params).toEqual([payerAddress, { commitment: "finalized" }]);
});

test("pending funding is bounded and never reaches discovery or sends another airdrop", async () => {
	const { state, run, airdrops } = fixture();
	state.balances = [0];
	state.statuses = [null];
	await expect(run()).rejects.toThrow("needs reconciliation");
	expect(airdrops()).toHaveLength(1);
	expect(state.calls.filter(({ method }) => method === "getSignatureStatuses")).toHaveLength(3);
	expect(state.waits).toBe(2);
	expect(state.discoveries).toBe(0);
});

test("lost airdrop response and failed airdrop both stop without repeating the mutation", async () => {
	for (const fail of ["lost-response", "failed-transaction"]) {
		const { state, run, airdrops } = fixture();
		state.balances = [0];
		state.sendError = fail === "lost-response";
		state.statuses = [{ confirmationStatus: "finalized", err: "failure" }];
		await expect(run()).rejects.toThrow(fail === "lost-response" ? "outcome is unknown" : "failed");
		expect(airdrops()).toHaveLength(1);
		expect(state.discoveries).toBe(0);
	}
});

test("invalid balances and rejected global scans cannot become a healthy empty pass", async () => {
	for (const value of [-1, 0.5, "1000000000", Number.NaN]) {
		const { state, run, airdrops } = fixture();
		state.balances = [value];
		await expect(run()).rejects.toThrow("balance");
		expect(airdrops()).toEqual([]);
		expect(state.discoveries).toBe(0);
	}
	const { state, run } = fixture();
	state.scanError = true;
	await expect(run()).rejects.toThrow("global scan denied");
	expect(state.discoveries).toBe(1);
});
