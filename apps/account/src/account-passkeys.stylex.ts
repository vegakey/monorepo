import * as stylex from "@stylexjs/stylex";
import { tokens } from "../../../packages/design-system/src/tokens.stylex";

const compact = "@container (max-width: 640px)";
const narrow = "@container (max-width: 400px)";
const compactGutter = "@media (max-width: 720px)";
const gutter = {
	default: tokens["--vegakey-space-3"],
	[compact]: tokens["--vegakey-space-2"],
	[compactGutter]: tokens["--vegakey-space-2"],
};
const edge = "var(--vegakey-mesh-line)";
const columns = "minmax(0, 1fr) 184px 160px";

export const passkeyStyles = stylex.create({
	card: { padding: 0, gap: 0, containerType: "inline-size", overflow: "hidden" },
	inset: {
		padding: gutter,
	},
	header: {
		padding: gutter,
		flexDirection: { default: "row", [compact]: "column" },
		alignItems: { default: "center", [compact]: "stretch" },
	},
	heading: { minWidth: 0 },
	count: {
		display: "inline-flex",
		alignItems: "center",
		justifyContent: "center",
		minWidth: 24,
		height: 24,
		marginLeft: tokens["--vegakey-space-1"],
		paddingInline: tokens["--vegakey-space-1"],
		borderRadius: tokens["--vegakey-radius-sm"],
		backgroundColor: "var(--vegakey-control-subdued-fill)",
		color: "var(--vegakey-muted)",
		fontSize: 12,
		fontWeight: 400,
		fontVariantNumeric: "tabular-nums",
	},
	actions: {
		display: { default: "flex", [compact]: "grid" },
		gridTemplateColumns: { default: "repeat(2, minmax(0, 1fr))", [narrow]: "minmax(0, 1fr)" },
		gap: tokens["--vegakey-space-1"],
		minWidth: 0,
	},
	addButton: { width: { default: "auto", [compact]: "100%" }, minWidth: 0 },
	notice: {
		display: "flex",
		alignItems: "flex-start",
		gap: tokens["--vegakey-space-1"],
		marginInline: gutter,
		marginBottom: tokens["--vegakey-space-2"],
		padding: tokens["--vegakey-space-2"],
		borderRadius: tokens["--vegakey-radius-sm"],
		backgroundColor: "var(--vegakey-control-subdued-fill)",
		color: "var(--vegakey-muted)",
	},
	noticeIcon: { flexShrink: 0, marginTop: tokens["--vegakey-space-half"] },
	metadata: { minWidth: 0, overflowWrap: "anywhere" },
	columns: {
		display: { default: "grid", [compact]: "none" },
		gridTemplateColumns: columns,
		columnGap: tokens["--vegakey-space-3"],
		paddingInline: tokens["--vegakey-space-3"],
		paddingTop: tokens["--vegakey-space-2"],
		paddingBottom: tokens["--vegakey-space-1"],
		borderTop: `1px solid ${edge}`,
		color: "var(--vegakey-muted)",
		fontSize: 12,
		lineHeight: "16px",
	},
	actionsLabel: { textAlign: "end" },
	list: { gap: 0 },
	row: {
		display: "grid",
		gridTemplateColumns: { default: columns, [compact]: "minmax(0, 1fr)" },
		alignItems: "center",
		columnGap: tokens["--vegakey-space-3"],
		rowGap: tokens["--vegakey-space-2"],
		paddingInline: gutter,
		paddingBlock: tokens["--vegakey-space-2"],
		borderTop: `1px solid ${edge}`,
	},
	credential: {
		display: "flex",
		alignItems: "flex-start",
		gap: tokens["--vegakey-space-2"],
		minWidth: 0,
	},
	icon: { borderRadius: tokens["--vegakey-radius-sm"], color: "var(--vegakey-muted)" },
	copy: { display: "grid", gap: tokens["--vegakey-space-1"], minWidth: 0 },
	name: {
		display: "grid",
		justifyItems: "start",
		gap: tokens["--vegakey-space-half"],
		overflowWrap: "anywhere",
		fontWeight: 500,
	},
	role: {
		margin: 0,
		paddingInline: tokens["--vegakey-space-1"],
		paddingBlock: tokens["--vegakey-space-half"],
		borderRadius: tokens["--vegakey-radius-sm"],
		backgroundColor: "var(--vegakey-control-subdued-fill)",
		color: "var(--vegakey-muted)",
		fontSize: 12,
		fontWeight: 400,
		lineHeight: "16px",
	},
	dates: {
		display: "grid",
		gap: tokens["--vegakey-space-half"],
		minWidth: 0,
		marginLeft: { default: 0, [compact]: 56 },
		fontVariantNumeric: "tabular-nums",
	},
	rowActions: {
		justifyContent: { default: "flex-end", [compact]: "flex-start" },
		marginLeft: { default: 0, [compact]: 56 },
		minWidth: 0,
	},
	confirming: { gridColumn: "1 / -1", justifyContent: "flex-end" },
});
