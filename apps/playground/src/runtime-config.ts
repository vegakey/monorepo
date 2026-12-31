export type VegakeyRuntimeService = "account" | "api" | "checkout" | "mcp" | "playground" | "store";

export function vegakeyRuntimeOrigin(service: VegakeyRuntimeService): string | undefined {
	if (typeof document === "undefined") return undefined;
	const value = document.documentElement.getAttribute(`data-vegakey-${service}-origin`)?.trim();
	if (!value) return undefined;
	try {
		return new URL(value).origin;
	} catch {
		return undefined;
	}
}
