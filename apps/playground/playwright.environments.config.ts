import { defineConfig, devices } from "@playwright/test";

const profiles = [
	{ network: "testnet", port: 5193 },
	{ network: "mainnet", port: 5194 },
] as const;

export default defineConfig({
	testDir: "./e2e",
	testMatch: "environments.spec.ts",
	workers: 1,
	timeout: 60000,
	expect: { timeout: 20000 },
	use: { trace: "retain-on-failure" },
	projects: profiles.map(({ network, port }) => ({
		name: network,
		use: { ...devices["Desktop Chrome"], baseURL: `http://127.0.0.1:${port}` },
	})),
	webServer: profiles.map(({ network, port }) => ({
		command: `just playground-serve --host 127.0.0.1 --port ${port} --strictPort`,
		cwd: import.meta.dirname,
		env: { VEGAKEY_PLAYGROUND_NETWORK: network },
		url: `http://127.0.0.1:${port}`,
		reuseExistingServer: false,
	})),
});
