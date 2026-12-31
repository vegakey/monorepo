// Adapted from the local Halfspan design-system source. See HALFSPAN_SOURCE.txt for provenance.
"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { XStyle } from "./styled-props";

export type VegakeyTheme = "dark" | "light";
export type VegakeyControlStyles = Readonly<
	Partial<
		Record<
			"host" | "button" | "inputShell" | "input" | "select" | "menuPopup" | "menuRow" | "label",
			XStyle
		>
	>
>;

const ThemeContext = createContext<VegakeyTheme | undefined>(undefined);
const PopupStyleContext = createContext<XStyle>(undefined);
const ControlStyleContext = createContext<VegakeyControlStyles>({});

export function useVegakeyTheme() {
	return useContext(ThemeContext);
}

export function useSelectPopupStyle() {
	return useContext(PopupStyleContext);
}

export function useControlStyles() {
	return useContext(ControlStyleContext);
}

export function VegakeyThemeProvider({
	theme,
	selectPopupXstyle,
	controlStyles,
	children,
}: {
	readonly theme: VegakeyTheme;
	readonly selectPopupXstyle?: XStyle;
	readonly controlStyles?: VegakeyControlStyles;
	readonly children: ReactNode;
}) {
	const inheritedPopup = useSelectPopupStyle();
	const inheritedControls = useControlStyles();
	return (
		<ThemeContext.Provider value={theme}>
			<PopupStyleContext.Provider
				value={selectPopupXstyle === undefined ? inheritedPopup : selectPopupXstyle}
			>
				<ControlStyleContext.Provider value={controlStyles ?? inheritedControls}>
					{children}
				</ControlStyleContext.Provider>
			</PopupStyleContext.Provider>
		</ThemeContext.Provider>
	);
}
