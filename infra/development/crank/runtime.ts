import { loadPayer, readConfig } from "../../../servers/crank/src/config.ts";
import { createSolanaCrank } from "../../../servers/crank/src/solana.ts";
import { runWorker } from "../../../servers/crank/src/worker.ts";
import {
	assertDevelopmentCrankConfig,
	bootstrapDevelopmentCrank,
	createDevelopmentCrankRpc,
} from "./bootstrap.ts";

export async function main() {
	const config = readConfig();
	assertDevelopmentCrankConfig(config);
	const payer = await loadPayer();
	const activities = createSolanaCrank({ ...config, payer });
	const signal = AbortSignal.timeout(45_000);
	const result = await bootstrapDevelopmentCrank({
		config,
		payerAddress: payer.publicKey.toBase58(),
		rpc: createDevelopmentCrankRpc(config.rpcUrl, signal),
		signal,
		discoverExpiredPolicies: activities.discoverExpiredPolicies,
	});
	console.info({ event: "development_crank_bootstrap_ready", ...result });
	// This entrypoint shares the operator CLI's create/update and overlap policy.
	await import("../../../servers/crank/src/schedule.ts");
	await runWorker({ config, payer });
}

if (import.meta.main) {
	try {
		await main();
	} catch (error) {
		console.error(error instanceof Error ? error.message : "Development crank failed.");
		process.exitCode = 1;
	}
}
