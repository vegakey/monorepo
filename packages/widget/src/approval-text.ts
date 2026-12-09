/** Make invisible formatting explicit without changing the signed message bytes. */
export function displayVegakeyApprovalText(text: string): string {
	return text
		.replace(/\\/gu, "\\\\")
		.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (character) =>
			character === "\n"
				? character
				: `\\u${character.codePointAt(0)!.toString(16).padStart(4, "0")}`,
		);
}
