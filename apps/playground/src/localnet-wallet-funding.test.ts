// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createLocalnetInitialFunding,
	localnetInitialFundingStorageKey,
	type LocalnetInitialFundingRecord,
	type LocalnetInitialFundingStore,
} from "./localnet-wallet-funding";

const SIGNATURE = "2".repeat(88);
const SOL = 1_000_000_000n;

function fixture(existing = false) {
	let saved: LocalnetInitialFundingRecord | undefined;
	let balance = 0n;
	const events: string[] = [];
	const persist = async (record: LocalnetInitialFundingRecord) => {
		events.push(`save ${record.state}`);
		saved = structuredClone(record);
	};
	const store: LocalnetInitialFundingStore = {
		read: vi.fn(async () => saved),
		write: vi.fn(persist),
	};
	const rpc = {
		walletExists: vi.fn(async () => existing),
		getBalance: vi.fn(async () => balance),
		requestAirdrop: vi.fn(async () => {
			expect(saved).toEqual({ state: "requested", balance });
			events.push("airdrop");
			balance += SOL;
			return SIGNATURE;
		}),
		getStatus: vi.fn(
			async (_signature: string): Promise<"confirmed" | "pending" | "failed"> => "confirmed",
		),
	};
	return {
		store,
		persist,
		rpc,
		events,
		reload: () => createLocalnetInitialFunding(store, rpc),
		saved: () => saved,
		spend: () => {
			balance = 0n;
		},
		credit: () => {
			balance += SOL;
		},
	};
}

afterEach(() => vi.useRealTimers());

