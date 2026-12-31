import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalPage } from "./ApprovalPage";
const finishApprovalHost = vi.fn();
const performApprovalPasskey = vi.fn().mockResolvedValue({ id: "assertion" });
const base = "/api/v1/approvals/host/flows/flow-1";
const completion = {
	code: "code",
	state: "state",
	flowId: "flow-1",
	origin: "https://app.example",
	returnUri: "https://app.example/callback",
	presentation: "popup",
};
const view = {
	flowId: "flow-1",
	kind: "approveAction",
	app: { id: "app", name: "Trusted app", origin: "https://app.example" },
	session: { subject: "person-1" },
	request: {
		status: "pending",
		description: "Release abc123 to production",
		request: {
			kind: "action",
			subject: "person-1",
			expiresAt: Date.now() + 60_000,
			action: {
				type: "deployment.release",
				schemaVersion: 1,
				resource: "production",
				parameters: { commit: "abc123" },
			},
		},
	},
};
beforeEach(() => {
	vi.clearAllMocks();
	window.history.replaceState({}, "", "/approve?flowId=flow-1&app=Fake&message=Fake");
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	window.history.replaceState({}, "", "/");
});

describe("trusted approval page", () => {
	it("uses service facts and denies without starting WebAuthn", async () => {
		const fetcher = vi
			.fn()
			.mockResolvedValueOnce(Response.json(view))
			.mockResolvedValueOnce(Response.json(completion));
		vi.stubGlobal("fetch", fetcher);
		render(<ApprovalPage passkey={performApprovalPasskey} onComplete={finishApprovalHost} />);
		expect(await screen.findByText("Trusted app")).toBeInTheDocument();
		expect(screen.queryByText("Fake")).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Deny" }));
		await waitFor(() => expect(finishApprovalHost).toHaveBeenCalledWith(completion));
		expect(performApprovalPasskey).not.toHaveBeenCalled();
		expect(fetcher.mock.calls[1]?.[0]).toBe(`${base}/challenge`);
		expect(JSON.parse(fetcher.mock.calls[1]?.[1].body)).toEqual({ decision: "deny" });
	});

	it("starts a fresh assertion only after the person presses Approve", async () => {
		const fetcher = vi
			.fn()
			.mockResolvedValueOnce(Response.json(view))
			.mockResolvedValueOnce(
				Response.json({ attemptId: "attempt-1", options: { challenge: "nonce" } }),
			)
			.mockResolvedValueOnce(Response.json(completion));
		vi.stubGlobal("fetch", fetcher);
		render(<ApprovalPage passkey={performApprovalPasskey} onComplete={finishApprovalHost} />);
		await screen.findByText("Trusted app");
		expect(screen.getByText("Release abc123 to production")).toBeInTheDocument();
		fireEvent.click(screen.getByText("Full signed request"));
		expect(screen.getByText(/"subject": "person-1"/)).toBeInTheDocument();
		expect(performApprovalPasskey).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Approve" }));
		await waitFor(() => expect(finishApprovalHost).toHaveBeenCalledWith(completion));
		expect(performApprovalPasskey).toHaveBeenCalledWith("authenticate", { challenge: "nonce" });
		expect(fetcher.mock.calls[2]?.[0]).toBe(`${base}/complete`);
		expect(JSON.parse(fetcher.mock.calls[2]?.[1].body)).toEqual({
			attemptId: "attempt-1",
			response: { id: "assertion" },
		});
	});

	it("does not present an approval when the service is unavailable", async () => {
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Unavailable", { status: 503 })));
		render(<ApprovalPage passkey={performApprovalPasskey} onComplete={finishApprovalHost} />);
		expect(await screen.findByRole("alert")).toHaveTextContent("unavailable");
		expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
	});

	it("releases its ceremony after a canceled passkey so the person can retry", async () => {
		const passkey = vi.fn().mockRejectedValue(new DOMException("Canceled", "NotAllowedError"));
		const fetcher = vi
			.fn()
			.mockResolvedValueOnce(Response.json(view))
			.mockResolvedValueOnce(Response.json({ attemptId: "attempt-1", options: {} }))
			.mockResolvedValueOnce(Response.json({ status: "canceled" }));
		vi.stubGlobal("fetch", fetcher);
		render(<ApprovalPage passkey={passkey} onComplete={finishApprovalHost} />);
		await screen.findByText("Trusted app");
		fireEvent.click(screen.getByRole("button", { name: "Approve" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("You can try again");
		expect(fetcher.mock.calls[2]?.[0]).toBe(`${base}/cancel-attempt`);
		expect(JSON.parse(fetcher.mock.calls[2]?.[1].body)).toEqual({ ceremonyId: "attempt-1" });
		expect(finishApprovalHost).not.toHaveBeenCalled();
	});
});
