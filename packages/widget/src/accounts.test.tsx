import {
	VegakeyAccountPermission,
	VegakeyGrantField,
	VegakeyTokenProgram,
	type VegakeyGrantDetail,
} from "./accounts-permissions";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
	VegakeyAccountClient,
	VegakeyAccountSession,
	VegakeyAccountState,
	VegakeyAgentGrant,
	VegakeyAgentAccessInput,
} from "@vegakey/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrictMode, type ReactNode } from "react";
import { VEGAKEY_RADII } from "@vegakey/design-system";
import { vegakeyPillPath, vegakeySuperellipsePath } from "@vegakey/design-system/react";
import { getVegakeyAccountRounding, type VegakeyAccountButtonStyle } from "./index";
import { VegakeyAccountButton } from "./accounts";
import { PublicKey } from "@solana/web3.js";
import type { EmailAuthAdapter } from "./accounts-email";
import { getControlProperties } from "./react-styles";
import { VegakeyAccountLauncher } from "./components/button/account-launcher";

// Lifecycle tests isolate Skullet measurement: jsdom cannot parse its @scope CSS.
// Actual skeleton measurement and loading visibility are covered in Chromium.
vi.mock("skullet/react", () => ({
	SkulletProvider: ({ children }: { children: ReactNode }) => children,
	Skeleton: ({ children, loading }: { children: ReactNode; loading: boolean }) => (
		<div aria-busy={loading || undefined}>{children}</div>
	),
}));
import { VegakeyAccountSurface } from "./accounts";

const session = (id: string): VegakeyAccountSession => ({
	id,
	expiresAt: 4_000_000_000_000,
	account: {
		id: `account-${id}`,
		address: "11111111111111111111111111111111",
		chain: "solana:devnet",
	},
});
const formattedExpiry = (expiresAt: number) =>
	new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(expiresAt);
const tokenMint = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const tokenAmount = (amount: bigint, decimals = 6) => ({
	amount,
	decimals,
	mint: tokenMint,
	symbol: "USDC",
});

function controlledClient(initial: VegakeyAccountState) {
	let state = initial;
	const listeners = new Set<() => void>();
	const publish = (next: VegakeyAccountState) => {
		state = next;
		for (const listener of listeners) listener();
	};
	const client: VegakeyAccountClient = {
		getState: () => state,
		resetError: vi.fn(),
		restore: vi.fn(async () => state.session),
		subscribe: vi.fn((listener) => {
			if (state.status === "closed") throw new Error("Client closed");
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		}),
		signIn: vi.fn(async () => {
			const next = session("signed-in");
			publish({ status: "signed-in", session: next });
			return next;
		}),
		createAccount: vi.fn(async () => session("new")),
		signOut: vi.fn(async () => publish({ status: "signed-out", session: null })),
		close: () => {
			publish({ status: "closed", session: null });
			listeners.clear();
		},
		listAgentGrants: vi.fn(async () => []),
		grantAgentAccess: vi.fn(),
		revokeAgentAccess: vi.fn(),
	};
	return { client, publish };
}

describe("demo wallet initialization", () => {
	it("closes address-only Receive on Done and hides spending readiness errors while receivable", () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const onClose = vi.fn();
		const address = session("receiving").account.address;
		render(
			<VegakeyAccountSurface
				client={client}
				mode="account"
				demonstrator
				demonstratorPage="receive"
				network="devnet"
				receiveAddress={address}
				devnetWalletError="Your wallet is not ready to send."
				onClose={onClose}
			/>,
		);
		expect(screen.getByRole("img", { name: "SOL receiving address QR code" })).toHaveAttribute(
			"data-value",
			`solana:${address}`,
		);
		expect(screen.queryByRole("alert")).toBeNull();
		expect(screen.queryByText(/unavailable|Connect.*account provider/)).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Done" }));
		expect(onClose).toHaveBeenCalledOnce();
		expect(screen.queryByText("alex@example.test")).toBeNull();
		expect(screen.queryByText("Not signed in")).toBeNull();
		expect(screen.queryByRole("button", { name: /^Send$/ })).toBeNull();
	});

	it("shows a public receiving address without creating a ready wallet or enabling account actions", () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const props = {
			client,
			mode: "account" as const,
			demonstrator: true,
			demonstratorPage: "receive" as const,
			network: "devnet" as const,
			demoWalletLoading: true,
		};
		const view = render(<VegakeyAccountSurface {...props} />);
		expect(screen.queryByRole("img", { name: "SOL receiving address QR code" })).toBeNull();
		const address = session("receiving").account.address;
		view.rerender(<VegakeyAccountSurface {...props} receiveAddress={address} />);
		expect(screen.getByLabelText("Receiving address")).toHaveTextContent(address);
		expect(screen.getByRole("img", { name: "SOL receiving address QR code" })).toHaveAttribute(
			"data-value",
			`solana:${address}`,
		);
		expect(screen.queryByText(/Connect.*account provider/)).toBeNull();
		expect(screen.queryByRole("button", { name: /^Send$/ })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Done" }));
		expect(screen.getByLabelText("Receiving address")).toHaveTextContent(address);
		expect(screen.queryByText("alex@example.test")).toBeNull();
		expect(screen.queryByRole("button", { name: /^Deposit$/ })).toBeNull();
		expect(screen.queryByRole("button", { name: /^Send$/ })).toBeNull();
		expect(client.signIn).not.toHaveBeenCalled();
		expect(client.listAgentGrants).not.toHaveBeenCalled();
	});

	it("prefers a ready wallet's destination over a public receive-address fallback", () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const wallet = {
			address: session("wallet").account.address,
			getBalance: vi.fn(async () => 2_000_000_000n),
			requestAirdrop: vi.fn(async () => "signature"),
			sendSol: vi.fn(async () => "signature"),
		};
		render(
			<VegakeyAccountSurface
				client={client}
				mode="account"
				demonstrator
				demonstratorPage="receive"
				network="devnet"
				devnetWallet={wallet}
				receiveAddress="So11111111111111111111111111111111111111112"
			/>,
		);
		expect(screen.getByLabelText("Receiving address")).toHaveTextContent(wallet.address);
		expect(wallet.getBalance).not.toHaveBeenCalled();
		expect(wallet.sendSol).not.toHaveBeenCalled();
	});

	it("prefers the provider's receiving address over a public receive-address fallback", () => {
		const signedIn = session("provider");
		const { client } = controlledClient({ status: "signed-in", session: signedIn });
		render(
			<VegakeyAccountSurface
				client={client}
				mode="account"
				receiveAddress="So11111111111111111111111111111111111111112"
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: /^Deposit$/ }));
		fireEvent.click(screen.getByRole("button", { name: /Solana Solana Devnet/ }));
		expect(screen.getByLabelText("Receiving address")).toHaveTextContent(signedIn.account.address);
		expect(screen.getByRole("img", { name: "SOL receiving address QR code" })).toHaveAttribute(
			"data-value",
			`solana:${signedIn.account.address}`,
		);
	});

	it("keeps a wallet-shaped pending view with inert controls until its actual adapter arrives", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const onVerifyPasskey = vi.fn(async () => {});
		const clipboard = vi.fn();
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText: clipboard },
		});
		const props = {
			client,
			mode: "account" as const,
			demonstrator: true,
			network: "localnet" as const,
			demoWalletLoading: true,
			onVerifyPasskey,
		};
		const view = render(<VegakeyAccountSurface {...props} />);
		expect(screen.getByLabelText("Loading wallet")).toHaveAttribute("aria-busy", "true");
		expect(screen.getByText("Loading balance…")).toBeVisible();
		expect(screen.queryByText("alex@example.test")).toBeNull();
		expect(screen.queryByText("Not signed in")).toBeNull();
		expect(screen.queryByText("Preview account management")).toBeNull();
		for (const name of ["Copy wallet address", "Verify passkey", "Deposit", "Send"]) {
			const button = screen.getByRole("button", { name });
			expect(button).toBeDisabled();
			fireEvent.click(button);
		}
		expect(onVerifyPasskey).not.toHaveBeenCalled();
		expect(clipboard).not.toHaveBeenCalled();
		expect(client.signIn).not.toHaveBeenCalled();
		expect(client.listAgentGrants).not.toHaveBeenCalled();
		const wallet = {
			address: session("wallet").account.address,
			getBalance: vi.fn(async () => 2_000_000_000n),
			requestAirdrop: vi.fn(),
			sendSol: vi.fn(),
		};
		view.rerender(<VegakeyAccountSurface {...props} localnetWallet={wallet} />);
		expect(screen.queryByLabelText("Loading wallet")).toBeNull();
		expect(await screen.findByText("2 SOL")).toBeVisible();
		expect(screen.getByLabelText(`Wallet address: ${wallet.address}`)).toBeVisible();
		expect(screen.getByRole("button", { name: "Verify passkey" })).toBeEnabled();
		expect(screen.getByText("Not verified")).toBeVisible();
		expect(wallet.sendSol).not.toHaveBeenCalled();
	});

	it("ends pending on matching initialization errors and never overrides provider state", () => {
		const { client, publish } = controlledClient({ status: "signed-out", session: null });
		const props = {
			client,
			mode: "account" as const,
			demonstrator: true,
			network: "testnet" as const,
			demoWalletLoading: true,
		};
		const view = render(<VegakeyAccountSurface {...props} devnetWalletError="Unrelated" />);
		expect(screen.getByLabelText("Loading wallet")).toBeVisible();
		view.rerender(<VegakeyAccountSurface {...props} testnetWalletError="Wallet unavailable" />);
		expect(screen.queryByLabelText("Loading wallet")).toBeNull();
		expect(screen.getByRole("alert")).toHaveTextContent("Wallet unavailable");
		act(() => publish({ status: "signed-in", session: session("provider") }));
		expect(screen.queryByLabelText("Loading wallet")).toBeNull();
		expect(screen.queryByRole("alert")).toBeNull();
		expect(screen.queryByText("Your wallet is unavailable.")).toBeNull();
	});

	it.each(
		(["devnet", "localnet", "testnet"] as const).flatMap((network) =>
			(["account", "receive"] as const).map((page) => ({ network, page })),
		),
	)(
		"replaces $network $page loading with its actual error and recovers when ready",
		async ({ network, page }) => {
			const { client } = controlledClient({ status: "signed-out", session: null });
			const props = {
				client,
				mode: "account" as const,
				demonstrator: true,
				demonstratorPage: page === "receive" ? ("receive" as const) : undefined,
				network,
				demoWalletLoading: true,
			};
			const view = render(<VegakeyAccountSurface {...props} />);
			if (page === "account") expect(screen.getByLabelText("Loading wallet")).toBeVisible();
			const error = "Set up your wallet on the selected network from Sign in or your account page.";
			view.rerender(
				<VegakeyAccountSurface
					{...props}
					devnetWalletError={network === "devnet" ? error : undefined}
					localnetWalletError={network === "localnet" ? error : undefined}
					testnetWalletError={network === "testnet" ? error : undefined}
				/>,
			);
			expect(screen.queryByLabelText("Loading wallet")).toBeNull();
			expect(screen.getByRole("alert")).toHaveTextContent(error);
			expect(
				screen.getByText(
					page === "receive"
						? "Your receiving address is unavailable."
						: "Your wallet is unavailable.",
				),
			).toBeVisible();
			for (const text of ["alex@example.test", "Not signed in", "Preview account management"])
				expect(screen.queryByText(text)).toBeNull();
			expect(screen.queryByText(/Connect.*account provider/)).toBeNull();
			expect(screen.queryByRole("button", { name: /^Deposit$/ })).toBeNull();
			expect(screen.queryByRole("button", { name: /^Send$/ })).toBeNull();
			expect(screen.queryByRole("button", { name: "Copy address" })).toBeNull();
			const wallet = {
				address: session("wallet").account.address,
				getBalance: vi.fn(async () => 2_000_000_000n),
				requestAirdrop: vi.fn(async () => "signature"),
				sendSol: vi.fn(async () => "signature"),
			};
			view.rerender(
				<VegakeyAccountSurface
					{...props}
					demoWalletLoading={false}
					devnetWallet={network === "devnet" ? wallet : undefined}
					localnetWallet={network === "localnet" ? wallet : undefined}
					testnetWallet={network === "testnet" ? wallet : undefined}
				/>,
			);
			expect(screen.queryByRole("alert")).toBeNull();
			expect(screen.queryByText(/is unavailable\./)).toBeNull();
			if (page === "receive") {
				expect(screen.getByLabelText("Receiving address")).toHaveTextContent(wallet.address);
				expect(screen.getByRole("img", { name: "SOL receiving address QR code" })).toHaveAttribute(
					"data-value",
					`solana:${wallet.address}`,
				);
				expect(screen.getByRole("button", { name: "Copy address" })).toBeEnabled();
				expect(wallet.getBalance).not.toHaveBeenCalled();
			} else {
				expect(await screen.findByText("2 SOL")).toBeVisible();
				expect(screen.getByRole("button", { name: /^Deposit$/ })).toBeEnabled();
				expect(screen.getByRole("button", { name: /^Send$/ })).toBeEnabled();
			}
			expect(client.signIn).not.toHaveBeenCalled();
			expect(wallet.sendSol).not.toHaveBeenCalled();
		},
	);

	it.each([
		{
			mode: "account" as const,
			demonstrator: true,
			network: "devnet" as const,
			demoWalletLoading: false,
		},
		{
			mode: "account" as const,
			demonstrator: false,
			network: "devnet" as const,
			demoWalletLoading: true,
		},
		{
			mode: "account" as const,
			demonstrator: true,
			network: "mainnet" as const,
			demoWalletLoading: true,
		},
		{
			mode: "sign-in" as const,
			demonstrator: true,
			network: "devnet" as const,
			demoWalletLoading: true,
		},
	])("retains existing behavior outside explicit pending test wallets: %j", (props) => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		render(<VegakeyAccountSurface {...props} client={client} />);
		expect(screen.queryByLabelText("Loading wallet")).toBeNull();
	});
});

describe("account connection details", () => {
	it("shows provider-confirmed passkey sign-in and removes it on sign-out", () => {
		const { client, publish } = controlledClient({
			status: "signed-in",
			session: session("linked"),
		});
		render(<VegakeyAccountSurface client={client} mode="account" />);
		const connections = screen.getByLabelText("Account connections");
		expect(within(connections).getByText("Available")).toBeVisible();
		expect(within(connections).getByText("Used to sign in")).toBeVisible();
		act(() => publish({ status: "signed-out", session: null }));
		expect(screen.queryByLabelText("Account connections")).toBeNull();
	});

	it("never presents a demo passkey as linked to the separate test wallet", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		render(
			<VegakeyAccountSurface
				client={client}
				mode="account"
				demonstrator
				network="devnet"
				passkeyDeviceName="Saved passkey"
				onPasskeyDemo={async () => "verified"}
				devnetWallet={{
					address: session("wallet").account.address,
					getBalance: async () => 1_000_000_000n,
					requestAirdrop: vi.fn(),
					sendSol: vi.fn(),
				}}
			/>,
		);
		await screen.findByText("1 SOL");
		const connections = screen.getByLabelText("Account connections");
		expect(within(connections).getByLabelText(/^Wallet address:/)).toBeVisible();
		expect(within(connections).getByText("Not linked")).toBeVisible();
		expect(within(connections).queryByText("Used to sign in")).toBeNull();
	});
});

