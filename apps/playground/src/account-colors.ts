import { VEGAKEY_ACCENTS, VEGAKEY_BRAND, VEGAKEY_NEUTRALS } from "@vegakey/design-system";

const defaultAccountButtonColor = {
	id: "glass",
	label: "Glass",
	color: "#ffffff",
	foreground: "#ffffff",
	material: "glass",
} as const;

/** Explicit visual presets only. Glass is the playground's default launcher. */
export const accountButtonColors = [
	{ id: "white", label: "White", color: "#ffffff", foreground: "#0a0a0a", material: "flat" },
	{ id: "black", label: "Black", color: "#0a0a0a", foreground: "#ffffff", material: "flat" },
	{
		id: "gray",
		label: "Grey",
		color: VEGAKEY_NEUTRALS[600],
		foreground: "#ffffff",
		material: "flat",
	},
	defaultAccountButtonColor,
	{
		id: "blue",
		label: "Vegakey blue",
		color: VEGAKEY_BRAND.color,
		foreground: "#ffffff",
		material: "flat",
	},
	...Object.entries(VEGAKEY_ACCENTS).map(([id, color]) => ({
		id,
		label: id[0]!.toUpperCase() + id.slice(1),
		color,
		foreground: "#0a0a0a",
		material: "flat" as const,
	})),
] as const;

export function accountButtonColor(id: string | null) {
	return accountButtonColors.find((option) => option.id === id) ?? defaultAccountButtonColor;
}
