import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AccountWalletSession, type VegakeyOnchainSession } from "./accounts-wallet-session";
import type { VegakeyDevnetWallet } from "./accounts-devnet-wallet";

const grant = {
	status: "active",
	key: "DelegateSigningKey",
	recipient: "FixedRecipientAddress",
	remainingLamports: 1_234_567_891n,
	deadline: 2_000_000_000n,
	chainTime: 1_999_999_000n,
} as const;
function wallet(read: () => Promise<VegakeyOnchainSession>): VegakeyDevnetWallet {
	return {
		address: "VaultAddress",
		getSession: read,
		getBalance: vi.fn(),
		requestAirdrop: vi.fn(),
		sendSol: vi.fn(),
	};
}

describe("on-chain session discovery", () => {
	it("checks expiry using chain time and releases polling on unmount", async () => {
		vi.useFakeTimers();
		try {
			const read = vi
				.fn<() => Promise<VegakeyOnchainSession>>()
				.mockResolvedValueOnce({ ...grant, deadline: grant.chainTime + 2n })
				.mockResolvedValue({ ...grant, status: "expired" });
			const view = render(<AccountWalletSession wallet={wallet(read)} />);
			await act(async () => {});
			expect(screen.getByText("Active grant")).toBeInTheDocument();
			await act(async () => {
				await vi.advanceTimersByTimeAsync(2000);
			});
			expect(screen.getByText("Expired")).toBeInTheDocument();
			expect(read).toHaveBeenCalledTimes(2);
			view.unmount();
			await vi.advanceTimersByTimeAsync(30_000);
			expect(read).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it("shows grant scope without prompting or claiming the person is signed in", async () => {
		const read = vi.fn(async () => grant);
		render(<AccountWalletSession wallet={wallet(read)} />);
		await screen.findByText("Active grant");
		expect(screen.getByText("1.234567891 SOL")).toBeInTheDocument();
		expect(screen.getByTitle(grant.recipient)).toBeInTheDocument();
		expect(screen.getByTitle(grant.key)).toBeInTheDocument();
		expect(screen.queryByText("Signed in")).not.toBeInTheDocument();
	});

	it("refreshes on focus and removes a revoked grant", async () => {
		const read = vi
			.fn<() => Promise<VegakeyOnchainSession>>()
			.mockResolvedValueOnce(grant)
			.mockResolvedValue({ status: "none" });
		render(<AccountWalletSession wallet={wallet(read)} />);
		await screen.findByText("Active grant");
		fireEvent.focus(window);
		await screen.findByText("No active session");
		expect(screen.queryByText("Remaining budget")).not.toBeInTheDocument();
	});

	it("clears the previous grant on RPC failure and retries on focus", async () => {
		const read = vi
			.fn<() => Promise<VegakeyOnchainSession>>()
			.mockResolvedValueOnce(grant)
			.mockRejectedValueOnce(new Error("offline"))
			.mockResolvedValue({ status: "none" });
		render(<AccountWalletSession wallet={wallet(read)} />);
		await screen.findByText("Active grant");
		fireEvent.focus(window);
		await screen.findByText("Unavailable");
		expect(screen.queryByText("Active grant")).not.toBeInTheDocument();
		expect(screen.queryByText("No active session")).not.toBeInTheDocument();
		fireEvent.focus(window);
		await screen.findByText("No active session");
	});

	it("discards an old adapter's delayed response and aborts its read", async () => {
		let finish!: (value: VegakeyOnchainSession) => void;
		const read = vi.fn(
			(_signal?: AbortSignal) =>
				new Promise<VegakeyOnchainSession>((done) => {
					finish = done;
				}),
		);
		const { rerender } = render(<AccountWalletSession wallet={wallet(read)} />);
		await waitFor(() => expect(read).toHaveBeenCalledOnce());
		const signal = read.mock.calls[0]![0]!;
		rerender(<AccountWalletSession wallet={wallet(async () => ({ status: "none" }))} />);
		await screen.findByText("No active session");
		expect(signal.aborted).toBe(true);
		await act(async () => finish(grant));
		expect(screen.queryByText("Active grant")).not.toBeInTheDocument();
	});
});
