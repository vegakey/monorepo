import { createServer, type Server } from "node:http";
import { fileURLToPath } from "node:url";
import { NativeConnection, Worker } from "@temporalio/worker";
import { loadPayer, readConfig, type CrankConfig } from "./config.ts";
import { createSolanaCrank } from "./solana.ts";

export async function runWorker(
	options: {
		config?: CrankConfig;
		payer?: Awaited<ReturnType<typeof loadPayer>>;
		env?: NodeJS.ProcessEnv;
	} = {},
) {
	const env = options.env ?? process.env;
	const config = options.config ?? readConfig(env);
	const payer = options.payer ?? (await loadPayer(env));
	const port = env.PORT;
	if (port !== undefined && (!/^[1-9][0-9]*$/.test(port) || Number(port) > 65535))
		throw new Error("PORT must be an integer from 1 through 65535.");
	const activities = createSolanaCrank({ ...config, payer });
	const connection = await NativeConnection.connect({ address: config.temporalAddress });
	let health: Server | undefined;
	let worker: Worker | undefined;
	try {
		if (port !== undefined) {
			health = createServer((request, response) => {
				if (request.method !== "GET" || request.url !== "/health") {
					response.writeHead(404).end();
					return;
				}
				const ready = worker?.getState() === "RUNNING";
				response.writeHead(ready ? 200 : 503, { "content-type": "application/json" });
				response.end(JSON.stringify({ status: ready ? "ok" : "unavailable" }));
			});
			await new Promise<void>((resolve, reject) => {
				health!.once("error", reject);
				health!.listen(Number(port), env.HOST ?? "::", () => {
					health!.removeListener("error", reject);
					resolve();
				});
			});
		}
		worker = await Worker.create({
			connection,
			namespace: config.namespace,
			taskQueue: config.taskQueue,
			workflowsPath: fileURLToPath(new URL("./workflows.ts", import.meta.url)),
			activities,
			maxConcurrentActivityTaskExecutions: 1,
			shutdownGraceTime: "30 seconds",
			shutdownForceTime: "40 seconds",
		});
		console.info(`Grant crank worker listening on ${config.taskQueue}`);
		await worker.run();
	} finally {
		if (health) {
			health.closeAllConnections();
			await new Promise<void>((resolve) => health!.close(() => resolve()));
		}
		await connection.close();
	}
}

if (import.meta.main) await runWorker();
