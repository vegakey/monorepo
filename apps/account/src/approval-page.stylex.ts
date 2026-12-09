import * as stylex from "@stylexjs/stylex";
import { tokens } from "../../../packages/design-system/src/tokens.stylex";

export const approvalPageStyles = stylex.create({
	page: {
		minHeight: "100dvh",
		padding: tokens["--vegakey-space-2"],
		backgroundColor: tokens["--vegakey-surface"],
		color: tokens["--vegakey-text"],
		fontFamily: tokens["--vegakey-font-family"],
		display: "grid",
		alignContent: "center",
	},
	panel: {
		width: "100%",
		maxWidth: 416,
		marginInline: "auto",
		backgroundColor: tokens["--vegakey-bg"],
		padding: tokens["--vegakey-space-3"],
		borderRadius: tokens["--vegakey-radius-xl"],
		display: "grid",
		gap: tokens["--vegakey-space-3"],
	},
	title: { margin: 0, fontSize: 24, lineHeight: "32px", fontWeight: 500 },
	copy: { margin: 0, color: tokens["--vegakey-muted"], overflowWrap: "anywhere" },
	actions: { display: "grid", gap: tokens["--vegakey-space-1"] },
	button: { minHeight: 48, borderRadius: tokens["--vegakey-radius-md"] },
});
