import { VEGAKEY_RADII, VEGAKEY_TYPOGRAPHY } from "@vegakey/design-system";
import { createContext, useContext, type CSSProperties } from "react";
import type { VegakeyAccountLauncherAppearance } from "./components/button/account-launcher";
import { getControlRadius } from "./react-styles";

export type VegakeyAccountButtonStyle = Pick<VegakeyAccountLauncherAppearance, "radius" | "size">;

const defaultButtonStyle: VegakeyAccountButtonStyle = { radius: "md", size: "md" };

/** One radius for account launchers, shells, measured controls and their CSS fallback. */
export function getVegakeyAccountRounding(buttonStyle?: VegakeyAccountButtonStyle): {
	radius: number;
	shellRadius: number;
	shape: "continuous" | "pill";
	style: CSSProperties & Record<string, string | number | undefined>;
} {
	const radius = getControlRadius(buttonStyle ?? defaultButtonStyle);
	const shape = buttonStyle?.radius === "pill" ? "pill" : "continuous";
	const shellRadius = Math.min(radius, Number.parseFloat(VEGAKEY_RADII.xxl));
	const radiusPx = `${radius}px`;
	// Keep square CSS fallbacks aligned with the explicit zero in measured paths.
	const controlCornerShape = radius === 0 || shape === "pill" ? "round" : "superellipse(2.321928)";
	return {
		radius,
		shellRadius,
		shape,
		style: {
			borderRadius: shellRadius,
			fontVariationSettings: VEGAKEY_TYPOGRAPHY.fontVariationSettings,
			cornerShape: radius === 0 ? "round" : "superellipse(2.321928)",
			"--vegakey-account-radius": radiusPx,
			"--vegakey-account-control-corner-shape": controlCornerShape,
			"--vegakey-account-inner-radius": `${Math.min(radius, Number.parseFloat(VEGAKEY_RADII.sm))}px`,
			"--vegakey-interactive-radius": radiusPx,
			"--vegakey-field-radius": radiusPx,
		},
	};
}

export const AccountRoundingContext = createContext(getVegakeyAccountRounding());

export function useAccountRounding() {
	return useContext(AccountRoundingContext);
}
