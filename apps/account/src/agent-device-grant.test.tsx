import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentWalletGrant } from "./AgentWalletGrant";
import type { AgentGrantService } from "./agent-grant-service";
import { programSnapshot, programUser, programWallet } from "./program-grants.test-fixtures";

afterEach(cleanup);

const request = JSON.stringify({
	version: 1,
	name: "Trading agent",
	publicKey: btoa(
		String.fromCharCode(
			...Uint8Array.from(
				"036b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296".match(/../g)!,
				(byte) => parseInt(byte, 16),
			),
		),
	),
});

function setup(expiresAt = Date.now() + 60_000, status?: string) {
	const service = {
		create: vi.fn<AgentGrantService["create"]>(),
		resume: vi.fn<AgentGrantService["resume"]>(),
	};
	const grants = { load: vi.fn().mockResolvedValue(programSnapshot()) };
	const connection = {
		userCode: "ABCD-EFGH",
		source: "https://app.example.test",
		expiresAt,
		...(status ? { status } : {}),
		deny: vi.fn<(signal: AbortSignal) => Promise<void>>().mockResolvedValue(undefined),
	};
	render(
		<AgentWalletGrant
			user={programUser}
			heading={<h1>Agents</h1>}
			initialRequest={request}
			service={service}
			grants={grants}
			onCreated={vi.fn()}
			connection={connection}
		/>,
	);
	return { service, grants, connection };
}

describe("device grant review", () => {
	it("shows the requesting origin and code without granting access on load", () => {
		const f = setup();
		expect(screen.getByText("https://app.example.test", { exact: false })).toBeVisible();
		expect(screen.getByText("ABCD-EFGH")).toBeVisible();
		expect(f.grants.load).not.toHaveBeenCalled();
		expect(f.service.create).not.toHaveBeenCalled();
	});

	it("denies explicitly without requesting a root assertion or creating a grant", async () => {
		const f = setup();
		await userEvent.click(screen.getByRole("button", { name: "Deny" }));
		expect(await screen.findByRole("heading", { name: "Connection denied" })).toBeVisible();
		expect(f.connection.deny).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal));
		expect(f.service.create).not.toHaveBeenCalled();
		expect(f.service.resume).not.toHaveBeenCalled();
		expect(screen.queryByLabelText("Recipient address")).toBeNull();
	});

	it("keeps review available after a denial request fails", async () => {
		const f = setup();
		f.connection.deny.mockRejectedValueOnce(new Error("Connection could not be denied."));
		await userEvent.click(screen.getByRole("button", { name: "Deny" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("Connection could not be denied.");
		expect(screen.getByLabelText("Recipient address")).toBeVisible();
		await userEvent.click(screen.getByRole("button", { name: "Deny" }));
		await screen.findByRole("heading", { name: "Connection denied" });
		expect(f.connection.deny).toHaveBeenCalledTimes(2);
	});

	it("blocks an expired request before loading or approving a policy", async () => {
		const f = setup(Date.now() - 1);
		fireEvent.change(screen.getByLabelText("Recipient address"), {
			target: { value: programWallet.vaultAddress },
		});
		await userEvent.click(screen.getByRole("button", { name: "Connect" }));
		await waitFor(() =>
			expect(screen.getByRole("alert")).toHaveTextContent("connection request expired"),
		);
		expect(f.grants.load).not.toHaveBeenCalled();
		expect(f.service.create).not.toHaveBeenCalled();
	});

	it("recovers committed approval after code expiry without offering another approval or denial", async () => {
		const f = setup(Date.now() - 1, "approved");
		expect(screen.queryByRole("button", { name: "Deny" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Approve with passkey" })).toBeNull();
		await userEvent.click(screen.getByRole("button", { name: "Check connection" }));
		await waitFor(() => expect(f.service.resume).toHaveBeenCalledTimes(1));
		expect(f.service.resume).toHaveBeenCalledWith({
			expectedIdentity: programUser,
			signal: expect.any(AbortSignal),
		});
		expect(screen.queryByRole("alert")).toBeNull();
		expect(f.grants.load).not.toHaveBeenCalled();
		expect(f.service.create).not.toHaveBeenCalled();
	});
});
