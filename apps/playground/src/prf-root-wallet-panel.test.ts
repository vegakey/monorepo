import { createElement } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";
import { PrfRootWalletPanel } from "./prf-root-wallet-panel";
import type { PrfRootAlgorithm, PrfRootSnapshot, PrfRootWalletWorkbench } from "./prf-root-wallet";

function snapshot(overrides: Partial<PrfRootSnapshot> = {}): PrfRootSnapshot {
	return {
		algorithm: PasskeyWalletAlgorithm.MlDsa44,
		walletAddress: "saved-wallet-state-address",
		vaultAddress: "saved-vault-address",
		balance: 2_000_000_000n,
		state: "active",
		pending: null,
		...overrides,
	};
}

function fixture(): PrfRootWalletWorkbench {
	return {
		refresh: vi.fn<PrfRootWalletWorkbench["refresh"]>().mockResolvedValue(snapshot()),
		createOrResume: vi.fn<PrfRootWalletWorkbench["createOrResume"]>().mockResolvedValue(snapshot()),
		transfer: vi.fn<PrfRootWalletWorkbench["transfer"]>().mockResolvedValue({
			signature: "owner-signature",
			snapshot: snapshot({ balance: 1_750_000_000n }),
		}),
		fund: vi.fn<PrfRootWalletWorkbench["fund"]>().mockResolvedValue(snapshot()),
		acknowledge: vi.fn<PrfRootWalletWorkbench["acknowledge"]>().mockResolvedValue(snapshot()),
	};
}

function panel(services: PrfRootWalletWorkbench, enabled = true) {
	return createElement(PrfRootWalletPanel, { services, enabled });
}

