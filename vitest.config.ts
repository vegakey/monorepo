import { fileURLToPath, URL } from "node:url";
import stylex from "@stylexjs/unplugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
	esbuild: {
		jsx: "automatic",
	},
	plugins: [stylex.vite({ enableMediaQueryOrder: false, useCSSLayers: true })],
	resolve: {
		alias: [
			{
				find: "@vegakey/sdk/passkey-wallet/keys",
				replacement: fileURLToPath(
					new URL("./packages/sdk/src/passkey-wallet-keys.ts", import.meta.url),
				),
			},
			{
				find: "@vegakey/sdk/agent/wallet",
				replacement: fileURLToPath(new URL("./packages/sdk/src/agent-wallet.ts", import.meta.url)),
			},
			{
				find: "@vegakey/sdk/deployments",
				replacement: fileURLToPath(
					new URL("./packages/sdk/src/wallet-deployment.ts", import.meta.url),
				),
			},
			{
				find: "@vegakey/react/accounts",
				replacement: fileURLToPath(new URL("./packages/react/src/accounts.ts", import.meta.url)),
			},
			{
				find: "@vegakey/react/wallet-session",
				replacement: fileURLToPath(
					new URL("./packages/react/src/wallet-session.ts", import.meta.url),
				),
			},
			{
				find: "@vegakey/sdk/passkey-wallet/sponsorship",
				replacement: fileURLToPath(
					new URL("./packages/sdk/src/passkey-wallet-sponsorship.ts", import.meta.url),
				),
			},
			{
				find: "@vegakey/sdk/passkey-wallet/client",
				replacement: fileURLToPath(
					new URL("./packages/sdk/src/passkey-wallet-client.ts", import.meta.url),
				),
			},
			{
				find: "@vegakey/sdk/passkey-wallet",
				replacement: fileURLToPath(
					new URL("./packages/sdk/src/passkey-wallet.ts", import.meta.url),
				),
			},
			{
				find: "@vegakey/widget/approval",
				replacement: fileURLToPath(new URL("./packages/widget/src/approval.tsx", import.meta.url)),
			},
			{
				find: "@vegakey/react/hosted",
				replacement: fileURLToPath(
					new URL("./packages/react/src/hosted-accounts.ts", import.meta.url),
				),
			},
			{
				find: "@vegakey/sdk/hosted",
				replacement: fileURLToPath(new URL("./packages/sdk/src/hosted.ts", import.meta.url)),
			},
			{
				find: "@vegakey/sdk/approvals",
				replacement: fileURLToPath(new URL("./packages/sdk/src/approvals.ts", import.meta.url)),
			},
			{
				find: "@vegakey/sdk/server",
				replacement: fileURLToPath(new URL("./packages/sdk/src/server.ts", import.meta.url)),
			},
			{
				find: "@vegakey/sdk/wallet",
				replacement: fileURLToPath(new URL("./packages/sdk/src/wallet.ts", import.meta.url)),
			},
			{
				find: "@vegakey/sdk/solana",
				replacement: fileURLToPath(new URL("./packages/sdk/src/solana.ts", import.meta.url)),
			},
			{
				find: "@vegakey/runtime-config",
				replacement: fileURLToPath(
					new URL("./packages/runtime-config/src/index.ts", import.meta.url),
				),
			},
			{
				find: "@vegakey/design-system/react",
				replacement: fileURLToPath(
					new URL("./packages/design-system/src/react.ts", import.meta.url),
				),
			},
			{
				find: "@vegakey/design-system/icons",
				replacement: fileURLToPath(
					new URL("./packages/design-system/src/icons.tsx", import.meta.url),
				),
			},
			{
				find: "@vegakey/design-system",
				replacement: fileURLToPath(
					new URL("./packages/design-system/src/index.ts", import.meta.url),
				),
			},
			{
				find: "@vegakey/sdk/testing",
				replacement: fileURLToPath(new URL("./packages/sdk/src/testing.ts", import.meta.url)),
			},
			{
				find: "@vegakey/widget/components",
				replacement: fileURLToPath(new URL("./packages/widget/src/components.ts", import.meta.url)),
			},
			{
				find: "@vegakey/widget/react",
				replacement: fileURLToPath(new URL("./packages/widget/src/react.tsx", import.meta.url)),
			},
			{
				find: "@vegakey/react/primitives",
				replacement: fileURLToPath(new URL("./packages/react/src/primitives.ts", import.meta.url)),
			},
			{
				find: "@vegakey/react",
				replacement: fileURLToPath(new URL("./packages/react/src/index.ts", import.meta.url)),
			},
			{
				find: /^@vegakey\/sdk$/,
				replacement: fileURLToPath(new URL("./packages/sdk/src/index.ts", import.meta.url)),
			},
			{
				find: "@vegakey/widget",
				replacement: fileURLToPath(new URL("./packages/widget/src/index.ts", import.meta.url)),
			},
		],
	},
	test: {
		coverage: {
			provider: "v8",
			reporter: ["text", "lcov"],
		},
		environment: "jsdom",
		env: { VITE_VEGAKEY_NETWORK: "devnet" },
		exclude: ["packages/server-runtime/**", "**/node_modules/**", "**/dist/**"],
		globals: true,
		include: [
			"apps/account/build/**/*.test.ts",
			"apps/account/src/**/*.test.{ts,tsx}",
			"apps/playground/src/**/*.test.ts",
			"packages/**/*.test.ts",
			"packages/**/*.test.tsx",
		],
		setupFiles: ["./vitest.setup.ts"],
		maxWorkers: 1,
		testTimeout: 15_000,
	},
});
