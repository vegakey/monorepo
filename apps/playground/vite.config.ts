import { fileURLToPath, URL } from "node:url";
import stylex from "@stylexjs/unplugin";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

import { playgroundLlmsPlugin } from "./llms";
import { playgroundLocalnetPlugin } from "./localnet";
import { playgroundGrantCallerPlugin } from "./grant-caller";
import { PLAYGROUND_DEVNET_RPC_PATH, resolvePlaygroundEnvironment } from "./network-environment";
import { playgroundTokenDirectoryPlugin } from "./token-directory";

export default defineConfig(({ command, mode }) => {
	const environment = {
		...loadEnv(mode, fileURLToPath(new URL("../../", import.meta.url)), ""),
		...loadEnv(mode, fileURLToPath(new URL(".", import.meta.url)), ""),
		// Deployment/process values always override both environment-file locations.
		...process.env,
	};
	const profile = resolvePlaygroundEnvironment({
		command,
		mode,
		network: environment.VEGAKEY_PLAYGROUND_NETWORK,
		hostedLocalnet: environment.VEGAKEY_PLAYGROUND_HOSTED_LOCALNET,
	});
	const localnet = profile.network === "localnet";
	// Both test-network profiles can reach Localnet after a browser-side switch.
	const serveLocalnet = localnet || (command === "serve" && profile.network === "devnet");

	return {
		cacheDir: `node_modules/.vite-${profile.network}`,
		// Environment files configure server plugins. Only these explicit values reach the browser.
		envPrefix: [],
		define: {
			"import.meta.env.VITE_VEGAKEY_NETWORK": JSON.stringify(profile.network),
			"import.meta.env.VITE_VEGAKEY_LOCALNET": JSON.stringify(localnet),
		},
		server: {
			proxy: {
				[`^${PLAYGROUND_DEVNET_RPC_PATH}$`]: {
					target: "https://api.devnet.solana.com",
					changeOrigin: true,
					rewrite: () => "/",
					proxyTimeout: 15_000,
					timeout: 15_000,
					configure: (proxy) => {
						proxy.on("proxyReq", (request) => {
							for (const header of ["cookie", "authorization", "origin", "referer"])
								request.removeHeader(header);
						});
					},
				},
				...(serveLocalnet
					? {
							"/__vegakey/localnet/rpc": {
								target: "http://127.0.0.1:8899",
								changeOrigin: true,
								rewrite: () => "/",
							},
						}
					: {}),
				"/api/v1/account": environment.VEGAKEY_API_ORIGIN?.trim() || "http://127.0.0.1:8788",
			},
		},
		plugins: [
			...(serveLocalnet && environment.VEGAKEY_PLAYGROUND_HOSTED_LOCALNET !== "true"
				? [playgroundGrantCallerPlugin()]
				: []),
			...(serveLocalnet
				? [playgroundLocalnetPlugin(environment.VEGAKEY_SPONSORSHIP_ENABLED === "true")]
				: []),
			playgroundLlmsPlugin({
				VEGAKEY_API_ORIGIN: environment.VEGAKEY_API_ORIGIN,
				VEGAKEY_MCP_ORIGIN: environment.VEGAKEY_MCP_ORIGIN,
			}),
			playgroundTokenDirectoryPlugin({ TOKENS_XYZ_API_KEY: environment.TOKENS_XYZ_API_KEY }),
			stylex.vite({ enableMediaQueryOrder: false, useCSSLayers: true }),
			react(),
		],
		resolve: {
			alias: [
				{
					find: "@vegakey/sdk/passkey-wallet/keys",
					replacement: fileURLToPath(
						new URL("../../packages/sdk/src/passkey-wallet-keys.ts", import.meta.url),
					),
				},
				{
					find: "@vegakey/sdk/passkey-wallet/sponsorship",
					replacement: fileURLToPath(
						new URL("../../packages/sdk/src/passkey-wallet-sponsorship.ts", import.meta.url),
					),
				},
				{
					find: "@vegakey/sdk/passkey-wallet/client",
					replacement: fileURLToPath(
						new URL("../../packages/sdk/src/passkey-wallet-client.ts", import.meta.url),
					),
				},
				{
					find: "@vegakey/sdk/passkey-wallet",
					replacement: fileURLToPath(
						new URL("../../packages/sdk/src/passkey-wallet.ts", import.meta.url),
					),
				},
				{
					find: "@vegakey/design-system/styles.css",
					replacement: fileURLToPath(
						new URL("../../packages/design-system/styles.css", import.meta.url),
					),
				},
				{
					find: "@vegakey/design-system/react",
					replacement: fileURLToPath(
						new URL("../../packages/design-system/src/react.ts", import.meta.url),
					),
				},
				{
					find: "@vegakey/design-system/icons",
					replacement: fileURLToPath(
						new URL("../../packages/design-system/src/icons.tsx", import.meta.url),
					),
				},
				{
					find: /^@vegakey\/design-system$/,
					replacement: fileURLToPath(
						new URL("../../packages/design-system/src/index.ts", import.meta.url),
					),
				},
				{
					find: "@vegakey/sdk/testing",
					replacement: fileURLToPath(new URL("../../packages/sdk/src/testing.ts", import.meta.url)),
				},
				{
					find: "@vegakey/widget/react",
					replacement: fileURLToPath(
						new URL("../../packages/widget/src/react.tsx", import.meta.url),
					),
				},
				{
					find: "@vegakey/react/primitives",
					replacement: fileURLToPath(
						new URL("../../packages/react/src/primitives.ts", import.meta.url),
					),
				},
				{
					find: "@vegakey/react",
					replacement: fileURLToPath(new URL("../../packages/react/src/index.ts", import.meta.url)),
				},
				{
					find: /^@vegakey\/sdk$/,
					replacement: fileURLToPath(new URL("../../packages/sdk/src/index.ts", import.meta.url)),
				},
				{
					find: "@vegakey/widget",
					replacement: fileURLToPath(
						new URL("../../packages/widget/src/index.ts", import.meta.url),
					),
				},
			],
		},
	};
});
