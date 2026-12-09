import * as stylex from "@stylexjs/stylex";
import { codeTokenStyles } from "./code-highlight.stylex";
import type { ReactNode } from "react";

type CodeTokenKind =
	| "comment"
	| "function"
	| "keyword"
	| "literal"
	| "number"
	| "property"
	| "punctuation"
	| "string";

const codeKeywords = new Set([
	"async",
	"await",
	"const",
	"else",
	"export",
	"from",
	"function",
	"if",
	"import",
	"let",
	"new",
	"return",
	"throw",
]);
const codeLiterals = new Set(["false", "null", "true", "undefined"]);
const codeTokenPattern =
	/(\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][\w$]*\b|[{}[\](),.;:=])/g;

export function highlightVegakeyCode(source: string): ReactNode[] {
	const highlighted: ReactNode[] = [];
	let cursor = 0;

	for (const match of source.matchAll(codeTokenPattern)) {
		const token = match[0];
		const index = match.index ?? cursor;

		if (index > cursor) {
			highlighted.push(source.slice(cursor, index));
		}

		const kind = getCodeTokenKind(token, source.slice(index + token.length));
		highlighted.push(
			kind ? (
				<span
					className={`syntax-${kind} ${stylex.props(codeTokenStyles[kind]).className}`}
					data-code-token={kind}
					key={`${index}-${kind}`}
				>
					{token}
				</span>
			) : (
				token
			),
		);
		cursor = index + token.length;
	}

	if (cursor < source.length) {
		highlighted.push(source.slice(cursor));
	}

	return highlighted;
}

function getCodeTokenKind(token: string, followingSource: string): CodeTokenKind | null {
	if (token.startsWith("//") || token.startsWith("/*")) {
		return "comment";
	}

	if (token.startsWith('"') || token.startsWith("'") || token.startsWith("`")) {
		return /^\s*:/.test(followingSource) ? "property" : "string";
	}

	if (codeKeywords.has(token)) {
		return "keyword";
	}

	if (codeLiterals.has(token)) {
		return "literal";
	}

	if (/^\d/.test(token)) {
		return "number";
	}

	if (/^[A-Za-z_$]/.test(token)) {
		if (/^\s*(?::|=(?!=|>))/.test(followingSource)) {
			return "property";
		}

		return /^\s*\(/.test(followingSource) ? "function" : null;
	}

	return "punctuation";
}
