// Adapted from the local Halfspan design-system source. See HALFSPAN_SOURCE.txt for provenance.
import { SkeletonBox } from "skullet/react";
import * as stylex from "@stylexjs/stylex";
type StyleXProp = { style?: stylex.StyleXStyles | undefined };
import { styledProps, type StyledProps } from "../styled-props";
import type { ComponentProps } from "react";
import { feedbackStyles } from "./feedback.stylex";
import { useVegakeyTheme } from "../theme";

export type VegakeyStatePanelProps = Omit<ComponentProps<"section">, "className" | "style"> &
	StyledProps & { tone?: "empty" | "error" | undefined };
export function VegakeyStatePanel({
	style,
	xstyle,
	className,
	tone = "empty",
	...props
}: VegakeyStatePanelProps) {
	return (
		<section
			{...props}
			{...styledProps(
				[
					feedbackStyles.panel,
					tone === "error" ? feedbackStyles.errorPanel : feedbackStyles.emptyPanel,
					xstyle,
				],
				className,
				style,
			)}
		/>
	);
}

export type VegakeyStateCopyProps = Omit<ComponentProps<"div">, "className" | "style"> &
	StyledProps;
export function VegakeyStateCopy({ style, xstyle, className, ...props }: VegakeyStateCopyProps) {
	return <div {...props} {...styledProps([feedbackStyles.copy, xstyle], className, style)} />;
}

export type VegakeyStateTextProps = Omit<ComponentProps<"p">, "className" | "style"> & StyledProps;
export function VegakeyStateTitle({ style, xstyle, className, ...props }: VegakeyStateTextProps) {
	return (
		<p
			{...props}
			{...styledProps([feedbackStyles.textBase, feedbackStyles.title, xstyle], className, style)}
		/>
	);
}
export function VegakeyStateText({ style, xstyle, className, ...props }: VegakeyStateTextProps) {
	return (
		<p
			{...props}
			{...styledProps([feedbackStyles.textBase, feedbackStyles.text, xstyle], className, style)}
		/>
	);
}

export type VegakeyInlineMessageProps = VegakeyStateTextProps & { tone: "error" | "success" };
export function VegakeyInlineMessage({
	style,
	xstyle,
	className,
	tone,
	...props
}: VegakeyInlineMessageProps) {
	return (
		<p
			{...props}
			{...styledProps(
				[
					feedbackStyles.textBase,
					tone === "error" ? feedbackStyles.errorText : feedbackStyles.successText,
					xstyle,
				],
				className,
				style,
			)}
		/>
	);
}

export type VegakeySkeletonRowProps = Omit<ComponentProps<"div">, "className" | "style"> &
	StyleXProp & { fillParent?: boolean | undefined };
export function VegakeySkeletonRow({
	fillParent = false,
	style,
	...props
}: VegakeySkeletonRowProps) {
	const theme = useVegakeyTheme();
	return (
		<div
			aria-hidden="true"
			{...props}
			{...stylex.props(
				feedbackStyles.skeleton,
				theme === "light" && feedbackStyles.skeletonLight,
				theme === "dark" && feedbackStyles.skeletonDark,
				fillParent && feedbackStyles.skeletonFill,
				style,
			)}
		>
			<SkeletonBox width="100%" height="100%" radius="var(--vegakey-radius-md)" />
		</div>
	);
}
