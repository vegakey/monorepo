import { ChevronDownIcon, HelpCircleIcon } from "@vegakey/design-system/icons";
import {
	VegakeyControlSurface,
	VegakeyPopover,
	useVegakeyTheme,
} from "@vegakey/design-system/react";
import * as stylex from "@stylexjs/stylex";
import { useState, type Ref } from "react";
import { accountDarkTheme, accountStyles as s } from "./accounts.stylex";
import { AccountButton } from "./accounts-button";
import type { AccountPermissionDisplayRow } from "./accounts-permissions";
import { AccountPermissionDescription } from "./accounts-permission-description";
import { paymentStyles as p } from "./accounts-payment.stylex";
import { useAccountRounding } from "./accounts-rounding";
import { requestSummaryStyles as r } from "./accounts-request-summary.stylex";

export function AccountRequestSummary({
	items,
	expiresLabel,
	expiresHeading = "Access expires",
	explanation = "This app gets only the access shown, until it expires.",
	headingRef,
	headingId,
	signIn = false,
}: {
	items: readonly AccountPermissionDisplayRow[];
	expiresLabel?: string | undefined;
	expiresHeading?: string;
	explanation?: string;
	headingRef?: Ref<HTMLHeadingElement>;
	headingId?: string;
	signIn?: boolean;
}) {
	const rounding = useAccountRounding();
	const appearance = useVegakeyTheme();
	const popupRadius = rounding.shellRadius;
	const cardRadius = Math.min(rounding.radius, 16);
	const [open, setOpen] = useState(false);
	const details = (
		<>
			<dl aria-label="Requested access" {...stylex.props(s.permissions)}>
				{items.map((item, index) => (
					<div
						key={item.id ?? item.scope ?? item.title}
						{...stylex.props(
							p.row,
							item.format === "address" && r.addressRow,
							index > 0 && p.divided,
							index === 0 && p.first,
							index === items.length - 1 && !expiresLabel && p.last,
						)}
					>
						<dt {...stylex.props(s.permissionTitle)} title={item.title}>
							{item.title}
						</dt>
						<AccountPermissionDescription
							title={item.title}
							description={item.description}
							format={item.format}
						/>
					</div>
				))}
			</dl>
			{items.length === 0 && (
				<p {...stylex.props(s.permissionsEmpty)}>No access request supplied</p>
			)}
			{expiresLabel && (
				<div {...stylex.props(s.expiry, p.divided)}>
					<span>{expiresHeading}</span>
					<span {...stylex.props(s.expiryValue)} title={expiresLabel}>
						{expiresLabel}
					</span>
				</div>
			)}
		</>
	);
	return (
		<section
			{...stylex.props(s.access)}
			aria-label="Permissions"
			data-vegakey-account-permissions=""
		>
			<div {...stylex.props(r.header)}>
				<h3
					id={headingId}
					ref={headingRef}
					tabIndex={headingRef ? -1 : undefined}
					{...stylex.props(s.panelHeader, s.sectionHeading)}
				>
					Permissions
				</h3>
				<VegakeyPopover
					label="About permissions"
					openOnHover
					hoverDelay={100}
					xstyle={[r.tooltip, appearance === "dark" && accountDarkTheme]}
					trigger={
						<AccountButton variant="text" aria-label="About permissions" xstyle={r.info}>
							<HelpCircleIcon size={16} {...stylex.props(r.infoIcon)} />
						</AccountButton>
					}
				>
					<p {...stylex.props(r.tooltipCopy)}>{explanation}</p>
				</VegakeyPopover>
			</div>
			{signIn || items.length <= 3 ? (
				<div {...stylex.props(p.card, p.cardRadius(cardRadius))}>
					<VegakeyControlSurface material="flat" continuousRadius={cardRadius} />
					{details}
				</div>
			) : (
				<VegakeyPopover
					label="Requested permissions"
					open={open}
					onOpenChange={setOpen}
					xstyle={[
						s.permissionsPopup,
						s.permissionsPopupRadius(popupRadius),
						appearance === "dark" && accountDarkTheme,
					]}
					trigger={
						<AccountButton
							variant="secondary"
							fullWidth
							aria-label={`Permissions (${items.length} requested)`}
							xstyle={[s.action, s.deny, s.permissionsTrigger, signIn && s.signInPermissionTrigger]}
						>
							<span>Permissions</span>
							<span {...stylex.props(s.permissionsCount)}>{items.length} requested</span>
							<ChevronDownIcon
								size={16}
								{...stylex.props(s.permissionsChevron, open && s.permissionsChevronOpen)}
							/>
						</AccountButton>
					}
				>
					<VegakeyControlSurface material="flat" continuousRadius={popupRadius} />
					<div
						{...stylex.props(s.permissionsPopupContent)}
						role="region"
						aria-label="Permission details"
						tabIndex={0}
					>
						{details}
					</div>
				</VegakeyPopover>
			)}
		</section>
	);
}
