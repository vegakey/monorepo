import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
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
import type {
	Keypair as DeploymentKeypair,
	PublicKey as DeploymentPublicKey,
} from "@solana/web3.js";
import {
	PASSKEY_WALLET_ACCOUNT_SIZE,
	PASSKEY_WALLET_PUBLIC_KEY_SIZE,
	PASSKEY_WALLET_SIGNATURE_SIZE,
	createPasskeyWalletChallenge,
	createPasskeyWalletInlineMultiOriginInitializeInstruction,
	createPasskeyWalletInlineActivateInstruction,
	createPasskeyWalletInlineExecuteInstruction,
	encodePasskeyWalletActivationAction,
	encodePasskeyWalletMultiOriginInitialization,
	decodePasskeyWalletState,
	encodePasskeyWalletAssertionMessage,
	encodePasskeyWalletAuthorization,
	encodePasskeyWalletCpiAction,
	getPasskeyWalletVaultSeeds,
	type PasskeyWalletAuthorization,
	type PasskeyWalletInstruction,
} from "../../../packages/sdk/src/passkey-wallet";

function instruction(value: PasskeyWalletInstruction): TransactionInstruction {
	return new TransactionInstruction({
		programId: new PublicKey(value.programAddress),
		keys: value.accounts.map((account) => ({
			pubkey: new PublicKey(account.address),
			isSigner: account.isSigner,
			isWritable: account.isWritable,
		})),
		data: Buffer.from(value.data),
	});
}

