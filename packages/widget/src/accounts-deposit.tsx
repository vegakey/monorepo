import * as stylex from "@stylexjs/stylex";
import { ArrowLeftIcon, CheckIcon, ChevronRightIcon, CopyIcon } from "@vegakey/design-system/icons";
import { Cuer } from "cuer";
import { useEffect, useId, useRef, useState } from "react";
import { getAccountReceiveQr } from "./account-receive-cache";
import { AccountButton } from "./accounts-button";
import { AccountSurfaceHeader } from "./accounts-sign-in-surface";
import { AccountDepositIcon } from "./account-deposit-icon";
import { depositStyles as d } from "./accounts-deposit.stylex";
import { useAccountRounding } from "./accounts-rounding";
import { accountStyles as s } from "./accounts.stylex";

export interface AccountDepositProps {
	initialStep?: "deposit" | "receive" | undefined;
	address?: string | undefined;
	walletUnavailable?: boolean | undefined;
	networkLabel: string;
	onDone: () => void;
	onClose?: (() => void) | undefined;
	website?: { host: string; fullHost: string } | null | undefined;
	titleId?: string | undefined;
	descriptionId?: string | undefined;
}

/** Receive native SOL at the provider's address without requesting a transfer. */
export function AccountDeposit({
	initialStep = "deposit",
	address,
	walletUnavailable = false,
	networkLabel,
	onDone,
	onClose,
	website,
	titleId,
	descriptionId,
}: AccountDepositProps) {
	const rounding = useAccountRounding();
	const [step, setStep] = useState<"deposit" | "receive">(initialStep);
	const [copyResult, setCopyResult] = useState<{
		address: string;
		status: "copied" | "failed";
	} | null>(null);
	const headingRef = useRef<HTMLHeadingElement>(null);
	const copyAttempt = useRef(0);
	const generatedTitleId = useId();
	const generatedDescriptionId = useId();
	const headingId = titleId ?? generatedTitleId;
	const copyId = descriptionId ?? generatedDescriptionId;
	const receive = step === "receive";
	const addressMidpoint = Math.ceil((address?.length ?? 0) / 2);
	const receiveQr = address ? getAccountReceiveQr(address) : undefined;
	const feedback = copyResult && copyResult.address === address ? copyResult.status : undefined;

	useEffect(() => {
		// Announce each view by its heading after the action that changes the step.
		headingRef.current?.focus({ preventScroll: true });
	}, [step]);

	useEffect(() => {
		if (!copyResult || copyResult.status !== "copied") return;
		const timeout = setTimeout(() => setCopyResult(null), 2_000);
		return () => clearTimeout(timeout);
	}, [copyResult]);

	async function copyAddress() {
		if (!address) return;
		const attempt = ++copyAttempt.current;
		let status: "copied" | "failed";
		try {
			await navigator.clipboard.writeText(address);
			status = "copied";
		} catch {
			status = "failed";
		}
		if (attempt === copyAttempt.current) setCopyResult({ address, status });
	}

	return (
		<section
			{...stylex.props(d.root, receive && d.receiveRoot)}
			style={rounding.style}
			aria-labelledby={headingId}
			aria-describedby={copyId}
		>
			<AccountSurfaceHeader onClose={onClose} website={website} />
			<div {...stylex.props(s.intro)}>
				<h2 {...stylex.props(s.heading, d.heading)} id={headingId} ref={headingRef} tabIndex={-1}>
					{receive ? "Receive funds" : "Deposit"}
				</h2>
				<p {...stylex.props(s.description, receive && !!address && d.srOnly)} id={copyId}>
					{receive
						? address
							? "Scan with your wallet or copy the address below."
							: walletUnavailable
								? "Your receiving address is unavailable."
								: "Connect an account provider to show your receiving address."
						: !address && walletUnavailable
							? "Your wallet is unavailable."
							: "Send SOL from another wallet to fund your account."}
				</p>
			</div>

			{receive ? (
				<>
					{address && receiveQr && (
						<div {...stylex.props(d.receiveCard)} data-vegakey-receive-card="">
							<div {...stylex.props(d.qrFrame)}>
								<Cuer.Context.Provider value={receiveQr.context}>
									<svg
										{...stylex.props(d.qr)}
										width="100%"
										height="100%"
										viewBox={`0 0 ${receiveQr.context.edgeSize} ${receiveQr.context.edgeSize}`}
										xmlns="http://www.w3.org/2000/svg"
										data-vegakey-deposit-qr=""
										data-value={receiveQr.value}
										role="img"
										aria-label="SOL receiving address QR code"
									>
										<title>QR Code</title>
										<Cuer.Finder />
										<path d={receiveQr.cellsPath} fill="currentColor" />
									</svg>
								</Cuer.Context.Provider>
							</div>
							<div {...stylex.props(d.addressGroup)}>
								<span {...stylex.props(d.addressLabel)}>Wallet address</span>
								<div {...stylex.props(d.destinationRow)}>
									<p {...stylex.props(d.address)} aria-label="Receiving address">
										<span {...stylex.props(d.addressLine)}>
											{address.slice(0, addressMidpoint)}
										</span>
										<span {...stylex.props(d.addressLine)}>{address.slice(addressMidpoint)}</span>
									</p>
									<AccountButton
										type="button"
										variant="secondary"
										xstyle={[s.deny, d.copyButton]}
										aria-label="Copy address"
										title={feedback === "copied" ? "Address copied" : "Copy address"}
										onClick={() => {
											void copyAddress();
										}}
									>
										<span {...stylex.props(d.copyIcon)} aria-hidden="true">
											{feedback === "copied" ? <CheckIcon size={24} /> : <CopyIcon size={24} />}
										</span>
									</AccountButton>
								</div>
								{feedback === "failed" ? (
									<p {...stylex.props(d.feedback)} role="alert">
										Couldn't copy the address. Select the address above and copy it manually.
									</p>
								) : (
									<p {...stylex.props(d.srOnly)} role="status">
										{feedback === "copied" ? "Full address copied to clipboard." : ""}
									</p>
								)}
							</div>
						</div>
					)}
					<table {...stylex.props(d.metadata)} aria-label="Receiving details">
						<tbody>
							<tr>
								<th scope="row" {...stylex.props(d.metadataLabel)}>
									Network
								</th>
								<td {...stylex.props(d.metadataValue)}>{networkLabel}</td>
							</tr>
							<tr {...stylex.props(d.metadataRowDivided)}>
								<th scope="row" {...stylex.props(d.metadataLabel)}>
									Asset
								</th>
								<td {...stylex.props(d.metadataValue)}>SOL</td>
							</tr>
						</tbody>
					</table>
					<div {...stylex.props(d.receiveActions)}>
						<AccountButton
							type="button"
							variant="secondary"
							xstyle={[s.action, s.deny]}
							aria-label="Back to deposit"
							onClick={() => {
								setCopyResult(null);
								setStep("deposit");
							}}
						>
							<ArrowLeftIcon size={16} /> Back
						</AccountButton>
						<AccountButton type="button" xstyle={[s.action, s.primary]} onClick={onDone}>
							Done
						</AccountButton>
					</div>
				</>
			) : (
				<>
					<AccountButton
						type="button"
						variant="secondary"
						xstyle={[s.action, s.deny, d.networkButton]}
						disabled={!address && walletUnavailable}
						onClick={() => setStep("receive")}
					>
						<AccountDepositIcon />
						<span {...stylex.props(d.networkText)}>
							<span {...stylex.props(d.networkName)}>Solana</span>
							<span {...stylex.props(d.networkLabel)}>{networkLabel}</span>
						</span>
						<ChevronRightIcon size={16} {...stylex.props(d.icon)} />
					</AccountButton>
					<div {...stylex.props(d.footer)}>
						<AccountButton type="button" variant="text" xstyle={s.action} onClick={onDone}>
							Skip for now
						</AccountButton>
					</div>
				</>
			)}
		</section>
	);
}
