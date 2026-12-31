import { createHash } from "node:crypto";
import {
	Keypair,
	PublicKey,
	SystemProgram,
	TransactionInstruction,
	TransactionMessage,
	VersionedTransaction,
	ComputeBudgetProgram,
	type Blockhash,
} from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import {
	PasskeyWalletAlgorithm as Algorithm,
	createPasskeyWalletInlinePrepareSignerInstruction,
	createPasskeyWalletInlineActivateSignerInstruction,
	createPasskeyWalletInlineEnrollScopedSignerInstruction,
	createPasskeyWalletEs256VerifyInstruction,
	withPasskeyWalletEs256InstructionsSysvar,
	encodePasskeyWalletEnrollScopedSignerAction,
	getPasskeyWalletAlgorithmAdapter,
	permissions,
	type PasskeyWalletInstruction,
} from "../../../sdk/src/passkey-wallet";
import {
	validateAccountWalletSponsorshipTransaction as validate,
	type AccountWalletSponsorshipPolicy,
} from "../../src/api/auth/account-wallet-sponsorship-policy";

vi.mock("@vegakey/sdk/passkey-wallet", async () => import("../../../sdk/src/passkey-wallet"));
const rent = {
	64: 1_336_320,
	128: 1_781_760,
	416: 3_786_240,
	466: 4_134_240,
	1440: 10_913_280,
	1536: 11_581_440,
	8208: 58_018_560,
	20928: 146_549_760,
};
const toInstruction = (value: PasskeyWalletInstruction) =>
	new TransactionInstruction({
		programId: new PublicKey(value.programAddress),
		data: Buffer.from(value.data),
		keys: value.accounts.map((a) => ({
			pubkey: new PublicKey(a.address),
			isSigner: a.isSigner,
			isWritable: a.isWritable,
		})),
	});
const bytes = (length: number, byte = 1) => new Uint8Array(length).fill(byte);
const view = (ix: TransactionInstruction) =>
	new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength);
