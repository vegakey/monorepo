import { describe, expect, test } from "bun:test";
import { plugin } from "bun";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import config from "../vite.config.ts";

const adapter = config.plugins?.find(
	(value) => value && "name" in value && value.name === "vegakey-docs-sidebar",
);

// Exercise the real pinned tree renderer with the same adapter Vite applies.
plugin({
	name: "sidebar-test-adapter",
	setup(build) {
		build.onLoad({ filter: /\/nav-tree\.tsx$/ }, async ({ path }) => ({
			contents: adapter.transform(await Bun.file(path).text(), path),
			loader: "tsx",
		}));
	},
});
const { NavGroupNode, SidebarTreeProvider } =
	await import("@holocron.so/vite/src/components/layout/nav-tree.tsx");

function page(slug) {
	return { slug, href: `/${encodeURI(slug)}`, title: slug, headings: [], frontmatter: {} };
}

function render(groups, overrides = {}) {
	return renderToStaticMarkup(
		React.createElement(
			SidebarTreeProvider,
			{
				value: {
					currentPageHref: "/fixture",
					expandedGroups: new Set(),
					onToggleGroup: () => {
						throw new Error("Static groups cannot toggle");
					},
					activeHeadingId: "",
					searchState: null,
					highlightedHref: null,
					highlightedRef: { current: null },
					animate: false,
					...overrides,
				},
			},
			...groups.map((group, index) =>
				React.createElement(NavGroupNode, { key: index, group, depth: 0, parentPath: "" }),
			),
		),
	);
}

function expectStatic(html) {
	expect(html).not.toContain("aria-expanded");
	expect(html).not.toContain("<button");
}

const nested = {
	group: "Parent",
	pages: [{ group: "Nested", pages: [{ group: "Deep", pages: [page("fixture")] }] }],
};

describe("docs sidebar groups", () => {
	test("every nested group uses the original static heading styling with visible links", () => {
		const html = render([nested]);
		for (const label of ["Parent", "Nested", "Deep"]) expect(html).toContain(label);
		expect(html.match(/text-transform:uppercase/g)).toHaveLength(3);
		expect(html.match(/font-size:var\(--type-nav-group-size\)/g)).toHaveLength(3);
		expect(html).toContain('href="/fixture"');
		expectStatic(html);
		// The upstream context can still contain expansion state, but it has no effect.
		expect(render([nested], { expandedGroups: new Set(["Parent", "Parent\0Nested"]) })).toBe(html);
	});

	test("root pages remain links before children at both top and nested levels", () => {
		const html = render([
			{
				group: "Root group",
				root: "/root",
				rootPage: page("root"),
				pages: [
					{
						group: "Nested root group",
						root: "/nested-root",
						rootPage: page("nested-root"),
						pages: [page("fixture")],
					},
				],
			},
		]);
		for (const href of ["/root", "/nested-root", "/fixture"]) {
			expect(html.split(`href="${href}"`)).toHaveLength(2);
		}
		expect(html.indexOf('href="/root"')).toBeLessThan(html.indexOf("Nested root group"));
		expect(html.indexOf('href="/nested-root"')).toBeLessThan(html.indexOf('href="/fixture"'));
		expect(html.match(/text-transform:uppercase/g)).toHaveLength(2);
		expectStatic(html);
	});

	test("anonymous wrappers keep their links visible without adding a heading", () => {
		const html = render([{ group: "", pages: [nested] }]);
		expect(html).toContain('href="/fixture"');
		expect(html.match(/text-transform:uppercase/g)).toHaveLength(3);
		expectStatic(html);
	});

	test("every configured tab renders all its groups and pages without controls", async () => {
		const { navigation } = await Bun.file(new URL("../docs.json", import.meta.url)).json();
		for (const tab of navigation.tabs) {
			const expectedPages = [];
			let headings = 0;
			function resolve(group) {
				if (group.group.trim()) headings++;
				return {
					...group,
					pages: group.pages.map((entry) => {
						if (typeof entry !== "string") return resolve(entry);
						const resolved = page(entry);
						expectedPages.push(resolved);
						return resolved;
					}),
				};
			}
			const html = render(tab.groups.map(resolve));
			expect(expectedPages.length).toBeGreaterThan(0);
			for (const entry of expectedPages) {
				expect(html).toContain(`href="${entry.href.replaceAll("&", "&amp;")}"`);
			}
			expect(html.match(/text-transform:uppercase/g)).toHaveLength(headings);
			expectStatic(html);
		}
	});

	test("does not override side-nav state or tab selection", async () => {
		const path = Bun.resolveSync(
			"@holocron.so/vite/src/components/layout/side-nav.tsx",
			import.meta.dir,
		);
		expect(adapter.transform(await Bun.file(path).text(), `${path}?v=test`)).toBeUndefined();
	});

	test("fails explicitly when the pinned renderer changes", async () => {
		const path = Bun.resolveSync(
			"@holocron.so/vite/src/components/layout/nav-tree.tsx",
			import.meta.dir,
		);
		const source = await Bun.file(path).text();
		for (const changed of [
			"changed",
			source.replace("if (depth === 0 && !group.root)", "if (changed)"),
			source.replace("{renderChildren(0)}", "{changed}"),
		]) {
			expect(() => adapter.transform(changed, `${path}?v=test`)).toThrow(
				"Review the Vegakey static-sidebar adapter",
			);
		}
	});
});
