import type { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
	AccountWalletChain,
	AccountWalletChainState,
} from "../../src/api/auth/account-wallet-chain";
import { createAccountWalletFundingQueue } from "../../src/api/auth/account-wallet-funding";

function fixture() {
	const jobs: { work: () => Promise<void>; delay: number }[] = [];
	const state = {
		localnetFundingSecretBase64: "private staging key",
		transactions: [],
	} as unknown as AccountWalletChainState;
	let row:
		| { operation_id: string; status: string; chain_state: AccountWalletChainState }
		| undefined = { operation_id: "operation", status: "ready", chain_state: state };
	const query = vi.fn(async (sql: string, values?: unknown[]) => {
		if (sql.startsWith('SELECT "operation_id"'))
			return { rows: row ? [structuredClone(row)] : [], rowCount: row ? 1 : 0 };
		if (sql.startsWith("UPDATE")) {
			if (!row || row.operation_id !== values![2] || row.status !== "ready") return { rowCount: 0 };
			row.chain_state = JSON.parse(values![1] as string);
			return { rowCount: 1 };
		}
		return { rows: [], rowCount: 1 };
	});
	const release = vi.fn();
	const fundLocalnet = vi
		.fn<NonNullable<AccountWalletChain["fundLocalnet"]>>()
		.mockResolvedValue("funded");
	const queue = createAccountWalletFundingQueue({
		pool: { connect: async () => ({ query, release }) } as unknown as Pool,
		chain: async () => ({ fundLocalnet }) as unknown as AccountWalletChain,
		defer: (work, delay) => jobs.push({ work, delay }),
	});
	return {
		jobs,
		queue,
		query,
		release,
		fundLocalnet,
		get row() {
			return row;
		},
		set row(value) {
			row = value;
		},
	};
}
afterEach(() => vi.restoreAllMocks());
describe("background Localnet funding", () => {
	it("defers funding and deduplicates repeated scheduling without waiting on the faucet", async () => {
		const f = fixture();
		f.queue.schedule("account", "operation");
		f.queue.schedule("account", "operation");
		expect(f.fundLocalnet).not.toHaveBeenCalled();
		expect(f.jobs).toHaveLength(1);
		expect(f.jobs[0]!.delay).toBe(0);
		await f.jobs.shift()!.work();
		expect(f.fundLocalnet).toHaveBeenCalledOnce();
		expect(f.release).toHaveBeenCalledOnce();
		expect(f.jobs).toHaveLength(0);
	});
	it("retries pending funding independently of the ready account state", async () => {
		const f = fixture();
		f.fundLocalnet.mockResolvedValueOnce("pending");
		f.queue.schedule("account", "operation");
		await f.jobs.shift()!.work();
		expect(f.row!.status).toBe("ready");
		expect(f.jobs).toHaveLength(1);
		expect(f.jobs[0]!.delay).toBe(5000);
		await f.jobs.shift()!.work();
		expect(f.fundLocalnet).toHaveBeenCalledTimes(2);
		expect(f.jobs).toHaveLength(0);
	});
	it("persists recovery evidence while leaving account readiness unchanged", async () => {
		const f = fixture();
		f.fundLocalnet.mockImplementation(async (state, save) => {
			await save({ ...state, localnetFundingTransactions: [] });
			return "pending";
		});
		f.queue.schedule("account", "operation");
		await f.jobs.shift()!.work();
		expect(f.row!.chain_state.localnetFundingTransactions).toEqual([]);
		expect(f.row!.status).toBe("ready");
	});
	it.each(["missing", "replaced", "pending"])(
		"does not fund a %s wallet binding",
		async (scenario) => {
			const f = fixture();
			f.queue.schedule("account", "operation");
			if (scenario === "missing") f.row = undefined;
			else if (scenario === "replaced") f.row!.operation_id = "successor";
			else f.row!.status = "pending";
			await f.jobs.shift()!.work();
			expect(f.fundLocalnet).not.toHaveBeenCalled();
			expect(f.jobs).toHaveLength(0);
		},
	);
	it("retains a ready account and retries when the funding service fails", async () => {
		const f = fixture();
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		f.fundLocalnet.mockRejectedValueOnce(new Error("Faucet unavailable"));
		f.queue.schedule("account", "operation");
		await f.jobs.shift()!.work();
		expect(f.row!.status).toBe("ready");
		expect(f.jobs).toHaveLength(1);
		expect(log).toHaveBeenCalledWith({ event: "account_wallet_initial_funding_pending" });
		expect(f.release).toHaveBeenCalledOnce();
	});
});