describe("account deposits", () => {
	it("sends to the explicit host recipient and follows controlled recipient changes", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const wallet = {
			address: session("wallet").account.address,
			getBalance: async () => 1_000_000_000n,
			requestAirdrop: vi.fn(),
			sendSol: vi.fn(async () => "confirmed-signature"),
		};
		const props = {
			client,
			mode: "account" as const,
			demonstrator: true,
			network: "devnet" as const,
			devnetWallet: wallet,
		};
		const view = render(<VegakeyAccountSurface {...props} sendRecipient="ExplicitRecipient" />);
		await screen.findByText("1 SOL");
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		const recipient = screen.getByLabelText("Recipient address");
		expect(recipient).toHaveValue("ExplicitRecipient");
		expect(recipient).toHaveAttribute("readonly");
		expect(wallet.sendSol).not.toHaveBeenCalled();
		view.rerender(<VegakeyAccountSurface {...props} sendRecipient="UpdatedRecipient" />);
		expect(recipient).toHaveValue("UpdatedRecipient");
		fireEvent.change(screen.getByLabelText("Amount in SOL"), { target: { value: "0.01" } });
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		await waitFor(() => expect(wallet.sendSol).toHaveBeenCalledOnce());
		expect(wallet.sendSol).toHaveBeenCalledWith({
			recipient: "UpdatedRecipient",
			amount: "0.01",
			signal: expect.any(AbortSignal),
		});
	});

	it("opens a dedicated Send funds page and restores account controls and entered values on cancel", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const wallet = {
			address: session("wallet").account.address,
			getBalance: async () => 1_000_000_000n,
			requestAirdrop: vi.fn(),
			sendSol: vi.fn(async () => "confirmed-signature"),
		};
		const props = {
			client,
			mode: "account" as const,
			demonstrator: true,
			network: "devnet" as const,
			devnetWallet: wallet,
		};
		const view = render(<VegakeyAccountSurface {...props} />);
		await screen.findByText("1 SOL");
		expect(screen.getByRole("heading", { name: "Your account" })).toBeVisible();
		const page = screen.getByRole("region", { name: "Devnet wallet" });
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		expect(screen.getByRole("region", { name: "Devnet wallet" })).toBe(page);
		await waitFor(() => expect(screen.getByRole("heading", { name: "Send funds" })).toBeVisible());
		expect(screen.queryByRole("heading", { name: "Your account" })).toBeNull();
		expect(screen.getByText("Total balance")).not.toBeVisible();
		expect(screen.getByLabelText("Account connections")).not.toBeVisible();
		const recipient = screen.getByRole("textbox", { name: "Recipient address" });
		expect(recipient).toHaveValue("");
		fireEvent.change(screen.getByLabelText("Amount in SOL"), { target: { value: "0.01" } });
		expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
		expect(wallet.sendSol).not.toHaveBeenCalled();
		fireEvent.change(recipient, { target: { value: "ChosenRecipient" } });
		fireEvent.change(screen.getByLabelText("Amount in SOL"), { target: { value: "0.01" } });
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		await waitFor(() =>
			expect(screen.getByRole("heading", { name: "Your account" })).toBeVisible(),
		);
		expect(screen.getByRole("button", { name: "Send" })).toHaveFocus();
		expect(screen.getByRole("region", { name: "Devnet wallet" })).toBe(page);
		expect(screen.getByRole("region", { name: "Account connections" })).toBeVisible();
		view.rerender(<VegakeyAccountSurface {...props} />);
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		expect(recipient).toHaveValue("ChosenRecipient");
		expect(screen.getByLabelText("Amount in SOL")).toHaveValue("0.01");
		await waitFor(() => expect(screen.getByRole("heading", { name: "Send funds" })).toBeVisible());
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		await waitFor(() => expect(wallet.sendSol).toHaveBeenCalledOnce());
		expect(wallet.sendSol).toHaveBeenCalledWith({
			recipient: "ChosenRecipient",
			amount: "0.01",
			signal: expect.any(AbortSignal),
		});
	});

	it("uses the provider wallet for a real Solana Pay QR and copies the full address", async () => {
		const user = userEvent.setup();
		const copy = vi.spyOn(navigator.clipboard, "writeText");
		const { client } = controlledClient({ status: "signed-in", session: session("deposit") });
		render(<VegakeyAccountSurface client={client} mode="account" network="mainnet" />);
		await user.click(screen.getByRole("button", { name: "Deposit" }));
		await user.click(screen.getByRole("button", { name: /^Solana/ }));
		const qr = screen.getByRole("img", { name: "SOL receiving address QR code" });
		expect(qr.tagName.toLowerCase()).toBe("svg");
		expect(qr.querySelectorAll("path, rect").length).toBeGreaterThan(3);
		expect(qr).toHaveAttribute("data-value", `solana:${session("deposit").account.address}`);
		expect(screen.getByText("Solana Devnet", { selector: "td" })).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Copy address" }));
		expect(copy).toHaveBeenCalledWith(session("deposit").account.address);
		copy.mockRejectedValueOnce(new Error("Clipboard blocked"));
		await user.click(screen.getByRole("button", { name: "Copy address" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("copy it manually");
		await user.click(screen.getByRole("button", { name: "Back to deposit" }));
		expect(screen.queryByRole("img", { name: /receiving address/ })).not.toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Skip for now" }));
		expect(screen.getByRole("button", { name: "Deposit" })).toHaveFocus();
	});

	it("removes the deposit destination when its provider session changes or signs out", async () => {
		const { client, publish } = controlledClient({ status: "signed-in", session: session("a") });
		render(<VegakeyAccountSurface client={client} mode="account" />);
		fireEvent.click(screen.getByRole("button", { name: "Deposit" }));
		fireEvent.click(screen.getByRole("button", { name: /^Solana/ }));
		expect(screen.getByRole("img", { name: /receiving address/ })).toBeInTheDocument();
		act(() => publish({ status: "signed-in", session: session("b") }));
		expect(screen.queryByRole("img", { name: /receiving address/ })).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Deposit" }));
		fireEvent.click(screen.getByRole("button", { name: /^Solana/ }));
		act(() => publish({ status: "signed-out", session: null }));
		expect(screen.queryByRole("button", { name: "Copy address" })).not.toBeInTheDocument();
		expect(screen.queryByRole("img", { name: /receiving address/ })).not.toBeInTheDocument();
	});

	it("keeps the demonstrator destination empty even when a real client is supplied", () => {
		const { client } = controlledClient({ status: "signed-in", session: session("real") });
		render(<VegakeyAccountSurface client={client} mode="account" demonstrator />);
		fireEvent.click(screen.getByRole("button", { name: "Deposit" }));
		fireEvent.click(screen.getByRole("button", { name: /^Solana/ }));
		expect(
			screen.getByText("Connect an account provider to show your receiving address."),
		).toBeInTheDocument();
		expect(screen.queryByRole("img", { name: /receiving address/ })).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Copy address" })).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Done" }));
		expect(screen.getByRole("button", { name: "Deposit" })).toHaveFocus();
	});
});

describe("local passkey approval callback", () => {
	it("waits for local passkey approval and keeps a failed approval open", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const approve = vi.fn(async () => {
			throw new Error("Passkey approval cancelled");
		});
		render(
			<VegakeyAccountSurface
				signInRequestKind="grant"
				client={client}
				demonstrator
				onPasskeyDemo={async () => "verified"}
				onApproveDemoSignIn={approve}
				requestedPermissions={[VegakeyAccountPermission.WalletAddress]}
			/>,
		);
		await userEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		await userEvent.click(await screen.findByRole("button", { name: "Approve" }));
		await screen.findByText("Passkey approval cancelled");
		expect(screen.getByRole("heading", { name: "Authorize this app" })).toBeInTheDocument();
		expect(approve).toHaveBeenCalledTimes(1);
		expect(client.signIn).not.toHaveBeenCalled();
	});
});

const roundingCases = (["xs", "sm", "md", "lg"] as const).flatMap((size, index) =>
	(
		[
			["none", 0],
			["sm", 8],
			["md", 16],
			["lg", 16],
			["xl", [12, 16, 20, 28][index]!],
			["pill", Number.parseFloat(VEGAKEY_RADII.pill)],
		] as const
	).map(([radius, expected]) => ({ size, radius, expected })),
);

describe("shared account rounding", () => {
	it("shares fixed Allo typography between the launcher and account surface", () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const buttonStyle: VegakeyAccountButtonStyle = {
			radius: "md",
			size: "md",
		};
		const { container } = render(
			<>
				<VegakeyAccountButton
					label="Open account"
					appearance={{ ...buttonStyle, variant: "solid", fontWeight: 700 }}
				/>
				<VegakeyAccountLauncher
					label="Open account directly"
					appearance={{ ...buttonStyle, variant: "solid", fontWeight: 400 }}
				/>
				<VegakeyAccountSurface client={client} buttonStyle={buttonStyle} />
			</>,
		);
		const launcher = screen.getByRole("button", { name: "Open account" });
		const host = container.querySelector<HTMLElement>("[data-vegakey-account-surface]")!;
		expect(launcher.style.fontVariationSettings).toBe('"ROND" 50');
		expect(host.style.fontVariationSettings).toBe('"ROND" 50');
		const account = screen.getByRole("button", { name: "Open account directly" });
		expect(account.style.fontVariationSettings).toBe('"ROND" 50');
		expect(account.style.fontWeight).toBe("400");
		expect(launcher.style.fontWeight).toBe("700");
		expect(host.style.fontWeight).toBe("");
	});

	it("preserves caller font weight overrides on the launcher", () => {
		render(
			<VegakeyAccountButton
				label="Open account"
				appearance={{ radius: "md", size: "md", variant: "solid", fontWeight: 700 }}
				style={{ fontWeight: 400 }}
			/>,
		);
		const launcher = screen.getByRole("button", { name: "Open account" });
		expect(launcher.style.fontVariationSettings).toBe('"ROND" 50');
		expect(launcher.style.fontWeight).toBe("400");
	});

	it("defaults every account radius variable to the medium launcher tier", () => {
		expect(getVegakeyAccountRounding()).toEqual({
			radius: 16,
			shape: "continuous",
			shellRadius: 16,
			style: {
				borderRadius: 16,
				fontVariationSettings: '"ROND" 50',
				cornerShape: "superellipse(2.321928)",
				"--vegakey-account-radius": "16px",
				"--vegakey-account-control-corner-shape": "superellipse(2.321928)",
				"--vegakey-account-inner-radius": "8px",
				"--vegakey-interactive-radius": "16px",
				"--vegakey-field-radius": "16px",
			},
		});
	});

	it.each(roundingCases)(
		"shares $radius/$size rounding between the launcher, account host and measured controls",
		({ radius, size, expected }) => {
			const buttonStyle: VegakeyAccountButtonStyle = { radius, size };
			const rounding = getVegakeyAccountRounding(buttonStyle);
			expect(rounding.radius).toBe(expected);
			for (const property of [
				"--vegakey-account-radius",
				"--vegakey-interactive-radius",
				"--vegakey-field-radius",
			]) {
				expect(rounding.style[property]).toBe(`${expected}px`);
			}
			expect(
				Number.parseFloat(String(rounding.style["--vegakey-account-inner-radius"])),
			).toBeLessThanOrEqual(expected);
			const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(160);
			const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(48);
			try {
				const { client } = controlledClient({ status: "signed-out", session: null });
				const auth: EmailAuthAdapter = {
					start: vi.fn(async () => ({ next: "password" as const })),
					verify: vi.fn(async () => {}),
					password: vi.fn(async () => {}),
					getSessionSnapshot: () => null,
					getSession: vi.fn(async () => null),
				};
				const { container } = render(
					<>
						<VegakeyAccountButton
							label="Open account"
							appearance={{ ...buttonStyle, variant: "solid" }}
						/>
						<VegakeyAccountSurface
							client={client}
							buttonStyle={buttonStyle}
							emailAuth={auth}
							onClose={() => {}}
						/>
					</>,
				);
				const launcher = screen.getByRole("button", { name: "Open account" });
				expect(launcher.style.getPropertyValue("--vegakey-interactive-radius")).toBe(
					`${expected}px`,
				);
				if (radius === "pill") {
					expect(launcher).toHaveAttribute("data-vegakey-corner", "round");
					expect(rounding.shellRadius).toBe(32);
				} else {
					expect(launcher).not.toHaveAttribute("data-vegakey-corner", "round");
				}
				const host = container.querySelector<HTMLElement>("[data-vegakey-account-surface]")!;
				expect(host.style.getPropertyValue("--vegakey-account-radius")).toBe(`${expected}px`);
				const paths = host.querySelectorAll("[data-vegakey-control-surface-path]");
				expect(paths).toHaveLength(4); // Close, email field, email action and passkey action.
				for (const path of paths) {
					expect(path).toHaveAttribute(
						"d",
						radius === "pill"
							? vegakeyPillPath(160, 48)
							: vegakeySuperellipsePath({
									width: 160,
									height: 48,
									radius: expected,
									exponent: 5,
									smoothing: 1,
								}),
					);
				}
			} finally {
				width.mockRestore();
				height.mockRestore();
			}
		},
	);

	it("uses account launcher pill and token properties", () => {
		const base = { size: "md", variant: "solid", label: "Open", iconOnly: false } as const;
		expect(getControlProperties({ ...base, radius: "pill" })["--vegakey-interactive-radius"]).toBe(
			VEGAKEY_RADII.pill,
		);
		expect(getControlProperties({ ...base, radius: "lg" })["--vegakey-interactive-radius"]).toBe(
			"var(--vegakey-radius-md)",
		);
		expect(getControlProperties({ ...base, radius: "xl" })["--vegakey-interactive-radius"]).toBe(
			"20px",
		);
	});

	it("keeps verification cells at 16px and the chosen radius for password entry", async () => {
		const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(160);
		const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(48);
		try {
			const { client } = controlledClient({ status: "signed-out", session: null });
			const auth: EmailAuthAdapter = {
				start: vi.fn(async () => ({ next: "verification" as const })),
				verify: vi.fn(async () => {}),
				password: vi.fn(async () => {}),
				getSessionSnapshot: () => null,
				getSession: vi.fn(async () => null),
			};
			const { container } = render(
				<VegakeyAccountSurface
					client={client}
					buttonStyle={{ radius: "xl", size: "lg" }}
					emailAuth={auth}
				/>,
			);
			const expectedPath = vegakeySuperellipsePath({
				width: 160,
				height: 48,
				radius: 24,
				exponent: 5,
				smoothing: 1,
			});
			fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
				target: { value: "person@example.test" },
			});
			fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
			const otp = await screen.findByRole("group", { name: "Verification code" });
			const cells = otp.querySelectorAll("[data-vegakey-control-surface-path]");
			expect(cells).toHaveLength(6);
			const cellPath = vegakeySuperellipsePath({
				width: 160,
				height: 48,
				radius: 16,
				exponent: 5,
				smoothing: 1,
			});
			for (const path of cells) expect(path).toHaveAttribute("d", cellPath);
			fireEvent.change(screen.getByLabelText("Digit 1"), { target: { value: "123456" } });
			await screen.findByLabelText("Password");
			for (const path of container.querySelectorAll("[data-vegakey-control-surface-path]")) {
				expect(path).toHaveAttribute("d", expectedPath);
			}
		} finally {
			width.mockRestore();
			height.mockRestore();
		}
	});
});

