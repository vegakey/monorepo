import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountApprovals } from "./AccountApprovals";
import type {
	AccountApproval,
	AccountApprovals as ApprovalHistory,
	AccountApprovalsService,
} from "./account-approvals-service";

afterEach(cleanup);
const user = { id: "account-one", email: "person@example.test", name: "Person" };
const now = Date.UTC(2026, 10, 1, 12);
const connection: AccountApproval = {
	id: "connection",
	kind: "wallet-connection",
	origin: "https://app.example.test",
	approvedAt: now - 2000,
	status: "confirmed",
	walletAddress: "11111111111111111111111111111111",
	network: "devnet",
};
const transfer: AccountApproval = {
	...connection,
	id: "transfer",
	kind: "sol-transfer",
	status: "pending",
	recipient: "So11111111111111111111111111111111111111112",
	amountLamports: "1",
};
const snapshot: ApprovalHistory = {
	accountId: user.id,
	checkedAt: now,
	approvals: [connection, transfer],
};
function service(result: ApprovalHistory = snapshot) {
	return { load: vi.fn<AccountApprovalsService["load"]>().mockResolvedValue(result) };
}
function deferred() {
	let resolve!: (result: ApprovalHistory) => void;
	let reject!: (reason: Error) => void;
	const promise = new Promise<ApprovalHistory>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

describe("account transactions", () => {
	it("excludes account connections and preserves transfer states in compact transaction rows", async () => {
		const trusted = service({
			...snapshot,
			approvals: [
				...snapshot.approvals,
				{ ...connection, id: "login", origin: "https://login.example.test" },
				{ ...transfer, id: "confirmed", status: "confirmed" },
				{ ...transfer, id: "failed", status: "failed" },
			],
		});
		render(<AccountApprovals user={user} service={trusted} />);
		const table = await screen.findByRole("table", { name: "Transactions" });
		expect(screen.getByRole("region", { name: "Transaction history table" })).toContainElement(
			table,
		);
		expect(
			within(table)
				.getAllByRole("columnheader")
				.map((cell) => cell.getAttribute("aria-label") ?? cell.textContent),
		).toEqual(["Transaction", "Application", "Wallet", "Network", "Status", "Approved", "Details"]);
		const rows = within(table).getAllByRole("row").slice(1);
		expect(rows).toHaveLength(3);
		expect(within(table).queryByText("Wallet connection")).not.toBeInTheDocument();
		expect(within(table).queryByText("https://login.example.test")).not.toBeInTheDocument();
		for (const [index, status] of ["Pending confirmation", "Confirmed", "Failed"].entries()) {
			expect(within(rows[index]!).getByRole("rowheader", { name: /Send SOL/ })).toBeVisible();
			expect(within(rows[index]!).getByText(status)).toBeVisible();
			expect(within(rows[index]!).getByText("0.000000001 SOL")).toBeVisible();
			expect(
				within(rows[index]!).getByRole("button", { name: "View Send SOL transaction" }),
			).toBeVisible();
		}
		expect(rows[0]!.querySelector("time")).toHaveAttribute(
			"datetime",
			new Date(transfer.approvedAt).toISOString(),
		);
		expect(trusted.load).toHaveBeenCalledExactlyOnceWith({
			expectedIdentity: user,
			signal: expect.any(AbortSignal),
		});
		expect(
			screen.queryByText(/hosted identity|Sign in to hosted approvals/i),
		).not.toBeInTheDocument();
	});
	it("opens one complete transfer card from its row with only recorded history times", async () => {
		const confirmed = {
			...transfer,
			status: "confirmed" as const,
			signature: "exact-transaction-signature",
		};
		render(
			<AccountApprovals
				user={user}
				service={service({ ...snapshot, approvals: [connection, confirmed] })}
			/>,
		);
		const table = await screen.findByRole("table", { name: "Transactions" });
		await userEvent.click(within(table).getByText("0.000000001 SOL"));
		expect(screen.queryByRole("table")).not.toBeInTheDocument();
		const details = screen.getByRole("region", { name: "Transaction details" });
		const card = within(details).getByRole("article", { name: "Send SOL" });
		expect(within(details).getAllByRole("article")).toHaveLength(1);
		const breakdown = within(card).getByRole("region", { name: "Transaction breakdown" });
		for (const value of [
			confirmed.origin,
			confirmed.walletAddress,
			"Solana Devnet",
			"0.000000001 SOL",
			confirmed.recipient!,
			confirmed.signature,
			confirmed.id,
		]) {
			expect(within(breakdown).getByText(value, { exact: true })).toBeVisible();
		}
		const history = within(card).getByRole("region", { name: "Transaction history" });
		const recorded = within(history).getByText("Approval recorded").closest("li")!;
		expect(recorded.querySelector("time")).toHaveAttribute(
			"datetime",
			new Date(confirmed.approvedAt).toISOString(),
		);
		const status = within(history).getByText("Confirmed", { exact: true }).closest("li")!;
		expect(status.querySelector("time")).toBeNull();
		const checked = within(history).getByText("History checked").closest("li")!;
		expect(checked.querySelector("time")).toHaveAttribute(
			"datetime",
			new Date(snapshot.checkedAt).toISOString(),
		);
		expect(history.querySelectorAll("time")).toHaveLength(2);
		expect(
			within(history).queryByText(/submitted|broadcast|permission granted/i),
		).not.toBeInTheDocument();
	});
	it.each(["{Enter}", " "])(
		"opens the transfer card with %s and restores the original button focus",
		async (key) => {
			const keyboard = userEvent.setup();
			render(<AccountApprovals user={user} service={service()} />);
			const open = await screen.findByRole("button", { name: "View Send SOL transaction" });
			act(() => open.focus());
			await keyboard.keyboard(key);
			const details = screen.getByRole("region", { name: "Transaction details" });
			expect(within(details).getByRole("article", { name: "Send SOL" })).toBeVisible();
			expect(within(details).getByRole("heading", { name: "Send SOL" })).toHaveFocus();
			expect(screen.queryByRole("table")).not.toBeInTheDocument();
			const breakdown = within(details).getByRole("region", { name: "Transaction breakdown" });
			for (const value of [
				transfer.id,
				transfer.origin,
				transfer.walletAddress,
				transfer.recipient!,
				"0.000000001 SOL",
				"Solana Devnet",
			]) {
				expect(within(breakdown).getByText(value, { exact: true })).toBeVisible();
			}
			expect(within(breakdown).getByText("Recipient")).toBeVisible();
			await keyboard.click(within(details).getByRole("button", { name: "Back to transactions" }));
			expect(screen.queryByRole("region", { name: "Transaction details" })).not.toBeInTheDocument();
			expect(screen.getByRole("table", { name: "Transactions" })).toBeVisible();
			await waitFor(() => expect(open).toHaveFocus());
		},
	);
	it.each([
		["1000000000", "1 SOL"],
		["1234567890", "1.23456789 SOL"],
		["9007199254740993", "9007199.254740993 SOL"],
	])("preserves exact lamports %s as %s", async (amountLamports, amount) => {
		render(
			<AccountApprovals
				user={user}
				service={service({ ...snapshot, approvals: [{ ...transfer, amountLamports }] })}
			/>,
		);
		expect(await screen.findByText(amount)).toBeVisible();
	});
	it("shows authoritative empty history", async () => {
		render(<AccountApprovals user={user} service={service({ ...snapshot, approvals: [] })} />);
		expect(await screen.findByText("No transactions recorded for this account.")).toBeVisible();
		expect(screen.queryByRole("list")).not.toBeInTheDocument();
		expect(screen.queryByRole("table")).not.toBeInTheDocument();
	});
	it("shows empty transaction history when only account connections were recorded", async () => {
		render(
			<AccountApprovals user={user} service={service({ ...snapshot, approvals: [connection] })} />,
		);
		expect(await screen.findByText("No transactions recorded for this account.")).toBeVisible();
		expect(screen.queryByRole("table")).not.toBeInTheDocument();
		expect(screen.queryByText("Wallet connection")).not.toBeInTheDocument();
	});

	it("keeps loading distinct from empty history without refresh controls", async () => {
		const pending = deferred();
		const trusted = service();
		trusted.load.mockReturnValueOnce(pending.promise);
		render(<AccountApprovals user={user} service={trusted} />);
		expect(screen.getByRole("status", { name: "Loading transactions" })).toBeVisible();
		expect(screen.queryByRole("button", { name: /Refresh/ })).not.toBeInTheDocument();
		expect(
			screen.queryByText("No transactions recorded for this account."),
		).not.toBeInTheDocument();
		await act(async () => pending.resolve(snapshot));
		expect(screen.getByRole("table", { name: "Transactions" })).toBeVisible();
		expect(screen.queryByRole("button", { name: /Refresh/ })).not.toBeInTheDocument();
	});
	it("shows failure and retries without claiming empty history", async () => {
		const trusted = service();
		trusted.load.mockRejectedValueOnce(new Error("Approval API unavailable."));
		render(<AccountApprovals user={user} service={trusted} />);
		expect(await screen.findByRole("alert")).toHaveTextContent("Approval API unavailable.");
		expect(
			screen.queryByText("No transactions recorded for this account."),
		).not.toBeInTheDocument();
		await userEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(await screen.findByText("0.000000001 SOL")).toBeVisible();
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(trusted.load).toHaveBeenCalledTimes(2);
	});
	it.each(["resolve", "reject"] as const)(
		"aborts on unmount and ignores a late %s",
		async (completion) => {
			const pending = deferred();
			const trusted = service();
			trusted.load.mockReturnValueOnce(pending.promise);
			const view = render(<AccountApprovals user={user} service={trusted} />);
			const signal = trusted.load.mock.calls[0]![0].signal;
			view.unmount();
			expect(signal.aborted).toBe(true);
			await act(async () => {
				if (completion === "resolve") pending.resolve(snapshot);
				else pending.reject(new Error("Late failure"));
			});
			expect(screen.queryByRole("alert")).not.toBeInTheDocument();
			expect(screen.queryByText(transfer.recipient!)).not.toBeInTheDocument();
		},
	);
	it("aborts replaced discovery and ignores the previous account's late history", async () => {
		const pending = deferred();
		const previous = service();
		previous.load.mockReturnValueOnce(pending.promise);
		const nextUser = { ...user, id: "account-two" };
		const next = service({ ...snapshot, accountId: nextUser.id, approvals: [] });
		const view = render(<AccountApprovals user={user} service={previous} />);
		view.rerender(<AccountApprovals user={nextUser} service={next} />);
		expect(previous.load.mock.calls[0]![0].signal.aborted).toBe(true);
		await screen.findByText("No transactions recorded for this account.");
		await act(async () => pending.resolve(snapshot));
		expect(screen.queryByText(transfer.recipient!)).not.toBeInTheDocument();
		expect(next.load).toHaveBeenCalledWith({
			expectedIdentity: nextUser,
			signal: expect.any(AbortSignal),
		});
	});
	it("clears loaded history when the account changes while its next request is pending", async () => {
		const trusted = service();
		const pending = deferred();
		const view = render(<AccountApprovals user={user} service={trusted} />);
		await screen.findByText("0.000000001 SOL");
		trusted.load.mockReturnValueOnce(pending.promise);
		view.rerender(<AccountApprovals user={{ ...user, id: "account-two" }} service={trusted} />);
		expect(screen.queryByText(transfer.recipient!)).not.toBeInTheDocument();
		expect(screen.getByRole("status", { name: "Loading transactions" })).toBeVisible();
	});
	it("clears the selected transaction immediately when the account changes", async () => {
		const trusted = service();
		const pending = deferred();
		const view = render(<AccountApprovals user={user} service={trusted} />);
		await userEvent.click(await screen.findByRole("button", { name: "View Send SOL transaction" }));
		expect(screen.getByRole("article", { name: "Send SOL" })).toBeVisible();
		const nextUser = { ...user, id: "account-two" };
		const next = service();
		next.load.mockReturnValueOnce(pending.promise);
		view.rerender(<AccountApprovals user={nextUser} service={next} />);
		expect(trusted.load.mock.calls[0]![0].signal.aborted).toBe(true);
		expect(screen.getByRole("status", { name: "Loading transactions" })).toBeVisible();
		expect(screen.queryByRole("region", { name: "Transaction details" })).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Back to transactions" })).not.toBeInTheDocument();
		expect(screen.queryByRole("table")).not.toBeInTheDocument();
		expect(screen.queryByText(transfer.recipient!)).not.toBeInTheDocument();
		await act(async () => pending.resolve({ ...snapshot, accountId: nextUser.id, approvals: [] }));
		expect(screen.getByText("No transactions recorded for this account.")).toBeVisible();
		expect(screen.queryByRole("article")).not.toBeInTheDocument();
	});
});
