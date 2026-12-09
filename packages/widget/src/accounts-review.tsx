import * as stylex from "@stylexjs/stylex";
import { FingerprintIcon, MailIcon } from "@vegakey/design-system/icons";
import { VegakeyControlSurface } from "@vegakey/design-system/react";
import { useEffect, useId, useRef } from "react";
import { accountStyles as s } from "./accounts.stylex";
import { AccountButton } from "./accounts-button";
import { AccountRequestSummary } from "./accounts-request-summary";
import { reviewStyles as r } from "./accounts-review.stylex";
import { useAccountRounding } from "./accounts-rounding";
import type { AccountPermissionDisplayRow } from "./accounts-permissions";

export interface AccountSignInReviewProps {
	items: readonly AccountPermissionDisplayRow[];
	expiresLabel: string;
	signInRequestKind?: "sign-in" | "grant";
	identity: { method: "email" | "passkey" | "account"; label: string };
	busy: boolean;
	completed: boolean;
	denied?: boolean;
	error?: string | undefined;
	demonstrator: boolean;
	onApprove(): void;
	onDeny(): void;
}

/** Present a signed-in identity and request for an explicit authorization decision. */
export function AccountSignInReview({
	items,
	expiresLabel,
	signInRequestKind = "sign-in",
	identity,
	busy,
	completed,
	denied = false,
	error,
	demonstrator,
	onApprove,
	onDeny,
}: AccountSignInReviewProps) {
	const rounding = useAccountRounding();
	const cardRadius = Math.min(rounding.radius, 16);
	const headingRef = useRef<HTMLHeadingElement>(null);
	const headingId = useId();
	const IdentityIcon = identity.method === "email" ? MailIcon : FingerprintIcon;

	useEffect(() => {
		headingRef.current?.focus({ preventScroll: true });
	}, []);

	return (
		<div {...stylex.props(r.root)} aria-busy={busy}>
			<AccountRequestSummary
				items={items}
				expiresHeading="Sign-in expires"
				expiresLabel={signInRequestKind === "grant" ? undefined : expiresLabel}
				headingRef={headingRef}
				headingId={headingId}
			/>

			<div {...stylex.props(r.identity, r.cardRadius(cardRadius))}>
				<VegakeyControlSurface material="flat" shape="continuous" continuousRadius={cardRadius} />
				<IdentityIcon size={24} aria-hidden="true" {...stylex.props(r.identityIcon)} />
				<div {...stylex.props(r.identityCopy)}>
					<span {...stylex.props(s.identityLabel)}>
						{identity.method === "email"
							? "Email account"
							: identity.method === "account"
								? "Passkey account"
								: "Passkey device"}
					</span>
					<span {...stylex.props(r.identityText, identity.method === "email" && r.emailText)}>
						{identity.label}
					</span>
				</div>
			</div>
			{error && (
				<p {...stylex.props(r.message)} role="alert">
					{error}
				</p>
			)}
			{completed || denied ? (
				<p {...stylex.props(r.message, r.decision)} role="status">
					{completed
						? demonstrator
							? "Request preview complete. No app access was granted."
							: "Request approved."
						: "Access request denied."}
				</p>
			) : (
				<div {...stylex.props(s.actions, r.decision)}>
					<AccountButton
						type="button"
						variant="secondary"
						fullWidth
						xstyle={[s.action, s.deny]}
						disabled={busy}
						onClick={onDeny}
					>
						Deny
					</AccountButton>
					<AccountButton
						type="button"
						fullWidth
						xstyle={[s.action, s.primary]}
						disabled={busy}
						onClick={onApprove}
					>
						{busy ? "Approving…" : "Approve"}
					</AccountButton>
				</div>
			)}
		</div>
	);
}
