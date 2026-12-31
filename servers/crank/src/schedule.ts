import {
	Client,
	Connection,
	ScheduleAlreadyRunning,
	ScheduleOverlapPolicy,
} from "@temporalio/client";
import { readConfig } from "./config.ts";

const config = readConfig();
const connection = await Connection.connect({ address: config.temporalAddress });
const client = new Client({ connection, namespace: config.namespace });
try {
	const handle = client.schedule.getHandle(config.scheduleId);
	if (process.argv.includes("--pause")) {
		await handle.pause("Paused by grant crank operator");
		console.info(`Paused ${config.scheduleId}`);
	} else if (process.argv.includes("--once")) {
		// Trigger through the same schedule so manual and scheduled passes cannot overlap.
		await handle.trigger(ScheduleOverlapPolicy.SKIP);
		console.info(`Triggered ${config.scheduleId}`);
	} else {
		const spec = { intervals: [{ every: config.intervalSeconds * 1000 }] };
		const action = {
			type: "startWorkflow" as const,
			workflowType: "crankExpiredGrants",
			taskQueue: config.taskQueue,
		};
		const policies = { overlap: ScheduleOverlapPolicy.SKIP, catchupWindow: 60_000 };
		try {
			await client.schedule.create({ scheduleId: config.scheduleId, spec, action, policies });
		} catch (error) {
			if (!(error instanceof ScheduleAlreadyRunning)) throw error;
			await handle.update((current) => ({ ...current, spec, action, policies }));
			await handle.unpause("Updated by grant crank operator");
		}
		console.info(`Scheduled ${config.scheduleId} every ${config.intervalSeconds}s`);
	}
} finally {
	await connection.close();
}
