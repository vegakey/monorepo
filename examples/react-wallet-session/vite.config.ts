import { defineConfig, loadEnv } from "vite";
import { walletApi } from "../shared/vite";
export default defineConfig(({ mode }) => {
	Object.assign(process.env, loadEnv(mode, process.cwd(), ""));
	return {
		plugins: [walletApi()],
		resolve: { dedupe: ["react", "react-dom"] },
		server: { fs: { allow: ["../.."] } },
		esbuild: { jsx: "automatic" },
	};
});
