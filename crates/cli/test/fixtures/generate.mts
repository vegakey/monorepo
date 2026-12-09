// Development-only interoperability fixture. Run from repository root with Bun.
// The shipped executable is native and never loads this file or the SDK.
import { writeFileSync } from "node:fs";
import { blockhash } from "@solana/kit";
import {
	Keypair,
	PublicKey,
	SystemProgram,
	TransactionMessage,
	VersionedTransaction,
} from "../../../../packages/sdk/node_modules/@solana/web3.js";
const payer = await Keypair.fromSeed(new Uint8Array(32).fill(7));
const instruction = SystemProgram.transfer({
	fromPubkey: payer.publicKey,
	toPubkey: new PublicKey(new Uint8Array(32).fill(8)),
	lamports: 1_000_000_000n,
});
const message = new TransactionMessage({
	payerKey: payer.publicKey,
	recentBlockhash: blockhash("11111111111111111111111111111111"),
	instructions: [instruction],
}).compileToV1Message({
	computeUnitLimit: 1_400_000,
	loadedAccountsDataSizeLimit: 64 * 1024 * 1024,
	priorityFeeLamports: 0n,
});
const transaction = new VersionedTransaction(message);
await transaction.sign([payer]);
writeFileSync(
	new URL("./v1-transfer.json", import.meta.url),
	JSON.stringify(
		{
			source:
				"@solana/web3.js 3.2.1 compileToV1Message, payer seed [7;32], recipient [8;32], 1 SOL",
			transactionBase64: Buffer.from(transaction.serialize()).toString("base64"),
		},
		null,
		2,
	) + "\n",
);
import { createHash, createPrivateKey, createECDH, sign } from "node:crypto";
import {
	createPasskeyWalletChallenge,
	encodePasskeyWalletEs256Authorization,
	createPasskeyWalletEs256VerifyInstruction,
	encodePasskeyWalletScopedExecuteAction,
	encodePasskeyWalletScopedBatchExecuteAction,
} from "../../../../packages/sdk/src/passkey-wallet";
const address = (n: number) => new PublicKey(new Uint8Array(32).fill(n));
const program = address(1),
	wallet = address(2),
	signer = address(3);
const [vault] = await PublicKey.findProgramAddress(
	[Buffer.from("vegakey-vault-v1"), wallet.toBytes()],
	program,
);
const [policy] = await PublicKey.findProgramAddress(
	[Buffer.from("vegakey-grant-v1"), wallet.toBytes(), signer.toBytes()],
	program,
);
const scalar = Buffer.alloc(32);
scalar[31] = 1;
const ec = createECDH("prime256v1");
ec.setPrivateKey(scalar);
const uncompressed = ec.getPublicKey(undefined, "uncompressed");
const software = createPrivateKey({
	format: "jwk",
	key: {
		kty: "EC",
		crv: "P-256",
		x: uncompressed.subarray(1, 33).toString("base64url"),
		y: uncompressed.subarray(33).toString("base64url"),
		d: scalar.toString("base64url"),
	},
});
const compressed = ec.getPublicKey(undefined, "compressed");
const origin = "https://account.example.com",
	rpId = "example.com",
	domain = new Uint8Array(32).fill(4);
const binding = {
	version: 1,
	name: "Agent",
	publicKey: compressed.toString("base64"),
	signerAddress: signer.toBase58(),
	policyAddress: policy.toBase58(),
	wallet: {
		walletAddress: wallet.toBase58(),
		address: vault.toBase58(),
		programAddress: program.toBase58(),
		domain: Buffer.from(domain).toString("base64"),
		rpId,
		origins: [origin],
	},
};
const call = {
	targetProgram: new PublicKey("11111111111111111111111111111111").toBytes(),
	accounts: [
		{ address: vault.toBytes(), isSigner: true, isWritable: true },
		{ address: address(8).toBytes(), isSigner: false, isWritable: true },
	],
	data: Buffer.from([2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]),
};
const cases = [];
for (const kind of [14, 16, 17] as const) {
	const action =
		kind === 14
			? signer.toBytes()
			: kind === 16
				? encodePasskeyWalletScopedExecuteAction({ signerAddress: signer.toBytes(), action: call })
				: await encodePasskeyWalletScopedBatchExecuteAction({
						signerAddress: signer.toBytes(),
						action: { instructions: [call, call] },
					});
	const auth = {
		programAddress: program.toBytes(),
		walletAddress: wallet.toBytes(),
		domain,
		nonce: 9007199254740993n,
		expiry: 400n,
		kind,
		action,
	};
	const challenge = await createPasskeyWalletChallenge(auth);
	const authenticatorData = Buffer.alloc(37);
	createHash("sha256").update(rpId).digest().copy(authenticatorData);
	authenticatorData[32] = 5;
	const clientDataJSON = Buffer.from(
		JSON.stringify({
			type: "webauthn.get",
			challenge: Buffer.from(challenge).toString("base64url"),
			origin,
			crossOrigin: false,
		}),
	);
	const assertionMessage = Buffer.concat([
		authenticatorData,
		createHash("sha256").update(clientDataJSON).digest(),
	]);
	const signature = sign("sha256", assertionMessage, software);
	const assertion = { authenticatorData, clientDataJSON, signature };
	const payload = await encodePasskeyWalletEs256Authorization(auth, assertion, {
		rpIdHash: authenticatorData.subarray(0, 32),
		origin,
	});
	const verify = await createPasskeyWalletEs256VerifyInstruction({
		publicKey: compressed,
		assertion,
	});
	cases.push({
		kind,
		actionBase64: Buffer.from(action).toString("base64"),
		payloadBase64: Buffer.from(payload).toString("base64"),
		verifyBase64: Buffer.from(verify.data).toString("base64"),
	});
}
writeFileSync(
	new URL("./authorization.json", import.meta.url),
	JSON.stringify(
		{
			source:
				"SDK canonical challenge, ES256 authorization and precompile builders; scalar=1; nonce=9007199254740993; expiry=400",
			binding,
			cases,
		},
		null,
		2,
	) + "\n",
);
