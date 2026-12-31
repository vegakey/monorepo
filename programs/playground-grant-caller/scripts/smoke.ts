import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PublicKey as LegacyPublicKey } from "@solana/web3.js";
import {
	Connection,
	Keypair,
	PublicKey,
	SYSVAR_CLOCK_PUBKEY,
	SystemProgram,
	TransactionInstruction,
	TransactionMessage,
	VersionedTransaction,
} from "../../../packages/sdk/src/solana-runtime";
import * as walletSdk from "../../../packages/sdk/src/passkey-wallet";
import { derivePlaygroundGrantAuthority, wrapPlaygroundNativeInstruction } from "../client";
import { readLocalPlaygroundGrantCallerConfig } from "./local";

// Fresh synthetic ML-DSA root assertions exercise the deployed wallet. These are
// test credentials, never browser passkeys or retained user wallet credentials.
const config = await readLocalPlaygroundGrantCallerConfig();
const connection = new Connection(config.rpcUrl, {
	commitment: "confirmed",
	disableRetryOnRateLimit: true,
});
const payer = await Keypair.fromSecretKey(
	Uint8Array.from(
		JSON.parse(
			await readFile(
				fileURLToPath(new URL("../../vega/.surfpool/payer.json", import.meta.url)),
				"utf8",
			),
		),
	),
);
const program = new PublicKey(config.walletProgramAddress);
const caller = new PublicKey(config.callerProgramAddress);
const wallet = await Keypair.generate();
const record = await Keypair.generate();
const recipient = (await Keypair.generate()).publicKey;
const [vault] = await PublicKey.findProgramAddress(
	walletSdk.getPasskeyWalletVaultSeeds(wallet.publicKey.toBytes()).map((seed) => Buffer.from(seed)),
	program,
);
const authority = new PublicKey(
	(await derivePlaygroundGrantAuthority(wallet.publicKey, caller)).toBytes(),
);
const addresses = {
	programAddress: program.toBytes(),
	walletAddress: wallet.publicKey.toBytes(),
	signerAddress: record.publicKey.toBytes(),
	vaultAddress: vault.toBytes(),
	authorityAddress: authority.toBytes(),
	...(await walletSdk.derivePasskeyWalletPermissionAddresses({
		programAddress: program.toBytes(),
		walletAddress: wallet.publicKey.toBytes(),
		signerAddress: record.publicKey.toBytes(),
	})),
};
const { privateKey, publicKey } = generateKeyPairSync("ml-dsa-44");
const rawPublicKey = publicKey.export({ format: "der", type: "spki" }).subarray(-1312);
const domain = randomBytes(32);
const rpIdHash = createHash("sha256").update("localhost").digest();
const origin = "http://localhost";
const signatures: { name: string; signature: string }[] = [];
let transactionNumber = 0;

