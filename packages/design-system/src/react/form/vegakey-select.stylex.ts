// Adapted from the local Halfspan design-system source. See HALFSPAN_SOURCE.txt for provenance.
import * as stylex from "@stylexjs/stylex";

export const vegakeySelectMenuStyles = stylex.create({
	positioner: { zIndex: 100 },
	popup: {
		"--vegakey-glass-strong-fill": "color-mix(in srgb, var(--vegakey-menu) 88%, transparent)",
		"--vegakey-glass-solid": "var(--vegakey-menu)",
		"--vegakey-glass-border": "var(--vegakey-menu-border)",
		"--vegakey-glass-sheen": "none",
		borderColor: {
			default: "var(--vegakey-menu-border)",
			"@media (prefers-contrast: more)": "currentColor",
			"@media (forced-colors: active)": "CanvasText",
		},
		borderStyle: "solid",
		borderWidth: "var(--vegakey-border-width, 0.5px)",
		boxShadow: {
			default: "var(--vegakey-shadow-menu)",
			"@media (prefers-contrast: more)": "none",
			"@media (forced-colors: active)": "none",
		},
		"::before": { content: "none" },
		"--vegakey-radius-menu-row":
			"max(0px, calc(var(--vegakey-radius-menu) - var(--vegakey-radius-menu-gap)))",
		display: "flex",
		flexDirection: "column",
		minWidth: "var(--anchor-width)",
		maxWidth: "calc(100vw - 16px)",
		maxHeight: "min(320px, var(--available-height))",
		padding: "var(--vegakey-radius-menu-gap)",
		fontFamily: "var(--vegakey-font-family)",
		overflow: "hidden",
		outlineStyle: "none",
		opacity: 1,
		transform: "translateY(0) scale(1)",
		transformOrigin: "var(--transform-origin)",
		transitionProperty: "opacity, transform",
		transitionDuration: {
			default: "var(--duration-quick)",
			"@media (prefers-reduced-motion: reduce)": "0ms",
		},
		transitionTimingFunction: "var(--ease-smooth-out)",
	},
	transitioning: {
		opacity: 0,
		transform: {
			default: "translateY(-4px) scale(0.98)",
			"@media (prefers-reduced-motion: reduce)": "none",
		},
	},
	instant: { transitionDuration: "0ms" },
	list: {
		display: "grid",
		alignContent: "start",
		gap: "var(--vegakey-space-half)",
		minHeight: 0,
		overflowY: "auto",
		scrollbarWidth: "none",
		"::-webkit-scrollbar": { display: "none", width: 0, height: 0 },
		overscrollBehavior: "contain",
		outlineStyle: "none",
	},
	listMaxHeight: (height: string) => ({ maxHeight: height }),
	item: {
		boxSizing: "border-box",
		display: "grid",
		gridTemplateColumns: "minmax(0, 1fr) 16px",
		alignItems: "center",
		gap: "var(--vegakey-space-1)",
		minHeight: "var(--vegakey-space-5)",
		paddingBlock: "var(--vegakey-space-half)",
		paddingInline: "calc(var(--vegakey-space-1) + var(--vegakey-space-half))",
		borderRadius: "var(--vegakey-radius-menu-row)",
		backgroundColor: "transparent",
		color: { default: "var(--vegakey-text)", "@media (forced-colors: active)": "CanvasText" },
		fontFamily: "inherit",
		fontVariationSettings: "inherit",
		fontSize: "var(--vegakey-font-size-compact)",
		lineHeight: "var(--vegakey-line-height-base)",
		cursor: "pointer",
		outlineStyle: "none",
		userSelect: "none",
		touchAction: "manipulation",
	},
	itemHighlighted: {
		backgroundColor: {
			default: "var(--vegakey-menu-item-hover)",
			"@media (forced-colors: active)": "Highlight",
		},
		color: { default: "var(--vegakey-text)", "@media (forced-colors: active)": "HighlightText" },
	},
	itemSelected: {
		backgroundColor: {
			default: "var(--vegakey-menu-item-selected)",
			"@media (forced-colors: active)": "Highlight",
		},
		color: { default: "var(--vegakey-text)", "@media (forced-colors: active)": "HighlightText" },
	},
	itemDisabled: { cursor: "not-allowed", opacity: 0.45 },
	indicator: { display: "flex", alignItems: "center", justifyContent: "center" },
});

export const vegakeySelectStyles = stylex.create({
	optionContent: {
		display: "flex",
		minWidth: "0px",
		alignItems: "center",
		gap: "0.5rem",
	},
	optionIcon: {
		flexShrink: 0,
	},
	trigger: {
		cornerShape: "superellipse(2.321928)",
		position: "relative",
		// Halfspan's host styles contain the decorative surface's negative z-index.
		isolation: "isolate",
		display: "flex",
		height: "var(--vegakey-interactive-height, 48px)",
		width: "100%",
		minWidth: "0px",
		cursor: {
			default: "pointer",
			":is([data-disabled])": "not-allowed",
		},
		appearance: "none",
		alignItems: "center",
		justifyContent: "space-between",
		gap: "0.5rem",
		borderRadius: "var(--vegakey-field-radius, var(--vegakey-radius-sm, 12px))",
		borderStyle: "none",
		borderWidth: 0,
		backgroundColor: "transparent",
		paddingInline: "var(--vegakey-field-padding-inline, 16px)",
		textAlign: "start",
		fontFamily: "inherit",
		fontVariationSettings: "inherit",
		fontSize: "var(--vegakey-field-font-size, 16px)",
		lineHeight: "20px",
		color: "var(--vegakey-text, var(--vegakey-neutral-1000))",
		outline: "none",
		"--vegakey-control-recessed-stroke":
			"var(--vegakey-field-border, var(--vegakey-mesh-line-strong, var(--vegakey-neutral-400)))",
		outlineWidth: {
			":focus-visible": 0,
			"@media (forced-colors: active)": {
				":focus-visible": "2px",
			},
		},
		outlineOffset: {
			":focus-visible": 0,
			"@media (forced-colors: active)": {
				":focus-visible": "2px",
			},
		},
		outlineColor: {
			":focus-visible": "transparent",
			"@media (forced-colors: active)": {
				":focus-visible": "Highlight",
			},
		},
		outlineStyle: {
			":focus-visible": "none",
			"@media (forced-colors: active)": {
				":focus-visible": "solid",
			},
		},
		opacity: {
			":is([data-disabled])": "45%",
		},
	},
	triggerCompact: {
		height: "2.25rem",
		paddingInline: "0.75rem",
		fontSize: "14px",
	},
	triggerIcon: {
		display: "flex",
		flexShrink: 0,
		transform: {
			default: "rotate(0deg)",
			":is([data-popup-open])": "rotate(180deg)",
		},
		alignItems: "center",
		justifyContent: "center",
		color: "var(--vegakey-muted, var(--vegakey-neutral-600))",
		transitionProperty: "transform",
		transitionDuration: {
			default: "var(--duration-quick, 150ms)",
			"@media (prefers-reduced-motion: reduce)": "0ms",
		},
	},
	value: {
		display: "block",
		minWidth: "0px",
		overflow: "hidden",
		textOverflow: "ellipsis",
		whiteSpace: "nowrap",
	},
	valueLabel: {
		minWidth: "0px",
		overflow: "hidden",
		textOverflow: "ellipsis",
		whiteSpace: "nowrap",
	},
});
