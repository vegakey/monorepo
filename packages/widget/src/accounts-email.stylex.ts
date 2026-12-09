import * as stylex from "@stylexjs/stylex";
import { accountVars } from "./accounts.stylex";
import { vegakeyVars } from "./widget-vars.stylex";

export const emailStyles = stylex.create({
	root: { display: "flex", flexDirection: "column", gap: vegakeyVars.space1, minWidth: 0 },
	stage: {
		gap: vegakeyVars.space2,
		"@container vegakey-account (max-height: 560px)": { gap: vegakeyVars.space1 },
		"@container vegakey-account (max-height: 480px)": { gap: vegakeyVars.spaceHalf },
	},
	intro: { display: "grid", gap: vegakeyVars.space1 },
	heading: {
		margin: 0,
		color: accountVars.text,
		fontSize: 24,
		lineHeight: "28px",
		fontWeight: 500,
	},
	email: { color: accountVars.text, fontWeight: 500, overflowWrap: "anywhere" },
	verification: {
		display: "grid",
		gap: vegakeyVars.space1,
		"--vegakey-surface": accountVars.surface,
		"--vegakey-control-recessed-fill": accountVars.surface,
		"--vegakey-control-recessed-shadow": "none",
		"--vegakey-field-border": "transparent",
	},
	passkeyActions: { display: "grid", gap: vegakeyVars.space1 },
	verificationAction: {
		alignSelf: "stretch",
		textAlign: "center",
		textDecoration: "none",
		width: "100%",
	},
	field: {
		cornerShape: "var(--vegakey-account-control-corner-shape, superellipse(2.321928))",
		"--vegakey-control-recessed-fill": accountVars.surface,
		"--vegakey-control-recessed-stroke": "transparent",
		"--vegakey-control-recessed-shadow": "none",
		isolation: "isolate",
		overflow: "visible",
		width: "100%",
		boxSizing: "border-box",
		minHeight: 48,
		borderRadius: "var(--vegakey-account-radius)",
		borderWidth: 0,
		outline: "none",
		boxShadow: "none",
		color: accountVars.text,
		backgroundColor: "transparent",
		":hover": {
			"@media (hover: hover) and (pointer: fine)": {
				"--vegakey-control-recessed-fill": `color-mix(in srgb, ${accountVars.text} 6%, ${accountVars.surface})`,
			},
		},
		":focus-within": {
			"--vegakey-control-recessed-fill": `color-mix(in srgb, ${accountVars.text} 12%, ${accountVars.surface})`,
		},
	},
	copy: { margin: 0, color: accountVars.muted, fontSize: 14, lineHeight: "20px" },
	label: {
		display: "flex",
		flexDirection: "column",
		gap: vegakeyVars.space1,
		color: accountVars.text,
	},
	textButton: {
		backgroundColor: "transparent",
		color: accountVars.text,
		borderWidth: 0,
		padding: vegakeyVars.space1,
		minHeight: 40,
		font: "inherit",
		cursor: "pointer",
		textDecoration: "underline",
		alignSelf: "flex-start",
		":disabled": { opacity: 0.5, cursor: "default" },
		outline: "none",
	},
});
