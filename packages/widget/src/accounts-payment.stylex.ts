import * as stylex from "@stylexjs/stylex";

import { accountVars } from "./accounts.stylex";
import { vegakeyVars } from "./widget-vars.stylex";

const compactHeight = "@container vegakey-account (max-height: 560px)";

export const paymentStyles = stylex.create({
	root: {
		display: "flex",
		flexDirection: "column",
		flexGrow: 1,
		flexShrink: 0,
		gap: vegakeyVars.space2,
		minWidth: 0,
		[compactHeight]: { gap: vegakeyVars.space1 },
		"@container vegakey-account (max-height: 480px)": { gap: vegakeyVars.spaceHalf },
	},
	actions: { marginTop: "auto", [compactHeight]: { paddingTop: 0 } },
	card: {
		position: "relative",
		isolation: "isolate",
		"--vegakey-control-flat-fill": accountVars.surface,
		"--vegakey-control-flat-stroke": "transparent",
		display: "flex",
		flexDirection: "column",
		minWidth: 0,
		padding: vegakeyVars.space2,
		[compactHeight]: { padding: vegakeyVars.space1 },
		cornerShape: "superellipse(2.321928)",
	},
	cardRadius: (radius: number) => ({ borderRadius: radius }),
	amount: {
		[compactHeight]: { fontSize: 24, lineHeight: "32px", paddingBlock: 0, paddingBottom: 0 },
		margin: 0,
		paddingBlock: vegakeyVars.space1,
		paddingBottom: 0,
		color: accountVars.text,
		fontSize: 40,
		lineHeight: "48px",
		fontWeight: 500,
		fontVariantNumeric: "tabular-nums",
		textAlign: "center",
		overflowWrap: "anywhere",
	},
	details: { margin: 0, display: "flex", flexDirection: "column", minWidth: 0 },
	row: {
		display: "grid",
		gridTemplateColumns: "minmax(0, 1fr) minmax(0, 2fr)",
		alignItems: "center",
		gap: vegakeyVars.space2,
		paddingBlock: vegakeyVars.space1,
		[compactHeight]: { paddingBlock: 0, fontSize: 12, lineHeight: "16px" },
		minWidth: 0,
		fontSize: 14,
		lineHeight: "20px",
	},
	divided: { borderTopWidth: 1, borderTopStyle: "solid", borderTopColor: accountVars.border },
	first: { paddingTop: 0, [compactHeight]: { paddingTop: 0 } },
	last: { paddingBottom: 0, [compactHeight]: { paddingBottom: 0 } },
	label: { color: accountVars.muted },
	value: {
		margin: 0,
		minWidth: 0,
		color: accountVars.text,
		textAlign: "right",
		overflowWrap: "anywhere",
	},
	recipient: {
		display: "flex",
		alignItems: "center",
		justifyContent: "flex-end",
		gap: vegakeyVars.spaceHalf,
	},
	address: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
});
