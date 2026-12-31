// Adapted from Halfspan's styled-props helper. See HALFSPAN_SOURCE.txt for provenance.
import * as stylex from "@stylexjs/stylex";
import type { CSSProperties } from "react";

export type XStyle = stylex.StyleXArray<
	| false
	| null
	| undefined
	| stylex.CompiledStyles
	| readonly [stylex.CompiledStyles, stylex.InlineStyles]
>;

/** `style` accepts the legacy StyleX API as well as Halfspan's native CSS API. */
export type StyledProps = {
	xstyle?: XStyle | undefined;
	className?: string | undefined;
	style?: CSSProperties | stylex.StyleXStyles | undefined;
};

function isLegacyStyle(value: StyledProps["style"]): value is stylex.StyleXStyles {
	return Array.isArray(value) || Boolean(value && typeof value === "object" && "$$css" in value);
}

export function styledProps(
	styles: XStyle,
	className?: string,
	nativeStyle?: StyledProps["style"],
	legacyNativeStyle?: CSSProperties,
): { className?: string | undefined; style?: CSSProperties | undefined } {
	const legacy = isLegacyStyle(nativeStyle);
	const compiled = stylex.props(styles, legacy ? nativeStyle : undefined);
	const css = legacy ? legacyNativeStyle : { ...nativeStyle, ...legacyNativeStyle };
	return {
		...compiled,
		...(className && { className: [compiled.className, className].filter(Boolean).join(" ") }),
		...(css && { style: { ...compiled.style, ...css } }),
	};
}
