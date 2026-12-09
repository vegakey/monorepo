import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
	VEGAKEY_CONTROL_HEIGHT,
	VEGAKEY_CONTROL_HEIGHT_SMALL,
	VEGAKEY_SUPERELLIPSE_EXPONENT,
	VEGAKEY_SUPERELLIPSE_SMOOTHING,
	VegakeyButton,
	VegakeyControlSurface,
	vegakeyControlRadius,
	vegakeyPillPath,
	vegakeySuperellipsePath,
} from "../src/react";

const CANONICAL_132_BY_36 = [
	"M 15.0000 0",
	"L 117.0000 0",
	"C 121.5000 0.0000 124.0950 0.0000 126.2850 0.5850",
	"C 129.0600 1.3200 130.6800 2.9400 131.4150 5.7150",
	"C 132.0000 7.9050 132.0000 10.5000 132.0000 15.0000",
	"L 132.0000 21.0000",
	"C 132.0000 25.5000 132.0000 28.0950 131.4150 30.2850",
	"C 130.6800 33.0600 129.0600 34.6800 126.2850 35.4150",
	"C 124.0950 36.0000 121.5000 36.0000 117.0000 36.0000",
	"L 15.0000 36.0000",
	"C 10.5000 36.0000 7.9050 36.0000 5.7150 35.4150",
	"C 2.9400 34.6800 1.3200 33.0600 0.5850 30.2850",
	"C 0.0000 28.0950 0.0000 25.5000 0.0000 21.0000",
	"L 0 15.0000",
	"C 0.0000 10.5000 0.0000 7.9050 0.5850 5.7150",
	"C 1.3200 2.9400 2.9400 1.3200 5.7150 0.5850",
	"C 7.9050 0.0000 10.5000 0.0000 15.0000 0.0000",
	"Z",
].join(" ");

const CANONICAL_200_BY_36 = [
	"M 15.0000 0",
	"L 185.0000 0",
	"C 189.5000 0.0000 192.0950 0.0000 194.2850 0.5850",
	"C 197.0600 1.3200 198.6800 2.9400 199.4150 5.7150",
	"C 200.0000 7.9050 200.0000 10.5000 200.0000 15.0000",
	"L 200.0000 21.0000",
	"C 200.0000 25.5000 200.0000 28.0950 199.4150 30.2850",
	"C 198.6800 33.0600 197.0600 34.6800 194.2850 35.4150",
	"C 192.0950 36.0000 189.5000 36.0000 185.0000 36.0000",
	"L 15.0000 36.0000",
	"C 10.5000 36.0000 7.9050 36.0000 5.7150 35.4150",
	"C 2.9400 34.6800 1.3200 33.0600 0.5850 30.2850",
	"C 0.0000 28.0950 0.0000 25.5000 0.0000 21.0000",
	"L 0 15.0000",
	"C 0.0000 10.5000 0.0000 7.9050 0.5850 5.7150",
	"C 1.3200 2.9400 2.9400 1.3200 5.7150 0.5850",
	"C 7.9050 0.0000 10.5000 0.0000 15.0000 0.0000",
	"Z",
].join(" ");

function canonicalPath(width: number, height = VEGAKEY_CONTROL_HEIGHT, radius = 15) {
	return vegakeySuperellipsePath({
		exponent: VEGAKEY_SUPERELLIPSE_EXPONENT,
		height,
		radius,
		smoothing: VEGAKEY_SUPERELLIPSE_SMOOTHING,
		width,
	});
}

function pathPoints(path: string): readonly (readonly [number, number])[] {
	const coordinates = [...path.matchAll(/-?\d+(?:\.\d+)?/gu)].map(([value]) => Number(value));
	expect(coordinates.length % 2).toBe(0);

	const points: [number, number][] = [];
	for (let index = 0; index < coordinates.length; index += 2) {
		points.push([coordinates[index]!, coordinates[index + 1]!]);
	}
	return points;
}

