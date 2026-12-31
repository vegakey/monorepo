import { describe, expect, it, vi } from "vitest";
import type { VegakeyDevnetWallet } from "./accounts-devnet-wallet";
import {
	getAccountWalletDisplaySnapshot,
	invalidateAccountWalletDisplay,
	preloadAccountWalletDisplay,
	seedAccountWalletDisplay,
	subscribeAccountWalletDisplay,
} from "./account-wallet-display";

function wallet(): VegakeyDevnetWallet {
	return {
		address: "SharedWalletAddress",
		getBalance: vi.fn(async () => 5n),
		requestAirdrop: vi.fn(async () => "airdrop"),
		sendSol: vi.fn(async () => "send"),
	};
}

describe("account wallet display cache", () => {
	it("reuses only a recent successful snapshot when a caller supplies a freshness window", async () => {
		const clock = vi.spyOn(Date, "now").mockReturnValue(10_000);
		try {
			const adapter = wallet();
			await preloadAccountWalletDisplay(adapter, { maxAgeMs: 15_000 });
			clock.mockReturnValue(24_999);
			await preloadAccountWalletDisplay(adapter, { maxAgeMs: 15_000 });
			expect(adapter.getBalance).toHaveBeenCalledOnce();
			clock.mockReturnValue(25_000);
			await preloadAccountWalletDisplay(adapter, { maxAgeMs: 15_000 });
			expect(adapter.getBalance).toHaveBeenCalledTimes(2);
			vi.mocked(adapter.getBalance).mockRejectedValueOnce(new Error("Offline"));
			await preloadAccountWalletDisplay(adapter);
			await preloadAccountWalletDisplay(adapter, { maxAgeMs: 15_000 });
			expect(adapter.getBalance).toHaveBeenCalledTimes(4);
		} finally {
			clock.mockRestore();
		}
	});

	it.each([false, true])("retires pending reads on invalidation with clear=%s", async (clear) => {
		const adapter = wallet();
		seedAccountWalletDisplay(adapter, 5n);
		let finish!: (value: bigint) => void;
		vi.mocked(adapter.getBalance).mockReturnValueOnce(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		const oldRead = preloadAccountWalletDisplay(adapter);
		invalidateAccountWalletDisplay(adapter, { clear });
		expect(getAccountWalletDisplaySnapshot(adapter).balance).toBe(clear ? null : 5n);
		vi.mocked(adapter.getBalance).mockResolvedValueOnce(9n);
		const nextRead = preloadAccountWalletDisplay(adapter, { maxAgeMs: 15_000 });
		expect(nextRead).not.toBe(oldRead);
		await nextRead;
		finish(1n);
		await oldRead;
		expect(getAccountWalletDisplaySnapshot(adapter)).toMatchObject({
			balance: 9n,
			refreshing: false,
		});
	});

	it("never resurrects cleared account data from a retired read", async () => {
		const adapter = wallet();
		let finish!: (value: bigint) => void;
		vi.mocked(adapter.getBalance).mockReturnValueOnce(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		const oldRead = preloadAccountWalletDisplay(adapter);
		invalidateAccountWalletDisplay(adapter, { clear: true });
		finish(99n);
		await oldRead;
		expect(getAccountWalletDisplaySnapshot(adapter)).toEqual({
			balance: null,
			error: null,
			refreshing: false,
			observedAt: null,
		});
	});

	it("adopts a newer popup balance without letting an older in-flight read overwrite it", async () => {
		const adapter = wallet();
		let finish!: (value: bigint) => void;
		vi.mocked(adapter.getBalance).mockReturnValueOnce(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		const read = preloadAccountWalletDisplay(adapter);
		const observedAt = Date.now() + 1;
		seedAccountWalletDisplay(adapter, 9n, observedAt);
		seedAccountWalletDisplay(adapter, 3n, observedAt - 1);
		finish(1n);
		await read;
		expect(getAccountWalletDisplaySnapshot(adapter)).toMatchObject({
			balance: 9n,
			observedAt,
			refreshing: false,
		});
	});
	it("seeds a new adapter immediately without replacing a known result", async () => {
		const adapter = wallet();
		seedAccountWalletDisplay(adapter, 3n);
		expect(getAccountWalletDisplaySnapshot(adapter).balance).toBe(3n);
		await preloadAccountWalletDisplay(adapter);
		seedAccountWalletDisplay(adapter, 2n);
		expect(getAccountWalletDisplaySnapshot(adapter).balance).toBe(5n);
	});

	it("keeps stable snapshots and coalesces overlapping preloads for the exact adapter", async () => {
		const adapter = wallet();
		let resolve!: (balance: bigint) => void;
		vi.mocked(adapter.getBalance).mockReturnValueOnce(
			new Promise((done) => {
				resolve = done;
			}),
		);
		const initial = getAccountWalletDisplaySnapshot(adapter);
		expect(initial.balance).toBeNull();
		expect(getAccountWalletDisplaySnapshot(adapter)).toBe(initial);
		const listener = vi.fn();
		const unsubscribe = subscribeAccountWalletDisplay(adapter, listener);
		const first = preloadAccountWalletDisplay(adapter);
		const second = preloadAccountWalletDisplay(adapter);
		expect(second).toBe(first);
		expect(adapter.getBalance).toHaveBeenCalledOnce();
		expect(getAccountWalletDisplaySnapshot(adapter).refreshing).toBe(true);
		resolve(123n);
		await first;
		const loaded = getAccountWalletDisplaySnapshot(adapter);
		expect(loaded).toEqual({
			balance: 123n,
			error: null,
			refreshing: false,
			observedAt: expect.any(Number),
		});
		expect(getAccountWalletDisplaySnapshot(adapter)).toBe(loaded);
		expect(listener).toHaveBeenCalledTimes(2);
		unsubscribe();
		await preloadAccountWalletDisplay(adapter);
		expect(listener).toHaveBeenCalledTimes(2);
	});

	it("preserves the last success separately from refresh errors and can recover", async () => {
		const adapter = wallet();
		await preloadAccountWalletDisplay(adapter);
		vi.mocked(adapter.getBalance).mockRejectedValueOnce(new Error("RPC offline"));
		await preloadAccountWalletDisplay(adapter);
		expect(getAccountWalletDisplaySnapshot(adapter)).toEqual({
			balance: 5n,
			error: "RPC offline",
			refreshing: false,
			observedAt: expect.any(Number),
		});
		vi.mocked(adapter.getBalance).mockResolvedValueOnce(8n);
		await preloadAccountWalletDisplay(adapter);
		expect(getAccountWalletDisplaySnapshot(adapter)).toEqual({
			balance: 8n,
			error: null,
			refreshing: false,
			observedAt: expect.any(Number),
		});
	});

	it("never shares cached data or late completion with an adapter at the same address", async () => {
		const retired = wallet();
		const successor = wallet();
		let resolve!: (balance: bigint) => void;
		vi.mocked(retired.getBalance).mockReturnValueOnce(
			new Promise((done) => {
				resolve = done;
			}),
		);
		const oldRead = preloadAccountWalletDisplay(retired);
		const successorSnapshot = getAccountWalletDisplaySnapshot(successor);
		resolve(99n);
		await oldRead;
		expect(getAccountWalletDisplaySnapshot(successor)).toBe(successorSnapshot);
		expect(successorSnapshot.balance).toBeNull();
		await preloadAccountWalletDisplay(successor);
		expect(getAccountWalletDisplaySnapshot(successor).balance).toBe(5n);
		expect(getAccountWalletDisplaySnapshot(retired).balance).toBe(99n);
	});

	it("records an initial synchronous failure without inventing a balance", async () => {
		const adapter = wallet();
		vi.mocked(adapter.getBalance).mockImplementationOnce(() => {
			throw new Error("Offline");
		});
		await preloadAccountWalletDisplay(adapter);
		expect(getAccountWalletDisplaySnapshot(adapter)).toEqual({
			balance: null,
			error: "Offline",
			refreshing: false,
			observedAt: null,
		});
	});
});