const authenticator = () => {
	const value = new Uint8Array(37);
	value[32] = 5;
	return value;
};
function envelope(action: Uint8Array, length: number) {
	const header = Buffer.alloc(18);
	header.writeBigUInt64LE(7n);
	header.writeBigUInt64LE(2_000_000_000n, 8);
	header.writeUInt16LE(action.length, 16);
	const signature = Buffer.alloc(length);
	if (length === 666) signature[0] = 0x39;
	if (length === 890) signature[0] = 1;
	return Buffer.concat([
		header,
		action,
		Buffer.from([37, 0]),
		authenticator(),
		Buffer.from([1, 0, 123]),
		signature,
	]);
}
async function fixture() {
	const [payer, record, walletKey, programKey] = await Promise.all([
		Keypair.generate(),
		Keypair.generate(),
		Keypair.generate(),
		Keypair.generate(),
	]);
	const wallet = walletKey.publicKey,
		program = programKey.publicKey;
	const common = {
		walletAddress: wallet.toBytes(),
		programAddress: program.toBytes(),
		signerAddress: record.publicKey.toBytes(),
	};
	const policy: AccountWalletSponsorshipPolicy = {
		walletAddress: wallet.toBase58(),
		programAddress: program.toBase58(),
		signerAddress: payer.publicKey.toBase58(),
		rent,
	};
	const key = (algorithm: Algorithm) => {
		const value = bytes(getPasskeyWalletAlgorithmAdapter(algorithm).publicKeySize);
		if (algorithm === Algorithm.Es256) value[0] = 2;
		if (algorithm === Algorithm.Falcon512) value[0] = 9;
		return value;
	};
	const create = (algorithm = Algorithm.MlDsa44) =>
		SystemProgram.createAccount({
			fromPubkey: payer.publicKey,
			newAccountPubkey: record.publicKey,
			programId: program,
			space: getPasskeyWalletAlgorithmAdapter(algorithm).accountSize,
			lamports: BigInt(
				rent[getPasskeyWalletAlgorithmAdapter(algorithm).accountSize as keyof typeof rent],
			),
		});
	const prepare = () =>
		toInstruction(
			createPasskeyWalletInlinePrepareSignerInstruction({
				...common,
				algorithm: Algorithm.MlDsa44,
				publicKey: key(Algorithm.MlDsa44),
			}),
		);
	const enroll = async (algorithm: Algorithm, root = Algorithm.Falcon512) => {
		const [[permission], [control]] = await Promise.all([
			PublicKey.findProgramAddress(
				[Buffer.from("vegakey-grant-v1"), wallet.toBytes(), record.publicKey.toBytes()],
				program,
			),
			PublicKey.findProgramAddress([Buffer.from("vegakey-grants-v1"), wallet.toBytes()], program),
		]);
		const input = {
			...common,
			algorithm,
			rootAlgorithm: root,
			publicKey: key(algorithm),
			grantId: 7n,
			payerAddress: payer.publicKey.toBytes(),
			policyAddress: permission.toBytes(),
			controlAddress: control.toBytes(),
			vaultAddress: bytes(32, 9),
			policy: permissions.fullExecution({ validUntil: 2_000_000_000n }),
		};
		const action = encodePasskeyWalletEnrollScopedSignerAction(input);
		const grant = toInstruction(
			createPasskeyWalletInlineEnrollScopedSignerInstruction({
				...input,
				authorizationPayload: envelope(
					action,
					root === Algorithm.Es256 ? 64 : root === Algorithm.MlDsa44 ? 2420 : 666,
				),
			}),
		);
		const prefix = algorithm === Algorithm.MlDsa44 ? [] : [create(algorithm)];
		if (root === Algorithm.Es256) {
			prefix.push(
				toInstruction(
					await createPasskeyWalletEs256VerifyInstruction({
						publicKey: key(Algorithm.Es256),
						assertion: {
							authenticatorData: authenticator(),
							clientDataJSON: Uint8Array.of(123),
							signature: Uint8Array.of(0x30, 6, 2, 1, 1, 2, 1, 1),
						},
					}),
				),
			);
			// Match the compact signature generated by the SDK precompile builder.
			grant.data.set(prefix.at(-1)!.data.subarray(49, 113), grant.data.length - 64);
		}
		return [...prefix, grant];
	};
	const activate = (signatureLength = 666) => {
		const value = createPasskeyWalletInlineActivateSignerInstruction({
			...common,
			authorizationPayload: envelope(record.publicKey.toBytes(), signatureLength),
		});
		return toInstruction(value);
	};
	const transaction = async (instructions: TransactionInstruction[], sign = true) => {
		const tx = new VersionedTransaction(
			new TransactionMessage({
				payerKey: payer.publicKey,
				recentBlockhash: wallet.toBase58() as unknown as Blockhash,
				instructions,
			}).compileToV1Message({
				computeUnitLimit: 1_400_000,
				loadedAccountsDataSizeLimit: 64 * 1024 * 1024,
				priorityFeeLamports: 0n,
			}),
		);
		if (
			sign &&
			tx.message.staticAccountKeys
				.slice(1, tx.message.header.numRequiredSignatures)
				.some((k) => k.equals(record.publicKey))
		)
			await tx.sign([record]);
		return tx;
	};
	const wire = async (instructions: TransactionInstruction[], sign = true) =>
		Buffer.from((await transaction(instructions, sign)).serialize()).toString("base64");
	return {
		payer,
		wallet,
		record,
		program,
		common,
		policy,
		prepare,
		create,
		enroll,
		activate,
		transaction,
		wire,
	};
}

