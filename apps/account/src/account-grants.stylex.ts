import * as stylex from "@stylexjs/stylex";
import { tokens } from "../../../packages/design-system/src/tokens.stylex";

const compact = "@media (max-width: 720px)";

export const grantsStyles = stylex.create({
	page: { display: "grid", gap: tokens["--vegakey-space-4"], minWidth: 0 },
	intro: { display: "grid", gap: tokens["--vegakey-space-1"], minWidth: 0 },
	title: { margin: 0, fontSize: 24, lineHeight: "32px", fontWeight: 500 },
	heading: { margin: 0, fontSize: 18, lineHeight: "24px", fontWeight: 500 },
	copy: { margin: 0, color: "var(--vegakey-muted)", overflowWrap: "anywhere" },
	panel: {
		display: "grid",
		gap: tokens["--vegakey-space-2"],
		padding: { default: tokens["--vegakey-space-3"], [compact]: tokens["--vegakey-space-2"] },
		backgroundColor: "var(--vegakey-card)",
		borderRadius: tokens["--vegakey-radius-xl"],
		cornerShape: "superellipse(2.321928)",
		borderColor: "var(--vegakey-mesh-line)",
		borderStyle: "solid",
		borderWidth: 1,
		minWidth: 0,
	},
	list: {
		display: "grid",
		gap: tokens["--vegakey-space-2"],
		padding: 0,
		margin: 0,
		listStyleType: "none",
	},
	row: {
		display: "flex",
		flexWrap: "wrap",
		alignItems: "center",
		justifyContent: "space-between",
		gap: tokens["--vegakey-space-2"],
	},
	actions: { display: "flex", flexWrap: "wrap", gap: tokens["--vegakey-space-1"] },
	grantActions: {
		display: "flex",
		alignItems: "center",
		justifyContent: "flex-end",
		gap: tokens["--vegakey-space-1"],
	},
	details: { display: "grid", gap: tokens["--vegakey-space-2"], margin: 0 },
	field: { display: "grid", gap: tokens["--vegakey-space-half"], minWidth: 0 },
	label: { color: "var(--vegakey-muted)", fontSize: 13, lineHeight: "20px" },
	value: { margin: 0, overflowWrap: "anywhere", whiteSpace: "pre-wrap" },
	values: { margin: 0, paddingLeft: tokens["--vegakey-space-3"], overflowWrap: "anywhere" },
	disclosure: {
		minHeight: 40,
		display: "list-item",
		cursor: "pointer",
		alignContent: "center",
		":focus-visible": { outline: "2px solid currentColor", outlineOffset: 4 },
	},
	code: {
		margin: 0,
		padding: tokens["--vegakey-space-2"],
		backgroundColor: "var(--vegakey-control-subdued-fill)",
		borderRadius: tokens["--vegakey-radius-sm"],
		whiteSpace: "pre-wrap",
		overflowWrap: "anywhere",
		fontSize: 13,
	},
});