describe("Vegakey control surfaces", () => {
	it("derives the canonical radii from the control heights", () => {
		expect(VEGAKEY_CONTROL_HEIGHT).toBe(36);
		expect(VEGAKEY_CONTROL_HEIGHT_SMALL).toBe(28);
		expect(vegakeyControlRadius(VEGAKEY_CONTROL_HEIGHT)).toBe(15);
		expect(vegakeyControlRadius(VEGAKEY_CONTROL_HEIGHT_SMALL)).toBe(12);
	});

	it.each([
		[132, CANONICAL_132_BY_36],
		[200, CANONICAL_200_BY_36],
	] as const)("keeps the exponent-five %ipx control path stable", (width, expected) => {
		const path = canonicalPath(width);

		expect(path).toBe(expected);
		expect(path.match(/\bC\b/gu)).toHaveLength(12);
		expect(path).not.toMatch(/\bA\b/u);
	});

	it("clamps oversized radii to half the shorter side", () => {
		const oversized = canonicalPath(20, 36, 99);
		const clamped = canonicalPath(20, 36, 10);

		expect(oversized).toBe(clamped);
		expect(oversized).toMatch(/^M 10\.0000 0 L 10\.0000 0/u);
	});

	it("draws pills with circular endcaps instead of continuous corners", () => {
		const path = vegakeyPillPath(132, 36);

		expect(path).toContain("M 18.0000 0 L 114.0000 0");
		expect(path.match(/\bA\b/gu)).toHaveLength(4);
		expect(path).not.toMatch(/\bC\b/u);
	});

	it("keeps the canonical square rotationally symmetric", () => {
		const size = 36;
		const pointKeys = new Set(
			pathPoints(canonicalPath(size)).map(([x, y]) => `${x.toFixed(4)},${y.toFixed(4)}`),
		);

		for (const [x, y] of pathPoints(canonicalPath(size))) {
			const rotated = `${(size - y).toFixed(4)},${x.toFixed(4)}`;
			expect(pointKeys.has(rotated), `missing rotated point ${rotated}`).toBe(true);
		}
	});

	it("keeps a control-surface button native and its material decorative during SSR", () => {
		const markup = renderToStaticMarkup(
			createElement(
				VegakeyButton,
				{
					"aria-label": "Create project",
					controlSurface: true,
					controlTone: "action",
				},
				"Create project",
			),
		);

		expect(markup.match(/<button\b/gu)).toHaveLength(1);
		expect(markup).toContain('aria-label="Create project"');
		expect(markup).toContain('data-vegakey-button=""');
		expect(markup).toContain('data-vegakey-button-variant="primary"');
		expect(markup).toContain('data-vegakey-control-host=""');
		expect(markup).toContain('data-vegakey-control-tone="action"');
		expect(markup).toContain('data-vegakey-control-shape="continuous"');
		expect(markup).toContain('aria-hidden="true"');
		expect(markup).toContain('data-vegakey-control-surface=""');
		expect(markup).toContain('data-vegakey-control-material="raised"');
		expect(markup).not.toContain('role="button"');
	});

	it("exposes the canonical primary and secondary button tiers", () => {
		const primary = renderToStaticMarkup(
			createElement(VegakeyButton, { variant: "primary" }, "Download for free"),
		);
		const secondary = renderToStaticMarkup(
			createElement(VegakeyButton, { variant: "secondary" }, "Watch demo"),
		);

		expect(primary).toContain('data-vegakey-button-variant="primary"');
		expect(secondary).toContain('data-vegakey-button-variant="secondary"');
		expect(primary.match(/<button\b/gu)).toHaveLength(1);
		expect(secondary.match(/<button\b/gu)).toHaveLength(1);
	});

	it("lets composed buttons preserve host classes and native styles", () => {
		const markup = renderToStaticMarkup(
			createElement(
				VegakeyButton,
				{
					className: "account-launcher",
					nativeStyle: { backgroundColor: "rgb(17, 17, 20)" },
				},
				"Buy Now",
			),
		);

		expect(markup).toContain("account-launcher");
		expect(markup).toContain("background-color:rgb(17, 17, 20)");
	});

	it("exposes a fill-only flat material for quiet measured selection surfaces", () => {
		const markup = renderToStaticMarkup(createElement(VegakeyControlSurface, { material: "flat" }));

		expect(markup).toContain('data-vegakey-control-material="flat"');
		expect(markup).toContain('data-vegakey-control-tone="surface"');
		expect(markup).toContain('aria-hidden="true"');
	});

	it("exposes an explicit pill geometry for semantic pill controls", () => {
		const markup = renderToStaticMarkup(
			createElement(VegakeyControlSurface, { material: "raised", shape: "pill" }),
		);

		expect(markup).toContain('data-vegakey-control-shape="pill"');
	});

	it("exposes glass as a distinct elevated material", () => {
		const markup = renderToStaticMarkup(
			createElement(VegakeyControlSurface, { material: "glass" }),
		);

		expect(markup).toContain('data-vegakey-control-material="glass"');
		expect(markup).toContain('data-vegakey-control-shape="continuous"');
	});
});
