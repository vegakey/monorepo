// Adapted from the local Halfspan design-system source. See HALFSPAN_SOURCE.txt for provenance.
import * as stylex from "@stylexjs/stylex";

export const feedbackStyles = stylex.create({
	skeletonFill: {
		height: "100%",
		minHeight: 0,
		width: "100%",
	},
	skeleton: {
		// Resolve semantic colors at the row's theme boundary, not the document root.
		"--skullet-base": "var(--vegakey-skeleton-fill, var(--vegakey-sidebar-hover, #efefef))",
		"--skullet-highlight": {
			default: "rgb(255 255 255 / 42%)",
			"@media (prefers-color-scheme: dark)": "rgb(255 255 255 / 10%)",
		},
		"--skullet-radius": "var(--vegakey-radius-md)",
		"--skullet-animation": "shimmer",
		backgroundColor: "var(--vegakey-skeleton-fill, var(--vegakey-sidebar-hover, #efefef))",
		borderRadius: "var(--vegakey-radius-md)",
		borderStyle: "none",
		borderWidth: 0,
		height: 56,
	},
	skeletonLight: { "--skullet-highlight": "rgb(255 255 255 / 42%)" },
	skeletonDark: { "--skullet-highlight": "rgb(255 255 255 / 10%)" },
	panel: {
		display: "grid",
		borderRadius: "var(--vegakey-radius-md)",
		borderStyle: "solid",
	},
	emptyPanel: {
		alignItems: "center",
		justifyItems: "center",
		gap: "var(--vegakey-space-1)",
		borderStyle: "solid",
		borderWidth: "var(--vegakey-border-width, 0.5px)",
		borderColor: "var(--vegakey-gray-alpha-400, var(--vegakey-neutral-400))",
		backgroundColor: "var(--vegakey-card-surface, var(--vegakey-neutral-0))",
		paddingInline: "var(--vegakey-space-2)",
		paddingBlock: "var(--vegakey-space-3)",
		textAlign: "center",
	},
	errorPanel: {
		gridTemplateColumns: "minmax(0, 1fr)",
		alignItems: "start",
		gap: "var(--vegakey-space-1)",
		borderStyle: "solid",
		borderWidth: "var(--vegakey-control-border-width, 1px)",
		borderColor: "var(--vegakey-red-800, #dc2626)",
		backgroundColor: "var(--vegakey-red-100, color-mix(in srgb, #dc2626 8%, transparent))",
		paddingInline: "var(--vegakey-space-2)",
		paddingBlock: "var(--vegakey-space-1)",
		color: "var(--vegakey-red-800, #dc2626)",
	},
	copy: {
		display: "grid",
		gap: "var(--vegakey-space-half)",
	},
	textBase: {
		margin: "0px",
		fontSize: "15px",
		lineHeight: "20px",
	},
	title: {
		fontWeight: 500,
		color: "var(--vegakey-gray-1000, var(--vegakey-neutral-1000))",
	},
	text: {
		color: "var(--vegakey-gray-900, var(--vegakey-neutral-600))",
	},
	errorText: {
		color: "var(--vegakey-red-800, #dc2626)",
	},
	successText: {
		color: "var(--vegakey-green-700, #16a34a)",
	},
});
