import { log, proxyActivities, sleep } from "@temporalio/workflow";
import type { createSolanaCrank, ClosureOutcome } from "./solana.ts";

// Only serializable public metadata and signed wire bytes cross this boundary.
// A successful prepare activity is committed to history before settle can run.
const activities = proxyActivities<ReturnType<typeof createSolanaCrank>>({
	startToCloseTimeout: "1 minute",
	retry: { initialInterval: "2 seconds", maximumInterval: "1 minute" },
});

export async function crankExpiredGrants() {
	const candidates = await activities.discoverExpiredPolicies();
	const outcomes: ClosureOutcome[] = [];
	for (const candidate of candidates) {
		const prepared = await activities.prepareClosure(candidate);
		if (prepared === null) continue;
		let outcome = await activities.settleClosure(prepared);
		while (outcome.state === "pending") {
			await sleep("5 seconds");
			outcome = await activities.settleClosure(prepared);
		}
		outcomes.push(outcome);
		log.info("Grant policy cleanup settled", {
			policyAddress: candidate.policyAddress,
			...outcome,
		});
	}
	const result = { discovered: candidates.length, outcomes };
	log.info("Grant policy cleanup completed", {
		discovered: result.discovered,
		settled: outcomes.length,
	});
	return result;
}
