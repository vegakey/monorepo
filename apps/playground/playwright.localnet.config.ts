import { defineConfig, devices } from "@playwright/test";

const port = 5182;
const sponsorship = process.env.VEGAKEY_SPONSORSHIP_ENABLED === "true";
export default defineConfig({
	testDir: "./e2e",
	testMatch: "localnet.spec.ts",
	workers: 1,
	timeout: 60000,
	expect: { timeout: 20000 },
	use: { baseURL: `http://127.0.0.1:${port}`, trace: "retain-on-failure" },
	projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
	webServer: [
		{
			command: "NO_DNA=1 just program-localnet --no-tui --no-studio",
			cwd: "../..",
			port: 8899,
			timeout: 120000,
			reuseExistingServer: !process.env.CI,
			stdout: "ignore",
			stderr: "ignore",
		},
		...(sponsorship
			? [
					{
						command: "just program-sponsorship",
						cwd: "../..",
						port: 8082,
						gracefulShutdown: { signal: "SIGTERM" as const, timeout: 10000 },
						timeout: 120000,
						reuseExistingServer: !process.env.CI,
						stdout: "ignore" as const,
						stderr: "pipe" as const,
					},
				]
			: []),
		{
			command: `just playground-serve --host 127.0.0.1 --port ${port} --strictPort`,
			cwd: import.meta.dirname,
			env: {
				VEGAKEY_PLAYGROUND_NETWORK: "localnet",
				VEGAKEY_SPONSORSHIP_ENABLED: String(sponsorship),
			},
			url: `http://127.0.0.1:${port}`,
			reuseExistingServer: false,
		},
	],
});