/** Exercises the deployed SBF program with synthetic ML-DSA assertions, not browser credentials. */
export async function smokeWallet(
	rpcUrl: string,
	deploymentAddress: DeploymentPublicKey,
	payerKeypair: DeploymentKeypair,
): Promise<void> {
	const programId = new PublicKey(deploymentAddress.toBase58());
	const payer = await Keypair.fromSecretKey(payerKeypair.secretKey);
	const lifetime = AbortSignal.timeout(180_000);
	const boundedFetch = async (
		url: Parameters<typeof fetch>[0],
		options: Parameters<typeof fetch>[1],
	) => {
		const response = await fetch(String(url), {
			...(options as RequestInit),
			signal: AbortSignal.any([lifetime, AbortSignal.timeout(10_000)]),
		});
		return response as unknown as Awaited<ReturnType<typeof fetch>>;
	};
	const connection = new Connection(rpcUrl, {
		commitment: "confirmed",
		// Bun adds fetch.preconnect to the type. Connection only calls the fetch signature.
		fetch: boundedFetch as typeof fetch,
		disableRetryOnRateLimit: true,
	});
	const deployed = await connection.getAccountInfo(programId);
	assert.ok(deployed?.executable, "The supplied wallet program must be deployed");
	let transactionNumber = 0;

	async function transaction(
		instructions: TransactionInstruction[],
		signers: Keypair[] = [],
	): Promise<VersionedTransaction> {
		lifetime.throwIfAborted();
		const { blockhash } = await connection.getLatestBlockhash();
		const message = new TransactionMessage({
			payerKey: payer.publicKey,
			recentBlockhash: blockhash,
			instructions,
		}).compileToV1Message({
			computeUnitLimit: 1_400_000,
			loadedAccountsDataSizeLimit: 64 * 1024 * 1024,
			// Distinct messages prevent replay simulation from hitting a transaction cache.
			priorityFeeLamports: BigInt(++transactionNumber),
		});
		const result = new VersionedTransaction(message);
		assert.ok(result.serialize().length <= 4096, "Transaction exceeds 4,096 bytes");
		await result.sign([payer, ...signers]);
		return result;
	}

	async function send(
		instructions: TransactionInstruction[],
		signers: Keypair[] = [],
	): Promise<void> {
		const signed = await transaction(instructions, signers);
		const signature = await connection.sendRawTransaction(signed.serialize(), {
			preflightCommitment: "confirmed",
			maxRetries: 0n,
		});
		const deadline = Date.now() + 30_000;
		while (Date.now() < deadline) {
			lifetime.throwIfAborted();
			const { value } = await connection.getSignatureStatuses([signature], {
				searchTransactionHistory: true,
			});
			const status = value[0];
			if (status) {
				assert.equal(status.err, null, `Transaction ${signature}: ${JSON.stringify(status.err)}`);
				if (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")
					return;
			}
			await delay(100, undefined, { signal: lifetime });
		}
		throw new Error(`Timed out confirming ${signature}`);
	}

	const wallet = await Keypair.generate();
	const recipient = (await Keypair.generate()).publicKey;
	const programAddress = programId.toBytes();
	const walletAddress = wallet.publicKey.toBytes();
	const [vault] = await PublicKey.findProgramAddress(
		getPasskeyWalletVaultSeeds(walletAddress).map((seed) => Buffer.from(seed)),
		programId,
	);
	const { privateKey, publicKey } = generateKeyPairSync("ml-dsa-44");
	const rawPublicKey = publicKey
		.export({ format: "der", type: "spki" })
		.subarray(-PASSKEY_WALLET_PUBLIC_KEY_SIZE);
	const domain = randomBytes(32);
	const rpIdHash = createHash("sha256").update("localhost").digest();
	const origin = "http://localhost";
	const policy = { rpIdHash, origin };
	const initializationPayload = encodePasskeyWalletMultiOriginInitialization({
		domain,
		rpIdHash,
		origins: [origin],
		publicKey: rawPublicKey,
	});
	const walletRent = await connection.getMinimumBalanceForRentExemption(
		PASSKEY_WALLET_ACCOUNT_SIZE,
	);
	await send(
		[
			SystemProgram.createAccount({
				fromPubkey: payer.publicKey,
				newAccountPubkey: wallet.publicKey,
				lamports: walletRent,
				space: PASSKEY_WALLET_ACCOUNT_SIZE,
				programId,
			}),
		],
		[wallet],
	);
	await send(
		[
			instruction(
				createPasskeyWalletInlineMultiOriginInitializeInstruction({
					programAddress,
					walletAddress,
					initializationPayload,
				}),
			),
		],
		[wallet],
	);

	async function snapshot() {
		const [state, vaultAccount, recipientAccount] = await connection.getMultipleAccountsInfo([
			wallet.publicKey,
			vault,
			recipient,
		]);
		assert.ok(state, "Wallet state must exist");
		assert.ok(state.owner.equals(programId), "Wallet must remain program owned");
		return {
			state: state.data,
			walletLamports: state.lamports,
			vaultLamports: vaultAccount?.lamports ?? 0n,
			recipientLamports: recipientAccount?.lamports ?? 0n,
		};
	}
	const initialized = decodePasskeyWalletState((await snapshot()).state);
	assert.equal(initialized.nonce, 0n);
	assert.equal(initialized.busy, false);
	assert.deepEqual(initialized.domain, new Uint8Array(domain));
	assert.deepEqual(initialized.rpIdHash, new Uint8Array(rpIdHash));
	assert.deepEqual(initialized.origins, [origin]);
	const clock = await connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY);
	assert.ok(clock && clock.data.length >= 40, "Clock sysvar is unavailable");
	const expiry = Buffer.from(clock.data).readBigInt64LE(32) + 300n;
	async function proof(kind: 2 | 9, nonce: bigint, action: Uint8Array) {
		const approval: PasskeyWalletAuthorization = {
			programAddress,
			walletAddress,
			domain,
			nonce,
			expiry,
			kind,
			action,
		};
		const clientDataJSON = Buffer.from(
			JSON.stringify({
				type: "webauthn.get",
				origin,
				challenge: Buffer.from(await createPasskeyWalletChallenge(approval)).toString("base64url"),
			}),
		);
		const authenticatorData = Buffer.concat([rpIdHash, Buffer.from([5, 0, 0, 0, 0])]);
		const signature = sign(
			null,
			await encodePasskeyWalletAssertionMessage({ authenticatorData, clientDataJSON }),
			privateKey,
		);
		assert.equal(signature.length, PASSKEY_WALLET_SIGNATURE_SIZE);
		return encodePasskeyWalletAuthorization(
			approval,
			{ authenticatorData, clientDataJSON, signature },
			policy,
		);
	}
	const activation = await encodePasskeyWalletActivationAction({
		genesisHash: new PublicKey(await connection.getGenesisHash()).toBytes(),
		ceremonyContext: randomBytes(32),
		domain,
		rpIdHash,
		origins: [origin],
		publicKey: rawPublicKey,
	});
	await send([
		instruction(
			createPasskeyWalletInlineActivateInstruction({
				programAddress,
				walletAddress,
				authorizationPayload: await proof(9, 0n, activation),
			}),
		),
	]);
	assert.equal(decodePasskeyWalletState((await snapshot()).state).activated, true);
	await send([
		SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: vault, lamports: 5_000_000n }),
	]);
	const amount = 1_000_000n;
	const transfer = SystemProgram.transfer({
		fromPubkey: vault,
		toPubkey: recipient,
		lamports: amount,
	});
	const action = {
		targetProgram: transfer.programId.toBytes(),
		data: transfer.data,
		accounts: transfer.keys.map((meta) => ({
			address: meta.pubkey.toBytes(),
			isSigner: meta.isSigner,
			isWritable: meta.isWritable,
		})),
	};
	const authorizationPayload = await proof(2, 1n, encodePasskeyWalletCpiAction(action));
	const execute = (payload: Uint8Array) =>
		instruction(
			createPasskeyWalletInlineExecuteInstruction({
				programAddress,
				walletAddress,
				vaultAddress: vault.toBytes(),
				action,
				authorizationPayload: payload,
			}),
		);
	async function reject(value: TransactionInstruction, code: number) {
		const before = await snapshot();
		const result = await connection.simulateTransaction(await transaction([value]), {
			commitment: "confirmed",
			sigVerify: true,
		});
		assert.deepEqual(result.value.err, { InstructionError: [0n, { Custom: BigInt(code) }] });
		assert.ok(result.value.logs?.includes(`Program ${programId.toBase58()} invoke [1]`));
		assert.deepEqual(await snapshot(), before, "Rejected approval changed state or balances");
	}
	const invalid = authorizationPayload.slice();
	invalid[invalid.length - 1] = invalid[invalid.length - 1]! ^ 1;
	await reject(execute(invalid), 1);
	const before = await snapshot();
	await send([execute(authorizationPayload)]);
	const after = await snapshot();
	const state = decodePasskeyWalletState(after.state);
	assert.equal(state.nonce, 2n, "Activation and execution must each consume exactly one nonce");
	assert.equal(state.busy, false, "CPI lock must be released");
	assert.equal(after.walletLamports, before.walletLamports);
	assert.equal(after.vaultLamports, before.vaultLamports - amount);
	assert.equal(after.recipientLamports, before.recipientLamports + amount);
	await reject(execute(authorizationPayload), 3);
}
