import type { Plugin } from "vite";
import { readLocalPlaygroundGrantCallerConfig } from "../../programs/playground-grant-caller/scripts/local";

/** Read-only readiness for the explicitly provisioned local demonstration program. */
export async function readPlaygroundGrantCallerConfiguration() {
	const config = await readLocalPlaygroundGrantCallerConfig();
	return {
		programAddress: config.callerProgramAddress,
		walletProgramAddress: config.walletProgramAddress,
		genesisHash: config.genesisHash,
		sha256: config.binarySha256,
		permissionless: true,
	};
}

export function playgroundGrantCallerPlugin(): Plugin {
	return {
		name: "vegakey-playground-grant-caller",
		apply: "serve",
		configureServer(server) {
			server.middlewares.use("/__vegakey/localnet/grant-caller/config", (request, response) => {
				response.setHeader("Content-Type", "application/json");
				response.setHeader("Cache-Control", "no-store");
				if (request.method !== "GET") {
					response.statusCode = 405;
					response.end(JSON.stringify({ error: "Use GET to read the program configuration." }));
					return;
				}
				void readPlaygroundGrantCallerConfiguration().then(
					(configuration) => response.end(JSON.stringify(configuration)),
					() => {
						response.statusCode = 503;
						response.end(
							JSON.stringify({
								error: "Deploy the local playground grant caller before selecting Program PDA.",
							}),
						);
					},
				);
			});
		},
	};
}
