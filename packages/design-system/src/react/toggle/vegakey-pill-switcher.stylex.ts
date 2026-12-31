// Adapted from the local Halfspan design-system source. See HALFSPAN_SOURCE.txt for provenance.
import * as stylex from "@stylexjs/stylex";

export const pillSwitcherStyles = stylex.create({
	root: {
		position: "relative",
		isolation: "isolate",
		display: "inline-flex",
		height: "2.5rem",
		width: "max-content",
		alignItems: "center",
		borderRadius: "var(--vegakey-radius-pill)",
		padding: "0.25rem",
		boxShadow: "inset 0 0 0 1px var(--vegakey-menu-border)",
		borderWidth: 0,
		borderStyle: "none",
	},
	option: {
		flexShrink: 0,
		paddingBlock: 0,
		position: "relative",
		isolation: "isolate",
		zIndex: 1,
		height: "2rem",
		transform: "scale(1)",
		":active": {
			transform: "scale(0.97)",
		},
		cursor: "pointer",
		appearance: "none",
		borderRadius: "var(--vegakey-radius-pill)",
		backgroundColor: "transparent",
		paddingInline: "1rem",
		fontFamily: "inherit",
		fontSize: "14px",
		lineHeight: "20px",
		fontWeight: 500,
		whiteSpace: "nowrap",
		color: "var(--vegakey-muted)",
		"@media (hover: hover) and (pointer: fine)": {
			":hover": {
				color: "var(--vegakey-text)",
			},
		},
		transitionProperty: "color, transform",
		transitionDuration: "120ms",
		"@media (prefers-reduced-motion: reduce)": {
			transitionDuration: "0ms",
		},
		transitionTimingFunction: "var(--ease-smooth-out)",
		borderWidth: 0,
		borderStyle: "none",
		":focus-visible": {
			boxShadow: "inset 0 0 0 2px var(--vegakey-text)",
			outline: "none",
		},
	},
	active: {
		color: "var(--vegakey-selected-text)",
		"@media (hover: hover) and (pointer: fine)": {
			":hover": { color: "var(--vegakey-selected-text)" },
		},
	},
	disabled: {
		transform: "none",
		":active": {
			transform: "none",
		},
		cursor: "not-allowed",
		color: "var(--vegakey-muted)",
		"@media (hover: hover) and (pointer: fine)": {
			":hover": {
				color: "var(--vegakey-muted)",
			},
		},
		opacity: 0.5,
	},
	selection: {
		pointerEvents: "none",
		position: "absolute",
		insetInlineStart: 0,
		insetBlockStart: "4px",
		height: "2rem",
		transform: "translate3d(0, 0, 0)",
		borderRadius: "var(--vegakey-radius-pill)",
		backgroundColor: "var(--vegakey-selected-bg)",
		opacity: 0,
		transitionProperty: "transform",
		transitionDuration: "0ms",
		":is([data-animate])": {
			transitionDuration: "180ms",
			"@media (prefers-reduced-motion: reduce)": { transitionDuration: "0ms" },
		},
		"@media (prefers-reduced-motion: reduce)": {
			transitionDuration: "0ms",
		},
		transitionTimingFunction: "var(--ease-smooth-out)",
		willChange: "transform",
	},
});
