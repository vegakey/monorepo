import { memo, type SVGProps } from "react";
import { VEGAKEY_ICON_RULES } from "./icon-rules";

export interface SendIconProps extends Omit<SVGProps<SVGSVGElement>, "width" | "height"> {
	size?: number | string;
	title?: string;
}

/** The deposit wallet's companion: an arrow leaves the open rim toward its recipient. */
export const SendIcon = memo(function SendIcon({
	size = VEGAKEY_ICON_RULES.sizes.default,
	title,
	...props
}: SendIconProps) {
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
			data-vegakey-icon="send"
		>
			<path d="m12 12 9-9m-7 0h7v7" />
			<path d="M7 8H6a3 3 0 0 0-3 3v7a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3v-5" />
			<path d="M21 14h-3a2 2 0 0 0 0 4h3" />
		</svg>
	);
});