describe("shared account surface lifecycle", () => {
	it("keeps loaded account content visible while an account action is pending", async () => {
		const { client } = controlledClient({ status: "signed-in", session: session("a") });
		let finish!: () => void;
		vi.mocked(client.listAgentGrants).mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = () => resolve([]);
				}),
		);
		const view = render(<VegakeyAccountSurface client={client} mode="account" />);
		fireEvent.click(screen.getByRole("button", { name: "Load agent access" }));
		expect(screen.getByRole("button", { name: "Load agent access" })).toBeDisabled();
		expect(screen.getByText("Session")).toBeVisible();
		expect(view.container.querySelector('[aria-busy="true"]')).toBeNull();
		await act(async () => finish());
		expect(screen.getByText("No agent access grants.")).toBeVisible();
	});

	it("renders an already closed client and remains stable when a mounted client closes", () => {
		const first = controlledClient({ status: "signed-out", session: null });
		const { rerender } = render(<VegakeyAccountSurface client={first.client} />);
		act(() => first.client.close());
		expect(screen.getByRole("button", { name: "Continue with passkey" })).toBeDisabled();
		rerender(<VegakeyAccountSurface client={first.client} appearance="dark" />);
		const closed = controlledClient({ status: "closed", session: null });
		rerender(<VegakeyAccountSurface client={closed.client} />);
		expect(closed.client.subscribe).not.toHaveBeenCalled();
		expect(screen.queryByRole("button", { name: "Create a new account" })).toBeNull();
	});

	it("does not carry an empty or populated grant result across external sessions", async () => {
		const a = session("a");
		const b = session("b");
		const { client, publish } = controlledClient({ status: "signed-in", session: a });
		const grant: VegakeyAgentGrant = {
			id: "grant-a",
			agentId: "Agent A",
			accountId: a.account.id,
			sessionId: a.id,
			scopes: ["account:read"],
			createdAt: 1_000_000,
			expiresAt: 3_000_000_000_000,
		};
		vi.mocked(client.listAgentGrants).mockResolvedValueOnce([grant]).mockResolvedValueOnce([]);
		render(<VegakeyAccountSurface client={client} mode="account" />);
		fireEvent.click(screen.getByRole("button", { name: "Load agent access" }));
		await screen.findByText("Agent A");
		act(() => publish({ status: "signed-in", session: b }));
		expect(screen.queryByText("Agent A")).not.toBeInTheDocument();
		expect(screen.queryByText("No agent access grants.")).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Load agent access" }));
		await screen.findByText("No agent access grants.");
		act(() => publish({ status: "signed-in", session: a }));
		expect(screen.queryByText("No agent access grants.")).not.toBeInTheDocument();
	});

	it("shows malformed agent expiry without throwing and prevents approval", () => {
		const { client } = controlledClient({ status: "signed-in", session: session("a") });
		render(
			<VegakeyAccountSurface
				client={client}
				mode="agent-access"
				agentAccess={{ agentId: "agent", scopes: ["account:read"], expiresAt: Number.NaN }}
			/>,
		);
		expect(
			within(screen.getByRole("region", { name: "Permissions" })).getByText("Invalid expiry"),
		).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
	});

	it("keeps demonstrator actions from invoking a supplied real client", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const { rerender } = render(<VegakeyAccountSurface client={client} demonstrator />);
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		expect(client.signIn).not.toHaveBeenCalled();
		await waitFor(() =>
			expect(screen.getByRole("status")).toHaveTextContent("has not created a credential"),
		);
		rerender(<VegakeyAccountSurface client={client} mode="agent-access" demonstrator />);
		fireEvent.click(screen.getByRole("button", { name: "Preview approval" }));
		expect(client.grantAgentAccess).not.toHaveBeenCalled();
	});
	it("runs native demo ceremonies without issuing a provider session", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const onPasskeyDemo = vi
			.fn<(signal: AbortSignal) => Promise<"created" | "verified">>()
			.mockResolvedValueOnce("created")
			.mockResolvedValueOnce("verified");
		render(<VegakeyAccountSurface client={client} demonstrator onPasskeyDemo={onPasskeyDemo} />);
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		await screen.findByText("Passkey created.");
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		await screen.findByText("Passkey verified.");
		expect(onPasskeyDemo).toHaveBeenCalledTimes(2);
		expect(client.signIn).not.toHaveBeenCalled();
		expect(client.createAccount).not.toHaveBeenCalled();
		expect(client.getState()).toEqual({ status: "signed-out", session: null });
	});
	it("keeps demo failures retryable and aborts the ceremony on unmount", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		let finish!: (value: "verified") => void;
		const onPasskeyDemo = vi
			.fn<(signal: AbortSignal) => Promise<"created" | "verified">>()
			.mockRejectedValueOnce(new Error("Passkey request cancelled. Try again."))
			.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						finish = resolve;
					}),
			);
		const { unmount } = render(
			<VegakeyAccountSurface client={client} demonstrator onPasskeyDemo={onPasskeyDemo} />,
		);
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		await screen.findByText("Passkey request cancelled. Try again.");
		const retry = screen.getByRole("button", { name: "Continue with passkey" });
		expect(retry).toBeEnabled();
		fireEvent.click(retry);
		const signal = onPasskeyDemo.mock.calls[1]![0];
		expect(signal.aborted).toBe(false);
		unmount();
		expect(signal.aborted).toBe(true);
		await act(async () => finish("verified"));
		expect(client.signIn).not.toHaveBeenCalled();
	});
	it("ignores the demo callback outside demonstrator mode", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const onPasskeyDemo = vi.fn(async () => "verified" as const);
		render(<VegakeyAccountSurface client={client} onPasskeyDemo={onPasskeyDemo} />);
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		await screen.findByText("Signed in.");
		expect(client.signIn).toHaveBeenCalledOnce();
		expect(onPasskeyDemo).not.toHaveBeenCalled();
	});
	it("denies without authenticating or issuing authorization", async () => {
		const { client } = controlledClient({ status: "signed-in", session: session("a") });
		const onDeny = vi.fn();
		render(
			<VegakeyAccountSurface
				client={client}
				mode="agent-access"
				agentAccess={{
					agentId: "Research agent",
					scopes: ["account:read"],
					expiresAt: 4_000_000_000_000,
				}}
				onDeny={onDeny}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Deny" }));
		expect(onDeny).toHaveBeenCalledOnce();
		expect(client.grantAgentAccess).not.toHaveBeenCalled();
		expect(client.signIn).not.toHaveBeenCalled();
		expect(screen.getByRole("status")).toHaveTextContent("Access request denied.");
	});

	it("shows the actual requested scopes and rejects an expired approval", async () => {
		const { client } = controlledClient({ status: "signed-in", session: session("a") });
		render(
			<VegakeyAccountSurface
				client={client}
				mode="agent-access"
				agentAccess={{
					agentId: "Signing agent",
					scopes: ["transactions:sign", "transactions:send"],
					expiresAt: 1,
				}}
			/>,
		);
		expect(screen.getByLabelText("Requested access")).toBeVisible();
		expect(screen.getByText("Sign transactions on your behalf")).toBeInTheDocument();
		expect(screen.getByText("Submit transactions on your behalf")).toBeInTheDocument();
		expect(screen.queryByText("View your account and balance")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
	});
});

describe("account request details", () => {
	it.each(["Escape", "outside pointer"] as const)(
		"dismisses permissions with %s without closing the account surface",
		async (dismissal) => {
			const { client } = controlledClient({ status: "signed-in", session: session("permissions") });
			const onClose = vi.fn();
			render(
				<>
					<button type="button">Outside account</button>
					<VegakeyAccountSurface
						client={client}
						onClose={onClose}
						requestedPermissions={[VegakeyAccountPermission.UserId]}
						grantDetails={[
							{ field: VegakeyGrantField.SpendingLimit, value: 1_000_000_000n },
							{ field: VegakeyGrantField.Transactions, value: 10n },
							{ field: VegakeyGrantField.Expires, value: 2_000_000_000_000_000_000n },
						]}
					/>
				</>,
			);
			const trigger = screen.getByRole("button", { name: /^Permissions/ });
			await userEvent.click(trigger);
			const popup = await screen.findByRole("dialog", { name: "Requested permissions" });
			expect(within(popup).getAllByRole("term")).toHaveLength(4);
			expect(within(popup).getByText("Identify your account")).toBeVisible();
			expect(popup).not.toHaveAttribute("aria-modal", "true");
			if (dismissal === "Escape") {
				fireEvent.keyDown(popup, { key: "Escape", code: "Escape" });
			} else {
				const outside = screen.getByRole("button", { name: "Outside account" });
				fireEvent.pointerDown(outside, { pointerType: "mouse", button: 0 });
				fireEvent.mouseDown(outside, { button: 0 });
				fireEvent.click(outside);
			}
			await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "false"));
			await waitFor(() =>
				expect(
					screen.queryByRole("dialog", { name: "Requested permissions" }),
				).not.toBeInTheDocument(),
			);
			expect(onClose).not.toHaveBeenCalled();
			expect(screen.getByRole("button", { name: "Approve" })).toBeInTheDocument();
			expect(client.signIn).not.toHaveBeenCalled();
		},
	);

	it.each([
		["https://login.eu.example.com", undefined, "example.com"],
		["https://login.eu.example.com", false, "example.com"],
		["https://login.eu.example.com", true, "login.eu.example.com"],
		["https://login.shop.example.co.uk", undefined, "example.co.uk"],
		["https://login.alice.github.io", undefined, "alice.github.io"],
		["https://alice.github.io", undefined, "alice.github.io"],
		["https://playground.vegakey.localhost", undefined, "vegakey.localhost"],
		["https://shop.localhost", undefined, "shop.localhost"],
		["http://localhost:3000", undefined, "localhost:3000"],
		["http://127.0.0.1:3000", undefined, "127.0.0.1:3000"],
		["http://[::1]:3000", undefined, "[::1]:3000"],
		["https://login.eu.example.com:8443", undefined, "example.com:8443"],
		["https://login.eu.example.com:8443", true, "login.eu.example.com:8443"],
	] as const)(
		"formats %s with showSubdomains=%s as %s and retains the full host on hover",
		(origin, showSubdomains, host) => {
			const { client } = controlledClient({ status: "signed-out", session: null });
			const { container } = render(
				<VegakeyAccountSurface
					client={client}
					requestingOrigin={origin}
					security={showSubdomains === undefined ? undefined : { showSubdomains }}
				/>,
			);
			const badge = container.querySelector("[data-vegakey-requesting-website]");
			expect(badge).toHaveTextContent(host);
			expect(badge).toHaveAttribute("title", new URL(origin).host);
			expect(badge?.textContent).toBe(host);
		},
	);

	it("expands the shortened website on press and resets when its display policy or origin changes", () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const props = { client, requestingOrigin: "https://login.eu.example.com" };
		const { container, rerender } = render(<VegakeyAccountSurface {...props} />);
		const badge = () => container.querySelector("[data-vegakey-requesting-website]")!;
		const activeName = () => badge().querySelector("[data-vegakey-website-name]")!;
		expect(badge()).toHaveAttribute("aria-expanded", "false");
		fireEvent.click(badge());
		expect(activeName().textContent).toBe("login.eu.example.com");
		expect(badge()).toHaveAttribute("aria-expanded", "true");
		fireEvent.click(badge());
		expect(activeName().textContent).toBe("example.com");
		fireEvent.click(badge());
		rerender(<VegakeyAccountSurface {...props} security={{ showSubdomains: true }} />);
		expect(badge().tagName).toBe("SPAN");
		expect(activeName().textContent).toBe("login.eu.example.com");
		expect(badge()).not.toHaveAttribute("aria-expanded");
		rerender(<VegakeyAccountSurface {...props} security={{ showSubdomains: false }} />);
		expect(activeName().textContent).toBe("example.com");
		expect(badge()).toHaveAttribute("aria-expanded", "false");
		fireEvent.click(badge());
		rerender(<VegakeyAccountSurface {...props} requestingOrigin="https://auth.bob.github.io" />);
		expect(activeName().textContent).toBe("bob.github.io");
		expect(badge()).toHaveAttribute("aria-expanded", "false");
		expect(client.signIn).not.toHaveBeenCalled();
	});

	it("updates the website display and tooltip when its security setting or origin changes", () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const props = { client, requestingOrigin: "https://login.eu.example.com" };
		const { container, rerender } = render(<VegakeyAccountSurface {...props} />);
		const badge = () => container.querySelector("[data-vegakey-requesting-website]");
		expect(badge()).toHaveTextContent("example.com");
		expect(badge()).toHaveAttribute("title", "login.eu.example.com");

		rerender(<VegakeyAccountSurface {...props} security={{ showSubdomains: true }} />);
		expect(badge()).toHaveTextContent("login.eu.example.com");
		expect(badge()).toHaveAttribute("title", "login.eu.example.com");

		rerender(<VegakeyAccountSurface {...props} security={{ showSubdomains: false }} />);
		expect(badge()?.textContent).toBe("example.com");
		expect(badge()).toHaveAttribute("title", "login.eu.example.com");
		expect(badge()).toHaveAttribute("title", "login.eu.example.com");

		rerender(<VegakeyAccountSurface {...props} requestingOrigin="https://auth.bob.github.io" />);
		expect(badge()?.textContent).toBe("bob.github.io");
		expect(badge()).toHaveAttribute("title", "auth.bob.github.io");
	});

	it.each([
		["https://user:secret@shop.example:8443/private?token=secret#fragment", "shop.example:8443"],
		["http://localhost:3000/account?next=/private", "localhost:3000"],
	])("shows only the requesting host from %s without linking it", (origin, host) => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		render(<VegakeyAccountSurface client={client} requestingOrigin={origin} />);
		const badge = screen.getByTitle(host);
		expect(badge).toHaveTextContent(host);
		expect(badge).toHaveAttribute("data-vegakey-requesting-website", "");
		expect(badge).not.toHaveAttribute("href");
		expect(badge.closest("a")).toBeNull();
		expect(badge).not.toHaveTextContent("secret");
	});

	it.each([
		"javascript:alert(1)",
		"data:text/html,hello",
		"blob:https://shop.example/identifier",
		"file:///private/account",
		"https://",
		"//shop.example",
		"not a URL",
	])("does not show an unsafe or opaque requesting website: %s", (origin) => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const { container } = render(
			<VegakeyAccountSurface client={client} requestingOrigin={origin} />,
		);
		expect(container.querySelector("[data-vegakey-requesting-website]")).toBeNull();
	});

	it("shows canonical sign-in details and keeps sign-in separate from authorization", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		render(
			<VegakeyAccountSurface
				client={client}
				requestingAppName="Northline"
				requestingOrigin="https://northline.example"
				signInExpiresAt={1}
				requestedPermissions={[VegakeyAccountPermission.UserId, VegakeyAccountPermission.Email]}
			/>,
		);
		expect(screen.getByRole("heading", { name: "Sign in to Northline" })).toBeInTheDocument();
		expect(screen.getByRole("heading", { name: "Log in" })).toBeInTheDocument();
		expect(screen.getByText("Review the requested access before signing in.")).toBeInTheDocument();
		expect(screen.getByRole("region", { name: "Permissions" })).toBeInTheDocument();
		expect(screen.getByText("Identify your account")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
		expect(client.signIn).not.toHaveBeenCalled();
		expect(screen.queryByRole("button", { name: /^Permissions/ })).not.toBeInTheDocument();
		const permissionsHeading = screen.getByRole("heading", { name: "Permissions", level: 3 });
		const info = screen.getByRole("button", { name: "About permissions" });
		expect(permissionsHeading.parentElement).toContainElement(info);
		const explanation = "This app gets only the access shown, until it expires.";
		expect(screen.queryByText(explanation)).not.toBeInTheDocument();
		await userEvent.click(info);
		const about = await screen.findByRole("dialog", { name: "About permissions" });
		expect(within(about).getByText(explanation)).toBeVisible();
		expect(client.signIn).not.toHaveBeenCalled();
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(about).not.toBeInTheDocument());
		expect(info).toHaveFocus();
		expect(client.signIn).not.toHaveBeenCalled();
		const permissions = screen.getByLabelText("Requested access");
		expect(permissions.querySelector("[data-vegakey-network]")).toBeNull();
		expect(within(permissions).queryByText(/Solana/)).not.toBeInTheDocument();
		expect(permissions.tagName).toBe("DL");
		expect(within(permissions).getAllByRole("term")).toHaveLength(2);
		expect(within(permissions).getAllByRole("definition")).toHaveLength(2);
		expect(permissions).toHaveTextContent("Identify your account");
		expect(permissions).toHaveTextContent("User ID");
		expect(permissions).toHaveTextContent("Read your email");
		expect(screen.queryByText("Sign transactions on your behalf")).not.toBeInTheDocument();
		expect(
			screen.queryByText(/Signing in does not allow this app to sign transactions or spend funds/),
		).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		await screen.findByRole("status");
		expect(screen.getByRole("status")).toHaveTextContent("Success");
		expect(client.signIn).toHaveBeenCalledOnce();
		expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
		expect(client.grantAgentAccess).not.toHaveBeenCalled();
	});

	it("does not infer permissions from an app identity or website", () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		render(
			<VegakeyAccountSurface
				client={client}
				requestingAppName="Northline"
				requestingOrigin="https://northline.example?scope=transactions:sign"
			/>,
		);
		expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
		expect(screen.queryByRole("region", { name: "Permissions" })).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /^Permissions/ })).not.toBeInTheDocument();
		expect(screen.queryByText("Sign transactions on your behalf")).not.toBeInTheDocument();
	});

	it("preserves agent scopes and expiry through approval, independently of sign-in display details", async () => {
		const { client } = controlledClient({ status: "signed-in", session: session("a") });
		const request: VegakeyAgentAccessInput = {
			agentId: "Settlement agent",
			scopes: ["transactions:send", "account:read"],
			expiresAt: 4_000_000_000_000,
		};
		render(
			<VegakeyAccountSurface
				client={client}
				mode="agent-access"
				requestingAppName="Northline"
				requestingOrigin="https://northline.example/private"
				requestedPermissions={[VegakeyAccountPermission.Email]}
				signInExpiresAt={Number.NaN}
				agentAccess={request}
			/>,
		);
		expect(screen.getByRole("heading", { name: "Northline requests access" })).toBeInTheDocument();
		expect(screen.getByText("Review access for Settlement agent.")).toBeInTheDocument();
		expect(screen.getByLabelText("Requested access")).toBeVisible();
		const rows = within(screen.getByLabelText("Requested access"))
			.getAllByRole("term")
			.map((term) => term.parentElement!);
		expect(rows).toHaveLength(2);
		expect(rows[0]).toHaveTextContent("Submit transactions on your behalf");
		expect(rows[0]).toHaveTextContent(
			"Ask your account provider to submit transactions from your account.",
		);
		expect(rows[1]).toHaveTextContent("View your account and balance");
		expect(screen.queryByText("account:read")).not.toBeInTheDocument();
		expect(screen.queryByText("transactions:send")).not.toBeInTheDocument();
		expect(screen.queryByText("Read your email")).not.toBeInTheDocument();
		expect(screen.queryByText("Sign transactions on your behalf")).not.toBeInTheDocument();
		expect(
			within(screen.getByRole("region", { name: "Permissions" })).getByText(
				new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
					request.expiresAt,
				),
			),
		).toBeInTheDocument();
		expect(screen.getByTitle("northline.example")).toHaveTextContent("northline.example");
		fireEvent.click(screen.getByRole("button", { name: "Approve" }));
		await waitFor(() => expect(client.grantAgentAccess).toHaveBeenCalledOnce());
		expect(vi.mocked(client.grantAgentAccess).mock.calls[0]?.[0]).toBe(request);
		expect(client.signIn).not.toHaveBeenCalled();
	});

	it("does not manufacture scopes or expiry for an agent preview without a request", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		render(<VegakeyAccountSurface client={client} mode="agent-access" demonstrator />);
		const summary = screen.getByRole("region", { name: "Permissions" });
		expect(within(summary).getByText("No access request supplied")).toBeInTheDocument();
		expect(screen.getByText("Not supplied")).toBeInTheDocument();
		expect(screen.queryByText("View your account and balance")).not.toBeInTheDocument();
	});
});

