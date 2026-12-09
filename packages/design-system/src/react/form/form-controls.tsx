// Adapted from the local Halfspan design-system source. See HALFSPAN_SOURCE.txt for provenance.
import { useControlStyles } from "../theme";
import { styledProps, type StyledProps } from "../styled-props";
import type { ComponentProps } from "react";
import {
	VegakeyControlSurface,
	type VegakeyControlShape,
} from "../control-surface/vegakey-control-surface";
import { formControlStyles } from "./form-controls.stylex";

export type VegakeyFormLabelProps = Omit<ComponentProps<"label">, "className" | "style"> &
	StyledProps;
export function VegakeyFormLabel({ xstyle, className, style, ...props }: VegakeyFormLabelProps) {
	const controls = useControlStyles();
	return (
		<label
			{...props}
			{...styledProps([controls.label, formControlStyles.label, xstyle], className, style)}
		/>
	);
}

export type VegakeyInputShellProps = Omit<ComponentProps<"div">, "className" | "style"> &
	StyledProps & {
		controlContinuousRadius?: number | undefined;
		controlRadius?: number | undefined;
		controlShape?: VegakeyControlShape | undefined;
		controlSurface?: boolean | undefined;
	};
export function VegakeyInputShell({
	children,
	controlContinuousRadius,
	controlRadius,
	controlShape,
	controlSurface = false,
	xstyle,
	className,
	style,
	...props
}: VegakeyInputShellProps) {
	const controls = useControlStyles();
	return (
		<div
			data-vegakey-input-shell=""
			data-vegakey-control-host={controlSurface ? "" : undefined}
			data-input-shell="true"
			{...props}
			{...styledProps(
				[
					controlSurface && controls.host,
					controls.inputShell,
					formControlStyles.inputShell,
					controlShape === "pill" && formControlStyles.pill,
					xstyle,
				],
				className,
				style,
			)}
		>
			{controlSurface ? (
				<VegakeyControlSurface
					continuousRadius={controlContinuousRadius}
					material="recessed"
					radius={controlRadius}
					shape={controlShape}
				/>
			) : null}
			{children}
		</div>
	);
}

export type VegakeyInputProps = Omit<ComponentProps<"input">, "className" | "style"> & StyledProps;
export function VegakeyInput({ xstyle, className, style, ...props }: VegakeyInputProps) {
	const controls = useControlStyles();
	return (
		<input
			data-vegakey-input=""
			{...props}
			{...styledProps([controls.input, formControlStyles.input, xstyle], className, style)}
		/>
	);
}

export type VegakeyOptionalBadgeProps = Omit<ComponentProps<"span">, "className" | "style"> &
	StyledProps;
export function VegakeyOptionalBadge({
	xstyle,
	className,
	style,
	...props
}: VegakeyOptionalBadgeProps) {
	return (
		<span
			{...props}
			{...styledProps([formControlStyles.optionalBadge, xstyle], className, style)}
		/>
	);
}
