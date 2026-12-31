import * as stylex from "@stylexjs/stylex";

const compact = "@media (max-width: 560px)";

export const vegakeyLandingStyles = stylex.create({
	main: {
		backgroundColor: "var(--vegakey-neutral-1000, #111114)",
		boxSizing: "border-box",
		color: "var(--vegakey-neutral-0, #f8fafa)",
		fontFamily: "var(--vegakey-font-family, Allo, sans-serif)",
		minHeight: "100svh",
		paddingBlock: {
			default: "var(--vegakey-space-10, 80px)",
			[compact]: "var(--vegakey-space-6, 48px)",
		},
		paddingInline: "var(--vegakey-space-3, 24px)",
	},
	statement: {
		marginInline: "auto",
		maxWidth: "35rem",
	},
	text: {
		fontSize: 16,
		fontWeight: "var(--vegakey-font-weight-medium, 500)",
		letterSpacing: "-0.01em",
		lineHeight: "24px",
		margin: 0,
	},
	name: {
		alignItems: "center",
		display: "flex",
		gap: "var(--vegakey-space-2, 16px)",
		marginBottom: "var(--vegakey-space-4, 32px)",
	},
	mark: { flexShrink: 0, height: 32, width: 32 },
	heading: { marginBottom: "var(--vegakey-space-3, 24px)" },
	copy: { display: "grid", gap: "var(--vegakey-space-2, 16px)" },
	navigation: {
		display: "flex",
		flexWrap: "wrap",
		gap: "var(--vegakey-space-2, 16px)",
		marginTop: "var(--vegakey-space-4, 32px)",
	},
	link: {
		color: "inherit",
		fontSize: 16,
		fontWeight: "var(--vegakey-font-weight-medium, 500)",
		lineHeight: "24px",
		textDecorationColor: "color-mix(in srgb, currentColor 48%, transparent)",
		textDecorationThickness: "1px",
		textUnderlineOffset: "3px",
		":hover": { color: "var(--vegakey-neutral-0, #f8fafa)", textDecorationColor: "currentColor" },
		":focus-visible": {
			outline: "2px solid currentColor",
			outlineOffset: "var(--vegakey-space-half, 4px)",
		},
	},
});
