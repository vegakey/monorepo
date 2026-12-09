import type { ProgramGrant } from "./program-grants-service";

export const statusLabels = {
	active: "Active",
	pending: "Pending activation",
	"not-started": "Not started",
	expired: "Expired",
	revoked: "Revoked",
	exhausted: "Exhausted",
	unavailable: "Unavailable",
};
export const algorithms = {
	es256: "ES256",
	"ml-dsa-44": "ML-DSA-44",
	"falcon-512": "Falcon-512",
	winternitz: "Winternitz",
} satisfies Record<NonNullable<ProgramGrant["algorithm"]>, string>;
export function grantSigningLabel(grant: ProgramGrant): string {
	return grant.authorityKind === "native" ? "Solana authority" : algorithms[grant.algorithm];
}
export const modes = {
	"direct-transfers": "Direct transfers",
	"trusted-programs": "Trusted programs",
	"full-execution": "Full execution",
};
