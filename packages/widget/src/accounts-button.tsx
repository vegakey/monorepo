import { VegakeyButton, type VegakeyButtonProps } from "@vegakey/design-system/react";
import { forwardRef } from "react";
import { accountStyles as s } from "./accounts.stylex";
import { useAccountRounding } from "./accounts-rounding";

/** Paint account controls with the shared measured shape in every browser. */
export const AccountButton = forwardRef<HTMLButtonElement, VegakeyButtonProps>(
	function AccountButton(props, ref) {
		const rounding = useAccountRounding();
		return (
			<VegakeyButton
				ref={ref}
				controlSurface={props.variant !== "text"}
				controlContinuousRadius={rounding.radius}
				controlShape={rounding.shape}
				{...props}
				xstyle={[props.xstyle, props.variant !== "text" && s.measuredControl]}
			/>
		);
	},
);