describe("sign-in expiry display", () => {
	const cookieUser = { id: "expiry-account", email: "expiry@example.test", name: "Expiry account" };
	const emailAuth: EmailAuthAdapter = {
		start: vi.fn(),
		verify: vi.fn(),
		password: vi.fn(),
		getSessionSnapshot: () => null,
		getSession: vi.fn(async () => cookieUser),
	};
	const requestedPermissions = [VegakeyAccountPermission.UserId];

	it("uses a fixed one-week deadline when omitted and accepts an explicit override", () => {
		const now = Date.UTC(2026, 11, 9, 20, 24);
		const clock = vi.spyOn(Date, "now").mockReturnValue(now);
		try {
			const { client } = controlledClient({ status: "signed-out", session: null });
			const props = { client, emailAuth, requestedPermissions };
			const view = render(<VegakeyAccountSurface {...props} />);
			const expiry = formattedExpiry(now + 7 * 24 * 60 * 60 * 1000);
			expect(screen.getByRole("region", { name: "Permissions" })).toHaveTextContent(expiry);
			expect(screen.queryByText("Not supplied")).toBeNull();
			clock.mockReturnValue(now + 24 * 60 * 60 * 1000);
			view.rerender(<VegakeyAccountSurface {...props} appearance="dark" />);
			expect(screen.getByRole("region", { name: "Permissions" })).toHaveTextContent(expiry);
			const explicitExpiry = now + 2 * 24 * 60 * 60 * 1000;
			view.rerender(<VegakeyAccountSurface {...props} signInExpiresAt={explicitExpiry} />);
			expect(screen.getByRole("region", { name: "Permissions" })).toHaveTextContent(
				formattedExpiry(explicitExpiry),
			);
			expect(client.getState().session).toBeNull();
			expect(client.signIn).not.toHaveBeenCalled();
		} finally {
			clock.mockRestore();
		}
	});

	it.each(["signed-out", "signed-in"] as const)(
		"shows grant expiry only as a requested permission while %s",
		async (status) => {
			const user = userEvent.setup();
			const providerSession = status === "signed-in" ? session("grant-review") : null;
			const { client } = controlledClient({ status, session: providerSession });
			render(
				<VegakeyAccountSurface
					client={client}
					emailAuth={emailAuth}
					signInRequestKind="grant"
					signInExpiresAt={3_000_000_000_000}
					requestedPermissions={requestedPermissions}
					grantDetails={[
						{ field: VegakeyGrantField.SpendingLimit, value: 1_000_000_000n },
						{ field: VegakeyGrantField.Transactions, value: 10n },
						{ field: VegakeyGrantField.Expires, value: 2_000_000_000_000_000_000n },
					]}
				/>,
			);
			await screen.findByRole("heading", { name: "Authorize this app" });
			await user.click(screen.getByRole("button", { name: "Permissions (4 requested)" }));
			const popup = await screen.findByRole("dialog", { name: "Requested permissions" });
			expect(within(popup).getAllByRole("term")).toHaveLength(4);
			expect(within(popup).getByText("Expires")).toBeVisible();
			expect(within(popup).getAllByText(formattedExpiry(2_000_000_000_000))).toHaveLength(1);
			expect(within(popup).queryByText("Sign-in expires")).not.toBeInTheDocument();
			expect(within(popup).queryByText("Access expires")).not.toBeInTheDocument();
			expect(within(popup).queryByText(formattedExpiry(3_000_000_000_000))).not.toBeInTheDocument();
			expect(within(popup).queryByText(formattedExpiry(4_000_000_000_000))).not.toBeInTheDocument();
		},
	);

	it.each([
		["provided", 4_000_000_000_000],
		["past", 1],
		["epoch", 0],
	] as const)(
		"shows the actual %s timestamp without changing account state",
		async (_, expiresAt) => {
			const { client } = controlledClient({ status: "signed-out", session: null });
			render(
				<VegakeyAccountSurface
					client={client}
					emailAuth={emailAuth}
					requestedPermissions={requestedPermissions}
					signInExpiresAt={expiresAt}
				/>,
			);
			await screen.findByRole("heading", { name: "Sign in to This app" });
			const popup = screen.getByRole("region", { name: "Permissions" });
			expect(within(popup).getByText("Sign-in expires")).toBeInTheDocument();
			expect(within(popup).getByText(formattedExpiry(expiresAt))).toBeInTheDocument();
			expect(within(popup).queryByText("Access expires")).not.toBeInTheDocument();
			expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
			expect(client.getState()).toEqual({ status: "signed-out", session: null });
			expect(client.signIn).not.toHaveBeenCalled();
			expect(client.grantAgentAccess).not.toHaveBeenCalled();
		},
	);

	it.each([
		["NaN", Number.NaN, "Invalid expiry"],
		["positive infinity", Number.POSITIVE_INFINITY, "Invalid expiry"],
		["negative infinity", Number.NEGATIVE_INFINITY, "Invalid expiry"],
		["above Date range", 8_640_000_000_000_001, "Invalid expiry"],
		["below Date range", -8_640_000_000_000_001, "Invalid expiry"],
		["non-numeric runtime value", "tomorrow" as unknown as number, "Invalid expiry"],
	] as const)("labels %s metadata before authentication", async (_, expiresAt, label) => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		render(
			<VegakeyAccountSurface
				client={client}
				emailAuth={emailAuth}
				requestedPermissions={requestedPermissions}
				signInExpiresAt={expiresAt}
			/>,
		);
		await screen.findByRole("heading", { name: "Sign in to This app" });
		const popup = screen.getByRole("region", { name: "Permissions" });
		expect(within(popup).getByText("Sign-in expires")).toBeInTheDocument();
		expect(within(popup).getByText(label)).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
		expect(client.signIn).not.toHaveBeenCalled();
		expect(client.grantAgentAccess).not.toHaveBeenCalled();
	});

	it("replaces host display metadata with provider session expiry after sign-in", async () => {
		const { client, publish } = controlledClient({ status: "signed-out", session: null });
		const hostExpiry = 3_000_000_000_000;
		render(
			<VegakeyAccountSurface
				client={client}
				emailAuth={emailAuth}
				requestedPermissions={requestedPermissions}
				signInExpiresAt={hostExpiry}
			/>,
		);
		await screen.findByRole("heading", { name: "Sign in to This app" });
		const popup = screen.getByRole("region", { name: "Permissions" });
		expect(within(popup).getByText(formattedExpiry(hostExpiry))).toBeInTheDocument();
		const providerSession = session("provider");
		act(() => publish({ status: "signed-in", session: providerSession }));
		expect(screen.queryByRole("dialog", { name: "Requested permissions" })).not.toBeInTheDocument();
		expect(screen.getByText(formattedExpiry(providerSession.expiresAt))).toBeInTheDocument();
		expect(screen.queryByText(formattedExpiry(hostExpiry))).not.toBeInTheDocument();
		expect(client.getState().session).toBe(providerSession);
		expect(client.signIn).not.toHaveBeenCalled();
		expect(client.grantAgentAccess).not.toHaveBeenCalled();
	});
});

describe("account network display", () => {
	it("places the actual network after the legal footer with decorative repeated labels", () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const { container } = render(<VegakeyAccountSurface client={client} network="devnet" />);
		const banner = screen.getByRole("group", { name: "Network: Solana Devnet" });
		expect(banner).toHaveAttribute("data-vegakey-network", "");
		expect(banner).toHaveAttribute("data-vegakey-network-banner", "");
		expect(banner.parentElement?.lastElementChild).toBe(banner);
		expect(banner.previousElementSibling?.lastElementChild).toHaveTextContent(
			"By continuing, you agree to our Terms and Privacy Policy.",
		);
		expect(container.querySelectorAll("[data-vegakey-network]")).toHaveLength(1);
		const track = banner.querySelector("[data-vegakey-network-track]")!;
		expect(track.children).toHaveLength(2);
		const labels = within(track as HTMLElement).getAllByText("Solana Devnet", { exact: true });
		expect(labels.length).toBeGreaterThan(2);
		for (const label of labels) expect(label.closest('[aria-hidden="true"]')).not.toBeNull();
		expect(track).not.toHaveTextContent(/Mainnet|Testnet|unavailable|•/);
		expect(within(banner).queryByRole("button")).not.toBeInTheDocument();
	});

	it.each([
		["mainnet", "Mainnet"],
		["testnet", "Testnet"],
		["devnet", "Devnet"],
	] as const)("shows configured %s before sign-in without authenticating", (network, label) => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		render(<VegakeyAccountSurface client={client} network={network} />);
		expect(screen.getByLabelText(`Network: Solana ${label}`)).toHaveTextContent(`Solana ${label}`);
		expect(client.signIn).not.toHaveBeenCalled();
	});

	it.each([false, true])("does not infer a network when demonstrator is %s", (demonstrator) => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		render(
			<VegakeyAccountSurface client={client} mode="agent-access" demonstrator={demonstrator} />,
		);
		expect(
			screen.getByRole("group", { name: "Network: Solana · Network unavailable" }),
		).toHaveTextContent("Solana · Network unavailable");
		expect(screen.queryByLabelText("Network: Solana Devnet")).not.toBeInTheDocument();
	});

	it.each([
		["solana:mainnet", "devnet", "Mainnet"],
		["solana:testnet", "mainnet", "Testnet"],
		["solana:devnet", "testnet", "Devnet"],
	] as const)("prefers authenticated %s over configured %s", (chain, network, label) => {
		const baseSession = session("network");
		const authenticated = { ...baseSession, account: { ...baseSession.account, chain } };
		const { client } = controlledClient({ status: "signed-in", session: authenticated });
		render(<VegakeyAccountSurface client={client} mode="agent-access" network={network} />);
		const banner = screen.getByRole("group", { name: `Network: Solana ${label}` });
		expect(banner).toHaveTextContent(`Solana ${label}`);
		const labels = within(banner).getAllByText(/^Solana (Mainnet|Testnet|Devnet)$/);
		for (const repeatedLabel of labels) expect(repeatedLabel).toHaveTextContent(`Solana ${label}`);
	});

	it("updates the configured network to the authenticated chain when the client signs in", () => {
		const { client, publish } = controlledClient({ status: "signed-out", session: null });
		render(<VegakeyAccountSurface client={client} mode="agent-access" network="mainnet" />);
		expect(screen.getByLabelText("Network: Solana Mainnet")).toBeInTheDocument();
		act(() => publish({ status: "signed-in", session: session("network") }));
		expect(screen.getByLabelText("Network: Solana Devnet")).toBeInTheDocument();
		expect(screen.queryByLabelText("Network: Solana Mainnet")).not.toBeInTheDocument();
		expect(screen.queryByText("Solana Mainnet", { exact: true })).not.toBeInTheDocument();
	});
});

