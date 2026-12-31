import type { CrankConfig } from "../../../servers/crank/src/config.ts";
import { developmentWalletConfig } from "../deployment/wallet-deployment.ts";

export const MINIMUM_PAYER_LAMPORTS = 100_000_000;
export const TARGET_PAYER_LAMPORTS = 1_000_000_000;
const LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";

export type CrankBootstrapConfig = Pick<
	CrankConfig,
	"rpcUrl" | "programAddress" | "expectedGenesisHash"
>;
export type Rpc = (method: string, params?: unknown[]) => Promise<unknown>;

function object(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new Error("Invalid development crank RPC response.");
	return value as Record<string, unknown>;
}

/** Funding is available only to this exact private, offline development deployment. */
export function assertDevelopmentCrankConfig(
	config: CrankBootstrapConfig,
	env: Readonly<Record<string, string | undefined>> = process.env,
): void {
	const expected = developmentWalletConfig(env);
	const expectedRpc = env.VEGAKEY_DEPLOY_CRANK_RPC_URL;
	if (!expectedRpc) throw new Error("VEGAKEY_DEPLOY_CRANK_RPC_URL is required.");
	function privateOrigin(value: string): string | undefined {
		try {
			const url = new URL(value);
			if (
				url.protocol === "http:" &&
				/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+railway\.internal$/.test(url.hostname) &&
				url.port === "8898" &&
				!url.username &&
				!url.password &&
				(value === url.origin || value === `${url.origin}/`)
			)
				return url.origin;
		} catch {
			// Malformed URLs fail the same guard as foreign endpoints.
		}
		return undefined;
	}
	const expectedOrigin = privateOrigin(expectedRpc);
	if (
		config.programAddress !== expected.programAddress ||
		config.expectedGenesisHash !== expected.genesisHash ||
		!expectedOrigin ||
		privateOrigin(config.rpcUrl) !== expectedOrigin
	)
		throw new Error(
			"Development crank requires the pinned program, genesis and private Surfpool RPC.",
		);
}

export function createDevelopmentCrankRpc(url: string, signal: AbortSignal): Rpc {
	let id = 0;
	return async (method, params = []) => {
		const requestId = ++id;
		const response = await fetch(url, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }),
			redirect: "error",
			signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
		});
		if (!response.ok) throw new Error(`Development crank RPC HTTP ${response.status}.`);
		const envelope = object(await response.json());
		if (
			envelope.jsonrpc !== "2.0" ||
			envelope.id !== requestId ||
			envelope.error ||
			!("result" in envelope)
		)
			throw new Error(`Development crank RPC failed: ${method}.`);
		return envelope.result;
	};
}

/** Verify the chain and payer before scheduling any cleanup work. Never stores a key. */
export async function bootstrapDevelopmentCrank(options: {
	config: CrankBootstrapConfig;
	payerAddress: string;
	rpc: Rpc;
	discoverExpiredPolicies: () => Promise<readonly unknown[]>;
	signal?: AbortSignal;
	wait?: (milliseconds: number) => Promise<void>;
	maxBalanceChecks?: number;
	env?: Readonly<Record<string, string | undefined>>;
}) {
	assertDevelopmentCrankConfig(options.config, options.env);
	const { config, rpc, payerAddress, signal } = options;
	const checks = options.maxBalanceChecks ?? 60;
	if (!Number.isInteger(checks) || checks < 1 || checks > 60)
		throw new Error("Invalid development crank funding polling budget.");
	const wait = options.wait ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	async function verifyDeployment() {
		signal?.throwIfAborted();
		if ((await rpc("getGenesisHash")) !== config.expectedGenesisHash)
			throw new Error("Development crank RPC genesis differs from the pinned deployment.");
		const response = object(
			await rpc("getAccountInfo", [
				config.programAddress,
				{ commitment: "finalized", encoding: "base64", dataSlice: { offset: 0, length: 0 } },
			]),
		);
		const account = object(response.value);
		if (account.executable !== true || account.owner !== LOADER)
			throw new Error("Development crank program is not an executable Solana program.");
		if ((await rpc("getGenesisHash")) !== config.expectedGenesisHash)
			throw new Error("Development crank RPC genesis changed during verification.");
	}
	async function balance() {
		signal?.throwIfAborted();
		const response = object(await rpc("getBalance", [payerAddress, { commitment: "finalized" }]));
		const value = response.value;
		if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
			throw new Error("Invalid development crank payer balance.");
		return value;
	}
	await verifyDeployment();
	let balanceLamports = await balance();
	if (balanceLamports < MINIMUM_PAYER_LAMPORTS) {
		await verifyDeployment();
		let signature: string;
		try {
			const result = await rpc("requestAirdrop", [
				payerAddress,
				TARGET_PAYER_LAMPORTS - balanceLamports,
			]);
			if (typeof result !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(result))
				throw new Error("Invalid development airdrop signature.");
			signature = result;
		} catch {
			throw new Error(
				"Development crank airdrop outcome is unknown. Reconcile the payer balance before restarting.",
			);
		}
		let finalized = false;
		for (let attempt = 0; attempt < checks; attempt++) {
			signal?.throwIfAborted();
			const response = object(
				await rpc("getSignatureStatuses", [[signature], { searchTransactionHistory: true }]),
			);
			if (!Array.isArray(response.value) || response.value.length !== 1)
				throw new Error("Invalid development crank airdrop status.");
			const status = response.value[0] === null ? null : object(response.value[0]);
			if (status?.err !== undefined && status.err !== null)
				throw new Error("Development crank payer airdrop failed.");
			balanceLamports = await balance();
			if (
				status?.confirmationStatus === "finalized" &&
				status.err === null &&
				balanceLamports >= MINIMUM_PAYER_LAMPORTS
			) {
				finalized = true;
				break;
			}
			if (attempt + 1 < checks) await wait(500);
		}
		if (!finalized)
			throw new Error(
				`Development crank airdrop ${signature} needs reconciliation before restarting.`,
			);
	}
	await verifyDeployment();
	// A rejected global scan must fail startup, never become a healthy no-op loop.
	const candidates = await options.discoverExpiredPolicies();
	return { payerAddress, balanceLamports, discovered: candidates.length };
}
