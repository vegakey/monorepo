// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { VegakeyDevnetWallet, VegakeyPaymentRequestDetails } from "@vegakey/widget";
import { invalidateAccountWalletDisplay } from "@vegakey/widget";
import { approvePlaygroundPayment } from "./account-payment";
import { PLAYGROUND_SEND_RECIPIENT } from "./playground-recipient";

vi.mock("@vegakey/widget", () => ({ invalidateAccountWalletDisplay: vi.fn() }));

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

function fixture(network: "devnet" | "localnet" = "devnet") {
	const request: VegakeyPaymentRequestDetails = {
		id: "playground-payment",
		amount: "0.12 SOL",
		currency: "SOL",
		recipient: PLAYGROUND_SEND_RECIPIENT,
		accountLabel: "Playground account",
		networkLabel: network,
		funding: { status: "ready" },
	};
	const wallet: VegakeyDevnetWallet = {
		address: "wallet",
		network,
		getBalance: vi.fn(async () => 1_000_000_000n),
		requestAirdrop: vi.fn(async () => "airdrop"),
		getPendingTransaction: vi.fn(async () => null),
		acknowledgeTransaction: vi.fn(async () => {}),
		resumeTransaction: vi.fn(async () => {}),
		sendSol: vi.fn(async () => "confirmed-signature"),
	};
	const controller = new AbortController();
	const input = {
		request,
		wallet,
		network,
		signal: controller.signal,
		isCurrent: vi.fn(() => true),
	};
	return { wallet, request, controller, input };
}

beforeEach(() => vi.clearAllMocks());

