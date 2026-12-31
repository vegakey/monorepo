import * as stylex from "@stylexjs/stylex";
import { accountVars } from "./accounts.stylex";
import { vegakeyVars } from "./widget-vars.stylex";

const travel = stylex.keyframes({
	from: { transform: "translateX(-50%)" },
	to: { transform: "translateX(0)" },
});
const reduced = "@media (prefers-reduced-motion: reduce)";

export const accountNetworkStyles = stylex.create({
	banner: {
		backgroundColor: accountVars.networkBackground,
		display: "flex",
		alignItems: "center",
		height: 24,
		flexShrink: 0,
		width: "100%",
		minWidth: 0,
		color: accountVars.networkText,
		fontSize: 12,
		lineHeight: "16px",
	},
	devnet: {
		backgroundColor: accountVars.devnetBackground,
		color: accountVars.devnetText,
	},
	viewport: { overflow: "hidden", minWidth: 0, flex: 1 },
	track: {
		display: "flex",
		width: "max-content",
		animationName: travel,
		animationDuration: "24s",
		animationTimingFunction: "linear",
		animationIterationCount: "infinite",
		animationPlayState: "running",
		[reduced]: { animationName: "none", transform: "none", width: "100%" },
	},
	group: { display: "flex", flexShrink: 0, [reduced]: { width: "100%" } },
	label: {
		boxSizing: "border-box",
		display: "inline-flex",
		alignItems: "center",
		paddingInline: vegakeyVars.spaceHalf,
		whiteSpace: "nowrap",
		[reduced]: { width: "100%", justifyContent: "center", paddingInline: vegakeyVars.space1 },
	},
	duplicate: { [reduced]: { display: "none" } },
});
