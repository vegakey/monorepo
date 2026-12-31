import * as stylex from "@stylexjs/stylex";
import { tokens } from "../../../packages/design-system/src/tokens.stylex";

export const popupStyles = stylex.create({
	page: {
		boxSizing: "border-box",
		position: "fixed",
		inset: 0,
		height: "100dvh",
		width: "100%",
		overflow: "hidden",
		backgroundColor: "#0a0a0a",
		display: "flex",
		justifyContent: "center",
		alignItems: "flex-start",
		colorScheme: "dark",
		fontFamily: "var(--vegakey-font-family, Allo, sans-serif)",
	},
	content: {
		opacity: {
			default: 1,
			':has([data-vegakey-completion-phase="closing"])': 0,
		},
		transitionProperty: "opacity",
		transitionDuration: {
			default: tokens["--duration-fast"],
			"@media (prefers-reduced-motion: reduce)": "0ms",
		},
		containerName: "vegakey-surface",
		containerType: "inline-size",
		"--vegakey-account-background": "transparent",
		"--vegakey-control-flat-fill": "#ffffff",
		width: "100%",
		maxWidth: 416,
		position: "relative",
		isolation: "isolate",
	},
	mobile: { maxWidth: 375 },
	scroll: {
		borderRadius: "inherit",
		cornerShape: "inherit",
		maxHeight: "100dvh",
		overflow: "hidden",
		overscrollBehavior: "contain",
	},
	dark: { "--vegakey-control-flat-fill": "#0a0a0a" },
	light: { backgroundColor: "#ffffff", colorScheme: "light" },
});
