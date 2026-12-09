// @vitest-environment node
import {
	Connection,
	Keypair,
	PublicKey,
	SystemProgram,
	SYSVAR_CLOCK_PUBKEY,
	TransactionInstruction,
	VersionedTransaction,
} from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createPasskeyWalletClient,
	PasskeyWalletTransactionError,
	PasskeyWalletAuthorizationRecoveryError,
	type PasskeyWalletClientOptions,
	type PasskeyWalletSignerConfiguration,
	type PasskeyWalletTransactionIntent,
} from "../src/passkey-wallet-client";
import {
	getPasskeyWalletAlgorithmAdapter,
	getPasskeyWalletVaultSeeds,
	PASSKEY_WALLET_INSTRUCTIONS_SYSVAR,
	PASSKEY_WALLET_SECP256R1_PROGRAM,
	PasskeyWalletAlgorithm,
} from "../src/passkey-wallet";
import { recoveryFixture, serializedRecoveryLock } from "./recovery-fixture";
import {
	createWinternitzDelegateCredential,
	createWinternitzDelegateSigner,
	WinternitzRevokeRequiredError,
	type WinternitzDelegateStore,
	type WinternitzDelegateRecord,
	type WinternitzDelegateLock,
} from "../src/passkey-wallet/winternitz";
import { base64url, sha256 } from "../src/passkey-wallet/bytes";

import {
	permissions,
	encodePasskeyWalletPermissionPolicy,
	decodePasskeyWalletPermissionPolicy,
	hashPasskeyWalletPermissionPolicy,
	derivePasskeyWalletPermissionAddresses,
} from "../src/passkey-wallet/permissions";

async function enrollFullExecution(
	client: Awaited<ReturnType<typeof createPasskeyWalletClient>>,
	input: Omit<Parameters<typeof client.enrollScopedSigner>[0], "policy">,
) {
	const result = await client.enrollScopedSigner({
		...input,
		policy: permissions.fullExecution({ validUntil: 1800003600n, maxTransactions: 10n }),
	});
	return { ...result.signer, signature: result.signature };
}

const GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const ESKEY = new Uint8Array(
	Buffer.from("036b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296", "hex"),
);
function base58(bytes: Uint8Array) {
	const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
	let n = 0n;
	for (const b of bytes) n = n * 256n + BigInt(b);
	let result = "";
	while (n) {
		result = alphabet[Number(n % 58n)]! + result;
		n /= 58n;
	}
	for (const b of bytes) {
		if (b) break;
		result = `1${result}`;
	}
	return result;
}
function instructions(tx: VersionedTransaction) {
	return tx.message.compiledInstructions.map((ix) => ({
		program: tx.message.staticAccountKeys[ix.programIdIndex]!,
		data: ix.data,
		accounts: [...ix.accountKeyIndexes].map((index) => ({
			address: tx.message.staticAccountKeys[index]!,
			signer: tx.message.isAccountSigner(index),
			writable: tx.message.isAccountWritable(index),
		})),
	}));
}
function rawKey(algorithm: PasskeyWalletAlgorithm) {
	if (algorithm === PasskeyWalletAlgorithm.Winternitz) return new Uint8Array(41).fill(7);
	if (algorithm === PasskeyWalletAlgorithm.Es256) return ESKEY.slice();
	if (algorithm === PasskeyWalletAlgorithm.Falcon512)
		return Uint8Array.of(9, ...new Uint8Array(896).fill(7));
	return new Uint8Array(1312).fill(7);
}
async function fixture(rootAlgorithm: PasskeyWalletAlgorithm = PasskeyWalletAlgorithm.Es256) {
	const payer = await Keypair.generate();
	const wallet = await Keypair.generate();
	const program = (await Keypair.generate()).publicKey;
	const record = await Keypair.generate();
	const recipient = (await Keypair.generate()).publicKey;
	const [vault, bump] = await PublicKey.findProgramAddress(
		[...getPasskeyWalletVaultSeeds(wallet.publicKey.toBytes())],
		program,
	);
	const domain = new Uint8Array(32).fill(1);
	const rpIdHash = await sha256(new TextEncoder().encode("localhost"));
	const origin = "http://localhost:3000";
	const rootAdapter = getPasskeyWalletAlgorithmAdapter(rootAlgorithm);
	const root = new Uint8Array(rootAdapter.accountSize);
	root.set(new TextEncoder().encode("VGWAL001"));
	root[9] = bump;
	root[11] = 1;
	root[12] = rootAdapter.id;
	root[13] = 1;
	new DataView(root.buffer).setBigUint64(16, 1n, true);
	root.set(domain, 24);
	root.set(rpIdHash, 56);
	new DataView(root.buffer).setUint16(88, origin.length, true);
	root.set(new TextEncoder().encode(origin), 90);
	const rootKey = rawKey(rootAlgorithm);
	root.set(
		rootAdapter.rootIdentityFromPublicKey(rootKey),
		rootAdapter.storesPublicKey
			? 384
			: root.length - rootAdapter.rootIdentityFromPublicKey(rootKey).length,
	);
	const records = new Map<string, Uint8Array>();
	const policies = new Map<string, Uint8Array>();
	const pdas = await derivePasskeyWalletPermissionAddresses({
		programAddress: program.toBytes(),
		walletAddress: wallet.publicKey.toBytes(),
		signerAddress: record.publicKey.toBytes(),
	});
	const control = new Uint8Array(64);
	control.set(new TextEncoder().encode("VGGC0001"));
	control[8] = 1;
	control[9] = pdas.controlBump;
	control.set(wallet.publicKey.toBytes(), 16);
	const clock = new Uint8Array(40);
	new DataView(clock.buffer).setBigInt64(32, 1800000000n, true);
	const policy = permissions.fullExecution({ validUntil: 1800003600n, maxTransactions: 10n });
	const encodedPolicy = encodePasskeyWalletPermissionPolicy(policy);
	const policyHash = await hashPasskeyWalletPermissionPolicy(encodedPolicy);
	function permissionData(
		algorithm: PasskeyWalletAlgorithm,
		grantId = 1n,
		encoded = encodedPolicy,
		hash = policyHash,
	) {
		const requested = decodePasskeyWalletPermissionPolicy(encoded);
		const data = new Uint8Array(1536),
			view = new DataView(data.buffer);
		data.set(new TextEncoder().encode("VGGRT001"));
		data[8] = 1;
		data[9] = 1;
		data[10] = pdas.policyBump;
		data[11] = getPasskeyWalletAlgorithmAdapter(algorithm).id;
		view.setUint16(12, encoded.length, true);
		data[14] = requested.maxTransactions ? 1 : 0;
		data.set(wallet.publicKey.toBytes(), 16);
		view.setBigUint64(48, grantId, true);
		data.set(record.publicKey.toBytes(), 56);
		view.setBigInt64(88, requested.validFrom, true);
		view.setBigInt64(96, requested.validUntil, true);
		view.setBigUint64(112, requested.maxTransactions, true);
		data.set(hash, 200);
		data.set(control.slice(48, 56), 232);
		data.set(encoded, 256);
		return data;
	}
	function recordData(algorithm: PasskeyWalletAlgorithm, status = 0, key = rawKey(algorithm)) {
		const adapter = getPasskeyWalletAlgorithmAdapter(algorithm);
		const data = new Uint8Array(adapter.accountSize);
		data.set(new TextEncoder().encode("VGSIG001"));
		data[9] = bump;
		data[10] = status;
		data[11] = 1;
		data[12] = adapter.id;
		data.set(root.slice(24, 282), 24);
		data.set(wallet.publicKey.toBytes(), 288);
		const identity = adapter.rootIdentityFromPublicKey(key);
		data.set(identity, adapter.storesPublicKey ? 384 : data.length - identity.length);
		if (algorithm === PasskeyWalletAlgorithm.Winternitz) data.set(identity, 425);
		if (status !== 3) {
			data.set(pdas.policyAddress, 320);
			policies.set(new PublicKey(pdas.policyAddress).toBase58(), permissionData(algorithm));
		}
		return data;
	}
	const sent: VersionedTransaction[] = [];
	const journal = vi.fn(async (_input: PasskeyWalletTransactionIntent) => {});
	vi.spyOn(Connection.prototype, "getGenesisHash").mockResolvedValue(GENESIS as never);
	function account(address: PublicKey) {
		if (address.equals(program))
			return { owner: LOADER, executable: true, data: new Uint8Array(36), lamports: 1n };
		if (address.equals(SYSVAR_CLOCK_PUBKEY))
			return {
				owner: new PublicKey("Sysvar1111111111111111111111111111111111111"),
				executable: false,
				data: clock,
				lamports: 1n,
			};
		const data = address.equals(wallet.publicKey)
			? root
			: address.equals(new PublicKey(pdas.controlAddress))
				? control
				: (records.get(address.toBase58()) ?? policies.get(address.toBase58()));
		return data ? { owner: program, executable: false, data, lamports: 1000000n } : null;
	}
	const accounts = vi
		.spyOn(Connection.prototype, "getAccountInfo")
		.mockImplementation(async (address) => account(address) as never);
	vi.spyOn(Connection.prototype, "getMultipleAccountsInfoAndContext").mockImplementation(
		async (addresses) => ({ context: { slot: 100n }, value: addresses.map(account) }) as never,
	);

	vi.spyOn(Connection.prototype, "getMinimumBalanceForRentExemption").mockResolvedValue(
		1000000n as never,
	);
	vi.spyOn(Connection.prototype, "getLatestBlockhash").mockResolvedValue({
		blockhash: "11111111111111111111111111111111",
		lastValidBlockHeight: 1000n,
	} as never);
	vi.spyOn(Connection.prototype, "getSlot").mockResolvedValue(100n as never);
	vi.spyOn(Connection.prototype, "getBlockTime").mockResolvedValue(1800000000n as never);
	const simulate = vi
		.spyOn(Connection.prototype, "simulateTransaction")
		.mockResolvedValue({ context: { slot: 100n }, value: { err: null, logs: [] } } as never);
	const statuses = vi.spyOn(Connection.prototype, "getSignatureStatuses").mockResolvedValue({
		context: { slot: 100n },
		value: [{ slot: 100n, err: null, confirmationStatus: "finalized" }],
	} as never);

	const proofs: { tag: number; action: Uint8Array }[] = [];
	const send = vi
		.spyOn(Connection.prototype, "sendRawTransaction")
		.mockImplementation(async (wire) => {
			const tx = VersionedTransaction.deserialize(Uint8Array.from(wire));
			sent.push(tx);
			for (const ix of instructions(tx)) {
				if (!ix.program.equals(program)) continue;
				const tag = ix.data[0]! & 0x7f;
				const proof = ix.data.slice(1);
				const action =
					tag === 15
						? proof
						: proof.slice(
								18,
								18 + new DataView(proof.buffer, proof.byteOffset).getUint16(16, true),
							);
				proofs.push({ tag, action });
				const address = new PublicKey(action.slice(0, 32)).toBase58();
				if (tag === 15) {
					const algorithm =
						action[32] === 0
							? PasskeyWalletAlgorithm.MlDsa44
							: action[32] === 1
								? PasskeyWalletAlgorithm.Es256
								: action[32] === 2
									? PasskeyWalletAlgorithm.Falcon512
									: PasskeyWalletAlgorithm.Winternitz;
					records.set(address, recordData(algorithm, 3, action.slice(33)));
				}
				if (tag === 18) {
					const algorithm = [
						PasskeyWalletAlgorithm.MlDsa44,
						PasskeyWalletAlgorithm.Es256,
						PasskeyWalletAlgorithm.Falcon512,
						PasskeyWalletAlgorithm.Winternitz,
					][action[40]!]!;
					const keySize =
						algorithm === PasskeyWalletAlgorithm.MlDsa44
							? 64
							: getPasskeyWalletAlgorithmAdapter(algorithm).publicKeySize;
					const encoded = action.slice(43 + keySize);
					const signer =
						algorithm === PasskeyWalletAlgorithm.MlDsa44
							? records.get(address)!
							: recordData(algorithm, 0, action.slice(41, 41 + keySize));
					signer[10] = 0;
					signer.set(pdas.policyAddress, 320);
					records.set(address, signer);
					policies.set(
						new PublicKey(pdas.policyAddress).toBase58(),
						permissionData(
							algorithm,
							new DataView(action.buffer, action.byteOffset).getBigUint64(32, true),
							encoded,
							await hashPasskeyWalletPermissionPolicy(encoded),
						),
					);
				}
				if (tag === 16 || tag === 17) {
					const data = policies.get(new PublicKey(pdas.policyAddress).toBase58())!;
					const view = new DataView(data.buffer);
					if (
						new DataView(proof.buffer, proof.byteOffset).getBigUint64(0, true) !==
						view.getBigUint64(104, true)
					)
						throw new Error("mock scoped replay");
					view.setBigUint64(104, view.getBigUint64(104, true) + 1n, true);
					view.setBigUint64(112, view.getBigUint64(112, true) - 1n, true);
				}

				if (tag === 14) records.get(address)![10] = 1;
				if ([14, 16, 17].includes(tag) && records.get(address)?.[12] === 3)
					records.get(address)!.set(proof.slice(-890, -849), 425);
				if (tag === 13) records.get(address)![10] = 2;
				if (![15, 16, 17].includes(tag)) {
					const view = new DataView(root.buffer);
					view.setBigUint64(16, view.getBigUint64(16, true) + 1n, true);
				}
			}
			return base58(tx.signatures[0]!);
		});
	const request = vi.fn(async (input: { challenge: Uint8Array }) => ({
		authenticatorData: Uint8Array.of(...rpIdHash, 5, 0, 0, 0, 0),
		clientDataJSON: new TextEncoder().encode(
			JSON.stringify({ type: "webauthn.get", challenge: base64url(input.challenge), origin }),
		),
		signature: Uint8Array.of(48, 6, 2, 1, 1, 2, 1, 1),
	}));
	const rootSign = vi.fn(async () => new Uint8Array(2420).fill(8));
	const recovery = recoveryFixture();
	const options: PasskeyWalletClientOptions = {
		recovery,
		rpcUrl: "http://localhost:8899",
		programAddress: program.toBase58(),
		genesisHash: GENESIS,
		payer,
		wallet,
		domain,
		rpId: "localhost",
		allowedOrigins: [origin],
		publicKey: rootKey,
		algorithm: rootAlgorithm,
		beforeTransactionSubmit: journal,
		...(rootAlgorithm === PasskeyWalletAlgorithm.Es256
			? { requestAssertion: request }
			: { signAssertion: rootSign }),
	};
	const client = await createPasskeyWalletClient(options);
	const sign = vi.fn(async () => Uint8Array.of(0x39, ...new Uint8Array(639).fill(8)));
	const selection = (
		algorithm: PasskeyWalletAlgorithm = PasskeyWalletAlgorithm.Falcon512,
	): PasskeyWalletSignerConfiguration => ({
		signerAddress: record.publicKey.toBase58(),
		algorithm,
		publicKey: rawKey(algorithm),
		...(algorithm === PasskeyWalletAlgorithm.Es256
			? { requestAssertion: request }
			: algorithm === PasskeyWalletAlgorithm.MlDsa44
				? { signAssertion: rootSign }
				: { signAssertion: sign }),
	});
	const transfer = () =>
		SystemProgram.transfer({ fromPubkey: vault, toPubkey: recipient, lamports: 1n });
	return {
		options,
		recovery,
		client,
		record,
		records,
		recordData,
		selection,
		transfer,
		vault,
		root,
		policies,
		pdas,
		clock,
		program,
		payer,
		wallet,
		sent,
		send,
		journal,
		accounts,
		simulate,
		statuses,
		request,
		sign,
		rootSign,
		proofs,
	};
}
afterEach(() => vi.restoreAllMocks());

