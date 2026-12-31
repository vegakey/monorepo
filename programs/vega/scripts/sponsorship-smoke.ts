import assert from "node:assert/strict";
import {
	Connection,
	Keypair,
	PublicKey,
	SystemProgram,
	TransactionMessage,
	VersionedTransaction,
	TransactionInstruction,
} from "../../../packages/sdk/src/solana-runtime";

function wire(tx: VersionedTransaction): string {
	return Buffer.from(tx.serialize()).toString("base64");
}

/** Real Kora + Surfpool smoke. Start scripts/sponsorship.ts first. No external SOL. */
export async function smokeSponsorship(gateway = "http://127.0.0.1:8082") {
	const config = (await fetch(`${gateway}/config`).then((r) => r.json())) as {
		programAddress: string;
		sponsorshipPath?: string;
	};
	assert(config.sponsorshipPath, "Gateway must advertise Kora");
	const program = new PublicKey(config.programAddress);
	const call = async <T = unknown>(method: string, params?: unknown): Promise<T> => {
		const response = await fetch(`${gateway}/sponsorship`, {
			method: "POST",
			headers: { "content-type": "application/json", "x-vegakey-network": "localnet" },
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method,
				...(params === undefined ? {} : { params }),
			}),
			signal: AbortSignal.timeout(10_000),
		});
		const value = (await response.json()) as { result?: T; error?: unknown };
		if (!response.ok || value.error)
			throw new Error(`${method} failed (${response.status}): ${JSON.stringify(value.error)}`);
		assert(value.result !== undefined, `${method} must return a result`);
		return value.result;
	};
	const connection = new Connection(`${gateway}/rpc`, "confirmed");
	const payer = new PublicKey(
		(await call<{ signer_address: string }>("getPayerSigner")).signer_address,
	);
	const policy = await call<{
		enabled_methods: { sign_transaction: boolean; sign_and_send_transaction: boolean };
	}>("getConfig");
	assert.equal(policy.enabled_methods.sign_transaction, true);
	assert.equal(policy.enabled_methods.sign_and_send_transaction, false);
	const wallet = await Keypair.generate();
	const payload = await Keypair.generate();
	assert.equal(await connection.getBalance(wallet.publicKey), 0n);
	assert.equal(await connection.getBalance(payload.publicKey), 0n);
	const rentWallet = await connection.getMinimumBalanceForRentExemption(20928);
	const rentPayload = await connection.getMinimumBalanceForRentExemption(8208);
	const build = async (instructions: TransactionInstruction[], signers: Keypair[] = []) => {
		const tx = new VersionedTransaction(
			new TransactionMessage({
				payerKey: payer,
				recentBlockhash: (await connection.getLatestBlockhash()).blockhash,
				instructions,
			}).compileToV1Message({
				computeUnitLimit: 1_400_000,
				loadedAccountsDataSizeLimit: 64 * 1024 * 1024,
				priorityFeeLamports: 0n,
			}),
		);
		assert(tx.serialize().length <= 4096, "Transaction exceeds 4,096 bytes");
		if (signers.length) await tx.sign(signers);
		return tx;
	};
	const send = async (tx: VersionedTransaction) => {
		const result = await call<{ signer_pubkey: string; signed_transaction: string }>(
			"signTransaction",
			{
				transaction: wire(tx),
				signer_key: payer.toBase58(),
			},
		);
		assert.equal(result.signer_pubkey, payer.toBase58());
		const signedWire = Buffer.from(result.signed_transaction, "base64");
		assert(signedWire.length <= 4096, "Transaction exceeds 4,096 bytes");
		const signed = VersionedTransaction.deserialize(signedWire);
		assert.equal(signed.version, 1, "Kora must return Solana v1");
		const message = tx.message.serialize();
		assert(
			Buffer.from(signed.message.serialize()).equals(Buffer.from(message)),
			"Kora must preserve the exact message",
		);
		for (const [index, signature] of signed.signatures.entries()) {
			assert(
				await signed.message.staticAccountKeys[index]!.verifySignature(signature, message),
				"All signatures must verify before submission",
			);
			if (!tx.signatures[index]!.every((byte) => byte === 0))
				assert.deepEqual(signature, tx.signatures[index], "Kora must preserve existing signatures");
		}
		const signature = await connection.sendRawTransaction(signed.serialize());
		const deadline = Date.now() + 10_000;
		while (true) {
			const status = (await connection.getSignatureStatuses([signature])).value[0];
			if (status?.err) throw new Error(`Transaction failed: ${JSON.stringify(status.err)}`);
			if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized")
				return signature;
			if (Date.now() >= deadline) throw new Error("Confirmation timed out");
			await Bun.sleep(100);
		}
	};
	const create = (account: Keypair, space: number, lamports: bigint, owner = program) =>
		SystemProgram.createAccount({
			fromPubkey: payer,
			newAccountPubkey: account.publicKey,
			lamports,
			space,
			programId: owner,
		});
	const firstBalance = await connection.getBalance(payer);
	await send(
		await build(
			[create(wallet, 20928, rentWallet), create(payload, 8208, rentPayload)],
			[wallet, payload],
		),
	);
	assert.equal((await connection.getAccountInfo(wallet.publicKey))?.data.length, 20928);
	assert.equal((await connection.getAccountInfo(payload.publicKey))?.data.length, 8208);
	await send(
		await build(
			[
				new TransactionInstruction({
					programId: program,
					keys: [{ pubkey: payload.publicKey, isWritable: true, isSigner: true }],
					data: Buffer.from([0, 0, 0, 1, 2, 3]),
				}),
			],
			[payload],
		),
	);
	await send(
		await build(
			[
				new TransactionInstruction({
					programId: program,
					keys: [
						{ pubkey: payload.publicKey, isWritable: true, isSigner: true },
						{ pubkey: payer, isWritable: true, isSigner: false },
					],
					data: Buffer.from([6]),
				}),
			],
			[payload],
		),
	);
	assert.equal(await connection.getAccountInfo(payload.publicKey), null, "Payload closes");
	const spent = firstBalance - (await connection.getBalance(payer));
	assert(
		spent >= rentWallet && spent < rentWallet + 100_000n,
		"Payload rent must return to sponsor; only wallet rent and transaction fees remain",
	);
	const attack = await Keypair.generate();
	for (const instruction of [
		SystemProgram.transfer({ fromPubkey: payer, toPubkey: attack.publicKey, lamports: 1n }),
		create(attack, 8208, rentPayload, SystemProgram.programId),
		create(attack, 1, rentPayload),
		create(attack, 8208, rentPayload + 1n),
		new TransactionInstruction({
			programId: program,
			keys: [{ pubkey: payer, isWritable: true, isSigner: true }],
			data: Buffer.from([0, 0, 0, 1]),
		}),
	]) {
		const tx = await build([instruction]);
		await assert.rejects(
			call("signTransaction", { transaction: wire(tx) }),
			/403/,
			"Unsafe sponsor use must fail at the gateway",
		);
	}
	await assert.rejects(call("signAndSendTransaction", { transaction: "AA==" }), /403/);
	console.log(
		`Sponsorship smoke passed: zero-funded client accounts, sponsored wallet/payload creation, upload, sponsor refund, exact-message signatures and five rejected attacks. program=${program.toBase58()}`,
	);
}
if (import.meta.main) await smokeSponsorship(process.argv[2]);
