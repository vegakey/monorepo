import * as stylex from "@stylexjs/stylex";
import { accountVars } from "./accounts.stylex";
import { vegakeyVars } from "./widget-vars.stylex";

export const accountConnectionStyles = stylex.create({
	root: {
		display: "flex",
		flexDirection: "column",
		flexGrow: 1,
		gap: vegakeyVars.space2,
		margin: 0,
		fontSize: 14,
		lineHeight: "20px",
	},
	table: {
		margin: 0,
		gap: 0,
		"@container vegakey-account (max-height: 560px)": { padding: vegakeyVars.space1 },
	},
	row: {
		display: "flex",
		alignItems: "stretch",
		flexDirection: "column",
		justifyContent: "space-between",
		gap: 0,
		"@container vegakey-account (max-height: 560px)": {
			flexDirection: "row",
			alignItems: "center",
			gap: vegakeyVars.space1,
		},
	},
	label: { color: accountVars.muted },
	value: { margin: 0, minWidth: 0 },
});
