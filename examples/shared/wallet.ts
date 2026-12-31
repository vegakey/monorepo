import { normalizePermissionAddress } from "@vegakey/sdk/passkey-wallet";
import { createVegakeyWalletSessionClient } from "@vegakey/sdk/wallet-session";
import { createPasskeyWalletSponsorshipProxy } from "@vegakey/sdk/passkey-wallet/sponsorship";
/** Invoke only in a browser effect or mount. Importing this module is SSR safe. */
export async function connectWallet(signal: AbortSignal): Promise<Wallet> {
	const response = await fetch("/api/config", { signal });
	if (!response.ok) throw new Error("Wallet configuration unavailable");
	const config = await response.json();
	const sponsor = await createPasskeyWalletSponsorshipProxy({
		network: config.network,
		url: new URL("/api/sponsor", location.origin).href,
		signal,
	});
	signal.throwIfAborted();
	return createVegakeyWalletSessionClient({
		...config,
		sponsor,
		scope: "starter-wallet-v1",
		name: "Wallet session starter",
	});
}
export type Wallet = ReturnType<typeof createVegakeyWalletSessionClient>;
/** Local controls are advisory. The SDK rechecks finalized authority before signing. */
export function walletActions(state: ReturnType<Wallet["getState"]>) {
	const available =
		!state.closed && !state.needsReconciliation && state.operation?.outcome !== "pending";
	return {
		review:
			available &&
			!state.binding &&
			(state.status === "disconnected" || state.status === "pending"),
		activate: available && !!state.binding && state.status === "pending",
		send: available && !!state.binding && state.status === "active",
	};
}
/** Validate before retaining an ID. Validation grants no authority to submit. */
export function validateTransferInput(wallet: Wallet, recipient: string, amount: bigint | string) {
	if (!walletActions(wallet.getState()).send)
		throw new Error("Activate approved wallet access before sending.");
	if (typeof amount !== "bigint" && (typeof amount !== "string" || !/^[0-9]+$/.test(amount)))
		throw new Error("Enter a positive integer number of lamports.");
	const lamports = BigInt(amount);
	if (lamports <= 0n || lamports > 0xffff_ffff_ffff_ffffn)
		throw new Error(
			"Enter a positive integer number of lamports within the unsigned 64-bit range.",
		);
	normalizePermissionAddress(recipient);
	return { recipient, lamports };
}
/** Persist public operation IDs before submission so reload can recover the exact operation. */
export async function transfer(wallet: Wallet, recipient: string, amount: bigint | string) {
	const { lamports } = validateTransferInput(wallet, recipient, amount);
	if (localStorage.getItem("wallet-pending-operation"))
		throw new Error("Recover the pending operation first.");
	const operationId = crypto.randomUUID();
	localStorage.setItem("wallet-pending-operation", operationId);
	const operation = await wallet.operations.transfer({ operationId, recipient, lamports });
	const state = await operation.wait();
	if (state.outcome !== "pending") localStorage.removeItem("wallet-pending-operation");
	return state;
}
export async function recover(wallet: Wallet) {
	await wallet.restore({ readOnly: true });
	const id = localStorage.getItem("wallet-pending-operation");
	const operation = id ? await wallet.operations.get(id) : null;
	if (!operation && id)
		throw new Error(
			"No retained operation exists for this ID. Review the prior request before explicitly discarding its ID.",
		);
	if (!operation) return null;
	const state = await operation.reconcile();
	if (state.outcome !== "pending") localStorage.removeItem("wallet-pending-operation");
	return state;
}
