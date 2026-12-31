import { VegakeyGrantField, type VegakeyGrantDetail } from "@vegakey/widget";
import { LOCALNET_SESSION_BUDGET, type LocalnetApprovalRequest } from "./localnet-session-policy";
import { PLAYGROUND_SEND_RECIPIENT } from "./playground-recipient";

/** Describe the delegated SOL policy reviewed by the browser's approval assertion. */
export function getLocalnetSignInPermissions(
	request?: LocalnetApprovalRequest,
): readonly VegakeyGrantDetail[] {
	const budget = request?.totalBudget ?? LOCALNET_SESSION_BUDGET;
	return [
		{ field: VegakeyGrantField.CanSend, value: "SOL" },
		{
			field: VegakeyGrantField.SpendingLimit,
			value: budget,
		},
		{
			field: VegakeyGrantField.PaymentCount,
			value: "No limit",
		},
		{
			field: VegakeyGrantField.Recipient,
			value: request?.recipient ?? PLAYGROUND_SEND_RECIPIENT,
		},
	] as const;
}