describe("identity permission sign-in", () => {
	it("shows permissions before provider sign-in and closes without approval", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const close = vi.fn();
		const approve = vi.fn();
		render(
			<VegakeyAccountSurface
				client={client}
				emailEnabled={false}
				requestedPermissions={[VegakeyAccountPermission.UserId, VegakeyAccountPermission.Email]}
				onApproveSignIn={approve}
				onClose={close}
			/>,
		);
		expect(screen.getByLabelText("Requested access")).toHaveTextContent("User ID");
		expect(screen.getByLabelText("Requested access")).toHaveTextContent("Email address");
		expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		await waitFor(() => expect(client.signIn).toHaveBeenCalledOnce());
		expect(screen.getByRole("status")).toHaveTextContent("Success");
		await waitFor(() => expect(close).toHaveBeenCalledOnce(), { timeout: 2_000 });
		expect(approve).not.toHaveBeenCalled();
		expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
	});
	it("does not close for a replacement provider session with the same ID", async () => {
		vi.useFakeTimers();
		try {
			const { client, publish } = controlledClient({ status: "signed-out", session: null });
			const close = vi.fn();
			render(
				<VegakeyAccountSurface
					client={client}
					emailEnabled={false}
					requestedPermissions={[VegakeyAccountPermission.UserId]}
					onClose={close}
				/>,
			);
			await act(async () =>
				fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" })),
			);
			expect(screen.getByRole("status")).toHaveTextContent("Success");
			const previous = client.getState().session!;
			act(() =>
				publish({
					status: "signed-in",
					session: { ...previous, account: { ...previous.account } },
				}),
			);
			await act(async () => vi.advanceTimersByTimeAsync(2_000));
			expect(close).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("sign-in authorization review", () => {
	const permissions = [VegakeyAccountPermission.Email, VegakeyAccountPermission.WalletAddress];

	it.each([false, true])(
		"closes only after approval resolves when demonstrator is %s",
		async (demonstrator) => {
			const { client } = controlledClient({ status: "signed-in", session: session("a") });
			let finish!: () => void;
			const approval = vi.fn(
				() =>
					new Promise<void>((resolve) => {
						finish = resolve;
					}),
			);
			const productionApproval = demonstrator ? vi.fn() : approval;
			const onClose = vi.fn(() => unmount());
			const { unmount } = render(
				<VegakeyAccountSurface
					signInRequestKind="grant"
					client={client}
					requestedPermissions={permissions}
					demonstrator={demonstrator}
					demonstratorPage={demonstrator ? "sign-in-review" : undefined}
					onApproveSignIn={productionApproval}
					onApproveDemoSignIn={demonstrator ? approval : undefined}
					onClose={onClose}
				/>,
			);
			fireEvent.click(screen.getByRole("button", { name: "Approve" }));
			expect(screen.getByRole("status")).toHaveTextContent("Approving…");
			expect(onClose).not.toHaveBeenCalled();
			await act(async () => finish());
			expect(screen.getByRole("status")).toHaveTextContent("Success");
			expect(onClose).not.toHaveBeenCalled();
			await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
			expect(screen.queryByRole("heading", { name: "Authorize this app" })).not.toBeInTheDocument();
			expect(screen.queryByText(/Request (approved|preview complete)/)).not.toBeInTheDocument();
			expect(approval).toHaveBeenCalledOnce();
			if (demonstrator) expect(productionApproval).not.toHaveBeenCalled();
			expect(client.grantAgentAccess).not.toHaveBeenCalled();
		},
	);

	it.each([false, true])(
		"keeps rejected approval open when demonstrator is %s",
		async (demonstrator) => {
			const { client } = controlledClient({ status: "signed-in", session: session("a") });
			const approve = vi.fn().mockRejectedValue(new Error("Approval unavailable"));
			const onClose = vi.fn();
			render(
				<VegakeyAccountSurface
					signInRequestKind="grant"
					client={client}
					requestedPermissions={permissions}
					demonstrator={demonstrator}
					demonstratorPage={demonstrator ? "sign-in-review" : undefined}
					onApproveSignIn={approve}
					onApproveDemoSignIn={approve}
					onClose={onClose}
				/>,
			);
			await userEvent.click(screen.getByRole("button", { name: "Approve" }));
			expect(await screen.findByRole("alert")).toHaveTextContent("Approval unavailable");
			expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
			expect(onClose).not.toHaveBeenCalled();
		},
	);

	it.each(["sign-in-review", "email-review"] as const)(
		"waits for a passkey before closing %s without authorizing app access",
		async (demonstratorPage) => {
			const { client } = controlledClient({ status: "signed-out", session: null });
			const approve = vi.fn();
			const onClose = vi.fn();
			let finish!: () => void;
			const sign = vi.fn(
				() =>
					new Promise<void>((resolve) => {
						finish = resolve;
					}),
			);
			render(
				<VegakeyAccountSurface
					signInRequestKind="grant"
					client={client}
					requestedPermissions={permissions}
					demonstrator
					demonstratorPage={demonstratorPage}
					onApproveSignIn={approve}
					onApproveDemoSignIn={sign}
					onClose={onClose}
				/>,
			);
			await userEvent.click(screen.getByRole("button", { name: "Approve" }));
			expect(sign).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal));
			expect(onClose).not.toHaveBeenCalled();
			expect(screen.getByRole("status")).toHaveTextContent("Approving…");
			await act(async () => finish());
			await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
			expect(
				screen.queryByText("Request preview complete. No app access was granted."),
			).not.toBeInTheDocument();
			expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
			expect(approve).not.toHaveBeenCalled();
			expect(client.signIn).not.toHaveBeenCalled();
			expect(client.grantAgentAccess).not.toHaveBeenCalled();
			expect(client.getState().session).toBeNull();
		},
	);

	it.each(["sign-in-review", "email-review"] as const)(
		"keeps %s open when no passkey approval is configured",
		async (demonstratorPage) => {
			const { client } = controlledClient({ status: "signed-out", session: null });
			const onClose = vi.fn();
			render(
				<VegakeyAccountSurface
					signInRequestKind="grant"
					client={client}
					requestedPermissions={permissions}
					demonstrator
					demonstratorPage={demonstratorPage}
					onClose={onClose}
				/>,
			);
			await userEvent.click(screen.getByRole("button", { name: "Approve" }));
			expect(await screen.findByRole("alert")).toHaveTextContent("Passkey approval is unavailable");
			expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
			expect(onClose).not.toHaveBeenCalled();
			expect(client.signIn).not.toHaveBeenCalled();
		},
	);

	it("keeps approval final if the host close callback throws", async () => {
		const { client } = controlledClient({ status: "signed-in", session: session("a") });
		const approve = vi.fn();
		const onClose = vi.fn(() => {
			throw new Error("Host dismissal failed");
		});
		const props = { client, requestedPermissions: permissions, onApproveSignIn: approve, onClose };
		const { rerender } = render(<VegakeyAccountSurface signInRequestKind="grant" {...props} />);
		await userEvent.click(screen.getByRole("button", { name: "Approve" }));
		rerender(<VegakeyAccountSurface signInRequestKind="grant" {...props} />);
		expect(approve).toHaveBeenCalledOnce();
		await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
		expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(screen.queryByText("Request approved.")).not.toBeInTheDocument();
	});

	it("requires a separate explicit approval after passkey authentication and retries failures", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const approve = vi
			.fn()
			.mockRejectedValueOnce(new Error("Approval unavailable. Try again."))
			.mockResolvedValueOnce(undefined);
		render(
			<VegakeyAccountSurface
				signInRequestKind="grant"
				client={client}
				requestedPermissions={permissions}
				passkeyDeviceName="Alex’s Mac"
				onApproveSignIn={approve}
			/>,
		);
		expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
		await userEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		await screen.findByRole("heading", { name: "Authorize this app" });
		expect(screen.getByRole("heading", { name: "Permissions" })).toHaveFocus();
		expect(screen.getByLabelText("Requested access")).toHaveTextContent("Read your email");
		expect(screen.getByText("Alex’s Mac")).toBeInTheDocument();
		expect(screen.getByText("Passkey device")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /^Permissions/ })).not.toBeInTheDocument();
		expect(approve).not.toHaveBeenCalled();
		await userEvent.click(screen.getByRole("button", { name: "Approve" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("Approval unavailable");
		await userEvent.click(screen.getByRole("button", { name: "Approve" }));
		await screen.findByText("Request approved.");
		expect(approve).toHaveBeenCalledTimes(2);
		expect(approve.mock.calls[1]![0]).toEqual({
			method: "passkey",
			session: client.getState().session,
		});
		expect(approve.mock.calls[1]![1]).toBeInstanceOf(AbortSignal);
		expect(client.grantAgentAccess).not.toHaveBeenCalled();
		expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
	});

	it("reviews returning email-code accounts without creating another passkey or approving automatically", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const user = { id: "account-person", email: "alex@example.test", name: "Alex" };
		const adapter: EmailAuthAdapter = {
			verificationMode: "sign-in",
			start: vi.fn(async () => ({ next: "verification" as const })),
			verify: vi.fn(async () => {}),
			password: vi.fn(),
			getSessionSnapshot: () => null,
			getSession: vi.fn(async () => user),
			hasPasskey: vi.fn(async () => true),
			createPasskey: vi.fn(async () => {}),
		};
		const approve = vi.fn();
		render(
			<VegakeyAccountSurface
				signInRequestKind="grant"
				client={client}
				emailAuth={adapter}
				requestedPermissions={permissions}
				onApproveSignIn={approve}
			/>,
		);
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: user.email },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		await screen.findByLabelText("Digit 1");
		fireEvent.change(screen.getByLabelText("Digit 1"), { target: { value: "123456" } });
		await screen.findByRole("heading", { name: "Authorize this app" });
		expect(adapter.hasPasskey).toHaveBeenCalledWith({
			signal: expect.any(AbortSignal),
			expectedIdentity: user,
		});
		expect(adapter.createPasskey).not.toHaveBeenCalled();
		expect(approve).not.toHaveBeenCalled();
		await userEvent.click(screen.getByRole("button", { name: "Approve" }));
		await screen.findByText("Request approved.");
		expect(approve.mock.calls[0]![0]).toEqual({ method: "email", user });
		expect(client.signIn).not.toHaveBeenCalled();
		expect(client.getState().session).toBeNull();
	});
	it("shows the confirmed email and reconfirms that identity only when approving", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const user = { email: "alex@example.test", name: "Alex" };
		const adapter: EmailAuthAdapter = {
			start: vi.fn(async () => ({ next: "password" as const })),
			verify: vi.fn(),
			password: vi.fn(),
			getSessionSnapshot: () => null,
			getSession: vi.fn().mockResolvedValueOnce(null).mockResolvedValue(user),
		};
		const approve = vi.fn();
		render(
			<VegakeyAccountSurface
				signInRequestKind="grant"
				client={client}
				emailAuth={adapter}
				requestedPermissions={permissions}
				onApproveSignIn={approve}
			/>,
		);
		await userEvent.type(screen.getByRole("textbox", { name: "Email address" }), user.email);
		await userEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		await userEvent.type(screen.getByLabelText("Password", { exact: true }), "test-password-123");
		await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
		await screen.findByRole("heading", { name: "Authorize this app" });
		expect(screen.getByText(user.email)).toBeInTheDocument();
		expect(screen.getByText("Email account")).toBeInTheDocument();
		expect(screen.queryByText("Passkey device")).not.toBeInTheDocument();
		expect(adapter.getSession).toHaveBeenCalledTimes(2);
		expect(approve).not.toHaveBeenCalled();
		await userEvent.click(screen.getByRole("button", { name: "Approve" }));
		await screen.findByText("Request approved.");
		expect(adapter.getSession).toHaveBeenCalledTimes(3);
		expect(approve.mock.calls[0]![0]).toEqual({ method: "email", user });
		expect(client.signIn).not.toHaveBeenCalled();
		expect(client.getState().session).toBeNull();
	});

	it("denies a reviewed request without calling approval or a provider", async () => {
		const { client } = controlledClient({ status: "signed-in", session: session("a") });
		const approve = vi.fn();
		const onDeny = vi.fn();
		render(
			<VegakeyAccountSurface
				signInRequestKind="grant"
				client={client}
				requestedPermissions={permissions}
				onApproveSignIn={approve}
				onDeny={onDeny}
			/>,
		);
		await userEvent.click(screen.getByRole("button", { name: "Deny" }));
		expect(onDeny).toHaveBeenCalledOnce();
		expect(approve).not.toHaveBeenCalled();
		expect(client.signIn).not.toHaveBeenCalled();
		expect(client.grantAgentAccess).not.toHaveBeenCalled();
		expect(screen.getByRole("status")).toHaveTextContent("Access request denied.");
		expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
	});

	it.each(["resolve", "reject"] as const)(
		"keeps a changed request open when stale approval later settles with %s",
		async (settlement) => {
			const { client } = controlledClient({ status: "signed-in", session: session("a") });
			let finish!: () => void;
			const onClose = vi.fn();
			const approve = vi.fn(
				(_identity: unknown, _signal: AbortSignal) =>
					new Promise<void>((resolve, reject) => {
						finish = () =>
							settlement === "resolve" ? resolve() : reject(new Error("Stale approval"));
					}),
			);
			const { rerender } = render(
				<VegakeyAccountSurface
					signInRequestKind="grant"
					client={client}
					requestedPermissions={permissions}
					onApproveSignIn={approve}
					onClose={onClose}
				/>,
			);
			fireEvent.click(screen.getByRole("button", { name: "Approve" }));
			expect(screen.getByRole("status")).toHaveTextContent("Approving…");
			const signal = approve.mock.calls[0]![1] as AbortSignal;
			rerender(
				<VegakeyAccountSurface
					signInRequestKind="grant"
					client={client}
					requestedPermissions={[VegakeyAccountPermission.UserId]}
					onApproveSignIn={approve}
					onClose={onClose}
				/>,
			);
			expect(signal.aborted).toBe(true);
			await act(async () => finish());
			expect(screen.getByLabelText("Requested access")).toHaveTextContent("User ID");
			expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
			expect(screen.queryByText("Request approved.")).not.toBeInTheDocument();
			expect(approve).toHaveBeenCalledOnce();
			expect(onClose).not.toHaveBeenCalled();
			expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		},
	);

	it.each(
		(
			[
				{
					before: { field: VegakeyGrantField.SpendingLimit, value: 1_000_000_000n },
					after: { field: VegakeyGrantField.SpendingLimit, value: 2_000_000_000n },
					display: "2 SOL",
				},
				{
					before: { field: VegakeyGrantField.SpendingLimit, value: 18_446_744_073_709_551_614n },
					after: { field: VegakeyGrantField.SpendingLimit, value: 18_446_744_073_709_551_615n },
					display: "18446744073.709551615 SOL",
				},
				{
					before: {
						field: VegakeyGrantField.TokenAmounts,
						value: tokenAmount(18_446_744_073_709_551_614n),
					},
					after: {
						field: VegakeyGrantField.TokenAmounts,
						value: tokenAmount(18_446_744_073_709_551_615n),
					},
					display: "18446744073709.551615 USDC",
				},
				{
					before: { field: VegakeyGrantField.TokenAmounts, value: tokenAmount(0n) },
					after: { field: VegakeyGrantField.TokenAmounts, value: tokenAmount(1n) },
					display: "0.000001 USDC",
				},
				{
					before: { field: VegakeyGrantField.TokenAmounts, value: tokenAmount(1n, 0) },
					after: { field: VegakeyGrantField.TokenAmounts, value: tokenAmount(10n, 1) },
					display: "1 USDC",
				},
				{
					before: { field: VegakeyGrantField.TokenAmounts, value: tokenAmount(1_000_000n) },
					after: {
						field: VegakeyGrantField.TokenAmounts,
						value: {
							...tokenAmount(1_000_000n),
							mint: new PublicKey("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"),
						},
					},
					display: "1 USDC",
				},
				{
					before: { field: VegakeyGrantField.Expires, value: 2_000_000_000_000_000_000n },
					after: { field: VegakeyGrantField.Expires, value: 2_000_000_000_000_000_001n },
					display: formattedExpiry(2_000_000_000_000),
				},
				{
					before: { field: VegakeyGrantField.Transactions, value: 9_007_199_254_740_992n },
					after: { field: VegakeyGrantField.Transactions, value: 9_007_199_254_740_993n },
					display: "Up to 9007199254740993",
				},
				{
					before: { field: VegakeyGrantField.TokenProgram, value: VegakeyTokenProgram.Tokenkeg },
					after: { field: VegakeyGrantField.TokenProgram, value: VegakeyTokenProgram.Token2022 },
					display: "Token-2022",
				},
			] satisfies { before: VegakeyGrantDetail; after: VegakeyGrantDetail; display: string }[]
		).flatMap((change) =>
			(["resolve", "reject"] as const).map((settlement) => ({ ...change, settlement })),
		),
	)(
		"aborts approval when a grant value changes before stale approval case %#",
		async ({ before, after, display, settlement }) => {
			const { client } = controlledClient({ status: "signed-in", session: session("grant") });
			let finish!: () => void;
			const onClose = vi.fn();
			const approve = vi.fn(
				(_identity: unknown, _signal: AbortSignal) =>
					new Promise<void>((resolve, reject) => {
						finish = () =>
							settlement === "resolve" ? resolve() : reject(new Error("Stale approval"));
					}),
			);
			const props = { client, onApproveSignIn: approve, onClose };
			const { rerender } = render(
				<VegakeyAccountSurface signInRequestKind="grant" {...props} grantDetails={[before]} />,
			);
			fireEvent.click(screen.getByRole("button", { name: "Approve" }));
			const signal = approve.mock.calls[0]![1];
			rerender(
				<VegakeyAccountSurface signInRequestKind="grant" {...props} grantDetails={[after]} />,
			);
			expect(signal.aborted).toBe(true);
			await act(async () => finish());
			expect(screen.getByLabelText("Requested access")).toHaveTextContent(display);
			expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
			expect(onClose).not.toHaveBeenCalled();
			expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		},
	);

	it.each(["permissions", "grant details"] as const)(
		"requires review for supplied empty %s",
		async (kind) => {
			const user = { id: "grant-account", email: "alex@example.test", name: "Alex" };
			const auth: EmailAuthAdapter = {
				start: vi.fn(),
				verify: vi.fn(),
				password: vi.fn(),
				getSession: vi.fn(async () => user),
			};
			const onAuthenticated = vi.fn();
			const approve = vi.fn();
			render(
				<VegakeyAccountSurface
					signInRequestKind="grant"
					emailAuth={auth}
					onAuthenticated={onAuthenticated}
					onApproveSignIn={approve}
					{...(kind === "permissions" ? { requestedPermissions: [] } : { grantDetails: [] })}
				/>,
			);
			await screen.findByRole("heading", { name: "Authorize this app" });
			await waitFor(() => expect(screen.getByText("No access request supplied")).toBeVisible());
			expect(onAuthenticated).not.toHaveBeenCalled();
			expect(approve).not.toHaveBeenCalled();
			fireEvent.click(screen.getByRole("button", { name: "Approve" }));
			await waitFor(() => expect(approve).toHaveBeenCalledOnce());
			expect(onAuthenticated).not.toHaveBeenCalled();
		},
	);

	it("aborts approval when exact expiry changes within the same displayed minute", async () => {
		const current = session("expiry-change");
		const { client, publish } = controlledClient({ status: "signed-in", session: current });
		let finish!: () => void;
		const approve = vi.fn(
			(_identity: unknown, _signal: AbortSignal) =>
				new Promise<void>((resolve) => {
					finish = resolve;
				}),
		);
		const onClose = vi.fn();
		render(
			<VegakeyAccountSurface
				signInRequestKind="grant"
				client={client}
				requestedPermissions={permissions}
				onApproveSignIn={approve}
				onClose={onClose}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Approve" }));
		const signal = approve.mock.calls[0]![1];
		const replacement = { ...current, expiresAt: current.expiresAt + 1 };
		expect(formattedExpiry(replacement.expiresAt)).toBe(formattedExpiry(current.expiresAt));
		act(() => publish({ status: "signed-in", session: replacement }));
		expect(signal.aborted).toBe(true);
		await act(async () => finish());
		expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
		expect(onClose).not.toHaveBeenCalled();
	});

	it("aborts approval when the trusted origin changes despite matching display domains", async () => {
		const { client } = controlledClient({ status: "signed-in", session: session("shared") });
		let finish!: () => void;
		const approve = vi.fn(
			(_identity: unknown, _signal: AbortSignal) =>
				new Promise<void>((resolve) => {
					finish = resolve;
				}),
		);
		const onClose = vi.fn();
		const props = { client, requestedPermissions: permissions, onApproveSignIn: approve, onClose };
		const { rerender } = render(
			<VegakeyAccountSurface
				signInRequestKind="grant"
				{...props}
				requestingOrigin="https://first.example.com"
			/>,
		);
		expect(screen.getByTitle("first.example.com")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Approve" }));
		const signal = approve.mock.calls[0]![1];
		rerender(
			<VegakeyAccountSurface
				signInRequestKind="grant"
				{...props}
				requestingOrigin="https://second.example.com"
			/>,
		);
		expect(screen.getByTitle("second.example.com")).toHaveTextContent("example.com");
		expect(signal.aborted).toBe(true);
		await act(async () => finish());
		expect(screen.queryByText("Request approved.")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
		expect(onClose).not.toHaveBeenCalled();
	});

	it("does not close after an approval finishes on an unmounted surface", async () => {
		const { client } = controlledClient({ status: "signed-in", session: session("a") });
		let finish!: () => void;
		const approve = vi.fn(
			(_identity: unknown, _signal: AbortSignal) =>
				new Promise<void>((resolve) => {
					finish = resolve;
				}),
		);
		const onClose = vi.fn();
		const { unmount } = render(
			<VegakeyAccountSurface
				signInRequestKind="grant"
				client={client}
				requestedPermissions={permissions}
				onApproveSignIn={approve}
				onClose={onClose}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Approve" }));
		const signal = approve.mock.calls[0]![1];
		unmount();
		expect(signal.aborted).toBe(true);
		await act(async () => finish());
		expect(onClose).not.toHaveBeenCalled();
	});

	it.each(["client", "email adapter", "approval handler"] as const)(
		"aborts pending approval when its %s owner changes despite matching session metadata",
		async (owner) => {
			const first = controlledClient({ status: "signed-in", session: session("shared") });
			const replacement = controlledClient({ status: "signed-in", session: session("shared") });
			const adapter: EmailAuthAdapter = {
				start: vi.fn(),
				verify: vi.fn(),
				password: vi.fn(),
				getSessionSnapshot: () => null,
				getSession: vi.fn(),
			};
			let finish!: () => void;
			const approve = vi.fn(
				(_identity: unknown, _signal: AbortSignal) =>
					new Promise<void>((resolve) => {
						finish = resolve;
					}),
			);
			const replacementApprove = vi.fn();
			const onClose = vi.fn();
			const props = {
				client: first.client,
				emailAuth: adapter,
				requestedPermissions: permissions,
				onApproveSignIn: approve,
				onClose,
			};
			const { rerender } = render(<VegakeyAccountSurface signInRequestKind="grant" {...props} />);
			fireEvent.click(screen.getByRole("button", { name: "Approve" }));
			const signal = approve.mock.calls[0]![1];
			rerender(
				<VegakeyAccountSurface
					signInRequestKind="grant"
					{...props}
					client={owner === "client" ? replacement.client : first.client}
					emailAuth={owner === "email adapter" ? { ...adapter } : adapter}
					onApproveSignIn={owner === "approval handler" ? replacementApprove : approve}
				/>,
			);
			expect(signal.aborted).toBe(true);
			await act(async () => finish());
			expect(screen.queryByText("Request approved.")).not.toBeInTheDocument();
			expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
			expect(replacementApprove).not.toHaveBeenCalled();
			expect(onClose).not.toHaveBeenCalled();
		},
	);

	it.each([null, { email: "someone-else@example.test", name: "Someone else" }])(
		"rejects a changed email session during approval (%j)",
		async (confirmed) => {
			const { client } = controlledClient({ status: "signed-out", session: null });
			const user = { email: "alex@example.test", name: "Alex" };
			const adapter: EmailAuthAdapter = {
				start: vi.fn(async () => ({ next: "password" as const })),
				verify: vi.fn(),
				password: vi.fn(),
				getSessionSnapshot: () => null,
				getSession: vi
					.fn()
					.mockResolvedValueOnce(null)
					.mockResolvedValueOnce(user)
					.mockResolvedValueOnce(confirmed),
			};
			const approve = vi.fn();
			render(
				<VegakeyAccountSurface
					signInRequestKind="grant"
					client={client}
					emailAuth={adapter}
					requestedPermissions={permissions}
					onApproveSignIn={approve}
				/>,
			);
			await userEvent.type(screen.getByRole("textbox", { name: "Email address" }), user.email);
			await userEvent.click(screen.getByRole("button", { name: "Continue with email" }));
			await userEvent.type(screen.getByLabelText("Password", { exact: true }), "test-password-123");
			await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
			await userEvent.click(await screen.findByRole("button", { name: "Approve" }));
			expect(await screen.findByRole("alert")).toHaveTextContent("Your account session changed");
			expect(approve).not.toHaveBeenCalled();
			expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
		},
	);

	it.each(["request change", "unmount", "adapter replacement", "email disabled"] as const)(
		"does not authorize from deferred email reconfirmation after %s",
		async (change) => {
			const { client } = controlledClient({ status: "signed-out", session: null });
			const user = { email: "alex@example.test", name: "Alex" };
			let finish!: (value: typeof user) => void;
			const adapter: EmailAuthAdapter = {
				start: vi.fn(async () => ({ next: "password" as const })),
				verify: vi.fn(),
				password: vi.fn(),
				getSessionSnapshot: () => null,
				getSession: vi
					.fn()
					.mockResolvedValueOnce(null)
					.mockResolvedValueOnce(user)
					.mockImplementationOnce(
						() =>
							new Promise<typeof user>((resolve) => {
								finish = resolve;
							}),
					),
			};
			const approve = vi.fn();
			const props = {
				client,
				emailAuth: adapter,
				requestedPermissions: permissions,
				onApproveSignIn: approve,
			};
			const { rerender, unmount } = render(
				<VegakeyAccountSurface signInRequestKind="grant" {...props} />,
			);
			await userEvent.type(screen.getByRole("textbox", { name: "Email address" }), user.email);
			await userEvent.click(screen.getByRole("button", { name: "Continue with email" }));
			await userEvent.type(screen.getByLabelText("Password", { exact: true }), "test-password-123");
			await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
			fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
			expect(adapter.getSession).toHaveBeenCalledTimes(3);
			if (change === "unmount") unmount();
			else
				rerender(
					<VegakeyAccountSurface
						signInRequestKind="grant"
						{...props}
						requestedPermissions={
							change === "request change" ? [VegakeyAccountPermission.UserId] : permissions
						}
						emailAuth={change === "adapter replacement" ? { ...adapter } : adapter}
						emailEnabled={change !== "email disabled"}
					/>,
				);
			await act(async () => finish(user));
			expect(approve).not.toHaveBeenCalled();
			expect(screen.queryByText("Request approved.")).not.toBeInTheDocument();
		},
	);

	it("requires a configured approval handler and rejects expired provider sessions", async () => {
		const expired = { ...session("a"), expiresAt: Date.now() - 1 };
		const { client } = controlledClient({ status: "signed-in", session: expired });
		const { rerender } = render(
			<VegakeyAccountSurface
				signInRequestKind="grant"
				client={client}
				requestedPermissions={permissions}
			/>,
		);
		await userEvent.click(screen.getByRole("button", { name: "Approve" }));
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"has not configured request approval",
		);
		const approve = vi.fn();
		rerender(
			<VegakeyAccountSurface
				signInRequestKind="grant"
				client={client}
				requestedPermissions={permissions}
				onApproveSignIn={approve}
			/>,
		);
		await userEvent.click(screen.getByRole("button", { name: "Approve" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("changed or expired");
		expect(approve).not.toHaveBeenCalled();
	});

	it("moves directly from passkey creation to review and prompts only on explicit approval", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const demo = vi.fn().mockResolvedValueOnce("created").mockResolvedValueOnce("verified");
		const approve = vi.fn();
		const approveDemo = vi.fn(async () => {});
		render(
			<VegakeyAccountSurface
				signInRequestKind="grant"
				client={client}
				requestedPermissions={permissions}
				demonstrator
				onPasskeyDemo={demo}
				onApproveSignIn={approve}
				onApproveDemoSignIn={approveDemo}
			/>,
		);
		await userEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		await screen.findByRole("heading", { name: "Authorize this app" });
		expect(screen.queryByRole("button", { name: "Verify passkey" })).not.toBeInTheDocument();
		expect(demo).toHaveBeenCalledOnce();
		expect(approveDemo).not.toHaveBeenCalled();
		expect(screen.getByText("This device")).toBeInTheDocument();
		await userEvent.click(screen.getByRole("button", { name: "Approve" }));
		await screen.findByText("Request preview complete. No app access was granted.");
		expect(approveDemo).toHaveBeenCalledOnce();
		expect(approve).not.toHaveBeenCalled();
		expect(client.signIn).not.toHaveBeenCalled();
		expect(client.grantAgentAccess).not.toHaveBeenCalled();
	});
});

describe("surface email availability", () => {
	function emailAdapter() {
		return {
			verificationMode: "sign-in" as const,
			start: vi.fn(async () => ({ next: "verification" as const })),
			verify: vi.fn(async () => {}),
			password: vi.fn(async () => {}),
			getSessionSnapshot: () => null,
			getSession: vi.fn<EmailAuthAdapter["getSession"]>(async () => ({
				email: "person@example.test",
				name: "Person",
			})),
			createPasskey: vi.fn(async (_input: { signal: AbortSignal }) => {}),
		};
	}
	it("preserves an active passkey operation when email availability changes", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		let finish!: (value: "verified") => void;
		const onPasskeyDemo = vi.fn(
			(_signal: AbortSignal) =>
				new Promise<"verified">((resolve) => {
					finish = resolve;
				}),
		);
		const props = { client, emailAuth: emailAdapter(), demonstrator: true, onPasskeyDemo };
		const view = render(<VegakeyAccountSurface {...props} />);
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		view.rerender(<VegakeyAccountSurface {...props} emailEnabled={false} />);
		expect(onPasskeyDemo.mock.calls[0]![0].aborted).toBe(false);
		expect(client.subscribe).toHaveBeenCalledOnce();
		await act(async () => finish("verified"));
		expect(screen.getByText("Passkey verified.")).toBeVisible();
	});
	it("keeps account verification mounted when email availability changes", async () => {
		const { client } = controlledClient({ status: "signed-in", session: session("account") });
		const onVerifyPasskey = vi.fn(async (_signal: AbortSignal) => {});
		const props = { client, emailAuth: emailAdapter(), mode: "account" as const, onVerifyPasskey };
		const view = render(<VegakeyAccountSurface {...props} />);
		fireEvent.click(screen.getByRole("button", { name: "Verify passkey" }));
		await screen.findByText("Verified on this device");
		view.rerender(<VegakeyAccountSurface {...props} emailEnabled={false} />);
		expect(screen.getByText("Verified on this device")).toBeVisible();
		expect(onVerifyPasskey).toHaveBeenCalledOnce();
	});

	it("defaults to email and hides every email method when explicitly disabled", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const auth = emailAdapter();
		const view = render(<VegakeyAccountSurface client={client} emailAuth={auth} />);
		expect(screen.getByRole("textbox", { name: "Email address" })).toBeVisible();
		expect(screen.getByText("or")).toBeVisible();
		view.rerender(<VegakeyAccountSurface client={client} emailAuth={auth} emailEnabled={false} />);
		expect(screen.queryByRole("textbox", { name: "Email address" })).toBeNull();
		expect(screen.queryByText("or")).toBeNull();
		expect(screen.getByText("Continue with your passkey.")).toBeVisible();
		expect(screen.queryByRole("button", { name: "Create a new account" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		await waitFor(() => expect(client.signIn).toHaveBeenCalledOnce());
		expect(auth.start).not.toHaveBeenCalled();
		expect(auth.getSession).not.toHaveBeenCalled();
	});
	it("aborts email enrollment on disable and ignores late completion after re-enabling", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const auth = emailAdapter();
		let finish!: () => void;
		auth.createPasskey.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					finish = resolve;
				}),
		);
		const approve = vi.fn();
		const props = { client, emailAuth: auth, requestedPermissions: [], onApproveSignIn: approve };
		const view = render(<VegakeyAccountSurface signInRequestKind="grant" {...props} />);
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: "person@example.test" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		await screen.findByLabelText("Digit 1");
		fireEvent.change(screen.getByLabelText("Digit 1"), { target: { value: "123456" } });
		await waitFor(() => expect(auth.createPasskey).toHaveBeenCalledOnce());
		const signal = auth.createPasskey.mock.calls[0]![0].signal;
		view.rerender(
			<VegakeyAccountSurface signInRequestKind="grant" {...props} emailEnabled={false} />,
		);
		expect(signal.aborted).toBe(true);
		expect(screen.getByRole("button", { name: "Continue with passkey" })).toBeEnabled();
		auth.getSession.mockResolvedValue(null);
		view.rerender(<VegakeyAccountSurface signInRequestKind="grant" {...props} />);
		await act(async () => finish());
		expect(screen.queryByRole("heading", { name: "Authorize this app" })).toBeNull();
		expect(screen.getByRole("textbox", { name: "Email address" })).toBeVisible();
		expect(auth.getSession).toHaveBeenCalledTimes(2);
		expect(approve).not.toHaveBeenCalled();
	});
	it("discards a completed email identity and review when disabled", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const auth = emailAdapter();
		const props = { client, emailAuth: auth, requestedPermissions: [], onApproveSignIn: vi.fn() };
		const view = render(<VegakeyAccountSurface signInRequestKind="grant" {...props} />);
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: "person@example.test" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		await screen.findByLabelText("Digit 1");
		fireEvent.change(screen.getByLabelText("Digit 1"), { target: { value: "123456" } });
		await screen.findByRole("heading", { name: "Authorize this app" });
		view.rerender(
			<VegakeyAccountSurface signInRequestKind="grant" {...props} emailEnabled={false} />,
		);
		expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
		view.rerender(<VegakeyAccountSurface signInRequestKind="grant" {...props} />);
		expect(screen.queryByText("person@example.test")).toBeNull();
		expect(screen.getByRole("textbox", { name: "Email address" })).toBeVisible();
	});
});

