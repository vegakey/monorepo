import * as stylex from "@stylexjs/stylex";

export function stylexVariableName(variable: string): `--${string}` {
	return variable.slice(4, -1) as `--${string}`;
}

export const vegakeyVars = stylex.defineVars({
	borderWidth: {
		default: "0.5px",
		"@media (forced-colors: active)": "1px",
		"@media (prefers-contrast: more)": "1px",
	},
	controlBorderWidth: "1px",
	blurSmall: "2px",
	distanceSmall: "8px",
	durationFast: "250ms",
	durationMicro: "80ms",
	durationQuick: "150ms",
	durationVerySlow: "500ms",
	easeBounce: "cubic-bezier(0.34, 1.36, 0.64, 1)",
	easeLinear: "linear",
	easeInOut: "ease-in-out",
	easeSmoothOut: "cubic-bezier(0.22, 1, 0.36, 1)",
	fontFamily:
		'Allo, "Inter Variable", Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
	fontSizeBase: "16px",
	fontSizeCompact: "15px",
	fontWeightMedium: "500",
	fontWeightRegular: "400",
	lineHeightBase: "20px",
	neutral0: "#f8fafa",
	neutral200: "#c5c6c8",
	neutral400: "#818283",
	neutral600: "#4f5052",
	neutral800: "#282728",
	neutral1000: "#111114",
	radiusLg: "24px",
	radiusMd: "16px",
	radiusMenu: "18px",
	radiusMenuRow: "11px",
	radiusPill: "9999px",
	radiusSm: "8px",
	radiusXl: "32px",
	radiusXs: "4px",
	space1: "8px",
	space2: "16px",
	space3: "24px",
	space4: "32px",
	space5: "40px",
	space6: "48px",
	space10: "80px",
	spaceHalf: "4px",
});

export const widgetColorInputs = stylex.defineVars({
	background100: "#ffffff",
	ctaBg: "#0a0a0a",
	ctaText: "#ffffff",
	focusColor: "#0a0a0a",
	gray900: {
		default: "#6b6b6b",
		"@media (prefers-contrast: more)": `color-mix(in srgb, ${vegakeyVars.neutral1000} 88%, ${vegakeyVars.neutral0} 12%)`,
	},
	gray1000: "#0a0a0a",
});

export const widgetVars = stylex.defineVars({
	actionBackground: widgetColorInputs.ctaBg,
	actionBackgroundHover: `color-mix(in srgb, ${widgetColorInputs.ctaBg} 92%, ${widgetColorInputs.ctaText} 8%)`,
	actionBorder: widgetColorInputs.ctaBg,
	actionText: widgetColorInputs.ctaText,
	amber100: "#fff6de",
	amber800: "#d97706",
	background200: "#f1f2f3",
	background300: "#ffffff",
	cardSurface: "#f1f2f3",
	cardSurfaceHover: `color-mix(in srgb, ${widgetColorInputs.gray1000} 6%, transparent)`,
	controlSurface: "#f1f2f3",
	controlSurfaceHover: `color-mix(in srgb, ${widgetColorInputs.gray1000} 6%, transparent)`,
	focusRing: `0 0 0 2px ${widgetColorInputs.background100}, 0 0 0 4px ${widgetColorInputs.focusColor}`,
	gray100: "#f1f2f3",
	gray400: vegakeyVars.neutral200,
	gray700: {
		default: vegakeyVars.neutral400,
		"@media (prefers-contrast: more)": `color-mix(in srgb, ${widgetColorInputs.gray1000} 78%, ${widgetColorInputs.background100} 22%)`,
	},
	grayAlpha100: `color-mix(in srgb, ${widgetColorInputs.gray1000} 6%, transparent)`,
	grayAlpha200: `color-mix(in srgb, ${widgetColorInputs.gray1000} 10%, transparent)`,
	grayAlpha400: {
		default: `color-mix(in srgb, ${widgetColorInputs.gray1000} 14%, transparent)`,
		"@media (forced-colors: active)": "CanvasText",
		"@media (prefers-contrast: more)": `color-mix(in srgb, ${widgetColorInputs.gray1000} 42%, transparent)`,
	},
	grayAlpha500: `color-mix(in srgb, ${widgetColorInputs.gray1000} 38%, transparent)`,
	green100: "#ecfdec",
	green700: "#16a34a",
	headerSurface: "#ffffff",
	materialHighlight: `color-mix(in srgb, ${vegakeyVars.neutral0} 58%, transparent)`,
	overlayBackground: `color-mix(in srgb, ${widgetColorInputs.gray1000} 54%, transparent)`,
	overlayFilter: "none",
	pageShadow: `0 2px 2px color-mix(in srgb, ${widgetColorInputs.gray1000} 4%, transparent)`,
	panelBorder: {
		default: `color-mix(in srgb, ${widgetColorInputs.gray1000} 8%, transparent)`,
		"@media (forced-colors: active)": "CanvasText",
		"@media (prefers-contrast: more)": `color-mix(in srgb, ${widgetColorInputs.gray1000} 48%, transparent)`,
	},
	panelShadow:
		`0 1px 2px color-mix(in srgb, ${widgetColorInputs.gray1000} 4%, transparent), ` +
		`0 16px 48px -16px color-mix(in srgb, ${widgetColorInputs.gray1000} 32%, transparent), ` +
		`0 32px 72px -32px color-mix(in srgb, ${widgetColorInputs.gray1000} 24%, transparent)`,
	red100: "#ffeeef",
	red800: "#dc2626",
	selectedBg: "#ffffff",
	selectedText: "#0a0a0a",
	surfaceFilter: "none",
});

export const widgetControlVars = stylex.defineVars({
	contentRadius: vegakeyVars.radiusMd,
	fieldBackground: widgetVars.grayAlpha100,
	fieldBorder: "transparent",
	fieldRadius: vegakeyVars.radiusMd,
	interactiveHeight: "48px",
	interactivePaddingX: vegakeyVars.space2,
	interactiveRadius: vegakeyVars.radiusMd,
	launcherFontSize: "16px",
	launcherGap: vegakeyVars.space1,
	launcherIconSize: vegakeyVars.space3,
	launcherLineHeight: "20px",
	sectionRadius: vegakeyVars.radiusSm,
	secondaryBackground: widgetVars.grayAlpha100,
	secondaryBackgroundHover: widgetVars.grayAlpha200,
	secondaryBorder: "transparent",
	surfaceRadius: vegakeyVars.radiusXl,
});

export const widgetMotionVars = stylex.defineVars({
	gateLift: "0px",
	gateTiltX: "0deg",
	gateTiltY: "0deg",
});
