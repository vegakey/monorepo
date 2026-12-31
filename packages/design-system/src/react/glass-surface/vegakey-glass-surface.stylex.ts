// Adapted from the local Halfspan design-system source. See HALFSPAN_SOURCE.txt for provenance.
import * as stylex from "@stylexjs/stylex";

const frosted = "@supports ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)))";
const reduced = "@media (prefers-reduced-transparency: reduce)";
const contrast = "@media (prefers-contrast: more)";
const forced = "@media (forced-colors: active)";
const rim =
	"@supports ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) and ((mask-composite: exclude) or (-webkit-mask-composite: xor))";

export const glassSurfaceStyles = stylex.create({
	base: {
		backgroundColor: "var(--vegakey-glass-solid, #ffffff)",
		borderColor: {
			default: "var(--vegakey-glass-border, rgb(17 17 20 / 12%))",
			"@media (prefers-contrast: more)": "currentColor",
			"@media (forced-colors: active)": "CanvasText",
		},
		borderStyle: "solid",
		borderWidth: "var(--vegakey-control-border-width, 1px)",
		boxShadow: {
			default:
				"var(--vegakey-glass-shadow, inset 0 1px 0 rgb(255 255 255 / 60%), 0 8px 24px rgb(10 10 10 / 10%))",
			"@media (prefers-contrast: more)": "none",
			"@media (forced-colors: active)": "none",
		},
		boxSizing: "border-box",
		color: {
			default: "var(--vegakey-text, #0c0c14)",
			"@media (forced-colors: active)": "CanvasText",
		},
		minWidth: 0,
		position: "relative",
		"::before": {
			content: {
				default: "none",
				[rim]: { default: '""', [reduced]: "none", [contrast]: "none", [forced]: "none" },
			},
			position: "absolute",
			inset: 0,
			borderRadius: "inherit",
			padding: 1,
			pointerEvents: "none",
			backgroundImage:
				"var(--vegakey-glass-rim, linear-gradient(135deg, rgb(255 255 255 / 70%), rgb(255 255 255 / 5%) 45%, rgb(255 255 255 / 40%)))",
			maskImage: "linear-gradient(#fff 0 0), linear-gradient(#fff 0 0)",
			maskClip: "content-box, border-box",
			maskComposite: "exclude",
			WebkitMaskImage: "linear-gradient(#fff 0 0), linear-gradient(#fff 0 0)",
			WebkitMaskClip: "content-box, border-box",
			WebkitMaskComposite: "xor",
		},
	},
	regular: {
		backgroundImage: {
			default: "none",
			[frosted]: {
				default: "var(--vegakey-glass-sheen, none)",
				[reduced]: "none",
				[contrast]: "none",
				[forced]: "none",
			},
		},
		backgroundColor: {
			default: "var(--vegakey-glass-solid, #ffffff)",
			[frosted]: {
				default: "var(--vegakey-glass-fill, rgb(255 255 255 / 30%))",
				[reduced]: "var(--vegakey-glass-solid, #ffffff)",
				[contrast]: "var(--vegakey-glass-solid, #ffffff)",
				[forced]: "Canvas",
			},
			"@media (forced-colors: active)": "Canvas",
		},
		backdropFilter: {
			default: "none",
			[frosted]: {
				default: "var(--vegakey-glass-filter, blur(12px) saturate(125%))",
				[reduced]: "none",
				[contrast]: "none",
				[forced]: "none",
			},
		},
		WebkitBackdropFilter: {
			default: "none",
			[frosted]: {
				default: "var(--vegakey-glass-filter, blur(12px) saturate(125%))",
				[reduced]: "none",
				[contrast]: "none",
				[forced]: "none",
			},
		},
	},
	strong: {
		backgroundImage: {
			default: "none",
			[frosted]: {
				default: "var(--vegakey-glass-sheen, none)",
				[reduced]: "none",
				[contrast]: "none",
				[forced]: "none",
			},
		},
		backgroundColor: {
			default: "var(--vegakey-glass-solid, #ffffff)",
			[frosted]: {
				default: "var(--vegakey-glass-strong-fill, rgb(255 255 255 / 52%))",
				[reduced]: "var(--vegakey-glass-solid, #ffffff)",
				[contrast]: "var(--vegakey-glass-solid, #ffffff)",
				[forced]: "Canvas",
			},
			"@media (forced-colors: active)": "Canvas",
		},
		backdropFilter: {
			default: "none",
			[frosted]: {
				default: "var(--vegakey-glass-strong-filter, blur(16px) saturate(125%))",
				[reduced]: "none",
				[contrast]: "none",
				[forced]: "none",
			},
		},
		WebkitBackdropFilter: {
			default: "none",
			[frosted]: {
				default: "var(--vegakey-glass-strong-filter, blur(16px) saturate(125%))",
				[reduced]: "none",
				[contrast]: "none",
				[forced]: "none",
			},
		},
	},
	opaque: {
		backgroundImage: "none",
		backgroundColor: {
			default: "var(--vegakey-glass-solid, #ffffff)",
			"@media (forced-colors: active)": "Canvas",
		},
		backdropFilter: "none",
		WebkitBackdropFilter: "none",
		"::before": { content: "none" },
	},
	surface: { borderRadius: "var(--vegakey-radius-xl, 24px)" },
	menu: { borderRadius: "var(--vegakey-radius-menu, 16px)" },
	pill: { borderRadius: "var(--vegakey-radius-pill, 9999px)" },
});
