// Adapted from the local Halfspan design-system source. See HALFSPAN_SOURCE.txt for provenance.
"use client";
import * as stylex from "@stylexjs/stylex";
import { styledProps } from "../styled-props";

import { useId, useLayoutEffect, useRef, useState } from "react";

import {
	VEGAKEY_CONTROL_HEIGHT,
	VEGAKEY_SUPERELLIPSE_EXPONENT,
	VEGAKEY_SUPERELLIPSE_SMOOTHING,
	vegakeyControlRadius,
	vegakeyPillPath,
	vegakeySuperellipsePath,
} from "./superellipse";

const styles = stylex.create({
	layer: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, pointerEvents: "none" },
	fade: {
		transitionProperty: "opacity",
		transitionDuration: "var(--duration-micro, 80ms)",
		transitionTimingFunction: "var(--ease-smooth-out, cubic-bezier(0.22, 1, 0.36, 1))",
	},
	root: {
		boxSizing: "border-box",
		zIndex: -1,
		opacity: "var(--vegakey-control-surface-opacity, 1)",
	},
	radius: (radius: number) => ({ borderRadius: radius }),
	stroke: (color: string, width: number) => ({
		borderStyle: "solid",
		borderColor: color,
		borderWidth: width,
	}),
	shadow: (shadow: string) => ({ boxShadow: shadow }),
	filter: (filter: string) => ({ filter }),
	glass: {
		backdropFilter: "var(--vegakey-control-glass-filter, blur(16px) saturate(140%))",
		WebkitBackdropFilter: "var(--vegakey-control-glass-filter, blur(16px) saturate(140%))",
	},
	interaction: {
		backgroundColor: "var(--vegakey-control-state-overlay, transparent)",
		opacity: "var(--vegakey-control-state-opacity, 0)",
	},
	clipped: (path: string) => ({ clipPath: path, WebkitClipPath: path }),
	rounded: { borderRadius: "inherit" },
	svg: { display: "block" },
});

export type VegakeyControlMaterial = "flat" | "glass" | "raised" | "recessed";
export type VegakeyControlShape = "continuous" | "pill";
export type VegakeyControlTone = "action" | "surface";

export interface VegakeyControlSurfaceProps {
	readonly continuousRadius?: number | undefined;
	readonly inheritRadius?: boolean | undefined;
	readonly material: VegakeyControlMaterial;
	readonly radius?: number | undefined;
	readonly shape?: VegakeyControlShape | undefined;
	readonly strokeWidth?: number | undefined;
	readonly tone?: VegakeyControlTone | undefined;
}

interface ControlSize {
	readonly height: number;
	readonly width: number;
}

