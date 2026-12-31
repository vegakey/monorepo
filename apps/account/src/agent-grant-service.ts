import {
	decodePasskeyWalletPermissionPolicy,
	hashPasskeyWalletPermissionPolicy,
	getPasskeyWalletAlgorithmAdapter,
	PasskeyWalletAlgorithm,
} from "@vegakey/sdk/passkey-wallet";
import {
	performAccountWalletAssertion,
	sameVegakeyAccount,
	type VegakeyEmailUser,
} from "@vegakey/widget";
import { accountService, type AccountService } from "./account-service";
import { accountWalletFetch } from "./account-network";

export interface AgentKeyRequest {
	version: 1;
	name: string;
	publicKey: string;
}
export interface AgentGrantBinding extends AgentKeyRequest {
	signerAddress: string;
	policyAddress: string;
	policyBase64: string;
	policyHash: string;
	wallet: {
		walletAddress: string;
		address: string;
		programAddress: string;
		genesisHash: string;
		domain: string;
		publicKey: string;
		algorithm: "es256" | "ml-dsa-44";
		rpId: string;
		origins: string[];
		network: "localnet" | "devnet" | "testnet";
	};
}
type Context = { expectedIdentity: VegakeyEmailUser; signal: AbortSignal };
export type AgentGrantFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
export interface AgentGrantService {
	create(
		input: Context & { agent: AgentKeyRequest; policyBase64: string },
	): Promise<AgentGrantBinding>;
	resume(input: Context): Promise<AgentGrantBinding>;
}
const invalid = () => new Error("Agent grant details could not be verified. Try again.");
function object(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
	return value as Record<string, unknown>;
}
function string(value: unknown): string {
	if (typeof value !== "string" || !value || value.length > 8192) throw invalid();
	return value;
}
export function grantBytes(value: string): Uint8Array {
	const bytes = Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
	if (btoa(String.fromCharCode(...bytes)) !== value) throw invalid();
	return bytes;
}
export function parseAgentKeyRequest(value: string): AgentKeyRequest {
	if (value.length > 4096)
		throw new Error("This connection link is too long. Run vega agent login again.");
	const row = object(JSON.parse(value));
	if (
		row.version !== 1 ||
		Object.keys(row).some((key) => !["version", "name", "publicKey"].includes(key))
	)
		throw new Error(
			"Invalid public request. Run vega agent login again and keep the private key on the agent’s device.",
		);
	const name = string(row.name).trim();
	if (
		!name ||
		name.length > 80 ||
		Array.from(name).some(
			(character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
		)
	)
		throw new Error("Use an agent name with 1 to 80 printable characters.");
	const publicKey = string(row.publicKey);
	getPasskeyWalletAlgorithmAdapter(PasskeyWalletAlgorithm.Es256).validatePublicKey(
		grantBytes(publicKey),
	);
	return { version: 1, name, publicKey };
}
function address(value: unknown): string {
	const result = string(value);
	if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(result)) throw invalid();
	return result;
}
async function grant(value: unknown) {
	const row = object(value);
	const publicKey = string(row.publicKey);
	getPasskeyWalletAlgorithmAdapter(PasskeyWalletAlgorithm.Es256).validatePublicKey(
		grantBytes(publicKey),
	);
	const policyBase64 = string(row.policyBase64);
	const bytes = grantBytes(policyBase64);
	const policy = decodePasskeyWalletPermissionPolicy(bytes);
	if (policy.mode === "full-execution" || policy.maxTransactions === 0n) throw invalid();
	const policyHash = Array.from(await hashPasskeyWalletPermissionPolicy(bytes), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
	if (row.policyHash !== policyHash) throw invalid();
	return {
		publicKey,
		policyBase64,
		policyHash,
		signerAddress: address(row.signerAddress),
		policyAddress: address(row.policyAddress),
	};
}
function wallet(value: unknown): AgentGrantBinding["wallet"] {
	const row = object(value);
	if (row.algorithm !== "es256" && row.algorithm !== "ml-dsa-44") throw invalid();
	if (!["localnet", "devnet", "testnet"].includes(String(row.network))) throw invalid();
	const publicKey = string(row.publicKey);
	getPasskeyWalletAlgorithmAdapter(
		row.algorithm === "es256" ? PasskeyWalletAlgorithm.Es256 : PasskeyWalletAlgorithm.MlDsa44,
	).validatePublicKey(grantBytes(publicKey));
	const domain = string(row.domain);
	if (grantBytes(domain).length !== 32) throw invalid();
	const rpId = string(row.rpId);
	if (!Array.isArray(row.origins) || !row.origins.length) throw invalid();
	const origins = row.origins.map((origin) => {
		const url = new URL(string(origin));
		if (url.origin !== origin || (url.hostname !== rpId && !url.hostname.endsWith(`.${rpId}`)))
			throw invalid();
		return url.origin;
	});
	return {
		walletAddress: address(row.walletAddress),
		address: address(row.address),
		programAddress: address(row.programAddress),
		genesisHash: address(row.genesisHash),
		domain,
		publicKey,
		algorithm: row.algorithm,
		rpId,
		origins,
		network: row.network as AgentGrantBinding["wallet"]["network"],
	};
}
async function wait(signal: AbortSignal) {
	await new Promise<void>((resolve, reject) => {
		const cancel = () => {
			clearTimeout(timer);
			reject(signal.reason);
		};
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", cancel);
			resolve();
		}, 1000);
		signal.addEventListener("abort", cancel, { once: true });
		if (signal.aborted) cancel();
	});
}
export function createAgentGrantService(
	fetcher: AgentGrantFetch = accountWalletFetch,
	identity: Pick<AccountService, "getSession"> = accountService,
	dependencies: {
		assertion?: typeof performAccountWalletAssertion;
		wait?: typeof wait;
		attempts?: number;
		/** Selects one server-bound device enrollment. Never falls back to account-latest. */
		userCode?: string;
	} = {},
): AgentGrantService {
	let working = false;
	async function run(
		input: Context & { agent?: AgentKeyRequest; policyBase64?: string },
	): Promise<AgentGrantBinding> {
		if (working) throw new Error("An agent grant is already in progress.");
		working = true;
		const { signal } = input;
		const expected = { ...input.expectedIdentity };
		async function check() {
			signal.throwIfAborted();
			const current = await identity.getSession();
			signal.throwIfAborted();
			if (!expected.id || !current || !sameVegakeyAccount(current, expected))
				throw new Error("Your account changed. Reload before approving.");
		}
		async function request(path: string, body?: object) {
			await check();
			const suffix = dependencies.userCode
				? `&userCode=${encodeURIComponent(dependencies.userCode)}`
				: "";
			const response = await fetcher(
				`/api/v1/account/wallet/grants/${path}${body ? "" : `${path.includes("?") ? "&" : "?"}expectedAccountId=${encodeURIComponent(expected.id!)}${suffix}`}`,
				{
					method: body ? "POST" : "GET",
					credentials: "include",
					cache: "no-store",
					referrerPolicy: "same-origin",
					signal,
					...(body
						? {
								headers: { "content-type": "application/json" },
								body: JSON.stringify({
									...body,
									expectedAccountId: expected.id,
									...(dependencies.userCode ? { userCode: dependencies.userCode } : {}),
								}),
							}
						: {}),
				},
			);
			if (!response.ok) {
				let message =
					"The agent grant could not be confirmed. Check connection before trying again.";
				try {
					const error = object(object(await response.json()).error);
					if (typeof error.message === "string") message = error.message;
				} catch {
					/* Use recovery copy. */
				}
				throw new Error(message);
			}
			const result = object(await response.json());
			await check();
			return result;
		}
		try {
			let result = await request("create");
			let pinned: Awaited<ReturnType<typeof grant>> | undefined;
			if (input.agent && result.status === "confirmed") {
				const previous = await grant(result.grant);
				if (
					previous.publicKey === input.agent.publicKey &&
					previous.policyBase64 === input.policyBase64
				)
					pinned = previous;
			}
			if (input.agent && result.status !== "pending" && !pinned) {
				const options = await request("create-options", {
					publicKey: input.agent.publicKey,
					policyBase64: input.policyBase64,
				});
				const reviewed = await grant(options.grant);
				if (
					reviewed.publicKey !== input.agent.publicKey ||
					reviewed.policyBase64 !== input.policyBase64
				)
					throw invalid();
				pinned = reviewed;
				const operationId = string(options.operationId);
				const response = await (dependencies.assertion ?? performAccountWalletAssertion)(
					options.publicKey,
					{ signal },
				);
				await check();
				result = await request("create", { operationId, response });
				if (result.operationId !== operationId) throw invalid();
			} else if (input.agent && result.status === "pending") {
				const existing = await grant(result.grant);
				if (
					existing.publicKey !== input.agent.publicKey ||
					existing.policyBase64 !== input.policyBase64
				)
					throw new Error(
						"A previous grant is pending. Choose Check connection to finish it first.",
					);
			}
			if (result.status === "none" || result.status === "awaiting")
				throw new Error("There’s no approved agent grant to recover.");
			const operationId = string(result.operationId);
			const retained = pinned ?? (await grant(result.grant));
			for (let attempt = 0; attempt < (dependencies.attempts ?? 60); attempt++) {
				const current = await grant(result.grant);
				if (
					result.operationId !== operationId ||
					JSON.stringify(current) !== JSON.stringify(retained)
				)
					throw invalid();
				if (result.status === "confirmed") {
					if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(string(result.signature))) throw invalid();
					await check();
					return {
						version: 1,
						name: input.agent?.name ?? "Recovered agent",
						...retained,
						wallet: wallet(result.wallet),
					};
				}
				if (result.status === "failed")
					throw new Error("Agent grant creation failed. Review its permissions and approve again.");
				if (result.status !== "pending") throw invalid();
				result = await request("create/reconcile", { operationId });
				if (result.status === "pending") {
					await (dependencies.wait ?? wait)(signal);
					result = await request(`create?operationId=${encodeURIComponent(operationId)}`);
				}
			}
			throw new Error("Your grant is still pending. Choose Check connection to check its result.");
		} finally {
			working = false;
		}
	}
	return { create: run, resume: run };
}
export const agentGrantService = createAgentGrantService();
