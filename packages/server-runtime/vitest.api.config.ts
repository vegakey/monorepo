import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vitest/config";
export default defineConfig({
	resolve: {
		alias: [
			{
				find: "@vegakey/design-system",
				replacement: fileURLToPath(
					new URL("../../packages/design-system/src/index.ts", import.meta.url),
				),
			},
			{
				find: "@vegakey/runtime-config",
				replacement: fileURLToPath(new URL("../runtime-config/src/index.ts", import.meta.url)),
			},
		],
	},
	test: { environment: "node", include: ["packages/server-runtime/test/api/**/*.test.ts"] },
});
