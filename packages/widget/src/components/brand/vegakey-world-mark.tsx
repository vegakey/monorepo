import { VEGAKEY_WORLD_MARK } from "@vegakey/design-system";
import * as stylex from "@stylexjs/stylex";
import { forwardRef, useId, type SVGProps } from "react";
import { worldMarkStyles as s } from "./vegakey-world-mark.stylex";

export interface VegakeyWorldMarkProps extends Omit<SVGProps<SVGSVGElement>, "height" | "width"> {
	size?: number | string;
	/** Decorative pointer-hover spin for header marks. Off for launchers by default. */
	hoverSpin?: boolean;
	/** Loading motion rotates the petals around a stationary center cutout. */
	spinning?: boolean;
}

/** The canonical Vegakey flower mark, inheriting the caller’s foreground color. */
export const VegakeyWorldMark = forwardRef<SVGSVGElement, VegakeyWorldMarkProps>(
	function VegakeyWorldMark(
		{ size = 24, hoverSpin = false, spinning = false, className, style, ...props },
		ref,
	) {
		const maskId = useId();
		const numericSize = typeof size === "number" ? size : undefined;
		const tokenSizeStyle =
			typeof size === "string" ? { height: size, width: size, ...style } : style;

		return (
			<svg
				{...props}
				className={
					[className, stylex.props(hoverSpin && s.hoverSpin, spinning && s.loadingMark).className]
						.filter(Boolean)
						.join(" ") || undefined
				}
				data-vegakey-world-mark=""
				data-vegakey-hover-spin={hoverSpin ? "" : undefined}
				data-vegakey-spinning={spinning ? "" : undefined}
				fill="none"
				focusable="false"
				height={numericSize}
				ref={ref}
				style={tokenSizeStyle}
				viewBox={VEGAKEY_WORLD_MARK.viewBox}
				width={numericSize}
				xmlns="http://www.w3.org/2000/svg"
			>
				<defs>
					<mask id={maskId} maskUnits="userSpaceOnUse" x="-50" y="-50" width="200" height="200">
						<rect x="-50" y="-50" width="200" height="200" fill="white" />
						<rect {...VEGAKEY_WORLD_MARK.centerCutout} fill="black" data-vegakey-flower-center="" />
					</mask>
				</defs>
				<g mask={spinning ? `url(#${maskId})` : undefined}>
					<g {...stylex.props(spinning && s.spinning)} data-vegakey-flower-petals="">
						{(spinning ? VEGAKEY_WORLD_MARK.petalPaths : VEGAKEY_WORLD_MARK.paths).map((path) => (
							<path d={path} fill="currentColor" key={path} />
						))}
					</g>
				</g>
			</svg>
		);
	},
);
