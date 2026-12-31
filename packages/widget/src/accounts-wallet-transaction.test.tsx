import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { VegakeyAccountClient } from "@vegakey/sdk";
import { VegakeyAccountSurface, type VegakeyAccountSurfaceProps } from "./accounts";
import type { VegakeyDevnetWallet } from "./accounts-devnet-wallet";
import { AccountWalletTransaction } from "./accounts-wallet-transaction";

function wallet(): VegakeyDevnetWallet {
	return {
		address: "vault",
		getBalance: vi.fn(),
		requestAirdrop: vi.fn(),
		sendSol: vi.fn(),
		getPendingTransaction: vi.fn(),
		acknowledgeTransaction: vi.fn(),
	};
}
const pending = { signature: "submitted-signature", kind: "transfer", status: "pending" } as const;
afterEach(() => vi.useRealTimers());

it("retains the wallet overview on a transient status failure without unlocking send", async () => {
	vi.useFakeTimers();
	const adapter = wallet();
	vi.mocked(adapter.getPendingTransaction!)
		.mockRejectedValueOnce(new Error("Temporary status failure"))
		.mockResolvedValue(null);
	const visibility = vi.fn();
	const blocked = vi.fn();
	render(
		<AccountWalletTransaction
			wallet={adapter}
			onVisibilityChange={visibility}
			onMutationBlockedChange={blocked}
		/>,
	);
	await act(async () => {});
	expect(screen.getByRole("alert")).toHaveTextContent("Temporary status failure");
	expect(visibility).toHaveBeenLastCalledWith(false);
	expect(blocked).toHaveBeenLastCalledWith(true);
	await act(async () => vi.advanceTimersByTimeAsync(2_000));
	expect(screen.queryByRole("region", { name: "Account activity" })).toBeNull();
	expect(visibility).toHaveBeenLastCalledWith(false);
	expect(blocked).toHaveBeenLastCalledWith(false);
});

it("polls retained transfers and dismisses only after confirmed feedback and acknowledgement", async () => {
	vi.useFakeTimers();
	const adapter = wallet();
	const retained = { ...pending, operationId: "retained-operation", canResume: true };
	vi.mocked(adapter.getPendingTransaction!)
		.mockResolvedValueOnce(retained)
		.mockResolvedValue({ ...retained, status: "confirmed" });
	vi.mocked(adapter.acknowledgeTransaction!).mockResolvedValue(undefined);
	adapter.resumeTransaction = vi.fn();
	const onTransferConfirmed = vi.fn();
	render(<AccountWalletTransaction wallet={adapter} onTransferConfirmed={onTransferConfirmed} />);
	await act(async () => {});
	expect(screen.getByRole("button", { name: "Continue transfer" })).toBeEnabled();
	await act(async () => vi.advanceTimersByTimeAsync(2_000));
	expect(screen.getByRole("button", { name: "Confirmed" })).toBeDisabled();
	expect(adapter.acknowledgeTransaction).toHaveBeenCalledExactlyOnceWith(
		"retained-operation",
		expect.any(AbortSignal),
	);
	expect(adapter.resumeTransaction).not.toHaveBeenCalled();
	await act(async () => vi.advanceTimersByTimeAsync(1_499));
	expect(onTransferConfirmed).not.toHaveBeenCalled();
	await act(async () => vi.advanceTimersByTimeAsync(1));
	expect(onTransferConfirmed).toHaveBeenCalledExactlyOnceWith(pending.signature);
	await act(async () => vi.advanceTimersByTimeAsync(4_000));
	expect(onTransferConfirmed).toHaveBeenCalledOnce();
});

it.each([
	{ ...pending, kind: "grant", status: "confirmed" },
	{ ...pending, status: "failed" },
] as const)("keeps $kind $status outcomes available for explicit review", async (transaction) => {
	vi.useFakeTimers();
	const adapter = wallet();
	vi.mocked(adapter.getPendingTransaction!).mockResolvedValue(transaction);
	const onTransferConfirmed = vi.fn();
	render(<AccountWalletTransaction wallet={adapter} onTransferConfirmed={onTransferConfirmed} />);
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	act(() => window.dispatchEvent(new Event("focus")));
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	expect(onTransferConfirmed).not.toHaveBeenCalled();
	expect(adapter.acknowledgeTransaction).not.toHaveBeenCalled();
	expect(adapter.getPendingTransaction).toHaveBeenCalledOnce();
	expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
});

it("keeps a failed result stable when acknowledgement fails and allows Continue to retry", async () => {
	vi.useFakeTimers();
	const adapter = wallet();
	vi.mocked(adapter.getPendingTransaction!).mockResolvedValue({ ...pending, status: "failed" });
	vi.mocked(adapter.acknowledgeTransaction!)
		.mockRejectedValueOnce(new Error("Could not save acknowledgement"))
		.mockResolvedValue(undefined);
	const reconciled = vi.fn();
	render(<AccountWalletTransaction wallet={adapter} onReconciled={reconciled} />);
	await act(async () => {});
	fireEvent.click(screen.getByRole("button", { name: "Continue" }));
	await act(async () => {});
	expect(screen.getByRole("alert")).toHaveTextContent("Could not save acknowledgement");
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	expect(adapter.getPendingTransaction).toHaveBeenCalledOnce();
	expect(reconciled).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "Continue" }));
	await act(async () => {});
	expect(reconciled).toHaveBeenCalledOnce();
	expect(screen.queryByRole("region", { name: "Account activity" })).not.toBeInTheDocument();
});

