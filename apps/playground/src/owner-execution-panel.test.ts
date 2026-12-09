import { createElement } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { OwnerExecutionPanel, type OwnerExecutionPanelServices } from "./owner-execution-panel";
import type { OwnerExecutionOutcome, OwnerExecutionSnapshot } from "./owner-execution";

const address = (byte: number) => new PublicKey(new Uint8Array(32).fill(byte)).toBase58();
function snapshot(): OwnerExecutionSnapshot {
	return {
		kind: "owner",
		label: "Current passkey account",
		signerAddress: address(1),
		walletAddress: address(1),
		vaultAddress: address(2),
		algorithm: "es256",
		status: "active",
		walletNonce: 3n,
		observedSlot: 4n,
		balanceLamports: 2_000_000_000n,
		executable: true,
	};
}
function outcome(): OwnerExecutionOutcome {
	return {
		kind: "owner",
		status: "finalized",
		message: "Owner transfer finalized.",
		signature: "owner-signature",
		logs: ["owner RPC log"],
		cpiPrograms: [],
		before: snapshot(),
		after: { ...snapshot(), walletNonce: 4n },
	};
}
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}
function fixture() {
	let revision = 0;
	let accountChanged: () => void = vi.fn();
	const unsubscribe = vi.fn();
	const services: OwnerExecutionPanelServices = {
		refresh: vi.fn<OwnerExecutionPanelServices["refresh"]>().mockResolvedValue(snapshot()),
		submit: vi.fn<OwnerExecutionPanelServices["submit"]>().mockResolvedValue(outcome()),
		subscribe: vi.fn().mockReturnValue(unsubscribe),
		getAccountRevision: () => revision,
		subscribeAccount: (listener) => {
			accountChanged = listener;
			return vi.fn();
		},
	};
	return {
		services,
		unsubscribe,
		changeAccount: () => {
			revision++;
			accountChanged();
		},
	};
}
function panel(services: OwnerExecutionPanelServices, active = true) {
	return createElement(OwnerExecutionPanel, { services, active, signedIn: true, canExecute: true });
}
async function fill() {
	await screen.findByText(`Wallet: ${address(1)}`);
	await userEvent.setup().type(screen.getByLabelText("Execution recipient"), address(9));
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Submit transaction" })).toBeEnabled(),
	);
}

describe("OwnerExecutionPanel", () => {
	it("uses owner services and displays authoritative state and transaction evidence", async () => {
		const f = fixture();
		render(panel(f.services));
		await fill();
		expect(screen.queryByLabelText("Scenario")).not.toBeInTheDocument();
		expect(screen.getByRole("complementary", { name: "Account authority" })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /Refresh|Revoke/i })).not.toBeInTheDocument();
		expect(screen.getByText(/No grant required/)).toBeInTheDocument();
		await userEvent.setup().click(screen.getByRole("button", { name: "Submit transaction" }));
		await screen.findByText("Owner transfer finalized.");
		expect(
			within(screen.getByRole("complementary", { name: "Account authority" })).getByText(
				"Owner transfer finalized.",
			),
		).toBeVisible();
		expect(f.services.submit).toHaveBeenCalledWith(
			expect.objectContaining({
				expectedWalletAddress: address(1),
				recipient: address(9),
				amountSol: "0.001",
				mode: "single",
				signal: expect.any(AbortSignal),
			}),
		);
		expect(screen.getByText("Signature: owner-signature")).toBeInTheDocument();
		expect(screen.getByText("owner RPC log")).toBeInTheDocument();
	});
	it("retains a submission while closed and prevents duplicate submission", async () => {
		const f = fixture();
		const pending = deferred<OwnerExecutionOutcome>();
		vi.mocked(f.services.submit).mockReturnValue(pending.promise);
		const mounted = render(panel(f.services));
		await fill();
		await userEvent.setup().click(screen.getByRole("button", { name: "Submit transaction" }));
		const signal = vi.mocked(f.services.submit).mock.calls[0]![0].signal;
		mounted.rerender(panel(f.services, false));
		expect(signal.aborted).toBe(false);
		mounted.rerender(panel(f.services));
		expect(screen.getByRole("button", { name: "Running transaction…" })).toBeDisabled();
		expect(f.services.submit).toHaveBeenCalledTimes(1);
		expect(f.services.refresh).toHaveBeenCalledTimes(1);
		await act(async () => {
			pending.resolve(outcome());
		});
		await screen.findByText("Owner transfer finalized.");
	});
	it("aborts old account work and suppresses its result after an account revision", async () => {
		const f = fixture();
		const pending = deferred<OwnerExecutionOutcome>();
		vi.mocked(f.services.submit).mockReturnValue(pending.promise);
		const mounted = render(panel(f.services));
		await fill();
		await userEvent.setup().click(screen.getByRole("button", { name: "Submit transaction" }));
		const signal = vi.mocked(f.services.submit).mock.calls[0]![0].signal;
		act(() => {
			f.changeAccount();
		});
		expect(signal.aborted).toBe(true);
		await act(async () => {
			pending.resolve(outcome());
		});
		expect(screen.queryByText("Owner transfer finalized.")).not.toBeInTheDocument();
		await waitFor(() => expect(f.services.refresh).toHaveBeenCalledTimes(2));
		mounted.unmount();
		expect(f.unsubscribe).toHaveBeenCalled();
	});
});
