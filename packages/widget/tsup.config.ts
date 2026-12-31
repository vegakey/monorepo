import stylex from "@stylexjs/unplugin";
import { defineConfig } from "tsup";

export default defineConfig({
	clean: true,
	dts: true,
	entry: [
		"src/index.ts",
		"src/approval.tsx",
		"src/react.tsx",
		"src/vanilla.ts",
		"src/components.ts",
	],
	esbuildPlugins: [
		stylex.esbuild({
			// Keep dual container/media fallbacks stable across tsup's parallel ESM and CJS builds.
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