it("cancels recovered confirmation feedback when the owner is replaced", async () => {
	vi.useFakeTimers();
	const adapter = wallet();
	vi.mocked(adapter.getPendingTransaction!).mockResolvedValue({ ...pending, status: "confirmed" });
	const onTransferConfirmed = vi.fn();
	const view = render(
		<AccountWalletTransaction wallet={adapter} onTransferConfirmed={onTransferConfirmed} />,
	);
	await act(async () => {});
	expect(screen.getByRole("button", { name: "Confirmed" })).toBeDisabled();
	const replacement = wallet();
	vi.mocked(replacement.getPendingTransaction!).mockResolvedValue(null);
	view.rerender(
		<AccountWalletTransaction wallet={replacement} onTransferConfirmed={onTransferConfirmed} />,
	);
	await act(async () => vi.advanceTimersByTimeAsync(1_500));
	expect(onTransferConfirmed).not.toHaveBeenCalled();
});

it("bounds a stalled check and ignores its late result", async () => {
	vi.useFakeTimers();
	const adapter = wallet();
	let finish!: (value: typeof pending) => void;
	vi.mocked(adapter.getPendingTransaction!).mockReturnValueOnce(
		new Promise((resolve) => {
			finish = resolve;
		}),
	);
	const onTransferConfirmed = vi.fn();
	render(<AccountWalletTransaction wallet={adapter} onTransferConfirmed={onTransferConfirmed} />);
	await act(async () => vi.advanceTimersByTimeAsync(20_000));
	expect(screen.getByRole("alert")).toHaveTextContent("took too long");
	expect(screen.getByRole("button", { name: "Check activity" })).toBeEnabled();
	expect(vi.mocked(adapter.getPendingTransaction!).mock.calls[0]![0]!.aborted).toBe(true);
	await act(async () => finish(pending));
	expect(screen.queryByText(/Awaiting confirmation/)).not.toBeInTheDocument();
	expect(onTransferConfirmed).not.toHaveBeenCalled();
});
it("resumes a retained transfer only on request and acknowledges its operation ID", async () => {
	const adapter = wallet();
	const retained = {
		...pending,
		signature: "",
		operationId: "retained-operation",
		canResume: true,
	};
	vi.mocked(adapter.getPendingTransaction!)
		.mockResolvedValueOnce(retained)
		.mockResolvedValue({ ...retained, status: "confirmed", canResume: false });
	adapter.resumeTransaction = vi.fn().mockResolvedValue(undefined);
	vi.mocked(adapter.acknowledgeTransaction!).mockResolvedValue(undefined);
	render(<AccountWalletTransaction wallet={adapter} />);
	await screen.findByRole("button", { name: "Continue transfer" });
	expect(adapter.resumeTransaction).not.toHaveBeenCalled();
	expect(screen.queryByLabelText("Pending transaction signature")).not.toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: "Continue transfer" }));
	await screen.findByText(/Transfer confirmed/);
	expect(adapter.resumeTransaction).toHaveBeenCalledExactlyOnceWith(
		"retained-operation",
		expect.any(AbortSignal),
	);
	fireEvent.click(screen.getByRole("button", { name: "Continue" }));
	await waitFor(() =>
		expect(adapter.acknowledgeTransaction).toHaveBeenCalledWith(
			"retained-operation",
			expect.any(AbortSignal),
		),
	);
});

it("requires a checked terminal outcome and explicit Continue before unlocking", async () => {
	const adapter = wallet();
	const read = vi
		.mocked(adapter.getPendingTransaction!)
		.mockResolvedValueOnce(pending)
		.mockResolvedValue({ ...pending, status: "confirmed" });
	const acknowledge = vi.mocked(adapter.acknowledgeTransaction!).mockResolvedValue(undefined);
	const reconciled = vi.fn();
	render(<AccountWalletTransaction wallet={adapter} onReconciled={reconciled} />);
	await screen.findByText(/Awaiting confirmation/);
	expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: "Check transaction" }));
	await screen.findByText(/Transfer confirmed/);
	expect(acknowledge).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "Continue" }));
	await waitFor(() => expect(reconciled).toHaveBeenCalledOnce());
	expect(acknowledge).toHaveBeenCalledWith(pending.signature, expect.any(AbortSignal));
	expect(read).toHaveBeenCalledTimes(2);
	expect(screen.queryByRole("region", { name: "Account activity" })).not.toBeInTheDocument();
});

