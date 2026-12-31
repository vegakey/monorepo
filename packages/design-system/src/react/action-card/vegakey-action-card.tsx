// Adapted from the local Halfspan design-system source. See HALFSPAN_SOURCE.txt for provenance.
import { useControlStyles } from "../theme";
import { styledProps, type StyledProps } from "../styled-props";
import type { ComponentProps } from "react";

import {
	VegakeyControlSurface,
	type VegakeyControlTone,
} from "../control-surface/vegakey-control-surface";
import { actionCardStyles } from "./vegakey-action-card.stylex";

export type VegakeyActionCardProps = Omit<ComponentProps<"a">, "className" | "style"> &
	StyledProps & {
		readonly controlRadius?: number | undefined;
		readonly controlTone?: VegakeyControlTone | undefined;
	};

export function VegakeyActionCard({
	children,
	className,
	controlRadius = 24,
	controlTone = "surface",
	style,
	xstyle,
	...props
}: VegakeyActionCardProps) {
	const controls = useControlStyles();
	const rootStyle = styledProps([controls.host, actionCardStyles.base, xstyle], className, style);
	return (
		<a
			{...rootStyle}
			{...props}
			data-vegakey-action-card=""
			data-vegakey-control-host=""
			data-vegakey-control-tone={controlTone}
		>
			<VegakeyControlSurface material="raised" radius={controlRadius} tone={controlTone} />
			{children}
		</a>
	);
}
