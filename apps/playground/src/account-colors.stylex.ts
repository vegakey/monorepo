import * as stylex from "@stylexjs/stylex";
import { tokens } from "../../../packages/design-system/src/tokens.stylex";

export const colorStyles = stylex.create({
	choices: {
		display: "grid",
		gridTemplateColumns: "repeat(auto-fill, 40px)",
		gap: tokens["--vegakey-space-1"],
	},
	choice: {
		position: "relative",
		display: "grid",
		placeItems: "center",
		width: tokens["--vegakey-space-5"],
		height: tokens["--vegakey-space-5"],
		borderRadius: tokens["--vegakey-radius-lg"],
		cornerShape: "superellipse(2.321928)",
		cursor: "pointer",
		":hover": { backgroundColor: "var(--portal-panel-soft)" },
		":has(:focus-visible)": { outline: "2px solid var(--portal-text)", outlineOffset: 2 },
	},
	input: {
		position: "absolute",
		inset: 0,
		width: "100%",
		height: "100%",
		margin: 0,
		opacity: 0,
		cursor: "pointer",
	},
	swatch: (color: string, foreground: string) => ({
		display: "grid",
		placeItems: "center",
		width: tokens["--vegakey-space-3"],
		height: tokens["--vegakey-space-3"],
		borderRadius: tokens["--vegakey-radius-sm"],
		cornerShape: "superellipse(2.321928)",
		backgroundColor: color,
		color: foreground,
		boxShadow: "inset 0 0 0 1px rgb(248 250 250 / 20%)",
		pointerEvents: "none",
	}),
	selected: { outline: "1px solid var(--portal-text)", outlineOffset: 3 },
	glass: {
		backgroundColor: "rgb(255 255 255 / 12%)",
		backdropFilter: "blur(8px)",
		boxShadow: "inset 0 1px 0 rgb(255 255 255 / 40%), inset 0 0 0 1px rgb(255 255 255 / 20%)",
	},
});
