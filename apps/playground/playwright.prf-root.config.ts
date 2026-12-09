import { defineConfig } from "@playwright/test";
import localnet from "./playwright.localnet.config";

/** Real PQ root activation and owner execution with native Chromium PRF; requires Surfpool. */
export default defineConfig({
	...localnet,
	testMatch: "prf-root-wallet.spec.ts",
	timeout: 120_000,
	outputDir: "./test-results/prf-root",
});
