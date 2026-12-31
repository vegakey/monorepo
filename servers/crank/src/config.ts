import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Keypair, PublicKey } from "@solana/web3.js";

function required(env: NodeJS.ProcessEnv, name: string): string {
	const value = env[name]?.trim();
	if (!value) throw new Error(`Set ${name} before starting the grant crank.`);
	return value;
}

function integer(env: NodeJS.ProcessEnv, name: string, fallback: number, max: number): number {
	const value = env[name];
	if (value === undefined) return fallback;
	if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > max)
		throw new Error(`${name} must be an integer from 1 to ${max}.`);
	return Number(value);
}

export interface CrankConfig {
	rpcUrl: string;
	programAddress: string;
	expectedGenesisHash: string;
	temporalAddress: string;
	namespace: string;
	taskQueue: string;
	scheduleId: string;
	intervalSeconds: number;
	maxPoliciesPerRun: number;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): CrankConfig {
	const rpcUrl = new URL(required(env, "VEGAKEY_CRANK_RPC_URL"));
	if (!["https:", "http:"].includes(rpcUrl.protocol)) throw new Error("Use an HTTP(S) RPC URL.");
	const programAddress = new PublicKey(required(env, "VEGAKEY_CRANK_PROGRAM_ADDRESS")).toBase58();
	const expectedGenesisHash = new PublicKey(required(env, "VEGAKEY_CRANK_GENESIS_HASH")).toBase58();
	const scope = createHash("sha256")
		.update(`${programAddress}:${expectedGenesisHash}`)
		.digest("hex")
		.slice(0, 24);
	return {
		rpcUrl: rpcUrl.toString(),
		programAddress,
		expectedGenesisHash,
		temporalAddress: env.TEMPORAL_ADDRESS?.trim() || "localhost:7233",
		namespace: env.TEMPORAL_NAMESPACE?.trim() || "default",
		taskQueue: `vegakey-grant-crank-${scope}`,
		scheduleId: `vegakey-grant-crank-${scope}`,
		intervalSeconds: integer(env, "VEGAKEY_CRANK_INTERVAL_SECONDS", 60, 86400),
		maxPoliciesPerRun: integer(env, "VEGAKEY_CRANK_MAX_POLICIES", 100, 1000),
	};
}

export async function loadPayer(env: NodeJS.ProcessEnv = process.env): Promise<Keypair> {
	const seed = env.VEGAKEY_CRANK_PAYER_SEED;
	if (seed !== undefined) {
		if (env.VEGAKEY_CRANK_PAYER_FILE !== undefined)
			throw new Error("Set only one crank payer seed or payer file.");
		if (!seed.trim()) throw new Error("The crank payer seed must not be empty.");
		return Keypair.fromSeed(createHash("sha256").update(seed).digest());
	}
	const path = required(env, "VEGAKEY_CRANK_PAYER_FILE");
	const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
	if (
		!Array.isArray(parsed) ||
		parsed.length !== 64 ||
		parsed.some((b) => !Number.isInteger(b) || b < 0 || b > 255)
	)
		throw new Error("The crank payer file must contain a 64-byte Solana keypair array.");
	return Keypair.fromSecretKey(Uint8Array.from(parsed));
}
