import * as stylex from "@stylexjs/stylex";
import { VegakeyButton, VegakeySkeletonRow } from "@vegakey/design-system/react";
import type { VegakeyEmailUser } from "@vegakey/widget";
import { useEffect, useRef, useState } from "react";
import {
	accountApprovalsService,
	type AccountApproval,
	type AccountApprovals,
	type AccountApprovalsService,
} from "./account-approvals-service";
import { grantsStyles as s } from "./account-grants.stylex";
import { approvalsStyles as table } from "./account-approvals.stylex";
import { AccountApprovalDetails } from "./AccountApprovalDetails";
import {
	approvalAmount,
	approvalDate,
	approvalNetwork,
	approvalStatus,
	approvalTitle,
} from "./account-approval-format";
import { AmicroApprovalArrow } from "./amicro/approval-arrow";

function Approval({
	approval,
	onOpen,
}: {
	approval: AccountApproval;
	onOpen: (button: HTMLButtonElement) => void;
}) {
	const [hovered, setHovered] = useState(false);
	const [focused, setFocused] = useState(false);
	return (
		<tr
			{...stylex.props(table.row)}
			onPointerEnter={() => setHovered(true)}
			onPointerLeave={() => setHovered(false)}
			onFocusCapture={() => setFocused(true)}
			onBlurCapture={() => setFocused(false)}
			onClick={(event) => {
				const button = event.currentTarget.querySelector("button");
				if (button) onOpen(button);
			}}
		>
			<th scope="row" {...stylex.props(table.cell, table.approval)}>
				<span>{approvalTitle(approval)}</span>
				{approval.kind === "sol-transfer" && (
					<span {...stylex.props(table.secondary)}>{approvalAmount(approval.amountLamports!)}</span>
				)}
			</th>
			<td {...stylex.props(table.cell)}>
				<span title={approval.origin} {...stylex.props(table.truncate)}>
					{approval.origin}
				</span>
			</td>
			<td {...stylex.props(table.cell)}>
				<span title={approval.walletAddress} {...stylex.props(table.truncate)}>
					{approval.walletAddress}
				</span>
			</td>
			<td {...stylex.props(table.cell)}>{approvalNetwork(approval)}</td>
			<td {...stylex.props(table.cell)}>{approvalStatus[approval.status]}</td>
			<td {...stylex.props(table.cell, table.date)}>
				<time dateTime={new Date(approval.approvedAt).toISOString()}>
					{approvalDate(approval.approvedAt)}
				</time>
			</td>
			<td {...stylex.props(table.actionCell)}>
				<button
					type="button"
					aria-label={`View ${approvalTitle(approval)} transaction`}
					{...stylex.props(table.openButton)}
					onClick={(event) => {
						event.stopPropagation();
						onOpen(event.currentTarget);
					}}
				>
					<AmicroApprovalArrow revealed={hovered || focused} focused={focused} />
				</button>
			</td>
		</tr>
	);
}

export function AccountApprovals({
	user,
	service,
}: {
	user: VegakeyEmailUser;
	service?: AccountApprovalsService;
}) {
	return (
		<AccountApprovalHistory
			key={user.id ?? user.email}
			user={user}
			{...(service ? { service } : {})}
		/>
	);
}

function AccountApprovalHistory({
	user,
	service = accountApprovalsService,
}: {
	user: VegakeyEmailUser;
	service?: AccountApprovalsService;
}) {
	const [state, setState] = useState<
		| { status: "loading" }
		| { status: "ready"; result: AccountApprovals }
		| { status: "error"; message: string }
	>({ status: "loading" });
	const [attempt, setAttempt] = useState(0);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const returnFocus = useRef<HTMLButtonElement | null>(null);
	const transactions =
		state.status === "ready"
			? state.result.approvals.filter((approval) => approval.kind === "sol-transfer")
			: [];
	const selected = transactions.find((transaction) => transaction.id === selectedId);
	useEffect(() => {
		const controller = new AbortController();
		void service.load({ expectedIdentity: user, signal: controller.signal }).then(
			(result) => {
				if (!controller.signal.aborted) setState({ status: "ready", result });
			},
			(cause: unknown) => {
				if (!controller.signal.aborted)
					setState({
						status: "error",
						message:
							cause instanceof Error
								? cause.message
								: "Your transaction history is unavailable. Try again.",
					});
			},
		);
		return () => controller.abort();
	}, [user, service, attempt]);
	return (
		<section aria-labelledby="account-approvals-heading" {...stylex.props(s.intro)}>
			<div {...stylex.props(s.row)}>
				<h2 id="account-approvals-heading" {...stylex.props(s.heading)}>
					Transactions
				</h2>
				{state.status === "error" && (
					<VegakeyButton
						variant="secondary"
						onClick={() => {
							setState({ status: "loading" });
							setSelectedId(null);
							setAttempt((value) => value + 1);
						}}
					>
						Try again
					</VegakeyButton>
				)}
			</div>
			<p {...stylex.props(s.copy)}>Transfers you approved with this account.</p>
			{state.status === "loading" ? (
				<div role="status" aria-label="Loading transactions">
					<VegakeySkeletonRow />
				</div>
			) : state.status === "error" ? (
				<p role="alert" {...stylex.props(s.copy)}>
					{state.message}
				</p>
			) : transactions.length ? (
				<>
					{selected && (
						<AccountApprovalDetails
							key={selected.id}
							approval={selected}
							checkedAt={state.result.checkedAt}
							onBack={() => {
								setSelectedId(null);
								requestAnimationFrame(() => returnFocus.current?.focus({ preventScroll: true }));
							}}
						/>
					)}
					<div hidden={!!selected} {...stylex.props(table.surface)}>
						<div
							role="region"
							aria-label="Transaction history table"
							tabIndex={0}
							{...stylex.props(table.scroll)}
						>
							<table aria-labelledby="account-approvals-heading" {...stylex.props(table.table)}>
								<colgroup>
									<col style={{ width: 160 }} />
									<col />
									<col style={{ width: 128 }} />
									<col style={{ width: 128 }} />
									<col style={{ width: 160 }} />
									<col style={{ width: 208 }} />
									<col style={{ width: 56 }} />
								</colgroup>
								<thead>
									<tr>
										{["Transaction", "Application", "Wallet", "Network", "Status", "Approved"].map(
											(label) => (
												<th key={label} scope="col" {...stylex.props(table.heading)}>
													{label}
												</th>
											),
										)}
										<th scope="col" aria-label="Details" {...stylex.props(table.heading)} />
									</tr>
								</thead>
								<tbody>
									{transactions.map((approval) => (
										<Approval
											key={approval.id}
											approval={approval}
											onOpen={(button) => {
												returnFocus.current = button;
												setSelectedId(approval.id);
											}}
										/>
									))}
								</tbody>
							</table>
						</div>
					</div>
				</>
			) : (
				<p {...stylex.props(s.copy)}>No transactions recorded for this account.</p>
			)}
		</section>
	);
}
