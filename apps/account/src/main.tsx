import "@vegakey/design-system/styles.css";
import "@vegakey/design-system/react.css";
import { createRoot } from "react-dom/client";
import { AccountApp } from "./AccountApp";
import { AccountPortal } from "./AccountPortal";
import { ApprovalPage } from "./ApprovalPage";
import { portalPasskeyService } from "./portal-passkey-service";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Vegakey account root was not found.");
const identityOAuthRoutes = new Set(["/popup/auth", "/popup/consent", "/oauth/callback"]);
createRoot(root).render(
	window.location.pathname === "/approve" ? (
		<ApprovalPage />
	) : identityOAuthRoutes.has(window.location.pathname) ? (
		<AccountApp />
	) : (
		<AccountPortal passkeys={portalPasskeyService} />
	),
);
