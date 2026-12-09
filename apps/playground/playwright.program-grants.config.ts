import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.PROGRAM_GRANTS_PLAYGROUND_PORT ?? "5194");
if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
	throw new Error("PROGRAM_GRANTS_PLAYGROUND_PORT must be a valid TCP port");
const baseURL = `http://localhost:${port}`;

/** Uses the already running offline Surfpool. Never resets a shared Localnet. */
export default defineConfig({
	testDir: "./e2e",
	testMatch: ["account-program-grants.spec.ts", "native-ml-dsa-delegate.spec.ts"],
	outputDir: "./test-results/program-grants",
	reporter: [["list"], ["json", { outputFile: "test-results/program-grants-results.json" }]],
	workers: 1,
	timeout: 300_000,
	expect: { timeout: 30_000 },
	use: {
		baseURL,
		trace: { mode: "retain-on-failure", screenshots: false },
		actionTimeout: 20_000,
		// Native ML-DSA requires a compatible browser and authenticator. Allow
		// testing a newer Chromium without changing the default browser install.
		...(process.env.PROGRAM_GRANTS_CHROMIUM_EXECUTABLE
			? { launchOptions: { executablePath: process.env.PROGRAM_GRANTS_CHROMIUM_EXECUTABLE } }
			: {}),
	},
	projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
	webServer: {
		// Keep concurrent workspace edits from interrupting a native approval mid-flight.
		command: `just playground-serve-static ${port}`,
		cwd: import.meta.dirname,
		env: { VEGAKEY_PLAYGROUND_NETWORK: "localnet", VEGAKEY_SPONSORSHIP_ENABLED: "true" },
		url: baseURL,
		reuseExistingServer: false,
	},
});
