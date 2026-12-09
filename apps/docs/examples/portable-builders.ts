import {
	createPasskeyWalletInlineScopedExecuteInstruction,
	createPasskeyWalletInlineScopedBatchExecuteInstruction,
	encodePasskeyWalletPermissionPolicy,
	hashPasskeyWalletPermissionPolicy,
	PasskeyWalletAlgorithm,
	type PasskeyWalletPermissionPolicy,
} from "@vegakey/sdk/passkey-wallet";

/** Explicit algorithm selection makes the rotating Winternitz signer record writable. */
export function winternitzExecute(
	input: Omit<Parameters<typeof createPasskeyWalletInlineScopedExecuteInstruction>[0], "algorithm">,
) {
	return createPasskeyWalletInlineScopedExecuteInstruction({
		...input,
		algorithm: PasskeyWalletAlgorithm.Winternitz,
	});
}

export function winternitzBatch(
	input: Omit<Parameters<typeof createPasskeyWalletInlineScopedBatchExecuteInstruction>[0], "algorithm">,
) {
	return createPasskeyWalletInlineScopedBatchExecuteInstruction({
		...input,
		algorithm: PasskeyWalletAlgorithm.Winternitz,
	});
}

/** Hash canonical encoded policy bytes with the SDK's domain separation. */
export async function policyHashHex(policy: PasskeyWalletPermissionPolicy): Promise<string> {
	const hash = await hashPasskeyWalletPermissionPolicy(encodePasskeyWalletPermissionPolicy(policy));
	return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
