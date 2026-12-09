import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { exactMints, owners, permissions } from "@vegakey/sdk/passkey-wallet";
import { vegakeyToast } from "@vegakey/design-system/react";
import { ProgramAccountGrants } from "./ProgramAccountGrants";
import { clearProgramGrantsSnapshots } from "./program-grants-cache";
import {
	programAddressText,
	type ProgramGrant,
	type ProgramGrantsResult,
	type ProgramGrantsService,
} from "./program-grants-service";
import {
	programGrant,
	nativeProgramGrant,
	programSnapshot,
	programUser as user,
} from "./program-grants.test-fixtures";

afterEach(() => {
	cleanup();
	clearProgramGrantsSnapshots();
	vi.useRealTimers();
	vi.restoreAllMocks();
});
function service(result: ProgramGrantsResult = programSnapshot()) {
	return { load: vi.fn<ProgramGrantsService["load"]>().mockResolvedValue(result) };
}
async function openGrant(grant: ProgramGrant) {
	await userEvent.click(await screen.findByRole("button", { name: `View grant ${grant.grantId}` }));
	return within(screen.getByRole("region", { name: "Grant details" }));
}
describe("passkey grant revocation", () => {
	it("shows the exact native authority and revokes its independent record from details", async () => {
		const grant = await nativeProgramGrant();
		const trusted = {
			...service(programSnapshot([grant])),
			revoke: vi
				.fn<NonNullable<ProgramGrantsService["revoke"]>>()
				.mockResolvedValue(
					programSnapshot([
						{ ...grant, signerStatus: "revoked", grantStatus: "revoked", status: "revoked" },
					]),
				),
		};
		render(<ProgramAccountGrants user={user} service={trusted} />);
		expect(await screen.findByText("Solana authority")).toBeVisible();
		const details = await openGrant(grant);
		expect(
			details.getByRole("rowheader", { name: "Authority address" }).closest("tr"),
		).toHaveTextContent(grant.authorityAddress!);
		expect(details.queryByRole("rowheader", { name: "Algorithm" })).toBeNull();
		await userEvent.click(details.getByRole("button", { name: "Revoke with passkey" }));
		await waitFor(() =>
			expect(trusted.revoke).toHaveBeenCalledWith(expect.objectContaining({ grant })),
		);
		expect(await details.findByText("Revoked", { exact: true })).toBeVisible();
	});

	it("revokes only the pressed row and waits for a confirmed snapshot before changing status", async () => {
		const createdAt = Date.UTC(2026, 11, 3, 19, 15);
		const first = await programGrant(undefined, { createdAt });
		const second = await programGrant(undefined, {
			grantId: "2",
			policyAddress: programAddressText(new Uint8Array(32).fill(8)),
		});
		const trusted = {
			...service(programSnapshot([first, second])),
			revoke: vi.fn<NonNullable<ProgramGrantsService["revoke"]>>(),
		};
		let finish!: (result: ProgramGrantsResult) => void;
		trusted.revoke.mockReturnValue(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		const success = vi.spyOn(vegakeyToast, "success");
		render(<ProgramAccountGrants user={user} service={trusted} />);
		const button = await screen.findByRole("button", { name: "Revoke grant 1 with passkey" });
		await userEvent.click(button);
		expect(trusted.revoke).toHaveBeenCalledExactlyOnceWith({
			expectedIdentity: user,
			grant: first,
			signal: expect.any(AbortSignal),
		});
		expect(button).toBeDisabled();
		expect(button).toHaveTextContent("Revoking…");
		expect(screen.getByRole("button", { name: "Revoke grant 2 with passkey" })).toBeDisabled();
		expect(screen.queryByRole("region", { name: "Grant details" })).not.toBeInTheDocument();
		expect(screen.queryByText("Revoked", { exact: true })).not.toBeInTheDocument();
		expect(success).not.toHaveBeenCalled();
		await act(async () =>
			finish(
				programSnapshot([
					{
						...first,
						createdAt: null,
						status: "revoked",
						grantStatus: "revoked",
						signerStatus: "revoked",
					},
					second,
				]),
			),
		);
		expect(await screen.findByText("Revoked", { exact: true })).toBeVisible();
		expect(
			document.querySelector(`time[datetime="${new Date(createdAt).toISOString()}"]`),
		).toBeVisible();
		expect(
			screen.queryByRole("button", { name: "Revoke grant 1 with passkey" }),
		).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Revoke grant 2 with passkey" })).toBeEnabled();
		expect(success).toHaveBeenCalledWith("Grant revoked.", { id: "account-grant-revocation" });
	});
	it("keeps a grant after passkey cancellation and allows retry from its detail card", async () => {
		const grant = await programGrant();
		const trusted = {
			...service(programSnapshot([grant])),
			revoke: vi.fn<NonNullable<ProgramGrantsService["revoke"]>>(),
		};
		trusted.revoke.mockRejectedValueOnce(new DOMException("Dismissed", "NotAllowedError"));
		trusted.revoke.mockResolvedValueOnce(
			programSnapshot([
				{ ...grant, status: "revoked", grantStatus: "revoked", signerStatus: "revoked" },
			]),
		);
		const error = vi.spyOn(vegakeyToast, "error");
		render(<ProgramAccountGrants user={user} service={trusted} />);
		const details = await openGrant(grant);
		await userEvent.click(details.getByRole("button", { name: "Revoke with passkey" }));
		await waitFor(() =>
			expect(error).toHaveBeenCalledWith("Grant revocation was cancelled.", {
				id: "account-grant-revocation",
			}),
		);
		expect(details.getByText("Active", { exact: true })).toBeVisible();
		expect(details.getByRole("row", { name: "Status Active" })).toBeVisible();
		expect(details.queryByText("Use your main passkey to revoke this grant.")).toBeNull();
		await userEvent.click(details.getByRole("button", { name: "Revoke with passkey" }));
		expect(await details.findByText("Revoked", { exact: true })).toBeVisible();
		expect(details.queryByRole("button", { name: "Revoke with passkey" })).not.toBeInTheDocument();
		expect(trusted.revoke).toHaveBeenCalledTimes(2);
	});
	it("aborts an older read and suppresses focus refresh while revocation is pending", async () => {
		const grant = await programGrant();
		const trusted = {
			...service(programSnapshot([grant])),
			revoke: vi.fn<NonNullable<ProgramGrantsService["revoke"]>>(),
		};
		let finishRead!: (result: ProgramGrantsResult) => void;
		let finishRevoke!: (result: ProgramGrantsResult) => void;
		trusted.revoke.mockReturnValue(
			new Promise((resolve) => {
				finishRevoke = resolve;
			}),
		);
		render(<ProgramAccountGrants user={user} service={trusted} />);
		await screen.findByRole("button", { name: "View grant 1" });
		trusted.load.mockReturnValueOnce(
			new Promise((resolve) => {
				finishRead = resolve;
			}),
		);
		act(() => {
			fireEvent(window, new Event("focus"));
		});
		await waitFor(() => expect(trusted.load).toHaveBeenCalledTimes(2));
		await userEvent.click(screen.getByRole("button", { name: "Revoke grant 1 with passkey" }));
		expect(trusted.load.mock.calls[1]![0].signal.aborted).toBe(true);
		act(() => {
			fireEvent(window, new Event("focus"));
		});
		await act(async () => {});
		expect(trusted.load).toHaveBeenCalledTimes(2);
		await act(async () =>
			finishRevoke(
				programSnapshot([
					{ ...grant, status: "revoked", grantStatus: "revoked", signerStatus: "revoked" },
				]),
			),
		);
		await act(async () => finishRead(programSnapshot([grant])));
		expect(screen.getByText("Revoked", { exact: true })).toBeVisible();
	});
	it("aborts on account change and ignores a late revocation completion", async () => {
		const grant = await programGrant();
		const trusted = {
			...service(programSnapshot([grant])),
			revoke: vi.fn<NonNullable<ProgramGrantsService["revoke"]>>(),
		};
		let finish!: (result: ProgramGrantsResult) => void;
		trusted.revoke.mockReturnValue(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		const success = vi.spyOn(vegakeyToast, "success");
		const view = render(<ProgramAccountGrants user={user} service={trusted} />);
		await userEvent.click(
			await screen.findByRole("button", { name: "Revoke grant 1 with passkey" }),
		);
		const signal = trusted.revoke.mock.calls[0]![0].signal;
		view.unmount();
		expect(signal.aborted).toBe(true);
		await act(async () => finish(programSnapshot([{ ...grant, status: "revoked" }])));
		expect(success).not.toHaveBeenCalled();
	});
});
describe("on-chain account permissions", () => {
	it("shows the API's creation date in the overview and details independently of policy start", async () => {
		const createdAt = Date.UTC(2026, 11, 3, 19, 15);
		const grant = await programGrant(undefined, { createdAt });
		render(<ProgramAccountGrants user={user} service={service(programSnapshot([grant]))} />);
		const table = await screen.findByRole("table", { name: "On-chain permissions" });
		const created = table.querySelector(`time[datetime="${new Date(createdAt).toISOString()}"]`);
		expect(created).toBeVisible();
		expect(within(table).queryByTitle("Creation time unavailable")).not.toBeInTheDocument();
		const details = await openGrant(grant);
		const row = details.getByRole("rowheader", { name: "Created" }).closest("tr")!;
		expect(row.querySelector("time")).toHaveAttribute(
			"datetime",
			new Date(createdAt).toISOString(),
		);
		expect(details.getByRole("rowheader", { name: "Starts" })).toBeVisible();
	});
	it("discovers a newly created grant when returning to an already-open tab", async () => {
		vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
		const trusted = service();
		render(<ProgramAccountGrants user={user} service={trusted} />);
		expect(await screen.findByText("No grants yet")).toBeVisible();
		trusted.load.mockResolvedValue(programSnapshot([await programGrant()]));
		act(() => {
			fireEvent(document, new Event("visibilitychange"));
			fireEvent(window, new Event("focus"));
		});
		expect(await screen.findByRole("button", { name: "View grant 1" })).toBeVisible();
		expect(trusted.load).toHaveBeenCalledTimes(2);
		expect(
			screen.queryByRole("status", { name: "Loading on-chain grants" }),
		).not.toBeInTheDocument();
	});
	it("refreshes visible grants periodically and pauses reads in a hidden tab", async () => {
		const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
		const trusted = service();
		const grant = await programGrant();
		vi.useFakeTimers();
		const view = render(<ProgramAccountGrants user={user} service={trusted} />);
		await act(async () => {});
		expect(screen.getByText("No grants yet")).toBeVisible();
		trusted.load.mockResolvedValue(programSnapshot([grant]));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(15_000);
		});
		expect(screen.getByRole("button", { name: "View grant 1" })).toBeVisible();
		expect(trusted.load).toHaveBeenCalledTimes(2);
		visibility.mockReturnValue("hidden");
		await act(async () => {
			await vi.advanceTimersByTimeAsync(30_000);
		});
		expect(trusted.load).toHaveBeenCalledTimes(2);
		visibility.mockReturnValue("visible");
		await act(async () => {
			fireEvent(document, new Event("visibilitychange"));
		});
		expect(trusted.load).toHaveBeenCalledTimes(3);
		view.unmount();
		await act(async () => {
			await vi.advanceTimersByTimeAsync(30_000);
			fireEvent(window, new Event("focus"));
		});
		expect(trusted.load).toHaveBeenCalledTimes(3);
	});
	it("replaces a pending old read on focus and discards its late completion", async () => {
		vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
		const trusted = service();
		let finishOld!: (result: ProgramGrantsResult) => void;
		trusted.load.mockReturnValueOnce(
			new Promise((resolve) => {
				finishOld = resolve;
			}),
		);
		render(<ProgramAccountGrants user={user} service={trusted} />);
		trusted.load.mockResolvedValue(programSnapshot([await programGrant()]));
		act(() => {
			fireEvent(window, new Event("focus"));
		});
		expect(await screen.findByRole("button", { name: "View grant 1" })).toBeVisible();
		expect(trusted.load.mock.calls[0]![0].signal.aborted).toBe(true);
		await act(async () => finishOld(programSnapshot()));
		expect(screen.getByRole("button", { name: "View grant 1" })).toBeVisible();
	});
	it("shows a table skeleton on first load and cached rows while refreshing on reopen", async () => {
		const grant = await programGrant();
		const trusted = service();
		let finishFirst!: (result: ProgramGrantsResult) => void;
		let finishRefresh!: (result: ProgramGrantsResult) => void;
		trusted.load.mockReturnValueOnce(
			new Promise((resolve) => {
				finishFirst = resolve;
			}),
		);
		const view = render(<ProgramAccountGrants user={user} service={trusted} />);
		expect(screen.getByRole("status", { name: "Loading on-chain grants" })).toBeVisible();
		expect(screen.queryByRole("table", { name: "On-chain permissions" })).not.toBeInTheDocument();
		await act(async () => finishFirst(programSnapshot([grant])));
		expect(await screen.findByRole("button", { name: "View grant 1" })).toBeVisible();
		expect(
			screen.queryByRole("status", { name: "Loading on-chain grants" }),
		).not.toBeInTheDocument();
		view.unmount();
		trusted.load.mockReturnValueOnce(
			new Promise((resolve) => {
				finishRefresh = resolve;
			}),
		);
		const reopened = render(<ProgramAccountGrants user={user} service={trusted} />);
		expect(screen.getByRole("button", { name: "View grant 1" })).toBeVisible();
		expect(
			screen.queryByRole("status", { name: "Loading on-chain grants" }),
		).not.toBeInTheDocument();
		expect(trusted.load).toHaveBeenCalledTimes(2);
		const details = await openGrant(grant);
		await act(async () => finishRefresh(programSnapshot([{ ...grant, status: "revoked" }])));
		expect(screen.getByRole("region", { name: "Grant details" })).toBeVisible();
		expect(details.getByText("Revoked", { selector: "span" })).toBeVisible();
		expect(screen.queryByRole("table", { name: "On-chain permissions" })).not.toBeInTheDocument();
		await userEvent.click(details.getByRole("button", { name: "Back to grants" }));
		expect(await screen.findByText("Revoked", { selector: "span" })).toBeVisible();
		reopened.unmount();
		trusted.load.mockRejectedValueOnce(new Error("Refresh failed. Try again."));
		render(<ProgramAccountGrants user={user} service={trusted} />);
		expect(await screen.findByRole("alert")).toHaveTextContent("Refresh failed.");
		expect(screen.getByRole("table", { name: "On-chain permissions" })).toBeVisible();
		expect(screen.getByText("Revoked", { selector: "span" })).toBeVisible();
		expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
	});
	it("reads on entry and keeps failures separate from an empty retained list with GET-only retry", async () => {
		const trusted = service();
		trusted.load.mockRejectedValueOnce(new Error("Chain read failed. Try again."));
		render(<ProgramAccountGrants user={user} service={trusted} />);
		expect(await screen.findByRole("alert")).toHaveTextContent("Chain read failed");
		expect(screen.queryByText(/No grants yet/)).not.toBeInTheDocument();
		await userEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(await screen.findByText("No grants yet")).toBeVisible();
		const emptyTable = screen.getByRole("table", { name: "On-chain permissions" });
		expect(
			within(emptyTable)
				.getAllByRole("columnheader")
				.map((cell) => cell.textContent),
		).toEqual(["Permissions", "Signing", "Status", "Created", "Expires", ""]);
		expect(within(emptyTable).getByRole("cell", { name: /No grants yet/ })).toHaveAttribute(
			"colspan",
			"6",
		);
		expect(trusted.load).toHaveBeenCalledTimes(2);
		expect(trusted.load.mock.calls[0]?.[0].expectedIdentity).toBe(user);
		expect(screen.queryAllByRole("button")).toHaveLength(0);
		expect(screen.queryByRole("heading", { name: "Grants" })).not.toBeInTheDocument();
		expect(
			screen.queryByText(/Permissions retained by your wallet program/),
		).not.toBeInTheDocument();
		expect(screen.queryByText(/Closed policies are omitted/)).not.toBeInTheDocument();
	});
	it.each(["pending", "unbound"] as const)(
		"shows %s without asserting an empty permission list",
		async (state) => {
			render(
				<ProgramAccountGrants
					user={user}
					service={service({ accountId: user.id, checkedAt: 1800000000000, state })}
				/>,
			);
			expect(
				await screen.findByText(
					state === "pending" ? /Wallet setup is pending/ : /This account has no wallet binding/,
				),
			).toBeVisible();
			expect(screen.queryByText(/No grants yet/)).not.toBeInTheDocument();
		},
	);
	it("displays exact direct budgets, raw mint units and recipient owner restrictions", async () => {
		const mint = new Uint8Array(32).fill(20),
			owner = new Uint8Array(32).fill(30);
		const grant = await programGrant(
			permissions.transfers({
				validUntil: 2000000000n,
				maxTransactions: 7,
				nativeSol: { total: 1000000001n },
				tokens: exactMints([{ program: "spl-token", mint, totalRawAmount: 18446744073709551615n }]),
				recipients: owners([owner]),
			}),
			{
				remainingTransactions: "0",
				remainingNative: "1",
				remainingTokens: ["9007199254740993", ...Array(7).fill("0")],
				status: "exhausted",
			},
		);
		render(<ProgramAccountGrants user={user} service={service(programSnapshot([grant]))} />);
		const details = await openGrant(grant);
		expect(details.getByText("0.000000001 SOL remaining of 1.000000001 SOL")).toBeVisible();
		expect(details.queryByText("Instructions remaining")).not.toBeInTheDocument();
		expect(
			details.getByRole("rowheader", { name: "Transactions remaining" }).closest("tr"),
		).toHaveTextContent("0");
		expect(screen.getByText("9,007,199,254,740,993 base units")).toBeVisible();
		expect(screen.getByText("18,446,744,073,709,551,615 base units")).toBeVisible();
		expect(screen.getByText(/Token decimals unavailable/)).toBeVisible();
		expect(screen.queryByText(/Remaining allowance is not your wallet balance/)).toBeNull();
		expect(screen.getByText(programAddressText(owner))).toBeVisible();
		expect(details.getByText("Direct transfers")).toBeVisible();
		expect(details.getByText("Exhausted")).toBeVisible();
		const fields = details.getByRole("table", { name: "Grant permissions" });
		expect(within(fields).getByRole("rowheader", { name: "Delegate" })).toBeVisible();
		const tokens = within(fields).getByRole("table", { name: "Token selector" });
		expect(within(tokens).getByRole("columnheader", { name: "Program" })).toBeVisible();
		expect(within(tokens).getByRole("columnheader", { name: "Mint" })).toBeVisible();
		expect(within(tokens).getByRole("columnheader", { name: "Remaining" })).toBeVisible();
		expect(within(tokens).getByRole("columnheader", { name: "Spending limit" })).toBeVisible();
		expect(within(tokens).getByText(programAddressText(mint))).toBeVisible();
	});
	it("omits token details for a SOL-only grant", async () => {
		const grant = await programGrant(
			permissions.transfers({ validUntil: 2000000000n, nativeSol: { total: 1000000000n } }),
		);
		render(<ProgramAccountGrants user={user} service={service(programSnapshot([grant]))} />);
		const details = await openGrant(grant);
		expect(details.getByRole("rowheader", { name: "SOL spending limit" })).toBeVisible();
		expect(details.queryByRole("rowheader", { name: "Token selector" })).toBeNull();
		expect(details.queryByText("No tokens")).toBeNull();
	});
	it("uses verified mint decimals for readable token allowances without changing raw values", async () => {
		const grant = await programGrant(
			permissions.transfers({
				validUntil: 2000000000n,
				tokens: exactMints([
					{ program: "spl-token", mint: new Uint8Array(32).fill(20), totalRawAmount: 100_000_000n },
				]),
			}),
			{
				remainingTokens: ["7654321", ...Array(7).fill("0")],
				tokenDecimals: [6, ...Array(7).fill(null)],
			},
		);
		render(<ProgramAccountGrants user={user} service={service(programSnapshot([grant]))} />);
		const details = await openGrant(grant);
		expect(details.getByText("7.654321 tokens")).toBeVisible();
		expect(details.getByText("100 tokens")).toHaveAttribute(
			"title",
			"100,000,000 token base units · 6 decimals",
		);
		expect(screen.queryByText(/Token decimals unavailable/)).not.toBeInTheDocument();
		expect(screen.queryByRole("rowheader", { name: "SOL spending limit" })).not.toBeInTheDocument();
		await userEvent.click(details.getByText("Exact permission details"));
		expect(screen.getByRole("article").querySelector("pre")).toHaveTextContent('"7654321"');
	});
	it.each(["es256", "ml-dsa-44", "falcon-512", "winternitz"] as const)(
		"shows %s and full authority using snapshot status without automatic actions",
		async (algorithm) => {
			const grant = await programGrant(undefined, { algorithm });
			const trusted = service(programSnapshot([grant]));
			render(<ProgramAccountGrants user={user} service={trusted} />);
			expect(
				await screen.findByText(
					{
						es256: "ES256",
						"ml-dsa-44": "ML-DSA-44",
						"falcon-512": "Falcon-512",
						winternitz: "Winternitz",
					}[algorithm],
				),
			).toBeVisible();
			const details = await openGrant(grant);
			expect(details.getByText("Full execution")).toBeVisible();
			expect(screen.getByText("No financial cap")).toBeVisible();
			expect(details.getByText("Active", { selector: "span" })).toBeVisible();
			expect(details.getByText(grant.signerAddress)).toBeVisible();
			expect(screen.queryByText(/Application/)).not.toBeInTheDocument();
			expect(screen.getAllByRole("button")).toHaveLength(1);
			expect(details.getByRole("button", { name: "Back to grants" })).toBeVisible();
			expect(trusted.load).toHaveBeenCalledOnce();
			await userEvent.click(screen.getByText("Exact permission details"));
			expect(screen.getByText('"walletNonce"').closest("code")).toHaveTextContent(
				'"walletNonce": "0"',
			);
		},
	);
	it("shows trusted program prefixes and unrestricted financial authority", async () => {
		const program = new Uint8Array(32).fill(10);
		const grant = await programGrant(
			permissions.trustedPrograms({
				validUntil: 2000000000n,
				rules: [{ program, instructionPrefix: Uint8Array.of(1, 255) }],
			}),
		);
		render(<ProgramAccountGrants user={user} service={service(programSnapshot([grant]))} />);
		const details = await openGrant(grant);
		expect(details.getByText("Trusted programs")).toBeVisible();
		expect(screen.getByText(/Instruction prefix 0x01ff/)).toHaveTextContent(
			programAddressText(program),
		);
		expect(screen.getByText("No financial cap")).toBeVisible();
	});
	it.each(["pending", "expired", "revoked", "exhausted"] as const)(
		"renders the chain's %s status",
		async (status) => {
			const grant = await programGrant(undefined, { status });
			render(<ProgramAccountGrants user={user} service={service(programSnapshot([grant]))} />);
			expect(
				await screen.findByText(
					{
						pending: "Pending activation",
						expired: "Expired",
						revoked: "Revoked",
						exhausted: "Exhausted",
					}[status],
					{ selector: "span" },
				),
			).toBeVisible();
		},
	);
	it("lists compact permission rows and opens only the selected grant by row click", async () => {
		const first = await programGrant();
		const second = await programGrant(undefined, {
			grantId: "2",
			policyAddress: programAddressText(new Uint8Array(32).fill(8)),
			signerAddress: programAddressText(new Uint8Array(32).fill(9)),
			status: "expired",
		});
		render(
			<ProgramAccountGrants user={user} service={service(programSnapshot([first, second]))} />,
		);
		const table = await screen.findByRole("table", { name: "On-chain permissions" });
		expect(
			within(table)
				.getAllByRole("columnheader")
				.map((cell) => cell.getAttribute("aria-label") ?? cell.textContent),
		).toEqual(["Permissions", "Signing", "Status", "Created", "Expires", "Grant actions"]);
		expect(within(table).getAllByRole("row")).toHaveLength(3);
		expect(within(table).getAllByTitle("Creation time unavailable")).toHaveLength(2);
		expect(within(table).queryByText(first.signerAddress)).not.toBeInTheDocument();
		expect(within(table).queryByText(second.signerAddress)).not.toBeInTheDocument();
		expect(screen.queryByText("No financial cap")).not.toBeInTheDocument();
		expect(screen.queryByText(/Read snapshot:/)).not.toBeInTheDocument();
		expect(screen.queryByText("Exact chain snapshot")).not.toBeInTheDocument();
		const opener = within(table).getByRole("button", { name: "View grant 2" });
		await userEvent.click(within(table).getAllByRole("rowheader").at(-1)!);
		const details = screen.getByRole("region", { name: "Grant details" });
		expect(screen.getAllByRole("region", { name: "Grant details" })).toHaveLength(1);
		expect(within(details).getByRole("heading", { name: "Grant permissions" })).toHaveFocus();
		expect(within(details).getByText(second.signerAddress)).toBeVisible();
		expect(within(details).queryByText(first.signerAddress)).not.toBeInTheDocument();
		expect(table).toBeInTheDocument();
		expect(table).not.toBeVisible();
		expect(screen.queryByRole("heading", { name: "Grants" })).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Refresh permissions" })).not.toBeInTheDocument();
		expect(screen.queryByText(/Closed policies are omitted/)).not.toBeInTheDocument();
		expect(within(details).getAllByRole("article")).toHaveLength(1);
		await userEvent.click(within(details).getByRole("button", { name: "Back to grants" }));
		expect(screen.queryByRole("region", { name: "Grant details" })).not.toBeInTheDocument();
		expect(table).toBeVisible();
		await waitFor(() => expect(opener).toHaveFocus());
	});
	it.each(["{Enter}", " "])("opens a grant with %s and restores action focus", async (key) => {
		const grant = await programGrant();
		render(<ProgramAccountGrants user={user} service={service(programSnapshot([grant]))} />);
		const opener = await screen.findByRole("button", { name: "View grant 1" });
		act(() => opener.focus());
		await userEvent.keyboard(key);
		const details = screen.getByRole("region", { name: "Grant details" });
		expect(within(details).getByRole("heading", { name: "Grant permissions" })).toHaveFocus();
		await userEvent.click(within(details).getByRole("button", { name: "Back to grants" }));
		await waitFor(() => expect(opener).toHaveFocus());
	});

	it("aborts and ignores an old identity's late completion", async () => {
		const trusted = service();
		let finish!: (value: ProgramGrantsResult) => void;
		trusted.load.mockReturnValueOnce(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		const view = render(<ProgramAccountGrants user={user} service={trusted} />);
		const oldSignal = trusted.load.mock.calls[0]![0].signal;
		view.rerender(<ProgramAccountGrants user={{ ...user, id: "account/two" }} service={trusted} />);
		expect(oldSignal.aborted).toBe(true);
		await screen.findByText(/No grants yet/);
		const grant = await programGrant();
		await act(async () => finish(programSnapshot([grant])));
		expect(
			screen.queryByRole("button", { name: `View grant ${grant.grantId}` }),
		).not.toBeInTheDocument();
	});
	it("hides the previous snapshot on service change and aborts on unmount", async () => {
		const grant = await programGrant();
		const view = render(
			<ProgramAccountGrants user={user} service={service(programSnapshot([grant]))} />,
		);
		await screen.findByRole("button", { name: `View grant ${grant.grantId}` });
		let finish!: (value: ProgramGrantsResult) => void;
		const replacement = service();
		replacement.load.mockReturnValueOnce(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		view.rerender(<ProgramAccountGrants user={user} service={replacement} />);
		expect(
			screen.queryByRole("button", { name: `View grant ${grant.grantId}` }),
		).not.toBeInTheDocument();
		view.unmount();
		expect(replacement.load.mock.calls[0]![0].signal.aborted).toBe(true);
		await act(async () => finish(programSnapshot([grant])));
		expect(within(document.body).queryByText(grant.signerAddress)).not.toBeInTheDocument();
	});
});
