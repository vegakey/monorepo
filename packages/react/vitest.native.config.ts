import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
	root: fileURLToPath(new URL("../..", import.meta.url)),
	resolve: {
		alias: [
			{
				find: /^@vegakey\/sdk\/accounts$/,
				replacement: fileURLToPath(new URL("../sdk/src/accounts.ts", import.meta.url)),
			},
		],
	},
	test: {
		environment: "node",
		include: ["packages/react/test/native*.test.{ts,tsx}"],
		maxWorkers: 1,
	},
});
