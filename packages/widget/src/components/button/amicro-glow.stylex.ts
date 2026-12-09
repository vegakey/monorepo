/** Adapted from Amicro GlowButton (MIT), copyright 2026 Syed Subhan Uddin.
 * See ../brand/amicro.LICENSE and apps/playground/src/amicro/glow-button.upstream.txt.
 */
import * as stylex from "@stylexjs/stylex";
import { vegakeyVars } from "../../widget-vars.stylex";

export const launcherGlowVars = stylex.defineVars({ x: "50%", y: "50%" });

export const amicroGlowStyles = stylex.create({
	host: {
		isolation: "isolate",
		transitionDuration: {
			default: vegakeyVars.durationQuick,
			":hover:not(:disabled)": vegakeyVars.durationQuick,
			"@media (prefers-reduced-motion: reduce)": "0s",
		},
	},
	layer: {
		backgroundImage: {
			default: `radial-gradient(120px circle at ${launcherGlowVars.x} ${launcherGlowVars.y}, color-mix(in srgb, currentColor 12%, transparent), transparent 80%)`,
			"@media (prefers-reduced-motion: reduce)":
				"radial-gradient(120px circle at 50% 50%, color-mix(in srgb, currentColor 12%, transparent), transparent 80%)",
		},
		borderRadius: "inherit",
		cornerShape: "inherit",
		display: { default: "block", "@media (forced-colors: active)": "none" },
		inset: 0,
		opacity: 0,
		pointerEvents: "none",
		position: "absolute",
		transitionDuration: {
			default: vegakeyVars.durationQuick,
			"@media (prefers-reduced-motion: reduce)": "0s",
		},
		transitionProperty: "opacity",
		transitionTimingFunction: vegakeyVars.easeSmoothOut,
		zIndex: -1,
	},
	active: { opacity: 1 },
});
