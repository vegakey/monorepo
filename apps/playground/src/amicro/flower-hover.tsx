import * as stylex from "@stylexjs/stylex";
import { VegakeyWorldMark } from "@vegakey/widget";
import type { ReactNode } from "react";
import { flowerHoverStyles as styles } from "./flower-hover.stylex";

/** Brand link with the shared monochrome flower and its pointer-hover spin. */
export function AmicroFlowerLink({
	children,
	className,
	href,
	"aria-label": ariaLabel,
}: {
	children: ReactNode;
	className?: string;
	href: string;
	"aria-label": string;
}) {
	return (
		<a className={className} href={href} aria-label={ariaLabel}>
			<VegakeyWorldMark hoverSpin aria-hidden="true" size={24} {...stylex.props(styles.mark)} />
			{children}
		</a>
	);
}
