import type { AccountApproval } from "./account-approvals-service";

export const approvalStatus = {
	pending: "Pending confirmation",
	confirmed: "Confirmed",
	failed: "Failed",
};
export const approvalTitle = (approval: AccountApproval) =>
	approval.kind === "wallet-connection" ? "Wallet connection" : "Send SOL";
export const approvalNetwork = (approval: AccountApproval) =>
	`Solana ${approval.network === "localnet" ? "Localnet" : approval.network === "devnet" ? "Devnet" : "Testnet"}`;
export const approvalDate = (value: number) =>
	new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
export function approvalAmount(amount: string) {
	const lamports = BigInt(amount);
	const fraction = (lamports % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
	return `${lamports / 1_000_000_000n}${fraction ? `.${fraction}` : ""} SOL`;
}
