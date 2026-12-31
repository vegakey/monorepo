import { createElement } from "react";
import { PublicKey } from "@solana/web3.js";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PasskeyWalletAlgorithm, permissions } from "@vegakey/sdk/passkey-wallet";
import { DEFAULT_GRANT_OPTIONS, type PlaygroundGrantOptions } from "./grant-examples";
import { GrantExecutionPanel, type GrantExecutionPanelServices } from "./grant-execution-panel";
import type { GrantExecutionOutcome, GrantExecutionSnapshot } from "./grant-execution";

const address = (byte: number) => new PublicKey(new Uint8Array(32).fill(byte)).toBase58();
const recipient = address(20);
const options: PlaygroundGrantOptions = {
	...DEFAULT_GRANT_OPTIONS,
	permission: "sol-recipient-budget",
	recipient,
};
const policy = permissions.transfers({
	validFrom: 10n,
	validUntil: 3610n,
	maxTransactions: 10n,
	nativeSol: { total: 10_000_000_000n },
	recipients: { kind: "owners", addresses: [new PublicKey(recipient).toBytes()] },
});

function snapshot(overrides: Partial<GrantExecutionSnapshot> = {}): GrantExecutionSnapshot {
	return {
		signerAddress: address(1),
		walletAddress: address(2),
		vaultAddress: address(3),
		authority: { kind: "browser" },
		status: "active",
		policy,
		remainingNative: 10_000_000_000n,
		remainingTransactions: 10n,
		sequence: 2n,
		walletNonce: 3n,
		balanceLamports: 20_000_000_000n,
		controlEpoch: 4n,
		observedSlot: 100n,
		chainTime: 10n,
		executable: true,
		...overrides,
	};
}

function outcome(overrides: Partial<GrantExecutionOutcome> = {}): GrantExecutionOutcome {
	return {
		status: "finalized",
		message: "Transfer finalized on chain.",
		logs: [],
		cpiPrograms: [],
		before: snapshot(),
		after: snapshot({ remainingNative: 9_999_000_000n, remainingTransactions: 9n, sequence: 3n }),
		...overrides,
	};
}

function ownerFixture() {
	const ownerSnapshot = {
		kind: "owner" as const,
		label: "Current passkey account",
		signerAddress: address(7),
		walletAddress: address(7),
		vaultAddress: address(8),
		algorithm: "es256" as const,
		status: "active" as const,
		walletNonce: 9n,
		observedSlot: 100n,
		balanceLamports: 2_000_000_000n,
		executable: true,
	};
	const owner = {
		refresh: vi.fn().mockResolvedValue(ownerSnapshot),
		submit: vi.fn().mockResolvedValue({
			kind: "owner",
			status: "finalized",
			message: "Root transfer finalized.",
			logs: [],
			cpiPrograms: [],
		}),
		subscribe: vi.fn().mockReturnValue(() => {}),
		getAccountRevision: () => 0,
		subscribeAccount: () => () => {},
	};
	return owner;
}

function fixture() {
	const listeners = new Set<() => void>();
	const unsubscribe = vi.fn();
	const services = {
		owner: ownerFixture(),
		listGrants: vi
			.fn<GrantExecutionPanelServices["listGrants"]>()
			.mockResolvedValue([{ signerAddress: address(1), options }]),
		refresh: vi.fn<GrantExecutionPanelServices["refresh"]>().mockResolvedValue(snapshot()),
		submit: vi.fn<GrantExecutionPanelServices["submit"]>().mockResolvedValue(outcome()),
		subscribe: vi.fn<GrantExecutionPanelServices["subscribe"]>().mockImplementation((callback) => {
			listeners.add(callback);
			return () => {
				listeners.delete(callback);
				unsubscribe();
			};
		}),
	};
	return {
		services,
		unsubscribe,
		notify: () => {
			for (const listener of listeners) listener();
		},
	};
}

function mount(
	services: GrantExecutionPanelServices,
	overrides: {
		signedIn?: boolean;
		canCreateGrant?: boolean;
		active?: boolean;
		options?: PlaygroundGrantOptions;
	} = {},
) {
	return render(
		createElement(GrantExecutionPanel, { options, signedIn: true, services, ...overrides }),
	);
}

