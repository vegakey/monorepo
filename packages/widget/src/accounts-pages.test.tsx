import { VegakeyAccountPermission } from "./accounts-permissions";
import { fireEvent, render, screen } from "@testing-library/react";
import type { VegakeyAccountClient, VegakeyAccountState } from "@vegakey/sdk";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { VegakeyAccountSurface } from "./accounts";
import type { VegakeyPaymentRequestDetails } from "./accounts-payment";
import type { VegakeyDevnetWallet } from "./accounts-devnet-wallet";

const devnetWallet = (): VegakeyDevnetWallet => ({
	address: "So11111111111111111111111111111111111111112",
	getBalance: vi.fn(async () => 1_000_000_000n),
	getSession: vi.fn(async () => ({ status: "none" as const })),
	requestAirdrop: vi.fn(async () => "signature"),
	sendSol: vi.fn(async () => "signature"),
});

describe("explicit Devnet wallet", () => {
	it("renders a real Cuer destination independently of account authentication", () => {
		const wallet = devnetWallet();
		render(
			<VegakeyAccountSurface
				client={client()}
				mode="account"
				demonstrator
				demonstratorPage="receive"
				network="devnet"
				devnetWallet={wallet}
			/>,
		);
		expect(screen.getByRole("img", { name: "SOL receiving address QR code" })).toHaveAttribute(
			"data-value",
			`solana:${wallet.address}`,
		);
		expect(screen.getByRole("button", { name: "Copy address" })).toBeInTheDocument();
		fireEvent(window, new Event("focus"));
		expect(wallet.getBalance).not.toHaveBeenCalled();
		expect(wallet.getSession).not.toHaveBeenCalled();
		expect(wallet.sendSol).not.toHaveBeenCalled();
		expect(screen.queryByRole("button", { name: /^Send/ })).toBeNull();
		expect(screen.queryByRole("region", { name: /wallet|On-chain session/i })).toBeNull();
		expect(screen.queryByText("Total balance")).toBeNull();
	});

	it.each(["mainnet", "testnet", "localnet", undefined] as const)(
		"ignores the test wallet on %s",
		(network) => {
			const wallet = devnetWallet();
			render(
				<VegakeyAccountSurface
					client={client()}
					mode="account"
					demonstrator
					demonstratorPage="receive"
					network={network}
					devnetWallet={wallet}
				/>,
			);
			expect(screen.queryByRole("img", { name: "SOL receiving address QR code" })).toBeNull();
			expect(wallet.getBalance).not.toHaveBeenCalled();
		},
	);

	it("ignores a test adapter outside demonstrator mode", () => {
		const wallet = devnetWallet();
		render(
			<VegakeyAccountSurface
				client={client()}
				mode="account"
				network="devnet"
				devnetWallet={wallet}
			/>,
		);
		expect(screen.queryByText(wallet.address)).not.toBeInTheDocument();
		expect(wallet.getBalance).not.toHaveBeenCalled();
	});
});

