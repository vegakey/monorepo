import * as stylex from "@stylexjs/stylex";
import { tokens } from "../../tokens.stylex";

export const vegakeyPopoverStyles = stylex.create({
	positioner: {
		zIndex: 100,
		minWidth: 0,
		maxHeight: "var(--available-height)",
	},
	popup: {
		boxSizing: "border-box",
		minWidth: 0,
		width: "var(--anchor-width)",
		maxWidth: "min(var(--available-width), calc(100vw - 32px))",
		maxHeight: "var(--available-height)",
		overflowY: "auto",
		overscrollBehavior: "contain",
		backgroundColor: tokens["--vegakey-menu"],
		color: tokens["--vegakey-text"],
		borderColor: {
			default: tokens["--vegakey-menu-border"],
			"@media (prefers-contrast: more)": "currentColor",
			"@media (forced-colors: active)": "CanvasText",
		},
		borderStyle: "solid",
		borderWidth: tokens["--vegakey-border-width"],
		borderRadius: tokens["--vegakey-radius-menu"],
		boxShadow: {
			default: tokens["--vegakey-shadow-menu"],
			"@media (prefers-contrast: more)": "none",
			"@media (forced-colors: active)": "none",
		},
		padding: tokens["--vegakey-space-2"],
		fontFamily: tokens["--vegakey-font-family"],
		fontSize: tokens["--vegakey-font-size-compact"],
		lineHeight: tokens["--vegakey-line-height-base"],
	},
});
