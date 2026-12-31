import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { permissions } from "@vegakey/sdk/passkey-wallet";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentTable } from "./AgentTable";
import { clearAgentListSnapshots } from "./agent-list-cache";
import type { AgentListResult, AgentListService } from "./agent-list-service";
import { programGrant, programSnapshot, programUser as user } from "./program-grants.test-fixtures";

afterEach(() => {
	cleanup();
	clearAgentListSnapshots();
});

const publicKey = "AxERERERERERERERERERERERERERERERERERERERERER";
function snapshot(
	agents: Extract<AgentListResult, { state: "available" }>["agents"] = [],
): AgentListResult {
	const { grants: _grants, ...rest } = programSnapshot();
	return { ...rest, agents };
}
function service(result: AgentListResult = snapshot()) {
	return { load: vi.fn<AgentListService["load"]>().mockResolvedValue(result) };
}
async function connected(status: "active" | "pending" | "revoked" = "active") {
	const grant = await programGrant(
		permissions.transfers({
			validUntil: 2_000_000_000n,
			maxTransactions: 5,
			nativeSol: { total: 1_000_000_000n },
		}),
		{ status },
	);
	return snapshot([{ name: null, publicKey, grant }]);
}
function deferred() {
	let resolve!: (result: AgentListResult) => void;
	const promise = new Promise<AgentListResult>((finish) => {
		resolve = finish;
	});
	return { promise, resolve };
}

