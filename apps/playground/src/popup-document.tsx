import { getVegakeyAccountRounding } from "@vegakey/widget";
import { VegakeyControlSurface, VegakeyThemeProvider } from "@vegakey/design-system/react";
import * as stylex from "@stylexjs/stylex";
import { AccountDemo } from "./account-demo";
import { GrantPreview } from "./grant-preview";
import { showsGrantPreview } from "./grant-preview-mode";
import { readGrantOptions } from "./grant-examples";
import { accountPages } from "./account-pages";
import { popupStyles as s } from "./popup-document.stylex";
import { usePopupFit } from "./use-popup-fit";
import { useLocalnetSession } from "./localnet-session";
import { usePlaygroundSignIn } from "./playground-sign-in";

function closePopup() {
	window.close();
}

/** Query parameters select sample UI only. They never carry account authority. */
export function PopupDocument() {
	const restoringSession = useLocalnetSession({ preloadWallet: false });
	const signedIn = usePlaygroundSignIn();
	const query = new URLSearchParams(window.location.search);
	const compact = query.get("device") === "mobile";
	usePopupFit(compact ? 375 : 416);
	const requested = query.get("mode");
	const mode = signedIn
		? (accountPages.find((page) => page === requested) ?? "sign-in")
		: "sign-in";
	const grantOptions = readGrantOptions(query);
	const appearance = query.get("appearance") === "dark" ? "dark" : "light";
	const requestedRadius = query.get("radius");
	const requestedSize = query.get("size");
	const buttonStyle = {
		radius:
			(["none", "sm", "md", "lg", "xl", "pill"] as const).find(
				(value) => value === requestedRadius,
			) ?? "md",
		size: (["xs", "sm", "md", "lg"] as const).find((value) => value === requestedSize) ?? "md",
	};
	const rounding = getVegakeyAccountRounding(buttonStyle);
	return (
		<VegakeyThemeProvider theme={appearance}>
			<main
				data-vegakey-design-system=""
				data-vegakey-theme={appearance}
				data-testid="popup-document"
				{...stylex.props(s.page, appearance === "light" && s.light)}
			>
				<div
					data-vegakey-popup-card=""
					{...stylex.props(s.content, compact && s.mobile, appearance === "dark" && s.dark)}
					style={rounding.style}
				>
					<VegakeyControlSurface material="flat" continuousRadius={rounding.shellRadius} />
					<div {...stylex.props(s.scroll)}>
						{showsGrantPreview(mode, grantOptions) ? (
							<GrantPreview
								options={grantOptions}
								appearance={appearance}
								buttonStyle={buttonStyle}
								security={{ showSubdomains: query.get("showSubdomains") === "true" }}
								onClose={closePopup}
							/>
						) : (
							<AccountDemo
								mode={mode}
								loading={restoringSession && !signedIn}
								appearance={appearance}
								emailEnabled={query.get("emailEnabled") !== "false"}
								buttonStyle={buttonStyle}
								security={{ showSubdomains: query.get("showSubdomains") === "true" }}
								onDeny={closePopup}
								onClose={closePopup}
							/>
						)}
					</div>
				</div>
			</main>
		</VegakeyThemeProvider>
	);
}
