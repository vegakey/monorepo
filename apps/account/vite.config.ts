import { fileURLToPath, URL } from "node:url";
import stylex from "@stylexjs/unplugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { cliDownload } from "./build/cli-download";

const apiOrigin = process.env.VEGAKEY_API_ORIGIN?.trim() ?? "http://127.0.0.1:8788";

export default defineConfig({
	plugins: [
		stylex.vite({ enableMediaQueryOrder: false, useCSSLayers: true }),
		react(),
		cliDownload(),
	],
	resolve: {
		alias: [
			{
				find: /^@vegakey\/design-system$/,
				replacement: fileURLToPath(
					new URL("../../packages/design-system/src/index.ts", import.meta.url),
				),
			},
			{
				find: /^@vegakey\/sdk\/passkey-wallet$/,
				replacement: fileURLToPath(
					new URL("../../packages/sdk/src/passkey-wallet.ts", import.meta.url),
				),
			},
			{
				find: "@vegakey/sdk/approvals",
				replacement: fileURLToPath(new URL("../../packages/sdk/src/approvals.ts", import.meta.url)),
			},
			{
				find: "@vegakey/widget/approval",
				replacement: fileURLToPath(
					new URL("../../packages/widget/src/approval.tsx", import.meta.url),
				),
			},
			{
				find: /^@vegakey\/widget$/,
				replacement: fileURLToPath(new URL("../../packages/widget/src/index.ts", import.meta.url)),
			},
			{
				find: /^@vegakey\/react$/,
				replacement: fileURLToPath(new URL("../../packages/react/src/index.ts", import.meta.url)),
			},
			{
				find: "@vegakey/react/primitives",
				replacement: fileURLToPath(
					new URL("../../packages/react/src/primitives.ts", import.meta.url),
				),
			},
			{
				find: "@vegakey/design-system/icons",
				replacement: fileURLToPath(
					new URL("../../packages/design-system/src/icons.tsx", import.meta.url),
				),
			},
			{
				find: "@vegakey/design-system/react",
				replacement: fileURLToPath(
					new URL("../../packages/design-system/src/react.ts", import.meta.url),
				),
			},
			{
				find: "@vegakey/widget/components",
				replacement: fileURLToPath(
					new URL("../../packages/widget/src/components.ts", import.meta.url),
				),
			},
			{
				find: /^@vegakey\/sdk$/,
				replacement: fileURLToPath(new URL("../../packages/sdk/src/index.ts", import.meta.url)),
			},
		],
	},
	server: {
		port: 4191,
		proxy: {
			"/api/v1/approvals": apiOrigin,
			"/api/auth/update-user": apiOrigin,
			"/api/auth/change-password": apiOrigin,
			"/api/v1/account": apiOrigin,
			"/auth/consent": apiOrigin,
			"/auth/continue": apiOrigin,
		},
	},
});
