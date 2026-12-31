import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	permissions,
	exactMints,
	unlimited,
	type PasskeyWalletPermissionPolicy,
} from "@vegakey/sdk/passkey-wallet";
import { AgentGrantReview, AgentGrantSummary } from "./AgentGrantReview";
import { agentPolicyBase64 } from "./agent-grant-policy";
import { programAddressText } from "./program-grants-service";

afterEach(cleanup);
const mint = new Uint8Array(32).fill(24);
const common = {
	validFrom: 1_000_000_000n,
	validUntil: 2_000_000_000n,
	maxTransactions: 10n,
};

describe("requested native grant policy review", () => {
	it("omits instruction caps from V3 review", () => {
		const policy = permissions.transfers({ ...common, nativeSol: { total: 1n } });
		render(<AgentGrantSummary policyBase64={agentPolicyBase64(policy)} />);
		expect(screen.getByText("10 transactions")).toBeVisible();
		expect(screen.queryByText(/instructions overall/)).toBeNull();
	});

	it("shows the exact token mint and base-unit budget instead of hiding token access", () => {
		const policy = permissions.transfers({
			...common,
			tokens: exactMints([{ mint, program: "spl-token", totalRawAmount: 250_000_000n }]),
		});
		render(<AgentGrantSummary policyBase64={agentPolicyBase64(policy)} />);
		expect(
			screen.getByText(`${programAddressText(mint)} · spl-token · 250000000 base units total`),
		).toBeVisible();
		expect(screen.getByText("Starts")).toBeVisible();
		expect(screen.getByText("Expires")).toBeVisible();
	});
	it.each(["SOL", "token"])("requires explicit acknowledgment for uncapped %s spending", (kind) => {
		const policy = permissions.transfers({
			...common,
			...(kind === "SOL"
				? { nativeSol: unlimited() }
				: { tokens: exactMints([{ mint, program: "spl-token" }]) }),
		});
		const approve = vi.fn();
		const props = {
			review: {
				agent: { version: 1 as const, name: "Agent", publicKey: "public key" },
				policyBase64: agentPolicyBase64(policy),
				network: "localnet",
				vault: "vault",
			},
			pending: false,
			acknowledged: false,
			onAcknowledgedChange: vi.fn(),
			onApprove: approve,
			onEdit: vi.fn(),
		};
		const view = render(<AgentGrantReview {...props} />);
		const button = screen.getByRole("button", { name: "Approve with passkey" });
		expect(button).toBeDisabled();
		fireEvent.click(button);
		expect(approve).not.toHaveBeenCalled();
		expect(
			screen.getByRole("checkbox", {
				name: "I understand this access includes uncapped spending.",
			}),
		).toBeVisible();
		view.rerender(<AgentGrantReview {...props} acknowledged />);
		fireEvent.click(screen.getByRole("button", { name: "Approve with passkey" }));
		expect(approve).toHaveBeenCalledTimes(1);
	});
	it("renders an out-of-range policy date without crashing before validation", () => {
		const policy: PasskeyWalletPermissionPolicy = permissions.transfers({
			...common,
			validUntil: 0x7fff_ffff_ffff_ffffn,
			nativeSol: { total: 1n },
		});
		render(<AgentGrantSummary policyBase64={agentPolicyBase64(policy)} />);
		expect(screen.getByText("9223372036854775807 Unix seconds")).toBeVisible();
	});
});
