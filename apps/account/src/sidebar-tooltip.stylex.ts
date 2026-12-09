import * as stylex from "@stylexjs/stylex";
import { tokens } from "../../../packages/design-system/src/tokens.stylex";

// Halfspan's compact sidebar tooltip appearance, using Vegakey tokens.
export const sidebarTooltipStyles = stylex.create({
	positioner: { zIndex: 80 },
	popup: {
		paddingBlock: tokens["--vegakey-space-half"],
		paddingInline: tokens["--vegakey-space-1"],
		borderRadius: tokens["--vegakey-radius-sm"],
		borderWidth: 1,
		borderStyle: "solid",
		borderColor: tokens["--vegakey-mesh-line"],
		backgroundColor: tokens["--vegakey-card"],
		color: tokens["--vegakey-text"],
		fontFamily: "var(--vegakey-font-family)",
		fontSize: 12,
		fontWeight: 500,
		lineHeight: "16px",
		whiteSpace: "nowrap",
	},
});