describe("additional signer RPC client", () => {
	it("keeps Winternitz identity stable across activation and execution rotation with inline proofs", async () => {
		const f = await fixture();
		const algorithm = PasskeyWalletAlgorithm.Winternitz;
		await enrollFullExecution(f.client, {
			signer: f.record,
			algorithm,
			publicKey: rawKey(algorithm),
		});
		let next = 8;
		const sign = vi.fn(async (message: Uint8Array) => {
			expect(message).toHaveLength(69);
			return Uint8Array.of(...new Uint8Array(41).fill(next++), ...new Uint8Array(849).fill(1));
		});
		const selected: PasskeyWalletSignerConfiguration = {
			signerAddress: f.record.publicKey.toBase58(),
			algorithm,
			publicKey: rawKey(algorithm),
			signAssertion: sign,
		};
		await f.client.activateSigner(selected);
		const active = await f.client.getSigner({ signerAddress: selected.signerAddress });
		expect(active!.publicKey).toEqual(rawKey(algorithm));
		expect(active!.currentPublicKey).toEqual(new Uint8Array(41).fill(8));
		await f.client.execute({
			authority: f.vault.toBase58(),
			instructions: [f.transfer()],
			authorization: { kind: "grant", proof: { kind: "signature", signer: selected } },
		});
		await f.client.execute({
			authority: f.vault.toBase58(),
			instructions: [f.transfer(), f.transfer()],
			authorization: { kind: "grant", proof: { kind: "signature", signer: selected } },
		});
		expect(sign).toHaveBeenCalledTimes(3);
		expect(f.proofs.map(({ tag }) => tag)).toEqual([18, 14, 16, 17]);
		for (const tx of f.sent)
			for (const ix of instructions(tx))
				if (ix.program.equals(f.program) && [16, 17].includes(ix.data[0]! & 0x7f))
					expect(ix.accounts[1]!.writable).toBe(true);
		const rotated = await f.client.getSigner({ signerAddress: selected.signerAddress });
		expect(rotated!.keyIdentity).toEqual(rawKey(algorithm));
		expect(rotated!.currentPublicKey).toEqual(new Uint8Array(41).fill(10));
		await expect(
			f.client.execute({
				authority: f.vault.toBase58(),
				instructions: [f.transfer()],
				authorization: {
					kind: "grant",
					proof: {
						kind: "signature",
						signer: { ...selected, publicKey: rotated!.currentPublicKey! },
					},
				},
			}),
		).rejects.toThrow("immutable identity");
		await expect(
			f.client.execute({
				authority: f.vault.toBase58(),
				instructions: [f.transfer()],
				authorization: {
					kind: "grant",
					proof: { kind: "signature", signer: f.selection(PasskeyWalletAlgorithm.Falcon512) },
				},
			}),
		).rejects.toThrow("algorithm does not match");
		expect(sign).toHaveBeenCalledTimes(3);
	});
	it("discovers pending and revoked records with magic and parent filters then validates each policy", async () => {
		const f = await fixture();
		const data = f.recordData(PasskeyWalletAlgorithm.Falcon512, 2);
		const discover = vi.spyOn(Connection.prototype, "getProgramAccounts").mockResolvedValue({
			context: { slot: 100n },
			value: [
				{
					pubkey: f.record.publicKey,
					account: { owner: f.program, executable: false, data, lamports: 1n },
				},
			],
		} as never);
		expect((await f.client.listSigners())[0]!.status).toBe("revoked");
		expect(discover).toHaveBeenCalledWith(
			f.program,
			expect.objectContaining({
				withContext: true,
				filters: [
					{ memcmp: { offset: 0, bytes: base58(new TextEncoder().encode("VGSIG001")) } },
					{ memcmp: { offset: 288, bytes: f.wallet.publicKey.toBase58() } },
				],
			}),
		);
		data[24] = 99;
		await expect(f.client.listSigners()).rejects.toThrow("parent wallet policy");
		expect(f.request).not.toHaveBeenCalled();
		expect(f.sign).not.toHaveBeenCalled();
	});
	it("enrolls a retained Falcon record, proves possession, executes and revokes with inline proofs", async () => {
		const f = await fixture();
		const pending = await enrollFullExecution(f.client, {
			signer: f.record,
			algorithm: PasskeyWalletAlgorithm.Falcon512,
			publicKey: rawKey(PasskeyWalletAlgorithm.Falcon512),
		});
		expect(pending.status).toBe("pending");
		expect(pending.signature).toBeDefined();
		const enrollment = f.sent.find((tx) =>
			instructions(tx).some((ix) => (ix.data[0]! & 0x7f) === 18 && ix.program.equals(f.program)),
		)!;
		const enrolledIxs = instructions(enrollment);
		expect(enrolledIxs.some((ix) => ix.program.equals(SystemProgram.programId))).toBe(true);
		expect(
			enrolledIxs
				.find((ix) => ix.program.equals(f.program))!
				.accounts.some((meta) => meta.address.equals(f.record.publicKey) && meta.signer),
		).toBe(true);
		const promptCount = f.request.mock.calls.length;
		const sentCount = f.sent.length;
		expect(
			(
				await enrollFullExecution(f.client, {
					signer: f.record,
					algorithm: PasskeyWalletAlgorithm.Falcon512,
					publicKey: rawKey(PasskeyWalletAlgorithm.Falcon512),
				})
			).status,
		).toBe("pending");
		expect(f.sent).toHaveLength(sentCount);
		expect(f.request).toHaveBeenCalledTimes(promptCount);
		await expect(
			f.client.execute({
				authority: f.vault.toBase58(),
				instructions: [f.transfer()],
				authorization: { kind: "grant", proof: { kind: "signature", signer: f.selection() } },
			}),
		).rejects.toThrow("active");
		expect(f.sign).not.toHaveBeenCalled();
		await f.client.activateSigner(f.selection());
		expect(f.sign).toHaveBeenCalledTimes(1);
		expect(f.request).toHaveBeenCalledTimes(promptCount);
		await f.client.execute({
			authority: f.vault.toBase58(),
			instructions: [f.transfer()],
			authorization: { kind: "grant", proof: { kind: "signature", signer: f.selection() } },
		});
		await f.client.execute({
			authority: f.vault.toBase58(),
			instructions: [f.transfer(), f.transfer()],
			authorization: { kind: "grant", proof: { kind: "signature", signer: f.selection() } },
		});
		expect(f.proofs.map((proof) => proof.tag)).toEqual([18, 14, 16, 17]);
		expect(
			f.proofs.every((proof) =>
				new PublicKey(proof.action.slice(0, 32)).equals(f.record.publicKey),
			),
		).toBe(true);
		const actionTxs = f.sent.filter((tx) =>
			instructions(tx).some(
				(ix) => [16, 17].includes(ix.data[0]! & 0x7f) && ix.program.equals(f.program),
			),
		);
		for (const tx of actionTxs) {
			const ix = instructions(tx).find((candidate) => candidate.program.equals(f.program))!;
			expect(ix.accounts[1]!.address.equals(f.record.publicKey)).toBe(true);
			expect(ix.accounts[1]!.writable).toBe(false);
		}
		await f.client.revokeSigner({ signerAddress: f.record.publicKey.toBase58() });
		expect(
			(await f.client.getSigner({ signerAddress: f.record.publicKey.toBase58() }))!.status,
		).toBe("revoked");
		await expect(f.client.activateSigner(f.selection())).rejects.toThrow("permanently revoked");
		await expect(
			enrollFullExecution(f.client, {
				signer: f.record,
				algorithm: PasskeyWalletAlgorithm.Falcon512,
				publicKey: rawKey(PasskeyWalletAlgorithm.Falcon512),
			}),
		).rejects.toThrow("permanently revoked");
		expect(f.journal.mock.calls.map(([intent]) => intent.kind)).toEqual([
			"enrollScopedSigner",
			"activateSigner",
			"execute",
			"execute",
			"revokeSigner",
		]);
	});

	it("uses an ES256 selected key's immediately preceding verifier with an ML-DSA root", async () => {
		const f = await fixture(PasskeyWalletAlgorithm.MlDsa44);
		f.records.set(f.record.publicKey.toBase58(), f.recordData(PasskeyWalletAlgorithm.Es256, 1));
		await f.client.execute({
			authority: f.vault.toBase58(),
			instructions: [f.transfer()],
			authorization: {
				kind: "grant",
				proof: { kind: "signature", signer: f.selection(PasskeyWalletAlgorithm.Es256) },
			},
		});
		const tx = instructions(f.sent[0]!);
		const index = tx.findIndex((ix) => ix.program.equals(f.program));
		expect(tx[index - 1]!.program.toBase58()).toBe(base58(PASSKEY_WALLET_SECP256R1_PROGRAM));
		expect(tx[index]!.accounts.at(-1)!.address.toBase58()).toBe(
			base58(PASSKEY_WALLET_INSTRUCTIONS_SYSVAR),
		);
		expect(f.rootSign).not.toHaveBeenCalled();
		expect(f.request).toHaveBeenCalledTimes(1);
	});

	it("cancels ML-DSA scoped enrollment before allocation then prepares the same identity once", async () => {
		const f = await fixture();
		f.request.mockRejectedValueOnce(new DOMException("Declined", "NotAllowedError"));
		const input = {
			signer: f.record,
			algorithm: PasskeyWalletAlgorithm.MlDsa44,
			publicKey: rawKey(PasskeyWalletAlgorithm.MlDsa44),
		};
		await expect(enrollFullExecution(f.client, input)).rejects.toMatchObject({
			name: "NotAllowedError",
		});
		expect(await f.client.getSigner({ signerAddress: f.record.publicKey.toBase58() })).toBeNull();
		expect(new DataView(f.root.buffer).getBigUint64(16, true)).toBe(1n);
		expect(f.proofs).toEqual([]);
		expect(f.rootSign).not.toHaveBeenCalled();
		const pending = await enrollFullExecution(f.client, input);
		expect(pending.status).toBe("pending");
		expect(f.proofs.map((proof) => proof.tag)).toEqual([15, 18]);
		expect(f.proofs[0]!.action).toHaveLength(1345);
		expect(f.proofs[1]!.action.length).toBeGreaterThan(107);
		expect(f.journal.mock.calls.map(([intent]) => intent.kind)).toEqual([
			"prepareSigner",
			"enrollScopedSigner",
		]);
	});

	it("rejects revoking a prepared ML-DSA record before approval without changing its state", async () => {
		const f = await fixture();
		const prepared = f.recordData(PasskeyWalletAlgorithm.MlDsa44, 3);
		const original = prepared.slice();
		f.records.set(f.record.publicKey.toBase58(), prepared);
		await expect(
			f.client.revokeSigner({ signerAddress: f.record.publicKey.toBase58() }),
		).rejects.toThrow(
			"Prepared signers have no grant authority; close the prepared record instead",
		);
		expect(prepared).toEqual(original);
		expect(
			(await f.client.getSigner({ signerAddress: f.record.publicKey.toBase58() }))!.status,
		).toBe("prepared");
		expect(f.request).not.toHaveBeenCalled();
		expect(f.rootSign).not.toHaveBeenCalled();
		expect(f.sign).not.toHaveBeenCalled();
		expect(f.simulate).not.toHaveBeenCalled();
		expect(f.journal).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});

	it("fits prepared ML-DSA enrollment approved by an ML-DSA root in inline v1", async () => {
		const f = await fixture(PasskeyWalletAlgorithm.MlDsa44);
		await enrollFullExecution(f.client, {
			signer: f.record,
			algorithm: PasskeyWalletAlgorithm.MlDsa44,
			publicKey: rawKey(PasskeyWalletAlgorithm.MlDsa44),
		});
		expect(f.proofs.map((proof) => proof.tag)).toEqual([15, 18]);
		expect(f.sent).toHaveLength(2);
		expect(f.sent.every((tx) => tx.serialize().length <= 4096)).toBe(true);
		await f.client.activateSigner(f.selection(PasskeyWalletAlgorithm.MlDsa44));
		expect(
			(await f.client.getSigner({ signerAddress: f.record.publicKey.toBase58() }))!.status,
		).toBe("active");
	});

	it("blocks a preparation with an unknown outcome until reconciliation then reuses its identity", async () => {
		const f = await fixture();
		const original = f.send.getMockImplementation()!;
		f.send.mockImplementationOnce(async (...args) => {
			await original(...args);
			throw new Error("lost prepare response");
		});
		const input = {
			signer: f.record,
			algorithm: PasskeyWalletAlgorithm.MlDsa44,
			publicKey: rawKey(PasskeyWalletAlgorithm.MlDsa44),
		};
		let error!: PasskeyWalletTransactionError;
		try {
			await enrollFullExecution(f.client, input);
		} catch (cause) {
			error = cause as PasskeyWalletTransactionError;
		}
		expect(error.outcome).toBe("unknown");
		expect(f.request).toHaveBeenCalledOnce();
		await expect(enrollFullExecution(f.client, input)).rejects.toThrow("needs reconciliation");
		await f.client.reconcileTransaction({
			signature: error.signature,
			lastValidBlockHeight: 1000n,
		});
		expect((await enrollFullExecution(f.client, input)).status).toBe("pending");
		expect(f.proofs.map((proof) => proof.tag)).toEqual([15, 18]);
	});

	it("rejects mismatched key, parent and policy before prompting", async () => {
		const f = await fixture();
		const data = f.recordData(PasskeyWalletAlgorithm.Falcon512, 0);
		f.records.set(f.record.publicKey.toBase58(), data);
		const wrong = f.selection();
		wrong.publicKey[20] = 99;
		await expect(f.client.activateSigner(wrong)).rejects.toThrow("immutable identity");
		data[288] = data[288]! ^ 1;
		await expect(f.client.activateSigner(f.selection())).rejects.toThrow("parent wallet policy");
		data[288] = data[288]! ^ 1;
		data[24] = 99;
		await expect(f.client.activateSigner(f.selection())).rejects.toThrow("parent wallet policy");
		expect(f.sign).not.toHaveBeenCalled();
		expect(f.sent).toHaveLength(0);
	});

	it("owns selected buffers and callbacks before asynchronous work", async () => {
		const f = await fixture();
		f.records.set(f.record.publicKey.toBase58(), f.recordData(PasskeyWalletAlgorithm.Falcon512, 0));
		const selection = f.selection();
		const result = f.client.activateSigner(selection);
		selection.publicKey.fill(0);
		selection.signAssertion = async () => {
			throw new Error("mutated callback");
		};
		await result;
		expect(f.sign).toHaveBeenCalledTimes(1);
	});

	it("rejects a revocation or policy sequence change after the prompt and immediately before broadcast", async () => {
		const f = await fixture();
		const data = f.recordData(PasskeyWalletAlgorithm.Falcon512, 1);
		f.records.set(f.record.publicKey.toBase58(), data);
		f.sign.mockImplementationOnce(async () => {
			data[10] = 2;
			return Uint8Array.of(0x39, ...new Uint8Array(639).fill(8));
		});
		await expect(
			f.client.execute({
				authority: f.vault.toBase58(),
				instructions: [f.transfer()],
				authorization: { kind: "grant", proof: { kind: "signature", signer: f.selection() } },
			}),
		).rejects.toThrow("permanently revoked");
		expect(f.sent).toHaveLength(0);
		data[10] = 1;
		f.journal.mockImplementationOnce(async () => {
			new DataView(
				f.policies.get(new PublicKey(f.pdas.policyAddress).toBase58())!.buffer,
			).setBigUint64(104, 9n, true);
		});
		await expect(
			f.client.execute({
				authority: f.vault.toBase58(),
				instructions: [f.transfer()],
				authorization: { kind: "grant", proof: { kind: "signature", signer: f.selection() } },
			}),
		).rejects.toThrow("sequence or policy changed");
		expect(f.sent).toHaveLength(0);
	});

	it("cancels before allocation and serializes with root mutations", async () => {
		const f = await fixture();
		const controller = new AbortController();
		f.request.mockImplementationOnce(async () => {
			controller.abort();
			return {
				authenticatorData: new Uint8Array(37),
				clientDataJSON: new Uint8Array(1),
				signature: new Uint8Array(8),
			};
		});
		await expect(
			enrollFullExecution(f.client, {
				signer: f.record,
				algorithm: PasskeyWalletAlgorithm.Falcon512,
				publicKey: rawKey(PasskeyWalletAlgorithm.Falcon512),
				signal: controller.signal,
			}),
		).rejects.toMatchObject({ name: "AbortError" });
		expect(f.sent).toHaveLength(0);
		expect(f.records.size).toBe(0);
		f.records.set(f.record.publicKey.toBase58(), f.recordData(PasskeyWalletAlgorithm.Falcon512, 0));
		let release!: () => void;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		f.sign.mockImplementationOnce(async () => {
			await held;
			return Uint8Array.of(0x39, ...new Uint8Array(639).fill(8));
		});
		const pending = f.client.activateSigner(f.selection());
		await vi.waitFor(() => expect(f.sign).toHaveBeenCalled());
		await expect(
			f.client.revokeSigner({ signerAddress: f.record.publicKey.toBase58() }),
		).rejects.toThrow("already in progress");
		release();
		await pending;
	});

	it("retains unknown signatures, blocks repeats and recovers the same confirmed record", async () => {
		const f = await fixture();
		const original = f.send.getMockImplementation()!;
		f.send.mockImplementationOnce(async (...args) => {
			await original(...args);
			throw new Error("connection lost after delivery");
		});
		let error!: PasskeyWalletTransactionError;
		try {
			await enrollFullExecution(f.client, {
				signer: f.record,
				algorithm: PasskeyWalletAlgorithm.Falcon512,
				publicKey: rawKey(PasskeyWalletAlgorithm.Falcon512),
			});
		} catch (cause) {
			error = cause as PasskeyWalletTransactionError;
		}
		expect(error).toBeInstanceOf(PasskeyWalletTransactionError);
		expect(error.outcome).toBe("unknown");
		await expect(
			enrollFullExecution(f.client, {
				signer: f.record,
				algorithm: PasskeyWalletAlgorithm.Falcon512,
				publicKey: rawKey(PasskeyWalletAlgorithm.Falcon512),
			}),
		).rejects.toThrow("needs reconciliation");
		expect(f.sent).toHaveLength(1);
		expect(
			await f.client.reconcileTransaction({
				signature: error.signature,
				lastValidBlockHeight: 1000n,
			}),
		).toBe("confirmed");
		const recovered = await enrollFullExecution(f.client, {
			signer: f.record,
			algorithm: PasskeyWalletAlgorithm.Falcon512,
			publicKey: rawKey(PasskeyWalletAlgorithm.Falcon512),
		});
		expect(recovered.status).toBe("pending");
		expect(recovered.signature).toBeUndefined();
		expect(f.sent).toHaveLength(1);
	});

	it("checks oversized proof serialization before signing or submission", async () => {
		const f = await fixture();
		f.records.set(f.record.publicKey.toBase58(), f.recordData(PasskeyWalletAlgorithm.MlDsa44, 1));
		const huge = new TransactionInstruction({
			programId: SystemProgram.programId,
			keys: [
				{ pubkey: f.vault, isSigner: true, isWritable: true },
				...Array.from({ length: 12 }, (_, index) => ({
					pubkey: new PublicKey(new Uint8Array(32).fill(index + 20)),
					isSigner: false,
					isWritable: false,
				})),
			],
			data: new Uint8Array(1024),
		});
		await expect(
			f.client.execute({
				authority: f.vault.toBase58(),
				instructions: [huge],
				authorization: {
					kind: "grant",
					proof: { kind: "signature", signer: f.selection(PasskeyWalletAlgorithm.MlDsa44) },
				},
			}),
		).rejects.toThrow(/limit|large|exceed/);
		expect(f.sent).toHaveLength(0);
		expect(f.simulate).not.toHaveBeenCalled();
	});

	it("requires exact active confirmation and reports an already confirmed transaction", async () => {
		const f = await fixture();
		f.records.set(f.record.publicKey.toBase58(), f.recordData(PasskeyWalletAlgorithm.Falcon512, 0));
		const original = f.send.getMockImplementation()!;
		f.send.mockImplementationOnce(async (...args) => {
			const signature = await original(...args);
			f.records.get(f.record.publicKey.toBase58())![24] = 99;
			return signature;
		});
		await expect(f.client.activateSigner(f.selection())).rejects.toMatchObject({
			outcome: "confirmed",
		});
		expect(f.sent).toHaveLength(1);
	});

	it("keeps account creation and enrollment out of the chain when simulation rejects", async () => {
		const f = await fixture();
		f.simulate.mockResolvedValueOnce({
			context: { slot: 100n },
			value: { err: { InstructionError: [2, "InvalidArgument"] }, logs: [] },
		} as never);
		await expect(
			enrollFullExecution(f.client, {
				signer: f.record,
				algorithm: PasskeyWalletAlgorithm.Falcon512,
				publicKey: rawKey(PasskeyWalletAlgorithm.Falcon512),
			}),
		).rejects.toThrow("simulation failed");
		expect(f.records.size).toBe(0);
		expect(f.sent).toHaveLength(0);
		expect(f.journal).not.toHaveBeenCalled();
	});
});

