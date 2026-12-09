import { VEGAKEY_RADII, VEGAKEY_SPACE } from "@vegakey/design-system";
import { describe, expect, it } from "vitest";
import { renderSignInPage } from "../../src/api/auth/html";

describe("Vegakey auth page design tokens", () => {
	it("keeps inline fallbacks synchronized with the 8-point grid", () => {
		const html = renderSignInPage();
		const spaces = Object.fromEntries(Object.entries(VEGAKEY_SPACE)) as Record<string, string>;
		const radii = Object.fromEntries(Object.entries(VEGAKEY_RADII)) as Record<string, string>;
		const spaceFallbacks = [...html.matchAll(/var\(--vegakey-space-([\w-]+),\s*(\d+)px\)/g)];
		const radiusFallbacks = [...html.matchAll(/var\(--vegakey-radius-([\w-]+),\s*(\d+)px\)/g)];

		expect(spaceFallbacks.length).toBeGreaterThan(0);
		expect(radiusFallbacks.length).toBeGreaterThan(0);

		for (const [, token, fallback] of spaceFallbacks) {
			expect(`${fallback}px`).toBe(spaces[token ?? ""]);
		}
		for (const [, token, fallback] of radiusFallbacks) {
			expect(`${fallback}px`).toBe(radii[token ?? ""]);
		}

		expect(html).toContain("font: 15px/24px");
		expect(html).toContain("line-height: 32px");
		expect(html).toContain('data-vegakey-world-mark=""');
		expect(html).not.toContain('<span class="vegakey-mark"');
		const eyebrowRule = html.match(/\.vegakey-eyebrow \{([^}]+)\}/)?.[1];
		expect(eyebrowRule).toContain(
			'font-family: "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
		);
		expect(eyebrowRule).toContain("letter-spacing: normal");
		expect(eyebrowRule).toContain("text-transform: none");
	});
});
