import { developmentWalletConfig } from "../deployment/wallet-deployment";

const LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";
const MINIMUM_BALANCE = 1_000_000_000;
const AIRDROP_LAMPORTS = 5_000_000_000;
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function isBase58(value: unknown, length: number): value is string {
	if (typeof value !== "string" || !value.length || value.length > length * 2) return false;
	let number = 0n;
	for (const character of value) {
		const digit = BASE58.indexOf(character);
		if (digit < 0) return false;
		number = number * 58n + BigInt(digit);
	}
	let bytes = 0;
	while (number) {
		bytes++;
		number >>= 8n;
	}
	for (const character of value) {
		if (character !== "1") break;
		bytes++;
	}
	return bytes === length;
}

function object(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new Error("Invalid development gateway response.");
	return value as Record<string, unknown>;
}

export interface FundWalletOptions {
	env?: Readonly<Record<string, string | undefined>>;
	fetch?: typeof fetch;
	/** Deployment bootstrap only: use Surfpool's private Railway gateway. */
	privateGateway?: boolean;
	/** Injectable polling delay for focused tests. */
	wait?: (milliseconds: number) => Promise<void>;
	/** The command always uses the default bounded polling budget. */
	maxStatusChecks?: number;
}

/** Explicit operator funding of a public address on the pinned development ledger. */
export async function fundDevelopmentWallet(address: string, options: FundWalletOptions = {}) {
	if (!isBase58(address, 32)) throw new Error("Provide one canonical Solana public address.");
	const env = options.env ?? process.env;
	const wallet = developmentWalletConfig(env);
	const gateway = env.VEGAKEY_DEPLOY_SURFPOOL_ORIGIN;
	let origin: string;
	try {
		const url = new URL(gateway ?? "");
		if (
			(options.privateGateway
				? url.protocol !== "http:" ||
					!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+railway\.internal$/.test(url.hostname) ||
					url.port !== "8080"
				: url.protocol !== "https:") ||
			url.username ||
			url.password ||
			(gateway !== url.origin && gateway !== `${url.origin}/`)
		)
			throw new Error("Invalid origin");
		origin = url.origin;
	} catch {
		throw new Error(
			options.privateGateway
				? "VEGAKEY_DEPLOY_SURFPOOL_ORIGIN must be the private Railway Surfpool gateway on port 8080."
				: "VEGAKEY_DEPLOY_SURFPOOL_ORIGIN must be an HTTPS origin without credentials, path or query.",
		);
	}
	const checks = options.maxStatusChecks ?? 60;
	if (!Number.isInteger(checks) || checks < 1 || checks > 60)
		throw new Error("Invalid funding polling budget.");
	const request = options.fetch ?? fetch;
	const wait = options.wait ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	const signal = AbortSignal.timeout(45_000);
	let id = 0;
	async function json(path: string, init: RequestInit = {}): Promise<unknown> {
		const response = await request(`${origin}${path}`, {
			...init,
			redirect: "error",
			signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
		});
		if (!response.ok) throw new Error("Development gateway request failed.");
		return response.json();
	}
	async function rpc(method: string, params: unknown[] = []): Promise<unknown> {
		const requestId = ++id;
		const response = object(
			await json("/rpc", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }),
			}),
		);
		if (
			response.jsonrpc !== "2.0" ||
			response.id !== requestId ||
			response.error ||
			!("result" in response)
		)
			throw new Error(`Development RPC failed: ${method}.`);
		return response.result;
	}
	async function pin(): Promise<void> {
		const config = object(await json("/config"));
		if (
			config.programAddress !== wallet.programAddress ||
			config.genesisHash !== wallet.genesisHash
		)
			throw new Error("Development wallet deployment mismatch.");
		if ((await rpc("getGenesisHash")) !== wallet.genesisHash)
			throw new Error("Development wallet genesis mismatch.");
		const result = object(
			await rpc("getAccountInfo", [
				wallet.programAddress,
				{
					commitment: "finalized",
					encoding: "base64",
					dataSlice: { offset: 0, length: 0 },
				},
			]),
		);
		const account = object(result.value);
		if (account.executable !== true || account.owner !== LOADER)
			throw new Error("Development wallet program is unavailable.");
		if ((await rpc("getGenesisHash")) !== wallet.genesisHash)
			throw new Error("Development wallet genesis mismatch.");
	}
	async function balance(): Promise<number> {
		const result = object(await rpc("getBalance", [address, { commitment: "finalized" }]));
		if (typeof result.value !== "number" || !Number.isSafeInteger(result.value) || result.value < 0)
			throw new Error("Invalid development payer balance.");
		return result.value;
	}
	await pin();
	const before = await balance();
	if (before >= MINIMUM_BALANCE) {
		await pin();
		return { status: "funded" as const, address, balanceLamports: before };
	}
	await pin();
	let signature: string;
	try {
		const result = await rpc("requestAirdrop", [address, AIRDROP_LAMPORTS]);
		if (!isBase58(result, 64)) throw new Error("Invalid airdrop signature.");
		signature = result;
	} catch {
		throw new Error(
			"Airdrop outcome is unknown. Check the payer balance before running this command again.",
		);
	}
	try {
		for (let attempt = 0; attempt < checks; attempt++) {
			signal.throwIfAborted();
			const result = object(
				await rpc("getSignatureStatuses", [[signature], { searchTransactionHistory: true }]),
			);
			if (!Array.isArray(result.value) || result.value.length !== 1)
				throw new Error("Invalid airdrop status.");
			const status = result.value[0] === null ? null : object(result.value[0]);
			if (status?.err !== null && status?.err !== undefined)
				throw new Error("Airdrop transaction failed.");
			if (status?.confirmationStatus === "finalized" && status.err === null) {
				await pin();
				const after = await balance();
				await pin();
				if (after < MINIMUM_BALANCE)
					throw new Error("Payer balance is still below the funding minimum.");
				return { status: "airdropped" as const, address, signature, balanceLamports: after };
			}
			if (attempt + 1 < checks) await wait(500);
		}
		throw new Error("Airdrop finalization is pending.");
	} catch {
		throw new Error(
			`Airdrop ${signature} needs reconciliation. Check its status and payer balance before running this command again.`,
		);
	}
}

if (import.meta.main) {
	try {
		const args = process.argv.slice(2);
		if (args.length !== 1)
			throw new Error("Usage: just development-infra-fund-wallet PUBLIC_ADDRESS");
		console.log(JSON.stringify(await fundDevelopmentWallet(args[0]!), null, 2));
	} catch (error) {
		console.error(error instanceof Error ? error.message : "Development payer funding failed.");
		process.exitCode = 1;
	}
}
