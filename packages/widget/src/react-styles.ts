import { VEGAKEY_LIGHT_COLORS, VEGAKEY_NEUTRALS, VEGAKEY_RADII } from "@vegakey/design-system";
import type {
	VegakeyAccountLauncherTheme,
	AccountControlAppearance,
} from "./account-launcher-types";
import type { CSSProperties } from "react";
import {
	vegakeyVars,
	stylexVariableName,
	widgetColorInputs,
	widgetControlVars,
	widgetVars,
} from "./widget-vars.stylex";

const VEGAKEY_RADIUS_NUMBERS = {
	cap: Number.parseFloat(VEGAKEY_RADII.cap),
	lg: Number.parseFloat(VEGAKEY_RADII.lg),
	md: Number.parseFloat(VEGAKEY_RADII.md),
	sm: Number.parseFloat(VEGAKEY_RADII.sm),
	xl: Number.parseFloat(VEGAKEY_RADII.xl),
	xs: Number.parseFloat(VEGAKEY_RADII.xs),
} as const;

const ACCOUNT_SIZE_PROPERTIES = {
	xs: {
		height: "32px",
		launcherFontSize: "14px",
		launcherIconSize: "16px",
		launcherLineHeight: "20px",
		cssPadding: "var(--vegakey-space-1)",
		stylexPadding: vegakeyVars.space1,
	},
	sm: {
		height: "40px",
		launcherFontSize: "15px",
		launcherIconSize: "16px",
		launcherLineHeight: "20px",
		cssPadding: "var(--vegakey-space-2)",
		stylexPadding: vegakeyVars.space2,
	},
	md: {
		height: "48px",
		launcherFontSize: "16px",
		launcherIconSize: "24px",
		launcherLineHeight: "20px",
		cssPadding: "var(--vegakey-space-2)",
		stylexPadding: vegakeyVars.space2,
	},
	lg: {
		height: "64px",
		launcherFontSize: "17px",
		launcherIconSize: "24px",
		launcherLineHeight: "24px",
		cssPadding: "var(--vegakey-space-3)",
		stylexPadding: vegakeyVars.space3,
	},
} as const satisfies Record<
	AccountControlAppearance["size"],
	{
		height: string;
		launcherFontSize: string;
		launcherIconSize: string;
		launcherLineHeight: string;
		cssPadding: string;
		stylexPadding: string;
	}
>;

type VegakeyControlProperties = CSSProperties & Record<string, string | number | undefined>;

function gridRadius(value: number, cap = VEGAKEY_RADIUS_NUMBERS.cap) {
	const bounded = Math.min(Math.max(value, 0), cap);
	return bounded === 0 ? 0 : Math.max(4, Math.round(bounded / 4) * 4);
}

function gridRadiusPx(value: number, cap = VEGAKEY_RADIUS_NUMBERS.cap) {
	return `${gridRadius(value, cap)}px`;
}

/** Numeric counterpart to the launcher's retained CSS radius properties. */
export function getControlRadius(button: Pick<AccountControlAppearance, "radius" | "size">) {
	if (button.radius === "none") return 0;
	if (button.radius === "pill") return Number.parseFloat(VEGAKEY_RADII.pill);
	if (button.radius === "xl") {
		return gridRadius(
			Number.parseFloat(ACCOUNT_SIZE_PROPERTIES[button.size].height) / 2 -
				VEGAKEY_RADIUS_NUMBERS.xs,
			VEGAKEY_RADIUS_NUMBERS.xl,
		);
	}
	return VEGAKEY_RADIUS_NUMBERS[button.radius === "lg" ? "md" : button.radius];
}

