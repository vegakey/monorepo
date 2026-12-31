import {
	getPasskeyWalletAlgorithmAdapter,
	PasskeyWalletAlgorithm,
} from "@vegakey/sdk/passkey-wallet";
import type { VegakeyEmailUser } from "@vegakey/widget";
import { accountService, type AccountService } from "./account-service";
import { accountWalletFetch } from "./account-network";
import {
	createProgramGrantsService,
	type ProgramGrant,
	type ProgramGrantsResult,
} from "./program-grants-service";

export interface ConnectedAgent {
	/** No display names were retained by agent enrollment. The key identifies the agent. */
	name: null;
	publicKey: string;
	grant: ProgramGrant;
}
export type AgentListResult =
	| Extract<ProgramGrantsResult, { state: "unbound" | "pending" }>
	| (Omit<Extract<ProgramGrantsResult, { state: "available" }>, "grants"> & {
			agents: readonly ConnectedAgent[];
	  });
export interface AgentListService {
	load(input: {
		expectedIdentity: VegakeyEmailUser;
		signal: AbortSignal;
	}): Promise<AgentListResult>;
}
const invalid = () => new Error("Connected agents could not be verified. Try again.");
function record(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
	return value as Record<string, unknown>;
}

export function createAgentListService(
	fetcher: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = accountWalletFetch,
	identity: Pick<AccountService, "getSession"> = accountService,
): AgentListService {
	return {
		async load(input) {
			let metadata: unknown;
			// Reuse the complete policy, counter, status and account-session validator.
			// Each load owns its adapter so concurrent reads cannot exchange metadata.
			const reader = createProgramGrantsService(async (_url, init) => {
				const response = await fetcher(
					`/api/v1/account/wallet/agents?expectedAccountId=${encodeURIComponent(input.expectedIdentity.id!)}`,
					init,
				);
				if (response.ok) metadata = await response.clone().json();
				return response;
			}, identity);
			const result = await reader.load(input);
			if (result.state !== "available") return result;
			const rows = record(metadata).agents;
			if (!Array.isArray(rows) || rows.length !== result.grants.length) throw invalid();
			const seen = new Set<string>();
			const agents = rows.map((entry): ConnectedAgent => {
				const row = record(entry);
				const grant = result.grants.find(
					(candidate) =>
						candidate.signerAddress === row.signerAddress &&
						candidate.policyAddress === row.policyAddress,
				);
				if (
					!grant ||
					grant.algorithm !== "es256" ||
					seen.has(grant.signerAddress) ||
					row.name !== null ||
					typeof row.publicKey !== "string" ||
					row.publicKey.length !== 44 ||
					grant.policy.mode === "full-execution" ||
					grant.policy.maxTransactions === 0n
				)
					throw invalid();
				const bytes = Uint8Array.from(atob(row.publicKey), (character) => character.charCodeAt(0));
				if (btoa(String.fromCharCode(...bytes)) !== row.publicKey) throw invalid();
				getPasskeyWalletAlgorithmAdapter(PasskeyWalletAlgorithm.Es256).validatePublicKey(bytes);
				seen.add(grant.signerAddress);
				return { name: null, publicKey: row.publicKey, grant };
			});
			input.signal.throwIfAborted();
			const { grants: _grants, ...snapshot } = result;
			return { ...snapshot, agents };
		},
	};
}
export const agentListService = createAgentListService();
