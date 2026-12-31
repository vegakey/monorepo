import { promiseEffect, runManagedService } from "@vegakey/runtime-config";
import { createProductionApiRuntime } from "./runtime";

export function startProductionVegakeyApi() {
	return runManagedService({
		acquire: promiseEffect(() => createProductionApiRuntime(process.env)),
		release: async (runtime) => {
			if (runtime.app.server) await runtime.app.stop().catch(() => undefined);
			await runtime.close();
		},
		start: (runtime) => {
			runtime.app.listen({
				hostname: runtime.config.host,
				port: runtime.config.port,
				reusePort: false,
			});
			console.log(
				JSON.stringify({
					event: "api_started",
					emailDelivery: runtime.config.debug
						? "debug-outbox"
						: runtime.config.resendApiKey
							? "resend"
							: "local-outbox",
					level: "info",
					service: "account-api-server",
					timestamp: new Date().toISOString(),
				}),
			);
		},
	});
}