export function getControlProperties(button: AccountControlAppearance): VegakeyControlProperties {
	const {
		height,
		launcherFontSize,
		launcherIconSize,
		launcherLineHeight,
		cssPadding,
		stylexPadding,
	} = ACCOUNT_SIZE_PROPERTIES[button.size];
	const largestNonPillRadius = `${getControlRadius(button)}px`;
	const cssRadius =
		button.radius === "none"
			? "0"
			: button.radius === "pill"
				? VEGAKEY_RADII.pill
				: button.radius === "xl"
					? largestNonPillRadius
					: button.radius === "lg"
						? "var(--vegakey-radius-md)"
						: `var(--vegakey-radius-${button.radius})`;
	const stylexRadius =
		button.radius === "none"
			? "0"
			: button.radius === "pill"
				? VEGAKEY_RADII.pill
				: button.radius === "xl"
					? largestNonPillRadius
					: button.radius === "lg"
						? vegakeyVars.radiusMd
						: vegakeyRadiusVariable(button.radius);
	const cssSurfaceRadius =
		button.radius === "none"
			? "0"
			: button.radius === "xl" || button.radius === "pill"
				? "var(--vegakey-radius-xl)"
				: `var(--vegakey-radius-${button.radius})`;
	const stylexSurfaceRadius =
		button.radius === "none"
			? "0"
			: button.radius === "xl" || button.radius === "pill"
				? vegakeyVars.radiusXl
				: vegakeyRadiusVariable(button.radius);
	const cssSectionRadius =
		button.radius === "none"
			? "0"
			: button.radius === "sm"
				? "var(--vegakey-radius-xs)"
				: button.radius === "md"
					? "var(--vegakey-radius-sm)"
					: button.radius === "lg"
						? "var(--vegakey-radius-md)"
						: "var(--vegakey-radius-lg)";
	const stylexSectionRadius =
		button.radius === "none"
			? "0"
			: button.radius === "sm"
				? vegakeyVars.radiusXs
				: button.radius === "md"
					? vegakeyVars.radiusSm
					: button.radius === "lg"
						? vegakeyVars.radiusMd
						: vegakeyVars.radiusLg;
	const cssContentRadius =
		button.radius === "none"
			? "0"
			: button.radius === "sm" || button.radius === "md"
				? "var(--vegakey-radius-xs)"
				: button.radius === "lg"
					? "var(--vegakey-radius-sm)"
					: "var(--vegakey-radius-md)";
	const stylexContentRadius =
		button.radius === "none"
			? "0"
			: button.radius === "sm" || button.radius === "md"
				? vegakeyVars.radiusXs
				: button.radius === "lg"
					? vegakeyVars.radiusSm
					: vegakeyVars.radiusMd;
	const sharedProperties: VegakeyControlProperties = {
		"--vegakey-content-radius": cssContentRadius,
		"--vegakey-field-background": "var(--vegakey-gray-alpha-100)",
		"--vegakey-field-border": "transparent",
		"--vegakey-field-radius": cssRadius,
		"--vegakey-interactive-height": height,
		"--vegakey-interactive-padding-x": cssPadding,
		"--vegakey-interactive-radius": cssRadius,
		"--vegakey-launcher-font-size": launcherFontSize,
		"--vegakey-launcher-gap": "var(--vegakey-space-1)",
		"--vegakey-launcher-icon-size": launcherIconSize,
		"--vegakey-launcher-line-height": launcherLineHeight,
		"--vegakey-section-radius": cssSectionRadius,
		"--vegakey-secondary-background": "var(--vegakey-gray-alpha-100)",
		"--vegakey-secondary-background-hover": "var(--vegakey-gray-alpha-200)",
		"--vegakey-secondary-border": "transparent",
		"--vegakey-surface-radius": cssSurfaceRadius,
		[stylexVariableName(widgetControlVars.contentRadius)]: stylexContentRadius,
		[stylexVariableName(widgetControlVars.fieldBackground)]: widgetVars.grayAlpha100,
		[stylexVariableName(widgetControlVars.fieldBorder)]: "transparent",
		[stylexVariableName(widgetControlVars.fieldRadius)]: stylexRadius,
		[stylexVariableName(widgetControlVars.interactiveHeight)]: height,
		[stylexVariableName(widgetControlVars.interactivePaddingX)]: stylexPadding,
		[stylexVariableName(widgetControlVars.interactiveRadius)]: stylexRadius,
		[stylexVariableName(widgetControlVars.launcherFontSize)]: launcherFontSize,
		[stylexVariableName(widgetControlVars.launcherGap)]: vegakeyVars.space1,
		[stylexVariableName(widgetControlVars.launcherIconSize)]: launcherIconSize,
		[stylexVariableName(widgetControlVars.launcherLineHeight)]: launcherLineHeight,
		[stylexVariableName(widgetControlVars.secondaryBackground)]: widgetVars.grayAlpha100,
		[stylexVariableName(widgetControlVars.secondaryBackgroundHover)]: widgetVars.grayAlpha200,
		[stylexVariableName(widgetControlVars.secondaryBorder)]: "transparent",
		[stylexVariableName(widgetControlVars.sectionRadius)]: stylexSectionRadius,
		[stylexVariableName(widgetControlVars.surfaceRadius)]: stylexSurfaceRadius,
	};

	if (button.variant === "outline") {
		return {
			...sharedProperties,
			"--vegakey-action-background": "transparent",
			"--vegakey-action-background-hover": "var(--vegakey-gray-alpha-100)",
			"--vegakey-action-border": "var(--vegakey-gray-alpha-400)",
			"--vegakey-action-text": "var(--vegakey-gray-1000)",
			"--vegakey-button-primary-edge": "inset 0 0 0 1px var(--vegakey-gray-alpha-400)",
			"--vegakey-button-primary-overlay": "none",
			[stylexVariableName(widgetVars.actionBackground)]: "transparent",
			[stylexVariableName(widgetVars.actionBackgroundHover)]: widgetVars.grayAlpha100,
			[stylexVariableName(widgetVars.actionBorder)]: widgetVars.grayAlpha400,
			[stylexVariableName(widgetVars.actionText)]: widgetColorInputs.gray1000,
		};
	}

	if (button.variant === "soft") {
		return {
			...sharedProperties,
			"--vegakey-action-background": "var(--vegakey-gray-alpha-100)",
			"--vegakey-action-background-hover": "var(--vegakey-gray-alpha-200)",
			"--vegakey-action-border": "transparent",
			"--vegakey-action-text": "var(--vegakey-gray-1000)",
			"--vegakey-button-primary-edge": "inset 0 0 0 1px var(--vegakey-gray-alpha-200)",
			"--vegakey-button-primary-overlay": "none",
			[stylexVariableName(widgetVars.actionBackground)]: widgetVars.grayAlpha100,
			[stylexVariableName(widgetVars.actionBackgroundHover)]: widgetVars.grayAlpha200,
			[stylexVariableName(widgetVars.actionBorder)]: "transparent",
			[stylexVariableName(widgetVars.actionText)]: widgetColorInputs.gray1000,
		};
	}

	return {
		...sharedProperties,
		"--vegakey-action-background": "var(--vegakey-cta-bg)",
		"--vegakey-action-background-hover":
			"color-mix(in srgb, var(--vegakey-cta-bg) 92%, var(--vegakey-cta-text) 8%)",
		"--vegakey-action-border": "var(--vegakey-cta-bg)",
		"--vegakey-action-text": "var(--vegakey-cta-text)",
		[stylexVariableName(widgetVars.actionBackground)]: widgetColorInputs.ctaBg,
		[stylexVariableName(widgetVars.actionBackgroundHover)]:
			`color-mix(in srgb, ${widgetColorInputs.ctaBg} 92%, ${widgetColorInputs.ctaText} 8%)`,
		[stylexVariableName(widgetVars.actionBorder)]: widgetColorInputs.ctaBg,
		[stylexVariableName(widgetVars.actionText)]: widgetColorInputs.ctaText,
	};
}

