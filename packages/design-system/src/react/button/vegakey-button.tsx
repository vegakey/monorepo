// Adapted from the local Halfspan design-system source. See HALFSPAN_SOURCE.txt for provenance.
import { useControlStyles } from "../theme";
import { styledProps, type StyledProps } from "../styled-props";
import { type ComponentPropsWithoutRef, forwardRef } from "react";
import {
	VegakeyControlSurface,
	type VegakeyControlShape,
	type VegakeyControlTone,
} from "../control-surface/vegakey-control-surface";
import { buttonStyles } from "./vegakey-button.stylex";

export type VegakeyButtonVariant = "muted" | "neutral" | "primary" | "quiet" | "secondary" | "text";

export type VegakeyButtonProps = Omit<ComponentPropsWithoutRef<"button">, "className" | "style"> &
	StyledProps & {
		controlContinuousRadius?: number | undefined;
		controlRadius?: number | undefined;
		controlShape?: VegakeyControlShape | undefined;
		controlSurface?: boolean | undefined;
		controlTone?: VegakeyControlTone | undefined;
		fullWidth?: boolean | undefined;
		nativeStyle?: import("react").CSSProperties | undefined;
		sound?: "default" | "none" | undefined;
		variant?: VegakeyButtonVariant | undefined;
	};

export const VegakeyButton = forwardRef<HTMLButtonElement, VegakeyButtonProps>(
	function VegakeyButton(
		{
			children,
			className,
			controlContinuousRadius,
			controlRadius,
			controlShape = "continuous",
			controlSurface = false,
			controlTone = "surface",
			disabled,
			fullWidth = false,
			nativeStyle,
			xstyle,
			sound = "default",
			style,
			type = "button",
			variant = "primary",
			...props
		},
		ref,
	) {
		const controls = useControlStyles();
		const styleProps = styledProps(
			[
				controls.button,
				controlSurface && controls.host,
				buttonStyles.base,
				buttonStyles[variant],
				controlShape === "pill" && buttonStyles.pill,
				controlSurface && buttonStyles.controlSurface,
				fullWidth && buttonStyles.fullWidth,
				xstyle,
				buttonStyles.forcedColors,
			],
			className,
			style,
			nativeStyle,
		);

		return (
			<button
				{...styleProps}
				{...props}
				data-vegakey-button=""
				data-vegakey-button-variant={variant}
				data-vegakey-control-host={controlSurface ? "" : undefined}
				data-vegakey-control-shape={controlSurface ? controlShape : undefined}
				data-vegakey-control-tone={controlSurface ? controlTone : undefined}
				disabled={disabled}
				ref={ref}
				type={type}
				data-cuelume-press={sound === "default" ? "press" : undefined}
				data-cuelume-release={sound === "default" ? "release" : undefined}
			>
				{controlSurface ? (
					<VegakeyControlSurface
						continuousRadius={controlContinuousRadius}
						inheritRadius={controlShape === "pill"}
						material="raised"
						radius={controlRadius}
						shape={controlShape}
						tone={controlTone}
					/>
				) : null}
				{children}
			</button>
		);
	},
);

type VegakeyButtonLinkProps = Omit<ComponentPropsWithoutRef<"a">, "className" | "style"> &
	StyledProps &
	Pick<
		VegakeyButtonProps,
		| "controlContinuousRadius"
		| "controlRadius"
		| "controlShape"
		| "controlSurface"
		| "controlTone"
		| "variant"
	> & { href: string };

export const VegakeyButtonLink = forwardRef<HTMLAnchorElement, VegakeyButtonLinkProps>(
	function VegakeyButtonLink(
		{
			href,
			variant = "primary",
			controlContinuousRadius,
			controlRadius,
			controlShape = "continuous",
			controlSurface = false,
			controlTone = "surface",
			className,
			xstyle,
			style,
			children,
			...props
		},
		ref,
	) {
		const controls = useControlStyles();
		return (
			<a
				{...props}
				{...styledProps(
					[
						controls.button,
						controlSurface && controls.host,
						buttonStyles.base,
						buttonStyles[variant],
						buttonStyles.link,
						controlShape === "pill" && buttonStyles.pill,
						controlSurface && buttonStyles.controlSurface,
						buttonStyles.forcedColors,
						xstyle,
					],
					className,
					style,
				)}
				data-vegakey-button=""
				data-vegakey-button-variant={variant}
				data-vegakey-control-host={controlSurface ? "" : undefined}
				data-vegakey-control-shape={controlSurface ? controlShape : undefined}
				data-vegakey-control-tone={controlSurface ? controlTone : undefined}
				href={href}
				ref={ref}
			>
				{controlSurface && (
					<VegakeyControlSurface
						continuousRadius={controlContinuousRadius}
						inheritRadius={controlShape === "pill"}
						material="raised"
						radius={controlRadius}
						shape={controlShape}
						tone={controlTone}
					/>
				)}
				{children}
			</a>
		);
	},
);
