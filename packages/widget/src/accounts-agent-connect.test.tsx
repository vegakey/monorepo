import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { VegakeyAccountSurface } from "./accounts";

function connect(accountUrl = "https://account.vegakey.org") {
	return render(
		<VegakeyAccountSurface
			mode="agent-access"
			network="localnet"
			agentConnection={{ accountUrl }}
		/>,
	);
}

describe("CLI agent connection", () => {
	it("offers setup without an account session or sample approval", async () => {
		const user = userEvent.setup();
		connect();
		expect(screen.getByRole("heading", { name: "Connect an agent" })).toBeInTheDocument();
		expect(screen.getByLabelText("Agent login command")).toHaveTextContent(
			"vega agent login --agent claude",
		);
		expect(screen.getAllByRole("textbox")).toHaveLength(8);
		expect(screen.queryByText("Sample Vegakey account")).toBeNull();
		expect(screen.queryByRole("button", { name: /Approve|Preview approval/ })).toBeNull();
		expect(screen.queryByText("Solana Mainnet")).toBeNull();
		expect(screen.getByRole("group", { name: "Network: Solana Localnet" })).toBeVisible();
		expect(screen.queryByText(/Choose permissions and limits in your account/)).toBeNull();
		await user.click(screen.getByRole("combobox", { name: "Agent to connect" }));
		await user.click(await screen.findByRole("option", { name: "Codex" }));
		expect(screen.getByLabelText("Agent login command")).toHaveTextContent(
			"vega agent login --agent codex",
		);
	});

	it("opens the exact code in the configured portal only when complete and retains a fallback link", () => {
		const open = vi.spyOn(window, "open").mockReturnValue(null);
		connect("https://account.vegakey.localhost");
		expect(screen.getByLabelText("Agent login command")).toHaveTextContent(
			"--account-url https://account.vegakey.localhost",
		);
		const first = screen.getAllByRole("textbox")[0]!;
		fireEvent.paste(first, { clipboardData: { getData: () => "abcd-123" } });
		expect(open).not.toHaveBeenCalled();
		fireEvent.paste(first, { clipboardData: { getData: () => "abcd-1234" } });
		const url = "https://account.vegakey.localhost/agents#device=ABCD-1234";
		expect(open).toHaveBeenCalledExactlyOnceWith(url, "_blank", "noopener,noreferrer");
		expect(screen.getByRole("link", { name: "Open connection review" })).toHaveAttribute(
			"href",
			url,
		);
		fireEvent.paste(first, { clipboardData: { getData: () => "abcd-1234" } });
		expect(open).toHaveBeenCalledOnce();
	});

	it.each([
		"javascript:alert(1)",
		"http://account.example.com",
		"https://user:pass@account.example.com",
		"https://account.example.com/other",
		"https://account.example.com?redirect=evil",
	])("rejects an invalid portal configuration: %s", (url) => {
		connect(url);
		expect(screen.getByRole("alert")).toHaveTextContent("Check the account portal configuration");
		expect(screen.queryByRole("textbox")).toBeNull();
	});
});