function instruction(value: walletSdk.PasskeyWalletInstruction): TransactionInstruction {
	return new TransactionInstruction({
		programId: new PublicKey(value.programAddress),
		keys: value.accounts.map((meta) => ({
			pubkey: new PublicKey(meta.address),
			isSigner: meta.isSigner,
			isWritable: meta.isWritable,
		})),
		data: Buffer.from(value.data),
	});
}
async function wrapped(nativeInstruction: TransactionInstruction): Promise<TransactionInstruction> {
	return new TransactionInstruction(
		await wrapPlaygroundNativeInstruction(nativeInstruction, caller),
	);
}
async function transaction(instructions: TransactionInstruction[], signers: Keypair[] = []) {
	const { blockhash } = await connection.getLatestBlockhash();
	const result = new VersionedTransaction(
		new TransactionMessage({
			payerKey: payer.publicKey,
			recentBlockhash: blockhash,
			instructions,
		}).compileToV1Message({
			computeUnitLimit: 1_400_000,
			loadedAccountsDataSizeLimit: 64 * 1024 * 1024,
			priorityFeeLamports: BigInt(++transactionNumber),
		}),
	);
	await result.sign([payer, ...signers]);
	return result;
}
async function send(
	name: string,
	instructions: TransactionInstruction[],
	signers: Keypair[] = [],
	failure = false,
) {
	const signed = await transaction(instructions, signers);
	const simulation = await connection.simulateTransaction(signed, {
		commitment: "confirmed",
		sigVerify: true,
	});
	if (failure) assert(simulation.value.err, `${name} must fail`);
	else
		assert.equal(
			simulation.value.err,
			null,
			`${name}: ${JSON.stringify(simulation.value.err, (_, value) => (typeof value === "bigint" ? value.toString() : value))} ${simulation.value.logs?.join("\n")}`,
		);
	const signature = await connection.sendRawTransaction(signed.serialize(), {
		skipPreflight: true,
		maxRetries: 0n,
	});
	const deadline = Date.now() + 30_000;
	while (Date.now() < deadline) {
		const { value } = await connection.getSignatureStatuses([signature], {
			searchTransactionHistory: true,
		});
		const status = value[0];
		if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") {
			if (failure) assert(status.err, `${name}: committed rejection expected`);
			else assert.equal(status.err, null, `${name}: submitted transaction failed`);
			signatures.push({ name, signature });
			return simulation.value.logs ?? [];
		}
		await Bun.sleep(100);
	}
	throw new Error(`${name}: confirmation timed out`);
}
const clock = await connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY);
assert(clock);
const expiry = Buffer.from(clock.data).readBigInt64LE(32) + 1800n;
async function proof(kind: 9 | 18, nonce: bigint, action: Uint8Array) {
	const approval = { ...addresses, domain, nonce, expiry, kind, action };
	const clientDataJSON = Buffer.from(
		JSON.stringify({
			type: "webauthn.get",
			origin,
			challenge: Buffer.from(await walletSdk.createPasskeyWalletChallenge(approval)).toString(
				"base64url",
			),
		}),
	);
	const authenticatorData = Buffer.concat([rpIdHash, Buffer.from([5, 0, 0, 0, 0])]);
	return walletSdk.encodePasskeyWalletAuthorization(
		approval,
		{
			authenticatorData,
			clientDataJSON,
			signature: sign(
				null,
				await walletSdk.encodePasskeyWalletAssertionMessage({ authenticatorData, clientDataJSON }),
				privateKey,
			),
		},
		{ rpIdHash, origin },
	);
}
async function snapshot() {
	const accounts = await connection.getMultipleAccountsInfo([
		wallet.publicKey,
		record.publicKey,
		new PublicKey(addresses.policyAddress),
		new PublicKey(addresses.controlAddress),
		vault,
		recipient,
	]);
	return accounts.map(
		(account) =>
			account && {
				data: Buffer.from(account.data).toString("hex"),
				lamports: String(account.lamports),
				owner: account.owner.toBase58(),
			},
	);
}
function call(amount: bigint): walletSdk.PasskeyWalletCpiAction {
	const transfer = SystemProgram.transfer({
		fromPubkey: vault,
		toPubkey: recipient,
		lamports: amount,
	});
	return {
		targetProgram: transfer.programId.toBytes(),
		data: transfer.data,
		accounts: transfer.keys.map((key) => ({
			address: key.pubkey.toBytes(),
			isSigner: key.isSigner,
			isWritable: key.isWritable,
		})),
	};
}
function native(sequence: bigint, amount = 1_000_000n) {
	return instruction(
		walletSdk.createPasskeyWalletNativeExecuteInstruction({
			...addresses,
			sequence,
			expiry,
			action: call(amount),
		}),
	);
}