export function VegakeyControlSurface({
	continuousRadius,
	inheritRadius = false,
	material,
	radius,
	shape = "continuous",
	strokeWidth = 2,
	tone = "surface",
}: VegakeyControlSurfaceProps) {
	const rootRef = useRef<HTMLSpanElement>(null);
	const [size, setSize] = useState<ControlSize>({ height: 0, width: 0 });
	const id = useId().replaceAll(":", "");
	const usesInheritedRadius =
		inheritRadius && radius === undefined && continuousRadius === undefined;

	useLayoutEffect(() => {
		if ((radius !== undefined || usesInheritedRadius) && continuousRadius === undefined) return;

		const root = rootRef.current;
		if (!root) return;

		const measure = () => {
			const next = { height: root.offsetHeight, width: root.offsetWidth };
			setSize((current) =>
				current.height === next.height && current.width === next.width ? current : next,
			);
		};

		measure();
		if (typeof ResizeObserver === "undefined") return;

		const observer = new ResizeObserver(measure);
		observer.observe(root);
		return () => observer.disconnect();
	}, [continuousRadius, radius, usesInheritedRadius]);

	const { height, width } = size;
	const hasExplicitRadius =
		radius !== undefined || continuousRadius !== undefined || usesInheritedRadius;
	const resolvedRadius =
		continuousRadius ??
		radius ??
		vegakeyControlRadius(Math.min(height || VEGAKEY_CONTROL_HEIGHT, VEGAKEY_CONTROL_HEIGHT));
	const path =
		(!hasExplicitRadius || continuousRadius !== undefined) && width > 0 && height > 0
			? shape === "pill"
				? vegakeyPillPath(width, height)
				: vegakeySuperellipsePath({
						exponent: VEGAKEY_SUPERELLIPSE_EXPONENT,
						height,
						radius: resolvedRadius,
						smoothing: VEGAKEY_SUPERELLIPSE_SMOOTHING,
						width,
					})
			: "";
	const clipPath = `path("${path}")`;
	const clipId = `vegakey-control-clip-${id}`;
	const raised = material === "raised";
	const glass = material === "glass";
	const recessed = material === "recessed";
	const surfaceFilter = raised
		? "var(--vegakey-control-raised-shadow, var(--vegakey-shadow-control-raised, drop-shadow(0 0 0.5px rgba(10,10,10,0.12)) drop-shadow(0 1px 2px rgba(10,10,10,0.10))))"
		: glass
			? "var(--vegakey-control-glass-shadow, var(--vegakey-shadow-glass, drop-shadow(0 0 0.5px rgba(10,10,10,0.10)) drop-shadow(0 8px 24px rgba(10,10,10,0.10))))"
			: undefined;
	const surfaceFill = raised
		? "var(--vegakey-control-raised-fill, #ffffff)"
		: glass
			? "var(--vegakey-control-glass-fill, color-mix(in srgb, #ffffff 78%, transparent))"
			: recessed
				? "var(--vegakey-control-recessed-fill, var(--vegakey-surface, #f1f2f3))"
				: "var(--vegakey-control-flat-fill, transparent)";
	const surfaceStroke = raised
		? "var(--vegakey-control-raised-stroke, transparent)"
		: glass
			? "var(--vegakey-control-glass-stroke, transparent)"
			: recessed
				? "var(--vegakey-control-recessed-stroke, rgba(10,10,10,0.10))"
				: material === "flat"
					? "var(--vegakey-control-flat-stroke, transparent)"
					: "transparent";
	const surfaceInsetShadow = raised
		? "var(--vegakey-control-raised-inset, none)"
		: recessed
			? "var(--vegakey-control-recessed-shadow, inset 0 1px 2px rgba(10,10,10,0.06))"
			: undefined;

	return (
		<span
			aria-hidden="true"
			data-vegakey-control-material={material}
			data-vegakey-control-shape={shape}
			data-vegakey-control-surface=""
			data-vegakey-control-surface-ready={path || hasExplicitRadius ? "" : undefined}
			data-vegakey-control-tone={tone}
			ref={rootRef}
			{...styledProps(
				[
					styles.layer,
					styles.fade,
					styles.root,
					usesInheritedRadius ? styles.rounded : styles.radius(resolvedRadius),
					hasExplicitRadius && !path && styles.stroke(surfaceStroke, strokeWidth / 2),
					!path && surfaceInsetShadow && styles.shadow(surfaceInsetShadow),
					surfaceFilter && styles.filter(surfaceFilter),
				],
				undefined,
				{ background: path ? "transparent" : surfaceFill },
			)}
		>
			{path ? (
				<>
					<span
						data-vegakey-control-surface-body=""
						{...styledProps(
							[
								styles.layer,
								styles.clipped(clipPath),
								glass && styles.glass,
								surfaceInsetShadow && styles.shadow(surfaceInsetShadow),
							],
							undefined,
							{ background: surfaceFill },
						)}
					/>
					<span
						data-vegakey-control-surface-layer="interaction-state"
						{...stylex.props(
							styles.layer,
							styles.fade,
							styles.interaction,
							styles.clipped(clipPath),
						)}
					/>
					<svg
						data-vegakey-control-surface-svg=""
						height={height}
						{...stylex.props(styles.layer, styles.svg)}
						viewBox={`0 0 ${width} ${height}`}
						width={width}
					>
						<clipPath id={clipId}>
							<path d={path} />
						</clipPath>
						<path
							clipPath={`url(#${clipId})`}
							d={path}
							data-vegakey-control-surface-path=""
							fill="none"
							stroke={surfaceStroke}
							strokeWidth={strokeWidth}
						/>
					</svg>
				</>
			) : hasExplicitRadius ? (
				<span
					data-vegakey-control-surface-layer="interaction-state"
					{...stylex.props(styles.layer, styles.fade, styles.interaction, styles.rounded)}
				/>
			) : null}
		</span>
	);
}
