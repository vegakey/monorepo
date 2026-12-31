/** Shared appearance contract for account launchers and their measured controls. */
export type VegakeyAccountButtonRadius = "none" | "sm" | "md" | "lg" | "xl" | "pill";
export type VegakeyAccountButtonSize = "xs" | "sm" | "md" | "lg";
export type VegakeyAccountButtonVariant = "solid" | "outline" | "soft";

export interface VegakeyAccountLauncherTheme {
	readonly accentColor?: string | undefined;
	readonly backgroundColor?: string | undefined;
	readonly borderColor?: string | undefined;
	readonly ctaColor?: string | undefined;
	readonly ctaForegroundColor?: string | undefined;
	readonly foregroundColor?: string | undefined;
	readonly mutedColor?: string | undefined;
	readonly radius?: string | undefined;
	readonly variant?: "dark" | "default" | "glass" | "white" | undefined;
}

export interface AccountControlAppearance {
	readonly radius: VegakeyAccountButtonRadius;
	readonly size: VegakeyAccountButtonSize;
	readonly variant: VegakeyAccountButtonVariant;
}