async function selectSavedGrant() {
	const user = userEvent.setup();
	await user.click(screen.getByRole("combobox", { name: "Signing account" }));
	await user.click(await screen.findByRole("option", { name: /Grant saved$/ }));
}

async function ready() {
	await screen.findByText(`Signer record: ${address(1)}`);
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Submit transaction" })).toBeEnabled(),
	);
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

describe("GrantExecutionPanel", () => {
	it("keeps one grant state table mounted through loading and submission", async () => {
		const user = userEvent.setup();
		const f = fixture();
		const pending = deferred<GrantExecutionSnapshot>();
		f.services.refresh.mockReturnValueOnce(pending.promise);
		mount(f.services);
		await selectSavedGrant();
		const table = await screen.findByRole("table", { name: "Grant state" });
		expect(within(table).getAllByRole("row")).toHaveLength(11);
		expect(within(table).getAllByText("Not read")).toHaveLength(20);
		await act(async () => {
			pending.resolve(snapshot());
			await pending.promise;
		});
		await ready();
		expect(screen.getByRole("table", { name: "Grant state" })).toBe(table);
		await user.click(screen.getByRole("button", { name: "Submit transaction" }));
		await screen.findByText("Transfer finalized on chain.");
		expect(screen.getByRole("table", { name: "Grant state" })).toBe(table);
		expect(within(table).getAllByRole("row")).toHaveLength(11);
	});

	it("defaults to owner with one saved grant and submits through the separate owner service", async () => {
		const user = userEvent.setup();
		const f = fixture();
		const owner = f.services.owner;
		mount(f.services);
		await screen.findByText(`Wallet: ${address(7)}`);
		expect(screen.getByRole("combobox", { name: "Signing account" })).toHaveTextContent(
			"Current passkey account · Owner approval",
		);
		expect(
			screen.getByText(
				"Your existing account passkey approves this transaction directly. No new passkey or grant PDA is created.",
			),
		).toBeVisible();
		expect(owner.refresh).toHaveBeenCalledOnce();
		expect(f.services.refresh).not.toHaveBeenCalled();
		expect(screen.queryByRole("complementary", { name: "Grant settings" })).not.toBeInTheDocument();
		expect(screen.queryByLabelText("Scenario")).not.toBeInTheDocument();
		await user.type(screen.getByLabelText("Execution recipient"), recipient);
		await user.click(screen.getByRole("button", { name: "Submit transaction" }));
		await screen.findByText("Root transfer finalized.");
		expect(owner.submit).toHaveBeenCalledWith(
			expect.objectContaining({ expectedWalletAddress: address(7) }),
		);
		expect(f.services.submit).not.toHaveBeenCalled();
		expect(f.services.refresh).not.toHaveBeenCalled();
		await user.click(screen.getByRole("combobox", { name: "Signing account" }));
		await user.click(await screen.findByRole("option", { name: /Grant saved$/ }));
		await ready();
		expect(screen.getByRole("complementary", { name: "Grant settings" })).toBeVisible();
	});

	it("includes the current passkey account even when no burner keypairs are saved", async () => {
		const user = userEvent.setup();
		const f = fixture();
		f.services.listGrants.mockResolvedValue([]);
		mount(f.services);
		await user.click(screen.getByRole("combobox", { name: "Signing account" }));
		expect(
			await screen.findByRole("option", { name: "Current passkey account · Owner approval" }),
		).toBeVisible();
		expect(f.services.submit).not.toHaveBeenCalled();
		expect(f.services.refresh).not.toHaveBeenCalled();
		expect(
			screen.queryByRole("option", { name: "Current grant settings" }),
		).not.toBeInTheDocument();
		expect(screen.getAllByRole("option")).toHaveLength(1);
	});

	it.each([0, 1])(
		"defaults to owner with %s saved grants and never reads a delegate before selection",
		async (count) => {
			const f = fixture();
			f.services.listGrants.mockResolvedValue(
				count ? [{ signerAddress: address(1), options }] : [],
			);
			mount(f.services);
			await screen.findByText(`Wallet: ${address(7)}`);
			act(() => f.notify());
			await waitFor(() => expect(f.services.listGrants).toHaveBeenCalledTimes(2));
			expect(screen.getByRole("combobox", { name: "Signing account" })).toHaveTextContent(
				"Current passkey account · Owner approval",
			);
			expect(screen.getByRole("button", { name: "Submit transaction" })).toBeDisabled();
			expect(f.services.refresh).not.toHaveBeenCalled();
			expect(f.services.submit).not.toHaveBeenCalled();
		},
	);

	it("uses an existing grant even when sidebar permissions are only a draft", async () => {
		const f = fixture();
		mount(f.services, { options: DEFAULT_GRANT_OPTIONS });
		await selectSavedGrant();
		await ready();
		expect(f.services.refresh).toHaveBeenCalledWith(
			expect.objectContaining({ options, signerAddress: address(1) }),
		);
	});

	it("clears a removed grant instead of retaining its signing authority", async () => {
		const f = fixture();
		mount(f.services);
		await selectSavedGrant();
		await ready();
		f.services.listGrants.mockResolvedValue([]);
		act(() => f.notify());
		await waitFor(() =>
			expect(screen.queryByText(`Signer record: ${address(1)}`)).not.toBeInTheDocument(),
		);
		expect(screen.getByRole("button", { name: "Submit transaction" })).toBeDisabled();
		expect(f.services.submit).not.toHaveBeenCalled();
	});

	it("lists completed grants and executes with the selected saved options and address", async () => {
		const user = userEvent.setup();
		const f = fixture();
		const first = {
			signerAddress: address(1),
			options: {
				...options,
				signing: PasskeyWalletAlgorithm.Falcon512,
				keySource: "burner" as const,
			},
			hasGrant: true,
		};
		const second = {
			signerAddress: address(2),
			options: {
				...first.options,
				signing: PasskeyWalletAlgorithm.MlDsa44,
				duration: "24h" as const,
			},
			hasGrant: true,
		};
		const ungranted = {
			signerAddress: address(3),
			options: { ...first.options, signing: PasskeyWalletAlgorithm.Winternitz },
			hasGrant: false,
		};
		const listGrants = vi
			.fn<GrantExecutionPanelServices["listGrants"]>()
			.mockResolvedValue([first, second]);
		f.services.refresh.mockImplementation(async (input) =>
			snapshot({ signerAddress: input.signerAddress ?? address(1) }),
		);
		mount({ ...f.services, listGrants }, { options: first.options });
		const picker = await screen.findByRole("combobox", { name: "Signing account" });
		await waitFor(() => expect(picker).toBeEnabled());
		await user.click(picker);
		await user.click(await screen.findByRole("option", { name: /^ML-DSA-44.*Grant saved$/ }));
		await screen.findByText(`Signer record: ${second.signerAddress}`);
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Submit transaction" })).toBeEnabled(),
		);
		await user.click(screen.getByRole("button", { name: "Submit transaction" }));
		await screen.findByText("Transfer finalized on chain.");
		expect(f.services.submit).toHaveBeenCalledWith(
			expect.objectContaining({ options: second.options, signerAddress: second.signerAddress }),
		);
		await user.click(picker);
		expect(
			screen.queryByRole("option", { name: /No grant|Current grant settings/ }),
		).not.toBeInTheDocument();
		expect(f.services.refresh).not.toHaveBeenCalledWith(
			expect.objectContaining({ signerAddress: ungranted.signerAddress }),
		);
	});

	it.each(Object.values(PasskeyWalletAlgorithm))(
		"selects a saved passkey-protected %s grant and submits its exact authority",
		async (signing) => {
			const user = userEvent.setup();
			const f = fixture();
			const saved = {
				signerAddress: address(2),
				options: { ...options, signing, keySource: "prf" as const, duration: "24h" as const },
			};
			f.services.listGrants.mockResolvedValue([saved]);
			f.services.refresh.mockResolvedValue(snapshot({ signerAddress: saved.signerAddress }));
			mount(f.services);
			const picker = await screen.findByRole("combobox", { name: "Signing account" });
			await waitFor(() => expect(picker).toBeEnabled());
			await user.click(picker);
			const choice = await screen.findByRole("option", { name: /Passkey-protected.*Grant saved$/ });
			expect(choice).toHaveTextContent(
				signing === "ml-dsa-44"
					? "ML-DSA-44"
					: signing === "falcon-512"
						? "Falcon-512"
						: signing === "es256"
							? "ES256"
							: "Winternitz",
			);
			await user.click(choice);
			await screen.findByText(`Signer record: ${saved.signerAddress}`);
			expect(
				screen.getByText(/key prompts its saved protection passkey before each signature/),
			).toBeVisible();
			await waitFor(() =>
				expect(screen.getByRole("button", { name: "Submit transaction" })).toBeEnabled(),
			);
			await user.click(screen.getByRole("button", { name: "Submit transaction" }));
			await screen.findByText("Transfer finalized on chain.");
			expect(f.services.owner.submit).not.toHaveBeenCalled();
			expect(f.services.submit).toHaveBeenCalledExactlyOnceWith({
				options: saved.options,
				signerAddress: saved.signerAddress,
				recipient,
				amountSol: "0.001",
				mode: "single",
				scenario: "valid",
				signal: expect.any(AbortSignal),
			});
			expect(f.services.refresh).toHaveBeenCalledWith({
				options: saved.options,
				signerAddress: saved.signerAddress,
				signal: expect.any(AbortSignal),
			});
		},
	);

	it("requires an explicit choice between multiple saved grants", async () => {
		const user = userEvent.setup();
		const f = fixture();
		const savedOptions = {
			...options,
			signing: PasskeyWalletAlgorithm.Falcon512,
			keySource: "burner" as const,
		};
		const listGrants = vi.fn<GrantExecutionPanelServices["listGrants"]>().mockResolvedValue(
			[1, 2].map((byte) => ({
				signerAddress: address(byte),
				options: savedOptions,
				hasGrant: true,
			})),
		);
		f.services.refresh.mockImplementation(async (input) =>
			snapshot({ signerAddress: input.signerAddress ?? address(1) }),
		);
		mount({ ...f.services, listGrants }, { options: savedOptions });
		const picker = await screen.findByRole("combobox", { name: "Signing account" });
		await waitFor(() => expect(listGrants).toHaveBeenCalled());
		expect(picker).toHaveTextContent("Current passkey account · Owner approval");
		expect(screen.getByRole("button", { name: "Submit transaction" })).toBeDisabled();
		await user.click(picker);
		const choices = await screen.findAllByRole("option", { name: /^Falcon-512.*Grant saved$/ });
		await user.click(choices[1]!);
		await screen.findByText(`Signer record: ${address(2)}`);
		expect(f.services.refresh).toHaveBeenLastCalledWith(
			expect.objectContaining({ signerAddress: address(2), options: savedOptions }),
		);
		expect(f.services.submit).not.toHaveBeenCalled();
	});

	it("refreshes on opening and preserves a pending submission when closed", async () => {
		const user = userEvent.setup();
		const f = fixture();
		const pending = deferred<GrantExecutionOutcome>();
		f.services.submit.mockReturnValueOnce(pending.promise);
		const view = mount(f.services, { active: false });
		expect(f.services.refresh).not.toHaveBeenCalled();
		const props = { options, signedIn: true, services: f.services };
		view.rerender(createElement(GrantExecutionPanel, { ...props, active: true }));
		await selectSavedGrant();
		await ready();
		await user.click(screen.getByRole("button", { name: "Submit transaction" }));
		const signal = f.services.submit.mock.calls[0]![0].signal;
		view.rerender(createElement(GrantExecutionPanel, { ...props, active: false }));
		expect(signal.aborted).toBe(false);
		await act(async () => {
			pending.resolve(outcome());
			await pending.promise;
		});
		view.rerender(createElement(GrantExecutionPanel, { ...props, active: true }));
		await waitFor(() => expect(f.services.refresh).toHaveBeenCalledTimes(2));
		expect(screen.getByText("Transfer finalized on chain.")).toBeVisible();
		expect(f.services.submit).toHaveBeenCalledOnce();
	});

	it("keeps transaction options inside its dialog and accepts a pointer selection", async () => {
		const user = userEvent.setup();
		const f = fixture();
		render(
			createElement(
				"div",
				{ role: "dialog", "aria-label": "Grant workbench" },
				createElement(GrantExecutionPanel, { options, signedIn: true, services: f.services }),
			),
		);
		await selectSavedGrant();
		await ready();
		const dialog = screen.getByRole("dialog", { name: "Grant workbench" });
		const transaction = within(dialog).getByRole("combobox", { name: "Transaction" });
		await user.click(transaction);
		const listbox = await within(dialog).findByRole("listbox");
		expect(dialog).toContainElement(listbox);
		await user.click(within(listbox).getByRole("option", { name: "Batch of two transfers" }));
		expect(transaction).toHaveTextContent("Batch of two transfers");
		expect(f.services.submit).not.toHaveBeenCalled();
	});

	it("reads on entry and subscription changes without submitting or revoking", async () => {
		const f = fixture();
		const view = mount(f.services);
		await selectSavedGrant();
		await ready();
		expect(policy.version).toBe(3);
		expect(f.services.refresh).toHaveBeenCalledWith({
			options,
			signerAddress: address(1),
			signal: expect.any(AbortSignal),
		});
		act(() => f.notify());
		await waitFor(() => expect(f.services.refresh).toHaveBeenCalledTimes(2));
		expect(f.services.submit).not.toHaveBeenCalled();
		const previousUnsubscriptions = f.unsubscribe.mock.calls.length;
		view.unmount();
		expect(f.unsubscribe).toHaveBeenCalledTimes(previousUnsubscriptions + 2);
	});

	it.each([{ signedIn: false }, { canCreateGrant: false }])(
		"does not read or mutate an unavailable grant: %j",
		async (props) => {
			const f = fixture();
			mount(f.services, props);
			act(() => f.notify());
			expect(f.services.refresh).not.toHaveBeenCalled();
			expect(screen.getByRole("button", { name: "Submit transaction" })).toBeDisabled();
			expect(f.services.submit).not.toHaveBeenCalled();
		},
	);

	it("submits the displayed signer and explicit transaction settings only after a click", async () => {
		const user = userEvent.setup();
		const f = fixture();
		mount(f.services);
		await selectSavedGrant();
		await ready();
		await user.click(screen.getByRole("combobox", { name: "Transaction" }));
		await user.click(await screen.findByRole("option", { name: "Batch of two transfers" }));
		await user.click(screen.getByRole("combobox", { name: "Scenario" }));
		await user.click(await screen.findByRole("option", { name: "Stale sequence" }));
		const executionRecipient = screen.getByRole("textbox", { name: "Execution recipient" });
		await user.clear(executionRecipient);
		await user.type(executionRecipient, address(21));
		const amount = screen.getByRole("textbox", { name: "Amount per transfer (SOL)" });
		await user.clear(amount);
		await user.type(amount, "0.002");
		expect(f.services.submit).not.toHaveBeenCalled();
		await user.click(screen.getByRole("button", { name: "Submit transaction" }));
		await screen.findByText("Transfer finalized on chain.");
		expect(f.services.submit).toHaveBeenCalledExactlyOnceWith({
			options,
			signerAddress: address(1),
			recipient: address(21),
			amountSol: "0.002",
			mode: "batch",
			scenario: "stale",
			signal: expect.any(AbortSignal),
		});
	});

	it.each([
		["client-blocked", "Client blocked"],
		["simulation-rejected", "Simulation rejected"],
		["submitted", "Submitted"],
		["finalized", "Finalized"],
		["unknown", "Unknown"],
	] as const)(
		"shows the real %s outcome with state, signature and RPC evidence",
		async (status, label) => {
			const user = userEvent.setup();
			const f = fixture();
			f.services.submit.mockResolvedValue(
				outcome({
					status,
					message: `Service reports ${status}.`,
					signature: "rpc-signature",
					logs: ["Program invoke [1]", "Program returned actual result"],
					cpiPrograms: [address(30)],
				}),
			);
			mount(f.services);
			await selectSavedGrant();
			await ready();
			await user.click(screen.getByRole("button", { name: "Submit transaction" }));
			expect(await screen.findByRole("status")).toHaveTextContent(label);
			expect(screen.getByText(`Service reports ${status}.`)).toBeVisible();
			expect(screen.getByText("Signature: rpc-signature")).toBeVisible();
			const table = screen.getByRole("table", { name: "Grant state" });
			expect(
				within(table).getByRole("row", { name: "Remaining SOL 10 SOL 9.999 SOL" }),
			).toBeVisible();
			expect(within(table).getByRole("row", { name: "Transactions left 10 9" })).toBeVisible();
			expect(within(table).getByRole("row", { name: "Policy sequence 2 3" })).toBeVisible();
			await user.click(screen.getByText("RPC logs"));
			expect(screen.getByText(/Program returned actual result/)).toBeVisible();
			await user.click(screen.getByText("CPI programs"));
			expect(screen.getByText(address(30))).toBeVisible();
		},
	);

	it("replaces an unknown outcome with the receipt returned by read-only refresh", async () => {
		const user = userEvent.setup();
		const f = fixture();
		f.services.submit.mockResolvedValue(
			outcome({
				status: "unknown",
				message: "Confirmation is pending.",
				signature: "retained-signature",
				before: snapshot(),
			}),
		);
		mount(f.services);
		await selectSavedGrant();
		await ready();
		await user.click(screen.getByRole("button", { name: "Submit transaction" }));
		expect(await screen.findByRole("status")).toHaveTextContent("Unknown");
		const receipt = outcome({
			message: "Retained transaction finalized.",
			signature: "retained-signature",
			logs: ["Actual recovered transaction log"],
		});
		f.services.refresh.mockResolvedValue(snapshot({ sequence: 3n, receipt }));
		act(() => f.notify());
		expect(await screen.findByRole("status")).toHaveTextContent("Finalized");
		expect(screen.getByText("Retained transaction finalized.")).toBeVisible();
		expect(screen.getByText("Signature: retained-signature")).toBeVisible();
		expect(screen.queryByText("Confirmation is pending.")).not.toBeInTheDocument();
		expect(f.services.submit).toHaveBeenCalledOnce();
		await user.click(screen.getByText("RPC logs"));
		expect(screen.getByText("Actual recovered transaction log")).toBeVisible();
		f.services.refresh.mockResolvedValue(snapshot({ sequence: 3n }));
		act(() => f.notify());
		await waitFor(() => expect(f.services.refresh).toHaveBeenCalledTimes(3));
		expect(screen.getByText("Retained transaction finalized.")).toBeVisible();
	});

	it("reports a thrown submission as unknown and retains the prior authoritative state", async () => {
		const user = userEvent.setup();
		const f = fixture();
		f.services.submit.mockRejectedValue(new Error("RPC disconnected after signing"));
		mount(f.services);
		await selectSavedGrant();
		await ready();
		await user.click(screen.getByRole("button", { name: "Submit transaction" }));
		expect(await screen.findByRole("status")).toHaveTextContent("Unknown");
		expect(screen.getByText("RPC disconnected after signing")).toBeVisible();
		expect(screen.getByRole("row", { name: "Policy sequence 2 Not read" })).toBeVisible();
		expect(screen.queryByText(/^Signature:/)).not.toBeInTheDocument();
	});

	it("blocks invalid recipients and amounts before any service submission", async () => {
		const user = userEvent.setup();
		const f = fixture();
		mount(f.services);
		await selectSavedGrant();
		await ready();
		const target = screen.getByRole("textbox", { name: "Execution recipient" });
		const amount = screen.getByRole("textbox", { name: "Amount per transfer (SOL)" });
		const submit = screen.getByRole("button", { name: "Submit transaction" });
		await user.clear(target);
		await user.type(target, "invalid");
		expect(target).toHaveAttribute("aria-invalid", "true");
		expect(submit).toBeDisabled();
		await user.click(submit);
		await user.clear(target);
		await user.type(target, recipient);
		for (const value of ["0", "-1", "1.0000000001", "1e3"]) {
			await user.clear(amount);
			await user.type(amount, value);
			expect(amount).toHaveAttribute("aria-invalid", "true");
			expect(submit).toBeDisabled();
			await user.click(submit);
		}
		expect(f.services.submit).not.toHaveBeenCalled();
		await user.clear(amount);
		await user.type(amount, "0.000000001");
		expect(submit).toBeEnabled();
	});

	it("carries burner key source to execution and refreshes when the signer source changes", async () => {
		const user = userEvent.setup();
		const f = fixture();
		const legacy = { ...options, keySource: "prf" as const };
		const burner = { ...options, keySource: "burner" as const };
		f.services.listGrants.mockResolvedValue([{ signerAddress: address(1), options: burner }]);
		const view = mount(f.services, { options: burner });
		await selectSavedGrant();
		await ready();
		expect(f.services.refresh).toHaveBeenLastCalledWith({
			options: burner,
			signerAddress: address(1),
			signal: expect.any(AbortSignal),
		});
		await user.click(screen.getByRole("button", { name: "Submit transaction" }));
		await screen.findByText("Transfer finalized on chain.");
		expect(f.services.submit).toHaveBeenCalledWith(expect.objectContaining({ options: burner }));
		f.services.listGrants.mockResolvedValue([{ signerAddress: address(1), options: legacy }]);
		view.rerender(
			createElement(GrantExecutionPanel, { options: legacy, signedIn: true, services: f.services }),
		);
		await selectSavedGrant();
		await ready();
		expect(f.services.refresh).toHaveBeenCalledTimes(2);
		expect(f.services.refresh).toHaveBeenLastCalledWith({
			options: legacy,
			signerAddress: address(1),
			signal: expect.any(AbortSignal),
		});
	});

	it("aborts a pending read on selection change and suppresses its stale snapshot", async () => {
		const f = fixture();
		const old = deferred<GrantExecutionSnapshot>();
		f.services.refresh
			.mockReturnValueOnce(old.promise)
			.mockResolvedValue(snapshot({ signerAddress: address(2) }));
		const view = mount(f.services);
		await selectSavedGrant();
		await waitFor(() => expect(f.services.refresh).toHaveBeenCalled());
		const signal = f.services.refresh.mock.calls[0]![0].signal;
		view.rerender(
			createElement(GrantExecutionPanel, {
				options: { ...options, duration: "24h" },
				signedIn: true,
				services: f.services,
			}),
		);
		expect(signal.aborted).toBe(true);
		await selectSavedGrant();
		await screen.findByText(`Signer record: ${address(2)}`);
		await act(async () => {
			old.resolve(snapshot());
			await old.promise;
		});
		expect(screen.queryByText(`Signer record: ${address(1)}`)).not.toBeInTheDocument();
		expect(f.services.submit).not.toHaveBeenCalled();
	});

	it("aborts a pending submission on selection change and suppresses its stale outcome", async () => {
		const user = userEvent.setup();
		const f = fixture();
		const old = deferred<GrantExecutionOutcome>();
		f.services.submit.mockReturnValueOnce(old.promise);
		const view = mount(f.services);
		await selectSavedGrant();
		await ready();
		await user.click(screen.getByRole("button", { name: "Submit transaction" }));
		const signal = f.services.submit.mock.calls[0]![0].signal;
		f.services.refresh.mockResolvedValue(snapshot({ signerAddress: address(2) }));
		view.rerender(
			createElement(GrantExecutionPanel, {
				options: { ...options, duration: "24h" },
				signedIn: true,
				services: f.services,
			}),
		);
		expect(signal.aborted).toBe(true);
		await selectSavedGrant();
		await screen.findByText(`Signer record: ${address(2)}`);
		await act(async () => {
			old.resolve(outcome({ message: "Stale submission result" }));
			await old.promise;
		});
		expect(screen.queryByText("Stale submission result")).not.toBeInTheDocument();
		expect(screen.getByText(`Signer record: ${address(2)}`)).toBeVisible();
	});
});