describe("authenticated grant sponsorship policy", () => {
	it("accepts the exact SDK ML-DSA preparation and verifies its record signature", async () => {
		const f = await fixture();
		const wire = await f.wire([f.create(), f.prepare()]);
		const result = await validate(wire, f.policy);
		expect(result.digest).toBe(
			createHash("sha256").update(Buffer.from(wire, "base64")).digest("hex"),
		);
		expect(result.lamports).toBe(rent[20928] + 10_000 + 1400);
		expect(result.transaction.signatures[0]!.every((v) => v === 0)).toBe(true);
	});
	it.each([Algorithm.MlDsa44, Algorithm.Es256, Algorithm.Falcon512, Algorithm.Winternitz])(
		"accepts real SDK %s scoped enrollment with exact rent accounting",
		async (algorithm) => {
			const f = await fixture();
			const wire = await f.wire(await f.enroll(algorithm));
			const result = await validate(wire, f.policy);
			const allocation =
				algorithm === Algorithm.MlDsa44
					? 0
					: rent[getPasskeyWalletAlgorithmAdapter(algorithm).accountSize as keyof typeof rent];
			expect(result.lamports).toBe(allocation + rent[64] + rent[1536] + 10_000 + 1400);
		},
	);
	it("accepts SDK ES256 and ML-DSA root envelopes and charges precompile fees", async () => {
		const f = await fixture();
		for (const root of [Algorithm.Es256, Algorithm.MlDsa44]) {
			const result = await validate(
				await f.wire(await f.enroll(Algorithm.Winternitz, root)),
				f.policy,
			);
			expect(result.lamports).toBe(
				rent[466] + rent[64] + rent[1536] + (root === Algorithm.Es256 ? 15_000 : 10_000) + 1400,
			);
		}
	});
	it.each([64, 666, 890, 2420])("validates activation proof shape %i", async (length) => {
		const f = await fixture();
		if (length === 64) {
			// An ES256 activation without its required precompile/sysvar is rejected.
			await expect(validate(await f.wire([f.activate(length)]), f.policy)).rejects.toThrow();
		} else {
			const result = await validate(await f.wire([f.activate(length)]), f.policy);
			expect(result.lamports).toBe(6400);
		}
	});
	it("accepts SDK ES256 activation with its exact proof and sysvar", async () => {
		const f = await fixture();
		const precompile = toInstruction(
			await createPasskeyWalletEs256VerifyInstruction({
				publicKey: Uint8Array.from([2, ...bytes(32)]),
				assertion: {
					authenticatorData: authenticator(),
					clientDataJSON: Uint8Array.of(123),
					signature: Uint8Array.of(0x30, 6, 2, 1, 1, 2, 1, 1),
				},
			}),
		);
		const payload = envelope(f.record.publicKey.toBytes(), 64);
		payload.set(precompile.data.subarray(49, 113), payload.length - 64);
		const activate = toInstruction(
			withPasskeyWalletEs256InstructionsSysvar(
				createPasskeyWalletInlineActivateSignerInstruction({
					...f.common,
					authorizationPayload: payload,
				}),
			),
		);
		const result = await validate(await f.wire([precompile, activate]), f.policy);
		expect(result.lamports).toBe(11_400);
		for (const offset of [0, 49, 113, 150]) {
			const altered = new TransactionInstruction({
				programId: precompile.programId,
				keys: [],
				data: Uint8Array.from(precompile.data),
			});
			altered.data[offset] = altered.data[offset]! ^ 1;
			await expect(validate(await f.wire([altered, activate]), f.policy)).rejects.toThrow();
		}
	});
	it("rejects absent, invalid and stale nonpayer signatures, and a populated payer signature", async () => {
		const f = await fixture();
		const instructions = [f.create(), f.prepare()];
		await expect(validate(await f.wire(instructions, false), f.policy)).rejects.toThrow();
		for (const mutate of [
			(tx: VersionedTransaction) => {
				tx.signatures[1]![0] = tx.signatures[1]![0]! ^ 1;
			},
			(tx: VersionedTransaction) => {
				tx.message.recentBlockhash = f.record.publicKey.toBase58() as unknown as Blockhash;
			},
			(tx: VersionedTransaction) => {
				tx.signatures[0]![0] = 1;
			},
		]) {
			const tx = await f.transaction(instructions);
			mutate(tx);
			await expect(
				validate(Buffer.from(tx.serialize()).toString("base64"), f.policy),
			).rejects.toThrow();
		}
	});
	it("rejects other tenants and extra accounts, signers and payer access", async () => {
		const f = await fixture();
		const extra = (await Keypair.generate()).publicKey;
		for (const key of [
			{ pubkey: extra, isSigner: false, isWritable: false },
			{ pubkey: extra, isSigner: true, isWritable: true },
			{ pubkey: f.payer.publicKey, isSigner: true, isWritable: true },
		]) {
			const ix = f.prepare();
			ix.keys.push(key);
			await expect(validate(await f.wire([f.create(), ix]), f.policy)).rejects.toThrow();
		}
		await expect(
			validate(await f.wire([f.create(), f.prepare()]), {
				...f.policy,
				walletAddress: extra.toBase58(),
			}),
		).rejects.toThrow();
		const tx = await f.transaction([f.activate()]);
		const v1 = tx.message;
		if (v1.version !== 1) throw new Error("fixture requires v1");
		v1.staticAccountKeys.push(extra);
		await expect(
			validate(Buffer.from(tx.serialize()).toString("base64"), f.policy),
		).rejects.toThrow();
	});
	it("rejects mismatched allocations, standalone creation and multiple grant operations", async () => {
		const f = await fixture();
		for (const mutate of [
			(ix: TransactionInstruction) => {
				view(ix).setBigUint64(4, BigInt(rent[20928] + 1), true);
			},
			(ix: TransactionInstruction) => {
				view(ix).setBigUint64(12, 1440n, true);
			},
			(ix: TransactionInstruction) => {
				ix.data.set(f.wallet.toBytes(), 20);
			},
			(ix: TransactionInstruction) => {
				ix.keys[1]!.pubkey = f.wallet;
			},
		]) {
			const create = f.create();
			mutate(create);
			await expect(validate(await f.wire([create, f.prepare()]), f.policy)).rejects.toThrow();
		}
		for (const ix of [
			[f.create()],
			[f.prepare()],
			[f.prepare(), f.create()],
			[f.create(), f.prepare(), f.activate()],
			[f.create(), f.activate()],
			[f.create(Algorithm.Falcon512), ...(await f.enroll(Algorithm.MlDsa44))],
		])
			await expect(validate(await f.wire(ix), f.policy)).rejects.toThrow();
	});
	it("rejects malformed prepare data and enrollment account or policy substitutions", async () => {
		const f = await fixture();
		for (const offset of [0, 1, 33]) {
			const ix = f.prepare();
			ix.data[offset] = ix.data[offset]! ^ 1;
			await expect(validate(await f.wire([f.create(), ix]), f.policy)).rejects.toThrow();
		}
		for (const delta of [-1, 1]) {
			const ix = f.prepare();
			ix.data = delta < 0 ? ix.data.slice(0, -1) : Uint8Array.from([...ix.data, 0]);
			await expect(validate(await f.wire([f.create(), ix]), f.policy)).rejects.toThrow();
		}
		for (const index of [0, 1, 2, 3, 4, 5]) {
			const ix = await f.enroll(Algorithm.MlDsa44);
			ix[0]!.keys[index]!.pubkey = (await Keypair.generate()).publicKey;
			await expect(validate(await f.wire(ix), f.policy)).rejects.toThrow();
		}
		const malformed = await f.enroll(Algorithm.MlDsa44);
		malformed[0]!.data[19 + 43 + 64] = 2;
		await expect(validate(await f.wire(malformed), f.policy)).rejects.toThrow();
		const wrongAlgorithm = await f.enroll(Algorithm.MlDsa44);
		wrongAlgorithm[0]!.data[59] = 4;
		await expect(validate(await f.wire(wrongAlgorithm), f.policy)).rejects.toThrow();
		const missingCreate = (await f.enroll(Algorithm.Winternitz)).slice(1);
		await expect(validate(await f.wire(missingCreate), f.policy)).rejects.toThrow();
		const wrongNonce = await f.enroll(Algorithm.MlDsa44);
		wrongNonce[0]!.data[1] = 8;
		await expect(validate(await f.wire(wrongNonce), f.policy)).rejects.toThrow();
	});
	it("rejects transfers, foreign programs, unsupported wallet tags and privilege promotion", async () => {
		const f = await fixture();
		for (const extra of [
			SystemProgram.transfer({ fromPubkey: f.payer.publicKey, toPubkey: f.wallet, lamports: 1n }),
			new TransactionInstruction({
				programId: f.record.publicKey,
				keys: [],
				data: Buffer.alloc(0),
			}),
		])
			await expect(validate(await f.wire([extra, f.activate()]), f.policy)).rejects.toThrow();
		for (const tag of [22, 130, 144, 145, 147, 168, 169, 170]) {
			const ix = f.activate();
			ix.data[0] = tag;
			await expect(validate(await f.wire([ix]), f.policy)).rejects.toThrow();
		}
		const ix = f.activate();
		ix.keys[0]!.isSigner = true;
		await expect(validate(await f.wire([ix]), f.policy)).rejects.toThrow();
	});
	it("rejects noncanonical, oversized, legacy/v0 and malformed envelopes", async () => {
		const f = await fixture();
		const wire = await f.wire([f.activate()]);
		for (const value of [
			undefined,
			wire + "\n",
			wire + "=",
			Buffer.alloc(4097).toString("base64"),
			Buffer.from([0x81]).toString("base64"),
		])
			await expect(validate(value, f.policy)).rejects.toThrow();
		const tx = new VersionedTransaction(
			new TransactionMessage({
				payerKey: f.payer.publicKey,
				recentBlockhash: f.wallet.toBase58() as unknown as Blockhash,
				instructions: [f.activate()],
			}).compileToV0Message(),
		);
		await expect(
			validate(Buffer.from(tx.serialize()).toString("base64"), f.policy),
		).rejects.toThrow();
		for (const change of [
			(ix: TransactionInstruction) => {
				ix.data = Buffer.concat([ix.data, Buffer.from([0])]);
			},
			(ix: TransactionInstruction) => {
				view(ix).setUint16(17, 31, true);
			},
			(ix: TransactionInstruction) => {
				ix.data[19] = ix.data[19]! ^ 1;
			},
		]) {
			const ix = f.activate();
			change(ix);
			await expect(validate(await f.wire([ix]), f.policy)).rejects.toThrow();
		}
	});
	it("rejects precompile substitution and caps resources and priority fees", async () => {
		const f = await fixture();
		const ix = await f.enroll(Algorithm.Winternitz, Algorithm.Es256);
		ix[1]!.data[150] = ix[1]!.data[150]! ^ 1;
		await expect(validate(await f.wire(ix), f.policy)).rejects.toThrow();
		const duplicateCompute = ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 });
		const tx = await f.transaction([f.activate()]);
		if (tx.message.version !== 1) throw new Error("fixture requires v1");
		tx.message.transactionConfig!.priorityFeeLamports = 1401n;
		await expect(
			validate(Buffer.from(tx.serialize()).toString("base64"), f.policy),
		).rejects.toThrow();
		await expect(
			validate(await f.wire([duplicateCompute, f.activate()]), f.policy),
		).resolves.toBeDefined();
		for (const config of [
			{ computeUnitLimit: 1_400_001 },
			{ computeUnitLimit: 0 },
			{ loadedAccountsDataSizeLimit: 64 * 1024 * 1024 + 1 },
		]) {
			const changed = await f.transaction([f.activate()]);
			if (changed.message.version !== 1) throw new Error("fixture requires v1");
			Object.assign(changed.message.transactionConfig!, config);
			await expect(
				validate(Buffer.from(changed.serialize()).toString("base64"), f.policy),
			).rejects.toThrow();
		}
		await expect(
			validate(await f.wire([f.activate()]), { ...f.policy, rent: { ...rent, 64: Number.NaN } }),
		).rejects.toThrow();
	});
});
