import { memo, type SVGProps } from "react";
import { VEGAKEY_ICON_RULES } from "./icon-rules";

export interface DepositIconProps extends Omit<SVGProps<SVGSVGElement>, "width" | "height"> {
	size?: number | string;
	title?: string;
}

/** An incoming arrow enters a wallet, with the open rim kept clear of the arrow. */
export const DepositIcon = memo(function DepositIcon({
	size = VEGAKEY_ICON_RULES.sizes.default,
	title,
	...props
}: DepositIconProps) {
	return (
		<svg
			{...props}
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={VEGAKEY_ICON_RULES.strokeWidth}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden={!title}
			aria-label={title}
			role={title ? "img" : undefined}
			focusable="false"
			data-vegakey-icon="deposit"
		>
			<path d="M12 3v10m-4-4 4 4 4-4" />
			<path d="M7 8H6a3 3 0 0 0-3 3v7a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3v-7a3 3 0 0 0-3-3h-1" />
			<path d="M21 14h-3a2 2 0 0 0 0 4h3" />
		</svg>
	);
});
