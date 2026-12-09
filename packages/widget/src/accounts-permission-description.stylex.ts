import * as stylex from "@stylexjs/stylex";
import { accountVars } from "./accounts.stylex";
import { vegakeyVars } from "./widget-vars.stylex";

export const permissionDescriptionStyles = stylex.create({
	addressDescription: { overflow: "visible" },
	address: {
		display: "flex",
		flexWrap: "nowrap",
		alignItems: "center",
		justifyContent: "flex-end",
		gap: vegakeyVars.spaceHalf,
		minWidth: 0,
	},
	value: {
		minWidth: 0,
		whiteSpace: "nowrap",
		overflow: "hidden",
		textOverflow: "ellipsis",
		userSelect: "text",
	},
	controls: { display: "flex", flexShrink: 0 },
	iconButton: {
		width: 40,
		minWidth: 40,
		height: 40,
		minHeight: 40,
		paddingInline: 0,
		paddingBlock: 0,
		flexShrink: 0,
		// Align the 16px glyph with the value column while retaining its 40px hit target.
		marginInlineEnd: "calc((16px - 40px) / 2)",
		color: accountVars.muted,
		":focus-visible": {
			outline: {
				default: "none",
				"@media (forced-colors: active)": "2px solid ButtonText",
			},
			outlineOffset: -4,
		},
	},
	srOnly: {
		position: "absolute",
		width: 1,
		height: 1,
		padding: 0,
		margin: -1,
		overflow: "hidden",
		clipPath: "inset(50%)",
		whiteSpace: "nowrap",
		borderWidth: 0,
	},
});
