import * as stylex from "@stylexjs/stylex";
import { accountVars } from "./accounts.stylex";
import { vegakeyVars } from "./widget-vars.stylex";

export const requestSummaryStyles = stylex.create({
	header: {
		display: "flex",
		alignItems: "center",
		justifyContent: "flex-start",
		height: 24,
		gap: 0,
	},
	info: {
		width: 48,
		minWidth: 48,
		height: 48,
		marginInlineStart: -12,
		marginInlineEnd: -4,
		paddingInline: 0,
		paddingBlock: 0,
		color: accountVars.muted,
		borderRadius: vegakeyVars.radiusSm,
		backgroundColor: "transparent",
		":hover": { backgroundColor: "transparent", color: accountVars.text },
		":active:not(:disabled)": { transform: "none" },
		":focus-visible": { outline: "none" },
	},
	infoIcon: { display: "block", flexShrink: 0 },
	tooltip: {
		width: 208,
		paddingBlock: vegakeyVars.space1,
		paddingInline: vegakeyVars.space2,
		backgroundColor: accountVars.text,
		color: accountVars.background,
		borderWidth: 0,
		borderRadius: vegakeyVars.radiusSm,
		boxShadow: "none",
		fontSize: 12,
		lineHeight: "16px",
		outline: "none",
	},
	tooltipCopy: { margin: 0 },
	addressRow: { minHeight: 40, paddingBlock: 0 },
});
