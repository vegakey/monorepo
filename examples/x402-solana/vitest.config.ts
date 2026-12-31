import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		alias: ["wallet", "accounts", "solana"].map((entry) => ({
			find: `@vegakey/sdk/${entry}`,
			replacement: fileURLToPath(new URL(`../../packages/sdk/src/${entry}.ts`, import.meta.url)),
		})),
	},
	test: { environment: "node", include: ["test/**/*.test.ts"], maxWorkers: 1 },
});