describe("explicit playground payment approval", () => {
	it("forwards approval feedback only when the wallet approves and the payment is current", async () => {
		const { input, wallet } = fixture();
		let approved!: () => void;
		const confirmation = deferred<string>();
		vi.mocked(wallet.sendSol).mockImplementation(({ onApproved }) => {
			approved = onApproved!;
			return confirmation.promise;
		});
		const onApproved = vi.fn();
		const result = approvePlaygroundPayment({ ...input, onApproved });
		await vi.waitFor(() => expect(wallet.sendSol).toHaveBeenCalledOnce());
		expect(onApproved).not.toHaveBeenCalled();
		approved();
		expect(onApproved).toHaveBeenCalledOnce();
		input.isCurrent.mockReturnValue(false);
		expect(() => approved()).toThrow("Your account or payment request changed");
		expect(onApproved).toHaveBeenCalledOnce();
		confirmation.resolve("confirmed-signature");
		await expect(result).rejects.toThrow("Your account or payment request changed");
	});

	it.each(["devnet", "localnet"] as const)(
		"sends exactly 0.12 SOL once on %s after approval",
		async (network) => {
			const { input, wallet } = fixture(network);
			expect(wallet.sendSol).not.toHaveBeenCalled();
			await expect(approvePlaygroundPayment(input)).resolves.toBeUndefined();
			expect(wallet.getPendingTransaction).toHaveBeenCalledExactlyOnceWith(input.signal);
			expect(wallet.sendSol).toHaveBeenCalledExactlyOnceWith({
				recipient: PLAYGROUND_SEND_RECIPIENT,
				amount: "0.12",
				signal: input.signal,
			});
			expect(invalidateAccountWalletDisplay).toHaveBeenCalledExactlyOnceWith(wallet);
			expect(wallet.getBalance).not.toHaveBeenCalled();
			expect(wallet.requestAirdrop).not.toHaveBeenCalled();
			expect(wallet.acknowledgeTransaction).not.toHaveBeenCalled();
			expect(wallet.resumeTransaction).not.toHaveBeenCalled();
		},
	);

	it.each(["devnet", "localnet"] as const)(
		"waits for the %s adapter's confirmation without resending",
		async (network) => {
			const { input, wallet } = fixture(network);
			const confirmation = deferred<string>();
			vi.mocked(wallet.sendSol).mockReturnValue(confirmation.promise);
			let complete = false;
			const approval = approvePlaygroundPayment(input).then(() => {
				complete = true;
			});
			await vi.waitFor(() => expect(wallet.sendSol).toHaveBeenCalledOnce());
			expect(complete).toBe(false);
			expect(invalidateAccountWalletDisplay).not.toHaveBeenCalled();
			confirmation.resolve("confirmed-signature");
			await approval;
			expect(complete).toBe(true);
			expect(wallet.sendSol).toHaveBeenCalledOnce();
			expect(invalidateAccountWalletDisplay).toHaveBeenCalledExactlyOnceWith(wallet);
		},
	);

	it("supports an adapter without the optional pending reader or current predicate", async () => {
		const { input, wallet } = fixture();
		delete wallet.getPendingTransaction;
		const { isCurrent: _isCurrent, ...withoutCurrent } = input;
		await expect(approvePlaygroundPayment(withoutCurrent)).resolves.toBeUndefined();
		expect(wallet.sendSol).toHaveBeenCalledOnce();
	});

	it.each(["testnet", "mainnet", "Devnet", ""])(
		"blocks unsupported network %j",
		async (network) => {
			const { input, wallet } = fixture();
			await expect(approvePlaygroundPayment({ ...input, network })).rejects.toThrow(
				"only on Devnet and Localnet",
			);
			expect(wallet.getPendingTransaction).not.toHaveBeenCalled();
			expect(wallet.sendSol).not.toHaveBeenCalled();
		},
	);

	it.each(["localnet", undefined] as const)(
		"blocks a wallet with mismatched network %j",
		async (network) => {
			const { input, wallet } = fixture();
			const { network: _network, ...withoutNetwork } = wallet;
			const mismatched = network ? { ...withoutNetwork, network } : withoutNetwork;
			await expect(approvePlaygroundPayment({ ...input, wallet: mismatched })).rejects.toThrow(
				"different network",
			);
			expect(wallet.sendSol).not.toHaveBeenCalled();
		},
	);

	it("reports an unavailable wallet without sending", async () => {
		const { input, wallet } = fixture();
		await expect(approvePlaygroundPayment({ ...input, wallet: undefined })).rejects.toThrow(
			"wallet is unavailable",
		);
		expect(wallet.sendSol).not.toHaveBeenCalled();
	});

	it.each([
		{ currency: "USDC" },
		{ currency: "sol" },
		{ amount: "0.12" },
		{ amount: "0.120 SOL" },
		{ amount: "0.12 SOL extra" },
		{ amount: " 0.12 SOL" },
		{ amount: "12 SOL" },
		{ recipient: "another-recipient" },
		{ funding: { status: "required" as const, shortfall: "0.12 SOL" } },
	])("blocks a changed authoritative request field %j", async (change) => {
		const { input, wallet, request } = fixture();
		await expect(
			approvePlaygroundPayment({ ...input, request: { ...request, ...change } }),
		).rejects.toThrow("funded 0.12 SOL");
		expect(wallet.getPendingTransaction).not.toHaveBeenCalled();
		expect(wallet.sendSol).not.toHaveBeenCalled();
	});

	it.each(["pending", "confirmed", "failed"] as const)(
		"blocks a prior %s operation without acknowledging or resuming it",
		async (status) => {
			const { input, wallet } = fixture();
			vi.mocked(wallet.getPendingTransaction!).mockResolvedValue({
				kind: "transfer",
				status,
				signature: "previous-signature",
				operationId: "previous-operation",
				canResume: true,
			});
			await expect(approvePlaygroundPayment(input)).rejects.toThrow(
				"Review your previous wallet action in Manage account",
			);
			expect(wallet.sendSol).not.toHaveBeenCalled();
			expect(wallet.acknowledgeTransaction).not.toHaveBeenCalled();
			expect(wallet.resumeTransaction).not.toHaveBeenCalled();
			expect(invalidateAccountWalletDisplay).not.toHaveBeenCalled();
		},
	);

	it("blocks an unrelated retained wallet action too", async () => {
		const { input, wallet } = fixture("localnet");
		vi.mocked(wallet.getPendingTransaction!).mockResolvedValue({
			kind: "grant",
			status: "confirmed",
			signature: "grant-signature",
		});
		await expect(approvePlaygroundPayment(input)).rejects.toThrow("Manage account");
		expect(wallet.sendSol).not.toHaveBeenCalled();
	});

	it.each(["abort", "current"] as const)("blocks %s before any wallet call", async (change) => {
		const { input, wallet, controller } = fixture();
		if (change === "abort") controller.abort();
		else input.isCurrent.mockReturnValue(false);
		await expect(approvePlaygroundPayment(input)).rejects.toMatchObject({ name: "AbortError" });
		expect(wallet.getPendingTransaction).not.toHaveBeenCalled();
		expect(wallet.sendSol).not.toHaveBeenCalled();
	});

	it.each(["abort", "current", "request", "network"] as const)(
		"blocks %s change while the pending check awaits",
		async (change) => {
			const { input, wallet, controller, request } = fixture();
			const read =
				deferred<Awaited<ReturnType<NonNullable<VegakeyDevnetWallet["getPendingTransaction"]>>>>();
			vi.mocked(wallet.getPendingTransaction!).mockReturnValue(read.promise);
			const approval = approvePlaygroundPayment(input);
			if (change === "abort") controller.abort();
			if (change === "current") input.isCurrent.mockReturnValue(false);
			if (change === "request") request.recipient = "changed";
			if (change === "network") Object.assign(wallet, { network: "localnet" });
			read.resolve(null);
			await expect(approval).rejects.toThrow();
			expect(wallet.sendSol).not.toHaveBeenCalled();
			expect(invalidateAccountWalletDisplay).not.toHaveBeenCalled();
		},
	);

	it.each(["abort", "current"] as const)(
		"does not report success after %s during confirmation",
		async (change) => {
			const { input, wallet, controller } = fixture();
			const confirmation = deferred<string>();
			vi.mocked(wallet.sendSol).mockReturnValue(confirmation.promise);
			const approval = approvePlaygroundPayment(input);
			await vi.waitFor(() => expect(wallet.sendSol).toHaveBeenCalledOnce());
			if (change === "abort") controller.abort();
			else input.isCurrent.mockReturnValue(false);
			confirmation.resolve("confirmed-signature");
			await expect(approval).rejects.toMatchObject({ name: "AbortError" });
			expect(wallet.sendSol).toHaveBeenCalledOnce();
			expect(invalidateAccountWalletDisplay).not.toHaveBeenCalled();
		},
	);

	it("propagates a pending-read failure without sending", async () => {
		const { input, wallet } = fixture();
		const failure = new Error("Previous transfer could not be checked");
		vi.mocked(wallet.getPendingTransaction!).mockRejectedValue(failure);
		await expect(approvePlaygroundPayment(input)).rejects.toBe(failure);
		expect(wallet.sendSol).not.toHaveBeenCalled();
		expect(invalidateAccountWalletDisplay).not.toHaveBeenCalled();
	});

	it.each(["devnet", "localnet"] as const)(
		"propagates a %s send failure without retry or false success",
		async (network) => {
			const { input, wallet } = fixture(network);
			const confirmation = deferred<string>();
			const failure = new Error("Confirmation is unknown; review this transfer");
			vi.mocked(wallet.sendSol).mockReturnValue(confirmation.promise);
			const approval = approvePlaygroundPayment(input);
			await vi.waitFor(() => expect(wallet.sendSol).toHaveBeenCalledOnce());
			confirmation.reject(failure);
			await expect(approval).rejects.toBe(failure);
			expect(wallet.sendSol).toHaveBeenCalledOnce();
			expect(invalidateAccountWalletDisplay).not.toHaveBeenCalled();
		},
	);

	it.each(["", "   ", undefined])(
		"rejects an unconfirmed empty signature %j",
		async (signature) => {
			const { input, wallet } = fixture();
			vi.mocked(wallet.sendSol).mockResolvedValue(signature as string);
			await expect(approvePlaygroundPayment(input)).rejects.toThrow(
				"signature could not be confirmed",
			);
			expect(wallet.sendSol).toHaveBeenCalledOnce();
			expect(invalidateAccountWalletDisplay).not.toHaveBeenCalled();
		},
	);

	it.each([
		"The transfer may still complete. Check it before sending again.",
		"Submission did not return a result. Check your wallet before sending again.",
		"User cancelled signing",
	])("blocks later fallback-wallet callbacks after a send failure: %s", async (message) => {
		const { input, wallet, request } = fixture();
		delete wallet.getPendingTransaction;
		const failure = new Error(message);
		vi.mocked(wallet.sendSol).mockRejectedValueOnce(failure);
		await expect(approvePlaygroundPayment(input)).rejects.toBe(failure);
		// A new callback, controller or request object must not discard an uncertain send.
		await expect(
			approvePlaygroundPayment({
				...input,
				request: { ...request },
				signal: new AbortController().signal,
				isCurrent: () => true,
			}),
		).rejects.toThrow("Manage account and reload the playground");
		await expect(
			approvePlaygroundPayment({
				...input,
				request: { ...request, id: "another-payment" },
			}),
		).rejects.toThrow("Manage account");
		expect(wallet.sendSol).toHaveBeenCalledOnce();
		expect(wallet.acknowledgeTransaction).not.toHaveBeenCalled();
		expect(wallet.resumeTransaction).not.toHaveBeenCalled();
		expect(invalidateAccountWalletDisplay).not.toHaveBeenCalled();
	});

	it("also blocks fallback retries when the adapter returns no confirmed signature", async () => {
		const { input, wallet } = fixture();
		delete wallet.getPendingTransaction;
		vi.mocked(wallet.sendSol).mockResolvedValueOnce("");
		await expect(approvePlaygroundPayment(input)).rejects.toThrow(
			"signature could not be confirmed",
		);
		await expect(approvePlaygroundPayment(input)).rejects.toThrow("Manage account and reload");
		expect(wallet.sendSol).toHaveBeenCalledOnce();
	});

	it("uses the native account's pending reader to allow a retry after a cancelled send", async () => {
		const { input, wallet } = fixture();
		const cancellation = new DOMException("Signing cancelled", "AbortError");
		vi.mocked(wallet.sendSol).mockRejectedValueOnce(cancellation);
		await expect(approvePlaygroundPayment(input)).rejects.toBe(cancellation);
		await expect(
			approvePlaygroundPayment({ ...input, signal: new AbortController().signal }),
		).resolves.toBeUndefined();
		expect(wallet.getPendingTransaction).toHaveBeenCalledTimes(2);
		expect(wallet.sendSol).toHaveBeenCalledTimes(2);
		expect(invalidateAccountWalletDisplay).toHaveBeenCalledExactlyOnceWith(wallet);
	});

	it("uses the journal to block a retained outcome after a native send failure", async () => {
		const { input, wallet } = fixture("localnet");
		vi.mocked(wallet.sendSol).mockRejectedValueOnce(new Error("Confirmation timed out"));
		await expect(approvePlaygroundPayment(input)).rejects.toThrow("Confirmation timed out");
		vi.mocked(wallet.getPendingTransaction!).mockResolvedValueOnce({
			kind: "transfer",
			status: "pending",
			signature: "retained-signature",
		});
		await expect(approvePlaygroundPayment(input)).rejects.toThrow(
			"Review your previous wallet action",
		);
		expect(wallet.sendSol).toHaveBeenCalledOnce();
		expect(wallet.acknowledgeTransaction).not.toHaveBeenCalled();
		expect(wallet.resumeTransaction).not.toHaveBeenCalled();
	});

	it("keeps a fallback failure scoped to its wallet instance", async () => {
		const first = fixture();
		const second = fixture();
		delete first.wallet.getPendingTransaction;
		delete second.wallet.getPendingTransaction;
		vi.mocked(first.wallet.sendSol).mockRejectedValueOnce(new Error("Unknown outcome"));
		await expect(approvePlaygroundPayment(first.input)).rejects.toThrow("Unknown outcome");
		await expect(approvePlaygroundPayment(second.input)).resolves.toBeUndefined();
		expect(first.wallet.sendSol).toHaveBeenCalledOnce();
		expect(second.wallet.sendSol).toHaveBeenCalledOnce();
	});
});
