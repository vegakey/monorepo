import * as stylex from "@stylexjs/stylex";
import { tokens } from "../../design-system/src/tokens.stylex";

export const signOutStyles = stylex.create({
	backdrop: {
		position: "fixed",
		inset: 0,
		zIndex: 1000,
		backgroundColor: "rgb(0 0 0 / 40%)",
	},
	viewport: {
		position: "fixed",
		inset: 0,
		zIndex: 1001,
		display: "flex",
		alignItems: "center",
		justifyContent: "center",
		padding: tokens["--vegakey-space-2"],
		boxSizing: "border-box",
	},
	popup: {
		boxSizing: "border-box",
		width: "100%",
		maxWidth: 416,
		maxHeight: "calc(100dvh - 32px)",
		overflowY: "auto",
		overscrollBehavior: "contain",
		padding: tokens["--vegakey-space-3"],
		display: "flex",
		flexDirection: "column",
		gap: tokens["--vegakey-space-2"],
		backgroundColor: tokens["--vegakey-bg"],
		color: tokens["--vegakey-text"],
		fontFamily: tokens["--vegakey-font-family"],
		borderRadius: tokens["--vegakey-radius-lg"],
		cornerShape: "superellipse(2.321928)",
		"@media (max-width: 360px)": { padding: tokens["--vegakey-space-2"] },
	},
	title: { margin: 0, fontSize: 24, lineHeight: "28px", fontWeight: 500 },
	copy: { margin: 0, fontSize: 15, lineHeight: "20px", color: tokens["--vegakey-muted"] },
	error: { margin: 0, fontSize: 15, lineHeight: "20px", color: tokens["--vegakey-text"] },
	actions: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: tokens["--vegakey-space-1"] },
	button: { minHeight: 48, borderRadius: tokens["--vegakey-radius-md"] },
});
