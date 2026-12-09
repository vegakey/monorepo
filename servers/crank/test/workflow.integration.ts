import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client, Connection, ScheduleOverlapPolicy } from "@temporalio/client";
import { NativeConnection, Worker } from "@temporalio/worker";
import type { Candidate, PreparedClosure } from "../src/solana.ts";

test(
	"schedule skips overlap and worker restart retains the exact prepared transaction",
	{ timeout: 60000 },
	async () => {
		const address = process.env.TEMPORAL_ADDRESS || "localhost:7233";
		const connection = await Connection.connect({ address });
		const nativeConnection = await NativeConnection.connect({ address });
		const client = new Client({ connection });
		const id = `crank-test-${randomUUID()}`;
		const candidate: Candidate = {
			walletAddress: "wallet",
			signerAddress: "signer",
			policyAddress: "policy",
			validUntil: "100",
		};
		const prepared: PreparedClosure = {
			candidate,
			signature: "signature",
			wireBase64: "retained-wire",
			blockhash: "blockhash",
			lastValidBlockHeight: "1000",
			observedSlot: "100",
			programAddress: "program",
			genesisHash: "genesis",
			payerAddress: "payer",
		};
		let discovered = 0;
		let preparations = 0;
		let settlements = 0;
		let signalFirstAttempt!: () => void;
		const firstAttempt = new Promise<void>((resolve) => {
			signalFirstAttempt = resolve;
		});
		const activities = {
			async discoverExpiredPolicies() {
				discovered++;
				return [candidate];
			},
			async prepareClosure() {
				preparations++;
				return prepared;
			},
			async settleClosure(value: PreparedClosure) {
				assert.deepEqual(value, prepared);
				settlements++;
				if (settlements === 1) {
					signalFirstAttempt();
					throw new Error("Broadcast response lost");
				}
				return { state: "closed" as const, signature: prepared.signature };
			},
		};
		const workerOptions = {
			connection: nativeConnection,
			taskQueue: id,
			workflowsPath: fileURLToPath(new URL("../src/workflows.ts", import.meta.url)),
			activities,
		};
		const handle = await client.schedule.create({
			scheduleId: id,
			spec: { intervals: [{ every: "1 day" }] },
			action: {
				type: "startWorkflow",
				workflowType: "crankExpiredGrants",
				workflowId: id,
				taskQueue: id,
			},
			policies: { overlap: ScheduleOverlapPolicy.SKIP },
		});
		try {
			const first = await Worker.create(workerOptions);
			await first.runUntil(async () => {
				await handle.trigger(ScheduleOverlapPolicy.SKIP);
				await firstAttempt;
				await handle.trigger(ScheduleOverlapPolicy.SKIP);
			});
			const second = await Worker.create(workerOptions);
			await second.runUntil(async () => {
				const execution = (await handle.describe()).info.recentActions[0]?.action.workflow;
				assert.ok(execution);
				const result = await client.workflow.getHandle(execution.workflowId).result();
				assert.deepEqual(result, {
					discovered: 1,
					outcomes: [{ state: "closed", signature: "signature" }],
				});
			});
			assert.equal(preparations, 1);
			assert.equal(discovered, 1);
			assert.equal(settlements, 2);
			const description = await handle.describe();
			assert.ok(description.info.numActionsSkippedOverlap >= 1);
		} finally {
			await handle.delete();
			await nativeConnection.close();
			await connection.close();
		}
	},
);
