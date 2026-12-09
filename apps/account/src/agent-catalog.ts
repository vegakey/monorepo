import { VEGAKEY_AGENT_OPTIONS as AGENT_OPTIONS } from "@vegakey/design-system/react";

export { AGENT_OPTIONS };

/** Infer only the initial setup hint without changing or validating the request. */
export function initialAgentForRequest(request: string): string {
	if (!request.trim()) return "claude";
	try {
		const parsed: unknown = JSON.parse(request);
		if (
			typeof parsed !== "object" ||
			parsed === null ||
			!("name" in parsed) ||
			typeof parsed.name !== "string"
		)
			return "claude";
		const name = parsed.name.trim().toLowerCase();
		if (name === "claude" || name === "claude-code" || name === "claude code") return "claude";
		return (
			AGENT_OPTIONS.find((option) => option.value === name || option.label.toLowerCase() === name)
				?.value ?? "other"
		);
	} catch {
		return "claude";
	}
}
