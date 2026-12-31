import * as stylex from "@stylexjs/stylex";
import { vegakeyVars } from "../../widget-vars.stylex";

const orbit = stylex.keyframes({
	from: { transform: "rotate(0deg)" },
	to: { transform: "rotate(360deg)" },
});

export const rainbowMarkStyles = stylex.create({
	mark: {
		display: "inline-block",
		flexShrink: 0,
		pointerEvents: "none",
		position: "relative",
	},
	base: { display: "block" },
	mask: (image: string) => ({
		display: { default: "block", "@media (forced-colors: active)": "none" },
		inset: 0,
		maskImage: image,
		maskMode: "alpha",
		maskRepeat: "no-repeat",
		maskSize: "100% 100%",
		opacity: 0,
		overflow: "hidden",
		position: "absolute",
		transitionDuration: {
			default: vegakeyVars.durationQuick,
			"@media (prefers-reduced-motion: reduce)": "0s",
		},
		transitionProperty: "opacity",
	}),
	visible: { opacity: 1 },
	rainbow: {
		animationDuration: "3s",
		animationIterationCount: "infinite",
		animationName: { default: orbit, "@media (prefers-reduced-motion: reduce)": "none" },
		animationPlayState: "paused",
		animationTimingFunction: "linear",
		backgroundImage:
			"conic-gradient(#ff5c7a, #ffb84d, #ffe76b, #75dc92, #65cfff, #a58bff, #ff5c7a)",
		display: "block",
		inset: `calc(${vegakeyVars.space1} * -1)`,
		position: "absolute",
	},
	cycling: { animationPlayState: "running" },
});