async function durableSigner(f: Awaited<ReturnType<typeof fixture>>) {
	const retained = new Map<string, WinternitzDelegateRecord>();
	const store: WinternitzDelegateStore = {
		read: async (id) => structuredClone(retained.get(id) ?? null),
		create: async (id, value) => {
			retained.set(id, structuredClone(value));
		},
		write: async (id, value) => {
			retained.set(id, structuredClone(value));
		},
	};
	const lock: WinternitzDelegateLock = serializedRecoveryLock;
	const key = await createWinternitzDelegateCredential({ store, lock });
	f.records.set(
		f.record.publicKey.toBase58(),
		f.recordData(PasskeyWalletAlgorithm.Winternitz, 1, key.publicKey),
	);
	const sign = vi.fn(
		createWinternitzDelegateSigner({
			...key,
			store,
			lock,
			getCurrentPublicKey: async () =>
				f.records.get(f.record.publicKey.toBase58())!.slice(425, 466),
		}),
	);
	const signer: PasskeyWalletSignerConfiguration = {
		signerAddress: f.record.publicKey.toBase58(),
		algorithm: PasskeyWalletAlgorithm.Winternitz,
		publicKey: key.publicKey,
		signAssertion: sign,
	};
	const input = {
		authorization: { kind: "grant" as const, proof: { kind: "signature" as const, signer } },
		authority: f.vault.toBase58(),
		instructions: [f.transfer()],
	};
	return { input, signer, sign, store, retained, key };
}