describe("one-time Localnet vault funding", () => {
	it("funds a new vault once and retains completion after spending and reload", async () => {
		const f = fixture();
		const funding = f.reload();
		await funding.prepare();
		expect(f.saved()).toEqual({ state: "ready" });
		await funding.fund();
		expect(f.events).toEqual([
			"save ready",
			"save requested",
			"airdrop",
			"save requested",
			"save complete",
		]);
		expect(f.rpc.getStatus).toHaveBeenCalledWith(SIGNATURE);
		f.spend();
		await f.reload().prepare();
		await f.reload().fund();
		expect(f.rpc.requestAirdrop).toHaveBeenCalledOnce();
		expect(f.rpc.getBalance).toHaveBeenCalledOnce();
	});

	it("does not refill a depleted existing wallet without a marker", async () => {
		const f = fixture(true);
		await f.reload().prepare();
		await f.reload().fund();
		expect(f.saved()).toEqual({ state: "complete" });
		expect(f.rpc.requestAirdrop).not.toHaveBeenCalled();
		expect(f.rpc.getBalance).not.toHaveBeenCalled();
	});

	it("retains new-wallet eligibility across a crash after wallet creation", async () => {
		const f = fixture();
		await f.reload().prepare();
		f.rpc.walletExists.mockResolvedValue(true);
		await f.reload().prepare();
		await f.reload().fund();
		expect(f.rpc.walletExists).toHaveBeenCalledOnce();
		expect(f.rpc.requestAirdrop).toHaveBeenCalledOnce();
	});

	it("recovers a credited faucet request whose response was lost without requesting again", async () => {
		const f = fixture();
		f.rpc.requestAirdrop.mockImplementationOnce(async () => {
			f.credit();
			throw new Error("Response lost");
		});
		await f.reload().prepare();
		await f.reload().fund();
		expect(f.saved()).toEqual({ state: "complete" });
		f.spend();
		await f.reload().fund();
		expect(f.rpc.requestAirdrop).toHaveBeenCalledOnce();
	});

	it("retains an unknown request across reload, then recovers a later credit", async () => {
		const f = fixture();
		f.rpc.requestAirdrop.mockRejectedValueOnce(new Error("Response lost"));
		await f.reload().prepare();
		await expect(f.reload().fund()).rejects.toThrow("unknown outcome");
		expect(f.saved()).toEqual({ state: "requested", balance: 0n });
		await expect(f.reload().fund()).rejects.toThrow("unresolved");
		expect(f.rpc.requestAirdrop).toHaveBeenCalledOnce();
		f.credit();
		await f.reload().fund();
		expect(f.saved()).toEqual({ state: "complete" });
		expect(f.rpc.requestAirdrop).toHaveBeenCalledOnce();
	});

	it("keeps the original balance so unrelated existing funds cannot hide a lost response", async () => {
		const f = fixture();
		f.credit();
		f.rpc.requestAirdrop.mockRejectedValueOnce(new Error("Response lost"));
		await f.reload().prepare();
		await expect(f.reload().fund()).rejects.toThrow("unknown outcome");
		expect(f.saved()).toEqual({ state: "requested", balance: SOL });
		await expect(f.reload().fund()).rejects.toThrow("unresolved");
		f.credit();
		await f.reload().fund();
		expect(f.rpc.requestAirdrop).toHaveBeenCalledOnce();
	});

	it("recovers a credit after the signature storage commit fails", async () => {
		const f = fixture();
		await f.reload().prepare();
		vi.mocked(f.store.write).mockImplementationOnce(async (record) => {
			// Persist intent, then fail the next commit after the faucet has returned.
			vi.mocked(f.store.write).mockRejectedValueOnce(new Error("Storage unavailable"));
			await f.persist(record);
		});
		// Use the real persistent write for recovery once the injected failure is consumed.
		await expect(f.reload().fund()).rejects.toThrow("Storage unavailable");
		await f.reload().fund();
		expect(f.rpc.requestAirdrop).toHaveBeenCalledOnce();
	});

	it("uses the saved confirmed signature even if the vault was spent before the completion commit", async () => {
		const f = fixture();
		await f.reload().prepare();
		vi.mocked(f.store.write).mockImplementation(async (record) => {
			if (record.state === "complete") throw new Error("Storage unavailable");
			await f.persist(record);
		});
		await expect(f.reload().fund()).rejects.toThrow("Storage unavailable");
		f.spend();
		vi.mocked(f.store.write).mockImplementation(f.persist);
		await f.reload().fund();
		expect(f.rpc.requestAirdrop).toHaveBeenCalledOnce();
		expect(f.saved()).toEqual({ state: "complete" });
	});

	it("keeps an uncertain signature through timeout and reload instead of issuing a replacement", async () => {
		vi.useFakeTimers();
		const f = fixture();
		f.rpc.getStatus.mockResolvedValue("pending");
		await f.reload().prepare();
		const result = expect(f.reload().fund()).rejects.toThrow("unresolved");
		await vi.advanceTimersByTimeAsync(15000);
		await result;
		expect(f.saved()).toEqual({ state: "requested", balance: 0n, signature: SIGNATURE });
		f.rpc.getStatus.mockResolvedValue("confirmed");
		f.spend();
		await f.reload().fund();
		expect(f.rpc.requestAirdrop).toHaveBeenCalledOnce();
	});

	it("retains signature evidence when status RPC fails", async () => {
		const f = fixture();
		await f.reload().prepare();
		f.rpc.getStatus.mockRejectedValueOnce(new Error("RPC unavailable"));
		await expect(f.reload().fund()).rejects.toThrow("RPC unavailable");
		f.spend();
		await f.reload().fund();
		expect(f.rpc.requestAirdrop).toHaveBeenCalledOnce();
	});

	it("only allows another request after a confirmed failure", async () => {
		const f = fixture();
		await f.reload().prepare();
		f.rpc.requestAirdrop.mockResolvedValueOnce(SIGNATURE);
		f.rpc.getStatus.mockResolvedValueOnce("failed");
		await expect(f.reload().fund()).rejects.toThrow("funding failed");
		expect(f.saved()).toEqual({ state: "ready" });
		await f.reload().fund();
		expect(f.rpc.requestAirdrop).toHaveBeenCalledTimes(2);
	});

	it("blocks the faucet if funding intent cannot be saved", async () => {
		const f = fixture();
		await f.reload().prepare();
		vi.mocked(f.store.write).mockRejectedValueOnce(new Error("Storage unavailable"));
		await expect(f.reload().fund()).rejects.toThrow("Storage unavailable");
		expect(f.rpc.requestAirdrop).not.toHaveBeenCalled();
	});

	it("binds completion evidence to the origin, genesis, program and wallet", () => {
		const keys = [
			["origin", "genesis", "program", "wallet"],
			["other", "genesis", "program", "wallet"],
			["origin", "other", "program", "wallet"],
			["origin", "genesis", "other", "wallet"],
			["origin", "genesis", "program", "other"],
		].map(([origin, genesis, program, wallet]) =>
			localnetInitialFundingStorageKey(origin!, genesis!, program!, wallet!),
		);
		expect(new Set(keys).size).toBe(5);
	});
});
