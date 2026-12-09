import * as stylex from "@stylexjs/stylex";
import { tokens } from "../../../packages/design-system/src/tokens.stylex";

export const agentTableStyles = stylex.create({
	notice: {
		display: "grid",
		gap: tokens["--vegakey-space-2"],
		padding: {
			default: tokens["--vegakey-space-3"],
			"@media (max-width: 720px)": tokens["--vegakey-space-2"],
		},
	},
	row: { borderTop: "1px solid var(--vegakey-mesh-line)" },
	key: { userSelect: "text" },
	link: {
		display: "inline-flex",
		alignItems: "center",
		minHeight: 40,
		color: tokens["--vegakey-text"],
		textUnderlineOffset: 4,
		":focus-visible": { outline: "2px solid currentColor", outlineOffset: 4 },
	},
});
