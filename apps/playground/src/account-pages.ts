import type { VegakeyAccountMode } from "@vegakey/widget";

export const accountPages = [
	"sign-in",
	"sign-in-review",
	"email-review",
	"account",
	"agent-access",
	"payment-request",
	"payment-ready",
	"deposit",
	"receive",
] as const;
export type AccountMode = (typeof accountPages)[number];

export function isAccountExperience(page: AccountMode): page is "sign-in" {
	return page === "sign-in";
}

export function accountSurfaceMode(page: AccountMode): VegakeyAccountMode {
	if (page === "sign-in-review" || page === "email-review") return "sign-in";
	if (page === "deposit" || page === "receive") return "account";
	if (page === "payment-ready") return "payment-request";
	return page;
}