async function authorizationId(f: Awaited<ReturnType<typeof fixture>>) {
	const record = (await f.client.listRecoveries()).find(
		(candidate) => candidate.type === "authorization",
	);
	if (!record) throw new Error("Missing retained authorization");
	return record.id;
}

describe("durable software Winternitz approval recovery", () => {
	it("rejects an oversized scoped wire before signing, burning or creating recovery state", async () => {
		const f = await fixture();
		const d = await durableSigner(f);
		const huge = new TransactionInstruction({
			programId: SystemProgram.programId,
			keys: [
				{ pubkey: f.vault, isSigner: true, isWritable: true },
				...Array.from({ length: 55 }, (_, index) => ({
					pubkey: new PublicKey(new Uint8Array(32).fill(index + 20)),
					isSigner: false,
					isWritable: false,
				})),
			],
			data: new Uint8Array(1024),
		});
		await expect(
			f.client.execute({ ...d.input, instructions: [huge, f.transfer()] }),
		).rejects.toThrow(/limit|large|exceed/);
		expect(d.sign).not.toHaveBeenCalled();
		expect(d.retained.get(d.key.keyHandle)?.secret).toBeDefined();
		expect(d.retained.get(d.key.keyHandle)?.pending).toBeUndefined();
		expect(await f.client.listRecoveries()).toEqual([]);
		expect(f.sent).toHaveLength(0);
		expect(f.journal).not.toHaveBeenCalled();
		await f.client.execute(d.input);
		expect(d.sign).toHaveBeenCalledOnce();
	});

	it("retries a saved scoped approval after clock and wallet nonce advance", async () => {
		const f = await fixture();
		const d = await durableSigner(f);
		f.simulate.mockResolvedValueOnce({
			context: { slot: 100n },
			value: { err: "failure", logs: [] },
		} as never);
		await expect(f.client.execute(d.input)).rejects.toBeInstanceOf(
			PasskeyWalletAuthorizationRecoveryError,
		);
		const id = await authorizationId(f);
		const before = await f.client.getRecovery(id);
		const proof = d.retained.get(d.key.keyHandle)!.pending!.proof!.slice();
		new DataView(f.clock.buffer).setBigInt64(32, 1800000001n, true);
		new DataView(f.root.buffer).setBigUint64(16, 9n, true);
		const recreated = await createPasskeyWalletClient(f.options);
		await expect(recreated.execute(d.input)).rejects.toMatchObject({ recoveryId: id });
		await recreated.execute({
			...d.input,
			authorization: {
				kind: "grant",
				proof: { kind: "signature", signer: { ...d.signer, authorizationRecoveryId: id } },
			},
		});
		expect(d.sign).toHaveBeenCalledOnce();
		expect(d.retained.get(d.key.keyHandle)!.pending!.proof).toEqual(proof);
		expect(await recreated.getRecovery(id)).toMatchObject({
			expiry: before.type === "authorization" && before.expiry,
			status: "confirmed",
		});
		expect(f.sent).toHaveLength(1);
		expect(new DataView(f.root.buffer).getBigUint64(16, true)).toBe(9n);
		expect(
			new DataView(
				f.policies.get(new PublicKey(f.pdas.policyAddress).toBase58())!.buffer,
			).getBigUint64(104, true),
		).toBe(1n);
	});

	it("fails closed without durable browser facilities while inline reusable signing stays usable", async () => {
		const f = await fixture();
		const d = await durableSigner(f);
		const { recovery: _recovery, ...options } = f.options;
		const browserDefaults = await createPasskeyWalletClient(options);
		await expect(browserDefaults.execute(d.input)).rejects.toThrow(/Web Locks|IndexedDB/);
		expect(d.sign).not.toHaveBeenCalled();
		f.records.set(f.record.publicKey.toBase58(), f.recordData(PasskeyWalletAlgorithm.Falcon512, 1));
		await browserDefaults.execute({
			...d.input,
			authorization: { kind: "grant", proof: { kind: "signature", signer: f.selection() } },
		});
		expect(f.sign).toHaveBeenCalledOnce();
	});

	it("fails before burning when initial recovery persistence rejects", async () => {
		const f = await fixture();
		const d = await durableSigner(f);
		f.recovery.store.beforeCommit = () => {
			throw new Error("disk full");
		};
		await expect(f.client.execute(d.input)).rejects.toThrow("disk full");
		expect(d.sign).not.toHaveBeenCalled();
		expect(d.retained.get(d.key.keyHandle)?.secret).toBeDefined();
		expect(f.sent).toHaveLength(0);
	});

	it("recovers the committed signer proof when storing the returned assertion fails", async () => {
		const f = await fixture();
		const d = await durableSigner(f);
		f.recovery.store.beforeCommit = (record) => {
			if (record.type === "authorization" && (record.data as { assertion?: unknown }).assertion)
				throw new Error("crash after sign");
		};
		await expect(f.client.execute(d.input)).rejects.toBeInstanceOf(
			PasskeyWalletAuthorizationRecoveryError,
		);
		const id = await authorizationId(f);
		const proof = d.retained.get(d.key.keyHandle)!.pending!.proof!.slice();
		f.recovery.store.beforeCommit = undefined;
		new DataView(f.clock.buffer).setBigInt64(32, 1800000002n, true);
		const recreated = await createPasskeyWalletClient(f.options);
		await recreated.execute({
			...d.input,
			authorization: {
				kind: "grant",
				proof: { kind: "signature", signer: { ...d.signer, authorizationRecoveryId: id } },
			},
		});
		expect(d.sign).toHaveBeenCalledTimes(2);
		expect(d.sign.mock.calls[0]![0]).toEqual(d.sign.mock.calls[1]![0]);
		expect(d.retained.get(d.key.keyHandle)!.pending!.proof).toEqual(proof);
		expect(f.sent).toHaveLength(1);
	});

	it("binds exact action and payer while retaining the original approval", async () => {
		const f = await fixture();
		const d = await durableSigner(f);
		f.simulate.mockRejectedValueOnce(new Error("offline"));
		await expect(f.client.execute(d.input)).rejects.toBeInstanceOf(
			PasskeyWalletAuthorizationRecoveryError,
		);
		const id = await authorizationId(f);
		const signer = { ...d.signer, authorizationRecoveryId: id };
		await expect(
			f.client.execute({
				...d.input,
				instructions: [f.transfer(), f.transfer()],
				authorization: { kind: "grant", proof: { kind: "signature", signer: signer } },
			}),
		).rejects.toThrow("exact requested intent");
		const otherPayer = await createPasskeyWalletClient({
			...f.options,
			payer: await Keypair.generate(),
		});
		await expect(
			otherPayer.execute({
				...d.input,
				authorization: { kind: "grant", proof: { kind: "signature", signer: signer } },
			}),
		).rejects.toThrow("another wallet, payer or deployment");
		expect(d.sign).toHaveBeenCalledOnce();
		expect(f.sent).toHaveLength(0);
	});

	it("retains an unknown submission and only retries its saved approval after finalized expiry", async () => {
		const f = await fixture();
		const d = await durableSigner(f);
		f.send.mockRejectedValueOnce(new Error("offline during send"));
		await expect(f.client.execute(d.input)).rejects.toMatchObject({ outcome: "unknown" });
		const id = await authorizationId(f);
		f.statuses.mockResolvedValue({ context: { slot: 100n }, value: [null] } as never);
		let height = 1000;
		vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
			const request = JSON.parse(String(init?.body));
			expect(request.method).toBe("getBlockHeight");
			return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: height }), {
				headers: { "Content-Type": "application/json" },
			});
		});
		const recreated = await createPasskeyWalletClient(f.options);
		await expect(
			recreated.execute({
				...d.input,
				authorization: {
					kind: "grant",
					proof: { kind: "signature", signer: { ...d.signer, authorizationRecoveryId: id } },
				},
			}),
		).rejects.toThrow("may still land");
		expect(d.sign).toHaveBeenCalledOnce();
		height = 1001;
		await recreated.reconcileRecovery(id);
		f.statuses.mockResolvedValue({
			context: { slot: 100n },
			value: [{ slot: 100n, err: null, confirmationStatus: "finalized" }],
		} as never);
		await recreated.execute({
			...d.input,
			authorization: {
				kind: "grant",
				proof: { kind: "signature", signer: { ...d.signer, authorizationRecoveryId: id } },
			},
		});
		expect(d.sign).toHaveBeenCalledOnce();
		expect(f.sent).toHaveLength(1);
	});

	it("acknowledges prior confirmation after completion persistence fails without another spend", async () => {
		const f = await fixture();
		const d = await durableSigner(f);
		f.recovery.store.beforeCommit = (record) => {
			if (
				(record.data as { transactions: { outcome: string }[] }).transactions.some(
					(tx) => tx.outcome === "confirmed",
				)
			)
				throw new Error("completion commit failed");
		};
		const signature = await f.client.execute(d.input);
		const id = await authorizationId(f);
		expect(await f.client.getRecovery(id)).toMatchObject({ status: "pending" });
		f.recovery.store.beforeCommit = undefined;
		const recreated = await createPasskeyWalletClient(f.options);
		await expect(
			recreated.execute({
				...d.input,
				authorization: {
					kind: "grant",
					proof: { kind: "signature", signer: { ...d.signer, authorizationRecoveryId: id } },
				},
			}),
		).rejects.toMatchObject({
			name: "PasskeyWalletAuthorizationConfirmedError",
			recoveryId: id,
			signature,
		});
		expect(await recreated.getRecovery(id)).toMatchObject({ status: "confirmed" });
		expect(f.sent).toHaveLength(1);
		expect(d.sign).toHaveBeenCalledOnce();
	});

	it("requires root recovery after the original authorization expires", async () => {
		const f = await fixture();
		const d = await durableSigner(f);
		f.simulate.mockRejectedValueOnce(new Error("offline"));
		await expect(f.client.execute(d.input)).rejects.toBeInstanceOf(
			PasskeyWalletAuthorizationRecoveryError,
		);
		const id = await authorizationId(f);
		new DataView(f.clock.buffer).setBigInt64(32, 1800000301n, true);
		await expect(
			f.client.execute({
				...d.input,
				authorization: {
					kind: "grant",
					proof: { kind: "signature", signer: { ...d.signer, authorizationRecoveryId: id } },
				},
			}),
		).rejects.toBeInstanceOf(WinternitzRevokeRequiredError);
		expect(d.sign).toHaveBeenCalledOnce();
		expect(f.sent).toHaveLength(0);
	});

	it("requires root recovery when another operation invalidates the retained policy sequence", async () => {
		const f = await fixture();
		const d = await durableSigner(f);
		f.simulate.mockRejectedValueOnce(new Error("offline"));
		await expect(f.client.execute(d.input)).rejects.toBeInstanceOf(
			PasskeyWalletAuthorizationRecoveryError,
		);
		const id = await authorizationId(f);
		new DataView(
			f.policies.get(new PublicKey(f.pdas.policyAddress).toBase58())!.buffer,
		).setBigUint64(104, 2n, true);
		await expect(
			f.client.execute({
				...d.input,
				authorization: {
					kind: "grant",
					proof: { kind: "signature", signer: { ...d.signer, authorizationRecoveryId: id } },
				},
			}),
		).rejects.toBeInstanceOf(WinternitzRevokeRequiredError);
		expect(d.sign).toHaveBeenCalledOnce();
		expect(f.sent).toHaveLength(0);
	});

	it("requires revocation after a crash burns the key without a committed proof", async () => {
		const f = await fixture();
		const d = await durableSigner(f);
		const original = d.store.write.bind(d.store);
		vi.spyOn(d.store, "write").mockImplementation(async (id, value) => {
			if (value.pending?.proof) throw new Error("crash before proof commit");
			await original(id, value);
		});
		await expect(f.client.execute(d.input)).rejects.toBeInstanceOf(
			PasskeyWalletAuthorizationRecoveryError,
		);
		const id = await authorizationId(f);
		expect(d.retained.get(d.key.keyHandle)?.secret).toBeUndefined();
		expect(d.retained.get(d.key.keyHandle)?.pending?.proof).toBeUndefined();
		await expect(
			f.client.execute({
				...d.input,
				authorization: {
					kind: "grant",
					proof: { kind: "signature", signer: { ...d.signer, authorizationRecoveryId: id } },
				},
			}),
		).rejects.toBeInstanceOf(WinternitzRevokeRequiredError);
		expect(f.sent).toHaveLength(0);
	});
});
