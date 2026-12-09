import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
	AgentBotIcon,
	ChatGPTIcon,
	ClaudeIcon,
	CodexIcon,
	CopilotIcon,
	CursorIcon,
	OpenCodeIcon,
	PiIcon,
	VercelIcon,
} from "../src/icons";

describe("agent setup icons", () => {
	it("uses Halfspan's dashboard agent geometry with Vegakey accessibility defaults", () => {
		const markup = renderToStaticMarkup(<AgentBotIcon />);
		expect(markup).toContain('data-vegakey-icon="agent-bot"');
		expect(markup).toContain('viewBox="0 0 24 24"');
		expect(markup).toContain('d="M12 7V3"');
		expect(markup).toContain('d="M4 13.25C4 11.19');
		expect(markup).toContain('cx="12" cy="3.75" r="1.75"');
		expect(markup).toContain('aria-hidden="true"');
		expect(markup).toContain('focusable="false"');
		expect(markup).toContain('width="24"');
		expect(markup).not.toContain("data-halfspan");
	});

	it("supports named icons and explicit decorative use", () => {
		const named = renderToStaticMarkup(<AgentBotIcon size={16} title="Agents" />);
		expect(named).toContain('aria-label="Agents"');
		expect(named).toContain('aria-hidden="false"');
		expect(named).toContain('role="img"');
		expect(named).toContain('width="16"');
		const hidden = renderToStaticMarkup(<AgentBotIcon aria-hidden="true" title="Agents" />);
		expect(hidden).toContain('aria-hidden="true"');
		expect(hidden).not.toContain('role="img"');
	});

	it("uses the named Central provider glyphs and Halfspan's Vercel mark", () => {
		for (const [Icon, glyph] of [
			[ClaudeIcon, "IconClaudeai"],
			[CodexIcon, "IconOpenaiCodex"],
			[CopilotIcon, "IconCopilot"],
			[CursorIcon, "IconCursor"],
			[OpenCodeIcon, "IconOpencode"],
			[PiIcon, "IconAgenticCoding"],
			[ChatGPTIcon, "IconOpenai"],
		] as const) {
			const markup = renderToStaticMarkup(<Icon size={16} />);
			expect(markup).toContain(`data-central-icon="${glyph}"`);
			expect(markup).toContain('aria-hidden="true"');
		}
		expect(renderToStaticMarkup(<VercelIcon />)).toContain('d="M12 3L24 24H0Z"');
	});
});
