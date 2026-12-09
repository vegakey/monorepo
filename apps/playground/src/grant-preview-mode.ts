import type { AccountMode } from "./account-pages";
import type { PlaygroundGrantOptions } from "./grant-examples";

/** Only reviewed policy changes restart the flow and its verified chain time. */
export function grantPreviewKey(options: PlaygroundGrantOptions): string {
	return JSON.stringify([
		options.authority ? [options.authority.kind, options.authority.address] : options.signing,
		options.permission,
		options.duration,
		options.transactionLimit,
		...(options.permission === "sol-recipient-budget" ? [options.recipient ?? ""] : []),
		...(options.keySource ? ["keySource", options.keySource] : []),
	]);
}

export function showsGrantPreview(mode: AccountMode, options?: PlaygroundGrantOptions) {
	return Boolean(
		options &&
		options.permission !== "identity" &&
		["sign-in-review", "email-review", "agent-access"].includes(mode),
	);
}
