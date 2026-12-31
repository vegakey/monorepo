import { VegakeyAccountPermission } from "./accounts-permissions";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { VegakeyAccountClient, VegakeyAccountState } from "@vegakey/sdk";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { VegakeyAccountSurface } from "./accounts";
import type { VegakeyPaymentRequestDetails } from "./accounts-payment";
import type { VegakeyDevnetWallet } from "./accounts-devnet-wallet";
import { ACCOUNT_COMPLETION_CLOSE_MS, ACCOUNT_COMPLETION_HOLD_MS } from "./use-account-completion";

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

function paymentConfirmation() {
	let resolve!: () => void;
	let reject!: (error: Error) => void;
	const promise = new Promise<void>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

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
	it("closes through the standard completion delay only after confirmed success", async () => {
		vi.useFakeTimers();
		try {
			const confirmation = paymentConfirmation();
			const onClose = vi.fn();
			const onApprovePayment = vi.fn(
				(_request: VegakeyPaymentRequestDetails, _signal: AbortSignal, _onApproved: () => void) =>
					confirmation.promise,
			);
			render(
				<VegakeyAccountSurface
					client={client()}
					mode="payment-request"
					paymentRequest={{ ...request, funding: { status: "ready" } }}
					onApprovePayment={onApprovePayment}
					onClose={onClose}
				/>,
			);
			fireEvent.click(screen.getByRole("button", { name: "Pay 0.12 SOL" }));
			await act(async () => vi.advanceTimersByTimeAsync(2_000));
			expect(screen.getByRole("button", { name: "Approve with passkey…" })).toBeDisabled();
			expect(document.querySelector("[data-vegakey-account-completion]")).toBeNull();
			expect(screen.getByRole("button", { name: "Reject" })).toBeDisabled();
			expect(screen.getByRole("button", { name: "Copy full recipient" })).toBeDisabled();
			act(() => {
				onApprovePayment.mock.calls[0]![2]();
				onApprovePayment.mock.calls[0]![2]();
			});
			expect(screen.getByRole("status")).toHaveTextContent("Sending payment…");
			expect(onClose).not.toHaveBeenCalled();
			await act(async () => {
				confirmation.resolve();
				await confirmation.promise;
			});
			expect(screen.getByRole("status")).toHaveTextContent("Success");
			expect(onClose).not.toHaveBeenCalled();
			await act(async () => vi.advanceTimersByTimeAsync(ACCOUNT_COMPLETION_HOLD_MS));
			expect(document.querySelector('[data-vegakey-account-completion="closing"]')).toBeTruthy();
			expect(onClose).not.toHaveBeenCalled();
			await act(async () => vi.advanceTimersByTimeAsync(ACCOUNT_COMPLETION_CLOSE_MS));
			expect(onClose).toHaveBeenCalledOnce();
		} finally {
			vi.useRealTimers();
		}
	});

	it.each(["resolve", "reject"] as const)(
		"keeps a successor payment pending after a replaced request's stale %s",
		async (outcome) => {
			const previous = paymentConfirmation();
			const successor = paymentConfirmation();
			const onApprovePayment = vi
				.fn(
					(_request: VegakeyPaymentRequestDetails, _signal: AbortSignal, _onApproved: () => void) =>
						previous.promise,
				)
				.mockImplementationOnce(() => previous.promise)
				.mockImplementationOnce(() => successor.promise);
			const onClose = vi.fn();
			const props = {
				client: client(),
				mode: "payment-request" as const,
				demonstrator: true,
				onApprovePayment,
				onClose,
				paymentRequest: { ...request, funding: { status: "ready" as const } },
			};
			const view = render(<VegakeyAccountSurface {...props} />);
			fireEvent.click(screen.getByRole("button", { name: "Pay 0.12 SOL" }));
			view.rerender(
				<VegakeyAccountSurface
					{...props}
					paymentRequest={{ ...props.paymentRequest, amount: "0.25 SOL" }}
				/>,
			);
			expect(onApprovePayment.mock.calls[0]![1].aborted).toBe(true);
			expect(document.querySelector("[data-vegakey-account-completion]")).toBeNull();
			fireEvent.click(screen.getByRole("button", { name: "Pay 0.25 SOL" }));
			act(() => onApprovePayment.mock.calls[0]![2]());
			expect(screen.getByRole("button", { name: "Approve with passkey…" })).toBeDisabled();
			expect(document.querySelector("[data-vegakey-account-completion]")).toBeNull();
			act(() => onApprovePayment.mock.calls[1]![2]());
			await act(async () => {
				if (outcome === "resolve") previous.resolve();
				else previous.reject(new Error("Stale payment failure"));
				await previous.promise.catch(() => {});
			});
			expect(screen.getByRole("status")).toHaveTextContent("Sending payment…");
			expect(screen.queryByRole("alert")).not.toBeInTheDocument();
			expect(onClose).not.toHaveBeenCalled();
			expect(onApprovePayment.mock.calls[1]![1].aborted).toBe(false);
			await act(async () => {
				successor.resolve();
				await successor.promise;
			});
			expect(screen.getByRole("status")).toHaveTextContent("Success");
		},
	);

	it.each(["callback", "network", "provider", "identity"] as const)(
		"aborts pending feedback when the payment %s owner changes",
		async (owner) => {
			const confirmation = paymentConfirmation();
			const onApprovePayment = vi.fn(
				(_request: VegakeyPaymentRequestDetails, _signal: AbortSignal, _onApproved: () => void) =>
					confirmation.promise,
			);
			const provider = client();
			const props = {
				client: provider,
				mode: "payment-request" as const,
				paymentRequest: { ...request, funding: { status: "ready" as const } },
				network: "devnet" as const,
				onApprovePayment,
			};
			const view = render(<VegakeyAccountSurface {...props} />);
			fireEvent.click(screen.getByRole("button", { name: "Pay 0.12 SOL" }));
			view.rerender(
				<VegakeyAccountSurface
					{...props}
					{...(owner === "callback" ? { onApprovePayment: vi.fn(async () => {}) } : {})}
					{...(owner === "network" ? { network: "testnet" as const } : {})}
					{...(owner === "provider" ? { client: client() } : {})}
					{...(owner === "identity"
						? {
								emailAuth: {
									getSession: vi.fn(async () => null),
									start: vi.fn(async () => ({ next: "verification" as const })),
									verify: vi.fn(async () => {}),
									password: vi.fn(async () => {}),
								},
							}
						: {})}
				/>,
			);
			expect(onApprovePayment.mock.calls[0]![1].aborted).toBe(true);
			act(() => onApprovePayment.mock.calls[0]![2]());
			expect(document.querySelector("[data-vegakey-account-completion]")).toBeNull();
			await act(async () => {
				confirmation.resolve();
				await confirmation.promise;
			});
			expect(document.querySelector("[data-vegakey-account-completion]")).toBeNull();
			expect(screen.getByRole("button", { name: "Pay 0.12 SOL" })).toBeEnabled();
		},
	);

	it.each(["resolve", "reject"] as const)(
		"aborts on unmount and leaves a new surface untouched by stale %s",
		async (outcome) => {
			const confirmation = paymentConfirmation();
			const onClose = vi.fn();
			const onApprovePayment = vi.fn(
				(_request: VegakeyPaymentRequestDetails, _signal: AbortSignal, _onApproved: () => void) =>
					confirmation.promise,
			);
			const props = {
				client: client(),
				mode: "payment-request" as const,
				paymentRequest: { ...request, funding: { status: "ready" as const } },
				onApprovePayment,
				onClose,
			};
			const view = render(<VegakeyAccountSurface {...props} />);
			fireEvent.click(screen.getByRole("button", { name: "Pay 0.12 SOL" }));
			view.unmount();
			expect(onApprovePayment.mock.calls[0]![1].aborted).toBe(true);
			render(<VegakeyAccountSurface {...props} />);
			act(() => onApprovePayment.mock.calls[0]![2]());
			expect(document.querySelector("[data-vegakey-account-completion]")).toBeNull();
			await act(async () => {
				if (outcome === "resolve") confirmation.resolve();
				else confirmation.reject(new Error("Retired failure"));
				await confirmation.promise.catch(() => {});
			});
			expect(document.querySelector("[data-vegakey-account-completion]")).toBeNull();
			expect(screen.queryByRole("alert")).not.toBeInTheDocument();
			expect(screen.getByRole("button", { name: "Pay 0.12 SOL" })).toBeEnabled();
			expect(onClose).not.toHaveBeenCalled();
		},
	);

	it("retires approval when a same-session-id provider changes account identity", async () => {
		const confirmation = paymentConfirmation();
		const onApprovePayment = vi.fn(
			(_request: VegakeyPaymentRequestDetails, _signal: AbortSignal) => confirmation.promise,
		);
		let state: VegakeyAccountState = {
			status: "signed-in",
			session: {
				id: "shared-session-id",
				expiresAt: 4_000_000_000_000,
				account: { id: "account-1", address: request.recipient, chain: "solana:devnet" },
			},
		};
		const provider = { ...client(), getState: () => state };
		const props = {
			client: provider,
			mode: "payment-request" as const,
			paymentRequest: { ...request, funding: { status: "ready" as const } },
			onApprovePayment,
		};
		const view = render(<VegakeyAccountSurface {...props} />);
		fireEvent.click(screen.getByRole("button", { name: "Pay 0.12 SOL" }));
		state = {
			...state,
			session: { ...state.session!, account: { ...state.session!.account, id: "account-2" } },
		};
		view.rerender(<VegakeyAccountSurface {...props} />);
		expect(onApprovePayment.mock.calls[0]![1].aborted).toBe(true);
		await act(async () => {
			confirmation.resolve();
			await confirmation.promise;
		});
		expect(document.querySelector("[data-vegakey-account-completion]")).toBeNull();
		expect(screen.getByRole("button", { name: "Pay 0.12 SOL" })).toBeEnabled();
	});

	it("retires confirmed feedback and its dismissal when the request changes", async () => {
		vi.useFakeTimers();
		try {
			const onClose = vi.fn();
			const props = {
				client: client(),
				mode: "payment-request" as const,
				paymentRequest: { ...request, funding: { status: "ready" as const } },
				onApprovePayment: vi.fn(async () => {}),
				onClose,
			};
			const view = render(<VegakeyAccountSurface {...props} />);
			await act(async () => fireEvent.click(screen.getByRole("button", { name: "Pay 0.12 SOL" })));
			expect(screen.getByRole("status")).toHaveTextContent("Success");
			view.rerender(
				<VegakeyAccountSurface
					{...props}
					paymentRequest={{ ...props.paymentRequest, id: "order-2" }}
				/>,
			);
			await act(async () => vi.advanceTimersByTimeAsync(2_000));
			expect(screen.queryByRole("status")).not.toBeInTheDocument();
			expect(screen.getByRole("button", { name: "Pay 0.12 SOL" })).toBeEnabled();
			expect(onClose).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it("executes an explicit handler in a demonstrator and waits for confirmation only once", async () => {
		let confirm!: () => void;
		const confirmation = new Promise<void>((resolve) => {
			confirm = resolve;
		});
		const onApprovePayment = vi.fn(
			(_request: VegakeyPaymentRequestDetails, _signal: AbortSignal, _onApproved: () => void) =>
				confirmation,
		);
		render(
			<VegakeyAccountSurface
				client={client()}
				mode="payment-request"
				paymentRequest={{ ...request, funding: { status: "ready" } }}
				demonstrator
				network="devnet"
				onApprovePayment={onApprovePayment}
			/>,
		);
		expect(onApprovePayment).not.toHaveBeenCalled();
		const pay = screen.getByRole("button", { name: "Pay 0.12 SOL" });
		const review = pay.closest("[aria-busy]");
		act(() => {
			fireEvent.click(pay);
			fireEvent.click(pay);
		});
		expect(onApprovePayment).toHaveBeenCalledExactlyOnceWith(
			{ ...request, networkLabel: "Solana Devnet", funding: { status: "ready" } },
			expect.any(AbortSignal),
			expect.any(Function),
		);
		expect(screen.getByRole("button", { name: "Approve with passkey…" })).toBeDisabled();
		expect(document.querySelector("[data-vegakey-account-completion]")).toBeNull();
		act(() => onApprovePayment.mock.calls[0]![2]());
		expect(screen.getByRole("status")).toHaveTextContent("Sending payment…");
		expect(screen.queryByRole("button", { name: "Paying…" })).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Reject" })).not.toBeInTheDocument();
		const presentation = pay.closest("[inert]");
		expect(presentation).toHaveAttribute("aria-hidden", "true");
		expect(pay).toBeInTheDocument();
		expect(document.querySelector('[data-vegakey-account-completion-mark="loading"]')).toBeTruthy();
		expect(screen.queryByText("Payment sent.")).not.toBeInTheDocument();
		expect(screen.queryByText(/Payment preview complete/)).not.toBeInTheDocument();
		await act(async () => {
			confirm();
			await confirmation;
		});
		expect(screen.getByRole("status")).toHaveTextContent("Success");
		expect(document.querySelector('[data-vegakey-account-completion="success"]')).toBeTruthy();
		expect(review).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Pay 0.12 SOL" })).not.toBeInTheDocument();
		expect(onApprovePayment).toHaveBeenCalledOnce();
	});

	it("blocks payment while the real handler's wallet is loading", async () => {
		const provider = client();
		const onApprovePayment = vi.fn().mockResolvedValue(undefined);
		const props = {
			client: provider,
			mode: "payment-request" as const,
			paymentRequest: { ...request, funding: { status: "ready" as const } },
			demonstrator: true,
			network: "devnet" as const,
			onApprovePayment,
		};
		const view = render(<VegakeyAccountSurface {...props} loading />);
		fireEvent.click(screen.getByRole("button", { name: "Pay 0.12 SOL" }));
		expect(screen.getByRole("button", { name: "Pay 0.12 SOL" })).toBeDisabled();
		expect(onApprovePayment).not.toHaveBeenCalled();
		expect(screen.queryByText(/Payment (sent|preview complete)/)).not.toBeInTheDocument();
		view.rerender(<VegakeyAccountSurface {...props} />);
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Pay 0.12 SOL" })));
		expect(onApprovePayment).toHaveBeenCalledOnce();
		expect(screen.getByRole("status")).toHaveTextContent("Success");
	});

	it("shows the real wallet error without completing a demonstrator payment", async () => {
		const onApprovePayment = vi.fn().mockRejectedValue(new Error("Wallet is not ready to send."));
		render(
			<VegakeyAccountSurface
				client={client()}
				mode="payment-request"
				paymentRequest={{ ...request, funding: { status: "ready" } }}
				demonstrator
				network="devnet"
				onApprovePayment={onApprovePayment}
			/>,
		);
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Pay 0.12 SOL" })));
		expect(screen.getByRole("alert")).toHaveTextContent("Wallet is not ready to send.");
		expect(screen.getByRole("button", { name: "Pay 0.12 SOL" })).toBeEnabled();
		expect(document.querySelector("[data-vegakey-account-completion]")).toBeNull();
		expect(screen.queryByText(/Payment (sent|preview complete)/)).not.toBeInTheDocument();
		expect(onApprovePayment).toHaveBeenCalledOnce();
	});

	it.each([false, true])(
		"returns to review on failure and ignores stale approval during retry (already approved: %s)",
		async (alreadyApproved) => {
			const previous = paymentConfirmation();
			const successor = paymentConfirmation();
			const onApprovePayment = vi
				.fn(
					(_request: VegakeyPaymentRequestDetails, _signal: AbortSignal, _onApproved: () => void) =>
						successor.promise,
				)
				.mockImplementationOnce(() => previous.promise);
			const onClose = vi.fn();
			render(
				<VegakeyAccountSurface
					client={client()}
					mode="payment-request"
					paymentRequest={{ ...request, funding: { status: "ready" } }}
					onApprovePayment={onApprovePayment}
					onClose={onClose}
				/>,
			);
			const pay = screen.getByRole("button", { name: "Pay 0.12 SOL" });
			fireEvent.click(pay);
			const staleApproval = onApprovePayment.mock.calls[0]![2];
			if (alreadyApproved) {
				act(() => staleApproval());
				expect(screen.getByRole("status")).toHaveTextContent("Sending payment…");
				expect(pay.closest("[inert]")).toHaveAttribute("aria-hidden", "true");
			}
			await act(async () => {
				previous.reject(new Error("Passkey or payment cancelled"));
				await previous.promise.catch(() => {});
			});
			act(() => staleApproval());
			expect(screen.getByRole("alert")).toHaveTextContent("Passkey or payment cancelled");
			expect(document.querySelector("[data-vegakey-account-completion]")).toBeNull();
			expect(pay.closest("[inert]")).toBeNull();
			expect(screen.getByRole("button", { name: "Pay 0.12 SOL" })).toBeEnabled();
			expect(screen.getByRole("button", { name: "Reject" })).toBeEnabled();
			fireEvent.click(screen.getByRole("button", { name: "Pay 0.12 SOL" }));
			act(() => staleApproval());
			expect(screen.getByRole("button", { name: "Approve with passkey…" })).toBeDisabled();
			expect(document.querySelector("[data-vegakey-account-completion]")).toBeNull();
			act(() => onApprovePayment.mock.calls[1]![2]());
			expect(screen.getByRole("status")).toHaveTextContent("Sending payment…");
			expect(onClose).not.toHaveBeenCalled();
			await act(async () => {
				successor.resolve();
				await successor.promise;
			});
			expect(screen.getByRole("status")).toHaveTextContent("Success");
		},
	);

	it.each(["resolve", "reject"] as const)(
		"aborts a real approval when the surface becomes unavailable and ignores stale %s",
		async (outcome) => {
			let resolve!: () => void;
			let reject!: (error: Error) => void;
			const confirmation = new Promise<void>((yes, no) => {
				resolve = yes;
				reject = no;
			});
			const onApprovePayment = vi.fn(
				(_request: VegakeyPaymentRequestDetails, _signal: AbortSignal) => confirmation,
			);
			const props = {
				client: client(),
				mode: "payment-request" as const,
				paymentRequest: { ...request, funding: { status: "ready" as const } },
				demonstrator: true,
				network: "devnet" as const,
				onApprovePayment,
			};
			const view = render(<VegakeyAccountSurface {...props} />);
			fireEvent.click(screen.getByRole("button", { name: "Pay 0.12 SOL" }));
			view.rerender(<VegakeyAccountSurface {...props} loading />);
			expect(onApprovePayment.mock.calls[0]![1].aborted).toBe(true);
			await act(async () => {
				if (outcome === "resolve") resolve();
				else reject(new Error("Stale wallet failure"));
				await confirmation.catch(() => {});
			});
			fireEvent.click(screen.getByRole("button", { name: "Pay 0.12 SOL" }));
			expect(onApprovePayment).toHaveBeenCalledOnce();
			expect(screen.queryByRole("alert")).not.toBeInTheDocument();
			expect(screen.queryByText(/Payment (sent|preview complete)/)).not.toBeInTheDocument();
			expect(screen.getByRole("button", { name: "Pay 0.12 SOL" })).toBeDisabled();
		},
	);

	it("keeps a demonstrator without an execution handler as a safe preview", async () => {
		render(
			<VegakeyAccountSurface
				client={client()}
				mode="payment-request"
				paymentRequest={{ ...request, funding: { status: "ready" } }}
				demonstrator
				network="devnet"
			/>,
		);
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Pay 0.12 SOL" })));
		expect(screen.getByRole("status")).toHaveTextContent(
			"Payment preview complete. No funds were sent.",
		);
	});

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
