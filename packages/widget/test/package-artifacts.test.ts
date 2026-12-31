import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface ExportTarget {
	import: string;
	require: string;
	types: string;
}

interface PackageManifest {
	dependencies?: Record<string, string>;
	exports: Record<string, ExportTarget | string>;
	peerDependencies?: Record<string, string>;
}

const packagesRoot = `${process.cwd()}/packages`;

function readManifest(packageName: "react" | "sdk" | "widget"): PackageManifest {
	return JSON.parse(
		readFileSync(`${packagesRoot}/${packageName}/package.json`, "utf8"),
	) as PackageManifest;
}

function expectExportTargets(packageName: "react" | "sdk" | "widget") {
	const manifest = readManifest(packageName);

	for (const target of Object.values(manifest.exports)) {
		if (typeof target === "string") continue;
		expect(target.import).toMatch(/^\.\/dist\/.*\.js$/);
		expect(target.require).toMatch(/^\.\/dist\/.*\.cjs$/);
		expect(target.types).toMatch(/^\.\/dist\/.*\.d\.ts$/);
	}
}

describe("published package artifacts", () => {
	it("ships ESM, CommonJS and type targets for every SDK entrypoint", () => {
		expectExportTargets("sdk");
		expectExportTargets("react");
		expectExportTargets("widget");
	});

	it("keeps the React package on consumer-owned React runtimes", () => {
		const manifest = readManifest("react");

		expect(manifest.dependencies).not.toHaveProperty("react");
		expect(manifest.dependencies).not.toHaveProperty("react-dom");
		expect(manifest.peerDependencies).toEqual({
			react: "^18.2.0 || ^19.0.0",
			"react-dom": "^18.2.0 || ^19.0.0",
		});
		expect(manifest.exports["./primitives"]).toBeDefined();
	});

	it("ships the active account entrypoints and their rendering dependencies", () => {
		const manifest = readManifest("widget");
		expect(manifest.dependencies).toHaveProperty("motion", "^12.42.2");
		expect(manifest.dependencies).not.toHaveProperty("@solana-commerce/solana-pay");
		expect(manifest.exports).not.toHaveProperty("./checkout");
		expect(manifest.exports["./react"]).toBeDefined();
		expect(manifest.exports["./vanilla"]).toBeDefined();
	});

	it("uses compiled StyleX without styled-components", () => {
		const manifest = readManifest("widget");
		const source = readFileSync(`${packagesRoot}/widget/src/react.tsx`, "utf8");
		const stylexSource = readFileSync(`${packagesRoot}/widget/src/accounts.stylex.ts`, "utf8");
		const launcherSource = readFileSync(
			`${packagesRoot}/widget/src/components/button/account-launcher.tsx`,
			"utf8",
		);
		const launcherStylexSource = readFileSync(
			`${packagesRoot}/widget/src/components/button/account-launcher.stylex.ts`,
			"utf8",
		);
		const esmPath = `${packagesRoot}/widget/dist/react.js`;
		const cjsPath = `${packagesRoot}/widget/dist/react.cjs`;

		expect(manifest.dependencies).toHaveProperty("@stylexjs/stylex", "^0.19.0");
		expect(manifest.exports["./components"]).toBeDefined();
		expect(manifest.exports["./styles.css"]).toBe("./dist/stylex.css");
		expect(manifest.dependencies).not.toHaveProperty("styled-components");
		expect(source).not.toContain("styled-components");
		expect(source).not.toMatch(/\bstyled(?:\.|\()/);
		expect(stylexSource).toContain("stylex.create");
		expect(launcherSource).toContain('from "@vegakey/design-system/react"');
		expect(launcherSource).toContain("<VegakeyButton");
		expect(launcherStylexSource).toContain("accountLauncherStyles");
		expect(
			launcherStylexSource.replaceAll("var(--vegakey-account-control-corner-shape", ""),
		).not.toContain("var(--vegakey-");

		if (!existsSync(esmPath) || !existsSync(cjsPath)) {
			return;
		}

		const esm = readFileSync(esmPath, "utf8");
		const cjs = readFileSync(cjsPath, "utf8");

		expect(esm).not.toContain("styled-components");
		expect(cjs).not.toContain("styled-components");
		expect(esm).not.toContain("stylex.create(");
		expect(cjs).not.toContain("stylex.create(");
		expect(existsSync(`${packagesRoot}/widget/dist/stylex.css`)).toBe(true);
	});
});
