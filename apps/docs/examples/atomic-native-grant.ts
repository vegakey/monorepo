import {
	PasskeyWalletAlgorithm,
	createPasskeyWalletChallenge,
	createPasskeyWalletEs256VerifyInstruction,
	createPasskeyWalletInlineEnrollNativeAuthorityInstruction,
	createPasskeyWalletNativeExecuteInstruction,
	derivePasskeyWalletPermissionAddresses,
	encodePasskeyWalletEnrollNativeAuthorityAction,
	encodePasskeyWalletEs256Authorization,
	owners,
	permissions,
	sol,
	type PasskeyWalletAssertion,
	type PasskeyWalletAssertionPolicy,
	type PasskeyWalletAuthorization,
	type PasskeyWalletCpiAction,
} from "@vegakey/sdk/passkey-wallet";

export async function buildAtomicNativeGrant(input: {
	programAddress: Uint8Array;
	walletAddress: Uint8Array;
	vaultAddress: Uint8Array;
	payerAddress: Uint8Array;
	signerAddress: Uint8Array;
	authorityAddress: Uint8Array;
	recipientAddress: Uint8Array;
	domain: Uint8Array;
	nonce: bigint;
	chainTime: bigint;
	rootPublicKey: Uint8Array;
	rootPolicy: PasskeyWalletAssertionPolicy;
	requestAssertion: (challenge: Uint8Array) => Promise<PasskeyWalletAssertion>;
}) {
	const amount = sol("0.01");
	const expiry = input.chainTime + 300n;
	const policy = permissions.transfers({
		validFrom: input.chainTime,
		validUntil: expiry,
		maxTransactions: 1n,
		nativeSol: { total: amount },
		recipients: owners([input.recipientAddress]),
	});
	const addresses = await derivePasskeyWalletPermissionAddresses(input);
	const enrollment = {
		...input,
		...addresses,
		grantId: input.nonce,
		policy,
		rootAlgorithm: PasskeyWalletAlgorithm.Es256,
	};
	const authorization: PasskeyWalletAuthorization = {
		programAddress: input.programAddress,
		walletAddress: input.walletAddress,
		domain: input.domain,
		nonce: input.nonce,
		expiry,
		kind: 18,
		action: encodePasskeyWalletEnrollNativeAuthorityAction(enrollment),
	};
	const assertion = await input.requestAssertion(await createPasskeyWalletChallenge(authorization));
	const authorizationPayload = await encodePasskeyWalletEs256Authorization(
		authorization,
		assertion,
		input.rootPolicy,
	);
	// System Program transfer: u32 tag 2 followed by u64 lamports, little endian.
	const transferData = new Uint8Array(12);
	const view = new DataView(transferData.buffer);
	view.setUint32(0, 2, true);
	view.setBigUint64(4, amount, true);
	const action: PasskeyWalletCpiAction = {
		targetProgram: new Uint8Array(32),
		accounts: [
			{ address: input.vaultAddress, isSigner: true, isWritable: true },
			{ address: input.recipientAddress, isSigner: false, isWritable: true },
		],
		data: transferData,
	};
	return {
		policyAddress: addresses.policyAddress,
		instructions: [
			await createPasskeyWalletEs256VerifyInstruction({
				publicKey: input.rootPublicKey,
				assertion,
			}),
			createPasskeyWalletInlineEnrollNativeAuthorityInstruction({
				...enrollment,
				authorizationPayload,
			}),
			createPasskeyWalletNativeExecuteInstruction({
				...enrollment,
				sequence: 0n,
				expiry,
				action,
			}),
		],
	};
}
