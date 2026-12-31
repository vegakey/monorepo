import {
	VEGAKEY_DESIGN_SYSTEM_STYLEX_STYLES,
	VEGAKEY_ICON_RULES,
	VEGAKEY_TOKEN_DECLARATIONS,
} from "@vegakey/design-system";
import { CloseIcon, FingerprintIcon, QrCodeIcon } from "@vegakey/design-system/icons";
import { VegakeyControlSurface, VegakeyThemeProvider } from "@vegakey/design-system/react";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode, Ref } from "react";
import { AccountButton } from "./accounts-button";
import { accountDarkTheme, accountStyles as s } from "./accounts.stylex";
import {
	AccountRoundingContext,
	getVegakeyAccountRounding,
	useAccountRounding,
	type VegakeyAccountButtonStyle,
} from "./accounts-rounding";
import { RequestingWebsite } from "./accounts-requesting-website";
import { useAccountPageTransition } from "./accounts-page-transition";
import { VegakeyWorldMark } from "./components/brand/vegakey-world-mark";
import { VEGAKEY_WIDGET_STYLEX_STYLES } from "./stylex-styles.generated";

export function AccountSurfaceHeader({
	onClose,
	website,
}: {
	onClose?: (() => void) | undefined;
	website?: { host: string; fullHost: string } | null | undefined;
}) {
	const rounding = useAccountRounding();
	return (
		<header {...stylex.props(s.header, s.signInHeader)}>
			<span {...stylex.props(s.brand)} aria-label="Vegakey">
				<span {...stylex.props(s.headerMark)}>
					<VegakeyWorldMark
						hoverSpin
						size={VEGAKEY_ICON_RULES.sizes.default}
						{...stylex.props(s.mark)}
					/>
				</span>
			</span>
			{website && <RequestingWebsite website={website} />}
			<span {...stylex.props(s.inline, s.signInDismiss)}>
				{onClose && (
					<AccountButton
						variant="quiet"
						aria-label="Close account"
						onClick={onClose}
						controlSurface={false}
						xstyle={[s.close, s.deny]}
					>
						<span {...stylex.props(s.closeFace)} aria-hidden="true">
							<VegakeyControlSurface
								continuousRadius={rounding.radius}
								material="raised"
								shape={rounding.shape}
							/>
							<CloseIcon size={VEGAKEY_ICON_RULES.sizes.compact} {...stylex.props(s.closeIcon)} />
						</span>
					</AccountButton>
				)}
			</span>
		</header>
	);
}

export function AccountSignInFooter() {
	return (
		<footer {...stylex.props(s.legalFooter)} data-vegakey-account-footer="">
			<p {...stylex.props(s.signInFooter)} data-vegakey-account-legal="">
				By continuing, you agree to our{" "}
				<span {...stylex.props(s.legalTerms)}>
					<a role="link" aria-disabled="true" rel="noreferrer" {...stylex.props(s.legalLink)}>
						Terms
					</a>{" "}
					and{" "}
					<a role="link" aria-disabled="true" rel="noreferrer" {...stylex.props(s.legalLink)}>
						Privacy Policy
					</a>
					.
				</span>
			</p>
		</footer>
	);
}

export interface VegakeyPasskeySignInButtonProps {
	disabled?: boolean | undefined;
	onClick: () => void;
	/** Requests browser-owned phone pairing through a trusted passkey adapter. */
	onPhoneSignIn?: (() => void) | undefined;
	pending?: boolean | undefined;
	hasEmail?: boolean | undefined;
}

export function VegakeyPasskeySignInButton({
	disabled,
	onClick,
	onPhoneSignIn,
	pending = false,
	hasEmail = false,
}: VegakeyPasskeySignInButtonProps) {
	return (
		<>
			{hasEmail && (
				<div {...stylex.props(s.methodDivider)}>
					<span>or</span>
				</div>
			)}
			<AccountButton
				xstyle={[s.action, hasEmail ? s.deny : s.primary]}
				variant={hasEmail ? "secondary" : "primary"}
				disabled={disabled || pending}
				onClick={onClick}
				fullWidth
			>
				<FingerprintIcon size={24} />
				Continue with passkey
			</AccountButton>
			{!hasEmail && onPhoneSignIn && (
				<>
					<div {...stylex.props(s.methodDivider)}>
						<span>or</span>
					</div>
					<AccountButton
						xstyle={[s.action, s.deny]}
						variant="secondary"
						disabled={disabled || pending}
						onClick={onPhoneSignIn}
						fullWidth
						title="Use a passkey on your phone through your browser."
					>
						<QrCodeIcon size={24} />
						Use a phone
					</AccountButton>
				</>
			)}
		</>
	);
}

export interface VegakeySignInSurfaceProps {
	appearance?: "light" | "dark" | undefined;
	buttonStyle?: VegakeyAccountButtonStyle | undefined;
	title: ReactNode;
	description?: ReactNode;
	headingId?: string | undefined;
	headingRef?: Ref<HTMLHeadingElement> | undefined;
	busy?: boolean | undefined;
	/** Identifies a page change without remounting the live sign-in form. */
	pageKey?: string | undefined;
	children: ReactNode;
}

/** Shared popup presentation for a host-owned cookie identity flow. Creates no wallet session. */
export function VegakeySignInSurface({
	appearance = "light",
	buttonStyle,
	title,
	description,
	headingId,
	headingRef,
	busy = false,
	pageKey,
	children,
}: VegakeySignInSurfaceProps) {
	const rounding = getVegakeyAccountRounding(buttonStyle);
	const pageRef = useAccountPageTransition(pageKey);
	return (
		<VegakeyThemeProvider theme={appearance}>
			<AccountRoundingContext.Provider value={rounding}>
				<section
					data-vegakey-design-system=""
					data-vegakey-theme={appearance}
					data-vegakey-account-surface=""
					data-vegakey-sign-in-surface=""
					data-appearance={appearance}
					aria-busy={busy}
					aria-labelledby={headingId}
					{...stylex.props(s.root, s.signIn, appearance === "dark" && accountDarkTheme)}
					style={rounding.style}
				>
					<div {...stylex.props(s.scrollContent)} data-vegakey-account-content="">
						<style>{`[data-vegakey-account-surface]{${VEGAKEY_TOKEN_DECLARATIONS}}${VEGAKEY_DESIGN_SYSTEM_STYLEX_STYLES}${VEGAKEY_WIDGET_STYLEX_STYLES}`}</style>
						<AccountSurfaceHeader />
						<div ref={pageRef} data-vegakey-account-page="" {...stylex.props(s.body)}>
							<div {...stylex.props(s.intro, s.signInIntro)}>
								<h1 id={headingId} ref={headingRef} tabIndex={-1} {...stylex.props(s.heading)}>
									{title}
								</h1>
								{description && <p {...stylex.props(s.description)}>{description}</p>}
							</div>
							<div {...stylex.props(s.loginSection)}>
								<div {...stylex.props(s.content)}>{children}</div>
							</div>
						</div>
					</div>
					<AccountSignInFooter />
				</section>
			</AccountRoundingContext.Provider>
		</VegakeyThemeProvider>
	);
}
