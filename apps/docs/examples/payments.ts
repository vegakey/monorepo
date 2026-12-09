import type { createVegakeyWalletSessionClient } from "@vegakey/sdk/wallet-session";
import { nativeWalletPermissions, owners, sol, tokenUnits } from "@vegakey/sdk/passkey-wallet";

type PaymentWallet = ReturnType<typeof createVegakeyWalletSessionClient>;

export function walletReceiveAddress(wallet: PaymentWallet): string {
	const state = wallet.getState();
	if (!state.binding || !state.vaultAddress)
		throw new Error("Restore or approve a wallet binding before showing a receive address.");
	return state.vaultAddress;
}

export function paymentPolicy(
	recipientOwner: string,
	mint: string,
	verifiedDecimals: number,
	chainTime: bigint,
) {
	return nativeWalletPermissions.transfers({
		validFrom: chainTime,
		validUntil: chainTime + 3600n,
		maxTransactions: 4n,
		nativeSol: { total: sol("0.05") },
		tokens: {
			kind: "exact",
			rules: [
				{
					program: "spl-token",
					mint,
					totalRawAmount: tokenUnits("5", verifiedDecimals),
				},
			],
			token2022Profile: 0,
		},
		recipients: owners([recipientOwner]),
	});
}

export async function sendSolPayment(
	wallet: PaymentWallet,
	operationId: string,
	recipientOwner: string,
) {
	const operation = await wallet.operations.transfer({
		operationId,
		recipient: recipientOwner,
		lamports: sol("0.01"),
	});
	return operation.wait();
}

export function sendSplPayment(
	wallet: PaymentWallet,
	operationId: string,
	mint: string,
	verifiedDecimals: number,
	source: string,
	destination: string,
) {
	return wallet.transferToken({
		operationId,
		programAddress: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
		mint,
		decimals: verifiedDecimals,
		source,
		destination,
		amount: tokenUnits("1.25", verifiedDecimals),
	});
}
