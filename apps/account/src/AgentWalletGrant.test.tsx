import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentWalletGrant } from "./AgentWalletGrant";
import type { AgentGrantBinding, AgentGrantService } from "./agent-grant-service";
import { programSnapshot, programUser, programWallet } from "./program-grants.test-fixtures";

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});
const publicKey = btoa(
	String.fromCharCode(
		...Uint8Array.from(
			"036b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296".match(/../g)!,
			(s) => parseInt(s, 16),
		),
	),
);
const request = JSON.stringify({ version: 1, name: "Trading agent", publicKey });
function setup(initialRequest = request) {
	const service = {
		create: vi.fn<AgentGrantService["create"]>(),
		resume: vi.fn<AgentGrantService["resume"]>(),
	};
	const grants = { load: vi.fn().mockResolvedValue(programSnapshot()) };
	const onCreated = vi.fn();
	const props = {
		user: programUser,
		service,
		grants,
		heading: <h1>Agents</h1>,
		onCreated,
		initialRequest,
	};
	return { service, grants, onCreated, props, view: render(<AgentWalletGrant {...props} />) };
}
async function open() {
	await screen.findByLabelText("Recipient address");
	expect(screen.queryByLabelText("Agent public request")).toBeNull();
}
async function reviewTransfer() {
	await open();
	fireEvent.change(screen.getByLabelText("Recipient address"), {
		target: { value: programWallet.vaultAddress },
	});
	fireEvent.change(screen.getByLabelText("Total SOL budget"), { target: { value: "1.000000001" } });
	await userEvent.click(screen.getByRole("button", { name: "Connect" }));
	await screen.findByRole("heading", { name: "Review agent access" });
}
describe("agent grant explicit review", () => {
	it("blocks review for retained wallets without v2 enrollment", async () => {
		const f = setup();
		f.grants.load.mockResolvedValue({
			...programSnapshot(),
			capabilities: { permissionVersion: 1, policyEnrollment: false },
		});
		await open();
		fireEvent.change(screen.getByLabelText("Recipient address"), {
			target: { value: programWallet.vaultAddress },
		});
		await userEvent.click(screen.getByRole("button", { name: "Connect" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("does not support new agent grants");
		expect(f.service.create).not.toHaveBeenCalled();
	});

	it("starts from CLI login without accepting a hand-written identity", async () => {
		const f = setup("");
		await userEvent.click(screen.getByRole("button", { name: "Connect agent" }));
		expect(screen.getByLabelText("Connect agent command")).toHaveTextContent(
			"vega agent login --agent claude",
		);
		expect(screen.queryByLabelText("Agent public request")).toBeNull();
		expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Check previous grant" })).toBeNull();
		expect(f.service.create).not.toHaveBeenCalled();
	});
	it("rejects an invalid login link without exposing grant approval", async () => {
		const f = setup('{"version":1}');
		expect(await screen.findByRole("alert")).toHaveTextContent("connection link is invalid");
		expect(screen.queryByRole("button", { name: "Approve with passkey" })).toBeNull();
		expect(f.service.create).not.toHaveBeenCalled();
	});

	it("keeps the agent picker on the page and opens setup in a dismissible dialog", async () => {
		setup("");
		expect(screen.queryByRole("dialog")).toBeNull();
		await userEvent.click(screen.getByText("Agent setup", { exact: true }));
		const picker = screen.getByRole("combobox", { name: "Agent" });
		expect(picker).toHaveTextContent("Claude");
		expect(picker).not.toHaveTextContent("Claude Code");
		await userEvent.click(picker);
		await userEvent.click(await screen.findByRole("option", { name: "Codex" }));
		expect(screen.getByLabelText("Agent login command")).toHaveTextContent(
			"vega agent login --agent codex",
		);
		await userEvent.click(screen.getByRole("button", { name: "Connect agent" }));
		expect(screen.getByRole("dialog", { name: "Connect an agent" })).toBeVisible();
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(picker).toHaveTextContent("Codex");
	});

	it("reads the wallet and presents exact access before requesting a passkey", async () => {
		const f = setup();
		expect(f.grants.load).not.toHaveBeenCalled();
		expect(f.service.create).not.toHaveBeenCalled();
		await reviewTransfer();
		expect(screen.getByText("1.000000001 SOL")).toBeVisible();
		expect(screen.getByText(programWallet.vaultAddress, { exact: true })).toBeVisible();
		expect(screen.getByText(/^10 transactions$/)).toBeVisible();
		expect(screen.getByText(`Agent key: ${publicKey}`)).toBeVisible();
		expect(f.grants.load).toHaveBeenCalledExactlyOnceWith({
			expectedIdentity: programUser,
			signal: expect.any(AbortSignal),
		});
		expect(f.service.create).not.toHaveBeenCalled();
		f.service.create.mockRejectedValueOnce(new DOMException("Cancelled", "NotAllowedError"));
		await userEvent.click(screen.getByRole("button", { name: "Approve with passkey" }));
		await screen.findByRole("alert");
		expect(f.service.create).toHaveBeenCalledTimes(1);
		expect(f.service.create.mock.calls[0]![0]).toMatchObject({
			agent: { version: 1, name: "Trading agent", publicKey },
			expectedIdentity: programUser,
		});
		expect(f.onCreated).not.toHaveBeenCalled();
	});
	it("reviews a customized transaction limit without an instruction-cap input", async () => {
		const f = setup();
		await open();
		fireEvent.change(screen.getByLabelText("Recipient address"), {
			target: { value: programWallet.vaultAddress },
		});
		fireEvent.change(screen.getByLabelText("Maximum transactions"), { target: { value: "7" } });
		expect(screen.queryByLabelText("Instructions overall")).toBeNull();
		await userEvent.click(screen.getByRole("button", { name: "Connect" }));
		await screen.findByRole("heading", { name: "Review agent access" });
		expect(screen.getByText(/^7 transactions$/)).toBeVisible();
		expect(f.service.create).not.toHaveBeenCalled();
	});
	it("requires acknowledgement of uncapped program access before passkey approval", async () => {
		const f = setup();
		await open();
		await userEvent.click(screen.getByRole("combobox", { name: "Allowed actions" }));
		await userEvent.click(
			await screen.findByRole("option", { name: "Use a program for trading or other actions" }),
		);
		fireEvent.change(screen.getByLabelText("Program address"), {
			target: { value: programWallet.programAddress },
		});
		fireEvent.change(screen.getByLabelText("Instruction prefix (hex, 1–8 bytes)"), {
			target: { value: "01ff" },
		});
		await userEvent.click(screen.getByRole("button", { name: "Connect" }));
		await screen.findByRole("heading", { name: "Review agent access" });
		const approve = screen.getByRole("button", { name: "Approve with passkey" });
		expect(approve).toBeDisabled();
		expect(f.service.create).not.toHaveBeenCalled();
		await userEvent.click(
			screen.getByRole("checkbox", {
				name: "I understand this program access has no spending cap.",
			}),
		);
		expect(approve).toBeEnabled();
		await userEvent.click(screen.getByRole("checkbox"));
		expect(approve).toBeDisabled();
	});
	it("retains the review and entered form values after native cancellation", async () => {
		const f = setup();
		f.service.create.mockRejectedValue(new DOMException("Approval cancelled", "NotAllowedError"));
		await reviewTransfer();
		await userEvent.click(screen.getByRole("button", { name: "Approve with passkey" }));
		expect(await screen.findByRole("alert")).toBeVisible();
		expect(screen.getByRole("heading", { name: "Review agent access" })).toBeVisible();
		expect(screen.getByRole("button", { name: "Approve with passkey" })).toBeEnabled();
		await userEvent.click(screen.getByRole("button", { name: "Edit permissions" }));
		expect(screen.getByText("Connected as Trading agent")).toBeVisible();
		expect(screen.getByLabelText("Total SOL budget")).toHaveValue("1.000000001");
		expect(screen.getByLabelText("Recipient address")).toHaveValue(programWallet.vaultAddress);
	});
	it("only offers recovery after an approval error and does not approve again", async () => {
		const f = setup();
		f.service.resume.mockRejectedValue(new Error("Still pending"));
		await open();
		expect(screen.queryByRole("button", { name: "Check connection" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Check previous grant" })).toBeNull();
		f.service.create.mockRejectedValueOnce(new Error("Confirmation interrupted"));
		await reviewTransfer();
		expect(screen.queryByRole("button", { name: "Check connection" })).toBeNull();
		await userEvent.click(screen.getByRole("button", { name: "Approve with passkey" }));
		await screen.findByRole("alert");
		await userEvent.click(screen.getByRole("button", { name: "Check connection" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("Still pending");
		expect(f.service.resume).toHaveBeenCalledExactlyOnceWith({
			expectedIdentity: programUser,
			signal: expect.any(AbortSignal),
		});
		expect(f.service.create).toHaveBeenCalledTimes(1);
		expect(f.grants.load).toHaveBeenCalledTimes(1);
	});
	it("aborts pending work and suppresses its late success when the identity changes", async () => {
		const f = setup();
		let finish!: (value: AgentGrantBinding) => void;
		f.service.create.mockReturnValue(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		await reviewTransfer();
		await userEvent.click(screen.getByRole("button", { name: "Approve with passkey" }));
		const input = f.service.create.mock.calls[0]![0];
		f.view.rerender(<AgentWalletGrant {...f.props} user={{ ...programUser, id: "other" }} />);
		await act(async () =>
			finish({
				version: 1,
				name: "Trading agent",
				publicKey,
				signerAddress: programWallet.programAddress,
				policyAddress: programWallet.walletAddress,
				policyBase64: input.policyBase64,
				policyHash: "hash",
				wallet: {
					...programWallet,
					address: programWallet.vaultAddress,
					domain: "",
					publicKey,
					algorithm: "es256",
					rpId: "example.test",
					origins: ["https://example.test"],
				},
			}),
		);
		expect(input.signal.aborted).toBe(true);
		await waitFor(() => expect(f.onCreated).not.toHaveBeenCalled());
		expect(screen.queryByRole("heading", { name: "Grant approved" })).not.toBeInTheDocument();
	});
});
