import * as stylex from "@stylexjs/stylex";

export const vegakeyComboboxStyles = stylex.create({
	popup: {
		boxSizing: "border-box",
		width: "var(--anchor-width)",
		maxHeight: "min(384px, var(--available-height))",
		backgroundColor: "var(--vegakey-menu)",
		borderRadius: "var(--vegakey-radius-menu)",
		color: "var(--vegakey-text)",
	},
	search: { padding: "var(--vegakey-space-half)", flexShrink: 0 },
	input: {
		width: "100%",
		height: "var(--vegakey-space-5)",
		lineHeight: "20px",
		paddingInline: "var(--vegakey-space-1)",
		color: "var(--vegakey-text)",
		"::placeholder": { color: "var(--vegakey-muted)" },
	},
	text: { display: "flex", flexDirection: "column", minWidth: 0 },
	description: {
		color: "var(--vegakey-muted)",
		fontSize: 12,
		lineHeight: "16px",
		overflow: "hidden",
		textOverflow: "ellipsis",
		whiteSpace: "nowrap",
	},
});
