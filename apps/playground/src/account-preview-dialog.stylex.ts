import * as stylex from "@stylexjs/stylex";
import { tokens } from "../../../packages/design-system/src/tokens.stylex";

const modalOpen = stylex.keyframes({
	from: {
		transform: `translateY(${tokens["--distance-base"]}) scale(${tokens["--scale-small"]})`,
	},
	to: { transform: "translateY(0) scale(1)" },
});

const backdropOpen = stylex.keyframes({
	from: { opacity: 0 },
	to: { opacity: 1 },
});

const drawerOpen = stylex.keyframes({
	from: { transform: "translateY(100%)" },
	to: { transform: "none" },
});

export const accountDialogStyles = stylex.create({
	dialog: {
		opacity: {
			default: 1,
			':has([data-vegakey-completion-phase="closing"])': 0,
		},
		transform: {
			default: "none",
			':has([data-vegakey-completion-phase="closing"])': `translateY(${tokens["--distance-small"]}) scale(${tokens["--scale-small"]})`,
		},
		transitionProperty: "opacity, transform",
		transitionDuration: {
			default: tokens["--duration-fast"],
			"@media (prefers-reduced-motion: reduce)": "0ms",
		},
		transitionTimingFunction: tokens["--ease-smooth-out"],
		"--vegakey-account-background": "transparent",
		"--vegakey-control-flat-fill": "#ffffff",
		isolation: "isolate",
		position: "fixed",
		inset: 0,
		margin: "auto",
		padding: 0,
		borderWidth: 0,
		width: "calc(100% - 32px)",
		maxWidth: 416,
		maxHeight: "none",
		overflow: "visible",
		backgroundColor: "transparent",
		colorScheme: "light",
		"::backdrop": {
			backgroundColor: "rgb(0 0 0 / 40%)",
			animationName: {
				default: backdropOpen,
				"@media (prefers-reduced-motion: reduce)": "none",
			},
			animationDuration: tokens["--duration-micro"],
			animationTimingFunction: tokens["--ease-smooth-out"],
		},
	},
	shell: {
		containerName: "vegakey-surface",
		containerType: "inline-size",
		position: "relative",
		isolation: "isolate",
		borderRadius: "inherit",
		cornerShape: "inherit",
		animationName: {
			default: modalOpen,
			"@media (prefers-reduced-motion: reduce)": "none",
		},
		animationDuration: tokens["--duration-slow"],
		animationTimingFunction: tokens["--ease-smooth-out"],
	},
	content: {
		borderRadius: "inherit",
		cornerShape: "inherit",
		maxHeight: "calc(100dvh - 32px)",
		overflowY: "clip",
		overscrollBehavior: "contain",
	},
	dark: { "--vegakey-control-flat-fill": "#0a0a0a", colorScheme: "dark" },
	drawer: {
		insetBlockStart: "auto",
		insetBlockEnd: 0,
		marginBlock: 0,
		width: "100%",
		maxWidth: 448,
	},
	drawerShell: {
		"--vegakey-account-content-top-inset": tokens["--vegakey-space-1"],
		backgroundColor: "var(--vegakey-control-flat-fill)",
		paddingBottom: "env(safe-area-inset-bottom)",
		// Release the transformed scrolling layer after the entrance or a drag settles.
		transform: "var(--vegakey-drawer-drag-transform, none)",
		transitionProperty: "transform",
		transitionDuration: tokens["--duration-fast"],
		transitionTimingFunction: tokens["--ease-smooth-out"],
		"@media (prefers-reduced-motion: reduce)": { transitionDuration: "0ms" },
		animationName: {
			default: drawerOpen,
			"@media (prefers-reduced-motion: reduce)": "none",
		},
	},
	drawerContent: {
		maxHeight:
			"calc(100dvh - max(16px, env(safe-area-inset-top)) - 16px - env(safe-area-inset-bottom))",
	},
	handleSlot: { position: "relative", height: tokens["--vegakey-space-2"] },
	handle: {
		position: "absolute",
		top: -16,
		left: "50%",
		transform: "translateX(-50%)",
		width: tokens["--vegakey-space-10"],
		height: 40,
		padding: 0,
		borderWidth: 0,
		borderRadius: tokens["--vegakey-radius-sm"],
		backgroundColor: "transparent",
		color: "inherit",
		display: "grid",
		placeItems: "center",
		touchAction: "none",
		userSelect: "none",
		cursor: "grab",
		":active": { cursor: "grabbing" },
		outline: "none",
	},
	handleBar: {
		transform: `translateY(${tokens["--vegakey-space-half"]})`,
		width: tokens["--vegakey-space-4"],
		height: 4,
		borderRadius: tokens["--vegakey-radius-pill"],
		backgroundColor: "currentColor",
		opacity: 0.3,
		pointerEvents: "none",
	},
});