export function getThemeProperties(
	theme: VegakeyAccountLauncherTheme | undefined,
): VegakeyControlProperties {
	const properties: VegakeyControlProperties = {};

	if (theme?.backgroundColor) {
		properties["--vegakey-background-100"] = theme.backgroundColor;
		properties[stylexVariableName(widgetColorInputs.background100)] = theme.backgroundColor;
	}
	if (theme?.foregroundColor) {
		properties["--vegakey-gray-1000"] = theme.foregroundColor;
		properties[stylexVariableName(widgetColorInputs.gray1000)] = theme.foregroundColor;
	}
	if (theme?.mutedColor) {
		properties["--vegakey-gray-900"] = theme.mutedColor;
		properties[stylexVariableName(widgetColorInputs.gray900)] = theme.mutedColor;
	}
	if (theme?.borderColor) {
		properties["--vegakey-gray-alpha-400"] = theme.borderColor;
		properties["--vegakey-panel-border"] = theme.borderColor;
		properties[stylexVariableName(widgetVars.grayAlpha400)] = theme.borderColor;
		properties[stylexVariableName(widgetVars.panelBorder)] = theme.borderColor;
	}
	if (theme?.accentColor) {
		properties["--vegakey-blue-700"] = theme.accentColor;
		properties["--vegakey-blue-800"] = theme.accentColor;
		properties["--vegakey-focus-color"] = theme.accentColor;
		properties[stylexVariableName(widgetColorInputs.focusColor)] = theme.accentColor;
	}
	if (theme?.ctaColor) {
		properties["--vegakey-cta-bg"] = theme.ctaColor;
		properties[stylexVariableName(widgetColorInputs.ctaBg)] = theme.ctaColor;
		if (!theme.accentColor) {
			properties["--vegakey-focus-color"] = theme.ctaColor;
			properties[stylexVariableName(widgetColorInputs.focusColor)] = theme.ctaColor;
		}
	}
	if (theme?.ctaForegroundColor) {
		properties["--vegakey-cta-text"] = theme.ctaForegroundColor;
		properties[stylexVariableName(widgetColorInputs.ctaText)] = theme.ctaForegroundColor;
	}
	if (hasCustomThemeSurface(theme)) {
		const surface =
			`color-mix(in srgb, ${widgetColorInputs.background100} 94%, ` +
			`${widgetColorInputs.gray1000} 6%)`;
		properties[stylexVariableName(widgetVars.background200)] = surface;
		properties[stylexVariableName(widgetVars.background300)] = widgetColorInputs.background100;
		properties[stylexVariableName(widgetVars.cardSurface)] = surface;
		properties[stylexVariableName(widgetVars.controlSurface)] = surface;
		properties[stylexVariableName(widgetVars.gray100)] = surface;
		properties[stylexVariableName(widgetVars.gray400)] =
			`color-mix(in srgb, ${surface} 68%, ${widgetColorInputs.gray1000} 32%)`;
		properties[stylexVariableName(widgetVars.gray700)] =
			`color-mix(in srgb, ${widgetColorInputs.background100} 42%, ` +
			`${widgetColorInputs.gray1000} 58%)`;
		properties[stylexVariableName(widgetVars.grayAlpha100)] =
			`color-mix(in srgb, transparent 92%, ${widgetColorInputs.gray1000} 8%)`;
		properties[stylexVariableName(widgetVars.grayAlpha200)] =
			`color-mix(in srgb, transparent 88%, ${widgetColorInputs.gray1000} 12%)`;
		properties[stylexVariableName(widgetVars.grayAlpha400)] =
			`color-mix(in srgb, transparent 86%, ${widgetColorInputs.gray1000} 14%)`;
		properties[stylexVariableName(widgetVars.grayAlpha500)] =
			`color-mix(in srgb, transparent 66%, ${widgetColorInputs.gray1000} 34%)`;
		properties[stylexVariableName(widgetVars.headerSurface)] = widgetColorInputs.background100;
	}

	return Object.assign(properties, vegakeyRadiusProperties(theme?.radius));
}

