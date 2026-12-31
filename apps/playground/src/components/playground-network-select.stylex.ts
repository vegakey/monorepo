import * as stylex from "@stylexjs/stylex";
import { tokens } from "../../../../packages/design-system/src/tokens.stylex";

const mobile = "@media (max-width: 720px)";

export const playgroundNetworkSelectStyles = stylex.create({
	trigger: {
		boxSizing: "border-box",
		flexShrink: 0,
		height: { default: 28, [mobile]: 36 },
		paddingInline: 12,
		fontSize: 13,
		lineHeight: "18px",
		borderRadius: "var(--vegakey-radius-sm)",
		cornerShape: "superellipse(2.321928)",
	},
	header: {
		display: { default: "flex", [mobile]: "none" },
		width: 104,
		// Keep the decorative surface anchored to the trigger at every breakpoint.
		position: { default: "absolute", "@media (max-width: 1199px)": "relative" },
		top: { default: "50%", "@media (max-width: 1199px)": "auto" },
		right: { default: "var(--vegakey-space-3)", "@media (max-width: 1199px)": "auto" },
		transform: { default: "translateY(-50%)", "@media (max-width: 1199px)": "none" },
	},
	sidebar: {
		display: { default: "none", [mobile]: "flex" },
		boxSizing: "border-box",
		width: "100%",
		minWidth: 0,
		justifySelf: "stretch",
		borderRadius: tokens["--vegakey-radius-lg"],
		cornerShape: "superellipse(2.321928)",
	},
	sidebarOption: {
		flex: 1,
		minWidth: 0,
		borderRadius: tokens["--vegakey-radius-md"],
		cornerShape: "superellipse(2.321928)",
	},
	popup: {
		width: "var(--anchor-width)",
		minWidth: "var(--anchor-width)",
		padding: 4,
		borderRadius: "var(--vegakey-radius-sm)",
		// Match the rows' round corners so the 4px inset stays even around the card.
		cornerShape: "round",
		"--vegakey-radius-menu": "var(--vegakey-radius-sm)",
		"--vegakey-radius-menu-gap": "4px",
		"--vegakey-space-5": "32px",
		"--vegakey-space-1": "6px",
		"--vegakey-space-half": "2px",
		"--vegakey-font-size-compact": "13px",
		"--vegakey-line-height-base": "18px",
	},
});
