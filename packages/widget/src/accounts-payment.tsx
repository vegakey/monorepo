import * as stylex from "@stylexjs/stylex";
import { CheckIcon, CopyIcon } from "@vegakey/design-system/icons";
import { VegakeyControlSurface } from "@vegakey/design-system/react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { AccountButton } from "./accounts-button";
import { depositStyles as d } from "./accounts-deposit.stylex";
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
	/** Call onApproved after passkey approval to begin sending feedback; resolve after confirmation. */
	onApprove?:
		| ((
				request: VegakeyPaymentRequestDetails,
				signal: AbortSignal,
				onApproved: () => void,
		  ) => Promise<void>)
		| undefined;
	onReject?: (() => void) | undefined;
	onDeposit?: (() => void) | undefined;
	onDepositButton?: ((button: HTMLButtonElement | null) => void) | undefined;
	onPendingChange?: ((pending: boolean) => void) | undefined;
	onComplete?: (() => void) | undefined;
};

const approvalIds = new WeakMap<NonNullable<AccountPaymentRequestProps["onApprove"]>, number>();
let nextApprovalId = 0;
function approvalId(approve: AccountPaymentRequestProps["onApprove"]) {
	if (!approve) return 0;
	let id = approvalIds.get(approve);
	if (id === undefined) approvalIds.set(approve, (id = ++nextApprovalId));
	return id;
}

/** Internal account content. The enclosing surface owns its title, requester and network banner. */
export function AccountPaymentRequest(props: AccountPaymentRequestProps) {
	// A changed request snapshot retires all decisions and aborts the previous approval.
	return (
		<PaymentRequestContent
			key={JSON.stringify([
				props.request,
				props.demonstrator,
				props.disabled,
				approvalId(props.onApprove),
			])}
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
	onPendingChange,
	onComplete,
}: AccountPaymentRequestProps) {
	const rounding = useAccountRounding();
	const radius = Math.min(rounding.radius, 16);
	const noticeId = useId();
	const [phase, setPhase] = useState<
		"review" | "approving" | "pending" | "complete" | "rejected" | "failed"
	>("review");
	const [copyResult, setCopyResult] = useState<{ status: "copied" | "failed" } | null>(null);
	const copyAttempt = useRef(0);
	const [failure, setFailure] = useState<string | null>(null);
	const pending = useRef<AbortController | null>(null);
	const settled = useRef(false);
	const mounted = useRef(true);
	const fundingRequired = request.funding.status === "required";
	const busy = phase === "approving" || phase === "pending";
	const complete = phase === "complete" || phase === "rejected";

	useLayoutEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
			pending.current?.abort();
			if (pending.current) onPendingChange?.(false);
		};
	}, []);

	useEffect(() => {
		if (copyResult?.status !== "copied") return;
		const timeout = setTimeout(() => setCopyResult(null), 2_000);
		return () => clearTimeout(timeout);
	}, [copyResult]);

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
		setFailure(null);
		setPhase("approving");
		let approved = false;
		const onApproved = () => {
			if (
				approved ||
				controller.signal.aborted ||
				!mounted.current ||
				pending.current !== controller ||
				settled.current
			)
				return;
			approved = true;
			setPhase("pending");
			onPendingChange?.(true);
		};
		try {
			await onApprove?.(request, controller.signal, onApproved);
			if (!controller.signal.aborted && mounted.current) {
				settled.current = true;
				setPhase("complete");
				if (onApprove) {
					try {
						onComplete?.();
					} catch {
						// Confirmed payment stays final if the host cannot dismiss its surface.
					}
				}
			}
		} catch (error) {
			if (!controller.signal.aborted && mounted.current) {
				setFailure(
					error instanceof Error && error.message.trim()
						? error.message
						: "Payment failed. Try again.",
				);
				setPhase("failed");
			}
		} finally {
			if (pending.current === controller) pending.current = null;
			if (!controller.signal.aborted && mounted.current && onApprove) onPendingChange?.(false);
		}
	}

	async function copyRecipient() {
		if (disabled || pending.current) return;
		const attempt = ++copyAttempt.current;
		let status: "copied" | "failed";
		try {
			await navigator.clipboard.writeText(request.recipient);
			status = "copied";
		} catch {
			status = "failed";
		}
		if (mounted.current && attempt === copyAttempt.current) setCopyResult({ status });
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
								xstyle={[s.deny, s.close]}
								aria-label="Copy full recipient"
								title={copyResult?.status === "copied" ? "Recipient copied" : "Copy full recipient"}
								disabled={disabled || busy}
								onClick={() => void copyRecipient()}
							>
								<span aria-hidden="true">
									{copyResult?.status === "copied" ? (
										<CheckIcon size={16} />
									) : (
										<CopyIcon size={16} />
									)}
								</span>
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
				<p
					{...stylex.props(copyResult.status === "failed" ? s.muted : d.srOnly)}
					role={copyResult.status === "failed" ? "alert" : "status"}
				>
					{copyResult.status === "copied"
						? "Full recipient copied to clipboard."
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
					{failure}
				</p>
			)}
			{complete ? (
				<p {...stylex.props(s.description)} role="status">
					{phase === "rejected"
						? "Payment request rejected."
						: demonstrator && !onApprove
							? "Payment preview complete. No funds were sent."
							: "Payment sent."}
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
							{phase === "approving"
								? "Approve with passkey…"
								: busy
									? "Paying…"
									: `Pay ${request.amount}`}
						</AccountButton>
					)}
				</div>
			)}
		</div>
	);
}
