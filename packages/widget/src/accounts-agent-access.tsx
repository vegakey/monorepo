import * as stylex from "@stylexjs/stylex";
import { VEGAKEY_ICON_RULES, VEGAKEY_RADII } from "@vegakey/design-system";
import { FingerprintIcon } from "@vegakey/design-system/icons";
import { VegakeyControlSurface } from "@vegakey/design-system/react";
import type { ComponentProps } from "react";
import { AccountButton } from "./accounts-button";
import { AccountRequestSummary } from "./accounts-request-summary";
import { reviewStyles as r } from "./accounts-review.stylex";
import { useAccountRounding } from "./accounts-rounding";
import { accountStyles as s } from "./accounts.stylex";

interface AccountAgentAccessProps {
	accountLabel: string;
	items: ComponentProps<typeof AccountRequestSummary>["items"];
	expiresLabel: string | undefined;
	busy: boolean;
	disabled: boolean;
	approvalDisabled: boolean;
	approvalLabel: string;
	onApprove(): void;
	onDeny(): void;
}

/** Shared review presentation; the account surface owns authentication and authorization. */
export function AccountAgentAccess({
	accountLabel,
	items,
	expiresLabel,
	busy,
	disabled,
	approvalDisabled,
	approvalLabel,
	onApprove,
	onDeny,
}: AccountAgentAccessProps) {
	const rounding = useAccountRounding();
	const cardRadius = Math.min(rounding.radius, Number.parseFloat(VEGAKEY_RADII.lg));
	return (
		<div {...stylex.props(r.root)} aria-busy={busy}>
			<div {...stylex.props(r.identity, r.cardRadius(cardRadius))}>
				<VegakeyControlSurface material="flat" continuousRadius={cardRadius} strokeWidth={0} />
				<FingerprintIcon
					aria-hidden="true"
					size={VEGAKEY_ICON_RULES.sizes.default}
					{...stylex.props(r.identityIcon)}
				/>
				<div {...stylex.props(r.identityCopy)}>
					<span {...stylex.props(s.identityLabel)}>Your account</span>
					<span {...stylex.props(r.identityText)}>{accountLabel}</span>
				</div>
			</div>
			<AccountRequestSummary items={items} expiresLabel={expiresLabel ?? "Not supplied"} />
			<div {...stylex.props(s.content, r.decision)}>
				{items.length > 3 && (
					<dl {...stylex.props(r.expiry, s.expiry)}>
						<dt>Access expires</dt>
						<dd {...stylex.props(r.expiryValue, s.expiryValue)}>
							{expiresLabel ?? "Not supplied"}
						</dd>
					</dl>
				)}
				<div {...stylex.props(s.actions)}>
					<AccountButton
						variant="secondary"
						disabled={disabled}
						onClick={onDeny}
						fullWidth
						xstyle={[s.action, s.deny]}
					>
						Deny
					</AccountButton>
					<AccountButton
						disabled={approvalDisabled}
						onClick={onApprove}
						fullWidth
						xstyle={[s.action, s.primary]}
					>
						{approvalLabel}
					</AccountButton>
				</div>
			</div>
		</div>
	);
}
