import { act, fireEvent, render, screen } from "@testing-library/react";
import * as stylex from "@stylexjs/stylex";
import { describe, expect, it, vi } from "vitest";
import { depositStyles as d } from "./accounts-deposit.stylex";
import { accountStyles as s } from "./accounts.stylex";
import { AccountPaymentRequest, type VegakeyPaymentRequestDetails } from "./accounts-payment";

const request: VegakeyPaymentRequestDetails = {
	id: "payment-1",
	amount: "$12.00",
	currency: "USDC",
	recipient: "RecipientWithAFullAddressThatMustNeverBeTruncatedWhenCopied123456789",
	note: "Lunch",
	accountLabel: "Personal account",
	networkLabel: "Solana Devnet",
	funding: { status: "ready" },
};

function deferred() {
	let resolve!: () => void;
	let reject!: (error: Error) => void;
	const promise = new Promise<void>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

describe("AccountPaymentRequest", () => {
	it("shows host display strings verbatim and copies the full recipient", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
		try {
			render(<AccountPaymentRequest request={{ ...request, amount: "12,00 €" }} demonstrator />);
			expect(screen.getByLabelText("Payment amount 12,00 €")).toBeInTheDocument();
			for (const value of [
				request.recipient,
				"Lunch",
				"USDC",
				"Personal account",
				"Solana Devnet",
			]) {
				expect(screen.getByText(value)).toBeInTheDocument();
			}
			const copy = screen.getByRole("button", { name: "Copy full recipient" });
			for (const className of stylex.props(s.close).className!.split(" "))
				expect(copy).toHaveClass(className);
			expect(copy.querySelector("svg")).toHaveAttribute("width", "16");
			await act(async () =>
				fireEvent.click(screen.getByRole("button", { name: "Copy full recipient" })),
			);
			expect(writeText).toHaveBeenCalledExactlyOnceWith(request.recipient);
			const status = screen.getByRole("status");
			expect(status).toHaveTextContent("Full recipient copied to clipboard.");
			expect(status).toHaveAttribute("class", stylex.props(d.srOnly).className);
			expect(screen.queryByText("Full recipient copied.")).not.toBeInTheDocument();
			expect(screen.getByRole("button", { name: "Copy full recipient" })).toHaveAttribute(
				"title",
				"Recipient copied",
			);
			expect(copy.querySelector("svg")).toHaveAttribute("width", "16");
		} finally {
			if (original) Object.defineProperty(navigator, "clipboard", original);
			else Reflect.deleteProperty(navigator, "clipboard");
		}
	});

	it("restores the copy icon after the same two-second feedback as deposits", async () => {
		vi.useFakeTimers();
		const writeText = vi.fn().mockResolvedValue(undefined);
		const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
		try {
			render(<AccountPaymentRequest request={request} demonstrator />);
			const button = screen.getByRole("button", { name: "Copy full recipient" });
			const originalIcon = button.querySelector("svg")!.outerHTML;
			await act(async () => fireEvent.click(button));
			expect(button.querySelector("svg")!.outerHTML).not.toBe(originalIcon);
			expect(button).toHaveAttribute("title", "Recipient copied");
			act(() => vi.advanceTimersByTime(1_999));
			expect(button).toHaveAttribute("title", "Recipient copied");
			act(() => vi.advanceTimersByTime(1));
			expect(button.querySelector("svg")!.outerHTML).toBe(originalIcon);
			expect(button).toHaveAttribute("title", "Copy full recipient");
			expect(screen.queryByRole("status")).not.toBeInTheDocument();
		} finally {
			vi.useRealTimers();
			if (original) Object.defineProperty(navigator, "clipboard", original);
			else Reflect.deleteProperty(navigator, "clipboard");
		}
	});

	it("keeps clipboard failures visible and the full recipient available for manual copying", async () => {
		const writeText = vi.fn().mockRejectedValue(new Error("Clipboard denied"));
		const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
		try {
			render(<AccountPaymentRequest request={request} demonstrator />);
			await act(async () =>
				fireEvent.click(screen.getByRole("button", { name: "Copy full recipient" })),
			);
			expect(writeText).toHaveBeenCalledExactlyOnceWith(request.recipient);
			expect(screen.getByRole("alert")).toHaveTextContent(
				"Couldn't copy the recipient. Select the recipient and copy it manually.",
			);
			expect(screen.getByRole("alert")).toBeVisible();
			expect(screen.getByText(request.recipient)).toBeInTheDocument();
			expect(screen.queryByRole("status")).not.toBeInTheDocument();
			expect(screen.getByRole("button", { name: "Copy full recipient" })).toHaveAttribute(
				"title",
				"Copy full recipient",
			);
		} finally {
			if (original) Object.defineProperty(navigator, "clipboard", original);
			else Reflect.deleteProperty(navigator, "clipboard");
		}
	});

	it("requires an approval handler for real payment", () => {
		render(<AccountPaymentRequest request={request} />);
		expect(screen.getByRole("button", { name: "Pay $12.00" })).toBeDisabled();
		expect(screen.getByText(/Payment approval isn't available here/)).toBeInTheDocument();
	});

	it("disables demo payment and rejection while the parent is unavailable", () => {
		const onReject = vi.fn();
		render(<AccountPaymentRequest request={request} demonstrator disabled onReject={onReject} />);
		fireEvent.click(screen.getByRole("button", { name: "Pay $12.00" }));
		fireEvent.click(screen.getByRole("button", { name: "Reject" }));
		expect(screen.getByRole("button", { name: "Pay $12.00" })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Reject" })).toBeDisabled();
		expect(onReject).not.toHaveBeenCalled();
		expect(screen.queryByRole("status")).not.toBeInTheDocument();
	});

	it("approves only on an explicit click and guards repeated activation while pending", async () => {
		const work = deferred();
		const onApprove = vi.fn(() => work.promise);
		render(<AccountPaymentRequest request={request} onApprove={onApprove} />);
		expect(onApprove).not.toHaveBeenCalled();
		const pay = screen.getByRole("button", { name: "Pay $12.00" });
		act(() => {
			fireEvent.click(pay);
			fireEvent.click(pay);
		});
		expect(onApprove).toHaveBeenCalledTimes(1);
		expect(onApprove).toHaveBeenCalledWith(request, expect.any(AbortSignal), expect.any(Function));
		expect(screen.getByRole("button", { name: "Approve with passkey…" })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Reject" })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Copy full recipient" })).toBeDisabled();
		await act(async () => {
			work.resolve();
			await work.promise;
		});
		expect(screen.getByRole("status")).toHaveTextContent("Payment sent.");
		expect(screen.queryByRole("button", { name: "Pay $12.00" })).not.toBeInTheDocument();
	});

	it("executes an explicit handler even in a demonstration", async () => {
		const onApprove = vi.fn().mockResolvedValue(undefined);
		render(<AccountPaymentRequest request={request} onApprove={onApprove} demonstrator />);
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Pay $12.00" })));
		expect(onApprove).toHaveBeenCalledExactlyOnceWith(
			request,
			expect.any(AbortSignal),
			expect.any(Function),
		);
		expect(screen.getByRole("status")).toHaveTextContent("Payment sent.");
	});

	it("starts sending only on approval, once, and completes only on confirmation", async () => {
		const work = deferred();
		const onApprove = vi.fn(
			(_request: VegakeyPaymentRequestDetails, _signal: AbortSignal, _onApproved: () => void) =>
				work.promise,
		);
		const onPendingChange = vi.fn();
		const onComplete = vi.fn();
		render(
			<AccountPaymentRequest
				request={request}
				onApprove={onApprove}
				onPendingChange={onPendingChange}
				onComplete={onComplete}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Pay $12.00" }));
		expect(screen.getByRole("button", { name: "Approve with passkey…" })).toBeDisabled();
		expect(onPendingChange).not.toHaveBeenCalled();
		const onApproved = onApprove.mock.calls[0]![2];
		act(() => {
			onApproved();
			onApproved();
		});
		expect(onPendingChange).toHaveBeenCalledExactlyOnceWith(true);
		expect(screen.getByRole("button", { name: "Paying…" })).toBeDisabled();
		expect(onComplete).not.toHaveBeenCalled();
		await act(async () => {
			work.resolve();
			await work.promise;
		});
		expect(onComplete).toHaveBeenCalledOnce();
		expect(onPendingChange).toHaveBeenLastCalledWith(false);
		onPendingChange.mockClear();
		act(() => onApproved());
		expect(onPendingChange).not.toHaveBeenCalled();
		expect(screen.getByRole("status")).toHaveTextContent("Payment sent.");
	});

	it.each([false, true])(
		"ignores approval callbacks after failure and while retrying (approved before failure: %s)",
		async (approvedBeforeFailure) => {
			const previous = deferred();
			const successor = deferred();
			const onApprove = vi
				.fn(
					(_request: VegakeyPaymentRequestDetails, _signal: AbortSignal, _onApproved: () => void) =>
						successor.promise,
				)
				.mockImplementationOnce(() => previous.promise);
			const onPendingChange = vi.fn();
			const onComplete = vi.fn();
			render(
				<AccountPaymentRequest
					request={request}
					onApprove={onApprove}
					onPendingChange={onPendingChange}
					onComplete={onComplete}
				/>,
			);
			fireEvent.click(screen.getByRole("button", { name: "Pay $12.00" }));
			const staleApproval = onApprove.mock.calls[0]![2];
			if (approvedBeforeFailure) act(() => staleApproval());
			await act(async () => {
				previous.reject(new Error("Passkey or payment cancelled"));
				await previous.promise.catch(() => {});
			});
			onPendingChange.mockClear();
			act(() => staleApproval());
			expect(onPendingChange).not.toHaveBeenCalled();
			expect(screen.getByRole("alert")).toHaveTextContent("Passkey or payment cancelled");
			expect(screen.getByRole("button", { name: "Pay $12.00" })).toBeEnabled();
			fireEvent.click(screen.getByRole("button", { name: "Pay $12.00" }));
			act(() => staleApproval());
			expect(onPendingChange).not.toHaveBeenCalled();
			expect(screen.getByRole("button", { name: "Approve with passkey…" })).toBeDisabled();
			expect(onComplete).not.toHaveBeenCalled();
			act(() => onApprove.mock.calls[1]![2]());
			expect(onPendingChange).toHaveBeenCalledExactlyOnceWith(true);
			await act(async () => {
				successor.resolve();
				await successor.promise;
			});
			expect(onComplete).toHaveBeenCalledOnce();
		},
	);

	it("ignores a first approval callback received after confirmation", async () => {
		const work = deferred();
		const onApprove = vi.fn(
			(_request: VegakeyPaymentRequestDetails, _signal: AbortSignal, _onApproved: () => void) =>
				work.promise,
		);
		const onPendingChange = vi.fn();
		const onComplete = vi.fn();
		render(
			<AccountPaymentRequest
				request={request}
				onApprove={onApprove}
				onPendingChange={onPendingChange}
				onComplete={onComplete}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Pay $12.00" }));
		await act(async () => {
			work.resolve();
			await work.promise;
		});
		onPendingChange.mockClear();
		act(() => onApprove.mock.calls[0]![2]());
		expect(onPendingChange).not.toHaveBeenCalled();
		expect(onComplete).toHaveBeenCalledOnce();
		expect(screen.getByRole("status")).toHaveTextContent("Payment sent.");
	});

	it("keeps demonstrations without an execution handler as previews", async () => {
		render(<AccountPaymentRequest request={request} demonstrator />);
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Pay $12.00" })));
		expect(screen.getByRole("status")).toHaveTextContent(
			"Payment preview complete. No funds were sent.",
		);
	});

	it.each([false, true])("requires funding before approval (demonstrator: %s)", (demonstrator) => {
		const onApprove = vi.fn().mockResolvedValue(undefined);
		const onDeposit = vi.fn();
		render(
			<AccountPaymentRequest
				request={{ ...request, funding: { status: "required", shortfall: "$4.25" } }}
				demonstrator={demonstrator}
				onApprove={onApprove}
				onDeposit={onDeposit}
			/>,
		);
		expect(screen.queryByText(/to pay this request/)).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Deposit" })).not.toHaveAttribute("aria-describedby");
		expect(screen.queryByRole("button", { name: /Pay/ })).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Deposit" }));
		expect(onDeposit).toHaveBeenCalledTimes(1);
		expect(onApprove).not.toHaveBeenCalled();
	});

	it("disables an unavailable deposit and explains how to continue", () => {
		render(
			<AccountPaymentRequest
				request={{ ...request, funding: { status: "required", shortfall: "$12.00" } }}
			/>,
		);
		expect(screen.getByRole("button", { name: "Deposit" })).toBeDisabled();
		expect(screen.getByText(/Deposits aren't available here/)).toBeInTheDocument();
	});

	it("blocks deposit while the parent is unavailable", () => {
		const onDeposit = vi.fn();
		render(
			<AccountPaymentRequest
				request={{ ...request, funding: { status: "required", shortfall: "$4.00" } }}
				disabled
				onDeposit={onDeposit}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Deposit" }));
		expect(screen.getByRole("button", { name: "Deposit" })).toBeDisabled();
		expect(onDeposit).not.toHaveBeenCalled();
	});

	it("exposes the actual Deposit button so the parent can restore focus", () => {
		const onDepositButton = vi.fn((button: HTMLButtonElement | null) => button?.focus());
		const onDeposit = vi.fn();
		const view = render(
			<AccountPaymentRequest
				request={{ ...request, funding: { status: "required", shortfall: "0.12 SOL" } }}
				onDeposit={onDeposit}
				onDepositButton={onDepositButton}
			/>,
		);
		const button = screen.getByRole("button", { name: "Deposit" });
		expect(onDepositButton).toHaveBeenLastCalledWith(button);
		expect(button).toHaveFocus();
		fireEvent.click(button);
		expect(onDeposit).toHaveBeenCalledTimes(1);
		view.unmount();
		expect(onDepositButton.mock.calls.at(-1)?.[0]).toBeNull();
	});

	it("shows a rejection state without a rejection callback", () => {
		render(<AccountPaymentRequest request={request} demonstrator />);
		fireEvent.click(screen.getByRole("button", { name: "Reject" }));
		expect(screen.getByRole("status")).toHaveTextContent("Payment request rejected.");
		expect(screen.queryByRole("button", { name: "Pay $12.00" })).not.toBeInTheDocument();
	});

	it("rejects once without invoking approval or deposit", () => {
		const onApprove = vi.fn().mockResolvedValue(undefined);
		const onReject = vi.fn();
		const onDeposit = vi.fn();
		render(
			<AccountPaymentRequest
				request={request}
				onApprove={onApprove}
				onReject={onReject}
				onDeposit={onDeposit}
			/>,
		);
		const reject = screen.getByRole("button", { name: "Reject" });
		act(() => {
			fireEvent.click(reject);
			fireEvent.click(reject);
		});
		expect(onReject).toHaveBeenCalledTimes(1);
		expect(onApprove).not.toHaveBeenCalled();
		expect(onDeposit).not.toHaveBeenCalled();
		expect(screen.getByRole("status")).toHaveTextContent("Payment request rejected.");
	});

	it("allows retry after a failed approval with a fresh signal", async () => {
		const onApprove = vi
			.fn()
			.mockRejectedValueOnce(new Error("Provider unavailable"))
			.mockResolvedValueOnce(undefined);
		render(<AccountPaymentRequest request={request} onApprove={onApprove} />);
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Pay $12.00" })));
		expect(screen.getByRole("alert")).toHaveTextContent("Provider unavailable");
		expect(screen.queryByRole("status")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Pay $12.00" })).toBeEnabled();
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Pay $12.00" })));
		expect(onApprove).toHaveBeenCalledTimes(2);
		expect(onApprove.mock.calls[0]?.[1]).not.toBe(onApprove.mock.calls[1]?.[1]);
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(screen.getByRole("status")).toHaveTextContent("Payment sent.");
	});

	it.each([undefined, new Error(" ")])(
		"uses a fallback for an empty failure: %s",
		async (error) => {
			const onApprove = vi.fn().mockRejectedValue(error);
			render(<AccountPaymentRequest request={request} onApprove={onApprove} />);
			await act(async () => fireEvent.click(screen.getByRole("button", { name: "Pay $12.00" })));
			expect(screen.getByRole("alert")).toHaveTextContent("Payment failed. Try again.");
			expect(screen.queryByRole("status")).not.toBeInTheDocument();
		},
	);

	it("aborts pending approval on unmount", async () => {
		const work = deferred();
		const onApprove = vi.fn(
			(_request: VegakeyPaymentRequestDetails, _signal: AbortSignal) => work.promise,
		);
		const view = render(<AccountPaymentRequest request={request} onApprove={onApprove} />);
		fireEvent.click(screen.getByRole("button", { name: "Pay $12.00" }));
		const signal = onApprove.mock.calls[0]![1];
		expect(signal.aborted).toBe(false);
		view.unmount();
		expect(signal.aborted).toBe(true);
		await act(async () => {
			work.resolve();
			await work.promise;
		});
	});

	it("aborts pending approval when the parent becomes unavailable", async () => {
		const work = deferred();
		const onApprove = vi.fn(
			(_request: VegakeyPaymentRequestDetails, _signal: AbortSignal) => work.promise,
		);
		const view = render(<AccountPaymentRequest request={request} onApprove={onApprove} />);
		fireEvent.click(screen.getByRole("button", { name: "Pay $12.00" }));
		view.rerender(<AccountPaymentRequest request={request} onApprove={onApprove} disabled />);
		expect(onApprove.mock.calls[0]![1].aborted).toBe(true);
		await act(async () => {
			work.resolve();
			await work.promise;
		});
		expect(screen.queryByRole("status")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Pay $12.00" })).toBeDisabled();
	});

	it("retires a replaced approval callback without letting its settlement clear successor pending", async () => {
		const previous = deferred();
		const successor = deferred();
		const oldApprove = vi.fn(
			(_request: VegakeyPaymentRequestDetails, _signal: AbortSignal, _onApproved: () => void) =>
				previous.promise,
		);
		const newApprove = vi.fn(
			(_request: VegakeyPaymentRequestDetails, _signal: AbortSignal, _onApproved: () => void) =>
				successor.promise,
		);
		const onPendingChange = vi.fn();
		const onComplete = vi.fn();
		const props = { request, onPendingChange, onComplete };
		const view = render(<AccountPaymentRequest {...props} onApprove={oldApprove} />);
		fireEvent.click(screen.getByRole("button", { name: "Pay $12.00" }));
		expect(onPendingChange).not.toHaveBeenCalled();
		act(() => oldApprove.mock.calls[0]![2]());
		expect(onPendingChange).toHaveBeenLastCalledWith(true);
		view.rerender(<AccountPaymentRequest {...props} onApprove={newApprove} />);
		expect(oldApprove.mock.calls[0]![1].aborted).toBe(true);
		fireEvent.click(screen.getByRole("button", { name: "Pay $12.00" }));
		onPendingChange.mockClear();
		act(() => oldApprove.mock.calls[0]![2]());
		expect(onPendingChange).not.toHaveBeenCalled();
		expect(screen.getByRole("button", { name: "Approve with passkey…" })).toBeDisabled();
		act(() => newApprove.mock.calls[0]![2]());
		await act(async () => {
			previous.resolve();
			await previous.promise;
		});
		expect(onPendingChange).toHaveBeenLastCalledWith(true);
		expect(onComplete).not.toHaveBeenCalled();
		expect(screen.getByRole("button", { name: "Paying…" })).toBeDisabled();
		await act(async () => {
			successor.resolve();
			await successor.promise;
		});
		expect(onPendingChange).toHaveBeenLastCalledWith(false);
		expect(onComplete).toHaveBeenCalledOnce();
		expect(screen.getByRole("status")).toHaveTextContent("Payment sent.");
	});

	it.each(["resolve", "reject"] as const)(
		"retires changed same-id snapshots and ignores stale %s",
		async (outcome) => {
			const work = deferred();
			const onApprove = vi.fn(
				(_request: VegakeyPaymentRequestDetails, _signal: AbortSignal) => work.promise,
			);
			const view = render(<AccountPaymentRequest request={request} onApprove={onApprove} />);
			fireEvent.click(screen.getByRole("button", { name: "Pay $12.00" }));
			view.rerender(
				<AccountPaymentRequest
					request={{
						...request,
						amount: "$18.00",
						funding: { status: "required", shortfall: "$6.00" },
					}}
					onApprove={onApprove}
				/>,
			);
			expect(onApprove.mock.calls[0]![1].aborted).toBe(true);
			await act(async () => {
				if (outcome === "resolve") work.resolve();
				else work.reject(new Error("Stale failure"));
				await work.promise.catch(() => {});
			});
			expect(screen.queryByRole("status")).not.toBeInTheDocument();
			expect(screen.queryByRole("alert")).not.toBeInTheDocument();
			expect(screen.getByRole("button", { name: "Deposit" })).toBeDisabled();
			expect(screen.getByLabelText("Payment amount $18.00")).toBeInTheDocument();
			expect(onApprove).toHaveBeenCalledTimes(1);
		},
	);
});
