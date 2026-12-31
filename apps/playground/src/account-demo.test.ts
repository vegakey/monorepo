import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PLAYGROUND_SEND_RECIPIENT } from "./playground-recipient";

const mock = vi.hoisted(() => ({
	network: "localnet",
	getWallet: vi.fn(),
	getSession: vi.fn(),
	getWalletDisplay: vi.fn(),
	loadWalletDisplay: vi.fn(),
	loadWalletReceiveAddress: vi.fn(),
	connect: vi.fn(),
	asWallet: vi.fn(),
	passkey: vi.fn(),
	signInWithPasskey: vi.fn(),
	createAccountWithPasskey: vi.fn(),
	completeIdentitySignIn: vi.fn(),
	tryImmediateSignIn: vi.fn(),
	hasRememberedPasskey: vi.fn(),
}));
vi.mock("@vegakey/widget", async (original) => ({
	...(await original<typeof import("@vegakey/widget")>()),
	accountWalletService: {
		connect: mock.connect,
		asWallet: mock.asWallet,
	},
}));
vi.mock("./localnet-config", () => ({
	get playgroundNetwork() {
		return mock.network;
	},
	playgroundNetworkLabel: "Solana Localnet",
	playgroundTestWalletEnabled: true,
}));
vi.mock("./playground-wallet", () => ({
	getPlaygroundWallet: mock.getWallet,
	getCachedPlaygroundWallet: () => undefined,
}));
vi.mock("./passkey-demo", () => ({
	runPlaygroundPasskeyDemo: mock.passkey,
	verifyPlaygroundPasskey: vi.fn(),
}));
vi.mock("./account-email-auth", () => ({
	playgroundAccountWalletService: { connect: mock.connect },
	playgroundEmailAuth: {
		start: vi.fn(),
		getSession: mock.getSession,
		getWalletDisplay: mock.getWalletDisplay,
		subscribeWalletDisplay: () => () => {},
		loadWalletDisplay: mock.loadWalletDisplay,
		loadWalletReceiveAddress: mock.loadWalletReceiveAddress,
		hasRememberedPasskey: mock.hasRememberedPasskey,
		signInWithPasskey: mock.signInWithPasskey,
		createAccountWithPasskey: mock.createAccountWithPasskey,
		completeIdentitySignIn: mock.completeIdentitySignIn,
		tryImmediateSignIn: mock.tryImmediateSignIn,
		completeSignIn: mock.connect,
	},
}));
import { AccountDemo } from "./account-demo";
import { getPlaygroundSignIn, setPlaygroundSignIn } from "./playground-sign-in";

