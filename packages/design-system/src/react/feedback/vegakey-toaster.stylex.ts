import * as stylex from "@stylexjs/stylex";

const reducedMotion = "@media (prefers-reduced-motion: reduce)";
const hover = "@media (hover: hover) and (pointer: fine)";
const entering = ":is([data-mounted='false'][data-y-position='bottom'])";
const leaving =
	":is([data-sonner-toast][data-removed='true'][data-front='true'][data-swipe-out='false'])";
const closeControl =
	":is([data-sonner-toaster][data-sonner-theme] [data-sonner-toast][data-styled='false'] [data-close-button])";

export const vegakeyToasterStyles = stylex.create({
	toaster: {
		":is([data-sonner-toaster][data-sonner-theme])": {
			"--border-radius": "var(--vegakey-radius-pill)",
			"--normal-bg": "var(--vegakey-glass-solid)",
			"--normal-border": "var(--vegakey-glass-border)",
			"--normal-text": "var(--vegakey-text)",
			fontFamily: "var(--vegakey-font-family)",
		},
		transitionDuration: { default: "var(--duration-quick)", [reducedMotion]: "0ms" },
		transitionTimingFunction: "var(--ease-smooth-out)",
	},
	toast: {
		// Sonner stretches ::before as a gesture buffer during dismissal.
		// Keep the glass border and shadow without painting a second rim on that buffer.
		"--vegakey-glass-rim": "none",
		"--y": {
			default: null,
			[entering]: "translateY(var(--distance-small))",
			[leaving]: "translateY(var(--distance-small))",
		},
		"--vegakey-focus-base-shadow": {
			default: "var(--vegakey-glass-shadow)",
			"@media (prefers-contrast: more)": "none",
			"@media (forced-colors: active)": "none",
		},
		alignItems: "center",
		borderRadius: "var(--vegakey-radius-pill)",
		display: "flex",
		fontSize: "var(--vegakey-font-size-compact)",
		gap: 12,
		lineHeight: "var(--vegakey-line-height-base)",
		minHeight: 50,
		padding: "12px 52px 12px 16px",
		position: "absolute",
		transitionDuration: {
			default: "var(--duration-fast), var(--duration-quick)",
			[leaving]: {
				default: "var(--duration-quick), var(--duration-micro)",
				[reducedMotion]: "0ms",
			},
			[reducedMotion]: "0ms",
		},
		transitionProperty: "transform, opacity",
		transitionTimingFunction: {
			default: "var(--ease-smooth-out), var(--ease-out)",
			[leaving]: "var(--ease-in-out), var(--ease-in-out)",
		},
		width: {
			default: "var(--width)",
			"@media (max-width: 600px)":
				"calc(100% - var(--mobile-offset-left) - var(--mobile-offset-right))",
		},
		outline: { default: null, ":focus-visible": "none" },
	},
	closeButton: {
		"--vegakey-focus-base-shadow": "none",
		alignItems: "center",
		appearance: "none",
		backgroundColor: {
			default: "transparent",
			[closeControl]: {
				default: "transparent",
				[hover]: { default: "transparent", ":hover": "var(--vegakey-interaction-overlay)" },
			},
		},
		borderRadius: "var(--vegakey-radius-pill)",
		borderStyle: "none",
		color: {
			default: "var(--vegakey-muted)",
			[closeControl]: {
				default: "var(--vegakey-muted)",
				":focus-visible": "var(--vegakey-text)",
				[hover]: {
					default: "var(--vegakey-muted)",
					":hover": "var(--vegakey-text)",
					":focus-visible": "var(--vegakey-text)",
				},
			},
		},
		cursor: "pointer",
		display: "flex",
		height: 40,
		justifyContent: "center",
		padding: 0,
		position: "absolute",
		right: 4,
		top: "50%",
		marginTop: -20,
		transitionDuration: { default: "var(--duration-quick)", [reducedMotion]: "0ms" },
		transitionProperty: "background-color, color, transform",
		transitionTimingFunction: "var(--ease-smooth-out)",
		width: 40,
		transform: {
			default: null,
			":active": { default: "scale(var(--scale-large))", [reducedMotion]: "none" },
			[reducedMotion]: "none",
		},
		outline: { default: null, ":focus-visible": "none" },
	},
	icon: {
		alignItems: "center",
		color: "var(--vegakey-muted)",
		display: "flex",
		flex: "0 0 24px",
		height: 24,
		justifyContent: "center",
		marginBlockStart: 0,
		position: "relative",
		width: 24,
	},
	content: { display: "flex", flex: "1 1 auto", flexDirection: "column", gap: 2, minWidth: 0 },
	title: {
		color: "var(--vegakey-text)",
		fontWeight: "var(--vegakey-font-weight-medium)",
		lineHeight: "var(--vegakey-line-height-base)",
	},
	description: {
		color: "var(--vegakey-muted)",
		fontSize: 13,
		fontWeight: "var(--vegakey-font-weight-regular)",
		lineHeight: "16px",
	},
	actionButton: {
		"--vegakey-focus-base-shadow": "none",
		alignItems: "center",
		appearance: "none",
		backgroundColor: "var(--vegakey-text)",
		borderRadius: "var(--vegakey-radius-pill)",
		borderStyle: "none",
		color: "var(--vegakey-menu)",
		cursor: "pointer",
		display: "inline-flex",
		fontFamily: "var(--vegakey-font-family)",
		fontSize: 13,
		fontWeight: "var(--vegakey-font-weight-medium)",
		justifyContent: "center",
		lineHeight: "16px",
		minHeight: 40,
		paddingInline: 12,
		transitionDuration: { default: "var(--duration-quick)", [reducedMotion]: "0ms" },
		transitionProperty: "opacity, transform",
		transitionTimingFunction: "var(--ease-smooth-out)",
		transform: {
			default: null,
			":active": { default: "scale(var(--scale-large))", [reducedMotion]: "none" },
			[reducedMotion]: "none",
		},
		outline: { default: null, ":focus-visible": "none" },
		opacity: { default: null, [hover]: { default: null, ":hover": 0.84 } },
	},
	cancelButton: {
		backgroundColor: "var(--vegakey-control-subdued-fill)",
		color: "var(--vegakey-text)",
	},
	successIcon: { color: "var(--vegakey-accent-mint)" },
	warningIcon: { color: "var(--vegakey-accent-sand)" },
	errorIcon: { color: "var(--vegakey-accent-rose)" },
});
