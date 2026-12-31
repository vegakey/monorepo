import {
	invalidateAccountWalletDisplay,
	type VegakeyDevnetWallet,
	type VegakeyPaymentRequestDetails,
} from "@vegakey/widget";
import { PLAYGROUND_SEND_RECIPIENT } from "./playground-recipient";

// Fallback wallets cannot reconcile an uncertain send. Keep their retry block across UI callbacks.
const walletsNeedingPaymentReview = new WeakSet<VegakeyDevnetWallet>();

/** Execute only the playground's fixed payment after the user explicitly approves it. */
export async function approvePlaygroundPayment({
	request,
	wallet,
	network,
	signal,
	isCurrent,
	onApproved,
}: {
	request: VegakeyPaymentRequestDetails;
	wallet: VegakeyDevnetWallet | undefined;
	network: string;
	signal: AbortSignal;
	isCurrent?: () => boolean;
	onApproved?: (() => void) | undefined;
}): Promise<void> {
	function assertCurrent() {
		signal.throwIfAborted();
		if (isCurrent && !isCurrent())
			throw new DOMException(
				"Your account or payment request changed. Review the payment again.",
				"AbortError",
			);
	}
	function assertRequest() {
		if (
			request.currency !== "SOL" ||
			request.amount !== "0.12 SOL" ||
			request.recipient !== PLAYGROUND_SEND_RECIPIENT ||
			request.funding.status !== "ready"
		)
			throw new Error(
				"This playground payment must be a funded 0.12 SOL payment to its recipient.",
			);
	}
	function assertNetwork() {
		if (network !== "devnet" && network !== "localnet")
			throw new Error("Playground payments are available only on Devnet and Localnet.");
		if (wallet?.network !== network)
			throw new Error(
				"Your payment wallet is on a different network. Review it in Manage account.",
			);
	}

	assertCurrent();
	assertRequest();
	if (!wallet)
		throw new Error("Your payment wallet is unavailable. Open Manage account to connect it.");
	assertNetwork();
	if (wallet.getPendingTransaction) {
		const pending = await wallet.getPendingTransaction(signal);
		assertCurrent();
		if (pending)
			throw new Error("Review your previous wallet action in Manage account before paying again.");
	} else if (walletsNeedingPaymentReview.has(wallet)) {
		throw new Error(
			"Review your previous payment in Manage account and reload the playground before paying again.",
		);
	}
	assertCurrent();
	assertRequest();
	assertNetwork();
	// Formatted request metadata never supplies transfer parameters. The adapter confirms the send.
	try {
		const signature = await wallet.sendSol({
			recipient: PLAYGROUND_SEND_RECIPIENT,
			amount: "0.12",
			signal,
			...(onApproved
				? {
						onApproved: () => {
							assertCurrent();
							onApproved();
							assertCurrent();
						},
					}
				: {}),
		});
		assertCurrent();
		if (typeof signature !== "string" || !signature.trim())
			throw new Error(
				"Your payment signature could not be confirmed. Review your wallet in Manage account.",
			);
	} catch (error) {
		// Any failure after calling send might hide a submission; only a journal can clear that doubt.
		if (!wallet.getPendingTransaction) walletsNeedingPaymentReview.add(wallet);
		throw error;
	}
	invalidateAccountWalletDisplay(wallet);
}
