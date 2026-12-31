import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.PRF_PLAYGROUND_PORT ?? "5198");
if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
	throw new Error("PRF_PLAYGROUND_PORT must be a valid TCP port");
const baseURL = `http://localhost:${port}`;

/** ES256 PRF boundaries, legacy recovery, burner custody and grant review. No validator needed. */
export default defineConfig({
	testDir: "./e2e",
	testMatch: [
		"native-ml-dsa-delegate.spec.ts",
		"account-program-grants.spec.ts",
		"grant-configuration.spec.ts",
		"passkey-prf-grants.spec.ts",
	],
	grepInvert: /on Localnet/,
	outputDir: "./test-results/prf",
	reporter: [["list"], ["json", { outputFile: "test-results/prf-results.json" }]],
	workers: 1,
	timeout: 90_000,
	expect: { timeout: 15_000 },
	use: { baseURL, trace: { mode: "retain-on-failure", screenshots: false } },
	projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
	webServer: {
		command: `just playground-serve-static ${port}`,
		cwd: import.meta.dirname,
		env: { VEGAKEY_PLAYGROUND_NETWORK: "devnet" },
		url: baseURL,
		reuseExistingServer: false,
	},
});