it("keeps the signature and blocks acknowledgement when reconciliation fails", async () => {
	const adapter = wallet();
	vi.mocked(adapter.getPendingTransaction!)
		.mockResolvedValueOnce(pending)
		.mockRejectedValueOnce(new Error("RPC unavailable"));
	render(<AccountWalletTransaction wallet={adapter} />);
	await screen.findByText(/Awaiting confirmation/);
	fireEvent.click(screen.getByRole("button", { name: "Check transaction" }));
	await screen.findByRole("alert");
	expect(screen.getByLabelText("Pending transaction signature")).toHaveTextContent(
		pending.signature,
	);
	expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
	expect(adapter.acknowledgeTransaction).not.toHaveBeenCalled();
});

it("ignores an older wallet's delayed result and aborts it on replacement", async () => {
	const adapter = wallet();
	let finish!: (value: typeof pending) => void;
	const read = vi.mocked(adapter.getPendingTransaction!).mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				finish = resolve;
			}),
	);
	const view = render(<AccountWalletTransaction wallet={adapter} />);
	await waitFor(() => expect(read).toHaveBeenCalledOnce());
	const signal = read.mock.calls[0]![0]!;
	const next = wallet();
	vi.mocked(next.getPendingTransaction!).mockResolvedValue(null);
	view.rerender(<AccountWalletTransaction wallet={next} />);
	await act(async () => finish(pending));
	expect(signal.aborted).toBe(true);
	expect(screen.queryByRole("region", { name: "Account activity" })).not.toBeInTheDocument();
});

function client(): VegakeyAccountClient {
	const state = { status: "signed-out" as const, session: null };
	return {
		getState: () => state,
		resetError: vi.fn(),
		restore: vi.fn(async () => state.session),
		subscribe: () => () => {},
		signIn: vi.fn(),
		createAccount: vi.fn(),
		signOut: vi.fn(),
		close: vi.fn(),
		listAgentGrants: vi.fn(),
		grantAgentAccess: vi.fn(),
		revokeAgentAccess: vi.fn(),
	};
}

it.each<Pick<VegakeyAccountSurfaceProps, "mode" | "demonstratorPage">>([
	{ mode: "sign-in" },
	{ mode: "sign-in", demonstratorPage: "sign-in-review" },
	{ mode: "sign-in", demonstratorPage: "email-review" },
	{ mode: "agent-access" },
	{ mode: "payment-request" },
	{ mode: "account", demonstratorPage: "deposit" },
	{ mode: "account", demonstratorPage: "receive" },
])("keeps saved transaction recovery out of the $mode $demonstratorPage flow", async (page) => {
	const adapter = wallet();
	vi.mocked(adapter.getPendingTransaction!).mockResolvedValue(pending);
	render(
		<VegakeyAccountSurface
			client={client()}
			demonstrator
			network="localnet"
			localnetWallet={adapter}
			{...page}
		/>,
	);
	await act(async () => {});
	expect(screen.queryByRole("region", { name: "Account activity" })).not.toBeInTheDocument();
	expect(screen.queryByText("Previous transaction")).not.toBeInTheDocument();
	expect(adapter.getPendingTransaction).not.toHaveBeenCalled();
	expect(adapter.acknowledgeTransaction).not.toHaveBeenCalled();
});

it("keeps saved transaction recovery available in Manage account", async () => {
	const adapter = wallet();
	vi.mocked(adapter.getBalance).mockResolvedValue(1_000_000_000n);
	vi.mocked(adapter.getPendingTransaction!).mockResolvedValue(pending);
	render(
		<VegakeyAccountSurface
			client={client()}
			mode="account"
			demonstrator
			network="localnet"
			localnetWallet={adapter}
		/>,
	);
	await screen.findByRole("region", { name: "Account activity" });
	expect(screen.getByLabelText("Pending transaction signature")).toHaveTextContent(
		pending.signature,
	);
	expect(screen.getByRole("button", { name: "Check transaction" })).toBeVisible();
	expect(adapter.acknowledgeTransaction).not.toHaveBeenCalled();
});

it("does not let a retired wallet's empty result unlock its successor's pending activity", async () => {
	const older = wallet();
	let finish!: (value: null) => void;
	vi.mocked(older.getPendingTransaction!).mockReturnValue(
		new Promise((resolve) => {
			finish = resolve;
		}),
	);
	const blocked = vi.fn();
	const view = render(
		<AccountWalletTransaction wallet={older} onMutationBlockedChange={blocked} />,
	);
	const successor = wallet();
	vi.mocked(successor.getPendingTransaction!).mockResolvedValue(pending);
	view.rerender(<AccountWalletTransaction wallet={successor} onMutationBlockedChange={blocked} />);
	await screen.findByText(/Awaiting confirmation/);
	expect(blocked).toHaveBeenLastCalledWith(true);
	const count = blocked.mock.calls.length;
	await act(async () => finish(null));
	expect(blocked).toHaveBeenCalledTimes(count);
	expect(screen.getByLabelText("Pending transaction signature")).toHaveTextContent(
		pending.signature,
	);
});
