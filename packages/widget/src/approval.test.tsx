import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VegakeyApprovalReview } from "./approval";
import { displayVegakeyApprovalText } from "./approval-text";
afterEach(cleanup);

describe("approval review", () => {
	it("shows exact message content and keeps Deny separate from Approve", () => {
		const approve = vi.fn();
		const deny = vi.fn();
		render(
			<VegakeyApprovalReview
				appName="Deploy"
				requestingOrigin="https://deploy.example"
				subject="person-1"
				expiresAt={Date.now() + 60_000}
				content={{
					kind: "message",
					purpose: "Release approval",
					message: "Ship release 42\n  keep spacing",
				}}
				onApprove={approve}
				onDeny={deny}
			/>,
		);
		expect(screen.getByText(/Ship release 42/).textContent).toBe("Ship release 42\n  keep spacing");
		fireEvent.click(screen.getByRole("button", { name: "Deny" }));
		expect(deny).toHaveBeenCalledOnce();
		expect(approve).not.toHaveBeenCalled();
	});

	it("distinguishes invisible characters from literal escape text", () => {
		expect(displayVegakeyApprovalText("a\u202eb")).toBe("a\\u202eb");
		expect(displayVegakeyApprovalText("a\\u202eb")).toBe("a\\\\u202eb");
		expect(displayVegakeyApprovalText("a\tb")).toBe("a\\u0009b");
	});

	it("shows every action parameter and prevents duplicate presses while waiting", () => {
		render(
			<VegakeyApprovalReview
				appName="Deploy"
				requestingOrigin="https://deploy.example"
				subject="person-1"
				expiresAt={Date.now() + 60_000}
				context={{ wallet: "wallet-1", network: "solana:devnet" }}
				content={{
					kind: "action",
					type: "deployment.release@1",
					resource: "production",
					parameters: { commit: "abc123", force: false },
				}}
				busy
				onApprove={vi.fn()}
				onDeny={vi.fn()}
			/>,
		);
		expect(screen.getByText(/"commit": "abc123"/).textContent).toContain('"force": false');
		expect(screen.getByText("wallet-1")).toBeInTheDocument();
		expect(screen.getByText("solana:devnet")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Waiting for passkey…" })).toBeDisabled();
	});
});
