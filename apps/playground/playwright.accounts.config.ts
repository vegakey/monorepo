import { defineConfig, devices } from "@playwright/test";

const port = process.env.ACCOUNTS_PLAYGROUND_PORT ?? "5178";
const baseURL = `http://127.0.0.1:${port}`;
export default defineConfig({
	testDir: "./e2e",
	testMatch: [
		"grant-configuration.spec.ts",
		"accounts.spec.ts",
		"accounts-transfer.spec.ts",
		"account-management-navigation.spec.ts",
		"account-display.spec.ts",
		"account-activity.spec.ts",
		"mobile-layout.spec.ts",
		"workbench-mobile.spec.ts",
		"sign-in-lifecycle.spec.ts",
		"account-transitions.spec.ts",
		"sdk-page-auth.spec.ts",
		"popup-sizing.spec.ts",
		"network-switch.spec.ts",
	],
	use: { baseURL, trace: "retain-on-failure" },
	projects: [
		{ name: "chromium", use: { ...devices["Desktop Chrome"] } },
		{
			name: "mobile-webkit",
			testMatch: ["mobile-layout.spec.ts", "workbench-mobile.spec.ts"],
			use: { ...devices["iPhone 13"] },
		},
	],
	webServer: {
		env: { VEGAKEY_PLAYGROUND_NETWORK: "devnet" },
		command: `just playground-serve --host 127.0.0.1 --port ${port} --strictPort`,
		cwd: import.meta.dirname,
		url: baseURL,
		reuseExistingServer: !process.env.CI,
	},
});
