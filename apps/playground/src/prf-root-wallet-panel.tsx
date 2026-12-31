import { useEffect, useRef, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import {
	VegakeyButton,
	VegakeyInput,
	VegakeyInputShell,
	VegakeySelect,
} from "@vegakey/design-system/react";
import { PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";
import { HelpTooltip } from "./components/help-tooltip";
import { helpTooltipStyles } from "./components/help-tooltip.stylex";
import { playgroundLocalnetEnabled } from "./localnet-config";
import { PLAYGROUND_SEND_RECIPIENT } from "./playground-recipient";
import { grantExecutionStyles as s } from "./grant-execution-panel.stylex";
import {
	getPrfRootWalletWorkbench,
	type PrfRootAlgorithm,
	type PrfRootSnapshot,
	type PrfRootWalletWorkbench,
} from "./prf-root-wallet";

export interface PrfRootWalletPanelProps {
	enabled?: boolean;
	services?: PrfRootWalletWorkbench;
}
const errorMessage = (error: unknown) =>
	error instanceof Error ? error.message : "The root wallet action did not finish.";
function sol(value: bigint) {
	return `${Number(value) / 1_000_000_000} SOL`;
}

/** An independent Localnet program wallet; account sign-in is not required. */
export function PrfRootWalletPanel({
	enabled = playgroundLocalnetEnabled,
	services = getPrfRootWalletWorkbench(),
}: PrfRootWalletPanelProps) {
	const [algorithm, setAlgorithm] = useState<PrfRootAlgorithm>(PasskeyWalletAlgorithm.MlDsa44);
	const [snapshot, setSnapshot] = useState<PrfRootSnapshot | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [receipt, setReceipt] = useState<string | null>(null);
	const [recipient, setRecipient] = useState(PLAYGROUND_SEND_RECIPIENT);
	const [amount, setAmount] = useState("0.001");
	const operation = useRef<AbortController | null>(null);
	useEffect(() => {
		setSnapshot(null);
		setError(null);
		setReceipt(null);
		if (!enabled) return;
		const controller = new AbortController();
		void services
			.refresh(algorithm, controller.signal)
			.then((value) => {
				if (!controller.signal.aborted) setSnapshot(value);
			})
			.catch((cause: unknown) => {
				if (!controller.signal.aborted) setError(errorMessage(cause));
			});
		return () => {
			controller.abort();
		};
	}, [enabled, services, algorithm]);
	useEffect(() => () => operation.current?.abort(), []);
	async function run(kind: "create" | "transfer" | "fund" | "refresh" | "acknowledge") {
		if (!enabled || operation.current) return;
		const controller = new AbortController();
		operation.current = controller;
		setBusy(kind);
		setError(null);
		setReceipt(null);
		try {
			let next: PrfRootSnapshot | null;
			if (kind === "create") next = await services.createOrResume(algorithm, controller.signal);
			else if (kind === "fund") next = await services.fund(algorithm, controller.signal);
			else if (kind === "transfer") {
				const result = await services.transfer(algorithm, { recipient, amount }, controller.signal);
				setReceipt(result.signature);
				next = result.snapshot;
			} else if (kind === "acknowledge" && snapshot?.pending)
				next = await services.acknowledge(algorithm, snapshot.pending.signature, controller.signal);
			else next = await services.refresh(algorithm, controller.signal);
			setSnapshot(next);
		} catch (cause) {
			setError(
				controller.signal.aborted
					? "Action cancelled. Check retained transactions before retrying."
					: errorMessage(cause),
			);
			// A cancelled prompt or unknown broadcast never deletes durable custody or intent.
			try {
				setSnapshot(await services.refresh(algorithm));
			} catch {
				setSnapshot(null);
			}
		} finally {
			operation.current = null;
			setBusy(null);
		}
	}
	const blocked = !enabled || Boolean(busy);
	return (
		<section aria-label="PRF-protected PQ root wallet" {...stylex.props(s.fields)}>
			<div {...stylex.props(helpTooltipStyles.row)}>
				<h2 {...stylex.props(s.heading)}>Passkey-protected PQ wallet root</h2>
				<HelpTooltip label="About wallet root">
					Create an independent Localnet wallet. Your existing passkey unlocks an encrypted software
					root; the program verifies its post-quantum signature.
				</HelpTooltip>
			</div>
			{!enabled && (
				<p role="status" {...stylex.props(s.muted)}>
					Run <code>just playground-localnet</code> to use this workbench.
				</p>
			)}
			<div {...stylex.props(helpTooltipStyles.row)}>
				<label htmlFor="prf-root-algorithm" {...stylex.props(s.label)}>
					Root signing scheme
				</label>
				<HelpTooltip label="About root signing scheme">
					Choose an existing PRF-capable passkey in the browser prompt. Winternitz is available for
					delegates. Native ES256 remains in account sign-in.
				</HelpTooltip>
			</div>
			<VegakeySelect
				id="prf-root-algorithm"
				value={algorithm}
				options={[
					{ value: PasskeyWalletAlgorithm.MlDsa44, label: "ML-DSA-44" },
					{ value: PasskeyWalletAlgorithm.Falcon512, label: "Falcon-512" },
				]}
				onValueChange={(value) => setAlgorithm(value)}
				disabled={blocked}
			/>
			<VegakeyButton
				disabled={blocked || Boolean(snapshot?.pending)}
				onClick={() => void run("create")}
			>
				Create or resume PQ wallet
			</VegakeyButton>
			{snapshot && (
				<div {...stylex.props(s.result)}>
					<p {...stylex.props(s.status)}>
						{snapshot.state === "active"
							? "Active PQ root wallet"
							: "Saved PQ root — resume activation"}
					</p>
					<dl {...stylex.props(s.settings)}>
						<dt>Wallet state</dt>
						<dd aria-label="PQ wallet state address" {...stylex.props(s.settingValue)}>
							{snapshot.walletAddress}
						</dd>
						<dt>Vault</dt>
						<dd aria-label="PQ wallet vault" {...stylex.props(s.settingValue)}>
							{snapshot.vaultAddress}
						</dd>
						<dt {...stylex.props(helpTooltipStyles.row)}>
							Signing authority
							<HelpTooltip label="About wallet signing authority">
								Ed25519 allocation metadata identifies this state account. The local payer pays
								fees; the PQ root authorizes vault spending.
							</HelpTooltip>
						</dt>
						<dd {...stylex.props(s.settingValue)}>
							{snapshot.algorithm === PasskeyWalletAlgorithm.MlDsa44 ? "ML-DSA-44" : "Falcon-512"}{" "}
							root
						</dd>
						<dt>Protection</dt>
						<dd {...stylex.props(s.settingValue)}>Existing passkey PRF · encrypted in IndexedDB</dd>
						<dt>Balance</dt>
						<dd {...stylex.props(s.settingValue)}>{sol(snapshot.balance)}</dd>
					</dl>
					<VegakeyButton
						variant="secondary"
						disabled={blocked || Boolean(snapshot.pending)}
						onClick={() => void run("fund")}
					>
						Fund local test SOL
					</VegakeyButton>
					{snapshot.pending && (
						<div role="status" {...stylex.props(s.fields)}>
							<p {...stylex.props(s.status)}>
								Retained {snapshot.pending.kind}: {snapshot.pending.status}
							</p>
							<p {...stylex.props(s.address)}>{snapshot.pending.signature}</p>
							<VegakeyButton
								variant="secondary"
								disabled={blocked || snapshot.pending.status === "pending"}
								onClick={() => void run("acknowledge")}
							>
								Acknowledge transaction result
							</VegakeyButton>
						</div>
					)}
					<VegakeyButton variant="secondary" disabled={blocked} onClick={() => void run("refresh")}>
						Check root wallet
					</VegakeyButton>
				</div>
			)}
			<label htmlFor="prf-root-recipient" {...stylex.props(s.label)}>
				Root transaction recipient
			</label>
			<VegakeyInputShell xstyle={s.inputShell}>
				<VegakeyInput
					id="prf-root-recipient"
					value={recipient}
					onChange={(event) => setRecipient(event.currentTarget.value)}
					disabled={blocked}
					autoComplete="off"
					xstyle={s.input}
				/>
			</VegakeyInputShell>
			<label htmlFor="prf-root-amount" {...stylex.props(s.label)}>
				Root transaction amount
			</label>
			<VegakeyInputShell xstyle={s.inputShell}>
				<VegakeyInput
					id="prf-root-amount"
					value={amount}
					onChange={(event) => setAmount(event.currentTarget.value)}
					disabled={blocked}
					inputMode="decimal"
					xstyle={s.input}
				/>
			</VegakeyInputShell>
			<VegakeyButton
				disabled={
					blocked ||
					snapshot?.state !== "active" ||
					Boolean(snapshot?.pending) ||
					!recipient ||
					!amount
				}
				onClick={() => void run("transfer")}
			>
				Send root transaction
			</VegakeyButton>
			{busy && (
				<>
					<p role="status" {...stylex.props(s.muted)}>
						Working on root wallet…
					</p>
					<VegakeyButton variant="secondary" onClick={() => operation.current?.abort()}>
						Cancel root action
					</VegakeyButton>
				</>
			)}
			{error && (
				<p role="alert" {...stylex.props(s.muted)}>
					{error}
				</p>
			)}
			{receipt && (
				<p role="status" {...stylex.props(s.address)}>
					Owner transfer confirmed: {receipt}
				</p>
			)}
		</section>
	);
}
