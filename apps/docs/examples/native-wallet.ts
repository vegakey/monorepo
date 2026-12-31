import {
	createVegakeyWalletSessionClient,
	type NativeWalletOperationHandle,
	type NativeWalletOperationState,
	type NativeWalletSessionOptions,
} from "@vegakey/sdk/wallet-session";
import { nativeWalletPermissions, owners, sol } from "@vegakey/sdk/passkey-wallet";

export function createWallet(
	options: NativeWalletSessionOptions,
): ReturnType<typeof createVegakeyWalletSessionClient> {
	return createVegakeyWalletSessionClient(options);
}
type Wallet = ReturnType<typeof createWallet>;

/** Prepare before the authorization gesture; chainTime is finalized Unix seconds. */
export function finiteTransferPolicy(recipient: string, chainTime: bigint) {
	return nativeWalletPermissions.transfers({
		validFrom: chainTime,
		validUntil: chainTime + 3600n,
		maxTransactions: 10n,
		nativeSol: { total: sol("0.1") },
		recipients: owners([recipient]),
	});
}

/** Invoke directly in the click handler so authorize can reserve its popup. */
export function authorizeWallet(wallet: Wallet, policy: ReturnType<typeof finiteTransferPolicy>) {
	return wallet.authorize({ policy });
}

/** Authorization imports the grant; activation remains a separate explicit operation. */
export function activateWallet(
	wallet: Wallet,
	operationId: string,
): Promise<NativeWalletOperationHandle> {
	return wallet.operations.activate({ operationId });
}

// Infer SDK instruction inputs at its public boundary. A root web3.js v1 import
// is incompatible: the SDK's own dependency is web3.js v3 (bigint RPC fields).
export function executeApprovedInstructions(
	wallet: Wallet,
	input: Parameters<Wallet["operations"]["execute"]>[0],
): Promise<NativeWalletOperationHandle> {
	return wallet.operations.execute(input);
}

/** Reconcile the retained operation id after timeout/reload, without a new submission. */
export async function reconcileOperation(
	wallet: Wallet,
	operationId: string,
): Promise<NativeWalletOperationState | null> {
	const operation = await wallet.operations.get(operationId);
	return operation ? operation.reconcile() : null;
}