describe("explicit Localnet wallet", () => {
	it("keeps Localnet receiving focused and restores account controls on Done", async () => {
		const wallet = devnetWallet();
		render(
			<VegakeyAccountSurface
				client={client()}
				mode="account"
				demonstrator
				demonstratorPage="receive"
				network="localnet"
				localnetWallet={wallet}
			/>,
		);
		expect(screen.getByRole("img", { name: "SOL receiving address QR code" })).toHaveAttribute(
			"data-value",
			`solana:${wallet.address}`,
		);
		expect(screen.queryByRole("region", { name: "Localnet wallet" })).toBeNull();
		expect(wallet.getBalance).not.toHaveBeenCalled();
		expect(screen.getByRole("cell", { name: /^Solana Localnet$/ })).toBeVisible();
		expect(document.querySelector('[aria-label="Network: Solana Localnet"]')).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Done" }));
		await screen.findByText("1 SOL");
		expect(screen.getByRole("region", { name: "Localnet wallet" })).toBeVisible();
		expect(screen.getByRole("heading", { name: /^Your account$/ })).toBeVisible();
		expect(screen.queryByText("Your wallet on Solana Localnet.")).toBeNull();
	});

	it("selects only the adapter for the requested network", async () => {
		const local = devnetWallet();
		const devnet = devnetWallet();
		const provider = client();
		const view = render(
			<VegakeyAccountSurface
				client={provider}
				mode="account"
				demonstrator
				network="localnet"
				localnetWallet={local}
				devnetWallet={devnet}
			/>,
		);
		await screen.findByText("1 SOL");
		expect(screen.getByRole("region", { name: "Localnet wallet" })).toBeVisible();
		expect(local.getBalance).toHaveBeenCalledOnce();
		expect(devnet.getBalance).not.toHaveBeenCalled();
		view.rerender(
			<VegakeyAccountSurface
				client={provider}
				mode="account"
				demonstrator
				network="devnet"
				localnetWallet={local}
				devnetWallet={devnet}
			/>,
		);
		await screen.findByText("1 SOL");
		expect(screen.getByRole("region", { name: "Devnet wallet" })).toBeVisible();
		expect(devnet.getBalance).toHaveBeenCalledOnce();
		expect(local.getBalance).toHaveBeenCalledOnce();
	});

	it.each(["mainnet", "testnet", "devnet", undefined] as const)(
		"ignores the local adapter and error on %s",
		(network) => {
			const wallet = devnetWallet();
			render(
				<VegakeyAccountSurface
					client={client()}
					mode="account"
					demonstrator
					demonstratorPage="receive"
					network={network}
					localnetWallet={wallet}
					localnetWalletError="Local RPC failed"
				/>,
			);
			expect(screen.queryByRole("img", { name: "SOL receiving address QR code" })).toBeNull();
			expect(screen.queryByText("Local RPC failed")).toBeNull();
			expect(wallet.getBalance).not.toHaveBeenCalled();
		},
	);

	it("ignores the local adapter and error outside demonstrator mode", () => {
		const wallet = devnetWallet();
		render(
			<VegakeyAccountSurface
				client={client()}
				mode="account"
				network="localnet"
				localnetWallet={wallet}
				localnetWalletError="Local RPC failed"
			/>,
		);
		expect(screen.queryByRole("region", { name: "Localnet wallet" })).toBeNull();
		expect(screen.queryByText("Local RPC failed")).toBeNull();
		expect(wallet.getBalance).not.toHaveBeenCalled();
	});

	it("ignores local wallet authority with a provider session and displays its network", () => {
		const providerState: VegakeyAccountState = {
			status: "signed-in",
			session: {
				id: "provider",
				expiresAt: 4_000_000_000_000,
				account: {
					id: "provider-account",
					address: "11111111111111111111111111111111",
					chain: "solana:devnet",
				},
			},
		};
		const provider = client();
		provider.getState = () => providerState;
		const wallet = devnetWallet();
		render(
			<VegakeyAccountSurface
				client={provider}
				mode="account"
				demonstrator
				demonstratorPage="receive"
				network="localnet"
				localnetWallet={wallet}
				localnetWalletError="Local RPC failed"
			/>,
		);
		expect(screen.queryByRole("region", { name: "Localnet wallet" })).toBeNull();
		expect(screen.queryByText("Local RPC failed")).toBeNull();
		expect(document.querySelector('[aria-label="Network: Solana Devnet"]')).toBeTruthy();
		expect(wallet.getBalance).not.toHaveBeenCalled();
	});

	it("shows initialization errors only in the explicit Localnet demonstrator", () => {
		render(
			<VegakeyAccountSurface
				client={client()}
				mode="account"
				demonstrator
				network="localnet"
				localnetWalletError="Local RPC failed"
				devnetWalletError="Devnet RPC failed"
			/>,
		);
		expect(screen.getByRole("alert")).toHaveTextContent("Local RPC failed");
		expect(screen.queryByText("Devnet RPC failed")).toBeNull();
	});
});

