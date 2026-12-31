import * as stylex from "@stylexjs/stylex";
import { vegakeyVars } from "../../widget-vars.stylex";

const spin = stylex.keyframes({
	from: { transform: "rotate(0deg)" },
	to: { transform: "rotate(360deg)" },
});

export const worldMarkStyles = stylex.create({
	loadingMark: { overflow: "visible" },
	spinning: {
		transformBox: "view-box",
		transformOrigin: "center",
		animationDuration: `calc(${vegakeyVars.durationVerySlow} * 2)`,
		animationIterationCount: "infinite",
		animationName: {
			default: spin,
			"@media (prefers-reduced-motion: reduce)": "none",
		},
		animationTimingFunction: vegakeyVars.easeLinear,
	},
	hoverSpin: {
		transformOrigin: "center",
		"@media (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)": {
			transform: { default: "rotate(0deg)", ":hover": "rotate(360deg)" },
			transitionProperty: "transform",
			transitionDelay: vegakeyVars.durationQuick,
			// Reset quietly on exit so leaving the flower does not trigger a second spin.
			transitionDuration: { default: "0s", ":hover": vegakeyVars.durationVerySlow },
			transitionTimingFunction: vegakeyVars.easeBounce,
		},
	},
});
