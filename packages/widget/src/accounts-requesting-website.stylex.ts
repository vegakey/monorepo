import * as stylex from "@stylexjs/stylex";
import { accountVars } from "./accounts.stylex";
import { vegakeyVars } from "./widget-vars.stylex";

export const requestingWebsiteStyles = stylex.create({
	badge: {
		position: "relative",
		isolation: "isolate",
		display: "inline-flex",
		alignItems: "center",
		justifySelf: "center",
		alignSelf: "center",
		maxWidth: "min(240px, 100%)",
		minWidth: 0,
		overflow: "clip",
		minHeight: 32,
		paddingInline: vegakeyVars.space1,
		paddingBlock: 0,
		boxSizing: "border-box",
		borderRadius: "var(--vegakey-account-radius)",
		cornerShape: "var(--vegakey-account-control-corner-shape, superellipse(2.321928))",
		"--vegakey-control-flat-fill": accountVars.surface,
		color: accountVars.text,
		fontFamily: "inherit",
		fontSize: 12,
		fontWeight: 400,
		lineHeight: "16px",
	},
	interactive: {
		appearance: "none",
		backgroundColor: "transparent",
		borderWidth: 0,
		minHeight: 40,
		cursor: "pointer",
		outline: "none",
	},
	surface: {
		position: "absolute",
		inset: 0,
		borderRadius: "inherit",
		cornerShape: "inherit",
		pointerEvents: "none",
	},
	interactiveSurface: { insetBlock: vegakeyVars.spaceHalf },
	content: {
		position: "relative",
		display: "inline-flex",
		alignItems: "center",
		gap: vegakeyVars.spaceHalf,
		minWidth: 0,
	},
	icon: { flexShrink: 0 },
	name: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
});