const user = { id: "account-1", email: "person@example.test", name: "Person" };
const wallet = {
	address: "11111111111111111111111111111111",
	network: "localnet",
	getBalance: async () => 2_000_000_000n,
	requestAirdrop: vi.fn(),
	sendSol: vi.fn(),
};
beforeEach(() => {
	vi.resetAllMocks();
	setPlaygroundSignIn(null);
	mock.network = "localnet";
	mock.getSession.mockResolvedValue(null);
	mock.hasRememberedPasskey.mockReturnValue(false);
	mock.tryImmediateSignIn.mockResolvedValue({ status: "unsupported" });
	mock.getWalletDisplay.mockReturnValue(null);
	mock.loadWalletDisplay.mockImplementation(async () => mock.getWalletDisplay());
	mock.loadWalletReceiveAddress.mockImplementation(
		async () => mock.getWalletDisplay()?.wallet.address ?? null,
	);
	mock.signInWithPasskey.mockImplementation(async () => {
		mock.getSession.mockResolvedValue(user);
		return user;
	});
	mock.createAccountWithPasskey.mockImplementation(async () => {
		mock.getSession.mockResolvedValue(user);
		return user;
	});
	mock.completeIdentitySignIn.mockImplementation(() => setPlaygroundSignIn("email"));
	mock.getWallet.mockResolvedValue(wallet);
	mock.asWallet.mockReturnValue(wallet);
	wallet.sendSol.mockResolvedValue("confirmed-payment-signature");
	mock.connect.mockImplementation(async () => {
		mock.getWalletDisplay.mockReturnValue({
			identity: user,
			binding: { address: wallet.address, network: "localnet" },
			wallet,
		});
		return { address: wallet.address, network: "localnet" };
	});
});
it.each(["localnet", "devnet", "testnet"])(
	"opens Manage account in the wallet layout while the %s adapter initializes",
	async (network) => {
		mock.network = network;
		let resolveWallet!: (wallet: object) => void;
		mock.getWallet.mockReturnValue(
			new Promise((resolve) => {
				resolveWallet = resolve;
			}),
		);
		render(createElement(AccountDemo, { mode: "account", appearance: "light" }));
		expect(screen.getByText("Total balance")).toBeVisible();
		expect(screen.getByText("Loading balance…")).toBeVisible();
		expect(screen.getByRole("button", { name: "Verify passkey" })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Deposit" })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
		expect(screen.queryByText("alex@example.test")).toBeNull();
		expect(screen.queryByText("Not signed in")).toBeNull();
		expect(screen.queryByText("Preview account management")).toBeNull();
		const sendSol = vi.fn();
		await act(async () =>
			resolveWallet({
				address: "11111111111111111111111111111111",
				network,
				getBalance: async () => 2_000_000_000n,
				requestAirdrop: vi.fn(),
				sendSol,
			}),
		);
		await screen.findByLabelText("2 SOL", { exact: true });
		expect(screen.getByRole("button", { name: "Verify passkey" })).toBeEnabled();
		expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
		expect(screen.queryByText("Preview account management")).toBeNull();
		expect(sendSol).not.toHaveBeenCalled();
		expect(mock.passkey).not.toHaveBeenCalled();
	},
);

it("ends Manage account loading when wallet initialization fails", async () => {
	mock.getWallet.mockRejectedValue(new Error("RPC unavailable"));
	render(createElement(AccountDemo, { mode: "account", appearance: "dark" }));
	await screen.findByText(/RPC unavailable/);
	expect(screen.queryByText("Loading balance…")).toBeNull();
	expect(mock.passkey).not.toHaveBeenCalled();
});
afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

it.each(["localnet", "devnet", "testnet"])(
	"completes passkey sign-in on %s without a second approval or wallet setup",
	async (network) => {
		mock.network = network;
		mock.connect.mockRejectedValue(new Error("Wallet API unavailable"));
		const onClose = vi.fn();
		render(createElement(AccountDemo, { mode: "sign-in", appearance: "dark", onClose }));
		expect(await screen.findByRole("textbox", { name: "Email address" })).toBeEnabled();
		expect(screen.getByRole("heading", { name: "Permissions" })).toBeVisible();
		const permissions = within(screen.getByLabelText("Requested access"));
		expect(permissions.getByText("User ID")).toBeVisible();
		expect(permissions.getByText("Email address")).toBeVisible();
		expect(permissions.getByText("Name")).toBeVisible();
		expect(permissions.queryByText("Wallet address")).toBeNull();
		expect(
			screen.getByRole("group", {
				name: `Network: Solana ${network === "localnet" ? "Localnet" : network === "devnet" ? "Devnet" : "Testnet"}`,
			}),
		).toBeVisible();
		expect(mock.signInWithPasskey).not.toHaveBeenCalled();
		expect(mock.createAccountWithPasskey).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
		expect(screen.queryByRole("heading", { name: "Authorize this app" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
		expect(getPlaygroundSignIn()).toBe("email");
		expect(mock.signInWithPasskey).toHaveBeenCalledOnce();
		expect(mock.completeIdentitySignIn).toHaveBeenCalledExactlyOnceWith(user);
		expect(screen.queryByText("Total balance")).toBeNull();
		expect(mock.getWallet).not.toHaveBeenCalled();
		expect(mock.loadWalletDisplay).not.toHaveBeenCalled();
		expect(mock.connect).not.toHaveBeenCalled();
	},
);

it("keeps cancelled authentication on sign-in and completes on retry", async () => {
	mock.signInWithPasskey.mockRejectedValueOnce(
		new DOMException("Passkey cancelled", "NotAllowedError"),
	);
	const onClose = vi.fn();
	render(createElement(AccountDemo, { mode: "sign-in", appearance: "light", onClose }));
	fireEvent.click(await screen.findByRole("button", { name: "Continue with passkey" }));
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Continue with passkey" })).toBeEnabled(),
	);
	expect(onClose).not.toHaveBeenCalled();
	expect(getPlaygroundSignIn()).toBeNull();
	expect(mock.createAccountWithPasskey).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
	await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
	expect(mock.signInWithPasskey).toHaveBeenCalledTimes(2);
	expect(mock.connect).not.toHaveBeenCalled();
});

it("ignores late authentication after the modal is closed", async () => {
	let finish!: (value: typeof user) => void;
	mock.signInWithPasskey.mockReturnValue(
		new Promise((resolve) => {
			finish = resolve;
		}),
	);
	const onClose = vi.fn();
	const view = render(
		createElement(AccountDemo, { mode: "sign-in", appearance: "light", onClose }),
	);
	fireEvent.click(await screen.findByRole("button", { name: "Continue with passkey" }));
	await waitFor(() => expect(mock.signInWithPasskey).toHaveBeenCalledOnce());
	const signal = mock.signInWithPasskey.mock.calls[0]![0].signal;
	view.unmount();
	expect(signal.aborted).toBe(true);
	await act(async () => finish(user));
	expect(onClose).not.toHaveBeenCalled();
	expect(getPlaygroundSignIn()).toBeNull();
	expect(mock.connect).not.toHaveBeenCalled();
});

it.each(["sign-in-review", "email-review"] as const)(
	"requests a fresh passkey signature for %s and waits before closing",
	async (mode) => {
		let finish!: (value: typeof user) => void;
		mock.signInWithPasskey.mockReturnValue(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		const onClose = vi.fn();
		render(createElement(AccountDemo, { mode, appearance: "light", onClose }));
		expect(mock.signInWithPasskey).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Approve" }));
		await waitFor(() =>
			expect(mock.signInWithPasskey).toHaveBeenCalledExactlyOnceWith({
				signal: expect.any(AbortSignal),
			}),
		);
		expect(onClose).not.toHaveBeenCalled();
		expect(screen.getByRole("status")).toHaveTextContent("Approving…");
		await act(async () => finish(user));
		await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
		expect(mock.connect).not.toHaveBeenCalled();
	},
);

it.each(["sign-in-review", "email-review"] as const)(
	"keeps %s open after a cancelled passkey and signs again on retry",
	async (mode) => {
		mock.signInWithPasskey.mockRejectedValueOnce(
			new DOMException("Passkey cancelled", "NotAllowedError"),
		);
		const onClose = vi.fn();
		render(createElement(AccountDemo, { mode, appearance: "light", onClose }));
		fireEvent.click(screen.getByRole("button", { name: "Approve" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("Passkey cancelled");
		expect(onClose).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Approve" }));
		await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
		expect(mock.signInWithPasskey).toHaveBeenCalledTimes(2);
		expect(mock.connect).not.toHaveBeenCalled();
	},
);

it.each(["sign-in-review", "email-review"] as const)(
	"retains the sample recipient for the direct %s preview",
	async (mode) => {
		render(createElement(AccountDemo, { mode, appearance: "light" }));
		fireEvent.click(screen.getByRole("button", { name: /Permissions.*4 requested/ }));
		await waitFor(() =>
			expect(screen.getByLabelText("Recipient address", { exact: true })).toHaveAttribute(
				"title",
				PLAYGROUND_SEND_RECIPIENT,
			),
		);
		expect(mock.connect).not.toHaveBeenCalled();
		expect(mock.loadWalletDisplay).not.toHaveBeenCalled();
	},
);

it.each(["localnet", "devnet", "testnet"])(
	"opens %s Send funds with an empty editable recipient",
	async (network) => {
		mock.network = network;
		render(createElement(AccountDemo, { mode: "account", appearance: "light" }));
		await screen.findByLabelText("2 SOL", { exact: true });
		fireEvent.click(screen.getByRole("button", { name: /^Send$/ }));
		expect(screen.getByRole("heading", { name: /^Send funds$/ })).toBeVisible();
		const recipient = screen.getByRole("textbox", { name: "Recipient address" });
		expect(recipient).toHaveValue("");
		expect(recipient).not.toHaveAttribute("readonly");
		fireEvent.change(screen.getByLabelText("Amount in SOL"), { target: { value: "0.1" } });
		expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
		fireEvent.change(recipient, { target: { value: PLAYGROUND_SEND_RECIPIENT } });
		expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
		expect(wallet.sendSol).not.toHaveBeenCalled();
	},
);

it("opens Receive without warming a balance and loads it after Done opens management", async () => {
	const getBalance = vi.fn(async () => 2_000_000_000n);
	mock.getWallet.mockResolvedValue({ ...wallet, getBalance });
	render(createElement(AccountDemo, { mode: "receive", appearance: "light" }));
	await screen.findByLabelText("Receiving address", { exact: true });
	await act(async () => {
		window.dispatchEvent(new Event("focus"));
	});
	expect(mock.loadWalletReceiveAddress).toHaveBeenCalledOnce();
	expect(mock.loadWalletDisplay).not.toHaveBeenCalled();
	expect(getBalance).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "Done" }));
	await screen.findByLabelText("2 SOL", { exact: true });
	expect(getBalance).toHaveBeenCalledOnce();
});

it("shows a saved Devnet receiving address without loading a spending wallet", async () => {
	mock.network = "devnet";
	mock.loadWalletReceiveAddress.mockResolvedValue(wallet.address);
	const onClose = vi.fn();
	render(createElement(AccountDemo, { mode: "receive", appearance: "light", onClose }));
	expect(await screen.findByLabelText("Receiving address", { exact: true })).toHaveTextContent(
		wallet.address,
	);
	expect(screen.getByRole("img", { name: "SOL receiving address QR code" })).toHaveAttribute(
		"data-value",
		`solana:${wallet.address}`,
	);
	expect(mock.getWallet).not.toHaveBeenCalled();
	expect(mock.loadWalletDisplay).not.toHaveBeenCalled();
	expect(mock.connect).not.toHaveBeenCalled();
	expect(mock.passkey).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "Done" }));
	expect(onClose).toHaveBeenCalledOnce();
	expect(screen.queryByText("alex@example.test")).toBeNull();
});

it("keeps a failed receiving-address lookup out of the sample wallet", async () => {
	mock.network = "devnet";
	mock.loadWalletReceiveAddress.mockRejectedValue(
		new Error("Your wallet is unavailable on the selected network."),
	);
	render(createElement(AccountDemo, { mode: "receive", appearance: "light" }));
	await screen.findByText("Your wallet is unavailable on the selected network.");
	expect(screen.queryByRole("img", { name: "SOL receiving address QR code" })).toBeNull();
	expect(mock.getWallet).not.toHaveBeenCalled();
});

it.each(["devnet", "localnet"])(
	"sends the ready payment to the incinerator on %s and waits for confirmation",
	async (network) => {
		mock.network = network;
		let confirm!: (signature: string) => void;
		let approve!: () => void;
		const sendSol = vi.fn(
			({ onApproved }: { onApproved?: () => void }) =>
				new Promise<string>((resolve) => {
					confirm = resolve;
					approve = () => onApproved?.();
				}),
		);
		mock.getWallet.mockResolvedValue({ ...wallet, network, sendSol });
		render(createElement(AccountDemo, { mode: "payment-ready", appearance: "light" }));
		await waitFor(() => expect(screen.getByRole("button", { name: "Pay 0.12 SOL" })).toBeEnabled());
		const pay = screen.getByRole("button", { name: "Pay 0.12 SOL" });
		expect(screen.queryByText("alex@example.com")).toBeNull();
		expect(screen.getByText(wallet.address)).toBeVisible();
		expect(sendSol).not.toHaveBeenCalled();
		act(() => {
			fireEvent.click(pay);
			fireEvent.click(pay);
		});
		await waitFor(() =>
			expect(sendSol).toHaveBeenCalledExactlyOnceWith({
				recipient: PLAYGROUND_SEND_RECIPIENT,
				amount: "0.12",
				signal: expect.any(AbortSignal),
				onApproved: expect.any(Function),
			}),
		);
		expect(document.querySelector('[data-vegakey-account-completion="loading"]')).toBeNull();
		expect(screen.getByRole("button", { name: "Approve with passkey…" })).toBeDisabled();
		act(() => approve());
		await waitFor(() =>
			expect(document.querySelector('[data-vegakey-account-completion="loading"]')).toBeVisible(),
		);
		expect(
			document.querySelector("[data-vegakey-world-mark][data-vegakey-spinning]"),
		).toBeVisible();
		expect(screen.queryByText("Success")).toBeNull();
		expect(screen.queryByText(/Payment.*approved|Payment preview complete/)).toBeNull();
		await act(async () => confirm("confirmed-payment-signature"));
		await waitFor(() => expect(screen.getByText("Success")).toBeVisible());
		expect(document.querySelector("[data-vegakey-world-mark][data-vegakey-spinning]")).toBeNull();
		expect(sendSol).toHaveBeenCalledOnce();
	},
);

it("blocks the payment while the selected wallet initializes and exposes its real failure", async () => {
	let reject!: (error: Error) => void;
	mock.getWallet.mockReturnValue(
		new Promise((_resolve, no) => {
			reject = no;
		}),
	);
	render(createElement(AccountDemo, { mode: "payment-ready", appearance: "light" }));
	expect(screen.getByRole("button", { name: "Pay 0.12 SOL" })).toBeDisabled();
	await waitFor(() => expect(reject).toBeTypeOf("function"));
	await act(async () => reject(new Error("RPC unavailable")));
	await screen.findByText("RPC unavailable");
	fireEvent.click(screen.getByRole("button", { name: "Pay 0.12 SOL" }));
	await waitFor(() =>
		expect(
			screen
				.getAllByRole("alert")
				.some((alert) => /wallet.*unavailable/i.test(alert.textContent ?? "")),
		).toBe(true),
	);
	expect(screen.queryByText("Payment preview complete. No funds were sent.")).toBeNull();
	expect(wallet.sendSol).not.toHaveBeenCalled();
});
