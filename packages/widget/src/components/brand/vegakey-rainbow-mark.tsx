/**
 * Adapted from Amicro GlowButton by Syed Subhan Uddin (MIT).
 * Upstream commit: fa5f8ffbe39537a8db191806066b8773c47c82e9.
 * See amicro.LICENSE in this directory.
 */
import * as stylex from "@stylexjs/stylex";
import { VEGAKEY_WORLD_MARK_SVG } from "@vegakey/design-system";
import { forwardRef, type CSSProperties } from "react";
import { VegakeyWorldMark } from "./vegakey-world-mark";
import { rainbowMarkStyles as styles } from "./vegakey-rainbow-mark.stylex";

const flowerMask = `url("data:image/svg+xml,${encodeURIComponent(VEGAKEY_WORLD_MARK_SVG)}")`;

export const VegakeyRainbowMark = forwardRef<
	HTMLSpanElement,
	{ active?: boolean; size?: number | string; className?: string; style?: CSSProperties }
>(function VegakeyRainbowMark({ active = false, size = 24, className, style }, ref) {
	return (
		<span
			className={[stylex.props(styles.mark).className, className].filter(Boolean).join(" ")}
			style={{ height: size, width: size, ...style }}
			aria-hidden="true"
			data-vegakey-rainbow-mark=""
			ref={ref}
		>
			<VegakeyWorldMark size={size} {...stylex.props(styles.base)} />
			<span {...stylex.props(styles.mask(flowerMask), active && styles.visible)}>
				<span {...stylex.props(styles.rainbow, active && styles.cycling)} />
			</span>
		</span>
	);
});
