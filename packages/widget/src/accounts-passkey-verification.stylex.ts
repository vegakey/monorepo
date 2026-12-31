import * as stylex from "@stylexjs/stylex";
import { accountVars } from "./accounts.stylex";
import { vegakeyVars } from "./widget-vars.stylex";

export const passkeyVerificationStyles = stylex.create({
	root: {
		display: "flex",
		flexDirection: "column",
		flexGrow: 1,
		gap: vegakeyVars.space2,
		"@container vegakey-account (max-height: 560px)": { gap: vegakeyVars.space1 },
		"@container vegakey-account (max-height: 480px)": { gap: vegakeyVars.spaceHalf },
		minWidth: 0,
	},
	button: { marginTop: "auto" },
	row: {
		display: "flex",
		alignItems: "center",
		justifyContent: "space-between",
		gap: vegakeyVars.space2,
		fontSize: 14,
		lineHeight: "20px",
		minHeight: 40,
		"@container vegakey-account (max-height: 560px)": { minHeight: 24 },
	},
	dividedRow: {
		marginTop: vegakeyVars.space1,
		paddingTop: vegakeyVars.space1,
		borderTopWidth: 1,
		borderTopStyle: "solid",
		borderTopColor: accountVars.border,
	},
	label: { color: accountVars.muted },
	status: { margin: 0, textAlign: "right", overflowWrap: "anywhere" },
	error: {
		margin: 0,
		fontSize: 14,
		lineHeight: "20px",
		color: accountVars.text,
		overflowWrap: "anywhere",
	},
});
