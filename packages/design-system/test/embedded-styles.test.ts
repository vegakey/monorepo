import { existsSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { describe, expect, it } from "vitest";
import { VEGAKEY_WIDGET_STYLEX_STYLES } from "../../widget/src/stylex-styles.generated";
import { VEGAKEY_DESIGN_SYSTEM_STYLEX_STYLES } from "../src/stylex-styles.generated";

describe("embedded stylesheet generation", () => {
	it("ships compiled StyleX rules for both package boundaries", () => {
		expect(VEGAKEY_DESIGN_SYSTEM_STYLEX_STYLES).toContain("@layer");
		expect(VEGAKEY_DESIGN_SYSTEM_STYLEX_STYLES.length).toBeGreaterThan(5_000);
		expect(VEGAKEY_WIDGET_STYLEX_STYLES).toContain("@layer");
		expect(VEGAKEY_WIDGET_STYLEX_STYLES.length).toBeGreaterThan(30_000);
	});

	it("keeps skeleton blocks borderless and aligned with the hover gray", () => {
		expect(VEGAKEY_DESIGN_SYSTEM_STYLEX_STYLES).toContain(
			"background-color: var(--vegakey-skeleton-fill, var(--vegakey-sidebar-hover, #efefef))",
		);
		expect(VEGAKEY_DESIGN_SYSTEM_STYLEX_STYLES).not.toContain("var(--vegakey-skeleton-border");
	});

	it("has no handwritten package stylesheet bridge", () => {
		expect(existsSync(new NodeURL("../widget.css", import.meta.url))).toBe(false);
		expect(existsSync(new NodeURL("../../widget/src/react.css", import.meta.url))).toBe(false);
	});
});