{
	for (const [account, size] of [
		[wallet, walletSdk.PASSKEY_WALLET_ACCOUNT_SIZE],
		[record, walletSdk.PASSKEY_WALLET_NATIVE_AUTHORITY_SIZE],
	] as const) {
		await send(
			"create test account",
			[
				SystemProgram.createAccount({
					fromPubkey: payer.publicKey,
					newAccountPubkey: account.publicKey,
					lamports: await connection.getMinimumBalanceForRentExemption(size),
					space: size,
					programId: program,
				}),
			],
			[account],
		);
	}
	const initial = walletSdk.encodePasskeyWalletMultiOriginInitialization({
		domain,
		rpIdHash,
		origins: [origin],
		publicKey: rawPublicKey,
	});
	await send(
		"initialize",
		[
			instruction(
				walletSdk.createPasskeyWalletInlineMultiOriginInitializeInstruction({
					...addresses,
					initializationPayload: initial,
				}),
			),
		],
		[wallet],
	);
	const activation = await walletSdk.encodePasskeyWalletActivationAction({
		genesisHash: new LegacyPublicKey(config.genesisHash).toBytes(),
		ceremonyContext: randomBytes(32),
		domain,
		rpIdHash,
		origins: [origin],
		publicKey: rawPublicKey,
	});
	await send("activate", [
		instruction(
			walletSdk.createPasskeyWalletInlineActivateInstruction({
				...addresses,
				authorizationPayload: await proof(9, 0n, activation),
			}),
		),
	]);
	await send("fund vault", [
		SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: vault, lamports: 10_000_000n }),
	]);
	const enrollment = {
		...addresses,
		grantId: 1n,
		policy: walletSdk.permissions.transfers({
			nativeSol: { total: 1_000_000_000n },
			validUntil: expiry,
			maxTransactions: 10,
		}),
	};
	await send(
		"enroll",
		[
			instruction(
				walletSdk.createPasskeyWalletInlineEnrollNativeAuthorityInstruction({
					...addresses,
					...enrollment,
					authorizationPayload: await proof(
						18,
						1n,
						walletSdk.encodePasskeyWalletEnrollNativeAuthorityAction(enrollment),
					),
					payerAddress: payer.publicKey.toBytes(),
					rootAlgorithm: walletSdk.PasskeyWalletAlgorithm.MlDsa44,
				}),
			),
		],
		[record],
	);
	const before = await snapshot();
	const wrongProgram = await wrapped(native(0n));
	wrongProgram.keys[0]!.pubkey = SystemProgram.programId;
	await send("wrong wallet program rejected", [wrongProgram], [], true);
	assert.deepEqual(await snapshot(), before);
	const wrongRoute = await wrapped(native(0n));
	wrongRoute.data[0] = 9;
	await send("root route rejected", [wrongRoute], [], true);
	assert.deepEqual(await snapshot(), before);
	const readonlyVault = await wrapped(native(0n));
	for (const key of readonlyVault.keys) if (key.pubkey.equals(vault)) key.isWritable = false;
	await send("readonly vault privilege preserved", [readonlyVault], [], true);
	assert.deepEqual(await snapshot(), before);
	const unsigned = native(0n);
	unsigned.keys[1]!.isSigner = false;
	const unsignedLogs = await send("unsigned PDA rejected", [unsigned], [], true);
	assert(unsignedLogs.includes(`Program ${program.toBase58()} invoke [1]`));
	assert.deepEqual(await snapshot(), before);
	const foreign = await wrapped(native(0n));
	foreign.keys[2]!.pubkey = new PublicKey(
		(
			await derivePlaygroundGrantAuthority(
				new LegacyPublicKey((await Keypair.generate()).publicKey.toBytes()),
				new LegacyPublicKey(caller.toBytes()),
			)
		).toBytes(),
	);
	await send("foreign wallet PDA rejected", [foreign], [], true);
	assert.deepEqual(await snapshot(), before);
	const successLogs = await send("caller single success", [await wrapped(native(0n))]);
	assert(successLogs.includes(`Program ${caller.toBase58()} invoke [1]`));
	assert(successLogs.includes(`Program ${program.toBase58()} invoke [2]`));
	assert(successLogs.includes(`Program ${SystemProgram.programId.toBase58()} invoke [3]`));
	const after = await snapshot();
	assert.equal(BigInt(after[4]!.lamports), BigInt(before[4]!.lamports) - 1_000_000n);
	assert.equal(BigInt(after[5]!.lamports), BigInt(before[5]?.lamports ?? "0") + 1_000_000n);
	assert.equal(Buffer.from(after[0]!.data, "hex").readBigUInt64LE(16), 3n);
	assert.equal(Buffer.from(after[2]!.data, "hex").readBigUInt64LE(104), 1n);
	const batch = instruction(
		await walletSdk.createPasskeyWalletNativeBatchExecuteInstruction({
			...addresses,
			sequence: 1n,
			expiry,
			action: { instructions: [call(1_000_000n), call(100_000_000n)] },
		}),
	);
	const rollbackLogs = await send("batch CPI rollback", [await wrapped(batch)], [], true);
	assert(
		rollbackLogs.filter((log) => log === `Program ${SystemProgram.programId.toBase58()} invoke [3]`)
			.length === 2,
		"Both downstream transfers must execute",
	);
	assert(
		rollbackLogs.includes(`Program ${SystemProgram.programId.toBase58()} success`),
		"First downstream transfer must succeed before the second fails",
	);
	assert.deepEqual(
		await snapshot(),
		after,
		"Failed batch must roll back transfer, nonce, sequence and grant budget",
	);
	await send("caller batch success after rollback", [
		await wrapped(
			instruction(
				await walletSdk.createPasskeyWalletNativeBatchExecuteInstruction({
					...addresses,
					sequence: 1n,
					expiry,
					action: { instructions: [call(1_000_000n), call(1_000_000n)] },
				}),
			),
		),
	]);
	console.log(
		JSON.stringify(
			{
				caller: config.callerProgramAddress,
				wallet: wallet.publicKey.toBase58(),
				authority: authority.toBase58(),
				checks: [
					"wrong wallet program rejection",
					"root route rejection",
					"readonly vault privilege preserved",
					"unsigned PDA rejection",
					"foreign wallet PDA rejection",
					"single invoke_signed success",
					"second CPI failure rolls back first transfer and all grant counters",
					"batch success reuses rolled-back sequence",
				],
				signatures: signatures.filter(({ name }) => name !== "create test account"),
			},
			null,
			2,
		),
	);
}