describe("cookie account passkey sign-in", () => {
	const user = { email: "person@example.test", name: "Person" };
	function adapter(): EmailAuthAdapter {
		return {
			start: vi.fn(),
			verify: vi.fn(),
			password: vi.fn(),
			signInWithPasskey: vi.fn(async () => user),
			getSessionSnapshot: () => null,
			getSession: vi.fn(async () => user),
		};
	}
	it("offers phone pairing only without email and reviews the confirmed cookie identity", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const auth = { ...adapter(), signInWithPhone: vi.fn(async () => user) };
		const approve = vi.fn();
		const props = { client, emailAuth: auth, requestedPermissions: [], onApproveSignIn: approve };
		const view = render(<VegakeyAccountSurface signInRequestKind="grant" {...props} />);
		expect(screen.queryByRole("button", { name: "Use a phone" })).toBeNull();
		view.rerender(
			<VegakeyAccountSurface signInRequestKind="grant" {...props} emailEnabled={false} />,
		);
		fireEvent.click(screen.getByRole("button", { name: "Use a phone" }));
		await screen.findByRole("heading", { name: "Authorize this app" });
		expect(auth.signInWithPhone).toHaveBeenCalledOnce();
		expect(auth.signInWithPasskey).not.toHaveBeenCalled();
		expect(client.signIn).not.toHaveBeenCalled();
		expect(approve).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Approve" }));
		await screen.findByText("Request approved.");
		expect(approve.mock.calls[0]![0]).toEqual({ method: "email", user });
		expect(client.getState().session).toBeNull();
	});
	it("omits phone pairing without an adapter that supports it", () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		render(<VegakeyAccountSurface client={client} emailAuth={adapter()} emailEnabled={false} />);
		expect(screen.getByRole("button", { name: "Continue with passkey" })).toBeEnabled();
		expect(screen.queryByRole("button", { name: "Use a phone" })).toBeNull();
	});
	it("cancels phone pairing when email is enabled and ignores its late result", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		let finish!: (value: typeof user) => void;
		const auth = {
			...adapter(),
			signInWithPhone: vi.fn<NonNullable<EmailAuthAdapter["signInWithPhone"]>>(
				() =>
					new Promise<typeof user>((resolve) => {
						finish = resolve;
					}),
			),
		};
		const props = { client, emailAuth: auth };
		const view = render(<VegakeyAccountSurface {...props} emailEnabled={false} />);
		const passkeyButton = screen.getByRole("button", { name: "Continue with passkey" });
		fireEvent.click(screen.getByRole("button", { name: "Use a phone" }));
		expect(auth.signInWithPhone).toHaveBeenCalledOnce();
		fireEvent.click(passkeyButton);
		expect(auth.signInWithPasskey).not.toHaveBeenCalled();
		const signal = auth.signInWithPhone.mock.calls[0]![0].signal;
		view.rerender(<VegakeyAccountSurface {...props} />);
		expect(signal.aborted).toBe(true);
		await act(async () => finish(user));
		expect(auth.getSession).not.toHaveBeenCalled();
		expect(screen.queryByText(`Signed in as ${user.email}.`)).toBeNull();
		expect(screen.getByRole("button", { name: "Continue with passkey" })).toBeEnabled();
	});
	it.each([true, false])(
		"reviews the cookie identity with email entry enabled=%s without calling the provider or demo",
		async (emailEnabled) => {
			const { client } = controlledClient({ status: "signed-out", session: null });
			const auth = adapter();
			const demo = vi.fn();
			const approve = vi.fn();
			render(
				<VegakeyAccountSurface
					signInRequestKind="grant"
					client={client}
					emailAuth={auth}
					emailEnabled={emailEnabled}
					requestedPermissions={[]}
					onApproveSignIn={approve}
					onPasskeyDemo={demo}
				/>,
			);
			fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
			await screen.findByRole("heading", { name: "Authorize this app" });
			expect(screen.getByText(user.email)).toBeVisible();
			expect(auth.signInWithPasskey).toHaveBeenCalledOnce();
			expect(approve).not.toHaveBeenCalled();
			fireEvent.click(screen.getByRole("button", { name: "Approve" }));
			await screen.findByText("Request approved.");
			expect(auth.getSession).toHaveBeenCalledOnce();
			expect(approve.mock.calls[0]![0]).toEqual({ method: "email", user });
			expect(client.signIn).not.toHaveBeenCalled();
			expect(client.getState().session).toBeNull();
			expect(demo).not.toHaveBeenCalled();
		},
	);
	it("shows a completed account without an email form when no review is requested", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		render(<VegakeyAccountSurface client={client} emailAuth={adapter()} />);
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		await screen.findByText(`Signed in as ${user.email}.`);
		expect(screen.queryByRole("textbox", { name: "Email address" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Continue with passkey" })).toBeNull();
	});
	it("keeps server failures retryable without falling back to local registration", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const auth = adapter();
		vi.mocked(auth.signInWithPasskey!).mockRejectedValueOnce(
			new Error("Account passkey unavailable"),
		);
		const demo = vi.fn();
		render(
			<VegakeyAccountSurface
				client={client}
				emailAuth={auth}
				demonstrator
				onPasskeyDemo={demo}
				requestedPermissions={[]}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("Account passkey unavailable");
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		await screen.findByText(`Signed in as ${user.email}.`);
		expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
		expect(demo).not.toHaveBeenCalled();
		expect(client.signIn).not.toHaveBeenCalled();
	});
	it.each(["unmount", "adapter", "callback"] as const)(
		"aborts on %s and ignores a late identity",
		async (change) => {
			const { client } = controlledClient({ status: "signed-out", session: null });
			const auth = adapter();
			let finish!: (value: typeof user) => void;
			vi.mocked(auth.signInWithPasskey!).mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						finish = resolve;
					}),
			);
			const props = { client, emailAuth: auth, requestedPermissions: [] };
			const view = render(<VegakeyAccountSurface {...props} />);
			fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
			const signal = vi.mocked(auth.signInWithPasskey!).mock.calls[0]![0].signal;
			if (change === "unmount") view.unmount();
			else {
				auth.getSession = vi.fn(async () => null);
				if (change === "callback") auth.signInWithPasskey = vi.fn(async () => user);
				view.rerender(
					<VegakeyAccountSurface
						{...props}
						emailAuth={change === "adapter" ? { ...auth } : auth}
					/>,
				);
			}
			expect(signal.aborted).toBe(true);
			await act(async () => finish(user));
			expect(screen.queryByRole("heading", { name: "Authorize this app" })).toBeNull();
			expect(client.getState().session).toBeNull();
		},
	);
});

