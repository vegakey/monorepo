import stylex from "@stylexjs/unplugin";
import { defineConfig } from "tsup";

export default defineConfig({
	clean: true,
	dts: true,
	entry: [
		"src/index.ts",
		"src/tokens.stylex.ts",
		"src/react.ts",
		"src/icons.tsx",
		"src/docs-icons.ts",
		"src/docs-chrome-icons.ts",
	],
	esbuildPlugins: [
		stylex.esbuild({
			enableMediaQueryOrder: false,
			importSources: ["@stylexjs/stylex"],
			useCSSLayers: true,
		}),
	],
	external: ["react", "react-dom"],
	format: ["esm", "cjs"],
	metafile: true,
	target: "es2022",
});
