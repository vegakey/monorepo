import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
	CENTRAL_ICON_NAMES,
	CENTRAL_ICONS,
	CheckIcon,
	MailIcon,
	MessageCircleIcon,
	SidebarIcon,
} from "../src/icons";

describe("Central Icons adapter", () => {
	it("uses the requested large-corner, line, 2px Central Icons variant", () => {
		const markup = renderToStaticMarkup(<CheckIcon />);

		expect(markup).toContain('data-central-icon="IconCheckmark1"');
		expect(markup).toContain('data-vegakey-icon="check"');
		expect(markup).toContain('viewBox="0 0 24 24"');
		expect(markup).toContain('height="24"');
		expect(markup).toContain('width="24"');
		expect(markup).toContain('aria-hidden="true"');
		expect(markup).toContain('focusable="false"');
		expect(markup).toContain("central-icon");
		expect(markup).toContain("vegakey-icon");
		expect(markup).toContain('stroke="currentColor"');
		expect(markup).not.toContain("<mask");
	});

	it("maps the compatibility title prop to an accessible name", () => {
		const markup = renderToStaticMarkup(<MailIcon size={32} title="Email delivery" />);

		expect(markup).toContain('role="img"');
		expect(markup).toContain('aria-label="Email delivery"');
		expect(markup).toContain('aria-hidden="false"');
		expect(markup).toContain('height="32"');
		expect(markup).toContain('width="32"');
	});

	it("allows masked Central Icon geometry when a renderer explicitly requests it", () => {
		const markup = renderToStaticMarkup(<CheckIcon mode="masked" />);

		expect(markup).toContain("round-outlined-radius-3-stroke-2-IconCheckmark1");
		expect(markup).toContain("<mask");
	});

	it("uses the circular rounded bubble for chat surfaces", () => {
		const markup = renderToStaticMarkup(<MessageCircleIcon />);

		expect(markup).toContain('data-central-icon="IconBubble3"');
		expect(markup).toContain('stroke-linecap="round"');
		expect(markup).toContain('stroke-linejoin="round"');
	});

	it("retains Vegakey's workspace-pane glyph for the dashboard sidebar toggle", () => {
		const markup = renderToStaticMarkup(<SidebarIcon />);

		expect(markup).toContain('data-vegakey-icon="sidebar"');
		expect(markup).not.toContain("data-central-icon");
		expect(markup).toContain('<rect height="17.5" rx="5.25" width="18.5" x="2.75" y="3.25">');
		expect(markup).toContain('d="M8.75 3.5v17" data-vegakey-sidebar-divider=""');
		expect(markup).toContain('stroke-width="2"');
	});

	it("publishes the complete semantic catalog through Central Icons", () => {
		expect(CENTRAL_ICON_NAMES).toEqual([...CENTRAL_ICON_NAMES].toSorted());
		expect(new Set(CENTRAL_ICON_NAMES).size).toBe(CENTRAL_ICON_NAMES.length);
		expect(Object.keys(CENTRAL_ICONS)).toEqual(expect.arrayContaining([...CENTRAL_ICON_NAMES]));
		expect(Object.keys(CENTRAL_ICONS)).toHaveLength(CENTRAL_ICON_NAMES.length);

		for (const name of CENTRAL_ICON_NAMES) {
			const Icon = CENTRAL_ICONS[name];
			const markup = renderToStaticMarkup(<Icon />);
			expect(markup).toContain(`data-vegakey-icon="${name}"`);
			if (name === "sidebar" || name === "grants" || name === "wallets") {
				expect(markup).not.toContain("data-central-icon=");
			} else {
				expect(markup).toContain("data-central-icon=");
			}
			expect(markup).toContain('viewBox="0 0 24 24"');
			expect(markup).not.toContain("<image");
		}
	});
});
