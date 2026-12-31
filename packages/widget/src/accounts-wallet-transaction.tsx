import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import { AccountButton } from "./accounts-button";
import type { VegakeyDevnetWallet } from "./accounts-devnet-wallet";
import { accountStyles as s } from "./accounts.stylex";
import { devnetWalletStyles as d } from "./accounts-devnet-wallet.stylex";
import { emailStyles as e } from "./accounts-email.stylex";

export type VegakeyPendingWalletTransaction = {
	readonly signature: string;
	readonly kind: "grant" | "revoke" | "transfer" | "activate";
	readonly status: "pending" | "confirmed" | "failed";
	readonly operationId?: string;
	readonly canResume?: boolean;
};
type Owner = {
	active: boolean;
	busy: boolean;
	terminal: boolean;
	checkFailed: boolean;
	controller: AbortController;
	refresh: (force?: boolean) => Promise<void>;
	confirmationTimer?: ReturnType<typeof setTimeout> | undefined;
	pollTimer?: ReturnType<typeof setTimeout> | undefined;
	completedOperation?: string | undefined;
	transaction?: VegakeyPendingWalletTransaction | null | undefined;
};
type View = {
	wallet: VegakeyDevnetWallet;
	transaction: VegakeyPendingWalletTransaction | null;
	error: string;
	busy: boolean;
};

async function transactionRequest<T>(
	owner: Owner,
	perform: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
	const budget = new AbortController();
	const timer = setTimeout(
		() => budget.abort(new Error("The transaction check took too long. Try again.")),
		20_000,
	);
	const signal = AbortSignal.any([owner.controller.signal, budget.signal]);
	let rejectAbort!: (reason: unknown) => void;
	const aborted = new Promise<never>((_resolve, reject) => {
		rejectAbort = reject;
	});
	const onAbort = () => rejectAbort(signal.reason);
	signal.addEventListener("abort", onAbort, { once: true });
	try {
		signal.throwIfAborted();
		return await Promise.race([perform(signal), aborted]);
	} finally {
		clearTimeout(timer);
		signal.removeEventListener("abort", onAbort);
	}
}

