// Adapted from the local Halfspan design-system source. See HALFSPAN_SOURCE.txt for provenance.
import * as stylex from "@stylexjs/stylex";

export const actionCardStyles = stylex.create({
	base: {
		position: "relative",
		isolation: "isolate",
		transform: "translateY(0) scale(1)",
		"@media (hover: hover) and (pointer: fine)": {
			":active": {
				transform: "translateY(0) scale(0.98)",
				filter: "brightness(1.02)",
			},
			":hover": {
				transform: "translateY(-2px) scale(1)",
			},
		},
		"@media (prefers-reduced-motion: reduce)": {
			":active": {
				transform: "none",
			},
			":hover": {
				transform: "none",
			},
			transitionDuration: "0ms",
		},
		cursor: "pointer",
		overflow: "visible",
		borderRadius: "var(--vegakey-radius-lg, 0px)",
		backgroundColor: "transparent",
		color: "var(--vegakey-text, var(--vegakey-neutral-1000, #111114))",
		boxShadow: "none",
		":focus-visible": {
			boxShadow: "inset 0 0 0 2px currentColor",
			outline: "none",
			outlineOffset: 0,
		},
		outline: "none",
		"@media (forced-colors: active)": {
			":focus-visible": {
				outline: "2px solid ButtonText",
				outlineOffset: "2px",
			},
		},
		transitionProperty: "filter, transform",
		transitionDuration: "150ms",
		transitionTimingFunction: "var(--ease-smooth-out, cubic-bezier(0.16, 1, 0.3, 1))",
		willChange: "transform",
		"--vegakey-focus-ring": "inset 0 0 0 2px currentColor",
		borderWidth: 0,
		borderStyle: "none",
		textDecoration: "none",
	},
});
