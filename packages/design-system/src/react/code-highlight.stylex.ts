import * as stylex from "@stylexjs/stylex";

// Halfspan dashboard HighlightedCode.tsx supplies these theme-relative color mixes.
export const codeTokenStyles = stylex.create({
	comment: { color: "var(--vegakey-muted)" },
	function: { color: "var(--vegakey-text)" },
	keyword: {
		color: "color-mix(in srgb, var(--vegakey-accent-sky) 60%, var(--vegakey-text))",
	},
	literal: {
		color: "color-mix(in srgb, var(--vegakey-accent-sky) 60%, var(--vegakey-text))",
	},
	number: {
		color: "color-mix(in srgb, var(--vegakey-accent-sand) 35%, var(--vegakey-text))",
	},
	property: {
		color: "color-mix(in srgb, var(--vegakey-accent-sky) 40%, var(--vegakey-text))",
	},
	punctuation: { color: "var(--vegakey-muted)" },
	string: {
		color: "color-mix(in srgb, var(--vegakey-accent-sand) 35%, var(--vegakey-text))",
	},
});