/** Reconcile retained operations and acknowledge confirmed hosted transfers before dismissal. */
export function AccountWalletTransaction({
	wallet,
	disabled = false,
	showDiscoveryError = true,
	onReconciled,
	onVisibilityChange,
	onTransferConfirmed,
	onMutationBlockedChange,
}: {
	wallet: VegakeyDevnetWallet;
	disabled?: boolean;
	/** Discovery errors belong to the send recovery flow, not the account overview. */
	showDiscoveryError?: boolean;
	onReconciled?: () => void;
	onVisibilityChange?: (visible: boolean) => void;
	onTransferConfirmed?: ((signature: string) => void) | undefined;
	onMutationBlockedChange?: ((blocked: boolean) => void) | undefined;
}) {
	const [view, setView] = useState<View | null>(null);
	const ownerRef = useRef<Owner | null>(null);
	useEffect(() => {
		const read = wallet.getPendingTransaction;
		if (!read || disabled) return;
		const owner: Owner = {
			active: true,
			busy: false,
			terminal: false,
			checkFailed: false,
			controller: new AbortController(),
			refresh: async () => {},
		};
		ownerRef.current = owner;
		// Until the first authoritative read, an unresolved action may still exist.
		onMutationBlockedChange?.(true);
		owner.refresh = async (force = false) => {
			if (!owner.active || owner.busy || (owner.terminal && !force)) return;
			clearTimeout(owner.pollTimer);
			owner.busy = true;
			setView((current) => (current?.wallet === wallet ? { ...current, busy: true } : null));
			try {
				const transaction = await transactionRequest(owner, read);
				if (!owner.active || ownerRef.current !== owner) return;
				const recovered = owner.checkFailed;
				owner.checkFailed = false;
				owner.transaction = transaction;
				if (owner.active) onMutationBlockedChange?.(Boolean(transaction));
				owner.terminal = Boolean(transaction && transaction.status !== "pending");
				const operationId = transaction?.operationId ?? transaction?.signature;
				if (
					owner.active &&
					onTransferConfirmed &&
					transaction?.kind === "transfer" &&
					transaction.status === "confirmed" &&
					transaction.signature
				) {
					if (owner.completedOperation === operationId) return;
					if (wallet.acknowledgeTransaction) {
						await transactionRequest(owner, (signal) =>
							wallet.acknowledgeTransaction!(operationId!, signal),
						);
					}
					if (!owner.active) return;
					setView({ wallet, transaction, error: "", busy: true });
					onVisibilityChange?.(true);
					owner.confirmationTimer = setTimeout(() => {
						if (!owner.active || ownerRef.current !== owner) return;
						owner.completedOperation = operationId;
						owner.confirmationTimer = undefined;
						owner.busy = false;
						setView({ wallet, transaction: null, error: "", busy: false });
						onVisibilityChange?.(false);
						onMutationBlockedChange?.(false);
						try {
							onTransferConfirmed(transaction.signature);
						} catch {
							// A confirmed transfer remains final if host dismissal fails.
						}
					}, 1_500);
					return;
				}
				if (owner.active) {
					setView({ wallet, transaction, error: "", busy: false });
					onVisibilityChange?.(Boolean(transaction));
					if (recovered && !transaction) onReconciled?.();
				}
			} catch (cause) {
				if (owner.active) {
					owner.checkFailed = true;
					setView((current) => ({
						wallet,
						transaction: current?.wallet === wallet ? current.transaction : null,
						error: cause instanceof Error ? cause.message : "Couldn’t check this transaction.",
						busy: false,
					}));
					// A failed status read is not evidence of a retained operation.
					// Keep known wallet details visible while preventing another send.
					onVisibilityChange?.(Boolean(owner.transaction));
					onMutationBlockedChange?.(true);
				}
			} finally {
				if (!owner.confirmationTimer) {
					owner.busy = false;
					if (owner.active && !owner.terminal)
						owner.pollTimer = setTimeout(() => void owner.refresh(), 2_000);
				}
			}
		};
		void owner.refresh();
		const focus = () => void owner.refresh();
		window.addEventListener("focus", focus);
		return () => {
			owner.active = false;
			owner.controller.abort();
			clearTimeout(owner.confirmationTimer);
			clearTimeout(owner.pollTimer);
			if (ownerRef.current === owner) ownerRef.current = null;
			window.removeEventListener("focus", focus);
		};
	}, [wallet, disabled, onVisibilityChange, onTransferConfirmed, onMutationBlockedChange]);

	const current = view?.wallet === wallet ? view : null;
	const transaction = current?.transaction;
	async function acknowledge() {
		const owner = ownerRef.current;
		const acknowledgeTransaction = wallet.acknowledgeTransaction;
		if (disabled || !owner?.active || owner.busy || !transaction || !acknowledgeTransaction) return;
		owner.busy = true;
		setView({ wallet, transaction, error: "", busy: true });
		try {
			await transactionRequest(owner, (signal) =>
				acknowledgeTransaction(transaction.operationId ?? transaction.signature, signal),
			);
			if (owner.active) {
				owner.terminal = false;
				owner.transaction = null;
				setView({ wallet, transaction: null, error: "", busy: false });
				onVisibilityChange?.(false);
				onMutationBlockedChange?.(false);
				onReconciled?.();
			}
		} catch (cause) {
			if (owner.active)
				setView({
					wallet,
					transaction,
					error: cause instanceof Error ? cause.message : "Couldn’t resolve this transaction.",
					busy: false,
				});
		} finally {
			owner.busy = false;
			clearTimeout(owner.pollTimer);
			if (owner.active && !owner.terminal)
				owner.pollTimer = setTimeout(() => void owner.refresh(), 2_000);
		}
	}
	async function resume() {
		const owner = ownerRef.current;
		if (
			disabled ||
			!owner?.active ||
			owner.busy ||
			!transaction?.operationId ||
			!wallet.resumeTransaction
		)
			return;
		owner.busy = true;
		setView({ wallet, transaction, error: "", busy: true });
		try {
			await transactionRequest(owner, (signal) =>
				wallet.resumeTransaction!(transaction.operationId!, signal),
			);
		} catch (cause) {
			if (owner.active)
				setView({
					wallet,
					transaction,
					error: cause instanceof Error ? cause.message : "Couldn’t continue this transfer.",
					busy: false,
				});
			return;
		} finally {
			owner.busy = false;
			clearTimeout(owner.pollTimer);
			if (owner.active) owner.pollTimer = setTimeout(() => void owner.refresh(), 2_000);
		}
		await owner.refresh();
	}
	if (!transaction && (!current?.error || !showDiscoveryError)) return null;
	const operation =
		transaction?.kind === "transfer"
			? "Transfer"
			: transaction?.kind === "activate"
				? "Activation"
				: transaction?.kind === "grant"
					? "Approval"
					: "Revocation";
	const terminal = transaction && transaction.status !== "pending";
	const confirming = Boolean(
		onTransferConfirmed &&
		transaction?.kind === "transfer" &&
		transaction.status === "confirmed" &&
		transaction.signature &&
		current?.busy,
	);
	const canResume = Boolean(
		transaction?.status === "pending" &&
		transaction.canResume &&
		transaction.operationId &&
		wallet.resumeTransaction,
	);
	return (
		<section
			{...stylex.props(s.panel, e.root)}
			aria-label="Account activity"
			aria-busy={current?.busy}
		>
			<strong>Account activity</strong>
			{transaction && (
				<>
					<p {...stylex.props(d.copy)} role="status">
						{confirming
							? "Transfer confirmed."
							: onTransferConfirmed && transaction.kind === "transfer" && !terminal
								? "Confirming transfer…"
								: terminal
									? `${operation} ${transaction.status}. Review the result before continuing.`
									: "Awaiting confirmation. Check this transaction before trying again."}
					</p>
					{transaction.signature && (
						<span
							{...stylex.props(d.addressText)}
							aria-label="Pending transaction signature"
							title={transaction.signature}
						>
							{transaction.signature}
						</span>
					)}
				</>
			)}
			{current?.error && (
				<p {...stylex.props(d.transactionError)} role="alert">
					{current.error}
				</p>
			)}
			{!confirming && !canResume && !(terminal && wallet.acknowledgeTransaction) && (
				<AccountButton
					type="button"
					variant="secondary"
					xstyle={[s.action, s.deny]}
					disabled={disabled || current?.busy}
					onClick={() => void ownerRef.current?.refresh(true)}
				>
					{transaction ? "Check transaction" : "Check activity"}
				</AccountButton>
			)}
			{canResume && (
				<AccountButton
					type="button"
					xstyle={[s.action, s.primary]}
					disabled={disabled || current?.busy}
					onClick={() => void resume()}
				>
					Continue transfer
				</AccountButton>
			)}
			{confirming ? (
				<AccountButton type="button" xstyle={[s.action, s.primary]} disabled>
					Confirmed
				</AccountButton>
			) : (
				terminal &&
				wallet.acknowledgeTransaction && (
					<AccountButton
						type="button"
						xstyle={[s.action, s.primary]}
						disabled={disabled || current?.busy}
						onClick={() => void acknowledge()}
					>
						Continue
					</AccountButton>
				)
			)}
		</section>
	);
}
