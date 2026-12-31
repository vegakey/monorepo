import * as stylex from "@stylexjs/stylex";
import { accountVars } from "./accounts.stylex";
import { vegakeyVars, widgetVars } from "./widget-vars.stylex";

export const accountCompletionStyles = stylex.create({
	root: {
		alignItems: "center",
		backgroundColor: accountVars.background,
		borderRadius: "inherit",
		cornerShape: "inherit",
		boxSizing: "border-box",
		color: accountVars.text,
		display: "flex",
		inset: 0,
		justifyContent: "center",
		minHeight: 0,
		overflow: "hidden",
		paddingBlock: vegakeyVars.space4,
		position: "absolute",
		width: "100%",
		zIndex: 1,
		"@container vegakey-account (max-height: 480px)": {
			paddingBlock: vegakeyVars.space2,
		},
	},
	/** Apply to the account surface in both phases so its green wash can transition. */
	surface: {
		transitionDuration: {
			default: vegakeyVars.durationFast,
			"@media (prefers-reduced-motion: reduce)": "0s",
		},
		transitionProperty: "background-color",
		transitionTimingFunction: vegakeyVars.easeSmoothOut,
	},
	/** Apply with surface on confirmed success. Existing shell rounding stays in charge. */
	surfaceSuccess: {
		backgroundColor: `color-mix(in srgb, ${widgetVars.green700} 12%, ${accountVars.background})`,
		"@media (forced-colors: active)": { backgroundColor: "Canvas" },
	},
	close: {
		position: "absolute",
		top: vegakeyVars.space3,
		right: vegakeyVars.space3,
		"@container vegakey-account (max-height: 560px)": {
			top: vegakeyVars.space2,
			right: vegakeyVars.space2,
		},
	},
	content: {
		position: "relative",
		outline: "none",
		alignItems: "center",
		display: "flex",
		flexDirection: "column",
		gap: vegakeyVars.space2,
	},
	mark: {
		color: accountVars.text,
		display: "inline-flex",
		transitionDuration: {
			default: vegakeyVars.durationQuick,
			"@media (prefers-reduced-motion: reduce)": "0s",
		},
		transitionProperty: "color",
		transitionTimingFunction: vegakeyVars.easeSmoothOut,
	},
	markSuccess: {
		color: {
			default: widgetVars.green700,
			"@media (forced-colors: active)": "CanvasText",
		},
	},
	label: {
		position: "absolute",
		top: `calc(100% + ${vegakeyVars.space2})`,
		whiteSpace: "nowrap",
		color: accountVars.text,
		fontSize: 20,
		fontWeight: vegakeyVars.fontWeightMedium,
		lineHeight: "24px",
	},
	visuallyHidden: {
		clipPath: "inset(50%)",
		height: 1,
		overflow: "hidden",
		position: "absolute",
		whiteSpace: "nowrap",
		width: 1,
	},
});
