import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountDevnetWallet, type VegakeyDevnetWallet } from "./accounts-devnet-wallet";
import { preloadAccountWalletDisplay } from "./account-wallet-display";

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: Error) => void;
	const promise = new Promise<T>((done, fail) => {
		resolve = done;
		reject = fail;
	});
	return { promise, resolve, reject };
}

function wallet(): VegakeyDevnetWallet {
	return {
		address: "BrowserDevnetAddress",
		getBalance: vi.fn(async () => 1_234_567_891n),
		requestAirdrop: vi.fn(async () => "airdrop-signature"),
		sendSol: vi.fn(async () => "send-signature"),
	};
}

async function enterSend() {
	await screen.findByLabelText("1.234567891 SOL");
	fireEvent.click(screen.getByRole("button", { name: "Send" }));
	fireEvent.change(screen.getByLabelText("Recipient address"), {
		target: { value: "RecipientAddress" },
	});
	fireEvent.change(screen.getByLabelText("Amount in SOL"), { target: { value: "0.000000001" } });
}

describe("Devnet wallet", () => {
	beforeEach(() => {
		const matchMedia = window.matchMedia;
		// Exercise Torph's actual reduced-motion path without JSDOM glyph/WAAPI shims.
		vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
			...matchMedia(query),
			matches: query === "(prefers-reduced-motion: reduce)",
		}));
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("reopens the same adapter with its cached balance while refreshing in the background", async () => {
		const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		const adapter = wallet();
		const first = render(<AccountDevnetWallet wallet={adapter} />);
		await screen.findByLabelText("1.234567891 SOL");
		first.unmount();
		clock.mockReturnValue(1_015_000);
		const refresh = deferred<bigint>();
		vi.mocked(adapter.getBalance).mockReturnValueOnce(refresh.promise);
		render(<AccountDevnetWallet wallet={adapter} onDeposit={() => {}} />);
		expect(screen.getByLabelText("1.234567891 SOL")).toBeVisible();
		expect(screen.queryByText("Loading balance…")).toBeNull();
		expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
		expect(screen.getByRole("button", { name: "Deposit" })).toBeEnabled();
		expect(adapter.getBalance).toHaveBeenCalledTimes(2);
		await act(async () => refresh.resolve(3_000_000_000n));
		expect(screen.getByLabelText("3 SOL")).toBeVisible();
	});

	it("reuses a recent balance on revisit while focus still requests a fresh balance", async () => {
		const adapter = wallet();
		const first = render(<AccountDevnetWallet wallet={adapter} />);
		await screen.findByLabelText("1.234567891 SOL");
		first.unmount();
		render(<AccountDevnetWallet wallet={adapter} />);
		expect(screen.getByLabelText("1.234567891 SOL")).toBeVisible();
		expect(adapter.getBalance).toHaveBeenCalledOnce();
		vi.mocked(adapter.getBalance).mockResolvedValueOnce(3_000_000_000n);
		fireEvent(window, new Event("focus"));
		await screen.findByLabelText("3 SOL");
		expect(adapter.getBalance).toHaveBeenCalledTimes(2);
	});

	it("starts a post-transfer read even when an older focus read is still pending", async () => {
		const adapter = wallet();
		const beforeTransfer = deferred<bigint>();
		const afterTransfer = deferred<bigint>();
		render(<AccountDevnetWallet wallet={adapter} />);
		await screen.findByLabelText("1.234567891 SOL");
		vi.mocked(adapter.getBalance)
			.mockReturnValueOnce(beforeTransfer.promise)
			.mockReturnValueOnce(afterTransfer.promise);
		fireEvent(window, new Event("focus"));
		await enterSend();
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		await waitFor(() => expect(adapter.getBalance).toHaveBeenCalledTimes(3));
		await act(async () => beforeTransfer.resolve(99_000_000_000n));
		expect(screen.queryByLabelText("99 SOL")).toBeNull();
		await act(async () => afterTransfer.resolve(1_000_000_000n));
		expect(screen.getByLabelText("1 SOL")).toBeInTheDocument();
	});

	it("joins an initialization preload and displays its cached result on first render", async () => {
		const adapter = wallet();
		const initial = deferred<bigint>();
		vi.mocked(adapter.getBalance).mockReturnValueOnce(initial.promise);
		const preload = preloadAccountWalletDisplay(adapter);
		render(<AccountDevnetWallet wallet={adapter} />);
		expect(screen.getByText("Loading balance…")).toBeVisible();
		expect(adapter.getBalance).toHaveBeenCalledOnce();
		await act(async () => {
			initial.resolve(5_000_000_000n);
			await preload;
		});
		expect(screen.getByLabelText("5 SOL")).toBeVisible();
	});

	it("keeps a known balance and controls available through a failed focus refresh", async () => {
		const adapter = wallet();
		const refresh = deferred<bigint>();
		render(<AccountDevnetWallet wallet={adapter} onDeposit={() => {}} />);
		await screen.findByLabelText("1.234567891 SOL");
		vi.mocked(adapter.getBalance).mockReturnValueOnce(refresh.promise);
		fireEvent(window, new Event("focus"));
		expect(screen.getByLabelText("1.234567891 SOL")).toBeVisible();
		expect(screen.queryByText("Loading balance…")).toBeNull();
		expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
		expect(screen.getByRole("button", { name: "Deposit" })).toBeEnabled();
		await act(async () => refresh.reject(new Error("Refresh offline")));
		expect(screen.getByLabelText("1.234567891 SOL")).toBeVisible();
		expect(screen.queryByRole("button", { name: "Refresh balance" })).toBeNull();
		expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
	});

	it("isolates an adapter replacement with the same address from a retired balance read", async () => {
		const adapter = wallet();
		await preloadAccountWalletDisplay(adapter);
		const retired = deferred<bigint>();
		vi.mocked(adapter.getBalance).mockReturnValueOnce(retired.promise);
		const view = render(<AccountDevnetWallet wallet={adapter} />);
		const replacement = wallet();
		const current = deferred<bigint>();
		vi.mocked(replacement.getBalance).mockReturnValueOnce(current.promise);
		view.rerender(<AccountDevnetWallet wallet={replacement} />);
		expect(screen.queryByLabelText("1.234567891 SOL")).toBeNull();
		expect(screen.getByText("Loading balance…")).toBeVisible();
		await act(async () => retired.resolve(9_000_000_000n));
		expect(screen.queryByLabelText("9 SOL")).toBeNull();
		expect(screen.getByText("Loading balance…")).toBeVisible();
		await act(async () => current.resolve(2_000_000_000n));
		expect(screen.getByLabelText("2 SOL")).toBeVisible();
	});

	it("shows Confirmed before dismissing and does not wait for a balance refresh", async () => {
		const adapter = wallet();
		const transfer = deferred<string>();
		const balance = deferred<bigint>();
		vi.mocked(adapter.sendSol).mockReturnValueOnce(transfer.promise);
		vi.mocked(adapter.getBalance)
			.mockResolvedValueOnce(1_234_567_891n)
			.mockReturnValueOnce(balance.promise);
		const onTransferConfirmed = vi.fn();
		render(<AccountDevnetWallet wallet={adapter} onTransferConfirmed={onTransferConfirmed} />);
		await enterSend();
		vi.useFakeTimers();
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		expect(screen.getByRole("button", { name: "Sending…" })).toBeDisabled();
		expect(onTransferConfirmed).not.toHaveBeenCalled();
		await act(async () => transfer.resolve("confirmed-signature"));
		expect(screen.getByRole("button", { name: "Confirmed" })).toBeDisabled();
		expect(screen.queryByText(/SOL sent/)).not.toBeInTheDocument();
		await act(async () => vi.advanceTimersByTimeAsync(1_499));
		expect(onTransferConfirmed).not.toHaveBeenCalled();
		await act(async () => vi.advanceTimersByTimeAsync(1));
		expect(onTransferConfirmed).toHaveBeenCalledExactlyOnceWith("confirmed-signature");
		expect(adapter.sendSol).toHaveBeenCalledOnce();
		await act(async () => balance.reject(new Error("Balance RPC unavailable")));
		expect(onTransferConfirmed).toHaveBeenCalledOnce();
	});

	it("cancels confirmed feedback when the wallet is replaced", async () => {
		const adapter = wallet();
		const onTransferConfirmed = vi.fn();
		const view = render(
			<AccountDevnetWallet wallet={adapter} onTransferConfirmed={onTransferConfirmed} />,
		);
		await enterSend();
		vi.useFakeTimers();
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		await act(async () => {});
		expect(screen.getByRole("button", { name: "Confirmed" })).toBeDisabled();
		view.rerender(
			<AccountDevnetWallet wallet={wallet()} onTransferConfirmed={onTransferConfirmed} />,
		);
		await act(async () => vi.advanceTimersByTimeAsync(1_500));
		expect(onTransferConfirmed).not.toHaveBeenCalled();
	});

	it("keeps a failed transfer open without confirmed feedback or dismissal", async () => {
		const adapter = wallet();
		vi.mocked(adapter.sendSol).mockRejectedValueOnce(new Error("Transfer failed"));
		const onTransferConfirmed = vi.fn();
		render(<AccountDevnetWallet wallet={adapter} onTransferConfirmed={onTransferConfirmed} />);
		await enterSend();
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("Transfer failed");
		expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
		expect(screen.queryByRole("button", { name: "Confirmed" })).not.toBeInTheDocument();
		expect(onTransferConfirmed).not.toHaveBeenCalled();
	});

	it("shows a plain accessible Localnet signature after send confirmation", async () => {
		const adapter = { ...wallet(), network: "localnet" as const };
		render(<AccountDevnetWallet wallet={adapter} />);
		await enterSend();
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		expect(await screen.findByLabelText("Confirmed transaction signature")).toHaveTextContent(
			"send-signature",
		);
		expect(screen.queryByRole("link", { name: "View confirmed transaction" })).toBeNull();
		expect(document.querySelector('a[href*="cluster=devnet"]')).toBeNull();
		expect(adapter.getBalance).toHaveBeenCalledTimes(2);
		expect(adapter.sendSol).toHaveBeenCalledOnce();
	});

	it("labels Testnet and links its confirmed send to Testnet Explorer", async () => {
		const adapter = { ...wallet(), network: "testnet" as const };
		render(<AccountDevnetWallet wallet={adapter} />);
		expect(screen.getByRole("region", { name: "Testnet wallet" })).toBeVisible();
		await enterSend();
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		expect(await screen.findByRole("link", { name: "View confirmed transaction" })).toHaveAttribute(
			"href",
			"https://explorer.solana.com/tx/send-signature?cluster=testnet",
		);
	});

	it("loads the exact SOL balance automatically and refreshes on window focus", async () => {
		const adapter = wallet();
		render(<AccountDevnetWallet wallet={adapter} />);
		expect(screen.getByRole("region", { name: "Devnet wallet" })).toBeVisible();
		expect(screen.queryByText(/Test SOL|Saved in this browser|Local software signer/)).toBeNull();
		await screen.findByLabelText("1.234567891 SOL");
		vi.mocked(adapter.getBalance).mockResolvedValueOnce(2_000_000_000n);
		fireEvent(window, new Event("focus"));
		await screen.findByLabelText("2 SOL");
		expect(adapter.getBalance).toHaveBeenCalledTimes(2);
		expect(screen.queryByRole("button", { name: /Refresh balance|Request 1 test SOL/ })).toBeNull();
		expect(screen.queryByText("Test SOL received.")).toBeNull();
		expect(adapter.requestAirdrop).not.toHaveBeenCalled();
	});

	it("keeps connections and wallet actions without discovering on-chain sessions", async () => {
		const adapter = { ...wallet(), getSession: vi.fn(async () => ({ status: "none" as const })) };
		render(<AccountDevnetWallet wallet={adapter} onDeposit={() => {}} />);
		await screen.findByLabelText("1.234567891 SOL");
		const connections = screen.getByRole("region", { name: "Account connections" });
		expect(within(connections).getByText("Browse … ddress")).toBeVisible();
		expect(within(connections).getByText("Passkey")).toBeVisible();
		expect(within(connections).getByText("Not linked")).toBeVisible();
		expect(screen.queryByRole("region", { name: "On-chain session" })).toBeNull();
		expect(adapter.getSession).not.toHaveBeenCalled();
		for (const name of ["Deposit", "Send"]) {
			expect(
				connections.compareDocumentPosition(screen.getByRole("button", { name })) &
					Node.DOCUMENT_POSITION_FOLLOWING,
			).toBeTruthy();
		}
	});

	it("passes the supplied passkey verification action into the connections card", async () => {
		const onVerifyPasskey = vi.fn(async (_signal: AbortSignal) => {});
		render(<AccountDevnetWallet wallet={wallet()} onVerifyPasskey={onVerifyPasskey} />);
		await screen.findByLabelText("1.234567891 SOL");
		const connections = screen.getByRole("region", { name: "Account connections" });
		fireEvent.click(within(connections).getByRole("button", { name: "Verify passkey" }));
		await waitFor(() => expect(onVerifyPasskey).toHaveBeenCalledOnce());
		expect(onVerifyPasskey).toHaveBeenCalledWith(expect.any(AbortSignal));
	});

	it("keeps passkey verification available during balance reads and hides it on the send page", async () => {
		const adapter = wallet();
		const balance = deferred<bigint>();
		const send = deferred<string>();
		vi.mocked(adapter.getBalance).mockReturnValueOnce(balance.promise);
		vi.mocked(adapter.sendSol).mockReturnValueOnce(send.promise);
		render(<AccountDevnetWallet wallet={adapter} onVerifyPasskey={async () => {}} />);
		const verify = screen.getByRole("button", { name: "Verify passkey" });
		expect(verify).toBeEnabled();
		await act(async () => balance.resolve(1_234_567_891n));
		await enterSend();
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		expect(screen.getByText("Verify passkey")).not.toBeVisible();
		await act(async () => send.resolve("confirmed-signature"));
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Verify passkey" })).toBeEnabled(),
		);
	});

	it("omits the connections card when Receive already shows the address", async () => {
		render(<AccountDevnetWallet wallet={wallet()} showAddress={false} />);
		await screen.findByLabelText("1.234567891 SOL");
		expect(screen.queryByRole("region", { name: "Account connections" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Copy wallet address" })).toBeNull();
	});

	it("coalesces focus refreshes while a balance request is pending", async () => {
		const adapter = wallet();
		const balance = deferred<bigint>();
		vi.mocked(adapter.getBalance).mockReturnValueOnce(balance.promise);
		render(<AccountDevnetWallet wallet={adapter} />);
		fireEvent(window, new Event("focus"));
		fireEvent(window, new Event("focus"));
		expect(adapter.getBalance).toHaveBeenCalledOnce();
		await act(async () => balance.resolve(2_000_000_000n));
		await screen.findByLabelText("2 SOL");
		fireEvent(window, new Event("focus"));
		await screen.findByLabelText("1.234567891 SOL");
		expect(adapter.getBalance).toHaveBeenCalledTimes(2);
	});

	it("locks duplicate sends synchronously and preserves decimal input", async () => {
		const adapter = wallet();
		const send = deferred<string>();
		vi.mocked(adapter.sendSol).mockReturnValue(send.promise);
		render(<AccountDevnetWallet wallet={adapter} />);
		const sendTrigger = screen.getByRole("button", { name: "Send" });
		await enterSend();
		const button = screen.getByRole("button", { name: "Send" });
		const form = button.closest("form")!;
		act(() => {
			// Dispatch both before React can commit disabled controls.
			form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
			form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
		});
		fireEvent.click(button);
		expect(adapter.sendSol).toHaveBeenCalledOnce();
		expect(adapter.sendSol).toHaveBeenCalledWith({
			recipient: "RecipientAddress",
			amount: "0.000000001",
			signal: expect.any(AbortSignal),
		});
		expect(sendTrigger).not.toBeVisible();
		expect(sendTrigger).toBeDisabled();
		fireEvent(window, new Event("focus"));
		expect(adapter.getBalance).toHaveBeenCalledOnce();
		expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(screen.getByLabelText("Recipient address")).toBeVisible();
		await act(async () => send.resolve("confirmed-signature"));
		expect(await screen.findByRole("link", { name: "View confirmed transaction" })).toHaveAttribute(
			"href",
			"https://explorer.solana.com/tx/confirmed-signature?cluster=devnet",
		);
		expect(adapter.getBalance).toHaveBeenCalledTimes(2);
	});

	it("does not unlock or cancel a send when an earlier background refresh finishes", async () => {
		const adapter = wallet();
		const refresh = deferred<bigint>();
		const transfer = deferred<string>();
		vi.mocked(adapter.sendSol).mockReturnValueOnce(transfer.promise);
		const view = render(<AccountDevnetWallet wallet={adapter} />);
		await screen.findByLabelText("1.234567891 SOL");
		vi.mocked(adapter.getBalance).mockReturnValueOnce(refresh.promise);
		fireEvent(window, new Event("focus"));
		await enterSend();
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		const signal = vi.mocked(adapter.sendSol).mock.calls[0]![0].signal!;
		await act(async () => refresh.resolve(2_000_000_000n));
		expect(screen.getByRole("button", { name: "Sending…" })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
		expect(signal.aborted).toBe(false);
		const form = screen.getByRole("button", { name: "Sending…" }).closest("form")!;
		fireEvent.submit(form);
		fireEvent(window, new Event("focus"));
		expect(adapter.sendSol).toHaveBeenCalledOnce();
		expect(adapter.getBalance).toHaveBeenCalledTimes(2);
		view.unmount();
		expect(signal.aborted).toBe(true);
		await act(async () => transfer.resolve("retired-transfer"));
		expect(adapter.getBalance).toHaveBeenCalledTimes(2);
	});

	it("preserves confirmed send success when the following balance request fails", async () => {
		const adapter = wallet();
		const send = deferred<string>();
		const balance = deferred<bigint>();
		vi.mocked(adapter.sendSol).mockReturnValue(send.promise);
		vi.mocked(adapter.getBalance)
			.mockResolvedValueOnce(1_234_567_891n)
			.mockReturnValueOnce(balance.promise);
		render(<AccountDevnetWallet wallet={adapter} />);
		await enterSend();
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		await act(async () => send.resolve("confirmed-send"));
		expect(screen.getByText(/SOL sent\./)).toHaveAttribute("role", "status");
		await act(async () => balance.reject(new Error("RPC unavailable")));
		expect(screen.queryByRole("button", { name: "Refresh balance" })).toBeNull();
		expect(screen.queryByText("Connection details")).toBeNull();
		expect(screen.queryByText("RPC unavailable")).toBeNull();
		expect(screen.getByText(/SOL sent\./)).toHaveAttribute("role", "status");
		expect(screen.getByRole("link", { name: "View confirmed transaction" })).toHaveAttribute(
			"href",
			"https://explorer.solana.com/tx/confirmed-send?cluster=devnet",
		);
		expect(adapter.sendSol).toHaveBeenCalledOnce();
		expect(screen.getByLabelText("Amount in SOL")).toHaveValue("0.000000001");
	});

	it("keeps send errors faithful and clears previous confirmation on a new send", async () => {
		const adapter = wallet();
		const send = deferred<string>();
		render(<AccountDevnetWallet wallet={adapter} />);
		await enterSend();
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		await screen.findByRole("link", { name: "View confirmed transaction" });
		await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
		vi.mocked(adapter.sendSol).mockReturnValueOnce(send.promise);
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		expect(screen.queryByRole("link", { name: "View confirmed transaction" })).toBeNull();
		await act(async () =>
			send.reject(
				new Error(
					"Confirmation timed out. Signature: pending-signature. Check Devnet before retrying.",
				),
			),
		);
		expect(screen.getByRole("alert").textContent).toBe(
			"Confirmation timed out. Signature: pending-signature. Check Devnet before retrying.",
		);
		expect(adapter.sendSol).toHaveBeenCalledTimes(2);
		expect(adapter.getBalance).toHaveBeenCalledTimes(2);
		expect(screen.getByLabelText("Amount in SOL")).toHaveValue("0.000000001");
	});

	it("keeps connection diagnostics hidden and refreshes an unavailable balance on focus", async () => {
		const adapter = wallet();
		vi.mocked(adapter.getBalance).mockRejectedValueOnce(new Error("Devnet unavailable"));
		render(<AccountDevnetWallet wallet={adapter} />);
		await screen.findByLabelText("Balance unavailable");
		expect(screen.getByLabelText("Balance unavailable")).toHaveTextContent("— SOL");
		expect(screen.queryByLabelText("0 SOL")).toBeNull();
		expect(screen.queryByText("Connection details")).toBeNull();
		expect(screen.queryByText("Devnet unavailable")).toBeNull();
		expect(screen.queryByText("Couldn’t load balance.")).toBeNull();
		expect(screen.queryByRole("button", { name: "Refresh balance" })).toBeNull();
		fireEvent(window, new Event("focus"));
		await screen.findByLabelText("1.234567891 SOL");
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("keeps a confirmed send visible through a failed window focus balance refresh", async () => {
		const adapter = wallet();
		const balance = deferred<bigint>();
		render(<AccountDevnetWallet wallet={adapter} />);
		await enterSend();
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		await screen.findByRole("link", { name: "View confirmed transaction" });
		await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
		vi.mocked(adapter.getBalance).mockReturnValueOnce(balance.promise);
		fireEvent(window, new Event("focus"));
		expect(screen.getByRole("link", { name: "View confirmed transaction" })).toBeVisible();
		await act(async () => balance.reject(new Error("Refresh unavailable")));
		expect(screen.queryByRole("button", { name: "Refresh balance" })).toBeNull();
		expect(screen.queryByText("Connection details")).toBeNull();
		expect(screen.queryByText("Refresh unavailable")).toBeNull();
		expect(screen.getByText(/SOL sent\./)).toHaveAttribute("role", "status");
		expect(adapter.sendSol).toHaveBeenCalledOnce();
	});

	it("aborts pre-submission work on unmount and ignores a late send completion", async () => {
		const adapter = wallet();
		const send = deferred<string>();
		vi.mocked(adapter.sendSol).mockReturnValue(send.promise);
		const view = render(<AccountDevnetWallet wallet={adapter} />);
		await enterSend();
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		const signal = vi.mocked(adapter.sendSol).mock.calls[0]![0].signal!;
		expect(signal.aborted).toBe(false);
		view.unmount();
		expect(signal.aborted).toBe(true);
		await act(async () => send.resolve("submitted-before-unmount"));
		expect(adapter.getBalance).toHaveBeenCalledOnce();
		fireEvent(window, new Event("focus"));
		expect(adapter.getBalance).toHaveBeenCalledOnce();
	});
	it("aborts a previous wallet send and ignores its late confirmation after identity changes", async () => {
		const adapter = wallet();
		const send = deferred<string>();
		vi.mocked(adapter.sendSol).mockReturnValueOnce(send.promise);
		const view = render(<AccountDevnetWallet wallet={adapter} />);
		await enterSend();
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		const signal = vi.mocked(adapter.sendSol).mock.calls[0]![0].signal!;
		const replacement = { ...wallet(), address: "ReplacementWalletAddress" };
		view.rerender(<AccountDevnetWallet wallet={replacement} />);
		await screen.findByLabelText("1.234567891 SOL");
		expect(signal.aborted).toBe(true);
		await act(async () => send.resolve("previous-wallet-signature"));
		expect(screen.queryByRole("link", { name: "View confirmed transaction" })).toBeNull();
		expect(screen.queryByText(/SOL sent\./)).toBeNull();
		expect(adapter.getBalance).toHaveBeenCalledOnce();
		expect(replacement.getBalance).toHaveBeenCalledOnce();
		expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		expect(screen.getByLabelText("Recipient address")).toHaveValue("");
	});

	it("ignores a previous wallet balance failure after its identity changes", async () => {
		const adapter = wallet();
		const balance = deferred<bigint>();
		vi.mocked(adapter.getBalance).mockReturnValueOnce(balance.promise);
		const view = render(<AccountDevnetWallet wallet={adapter} />);
		const replacement = { ...wallet(), address: "ReplacementWalletAddress" };
		view.rerender(<AccountDevnetWallet wallet={replacement} />);
		await screen.findByLabelText("1.234567891 SOL");
		await act(async () => balance.reject(new Error("Previous wallet is offline")));
		expect(screen.queryByRole("alert")).toBeNull();
		expect(screen.getByLabelText("1.234567891 SOL")).toBeVisible();
		expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
	});

	it("opens Send with focus and preserves fields through cancel and reopen", async () => {
		const read = vi.fn<NonNullable<VegakeyDevnetWallet["getPendingTransaction"]>>(async () => ({
			signature: "previous-transfer",
			kind: "transfer",
			status: "confirmed",
		}));
		const adapter = {
			...wallet(),
			getPendingTransaction: read,
			acknowledgeTransaction: vi.fn(async () => {
				read.mockResolvedValue(null);
			}),
		};
		render(<AccountDevnetWallet wallet={adapter} onVerifyPasskey={async () => {}} />);
		await screen.findByLabelText("1.234567891 SOL");
		await screen.findByRole("region", { name: "Account activity" });
		await waitFor(() => expect(screen.getByText("Total balance")).not.toBeVisible());
		expect(screen.getByLabelText("Account connections")).not.toBeVisible();
		expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: /^Continue$/ }));
		await waitFor(() => expect(screen.getByText("Total balance")).toBeVisible());
		const send = screen.getByRole("button", { name: "Send" });
		expect(send).toHaveFocus();
		expect(send).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByRole("textbox", { name: "Recipient address" })).toBeNull();
		fireEvent.click(send);
		const recipient = screen.getByRole("textbox", { name: "Recipient address" });
		expect(recipient).toHaveFocus();
		expect(send).toHaveAttribute("aria-expanded", "true");
		expect(screen.getByText("Total balance")).not.toBeVisible();
		expect(screen.getByLabelText("Account connections")).not.toBeVisible();
		expect(screen.getByText("Verify passkey")).not.toBeVisible();
		expect(screen.getByLabelText("Token")).toHaveTextContent("SOL");
		expect(screen.getByRole("button", { name: "Cancel" })).toBeVisible();
		expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
		fireEvent.change(recipient, { target: { value: "SavedRecipient" } });
		fireEvent.change(screen.getByLabelText("Amount in SOL"), { target: { value: "0.5" } });
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(send).toHaveFocus();
		expect(screen.getByText("Total balance")).toBeVisible();
		expect(screen.getByRole("region", { name: "Account connections" })).toBeVisible();
		expect(screen.getByRole("button", { name: "Verify passkey" })).toBeEnabled();
		expect(send).toHaveAttribute("aria-expanded", "false");
		expect(recipient).not.toBeVisible();
		fireEvent.click(send);
		expect(recipient).toHaveFocus();
		expect(recipient).toHaveValue("SavedRecipient");
		expect(screen.getByLabelText("Amount in SOL")).toHaveValue("0.5");
	});

	it("prevents another send when background activity is discovered on the send page", async () => {
		const read = vi.fn<NonNullable<VegakeyDevnetWallet["getPendingTransaction"]>>(async () => null);
		const adapter = { ...wallet(), getPendingTransaction: read };
		vi.mocked(adapter.sendSol).mockRejectedValue(
			new Error("Your transfer is still being confirmed"),
		);
		render(<AccountDevnetWallet wallet={adapter} />);
		await enterSend();
		read.mockResolvedValue({ signature: "pending-transfer", kind: "transfer", status: "pending" });
		fireEvent(window, new Event("focus"));
		await waitFor(() => expect(screen.getByLabelText("Account activity")).toBeVisible());
		await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeDisabled());
		fireEvent.submit(screen.getByRole("button", { name: "Send" }).closest("form")!);
		expect(adapter.sendSol).not.toHaveBeenCalled();
	});

	it("keeps discovery diagnostics out of the account and Send pages and recovers in place", async () => {
		const read = vi.fn<NonNullable<VegakeyDevnetWallet["getPendingTransaction"]>>();
		read
			.mockRejectedValueOnce(new Error("Connect your wallet before continuing."))
			.mockResolvedValue(null);
		const adapter = { ...wallet(), getPendingTransaction: read };
		const onDeposit = vi.fn();
		render(<AccountDevnetWallet wallet={adapter} onDeposit={onDeposit} />);
		await screen.findByRole("status", { name: "1.234567891 SOL" });
		await waitFor(() => expect(read).toHaveBeenCalledOnce());
		expect(screen.queryByRole("region", { name: "Account activity" })).toBeNull();
		expect(screen.queryByText("Connect your wallet before continuing.")).toBeNull();
		expect(screen.getByRole("button", { name: "Deposit" })).toBeEnabled();
		await enterSend();
		expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
		expect(screen.queryByRole("region", { name: "Account activity" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Check activity" })).toBeNull();
		expect(screen.queryByText("Check recent activity to continue sending.")).toBeNull();
		fireEvent.submit(screen.getByRole("button", { name: "Send" }).closest("form")!);
		expect(adapter.sendSol).not.toHaveBeenCalled();
		fireEvent(window, new Event("focus"));
		await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
		expect(screen.getByRole("heading", { name: "Send funds" })).toBeVisible();
		expect(screen.getByLabelText("Recipient address")).toHaveValue("RecipientAddress");
		expect(screen.queryByRole("region", { name: "Account activity" })).toBeNull();
		expect(adapter.sendSol).not.toHaveBeenCalled();
		await waitFor(() => expect(vi.mocked(adapter.getBalance).mock.calls.length).toBeGreaterThan(1));
	});

	it("keeps Send blocked until its first activity check completes", async () => {
		const check = deferred<null>();
		const adapter = { ...wallet(), getPendingTransaction: vi.fn(() => check.promise) };
		render(<AccountDevnetWallet wallet={adapter} />);
		await enterSend();
		expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
		fireEvent.submit(screen.getByRole("button", { name: "Send" }).closest("form")!);
		expect(adapter.sendSol).not.toHaveBeenCalled();
		await act(async () => check.resolve(null));
		expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
	});

	it("keeps the wallet address shortened and copies its full value", async () => {
		const adapter = wallet();
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
		render(<AccountDevnetWallet wallet={adapter} />);
		await screen.findByLabelText("1.234567891 SOL");
		const address = screen.getByText("Browse … ddress");
		const copy = screen.getByRole("button", { name: "Copy wallet address" });
		expect(copy).toHaveTextContent("");
		for (const icon of copy.querySelectorAll("svg")) {
			expect(icon).toHaveAttribute("width", "16");
			expect(icon).toHaveAttribute("height", "16");
		}
		expect(address).toHaveAccessibleName(`Wallet address: ${adapter.address}`);
		expect(address).toHaveAttribute("title", adapter.address);
		expect(screen.queryByRole("button", { name: /full wallet address/ })).toBeNull();
		await act(async () => fireEvent.click(copy));
		expect(writeText).toHaveBeenLastCalledWith(adapter.address);
		expect(address).toHaveTextContent("Browse … ddress");
		const status = screen.getByRole("status", { name: "Wallet address copy status" });
		expect(status).toHaveTextContent("Wallet address copied.");
	});

	it("announces clipboard failure quietly and offers an accessible retry", async () => {
		const writeText = vi
			.fn()
			.mockRejectedValueOnce(new Error("Clipboard blocked"))
			.mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
		render(<AccountDevnetWallet wallet={wallet()} />);
		await screen.findByLabelText("1.234567891 SOL");
		await act(async () =>
			fireEvent.click(screen.getByRole("button", { name: "Copy wallet address" })),
		);
		const status = screen.getByRole("status", { name: "Wallet address copy status" });
		expect(status).toHaveTextContent("Couldn’t copy wallet address. Try again.");
		expect(screen.queryByRole("alert")).toBeNull();
		await act(async () =>
			fireEvent.click(screen.getByRole("button", { name: "Retry copying wallet address" })),
		);
		expect(status).toHaveTextContent("Wallet address copied.");
		expect(writeText).toHaveBeenCalledTimes(2);
	});

	it("resets copy success after its timeout and cleans the timeout on unmount", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
		const view = render(<AccountDevnetWallet wallet={wallet()} />);
		await screen.findByLabelText("1.234567891 SOL");
		vi.useFakeTimers();
		const copy = screen.getByRole("button", { name: "Copy wallet address" });
		const status = screen.getByRole("status", { name: "Wallet address copy status" });
		await act(async () => fireEvent.click(copy));
		expect(status).toHaveTextContent("Wallet address copied.");
		act(() => vi.advanceTimersByTime(2_000));
		expect(status).toBeEmptyDOMElement();
		await act(async () => fireEvent.click(copy));
		expect(vi.getTimerCount()).toBe(1);
		view.unmount();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("ignores an older clipboard attempt that resolves after a newer attempt", async () => {
		const first = deferred<void>();
		const writeText = vi
			.fn()
			.mockReturnValueOnce(first.promise)
			.mockRejectedValueOnce(new Error("Clipboard blocked"));
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
		render(<AccountDevnetWallet wallet={wallet()} />);
		await screen.findByLabelText("1.234567891 SOL");
		const copy = screen.getByRole("button", { name: "Copy wallet address" });
		fireEvent.click(copy);
		await act(async () => fireEvent.click(copy));
		await act(async () => first.resolve());
		expect(screen.getByRole("status", { name: "Wallet address copy status" })).toHaveTextContent(
			"Couldn’t copy wallet address. Try again.",
		);
		expect(copy).toHaveAccessibleName("Retry copying wallet address");
	});

	it.each([false, true])(
		"ignores a late clipboard completion after adapter replacement (new address: %s)",
		async (newAddress) => {
			const first = deferred<void>();
			const writeText = vi.fn().mockReturnValueOnce(first.promise);
			Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
			const adapter = wallet();
			const replacement = {
				...wallet(),
				address: newAddress ? "ReplacementWalletAddress" : adapter.address,
			};
			const view = render(<AccountDevnetWallet wallet={adapter} />);
			await screen.findByLabelText("1.234567891 SOL");
			fireEvent.click(screen.getByRole("button", { name: "Copy wallet address" }));
			view.rerender(<AccountDevnetWallet wallet={replacement} />);
			await waitFor(() => expect(replacement.getBalance).toHaveBeenCalledOnce());
			await act(async () => first.resolve());
			expect(
				screen.getByRole("status", { name: "Wallet address copy status" }),
			).toBeEmptyDOMElement();
		},
	);

	it("does not schedule a clipboard timeout after unmount", async () => {
		const first = deferred<void>();
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText: vi.fn(() => first.promise) },
		});
		const view = render(<AccountDevnetWallet wallet={wallet()} />);
		await screen.findByLabelText("1.234567891 SOL");
		vi.useFakeTimers();
		fireEvent.click(screen.getByRole("button", { name: "Copy wallet address" }));
		view.unmount();
		await act(async () => first.resolve());
		expect(vi.getTimerCount()).toBe(0);
	});

	it("shows loading without inventing a zero balance", async () => {
		const adapter = wallet();
		const balance = deferred<bigint>();
		vi.mocked(adapter.getBalance).mockReturnValueOnce(balance.promise);
		render(<AccountDevnetWallet wallet={adapter} />);
		expect(screen.getByText("Loading balance…")).toHaveAttribute("role", "status");
		expect(screen.queryByLabelText("0 SOL")).toBeNull();
		await act(async () => balance.reject(new Error("Offline")));
		expect(screen.getByLabelText("Balance unavailable")).toHaveTextContent("— SOL");
		expect(screen.queryByLabelText("0 SOL")).toBeNull();
	});

	it("scopes the deposit focus wrapper and allows address suppression", async () => {
		const onDeposit = vi.fn();
		const depositButtonRef = vi.fn();
		render(
			<AccountDevnetWallet
				wallet={wallet()}
				onDeposit={onDeposit}
				depositButtonRef={depositButtonRef}
				showAddress={false}
			/>,
		);
		await screen.findByLabelText("1.234567891 SOL");
		const deposit = screen.getByRole("button", { name: "Deposit" });
		expect(depositButtonRef).toHaveBeenCalledWith(deposit.parentElement);
		expect(deposit.parentElement?.querySelectorAll("button")).toHaveLength(1);
		fireEvent.click(deposit);
		expect(onDeposit).toHaveBeenCalledOnce();
		expect(screen.queryByRole("button", { name: "Copy wallet address" })).toBeNull();
	});
});