describe("explicit Testnet wallet", () => {
	it("uses only Testnet for account controls, deposit and the receive QR", async () => {
		const testnet = { ...devnetWallet(), address: "So11111111111111111111111111111111111111112" };
		const devnet = devnetWallet();
		const local = devnetWallet();
		render(
			<VegakeyAccountSurface
				client={client()}
				mode="account"
				demonstrator
				network="testnet"
				testnetWallet={testnet}
				devnetWallet={devnet}
				localnetWallet={local}
			/>,
		);
		expect(screen.getByRole("region", { name: "Testnet wallet" })).toBeVisible();
		await screen.findByText("1 SOL");
		fireEvent.click(screen.getByRole("button", { name: "Deposit" }));
		fireEvent.click(screen.getByRole("button", { name: /^Solana/ }));
		expect(screen.getByRole("img", { name: "SOL receiving address QR code" })).toHaveAttribute(
			"data-value",
			`solana:${testnet.address}`,
		);
		expect(screen.getByRole("cell", { name: /^Solana Testnet$/ })).toBeVisible();
		expect(screen.queryByRole("region", { name: "Testnet wallet" })).toBeNull();
		expect(testnet.getBalance).toHaveBeenCalledOnce();
		expect(devnet.getBalance).not.toHaveBeenCalled();
		expect(local.getBalance).not.toHaveBeenCalled();
	});

	it.each(["mainnet", "devnet", "localnet", undefined] as const)(
		"ignores the Testnet adapter and error on %s",
		(network) => {
			const wallet = devnetWallet();
			render(
				<VegakeyAccountSurface
					client={client()}
					mode="account"
					demonstrator
					demonstratorPage="receive"
					network={network}
					testnetWallet={wallet}
					testnetWalletError="Testnet RPC failed"
				/>,
			);
			expect(screen.queryByRole("img", { name: "SOL receiving address QR code" })).toBeNull();
			expect(screen.queryByText("Testnet RPC failed")).toBeNull();
			expect(wallet.getBalance).not.toHaveBeenCalled();
		},
	);

	it("ignores Testnet adapters and errors outside demonstrator mode", () => {
		const wallet = devnetWallet();
		render(
			<VegakeyAccountSurface
				client={client()}
				mode="account"
				network="testnet"
				testnetWallet={wallet}
				testnetWalletError="Testnet RPC failed"
			/>,
		);
		expect(screen.queryByRole("region", { name: "Testnet wallet" })).toBeNull();
		expect(screen.queryByText("Testnet RPC failed")).toBeNull();
		expect(wallet.getBalance).not.toHaveBeenCalled();
	});

	it.each([false, true])(
		"provider address and network win with demonstrator=%s",
		(demonstrator) => {
			const wallet = devnetWallet();
			const provider = client();
			const providerState: VegakeyAccountState = {
				status: "signed-in",
				session: {
					id: "provider",
					expiresAt: 4_000_000_000_000,
					account: {
						id: "provider-account",
						address: "11111111111111111111111111111111",
						chain: "solana:mainnet",
					},
				},
			};
			provider.getState = () => providerState;
			render(
				<VegakeyAccountSurface
					client={provider}
					mode="account"
					network="testnet"
					demonstrator={demonstrator}
					demonstratorPage="receive"
					testnetWallet={wallet}
					testnetWalletError="Testnet RPC failed"
				/>,
			);
			if (!demonstrator) {
				fireEvent.click(screen.getByRole("button", { name: "Deposit" }));
				fireEvent.click(screen.getByRole("button", { name: /^Solana/ }));
			}
			if (demonstrator) {
				expect(screen.queryByRole("img", { name: "SOL receiving address QR code" })).toBeNull();
			} else {
				expect(screen.getByRole("img", { name: "SOL receiving address QR code" })).toHaveAttribute(
					"data-value",
					"solana:11111111111111111111111111111111",
				);
			}
			expect(screen.getByRole("cell", { name: /^Solana Mainnet$/ })).toBeVisible();
			expect(screen.queryByRole("button", { name: "Request 1 test SOL" })).toBeNull();
			expect(screen.queryByText("Testnet RPC failed")).toBeNull();
			expect(wallet.getBalance).not.toHaveBeenCalled();
		},
	);

	it("shows initialization errors only for the requested Testnet demo", () => {
		render(
			<VegakeyAccountSurface
				client={client()}
				mode="account"
				demonstrator
				network="testnet"
				testnetWalletError="Testnet RPC failed"
				devnetWalletError="Devnet RPC failed"
				localnetWalletError="Local RPC failed"
			/>,
		);
		expect(screen.getByRole("alert")).toHaveTextContent("Testnet RPC failed");
		expect(screen.queryByText("Devnet RPC failed")).toBeNull();
		expect(screen.queryByText("Local RPC failed")).toBeNull();
	});

	it("ignores every browser test wallet and faucet on Mainnet", () => {
		const wallets = [devnetWallet(), devnetWallet(), devnetWallet()];
		render(
			<VegakeyAccountSurface
				client={client()}
				mode="account"
				demonstrator
				network="mainnet"
				demonstratorPage="receive"
				devnetWallet={wallets[0]}
				localnetWallet={wallets[1]}
				testnetWallet={wallets[2]}
				devnetWalletError="Devnet failed"
				localnetWalletError="Local failed"
				testnetWalletError="Testnet failed"
			/>,
		);
		expect(screen.queryByRole("img", { name: "SOL receiving address QR code" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Request 1 test SOL" })).toBeNull();
		expect(screen.queryByRole("alert")).toBeNull();
		for (const wallet of wallets) expect(wallet.getBalance).not.toHaveBeenCalled();
	});
});

vi.mock("skullet/react", () => ({
	SkulletProvider: ({ children }: { children: ReactNode }) => children,
	Skeleton: ({ children }: { children: ReactNode }) => children,
}));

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
const request: VegakeyPaymentRequestDetails = {
	id: "order-1",
	amount: "0.12 SOL",
	currency: "SOL",
	recipient: "11111111111111111111111111111111",
	accountLabel: "alex@example.com",
	networkLabel: "Solana Mainnet",
	funding: { status: "required", shortfall: "0.12 SOL" },
};
const permissions = [VegakeyAccountPermission.UserId];

describe("direct account page previews", () => {
	it("does not bypass real sign-in when a demo review page is supplied", () => {
		render(
			<VegakeyAccountSurface
				client={client()}
				demonstratorPage="email-review"
				requestedPermissions={permissions}
			/>,
		);
		expect(screen.queryByRole("heading", { name: "Authorize this app" })).toBeNull();
		expect(screen.queryByText("alex@example.com")).toBeNull();
	});
	it("shows sample email identity and static permissions only in demonstrator mode", () => {
		render(
			<VegakeyAccountSurface
				signInRequestKind="grant"
				client={client()}
				demonstrator
				demonstratorPage="email-review"
				requestedPermissions={permissions}
			/>,
		);
		expect(screen.getByRole("heading", { name: "Authorize this app" })).toBeTruthy();
		expect(screen.getByText("alex@example.com")).toBeTruthy();
		expect(screen.getByText("User ID")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Permissions" })).toBeNull();
	});
	it("shows an empty receive page and returns to account management", () => {
		render(
			<VegakeyAccountSurface
				client={client()}
				mode="account"
				demonstrator
				demonstratorPage="receive"
				network="devnet"
			/>,
		);
		expect(screen.getByRole("heading", { name: "Receive funds" })).toBeTruthy();
		expect(screen.queryByRole("img", { name: "SOL receiving address QR code" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Done" }));
		expect(screen.getByRole("button", { name: "Deposit" })).toBeTruthy();
	});
});

describe("account payment page integration", () => {
	it("fails visibly when the host has not supplied a request", () => {
		render(<VegakeyAccountSurface client={client()} mode="payment-request" />);
		expect(screen.getByRole("alert").textContent).toContain("No payment request supplied");
	});
	it("opens native SOL deposits and returns to the payment request", () => {
		render(
			<VegakeyAccountSurface
				client={client()}
				mode="payment-request"
				paymentRequest={request}
				demonstrator
				network="devnet"
			/>,
		);
		expect(screen.getByText("0.12 SOL")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Deposit" }));
		expect(screen.getByRole("heading", { name: "Deposit" })).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
		expect(screen.getByRole("heading", { name: "Payment request" })).toBeTruthy();
		expect(document.activeElement).toBe(screen.getByRole("button", { name: "Deposit" }));
	});
	it("requires the host funding flow for non-SOL payments", () => {
		render(
			<VegakeyAccountSurface
				client={client()}
				mode="payment-request"
				paymentRequest={{ ...request, currency: "USDC" }}
				network="devnet"
			/>,
		);
		expect((screen.getByRole("button", { name: "Deposit" }) as HTMLButtonElement).disabled).toBe(
			true,
		);
	});
	it("uses a supplied funding handler and the surface network", () => {
		const deposit = vi.fn();
		render(
			<VegakeyAccountSurface
				client={client()}
				mode="payment-request"
				paymentRequest={request}
				network="devnet"
				onDeposit={deposit}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Deposit" }));
		expect(deposit).toHaveBeenCalledOnce();
		expect(screen.queryByText("Solana Mainnet")).toBeNull();
	});
});