describe("PrfRootWalletPanel", () => {
	it("keeps every service idle when disabled and explains how to start Localnet", async () => {
		const services = fixture();
		const user = userEvent.setup();
		render(panel(services, false));
		expect(screen.getByRole("status")).toHaveTextContent(
			"Run just playground-localnet to use this workbench.",
		);
		expect(screen.getByRole("combobox", { name: "Root signing scheme" })).toBeDisabled();
		expect(screen.getByLabelText("Root transaction recipient")).toBeDisabled();
		expect(screen.getByLabelText("Root transaction amount")).toBeDisabled();
		for (const name of ["Create or resume PQ wallet", "Send root transaction"]) {
			const button = screen.getByRole("button", { name });
			expect(button).toBeDisabled();
			await user.click(button);
		}
		expect(screen.queryByText(/Create an independent Localnet wallet/)).not.toBeInTheDocument();
		const rootHelp = screen.getByRole("button", { name: "About wallet root" });
		expect(rootHelp).toBeEnabled();
		await user.click(rootHelp);
		expect(await screen.findByText(/Create an independent Localnet wallet/)).toBeVisible();
		await user.keyboard("{Escape}");
		expect(screen.queryByText(/Choose an existing PRF-capable passkey/)).not.toBeInTheDocument();
		const schemeHelp = screen.getByRole("button", { name: "About root signing scheme" });
		expect(schemeHelp).toBeEnabled();
		await user.click(schemeHelp);
		expect(await screen.findByText(/Choose an existing PRF-capable passkey/)).toBeVisible();
		for (const service of Object.values(services)) expect(service).not.toHaveBeenCalled();
	});

	it.each([
		[PasskeyWalletAlgorithm.MlDsa44, "ML-DSA-44"],
		[PasskeyWalletAlgorithm.Falcon512, "Falcon-512"],
	] as const)(
		"resumes a saved %s root and displays persisted custody roles",
		async (algorithm: PrfRootAlgorithm, label) => {
			const services = fixture();
			const saved = snapshot({ algorithm, state: "retained" });
			vi.mocked(services.refresh).mockImplementation(async (selected) =>
				selected === algorithm ? saved : null,
			);
			vi.mocked(services.createOrResume).mockResolvedValue(snapshot({ algorithm }));
			const user = userEvent.setup();
			render(panel(services));
			if (algorithm === PasskeyWalletAlgorithm.Falcon512) {
				await user.click(screen.getByRole("combobox", { name: "Root signing scheme" }));
				await user.click(await screen.findByRole("option", { name: label }));
			}
			await screen.findByText("Saved PQ root — resume activation");
			expect(screen.getByRole("combobox", { name: "Root signing scheme" })).toHaveTextContent(
				label,
			);
			expect(screen.getByLabelText("PQ wallet state address")).toHaveTextContent(
				saved.walletAddress,
			);
			expect(screen.getByLabelText("PQ wallet vault")).toHaveTextContent(saved.vaultAddress);
			expect(screen.getByText(`${label} root`)).toBeVisible();
			expect(screen.getByText("Existing passkey PRF · encrypted in IndexedDB")).toBeVisible();
			expect(
				screen.queryByText(/Ed25519 allocation metadata identifies this state account/),
			).not.toBeInTheDocument();
			await user.click(screen.getByRole("button", { name: "About wallet signing authority" }));
			expect(
				await screen.findByText(/Ed25519 allocation metadata identifies this state account/),
			).toHaveTextContent("The local payer pays fees; the PQ root authorizes vault spending.");
			await user.keyboard("{Escape}");
			expect(screen.getByRole("button", { name: "Send root transaction" })).toBeDisabled();
			await user.click(screen.getByRole("button", { name: "Create or resume PQ wallet" }));
			await screen.findByText("Active PQ root wallet");
			expect(services.createOrResume).toHaveBeenCalledExactlyOnceWith(
				algorithm,
				expect.any(AbortSignal),
			);
			expect(screen.getByRole("button", { name: "Send root transaction" })).toBeEnabled();
		},
	);

	it("creates a root when refresh finds none and passes custom owner transfer inputs", async () => {
		const services = fixture();
		vi.mocked(services.refresh).mockResolvedValue(null);
		const user = userEvent.setup();
		render(panel(services));
		await waitFor(() => expect(services.refresh).toHaveBeenCalledTimes(1));
		expect(screen.getByRole("button", { name: "Send root transaction" })).toBeDisabled();
		await user.click(screen.getByRole("button", { name: "Create or resume PQ wallet" }));
		await screen.findByText("Active PQ root wallet");
		await user.clear(screen.getByLabelText("Root transaction recipient"));
		await user.type(screen.getByLabelText("Root transaction recipient"), "custom-recipient");
		await user.clear(screen.getByLabelText("Root transaction amount"));
		await user.type(screen.getByLabelText("Root transaction amount"), "0.25");
		await user.click(screen.getByRole("button", { name: "Send root transaction" }));
		await screen.findByText("Owner transfer confirmed: owner-signature");
		expect(services.transfer).toHaveBeenCalledExactlyOnceWith(
			PasskeyWalletAlgorithm.MlDsa44,
			{ recipient: "custom-recipient", amount: "0.25" },
			expect.any(AbortSignal),
		);
		expect(screen.getByText("1.75 SOL")).toBeVisible();
	});

	it("requires checking and acknowledging a retained transfer before allowing another send", async () => {
		const services = fixture();
		const pending = {
			signature: "retained-signature",
			kind: "transfer",
			status: "pending",
		} as const;
		vi.mocked(services.refresh)
			.mockResolvedValueOnce(snapshot({ pending }))
			.mockResolvedValueOnce(snapshot({ pending: { ...pending, status: "confirmed" } }));
		const user = userEvent.setup();
		render(panel(services));
		await screen.findByText("Retained transfer: pending");
		for (const name of [
			"Send root transaction",
			"Create or resume PQ wallet",
			"Fund local test SOL",
			"Acknowledge transaction result",
		]) {
			expect(screen.getByRole("button", { name })).toBeDisabled();
			await user.click(screen.getByRole("button", { name }));
		}
		expect(services.transfer).not.toHaveBeenCalled();
		expect(services.acknowledge).not.toHaveBeenCalled();
		await user.click(screen.getByRole("button", { name: "Check root wallet" }));
		await screen.findByText("Retained transfer: confirmed");
		expect(screen.getByRole("button", { name: "Send root transaction" })).toBeDisabled();
		await user.click(screen.getByRole("button", { name: "Acknowledge transaction result" }));
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Send root transaction" })).toBeEnabled(),
		);
		expect(services.acknowledge).toHaveBeenCalledExactlyOnceWith(
			PasskeyWalletAlgorithm.MlDsa44,
			pending.signature,
			expect.any(AbortSignal),
		);
		expect(screen.queryByText(pending.signature)).not.toBeInTheDocument();
	});

	it("aborts a cancelled action and refreshes retained recovery state without the aborted signal", async () => {
		const services = fixture();
		const retained = snapshot({
			pending: { signature: "cancelled-broadcast", kind: "transfer", status: "pending" },
		});
		vi.mocked(services.refresh).mockResolvedValueOnce(snapshot()).mockResolvedValue(retained);
		vi.mocked(services.transfer).mockImplementation(
			(_algorithm, _input, signal) =>
				new Promise((_resolve, reject) => {
					signal!.addEventListener(
						"abort",
						() => reject(new DOMException("Cancelled", "AbortError")),
						{ once: true },
					);
				}),
		);
		const user = userEvent.setup();
		render(panel(services));
		await screen.findByText("Active PQ root wallet");
		await user.click(screen.getByRole("button", { name: "Send root transaction" }));
		const signal = vi.mocked(services.transfer).mock.calls[0]![2]!;
		expect(screen.getByRole("button", { name: "Send root transaction" })).toBeDisabled();
		await user.click(screen.getByRole("button", { name: "Cancel root action" }));
		expect(signal.aborted).toBe(true);
		await screen.findByText("Retained transfer: pending");
		expect(screen.getByRole("alert")).toHaveTextContent(
			"Action cancelled. Check retained transactions before retrying.",
		);
		expect(services.refresh).toHaveBeenLastCalledWith(PasskeyWalletAlgorithm.MlDsa44);
		expect(screen.getByLabelText("PQ wallet state address")).toHaveTextContent(
			retained.walletAddress,
		);
		expect(screen.getByText("cancelled-broadcast")).toBeVisible();
		expect(screen.getByRole("button", { name: "Send root transaction" })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Check root wallet" })).toBeEnabled();
		expect(screen.queryByText(/Owner transfer confirmed:/)).not.toBeInTheDocument();
	});
});
