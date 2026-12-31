import * as stylex from "@stylexjs/stylex";
import { ArrowLeftIcon } from "@vegakey/design-system/icons";
import { VegakeyButton } from "@vegakey/design-system/react";
import { useEffect, useId, useRef } from "react";
import type { AccountApproval } from "./account-approvals-service";
import {
	approvalAmount,
	approvalDate,
	approvalNetwork,
	approvalStatus,
	approvalTitle,
} from "./account-approval-format";
import { grantsStyles as s } from "./account-grants.stylex";
import { approvalsStyles as styles } from "./account-approvals.stylex";

export function AccountApprovalDetails({
	approval,
	checkedAt,
	onBack,
}: {
	approval: AccountApproval;
	checkedAt: number;
	onBack: () => void;
}) {
	const titleId = useId();
	const heading = useRef<HTMLHeadingElement>(null);
	useEffect(() => {
		heading.current?.focus();
	}, []);
	const fields = [
		["Application", approval.origin],
		["Wallet", approval.walletAddress],
		["Network", approvalNetwork(approval)],
		["Record ID", approval.id],
		...(approval.kind === "sol-transfer"
			? [
					["Amount", approvalAmount(approval.amountLamports!)],
					["Recipient", approval.recipient!],
				]
			: []),
		...(approval.signature ? [["Transaction", approval.signature]] : []),
	];
	return (
		<section aria-label="Transaction details" {...stylex.props(styles.detailPage)}>
			<div>
				<VegakeyButton variant="secondary" onClick={onBack}>
					<ArrowLeftIcon size={16} />
					Back to transactions
				</VegakeyButton>
			</div>
			<article aria-labelledby={titleId} {...stylex.props(s.panel, styles.detailCard)}>
				<div {...stylex.props(s.row)}>
					<h3
						id={titleId}
						ref={heading}
						tabIndex={-1}
						{...stylex.props(s.heading, styles.detailTitle)}
					>
						{approvalTitle(approval)}
					</h3>
					<span {...stylex.props(styles.status)}>{approvalStatus[approval.status]}</span>
				</div>
				<section aria-label="Transaction breakdown" {...stylex.props(styles.detailSection)}>
					<h4 {...stylex.props(styles.sectionTitle)}>Breakdown</h4>
					<p {...stylex.props(s.copy)}>
						{approval.kind === "wallet-connection"
							? "You approved connecting this account to the wallet shown below."
							: "You approved this exact SOL transfer to the recipient shown below."}
					</p>
					<dl {...stylex.props(styles.detailFields)}>
						{fields.map(([label, value]) => (
							<div key={label} {...stylex.props(styles.detailField)}>
								<dt {...stylex.props(s.label)}>{label}</dt>
								<dd {...stylex.props(s.value)}>{value}</dd>
							</div>
						))}
					</dl>
				</section>
				<section aria-label="Transaction history" {...stylex.props(styles.detailSection)}>
					<h4 {...stylex.props(styles.sectionTitle)}>History</h4>
					<ol {...stylex.props(styles.history)}>
						<li {...stylex.props(styles.historyEntry)}>
							<span>Approval recorded</span>
							<time
								dateTime={new Date(approval.approvedAt).toISOString()}
								{...stylex.props(s.copy)}
							>
								{approvalDate(approval.approvedAt)}
							</time>
						</li>
						<li {...stylex.props(styles.historyEntry)}>
							<span>{approvalStatus[approval.status]}</span>
							<p {...stylex.props(s.copy)}>
								{approval.kind === "wallet-connection"
									? "Latest recorded wallet setup status"
									: "Latest recorded transfer status"}
							</p>
						</li>
						<li {...stylex.props(styles.historyEntry)}>
							<span>History checked</span>
							<time dateTime={new Date(checkedAt).toISOString()} {...stylex.props(s.copy)}>
								{approvalDate(checkedAt)}
							</time>
						</li>
					</ol>
				</section>
			</article>
		</section>
	);
}
