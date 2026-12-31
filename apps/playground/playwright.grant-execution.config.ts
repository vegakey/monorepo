import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.GRANT_EXECUTION_PLAYGROUND_PORT ?? "5196");
if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
	throw new Error("GRANT_EXECUTION_PLAYGROUND_PORT must be a valid TCP port");
const baseURL = `http://localhost:${port}`;

/** Uses the existing funded Localnet. Never resets or deploys to a shared validator. */
export default defineConfig({
	testDir: "./e2e",
	testMatch: "grant-execution.spec.ts",
	outputDir: "./test-results/grant-execution",
	reporter: [["list"], ["json", { outputFile: "test-results/grant-execution-results.json" }]],
	workers: 1,
	timeout: 300_000,
	expect: { timeout: 30_000 },
	use: {
		baseURL,
		trace: { mode: "retain-on-failure", screenshots: false },
		actionTimeout: 20_000,
	},
	projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
	webServer: {
		command: `just playground-serve-static ${port}`,
		cwd: import.meta.dirname,
		env: { VEGAKEY_PLAYGROUND_NETWORK: "localnet", VEGAKEY_SPONSORSHIP_ENABLED: "true" },
		url: baseURL,
		reuseExistingServer: false,
	},
});
