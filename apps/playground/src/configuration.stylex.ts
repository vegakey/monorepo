import * as stylex from "@stylexjs/stylex";

export const configurationStyles = stylex.create({
	accentSettings: {
		display: "grid",
		gap: "var(--vegakey-space-2)",
	},
	accentControl: {
		borderWidth: 0,
		display: "grid",
		margin: 0,
		padding: 0,
	},
	accentLegend: {
		color: "var(--portal-faint)",
		fontSize: "var(--portal-type-meta)",
		marginBlockEnd: "var(--vegakey-space-1)",
		padding: 0,
	},
	accentOptions: {
		alignItems: "center",
		display: "flex",
		flexWrap: "wrap",
		gap: "var(--vegakey-space-1)",
	},
	neutralAccents: {
		display: "flex",
		flexShrink: 0,
		gap: "var(--vegakey-space-half)",
	},
	merchantAccents: {
		display: "flex",
		flexBasis: 0,
		flexGrow: 1,
		flexWrap: "wrap",
		gap: "var(--vegakey-space-half)",
		minWidth: 0,
	},
	accentDivider: {
		alignSelf: "center",
		backgroundColor: "var(--portal-border-strong)",
		height: "var(--vegakey-space-3)",
		flexShrink: 0,
		width: "var(--vegakey-border-width)",
	},
});
