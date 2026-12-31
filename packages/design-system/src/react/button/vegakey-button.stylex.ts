// Adapted from the local Halfspan design-system source. See HALFSPAN_SOURCE.txt for provenance.
import * as stylex from "@stylexjs/stylex";

export const buttonStyles = stylex.create({
	link: {
		width: "fit-content",
		":focus-visible": {
			outline: "none",
		},
	},
	base: {
		display: "inline-flex",
		height: "var(--vegakey-interactive-height, 40px)",
		transform: "none",
		":active:not(:disabled)": {
			transform: "scale(var(--scale-small, 0.98))",
		},
		":disabled": {
			transform: "none",
			cursor: "not-allowed",
		},
		cursor: "pointer",
		alignItems: "center",
		justifyContent: "center",
		gap: "var(--vegakey-space-1)",
		borderRadius: "var(--vegakey-interactive-radius, var(--vegakey-radius-lg, 16px))",
		cornerShape: "superellipse(2.321928)",
		borderStyle: "solid",
		borderWidth: 0,
		paddingInline: "var(--vegakey-interactive-padding-x, var(--vegakey-space-2))",
		fontFamily: "inherit",
		fontVariationSettings: "inherit",
		fontSize: "var(--vegakey-button-font-size, var(--vegakey-font-size-base, 14px))",
		lineHeight: "var(--vegakey-line-height-base, 20px)",
		fontWeight: "var(--vegakey-font-weight-medium, 500)",
		outline: "none",
		":focus-visible": {
			outline: "none",
		},
		"@media (forced-colors: active)": {
			":focus-visible": {
				outline: "2px solid ButtonText",
				outlineOffset: "2px",
			},
		},
		outlineOffset: 0,
		transitionProperty: "background-color, box-shadow, color, transform",
		transitionDuration: "var(--duration-quick)",
		":hover:not(:disabled)": {
			transitionDuration: "0ms",
		},
		"@media (prefers-reduced-motion: reduce)": {
			transitionDuration: "0s",
		},
		transitionTimingFunction: "var(--ease-smooth-out)",
		"--vegakey-focus-base-shadow": "none",
		textDecoration: "none",
	},
	pill: {
		borderRadius: "var(--vegakey-radius-pill, 0px)",
		cornerShape: "round",
	},
	controlSurface: {
		position: "relative",
		isolation: "isolate",
		backgroundColor: "transparent",
		backgroundImage: "none",
		boxShadow: "none",
		outline: "none",
		":focus-visible": {
			outline: "none",
		},
		outlineOffset: 0,
		"--vegakey-focus-base-shadow": "none",
	},
	forcedColors: {
		"@media (forced-colors: active)": {
			borderStyle: "solid",
			borderWidth: "1px",
			borderColor: "ButtonText",
			backgroundImage: "none",
			boxShadow: "none",
			"--vegakey-focus-base-shadow": "none",
		},
	},
	fullWidth: {
		width: "100%",
	},
	primary: {
		width: "100%",
		backgroundColor: "var(--vegakey-action-background, var(--vegakey-neutral-1000))",
		":active:not(:disabled)": {
			backgroundColor:
				"var(--vegakey-action-background-pressed, color-mix(in srgb, var(--vegakey-action-background, var(--vegakey-neutral-1000)) 88%, black))",
		},
		":disabled": {
			backgroundColor:
				"var(--vegakey-action-background-disabled, color-mix(in srgb, var(--vegakey-action-background, var(--vegakey-neutral-1000)) 76%, var(--vegakey-bg, var(--vegakey-neutral-0))))",
			color:
				"var(--vegakey-action-text-disabled, color-mix(in srgb, var(--vegakey-action-text, var(--vegakey-neutral-0)) 48%, var(--vegakey-action-background, var(--vegakey-neutral-1000))))",
			boxShadow: "inset 0 0 0 1px rgb(0 0 0 / 32%)",
		},
		":hover:not(:disabled)": {
			backgroundColor: "var(--vegakey-action-background-hover, var(--vegakey-neutral-800))",
		},
		":hover:active:not(:disabled)": {
			backgroundColor: "var(--vegakey-action-background-hover, var(--vegakey-neutral-800))",
		},
		backgroundImage:
			"var(--vegakey-button-primary-overlay, linear-gradient(180deg, rgb(255 255 255 / 14%) 0%, transparent 46%, rgb(0 0 0 / 10%) 100%))",
		color: "var(--vegakey-action-text, var(--vegakey-neutral-0))",
		boxShadow:
			"var(--vegakey-button-primary-edge, inset 0 1px 0 rgb(255 255 255 / 18%), inset 0 0 0 1px rgb(0 0 0 / 72%))",
		"--vegakey-focus-base-shadow":
			"var(--vegakey-button-primary-edge, inset 0 1px 0 rgb(255 255 255 / 18%), inset 0 0 0 1px rgb(0 0 0 / 72%))",
	},
	neutral: {
		width: "100%",
		backgroundColor: "var(--vegakey-neutral-1000)",
		":active:not(:disabled)": {
			backgroundColor: "color-mix(in srgb, var(--vegakey-neutral-1000) 88%, black)",
		},
		":disabled": {
			backgroundColor:
				"color-mix(in srgb, var(--vegakey-neutral-1000) 76%, var(--vegakey-bg, var(--vegakey-neutral-0)))",
			color: "var(--vegakey-neutral-400)",
			boxShadow: "inset 0 0 0 1px rgb(0 0 0 / 32%)",
		},
		":hover:not(:disabled)": {
			backgroundColor: "var(--vegakey-neutral-800)",
		},
		":hover:active:not(:disabled)": { backgroundColor: "var(--vegakey-neutral-800)" },
		backgroundImage:
			"var(--vegakey-button-primary-overlay, linear-gradient(180deg, rgb(255 255 255 / 14%) 0%, transparent 46%, rgb(0 0 0 / 10%) 100%))",
		color: "var(--vegakey-neutral-0)",
		boxShadow:
			"var(--vegakey-button-primary-edge, inset 0 1px 0 rgb(255 255 255 / 18%), inset 0 0 0 1px rgb(0 0 0 / 72%))",
		"--vegakey-focus-base-shadow":
			"var(--vegakey-button-primary-edge, inset 0 1px 0 rgb(255 255 255 / 18%), inset 0 0 0 1px rgb(0 0 0 / 72%))",
	},
	muted: {
		width: "100%",
		backgroundColor: "var(--vegakey-gray-100, var(--vegakey-neutral-200))",
		":active:not(:disabled)": {
			backgroundColor: "var(--vegakey-gray-200, var(--vegakey-neutral-400))",
		},
		":disabled": {
			backgroundColor: "var(--vegakey-gray-100, var(--vegakey-neutral-200))",
			color: "var(--vegakey-gray-700, var(--vegakey-neutral-400))",
		},
		":hover:not(:disabled)": {
			backgroundColor: "var(--vegakey-gray-200, var(--vegakey-neutral-400))",
		},
		":hover:active:not(:disabled)": {
			backgroundColor: "var(--vegakey-gray-200, var(--vegakey-neutral-400))",
		},
		color: "var(--vegakey-gray-1000, var(--vegakey-neutral-1000))",
		boxShadow:
			"var(--vegakey-button-secondary-edge, inset 0 0 0 1px color-mix(in srgb, var(--vegakey-text, var(--vegakey-neutral-1000)) 18%, transparent))",
		"--vegakey-focus-base-shadow":
			"var(--vegakey-button-secondary-edge, inset 0 0 0 1px color-mix(in srgb, var(--vegakey-text, var(--vegakey-neutral-1000)) 18%, transparent))",
	},
	secondary: {
		backgroundColor: "var(--vegakey-secondary-background, var(--vegakey-neutral-0))",
		":active:not(:disabled)": {
			backgroundColor:
				"var(--vegakey-secondary-background-pressed, color-mix(in srgb, var(--vegakey-secondary-background-hover, var(--vegakey-neutral-200)) 88%, var(--vegakey-text, var(--vegakey-neutral-1000))))",
		},
		":disabled": {
			backgroundColor:
				"var(--vegakey-secondary-background-disabled, var(--vegakey-secondary-background, var(--vegakey-neutral-0)))",
			color: "var(--vegakey-gray-700, var(--vegakey-neutral-400))",
			boxShadow: "inset 0 0 0 1px rgb(10 10 10 / 10%)",
		},
		":hover:not(:disabled)": {
			backgroundColor: "var(--vegakey-secondary-background-hover, var(--vegakey-neutral-200))",
		},
		":hover:active:not(:disabled)": {
			backgroundColor: "var(--vegakey-secondary-background-hover, var(--vegakey-neutral-200))",
		},
		color: "var(--vegakey-text, var(--vegakey-neutral-1000))",
		boxShadow:
			"var(--vegakey-button-secondary-edge, inset 0 0 0 1px color-mix(in srgb, var(--vegakey-text, var(--vegakey-neutral-1000)) 18%, transparent))",
		"--vegakey-control-raised-inset": "none",
		"--vegakey-focus-base-shadow":
			"var(--vegakey-button-secondary-edge, inset 0 0 0 1px color-mix(in srgb, var(--vegakey-text, var(--vegakey-neutral-1000)) 18%, transparent))",
	},
	quiet: {
		backgroundColor: "transparent",
		":hover": {
			backgroundColor:
				"var(--vegakey-control-surface-hover, var(--vegakey-interaction-overlay, rgb(10 10 10 / 5%)))",
		},
		color: "var(--vegakey-gray-1000, var(--vegakey-neutral-1000))",
		boxShadow: "none",
		"--vegakey-focus-base-shadow": "none",
	},
	text: {
		gap: "var(--vegakey-space-half)",
		backgroundColor: "transparent",
		":hover": {
			backgroundColor:
				"var(--vegakey-control-surface-hover, var(--vegakey-interaction-overlay, rgb(10 10 10 / 5%)))",
			color: "var(--vegakey-gray-1000, var(--vegakey-neutral-1000))",
		},
		fontWeight: "var(--vegakey-font-weight-medium, 500)",
		color: "var(--vegakey-gray-900, var(--vegakey-neutral-600))",
		boxShadow: "none",
		"--vegakey-focus-base-shadow": "none",
	},
});
