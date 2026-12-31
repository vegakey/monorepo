import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "@playwright/test";

const port = Number(process.env.ACCOUNT_E2E_PORT ?? "4299");

export default defineConfig({
	testDir: "./e2e",
	fullyParallel: false,
	retries: 0,
	use: {
		baseURL: `http://127.0.0.1:${port}`,
		headless: true,
	},
	webServer: {
		command: `VEGAKEY_API_ORIGIN=http://127.0.0.1:8788 just account-build && VEGAKEY_API_ORIGIN=http://127.0.0.1:8788 PORT=${port} just account-start`,
		reuseExistingServer: false,
		cwd: fileURLToPath(new URL("../..", import.meta.url)),
		timeout: 120_000,
		url: `http://127.0.0.1:${port}/_health`,
	},
});
