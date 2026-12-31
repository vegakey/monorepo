import { sameVegakeyAccount, type VegakeyEmailUser } from "@vegakey/widget";
import { accountService } from "./account-service";
import { accountWalletFetch } from "./account-network";
import { parseAgentKeyRequest, grantBytes, type AgentKeyRequest } from "./agent-grant-service";
import { decodePasskeyWalletPermissionPolicy } from "@vegakey/sdk/passkey-wallet";

export interface AgentDeviceRequest {
	request: AgentKeyRequest;
	userCode: string;
	sourceOrigin: string | null;
	expiresAt: number;
	policyBase64?: string;
	status: string;
	operationId?: string;
}
type Context = { expectedIdentity: VegakeyEmailUser; signal: AbortSignal };

export function normalizeAgentDeviceCode(value: string): string {
	const code = value.trim().toUpperCase().replace(/-/g, "");
	if (!/^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{8}$/.test(code))
		throw new Error("Enter the eight-character code shown by your client.");
	return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export function createAgentDeviceService(
	fetcher: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = accountWalletFetch,
	identity: Pick<typeof accountService, "getSession"> = accountService,
) {
	async function request(
		userCode: string,
		input: Context,
		deny = false,
	): Promise<Record<string, unknown>> {
		const code = normalizeAgentDeviceCode(userCode);
		const expected = { ...input.expectedIdentity };
		async function check() {
			input.signal.throwIfAborted();
			const current = await identity.getSession();
			input.signal.throwIfAborted();
			if (!expected.id || !current || !sameVegakeyAccount(current, expected))
				throw new Error("Your account changed. Reload before connecting.");
		}
		await check();
		const response = await fetcher(
			`/api/v1/account/wallet/device${deny ? "/deny" : `?userCode=${encodeURIComponent(code)}&expectedAccountId=${encodeURIComponent(expected.id!)}`}`,
			{
				method: deny ? "POST" : "GET",
				credentials: "include",
				cache: "no-store",
				redirect: "error",
				referrerPolicy: "same-origin",
				signal: input.signal,
				headers: {
					accept: "application/json",
					...(deny ? { "content-type": "application/json" } : {}),
				},
				...(deny
					? { body: JSON.stringify({ expectedAccountId: expected.id, userCode: code }) }
					: {}),
			},
		);
		const data: unknown = await response.json().catch(() => null);
		await check();
		if (!response.ok) {
			const error = data && typeof data === "object" && "error" in data ? data.error : null;
			const errorCode = error && typeof error === "object" && "code" in error ? error.code : null;
			throw new Error(
				errorCode === "device_approval_committed"
					? "This grant was already approved. Check its result or revoke it from Grants."
					: "This connection is unavailable, expired or already completed. Start a new connection from your client.",
			);
		}
		if (!data || typeof data !== "object" || Array.isArray(data))
			throw new Error("Invalid connection response.");
		return data as Record<string, unknown>;
	}
	return {
		async load(userCode: string, input: Context): Promise<AgentDeviceRequest> {
			const data = await request(userCode, input);
			const code = normalizeAgentDeviceCode(userCode);
			if (
				data.userCode !== code ||
				!Number.isSafeInteger(data.expiresAt) ||
				typeof data.status !== "string" ||
				!data.request ||
				typeof data.request !== "object"
			)
				throw new Error("Invalid connection response.");
			const source = data.sourceOrigin;
			if (source !== null && (typeof source !== "string" || new URL(source).origin !== source))
				throw new Error("Invalid requesting origin.");
			const row = data.request as Record<string, unknown>;
			const agent = parseAgentKeyRequest(
				JSON.stringify({ version: row.version, name: row.name, publicKey: row.publicKey }),
			);
			if (row.policyBase64 !== undefined) {
				if (typeof row.policyBase64 !== "string") throw new Error("Invalid requested policy.");
				const policy = decodePasskeyWalletPermissionPolicy(grantBytes(row.policyBase64));
				if (policy.mode === "full-execution" || policy.maxTransactions === 0n)
					throw new Error(
						"This connection requires V3 scoped permissions with a finite transaction limit.",
					);
			}
			return {
				request: agent,
				userCode: code,
				sourceOrigin: source as string | null,
				expiresAt: Number(data.expiresAt),
				status: data.status,
				...(typeof data.operationId === "string" ? { operationId: data.operationId } : {}),
				...(row.policyBase64 !== undefined ? { policyBase64: row.policyBase64 as string } : {}),
			};
		},
		async deny(userCode: string, input: Context) {
			if ((await request(userCode, input, true)).status !== "denied")
				throw new Error("The connection could not be denied.");
		},
	};
}
export const agentDeviceService = createAgentDeviceService();