describe("connected agents table", () => {
	it.each(["active", "pending", "revoked"] as const)(
		"shows the full agent key and checked %s grant without enrollment actions",
		async (status) => {
			const trusted = service(await connected(status));
			render(<AgentTable user={user} service={trusted} />);
			const table = await screen.findByRole("table", { name: "Connected agents" });
			expect(
				within(table)
					.getAllByRole("columnheader")
					.map((cell) => cell.getAttribute("aria-label") ?? cell.textContent),
			).toEqual(["Agent key", "Permissions", "Status", "Expires", "Grant actions"]);
			expect(within(table).getByRole("rowheader", { name: publicKey })).toBeVisible();
			expect(within(table).getByText("Direct transfers")).toBeVisible();
			expect(
				within(table).getByText(
					{ active: "Active", pending: "Pending activation", revoked: "Revoked" }[status],
				),
			).toBeVisible();
			expect(table.querySelector("time")).toHaveAttribute(
				"datetime",
				new Date(2_000_000_000_000).toISOString(),
			);
			expect(
				within(table).getByRole("link", { name: `Manage grant for agent ${publicKey}` }),
			).toHaveAttribute("href", "/grants");
			expect(screen.queryByRole("button")).not.toBeInTheDocument();
			expect(trusted.load).toHaveBeenCalledExactlyOnceWith({
				expectedIdentity: user,
				signal: expect.any(AbortSignal),
			});
		},
	);

	it("keeps loading and failed reads separate from a confirmed empty table with retry", async () => {
		const pending = deferred();
		const trusted = service();
		trusted.load
			.mockReturnValueOnce(pending.promise)
			.mockRejectedValueOnce(new Error("Agent read failed. Try again."));
		const view = render(<AgentTable user={user} service={trusted} />);
		expect(screen.getByRole("status", { name: "Loading connected agents" })).toBeVisible();
		expect(screen.queryByText("No agents connected")).not.toBeInTheDocument();
		await act(async () => pending.resolve(snapshot()));
		expect(await screen.findByText("No agents connected")).toBeVisible();
		expect(screen.getByRole("cell", { name: /No agents connected/ })).toHaveAttribute(
			"colspan",
			"5",
		);
		view.rerender(<AgentTable user={user} service={trusted} refreshKey={1} />);
		expect(screen.getByText("No agents connected")).toBeVisible();
		expect(await screen.findByRole("alert")).toHaveTextContent("Agent read failed");
		expect(screen.getByText("No agents connected")).toBeVisible();
		await userEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(await screen.findByText("No agents connected")).toBeVisible();
		expect(trusted.load).toHaveBeenCalledTimes(3);
	});

	it.each(["unbound", "pending"] as const)(
		"shows %s wallet setup without claiming no agents exist",
		async (state) => {
			render(
				<AgentTable
					user={user}
					service={service({ accountId: user.id, checkedAt: 1800000000000, state })}
				/>,
			);
			expect(
				await screen.findByText(
					state === "unbound" ? /Finish wallet setup/ : /Wallet setup is pending/,
				),
			).toHaveAttribute("role", "status");
			expect(screen.queryByText("No agents connected")).not.toBeInTheDocument();
			expect(screen.queryByRole("table")).not.toBeInTheDocument();
		},
	);

	it.each(["identity", "service", "refresh"] as const)(
		"aborts and ignores a late read after a %s change",
		async (change) => {
			const old = deferred();
			const trusted = service();
			trusted.load.mockReturnValueOnce(old.promise);
			const replacement = change === "service" ? service() : trusted;
			const nextUser = change === "identity" ? { ...user, id: "account/two" } : user;
			const view = render(<AgentTable user={user} service={trusted} />);
			const signal = trusted.load.mock.calls[0]![0].signal;
			view.rerender(
				<AgentTable
					user={nextUser}
					service={replacement}
					refreshKey={change === "refresh" ? 1 : 0}
				/>,
			);
			expect(signal.aborted).toBe(true);
			expect(await screen.findByText("No agents connected")).toBeVisible();
			const result = await connected();
			await act(async () => old.resolve(result));
			expect(screen.queryByRole("rowheader", { name: publicKey })).not.toBeInTheDocument();
			expect(screen.getByText("No agents connected")).toBeVisible();
		},
	);

	it("retains rows during refresh, isolates service changes and aborts on unmount", async () => {
		const trusted = service(await connected());
		const view = render(<AgentTable user={user} service={trusted} />);
		await screen.findByRole("rowheader", { name: publicKey });
		const refresh = deferred();
		trusted.load.mockReturnValueOnce(refresh.promise);
		view.rerender(<AgentTable user={user} service={trusted} refreshKey={1} />);
		expect(screen.getByRole("rowheader", { name: publicKey })).toBeVisible();
		expect(
			screen.queryByRole("status", { name: "Loading connected agents" }),
		).not.toBeInTheDocument();
		const replacement = service();
		const pending = deferred();
		replacement.load.mockReturnValueOnce(pending.promise);
		view.rerender(<AgentTable user={user} service={replacement} refreshKey={1} />);
		expect(screen.queryByRole("rowheader", { name: publicKey })).not.toBeInTheDocument();
		expect(screen.getByRole("status", { name: "Loading connected agents" })).toBeVisible();
		expect(trusted.load.mock.calls[1]![0].signal.aborted).toBe(true);
		view.unmount();
		expect(replacement.load.mock.calls[0]![0].signal.aborted).toBe(true);
		await act(async () => {
			pending.resolve(snapshot());
			refresh.resolve(await connected());
		});
		expect(screen.queryByRole("table")).not.toBeInTheDocument();
	});
	it("restores rows on remount and retains them through a failed refresh and retry", async () => {
		const trusted = service(await connected());
		const view = render(<AgentTable user={user} service={trusted} />);
		await screen.findByRole("rowheader", { name: publicKey });
		view.unmount();
		trusted.load.mockRejectedValueOnce(new Error("Refresh unavailable"));
		render(<AgentTable user={user} service={trusted} />);
		expect(screen.getByRole("rowheader", { name: publicKey })).toBeVisible();
		expect(
			screen.queryByRole("status", { name: "Loading connected agents" }),
		).not.toBeInTheDocument();
		expect(await screen.findByRole("alert")).toHaveTextContent("Refresh unavailable");
		expect(screen.getByRole("rowheader", { name: publicKey })).toBeVisible();
		const pending = deferred();
		trusted.load.mockReturnValueOnce(pending.promise);
		await userEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(screen.getByRole("rowheader", { name: publicKey })).toBeVisible();
		expect(
			screen.queryByRole("status", { name: "Loading connected agents" }),
		).not.toBeInTheDocument();
		await act(async () => pending.resolve(snapshot()));
		expect(await screen.findByText("No agents connected")).toBeVisible();
		expect(screen.queryByRole("rowheader", { name: publicKey })).not.toBeInTheDocument();
		expect(trusted.load).toHaveBeenCalledTimes(3);
	});

	it("removes cached rows when a fresh read confirms wallet setup is unavailable", async () => {
		const trusted = service(await connected());
		const view = render(<AgentTable user={user} service={trusted} />);
		await screen.findByRole("rowheader", { name: publicKey });
		trusted.load.mockResolvedValueOnce({
			accountId: user.id,
			checkedAt: Date.now(),
			state: "unbound",
		});
		view.rerender(<AgentTable user={user} service={trusted} refreshKey={1} />);
		await screen.findByText(/Finish wallet setup/);
		expect(screen.queryByRole("rowheader", { name: publicKey })).not.toBeInTheDocument();
		view.unmount();
		const pending = deferred();
		trusted.load.mockReturnValueOnce(pending.promise);
		render(<AgentTable user={user} service={trusted} />);
		expect(screen.getByRole("status", { name: "Loading connected agents" })).toBeVisible();
		expect(screen.queryByRole("rowheader", { name: publicKey })).not.toBeInTheDocument();
	});
});
