import { VegakeyGrantField } from "@vegakey/widget";
import { describe, expect, it } from "vitest";
import { getLocalnetSignInPermissions } from "./account-permissions";
import { PLAYGROUND_SEND_RECIPIENT } from "./playground-recipient";
import { LOCALNET_SESSION_BUDGET, type LocalnetApprovalRequest } from "./localnet-session-policy";

const request: LocalnetApprovalRequest = {
	sessionKey: "delegate",
	programAddress: "program",
	walletAddress: "wallet",
	genesisHash: "localnet",
	recipient: "7YttLkHDoNj9wyDur5wycWa77Sp9os3Q9guK7y2kD9mA",
	totalBudget: LOCALNET_SESSION_BUDGET,
	deadline: 1_900_000_000n,
};

const fields = [
	VegakeyGrantField.CanSend,
	VegakeyGrantField.SpendingLimit,
	VegakeyGrantField.PaymentCount,
	VegakeyGrantField.Recipient,
];

describe("Localnet sign-in permissions", () => {
	it("keeps all policy rows stable while the exact request loads", () => {
		const pending = getLocalnetSignInPermissions();
		const loaded = getLocalnetSignInPermissions(request);
		expect(pending.map((row) => row.field)).toEqual(fields);
		expect(loaded.map((row) => row.field)).toEqual(fields);
		expect(pending.map((row) => row.field)).toEqual(loaded.map((row) => row.field));
		expect(new Set(pending.map((row) => row.field)).size).toBe(4);
		expect(pending.find((row) => row.field === VegakeyGrantField.Recipient)?.value).toBe(
			PLAYGROUND_SEND_RECIPIENT,
		);
		expect(pending.find((row) => row.field === VegakeyGrantField.SpendingLimit)?.value).toBe(
			LOCALNET_SESSION_BUDGET,
		);
	});

	it("discloses the full recipient from the exact request", () => {
		const changed = { ...request, recipient: "11111111111111111111111111111111" };
		for (const policy of [request, changed]) {
			expect(
				getLocalnetSignInPermissions(policy).find(
					(row) => row.field === VegakeyGrantField.Recipient,
				),
			).toMatchObject({ value: policy.recipient });
		}
	});

	it.each([0n, 1n, 250_000_000n, 1_234_567_890n, 18_446_744_073_709_551_615n])(
		"passes the exact %s lamport spending limit to the widget",
		(totalBudget) => {
			expect(
				getLocalnetSignInPermissions({ ...request, totalBudget }).find(
					(row) => row.field === VegakeyGrantField.SpendingLimit,
				)?.value,
			).toBe(totalBudget);
		},
	);

	it.each([undefined, request])(
		"describes send authority without advertising swaps or purchases",
		(policy) => {
			const rows = getLocalnetSignInPermissions(policy);
			const description = (title: string) => rows.find((row) => row.field === title)?.value;
			expect(description(VegakeyGrantField.CanSend)).toBe("SOL");
			expect(description(VegakeyGrantField.PaymentCount)).toBe("No limit");
			expect(description("Swap")).toBeUndefined();
			expect(description("Purchase")).toBeUndefined();
			expect(description("This browser")).toBeUndefined();
			expect(rows.map((row) => `${row.field} ${row.value}`).join(" ")).not.toMatch(/localnet/i);
		},
	);
});
