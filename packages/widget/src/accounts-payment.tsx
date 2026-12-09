import * as stylex from "@stylexjs/stylex";
import { CopyIcon } from "@vegakey/design-system/icons";
import { VegakeyControlSurface } from "@vegakey/design-system/react";
import { useEffect, useId, useRef, useState } from "react";
import { AccountButton } from "./accounts-button";
import { paymentStyles as p } from "./accounts-payment.stylex";
import { useAccountRounding } from "./accounts-rounding";
import { accountStyles as s } from "./accounts.stylex";

/** Display metadata from the trusted host. Formatted amounts never authorize a transfer. */
export type VegakeyPaymentRequestDetails = {
	id: string;
	amount: string;
	currency: string;
	recipient: string;
	note?: string;
	accountLabel: string;
	networkLabel: string;
	funding: { status: "required"; shortfall: string } | { status: "ready" };
};

export type AccountPaymentRequestProps = {
	request: VegakeyPaymentRequestDetails;
	demonstrator?: boolean | undefined;
	disabled?: boolean | undefined;
	onApprove?:
		| ((request: VegakeyPaymentRequestDetails, signal: AbortSignal) => Promise<void>)
		| undefined;
	onReject?: (() => void) | undefined;
	onDeposit?: (() => void) | undefined;
	onDepositButton?: ((button: HTMLButtonElement | null) => void) | undefined;
};

/** Internal account content. The enclosing surface owns its title, requester and network banner. */
export function AccountPaymentRequest(props: AccountPaymentRequestProps) {
	// A changed request snapshot retires all decisions and aborts the previous approval.
	return (
		<PaymentRequestContent
			key={JSON.stringify([props.request, props.demonstrator, props.disabled])}
			{...props}
		/>
	);
}

function PaymentRequestContent({
	request,
	demonstrator = false,
	disabled = false,
	onApprove,
	onReject,
	onDeposit,
	onDepositButton,
}: AccountPaymentRequestProps) {
	const rounding = useAccountRounding();
	const radius = Math.min(rounding.radius, 16);
	const noticeId = useId();
	const [phase, setPhase] = useState<"review" | "pending" | "complete" | "rejected" | "failed">(
		"review",
	);
	const [copyResult, setCopyResult] = useState<"copied" | "failed" | null>(null);
	const pending = useRef<AbortController | null>(null);
	const settled = useRef(false);
	const mounted = useRef(true);
	const fundingRequired = request.funding.status === "required";
	const busy = phase === "pending";
	const complete = phase === "complete" || phase === "rejected";

	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
			pending.current?.abort();
		};
	}, []);

	async function approve() {
		if (
			disabled ||
			fundingRequired ||
			pending.current ||
			settled.current ||
			(!demonstrator && !onApprove)
		)
			return;
		const controller = new AbortController();
		pending.current = controller;
		setPhase("pending");
		try {
			if (!demonstrator) await onApprove?.(request, controller.signal);
			if (!controller.signal.aborted && mounted.current) {
				settled.current = true;
				setPhase("complete");
			}
		} catch {
			if (!controller.signal.aborted && mounted.current) setPhase("failed");
		} finally {
			if (pending.current === controller) pending.current = null;
		}
	}

	async function copyRecipient() {
		try {
			await navigator.clipboard.writeText(request.recipient);
			if (mounted.current) setCopyResult("copied");
		} catch {
			if (mounted.current) setCopyResult("failed");
		}
	}

	const metadata = [
		["Currency", request.currency],
		["Network", request.networkLabel],
		["Account", request.accountLabel],
	];

	return (
		<div {...stylex.props(p.root)} style={rounding.style} aria-busy={busy}>
			<div {...stylex.props(p.card, p.cardRadius(radius))}>
				<VegakeyControlSurface material="flat" shape="continuous" continuousRadius={radius} />
				<p {...stylex.props(p.amount)} aria-label={`Payment amount ${request.amount}`}>
					{request.amount}
				</p>
				<dl {...stylex.props(p.details)}>
					<div {...stylex.props(p.row, p.first)}>
						<dt {...stylex.props(p.label)}>To</dt>
						<dd {...stylex.props(p.value, p.recipient)}>
							<span {...stylex.props(p.address)} title={request.recipient}>
								{request.recipient}
							</span>
							<AccountButton
								type="button"
								variant="secondary"
								xstyle={s.close}
								aria-label="Copy full recipient"
								onClick={() => void copyRecipient()}
							>
								<CopyIcon size={16} aria-hidden="true" />
							</AccountButton>
						</dd>
					</div>
					<div {...stylex.props(p.row, p.last)}>
						<dt {...stylex.props(p.label)}>Note</dt>
						<dd {...stylex.props(p.value)}>{request.note || "Not supplied"}</dd>
					</div>
				</dl>
			</div>
			{copyResult && (
				<p {...stylex.props(s.muted)} role={copyResult === "failed" ? "alert" : "status"}>
					{copyResult === "copied"
						? "Full recipient copied."
						: "Couldn't copy the recipient. Select the recipient and copy it manually."}
				</p>
			)}
			<div {...stylex.props(p.card, p.cardRadius(radius))}>
				<VegakeyControlSurface material="flat" shape="continuous" continuousRadius={radius} />
				<dl {...stylex.props(p.details)}>
					{metadata.map(([label, value], index) => (
						<div
							key={label}
							{...stylex.props(
								p.row,
								index > 0 && p.divided,
								index === 0 && p.first,
								index === metadata.length - 1 && p.last,
							)}
						>
							<dt {...stylex.props(p.label)}>{label}</dt>
							<dd {...stylex.props(p.value)}>{value}</dd>
						</div>
					))}
				</dl>
			</div>
			{fundingRequired && !onDeposit && (
				<p {...stylex.props(s.description)} id={noticeId}>
					Deposits aren't available here. Fund your account with your account provider.
				</p>
			)}
			{!fundingRequired && !demonstrator && !onApprove && (
				<p {...stylex.props(s.description)} id={noticeId}>
					Payment approval isn't available here. Contact the requesting app to continue.
				</p>
			)}
			{phase === "failed" && (
				<p {...stylex.props(s.description)} role="alert">
					Payment failed. Try again.
				</p>
			)}
			{complete ? (
				<p {...stylex.props(s.description)} role="status">
					{phase === "rejected"
						? "Payment request rejected."
						: demonstrator
							? "Payment preview complete. No funds were sent."
							: "Payment request approved."}
				</p>
			) : (
				<div {...stylex.props(s.actions, p.actions)}>
					<AccountButton
						type="button"
						variant="secondary"
						fullWidth
						xstyle={[s.action, s.deny]}
						disabled={disabled || busy}
						onClick={() => {
							if (disabled || pending.current || settled.current) return;
							settled.current = true;
							setPhase("rejected");
							onReject?.();
						}}
					>
						Reject
					</AccountButton>
					{fundingRequired ? (
						<AccountButton
							ref={onDepositButton}
							type="button"
							fullWidth
							xstyle={[s.action, s.primary]}
							disabled={disabled || !onDeposit}
							aria-describedby={!onDeposit ? noticeId : undefined}
							onClick={onDeposit}
						>
							Deposit
						</AccountButton>
					) : (
						<AccountButton
							type="button"
							fullWidth
							xstyle={[s.action, s.primary]}
							disabled={disabled || busy || (!demonstrator && !onApprove)}
							aria-describedby={!demonstrator && !onApprove ? noticeId : undefined}
							onClick={() => void approve()}
						>
							{busy ? "Paying…" : `Pay ${request.amount}`}
						</AccountButton>
					)}
				</div>
			)}
		</div>
	);
}
