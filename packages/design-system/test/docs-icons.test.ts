import { describe, expect, it } from "vitest";
import { VEGAKEY_DOCS_CHROME_ICONS } from "../src/docs-chrome-icons";
import { VEGAKEY_DOCS_ICONS } from "../src/docs-icons";
import { CENTRAL_ICON_NAMES } from "../src/icons";

describe("framework-neutral documentation icons", () => {
	it("publishes every Central icon plus Blume's compatibility alias", () => {
		expect(Object.keys(VEGAKEY_DOCS_ICONS)).toEqual(
			[...CENTRAL_ICON_NAMES, "circle-check"].toSorted(),
		);
		expect(VEGAKEY_DOCS_ICONS["circle-check"]?.body).toBe(VEGAKEY_DOCS_ICONS["check-circle"]?.body);
		expect(VEGAKEY_DOCS_ICONS["circle-check"]?.viewBox).toBe(
			VEGAKEY_DOCS_ICONS["check-circle"]?.viewBox,
		);
		expect(VEGAKEY_DOCS_ICONS["circle-check"]?.name).toBe("circle-check");
	});

	it("keeps the browser chrome entrypoint to its five required glyphs", () => {
		expect(Object.keys(VEGAKEY_DOCS_CHROME_ICONS)).toEqual([
			"check",
			"copy",
			"file",
			"search",
			"sparkles",
		]);

		for (const [name, body] of Object.entries(VEGAKEY_DOCS_CHROME_ICONS)) {
			expect(body).toBe(VEGAKEY_DOCS_ICONS[name]?.body);
			expect(body).toContain("currentColor");
		}
	});

	it("keeps the Vegakey workspace-pane exception self-contained", () => {
		expect(VEGAKEY_DOCS_ICONS.sidebar?.body).toContain('stroke="currentColor"');
		expect(VEGAKEY_DOCS_ICONS.sidebar?.body).toContain('stroke-width="2"');
		expect(VEGAKEY_DOCS_ICONS.sidebar?.body).toContain('d="M8.75 3.5v17"');
	});
});