export function hasCustomThemeSurface(theme: VegakeyAccountLauncherTheme | undefined) {
	return (
		isCustomVariantColor(theme, "backgroundColor") || isCustomVariantColor(theme, "foregroundColor")
	);
}

function isCustomVariantColor(
	theme: VegakeyAccountLauncherTheme | undefined,
	key: "backgroundColor" | "foregroundColor",
) {
	const color = theme?.[key];

	if (!color) {
		return false;
	}

	const defaults = getVariantColorDefaults(theme?.variant);

	if (!defaults) {
		return true;
	}

	return color.toLowerCase() !== defaults[key];
}

function getVariantColorDefaults(variant: VegakeyAccountLauncherTheme["variant"]) {
	if (variant === "dark") {
		return {
			backgroundColor: VEGAKEY_NEUTRALS[1000],
			foregroundColor: VEGAKEY_NEUTRALS[0],
		};
	}

	if (variant === "white") {
		return {
			backgroundColor: VEGAKEY_LIGHT_COLORS.bg,
			foregroundColor: VEGAKEY_LIGHT_COLORS.text,
		};
	}

	return null;
}

function vegakeyRadiusProperties(radius: string | undefined): VegakeyControlProperties {
	if (!radius) {
		return {};
	}

	const presetBaseRadius = {
		xs: VEGAKEY_RADIUS_NUMBERS.xs,
		sm: VEGAKEY_RADIUS_NUMBERS.sm,
		md: VEGAKEY_RADIUS_NUMBERS.md,
		lg: VEGAKEY_RADIUS_NUMBERS.lg,
		xl: VEGAKEY_RADIUS_NUMBERS.xl,
	}[radius];
	const match = radius.match(/^(\d+(?:\.\d+)?)px$/);
	const base = presetBaseRadius ?? (match ? Number(match[1]) : null);

	if (base === null) {
		return {
			"--vegakey-radius-xs": `min(${radius}, ${VEGAKEY_RADII.xs})`,
			"--vegakey-radius-sm": `min(${radius}, ${VEGAKEY_RADII.sm})`,
			"--vegakey-radius-md": `min(${radius}, ${VEGAKEY_RADII.md})`,
			"--vegakey-radius-lg": `min(${radius}, ${VEGAKEY_RADII.lg})`,
			"--vegakey-radius-xl": `min(${radius}, ${VEGAKEY_RADII.cap})`,
			[stylexVariableName(vegakeyVars.radiusXs)]: `min(${radius}, ${VEGAKEY_RADII.xs})`,
			[stylexVariableName(vegakeyVars.radiusSm)]: `min(${radius}, ${VEGAKEY_RADII.sm})`,
			[stylexVariableName(vegakeyVars.radiusMd)]: `min(${radius}, ${VEGAKEY_RADII.md})`,
			[stylexVariableName(vegakeyVars.radiusLg)]: `min(${radius}, ${VEGAKEY_RADII.lg})`,
			[stylexVariableName(vegakeyVars.radiusXl)]: `min(${radius}, ${VEGAKEY_RADII.cap})`,
		};
	}

	const xs = gridRadiusPx(
		Math.min(base * 0.42, VEGAKEY_RADIUS_NUMBERS.xs),
		VEGAKEY_RADIUS_NUMBERS.xs,
	);
	const sm = gridRadiusPx(
		Math.min(base * 0.58, VEGAKEY_RADIUS_NUMBERS.sm),
		VEGAKEY_RADIUS_NUMBERS.sm,
	);
	const md = gridRadiusPx(
		Math.min(base * 0.75, VEGAKEY_RADIUS_NUMBERS.md),
		VEGAKEY_RADIUS_NUMBERS.md,
	);
	const lg = gridRadiusPx(
		Math.min(base * 0.86, VEGAKEY_RADIUS_NUMBERS.lg),
		VEGAKEY_RADIUS_NUMBERS.lg,
	);
	const xl = gridRadiusPx(base);

	return {
		"--vegakey-radius-xs": xs,
		"--vegakey-radius-sm": sm,
		"--vegakey-radius-md": md,
		"--vegakey-radius-lg": lg,
		"--vegakey-radius-xl": xl,
		[stylexVariableName(vegakeyVars.radiusXs)]: xs,
		[stylexVariableName(vegakeyVars.radiusSm)]: sm,
		[stylexVariableName(vegakeyVars.radiusMd)]: md,
		[stylexVariableName(vegakeyVars.radiusLg)]: lg,
		[stylexVariableName(vegakeyVars.radiusXl)]: xl,
	};
}

function vegakeyRadiusVariable(
	radius: Exclude<AccountControlAppearance["radius"], "none" | "pill">,
) {
	return {
		lg: vegakeyVars.radiusLg,
		md: vegakeyVars.radiusMd,
		sm: vegakeyVars.radiusSm,
		xl: vegakeyVars.radiusXl,
	}[radius];
}