describe("cookie passkey authentication", () => {
	const user = { id: "new-account", email: null, name: "Your account" };
	function adapter(): EmailAuthAdapter {
		return {
			start: vi.fn(),
			verify: vi.fn(),
			password: vi.fn(),
			signInWithPasskey: vi.fn(async () => {
				throw new DOMException("cancelled", "NotAllowedError");
			}),
			createAccountWithPasskey: vi.fn(async () => user),
			getSessionSnapshot: () => null,
			getSession: vi.fn(async () => user),
		};
	}
	it("rejects a different no-email account at approval", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const auth = adapter();
		vi.mocked(auth.signInWithPasskey!).mockResolvedValue(user);
		vi.mocked(auth.getSession).mockResolvedValue({ ...user, id: "other-account" });
		const approve = vi.fn();
		render(
			<VegakeyAccountSurface
				signInRequestKind="grant"
				client={client}
				emailAuth={auth}
				requestedPermissions={[]}
				onApproveSignIn={approve}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		await screen.findByRole("heading", { name: "Authorize this app" });
		fireEvent.click(screen.getByRole("button", { name: "Approve" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("session changed");
		expect(approve).not.toHaveBeenCalled();
	});
	it.each(["adapter", "method", "client", "email", "closed"] as const)(
		"keeps cancellation in authentication when %s owner changes",
		async (change) => {
			const { client, publish } = controlledClient({ status: "signed-out", session: null });
			const auth = adapter();
			const props = { client, emailAuth: auth, emailEnabled: false };
			const view = render(<VegakeyAccountSurface {...props} />);
			fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
			await waitFor(() =>
				expect(screen.getByRole("button", { name: "Continue with passkey" })).toBeEnabled(),
			);
			if (change === "closed") {
				act(() => publish({ status: "closed", session: null }));
				act(() => publish({ status: "signed-out", session: null }));
			} else if (change === "client") {
				view.rerender(
					<VegakeyAccountSurface
						{...props}
						client={controlledClient({ status: "signed-out", session: null }).client}
					/>,
				);
			} else if (change === "email") {
				view.rerender(<VegakeyAccountSurface {...props} emailEnabled />);
			} else {
				if (change === "method")
					auth.signInWithPasskey = vi.fn(async () => {
						throw new DOMException("cancelled", "NotAllowedError");
					});
				view.rerender(
					<VegakeyAccountSurface
						{...props}
						emailAuth={change === "adapter" ? { ...auth } : auth}
					/>,
				);
			}
			expect(screen.queryByRole("button", { name: "Use an existing passkey" })).toBeNull();
			expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
			fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
			await waitFor(() =>
				expect(screen.getByRole("button", { name: "Continue with passkey" })).toBeEnabled(),
			);
			expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
		},
	);
	it.each(["NotAllowedError", "AbortError"])(
		"keeps repeated Continue clicks in authentication after %s",
		async (name) => {
			const { client } = controlledClient({ status: "signed-out", session: null });
			const auth = adapter();
			vi.mocked(auth.signInWithPasskey!).mockRejectedValue(new DOMException("cancelled", name));
			render(<VegakeyAccountSurface client={client} emailAuth={auth} emailEnabled={false} />);
			for (const attempt of [1, 2]) {
				fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
				expect(await screen.findByRole("alert")).toHaveTextContent(
					"Passkey sign-in did not complete. Try again.",
				);
				expect(auth.signInWithPasskey).toHaveBeenCalledTimes(attempt);
				expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
				expect(screen.queryByRole("button", { name: "Create a new account" })).toBeNull();
			}
		},
	);
	it.each([true, false])(
		"reviews an existing no-email credential with emailEnabled=%s without creation",
		async (emailEnabled) => {
			const { client } = controlledClient({ status: "signed-out", session: null });
			const auth = adapter();
			vi.mocked(auth.signInWithPasskey!).mockResolvedValue(user);
			const approve = vi.fn();
			const close = vi.fn();
			render(
				<VegakeyAccountSurface
					signInRequestKind="grant"
					client={client}
					emailAuth={auth}
					emailEnabled={emailEnabled}
					requestedPermissions={[]}
					onApproveSignIn={approve}
					onClose={close}
				/>,
			);
			fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
			await screen.findByRole("heading", { name: "Authorize this app" });
			expect(auth.signInWithPasskey).toHaveBeenCalledOnce();
			expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
			expect(client.signIn).not.toHaveBeenCalled();
			expect(approve).not.toHaveBeenCalled();
			expect(close).not.toHaveBeenCalled();
			fireEvent.click(screen.getByRole("button", { name: "Approve" }));
			await waitFor(() => expect(close).toHaveBeenCalledOnce());
			expect(approve).toHaveBeenCalledWith({ method: "account", user }, expect.any(AbortSignal));
			expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
		},
	);
});

describe("explicit cookie passkey entry", () => {
	const user = { id: "immediate-account", email: null, name: "Your account" };
	function adapter(): EmailAuthAdapter {
		return {
			start: vi.fn(),
			verify: vi.fn(),
			password: vi.fn(),
			getSessionSnapshot: () => null,
			getSession: vi.fn(async () => user),
			signInWithPasskey: vi.fn(async () => user),
			createAccountWithPasskey: vi.fn(async () => user),
			tryImmediateSignIn: vi.fn(async () => ({ status: "not-completed" as const })),
		};
	}
	beforeEach(() => {
		vi.stubGlobal(
			"navigator",
			new Proxy(navigator, {
				get(target, key) {
					return key === "userActivation" ? { isActive: true } : Reflect.get(target, key, target);
				},
			}),
		);
	});
	afterEach(() => vi.unstubAllGlobals());
	it.each(["provider", "cookie"] as const)(
		"waits for provider restoration before showing %s sign-in actions",
		async (method) => {
			const { client, publish } = controlledClient({
				status: "signed-out",
				session: null,
				isRestoring: true,
			});
			const auth = adapter();
			render(
				<VegakeyAccountSurface
					client={client}
					emailAuth={method === "cookie" ? auth : undefined}
					emailEnabled={false}
				/>,
			);
			expect(screen.getByRole("status")).toHaveTextContent("Checking your account…");
			expect(screen.queryByRole("button", { name: "Continue with passkey" })).toBeNull();
			expect(client.signIn).not.toHaveBeenCalled();
			expect(auth.tryImmediateSignIn).not.toHaveBeenCalled();
			expect(auth.signInWithPasskey).not.toHaveBeenCalled();
			expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
			act(() => publish({ status: "signed-out", session: null }));
			expect(await screen.findByRole("button", { name: "Continue with passkey" })).toBeEnabled();
		},
	);
	it.each(["empty", "account"] as const)(
		"restores the account session for a demonstrator with a passkey routing hint and with %s cookie state",
		async (cookieState) => {
			const { client } = controlledClient({ status: "signed-out", session: null });
			const auth = adapter();
			let remembered: boolean | undefined;
			let restore!: (value: typeof user | null) => void;
			auth.hasRememberedPasskey = () => remembered;
			auth.restoreSession = vi.fn(
				() =>
					new Promise<typeof user | null>((resolve) => {
						restore = (value) => {
							remembered = value !== null;
							resolve(value);
						};
					}),
			);
			render(
				<VegakeyAccountSurface
					signInRequestKind="grant"
					client={client}
					emailAuth={auth}
					demonstrator
					requestedPermissions={[]}
				/>,
			);
			await waitFor(() => expect(auth.restoreSession).toHaveBeenCalledOnce());
			expect(screen.queryByRole("button", { name: "Use an existing passkey" })).toBeNull();
			expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
			await act(async () => {
				restore(cookieState === "account" ? user : null);
			});
			if (cookieState === "empty")
				expect(await screen.findByRole("button", { name: "Continue with passkey" })).toBeEnabled();
			else await screen.findByRole("heading", { name: "Authorize this app" });
			expect(auth.tryImmediateSignIn).not.toHaveBeenCalled();
			expect(auth.signInWithPasskey).not.toHaveBeenCalled();
			expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
		},
	);
	it.each([true, false])(
		"fresh-browser Continue signs in with emailEnabled=%s",
		async (emailEnabled) => {
			const { client } = controlledClient({ status: "signed-out", session: null });
			const auth = adapter();
			auth.hasRememberedPasskey = () => false;
			render(
				<VegakeyAccountSurface client={client} emailAuth={auth} emailEnabled={emailEnabled} />,
			);
			expect(screen.queryByRole("button", { name: "Use an existing passkey" })).toBeNull();
			expect(screen.queryByRole("button", { name: "Create a new account" })).toBeNull();
			fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
			await screen.findByText("Signed in as Your account.");
			expect(auth.tryImmediateSignIn).toHaveBeenCalledOnce();
			expect(auth.signInWithPasskey).toHaveBeenCalledOnce();
			expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
		},
	);
	it.each([true, false])(
		"fresh-browser Continue cancellation never creates with emailEnabled=%s",
		async (emailEnabled) => {
			const { client } = controlledClient({ status: "signed-out", session: null });
			const auth = adapter();
			auth.hasRememberedPasskey = () => false;
			vi.mocked(auth.signInWithPasskey!).mockRejectedValue(
				new DOMException("Cancelled", "NotAllowedError"),
			);
			render(
				<VegakeyAccountSurface client={client} emailAuth={auth} emailEnabled={emailEnabled} />,
			);
			for (const attempt of [1, 2]) {
				fireEvent.click(await screen.findByRole("button", { name: "Continue with passkey" }));
				await waitFor(() =>
					expect(screen.getByRole("button", { name: "Continue with passkey" })).toBeEnabled(),
				);
				expect(auth.signInWithPasskey).toHaveBeenCalledTimes(attempt);
				expect(auth.tryImmediateSignIn).toHaveBeenCalledTimes(attempt);
				expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
			}
		},
	);
	it.each([false, true, undefined])(
		"keeps returning chooser cancellation on sign-in across retries with hint %s",
		async (remembered) => {
			const { client } = controlledClient({ status: "signed-out", session: null });
			const auth = adapter();
			auth.hasRememberedPasskey = () => remembered;
			vi.mocked(auth.signInWithPasskey!).mockRejectedValue(
				new DOMException("Cancelled", "NotAllowedError"),
			);
			render(<VegakeyAccountSurface client={client} emailAuth={auth} emailEnabled={false} />);
			for (const attempt of [1, 2]) {
				fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
				await screen.findByText("Passkey sign-in did not complete. Try again.");
				expect(screen.getByRole("button", { name: "Continue with passkey" })).toBeEnabled();
				expect(auth.tryImmediateSignIn).toHaveBeenCalledTimes(attempt);
				expect(auth.signInWithPasskey).toHaveBeenCalledTimes(attempt);
				expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
				expect(screen.queryByRole("heading", { name: "Authorize this app" })).toBeNull();
			}
		},
	);
	it.each(["cancel", "service-error"])(
		"keeps returning sign-in retryable after %s without offering registration",
		async (outcome) => {
			const { client } = controlledClient({ status: "signed-out", session: null });
			const auth = adapter();
			auth.hasRememberedPasskey = () => true;
			vi.mocked(auth.getSession).mockResolvedValue(null);
			vi.mocked(auth.signInWithPasskey!).mockRejectedValue(
				outcome === "cancel"
					? new DOMException("Cancelled", "NotAllowedError")
					: new Error("Account service unavailable"),
			);
			render(
				<VegakeyAccountSurface
					client={client}
					emailAuth={auth}
					emailEnabled={false}
					requestedPermissions={[VegakeyAccountPermission.UserId]}
				/>,
			);
			const signIn = await screen.findByRole("button", { name: "Continue with passkey" });
			expect(screen.queryByRole("button", { name: "Create a new account" })).toBeNull();
			fireEvent.click(signIn);
			await screen.findByRole("alert");
			expect(signIn).toBeEnabled();
			expect(screen.queryByRole("button", { name: "Create a new account" })).toBeNull();
			expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
			expect(screen.queryByRole("heading", { name: "Authorize this app" })).toBeNull();
			expect(auth.tryImmediateSignIn).toHaveBeenCalledOnce();
			expect(auth.signInWithPasskey).toHaveBeenCalledOnce();
		},
	);
	it("opens saved-key sign-in from Continue and reviews its identity", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const auth = adapter();
		auth.hasRememberedPasskey = () => false;
		render(
			<VegakeyAccountSurface
				signInRequestKind="grant"
				client={client}
				emailAuth={auth}
				emailEnabled={false}
				requestedPermissions={[]}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		await screen.findByRole("heading", { name: "Authorize this app" });
		expect(auth.signInWithPasskey).toHaveBeenCalledOnce();
		expect(auth.tryImmediateSignIn).toHaveBeenCalledOnce();
		expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
	});
	it("never offers account creation while email starts or awaits verification", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const auth = adapter();
		auth.hasRememberedPasskey = () => false;
		let finish!: (value: { next: "verification" }) => void;
		auth.start = vi.fn(
			() =>
				new Promise<{ next: "verification" }>((resolve) => {
					finish = resolve;
				}),
		);
		render(<VegakeyAccountSurface client={client} emailAuth={auth} />);
		expect(screen.queryByRole("button", { name: "Create a new account" })).toBeNull();
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: "person@example.test" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		expect(screen.queryByRole("button", { name: "Create a new account" })).toBeNull();
		await act(async () => {
			finish({ next: "verification" });
		});
		await screen.findByRole("heading", { name: "Check your email" });
		expect(screen.queryByRole("button", { name: "Create a new account" })).toBeNull();
		expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
	});

	it.each([true, false])(
		"never prompts on entry with emailEnabled=%s even during an active gesture",
		async (emailEnabled) => {
			const { client } = controlledClient({ status: "signed-out", session: null });
			const auth = adapter();
			render(
				<StrictMode>
					<VegakeyAccountSurface client={client} emailAuth={auth} emailEnabled={emailEnabled} />
				</StrictMode>,
			);
			await act(async () => {});
			expect(auth.tryImmediateSignIn).not.toHaveBeenCalled();
			expect(auth.signInWithPasskey).not.toHaveBeenCalled();
			expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
			expect(screen.queryByRole("button", { name: "Create a new account" })).toBeNull();
			expect(screen.queryByRole("alert")).toBeNull();
			fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
			await screen.findByText("Signed in as Your account.");
			expect(auth.signInWithPasskey).toHaveBeenCalledOnce();
			expect(auth.tryImmediateSignIn).toHaveBeenCalledOnce();
			expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
		},
	);
	it("keeps phone cancellation in sign-in without registration", async () => {
		const { client } = controlledClient({ status: "signed-out", session: null });
		const auth = {
			...adapter(),
			signInWithPhone: vi.fn(async () => {
				throw new DOMException("Cancelled", "NotAllowedError");
			}),
		};
		render(<VegakeyAccountSurface client={client} emailAuth={auth} emailEnabled={false} />);
		fireEvent.click(screen.getByRole("button", { name: "Use a phone" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("Phone sign-in did not complete");
		expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		await screen.findByText("Signed in as Your account.");
		expect(auth.signInWithPasskey).toHaveBeenCalledOnce();
		expect(auth.tryImmediateSignIn).toHaveBeenCalledOnce();
		expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
	});
	it.each(["unmount", "adapter", "method", "client", "email", "closed"] as const)(
		"aborts pending authentication and discards its result after %s replacement",
		async (change) => {
			const { client, publish } = controlledClient({ status: "signed-out", session: null });
			const auth = adapter();
			auth.getSession = vi.fn(async () => null);
			let finish!: (value: typeof user) => void;
			const ceremony = vi.fn(
				(_input: { signal: AbortSignal }) =>
					new Promise<typeof user>((resolve) => {
						finish = resolve;
					}),
			);
			auth.tryImmediateSignIn = vi.fn(async () => ({ status: "unsupported" as const }));
			auth.signInWithPasskey = ceremony;
			const props = { client, emailAuth: auth, emailEnabled: false, requestedPermissions: [] };
			const view = render(<VegakeyAccountSurface {...props} />);
			fireEvent.click(
				await screen.findByRole("button", {
					name: "Continue with passkey",
				}),
			);
			await waitFor(() => expect(ceremony).toHaveBeenCalledOnce());
			const signal = ceremony.mock.calls[0]![0].signal;
			expect(signal.aborted).toBe(false);
			if (change === "unmount") view.unmount();
			else if (change === "closed") act(() => publish({ status: "closed", session: null }));
			else if (change === "client")
				view.rerender(
					<VegakeyAccountSurface
						{...props}
						client={controlledClient({ status: "signed-out", session: null }).client}
					/>,
				);
			else if (change === "email") view.rerender(<VegakeyAccountSurface {...props} emailEnabled />);
			else {
				if (change === "method") {
					auth.signInWithPasskey = vi.fn(async () => user);
				}
				view.rerender(
					<VegakeyAccountSurface
						{...props}
						emailAuth={change === "adapter" ? { ...auth } : auth}
					/>,
				);
			}
			expect(signal.aborted).toBe(true);
			await act(async () => finish(user));
			expect(screen.queryByRole("heading", { name: "Authorize this app" })).toBeNull();
			expect(auth.tryImmediateSignIn).toHaveBeenCalledOnce();
			expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
		},
	);
});
