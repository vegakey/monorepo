import { defineConfig } from "@playwright/test";
import accountsConfig from "./apps/playground/playwright.accounts.config";

export default defineConfig({
	...accountsConfig,
	testDir: "./apps/playground/e2e",
});
