import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { VegakeyActionCard } from "../src/react";

describe("VegakeyActionCard", () => {
	it("keeps anchor semantics and mounts the measured raised surface", () => {
		const markup = renderToStaticMarkup(
			createElement(
				VegakeyActionCard,
				{
					controlTone: "action",
					href: "/chat",
				},
				"Start a new chat",
			),
		);

		expect(markup).toContain('data-vegakey-action-card=""');
		expect(markup).toContain('data-vegakey-control-host=""');
		expect(markup).toContain('data-vegakey-control-material="raised"');
		expect(markup).toContain('data-vegakey-control-tone="action"');
		expect(markup).toContain('href="/chat"');
	});
});
