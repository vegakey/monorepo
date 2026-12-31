import { holocron } from "@holocron.so/vite";
import { defineConfig, type Plugin } from "vite";

// Holocron owns the document shell. Mark that owner here so MDX stays unwrapped:
// wrapping MDX in a div prevents Holocron from grouping sections and building its TOC.
// Preserve compatibility anchors as well: Holocron's link component otherwise
// drops the id from MDX <a id="..." /> elements.
// These adapters target pinned Holocron source and fail if that source changes.
const vegakeyDocument: Plugin = {
	name: "vegakey-docs-document",
	enforce: "pre",
	transform(code, id) {
		const source = id.split("?")[0];
		if (source?.endsWith("/@holocron.so/vite/src/app-factory.tsx")) {
			if (!code.includes("<html\n"))
				throw new Error("Review the Vegakey document adapter for Holocron.");
			return code.replace("<html\n", '<html data-vegakey-design-system=""\n');
		}
		if (source?.endsWith("/@holocron.so/vite/src/components/markdown/typography.tsx")) {
			const signature =
				"export function A({ href, children }: { href: string; children: React.ReactNode }) {";
			const link = "<Link\n      href={resolvedHref}";
			if (!code.includes(signature) || !code.includes(link))
				throw new Error("Review the Vegakey compatibility-anchor adapter for Holocron.");
			return code
				.replace(
					signature,
					"export function A({ href, id, children }: { href: string; id?: string; children: React.ReactNode }) {",
				)
				.replace(link, "<Link\n      id={id}\n      href={resolvedHref}");
		}
		return undefined;
	},
};

// Use Holocron's original static section headings at every depth and in every tab.
// Keep root pages as ordinary links before their group's children.
const vegakeySidebar: Plugin = {
	name: "vegakey-docs-sidebar",
	enforce: "pre",
	transform(code, id) {
		const source = id.split("?")[0];
		if (!source?.endsWith("/@holocron.so/vite/src/components/layout/nav-tree.tsx"))
			return undefined;

		const start =
			"  // Top-level groups without a root page stay as always-expanded section labels.\n  if (depth === 0 && !group.root) {\n";
		const end = "  }\n\n  // Groups with root pages render as folders at every depth.";
		const children = "        {renderChildren(0)}";
		if (
			code.split(start).length !== 2 ||
			code.split(end).length !== 2 ||
			code.split(children).length !== 2 ||
			!code.endsWith("\n}\n")
		)
			throw new Error("Review the Vegakey static-sidebar adapter for Holocron.");

		const [prefix, groupRenderer] = code.split(start);
		const staticHeading = groupRenderer!.split(end)[0]!;
		return (
			prefix +
			staticHeading.replace(
				children,
				"        {group.rootPage && <NavPageLink page={group.rootPage} depth={0} />}\n" + children,
			) +
			"}\n"
		);
	},
};

// Spiceflow 1.26.0-rsc.22 assumes it is installed directly in the app. Bun's
// isolated install puts it under Holocron instead, so start these optimizer
// chains at the app's direct dependency, as Holocron's own includes already do.
const spiceflowOptimizerIncludes = new Set([
	"spiceflow > @vitejs/plugin-rsc/vendor/react-server-dom/server.edge",
	"spiceflow > @vitejs/plugin-rsc/vendor/react-server-dom/static.edge",
	"spiceflow > @vitejs/plugin-rsc/vendor/react-server-dom/client.edge",
	"spiceflow > @vitejs/plugin-rsc/vendor/react-server-dom/client.browser",
	"spiceflow > eventsource-parser/stream",
	"spiceflow > its-fine",
]);

const vegakeyOptimizer: Plugin = {
	name: "vegakey-docs-spiceflow-optimizer",
	configEnvironment: {
		order: "post",
		handler(_name, config) {
			if (!config.optimizeDeps?.include) return;
			config.optimizeDeps.include = [
				...new Set(
					config.optimizeDeps.include.map((entry) =>
						spiceflowOptimizerIncludes.has(entry) ? `@holocron.so/vite > ${entry}` : entry,
					),
				),
			];
		},
	},
};

export default defineConfig({
	plugins: [
		vegakeyDocument,
		vegakeySidebar,
		holocron({ pagesDir: "content/accounts", externalizeShared: false }),
		vegakeyOptimizer,
	],
});
