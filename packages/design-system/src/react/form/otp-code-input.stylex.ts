// Adapted from the local Halfspan design-system source. See HALFSPAN_SOURCE.txt for provenance.
import * as stylex from "@stylexjs/stylex";

const digitEnter = stylex.keyframes({
	from: {
		filter: "blur(var(--blur-small, 2px))",
		opacity: 0,
		transform: "translateY(var(--distance-micro, 4px))",
	},
	to: { filter: "blur(0)", opacity: 1, transform: "translateY(0)" },
});

export const otpCodeInputStyles = stylex.create({
	surfaceInvalid: {
		"--vegakey-control-recessed-stroke":
			"var(--vegakey-error-border, var(--vegakey-red-800, #dc2626))",
	},
	root: {
		display: "grid",
		width: "100%",
		marginInline: "auto",
		minWidth: 0,
		gap: "var(--vegakey-space-1, 8px)",
	},
	layout: (columns: string, maxWidth: string) => ({
		gridTemplateColumns: columns,
		maxWidth,
	}),
	separator: {
		alignSelf: "center",
		textAlign: "center",
		color: "var(--vegakey-text-muted, var(--vegakey-neutral-700, #70737c))",
	},
	cell: {
		cornerShape: "superellipse(2.321928)",
		position: "relative",
		display: "grid",
		aspectRatio: "1",
		height: "auto",
		width: "100%",
		minWidth: 0,
		alignItems: "center",
		justifyItems: "center",
		borderRadius: "var(--vegakey-radius-lg, 16px)",
		backgroundColor:
			"var(--vegakey-control-recessed-fill, var(--vegakey-surface, var(--vegakey-control-subdued-fill, #f1f2f3)))",
		boxShadow: "none",
		"--vegakey-control-recessed-stroke": "transparent",
		"--vegakey-control-recessed-shadow": "none",
		":focus-within": {
			"--vegakey-control-recessed-fill":
				"color-mix(in srgb, var(--vegakey-text, var(--vegakey-neutral-1000, #111114)) 12%, var(--vegakey-surface, var(--vegakey-control-subdued-fill, #f1f2f3)))",
		},
	},
	cellInvalid: {
		boxShadow: "0 0 0 1px var(--vegakey-error-border, var(--vegakey-red-800, #dc2626))",
	},
	cellMeasured: {
		isolation: "isolate",
		backgroundColor: "transparent",
	},
	input: {
		fontVariationSettings: "inherit",
		borderRadius: "inherit",
		cornerShape: "inherit",
		position: "absolute",
		inset: "0px",
		height: "100%",
		width: "100%",
		borderStyle: "solid",
		borderWidth: 0,
		backgroundColor: "transparent",
		textAlign: "center",
		color: "transparent",
		caretColor:
			"var(--vegakey-focus-color, var(--vegakey-text, var(--vegakey-neutral-1000, #111114)))",
		outline: "none",
		":focus-visible": {
			"@media (forced-colors: active)": {
				outline: "2px solid Highlight",
				outlineOffset: -2,
			},
		},
	},
	digit: {
		pointerEvents: "none",
		fontSize: "20px",
		fontWeight: 650,
		color: "var(--vegakey-text, var(--vegakey-neutral-1000))",
		fontVariantNumeric: "tabular-nums",
		animationDuration: "var(--duration-quick, 150ms)",
		"@media (prefers-reduced-motion: reduce)": {
			animationDuration: "0ms",
			animationName: "none",
		},
		animationFillMode: "both",
		animationName: digitEnter,
		animationTimingFunction: "var(--ease-smooth-out, cubic-bezier(0.22, 1, 0.36, 1))",
	},
	digitControlSurface: {
		fontSize: "var(--vegakey-font-size-base, 16px)",
		fontWeight: 500,
	},
});
