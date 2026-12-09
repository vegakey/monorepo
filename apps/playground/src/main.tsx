import { VegakeyThemeProvider } from "@vegakey/design-system/react";
import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { PopupDocument } from "./popup-document";
import "./styles.css";

const LocalAgentation = import.meta.env.DEV ? lazy(() => import("./local-agentation")) : null;

createRoot(document.getElementById("root") as HTMLElement).render(
	<StrictMode>
		<VegakeyThemeProvider theme="dark">
			{window.location.pathname === "/popup" ? <PopupDocument /> : <App />}
		</VegakeyThemeProvider>
		{window.location.pathname !== "/popup" && LocalAgentation && (
			<Suspense fallback={null}>
				<LocalAgentation />
			</Suspense>
		)}
	</StrictMode>,
);
