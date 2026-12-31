import { sameVegakeyAccount, type VegakeyEmailUser } from "@vegakey/widget";
import { accountService, type AccountService } from "./account-service";

export interface AccountApproval {
	id: string;
	kind: "wallet-connection" | "sol-transfer";
	origin: string;
	approvedAt: number;
	status: "pending" | "confirmed" | "failed";
	walletAddress: string;
	network: "localnet" | "devnet" | "testnet";
	recipient?: string;
	amountLamports?: string;
	signature?: string;
}
export interface AccountApprovals {
	accountId: string;
	checkedAt: number;
	approvals: readonly AccountApproval[];
}
export interface AccountApprovalsService {
	load(input: {
		expectedIdentity: VegakeyEmailUser;
		signal: AbortSignal;
	}): Promise<AccountApprovals>;
}
const invalid = () => new Error("Your approval history could not be verified. Try again.");
function record(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
	return value as Record<string, unknown>;
}
function text(value: unknown): string {
	if (typeof value !== "string" || !value) throw invalid();
	return value;
}
function timestamp(value: unknown): number {
	if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > 8.64e15)
		throw invalid();
	return value as number;
}
function originUrl(value: unknown): string {
	try {
		const origin = text(value);
		const url = new URL(origin);
		if ((url.protocol !== "https:" && url.protocol !== "http:") || url.origin !== origin)
			throw invalid();
		return origin;
	} catch {
		throw invalid();
	}
}
function parse(value: unknown, accountId: string): AccountApprovals {
	const body = record(value);
	if (body.accountId !== accountId || !Array.isArray(body.approvals)) throw invalid();
	const checkedAt = timestamp(body.checkedAt);
	const ids = new Set<string>();
	const approvals = body.approvals.map((entry): AccountApproval => {
		const item = record(entry);
		const id = text(item.id);
		const origin = originUrl(item.origin);
		const approvedAt = timestamp(item.approvedAt);
		if (
			ids.has(id) ||
			!["wallet-connection", "sol-transfer"].includes(item.kind as string) ||
			!["pending", "confirmed", "failed"].includes(item.status as string) ||
			!["localnet", "devnet", "testnet"].includes(item.network as string) ||
			approvedAt > checkedAt
		)
			throw invalid();
		ids.add(id);
		const transfer = item.kind === "sol-transfer";
		if (transfer && !/^[1-9]\d*$/.test(text(item.amountLamports))) throw invalid();
		return {
			id,
			kind: item.kind as AccountApproval["kind"],
			origin,
			approvedAt,
			status: item.status as AccountApproval["status"],
			walletAddress: text(item.walletAddress),
			network: item.network as AccountApproval["network"],
			...(transfer
				? { recipient: text(item.recipient), amountLamports: text(item.amountLamports) }
				: {}),
			...(item.signature === undefined ? {} : { signature: text(item.signature) }),
		};
	});
	return {
		accountId,
		checkedAt,
		approvals: approvals.toSorted((a, b) => b.approvedAt - a.approvedAt),
	};
}

export function createAccountApprovalsService(
	fetcher: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = globalThis.fetch,
	identity: Pick<AccountService, "getSession"> = accountService,
): AccountApprovalsService {
	return {
		async load({ expectedIdentity, signal }) {
			if (!expectedIdentity.id) throw invalid();
			const before = await identity.getSession();
			signal.throwIfAborted();
			if (!before || !sameVegakeyAccount(before, expectedIdentity)) throw invalid();
			const response = await fetcher(
				`/api/v1/account/wallet/approvals?expectedAccountId=${encodeURIComponent(expectedIdentity.id)}`,
				{ credentials: "include", cache: "no-store", referrerPolicy: "same-origin", signal },
			);
			if (!response.ok) throw new Error("Your approval history is unavailable. Try again.");
			const result = parse(await response.json(), expectedIdentity.id);
			const after = await identity.getSession();
			signal.throwIfAborted();
			if (!after || !sameVegakeyAccount(after, expectedIdentity)) throw invalid();
			return result;
		},
	};
}
export const accountApprovalsService = createAccountApprovalsService();
