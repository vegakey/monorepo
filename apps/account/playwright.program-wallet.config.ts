import { defineConfig } from "@playwright/test";

const artifacts = process.env.PROGRAM_WALLET_E2E_ARTIFACT_DIR;
if (!artifacts)
	throw new Error("Set PROGRAM_WALLET_E2E_ARTIFACT_DIR to your session scratch directory.");

export default defineConfig({
	testDir: "./e2e",
	testMatch: "program-wallet.spec.ts",
	fullyParallel: false,
	workers: 1,
	retries: 0,
	timeout: 240_000,
	expect: { timeout: 30_000 },
	outputDir: `${artifacts}/browser`,
	use: {
		browserName: "chromium",
		headless: true,
		trace: "retain-on-failure",
		actionTimeout: 30_000,
	},
});
