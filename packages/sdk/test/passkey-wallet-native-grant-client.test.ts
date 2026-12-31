// @vitest-environment node
import { createPublicKey, verify } from "node:crypto";
import {
	Connection,
	Keypair,
	PublicKey,
	SystemProgram,
	SYSVAR_CLOCK_PUBKEY,
	VersionedTransaction,
} from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createPasskeyWalletClient,
	PasskeyWalletTransactionError,
	type PasskeyWalletTransactionIntent,
} from "../src/passkey-wallet-client";
import * as wallet from "../src/passkey-wallet";
import { base64url, concat, sha256 } from "../src/passkey-wallet/bytes";

type TestClient = Awaited<ReturnType<typeof createPasskeyWalletClient>>;
type NativeProof = Extract<
	Extract<Parameters<TestClient["execute"]>[0]["authorization"], { kind: "grant" }>["proof"],
	{ kind: "native" }
>;
function executeNativeGrant(
	client: TestClient,
	{
		signerAddress,
		authoritySigner,
		...execution
	}: Omit<Parameters<TestClient["execute"]>[0], "authorization"> & Omit<NativeProof, "kind">,
) {
	return client.execute({
		...execution,
		authorization: { kind: "grant", proof: { kind: "native", signerAddress, authoritySigner } },
	});
}

const GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const ESKEY = Uint8Array.from(
	Buffer.from("036b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296", "hex"),
);
const text = (value: string) => new TextEncoder().encode(value);
function base58(bytes: Uint8Array) {
	const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
	let n = 0n;
	for (const byte of bytes) n = n * 256n + BigInt(byte);
	let result = "";
	while (n) {
		result = alphabet[Number(n % 58n)]! + result;
		n /= 58n;
	}
	for (const byte of bytes) {
		if (byte) break;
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
			isSigner: tx.message.isAccountSigner(index),
			isWritable: tx.message.isAccountWritable(index),
		})),
	}));
}
function validSignature(tx: VersionedTransaction, signer: PublicKey) {
	const index = tx.message.staticAccountKeys.findIndex((key) => key.equals(signer));
	expect(index).toBeGreaterThanOrEqual(0);
	const publicKey = createPublicKey({
		key: Buffer.concat([
			Buffer.from("302a300506032b6570032100", "hex"),
			Buffer.from(signer.toBytes()),
		]),
		format: "der",
		type: "spki",
	});
	return verify(null, tx.message.serialize(), publicKey, tx.signatures[index]!);
}

/** RPC state transitions exercise client decisions without emulating the native verifier. */
async function fixture() {
	const payer = await Keypair.generate();
	const parent = await Keypair.generate();
	const record = await Keypair.generate();
	const authoritySigner = await Keypair.generate();
	const program = (await Keypair.generate()).publicKey;
	const recipient = (await Keypair.generate()).publicKey;
	const [vault, bump] = await PublicKey.findProgramAddress(
		[...wallet.getPasskeyWalletVaultSeeds(parent.publicKey.toBytes())],
		program,
	);
	const addresses = (address = record.publicKey) =>
		wallet.derivePasskeyWalletPermissionAddresses({
			programAddress: program.toBytes(),
			walletAddress: parent.publicKey.toBytes(),
			signerAddress: address.toBytes(),
		});
	const pdas = await addresses();
	const domain = new Uint8Array(32).fill(1);
	const rpIdHash = await sha256(text("localhost"));
	const origin = "http://localhost:3000";
	const root = new Uint8Array(
		wallet.getPasskeyWalletAlgorithmAdapter(wallet.PasskeyWalletAlgorithm.Es256).accountSize,
	);
	root.set(text("VGWAL001"));
	root[9] = bump;
	root[11] = 1;
	root[12] = 1;
	root[13] = 1;
	new DataView(root.buffer).setBigUint64(16, 1n, true);
	root.set(domain, 24);
	root.set(rpIdHash, 56);
	new DataView(root.buffer).setUint16(88, origin.length, true);
	root.set(text(origin), 90);
	root.set(ESKEY, 384);
	const control = new Uint8Array(64);
	control.set(text("VGGC0001"));
	control[8] = 1;
	control[9] = pdas.controlBump;
	control.set(parent.publicKey.toBytes(), 16);
	let hasControl = false;
	const clock = new Uint8Array(40);
	new DataView(clock.buffer).setBigInt64(32, 1_800_000_000n, true);
	const policy = wallet.permissions.fullExecution({
		validUntil: 1_800_003_600n,
		maxTransactions: 10n,
	});
	const records = new Map<string, Uint8Array>();
	const policies = new Map<string, Uint8Array>();
	const extras = new Map<
		string,
		{ owner: PublicKey; executable: boolean; data: Uint8Array; lamports: bigint }
	>();
	async function install(
		address = record.publicKey,
		requested: wallet.PasskeyWalletPermissionPolicyV3 = policy,
		grantId = 1n,
		marker: 1 | 4 = 4,
		authority = authoritySigner.publicKey,
	) {
		const derived = await addresses(address);
		const signer = new Uint8Array(marker === 4 ? 416 : root.length);
		signer.set(text("VGSIG001"));
		signer[9] = bump;
		signer[10] = 1;
		signer[11] = 1;
		signer[12] = marker;
		signer.set(root.slice(24, 282), 24);
		signer.set(parent.publicKey.toBytes(), 288);
		signer.set(derived.policyAddress, 320);
		signer.set(marker === 4 ? authority.toBytes() : ESKEY, 384);
		const data = new Uint8Array(1536);
		const view = new DataView(data.buffer);
		const encoded = wallet.encodePasskeyWalletPermissionPolicy(requested);
		data.set(text("VGGRT001"));
		data[8] = 1;
		data[9] = 1;
		data[10] = derived.policyBump;
		data[11] = marker;
		view.setUint16(12, encoded.length, true);
		data[14] = requested.maxTransactions ? 1 : 0;
		data.set(parent.publicKey.toBytes(), 16);
		view.setBigUint64(48, grantId, true);
		data.set(address.toBytes(), 56);
		view.setBigInt64(88, requested.validFrom, true);
		view.setBigInt64(96, requested.validUntil, true);
		view.setBigUint64(112, requested.maxTransactions, true);
		data.set(await wallet.hashPasskeyWalletPermissionPolicy(encoded), 200);
		data.set(control.slice(48, 56), 232);
		data.set(encoded, 256);
		records.set(address.toBase58(), signer);
		policies.set(new PublicKey(derived.policyAddress).toBase58(), data);
		hasControl = true;
		return data;
	}
	function account(address: PublicKey) {
		if (extras.has(address.toBase58())) return extras.get(address.toBase58())!;
		if (address.equals(program))
			return { owner: LOADER, executable: true, data: new Uint8Array(36), lamports: 1n };
		if (address.equals(SYSVAR_CLOCK_PUBKEY))
			return {
				owner: new PublicKey("Sysvar1111111111111111111111111111111111111"),
				executable: false,
				data: clock,
				lamports: 1n,
			};
		const data = address.equals(parent.publicKey)
			? root
			: address.equals(new PublicKey(pdas.controlAddress))
				? hasControl
					? control
					: undefined
				: (records.get(address.toBase58()) ?? policies.get(address.toBase58()));
		return data ? { owner: program, executable: false, data, lamports: 1_000_000n } : null;
	}
	vi.spyOn(Connection.prototype, "getGenesisHash").mockResolvedValue(GENESIS as never);
	const accountInfo = vi
		.spyOn(Connection.prototype, "getAccountInfo")
		.mockImplementation(async (address) => account(address) as never);
	const multiple = vi
		.spyOn(Connection.prototype, "getMultipleAccountsInfoAndContext")
		.mockImplementation(
			async (values) => ({ context: { slot: 100n }, value: values.map(account) }) as never,
		);
	vi.spyOn(Connection.prototype, "getProgramAccounts").mockImplementation(
		async (_program, config) =>
			({
				context: { slot: 100n },
				value: [...policies]
					.filter(([, data]) =>
						typeof config === "object" &&
						config.filters?.some((filter) => "memcmp" in filter && filter.memcmp.offset === 11)
							? data[11] === 4
							: true,
					)
					.map(([address, data]) => ({
						pubkey: new PublicKey(address),
						account: { owner: program, executable: false, data, lamports: 1_000_000n },
					})),
			}) as never,
	);
	vi.spyOn(Connection.prototype, "getMinimumBalanceForRentExemption").mockResolvedValue(
		1_000_000n as never,
	);
	vi.spyOn(Connection.prototype, "getLatestBlockhash").mockResolvedValue({
		blockhash: "11111111111111111111111111111111",
		lastValidBlockHeight: 1000n,
	} as never);
	vi.spyOn(Connection.prototype, "getSlot").mockResolvedValue(100n as never);
	vi.spyOn(Connection.prototype, "getBlockTime").mockResolvedValue(1_800_000_000n as never);
	const simulate = vi.spyOn(Connection.prototype, "simulateTransaction").mockResolvedValue({
		context: { slot: 100n },
		value: { err: null, logs: [] },
	} as never);
	vi.spyOn(Connection.prototype, "getSignatureStatuses").mockResolvedValue({
		context: { slot: 100n },
		value: [{ slot: 100n, err: null, confirmationStatus: "finalized" }],
	} as never);
	const sent: VersionedTransaction[] = [];
	const actions: { tag: number; action: Uint8Array; nonce: bigint }[] = [];
	const send = vi
		.spyOn(Connection.prototype, "sendRawTransaction")
		.mockImplementation(async (wire) => {
			const tx = VersionedTransaction.deserialize(Uint8Array.from(wire));
			sent.push(tx);
			for (const ix of instructions(tx)) {
				if (!ix.program.equals(program)) continue;
				const tag = ix.data[0]! & 0x7f;
				if (tag === 23 || tag === 24) {
					const address = ix.accounts[2]!.address;
					const data = policies.get(
						new PublicKey((await addresses(address)).policyAddress).toBase58(),
					)!;
					const view = new DataView(data.buffer);
					const sequence = new DataView(ix.data.buffer, ix.data.byteOffset).getBigUint64(1, true);
					if (sequence !== view.getBigUint64(104, true))
						throw new Error("mock native sequence mismatch");
					actions.push({ tag, nonce: sequence, action: ix.data.slice(19) });
					view.setBigUint64(104, sequence + 1n, true);
					if (data[14]! & 1) view.setBigUint64(112, view.getBigUint64(112, true) - 1n, true);
				} else {
					const proof = ix.data.slice(1);
					const view = new DataView(proof.buffer, proof.byteOffset);
					const action = proof.slice(18, 18 + view.getUint16(16, true));
					actions.push({ tag, action, nonce: view.getBigUint64(0, true) });
					if (tag === 18) {
						if (action[40] !== 4) throw new Error("mock expected native enrollment");
						await install(
							new PublicKey(action.slice(0, 32)),
							wallet.decodePasskeyWalletPermissionPolicy(
								action.slice(75),
							) as wallet.PasskeyWalletPermissionPolicyV3,
							new DataView(action.buffer, action.byteOffset).getBigUint64(32, true),
							4,
							new PublicKey(action.slice(41, 73)),
						);
					} else if (tag === 19 || tag === 20) {
						for (let i = 0; i < action[0]!; i++) {
							const signer = records.get(
								new PublicKey(action.slice(1 + i * 32, 33 + i * 32)).toBase58(),
							)!;
							const address = new PublicKey(signer.slice(320, 352)).toBase58();
							if (tag === 19) {
								signer[10] = 2;
								policies.get(address)![9] = 2;
							} else policies.delete(address);
						}
					} else throw new Error(`Unexpected mock native instruction ${tag}`);
				}
				const view = new DataView(root.buffer);
				view.setBigUint64(16, view.getBigUint64(16, true) + 1n, true);
			}
			return base58(tx.signatures[0]!);
		});
	const request = vi.fn(async (input: { challenge: Uint8Array }) => ({
		authenticatorData: Uint8Array.of(...rpIdHash, 5, 0, 0, 0, 0),
		clientDataJSON: text(
			JSON.stringify({ type: "webauthn.get", challenge: base64url(input.challenge), origin }),
		),
		signature: Uint8Array.of(48, 6, 2, 1, 1, 2, 1, 1),
	}));
	const journal = vi.fn(async (_intent: PasskeyWalletTransactionIntent) => {});
	const beforeBroadcast = vi.fn(async (_intent: PasskeyWalletTransactionIntent) => {});
	const options = {
		rpcUrl: "http://localhost:8899",
		programAddress: program.toBase58(),
		genesisHash: GENESIS,
		payer,
		wallet: parent,
		domain,
		rpId: "localhost",
		origin,
		allowedOrigins: [origin],
		publicKey: ESKEY.slice(),
		algorithm: wallet.PasskeyWalletAlgorithm.Es256,
		requestAssertion: request,
		beforeTransactionSubmit: journal,
		beforeTransactionBroadcast: beforeBroadcast,
	};
	const client = await createPasskeyWalletClient(options);
	const transfer = () =>
		SystemProgram.transfer({ fromPubkey: vault, toPubkey: recipient, lamports: 1n });
	const enrollment = () => ({
		signer: record,
		authorityAddress: authoritySigner.publicKey.toBase58(),
		policy,
	});
	const execution = () => ({
		signerAddress: record.publicKey.toBase58(),
		authoritySigner,
		authority: vault.toBase58(),
		instructions: [transfer()],
	});
	const externalSigner = () => ({
		address: authoritySigner.publicKey.toBase58(),
		signTransaction: vi.fn(async (wire: Uint8Array, _signal?: AbortSignal) => {
			const transaction = VersionedTransaction.deserialize(wire);
			await transaction.sign([authoritySigner]);
			return transaction.serialize();
		}),
	});
	return {
		client,
		reload: () => createPasskeyWalletClient(options),
		root,
		control,
		clock,
		record,
		authoritySigner,
		program,
		parent,
		payer,
		vault,
		recipient,
		pdas,
		records,
		policies,
		policy,
		install,
		extras,
		multiple,
		accountInfo,
		sent,
		send,
		actions,
		request,
		journal,
		beforeBroadcast,
		transfer,
		enrollment,
		execution,
		externalSigner,
		simulate,
	};
}
afterEach(() => vi.restoreAllMocks());

describe("native scoped grant RPC client", () => {
	it("reads native grants and denies unavailable or revoked grants without a signing callback", async () => {
		const f = await fixture();
		const data = await f.install();
		const sibling = await Keypair.generate();
		await f.install(sibling.publicKey, f.policy, 1n, 1);
		const input = { signerAddress: f.record.publicKey.toBase58() };
		expect(await f.client.getGrant(input)).toMatchObject({ kind: "native", executable: true });
		expect(await f.client.listGrants()).toMatchObject([{ kind: "native" }, { kind: "signature" }]);
		const authoritySigner = f.externalSigner();
		const execute = () =>
			f.client.execute({
				...f.execution(),
				authorization: { kind: "grant", proof: { kind: "native", ...input, authoritySigner } },
			});
		f.records.get(input.signerAddress)![10] = 2;
		data[9] = 2;
		await expect(execute()).rejects.toThrow(/revoked|inactive/);
		f.policies.clear();
		await expect(execute()).rejects.toThrow(/missing|closed/);
		f.records.clear();
		await expect(execute()).rejects.toThrow(/missing|closed/);
		expect(authoritySigner.signTransaction).not.toHaveBeenCalled();
		expect(f.request).not.toHaveBeenCalled();
		expect(f.journal).not.toHaveBeenCalled();
		expect(f.sent).toHaveLength(0);
	});
	it("requires an explicit V3 policy when creating native grants", async () => {
		const f = await fixture();
		const { policy: _policy, ...input } = f.enrollment();
		await expect(f.client.createGrant({ kind: "native", ...input } as never)).rejects.toThrow();
		expect(f.request).not.toHaveBeenCalled();
		expect(f.sent).toHaveLength(0);
	});
	it("keeps native and crypto snapshots separate while reading finalized native authority", async () => {
		const f = await fixture();
		await f.install();
		const snapshot = await f.client.getNativePermissionGrant({
			signerAddress: f.record.publicKey.toBase58(),
		});
		expect(snapshot).toMatchObject({
			signer: {
				authority: "solana",
				status: "active",
				authorityAddress: f.authoritySigner.publicKey.toBytes(),
			},
			permission: { authority: "solana", sequence: 0n, grantId: 1n },
			executable: true,
			walletNonce: 1n,
		});
		expect(snapshot!.signer).not.toHaveProperty("algorithm");
		expect(snapshot!.permission).not.toHaveProperty("algorithm");
		expect(f.multiple.mock.calls.at(-1)![1]).toMatchObject({ commitment: "finalized" });
		await expect(
			f.client.getPermissionGrant({ signerAddress: f.record.publicKey.toBase58() }),
		).rejects.toThrow(/native/i);
		await f.install(f.record.publicKey, f.policy, 1n, 1);
		await expect(
			f.client.getPermissionGrant({ signerAddress: f.record.publicKey.toBase58() }),
		).resolves.toMatchObject({ signer: { algorithm: wallet.PasskeyWalletAlgorithm.Es256 } });
		await expect(
			f.client.getNativePermissionGrant({ signerAddress: f.record.publicKey.toBase58() }),
		).rejects.toThrow(/native/i);
		expect(f.request).not.toHaveBeenCalled();
		expect(f.sent).toHaveLength(0);
	});

	it("enrolls native authority atomically active with one root proof and reuses an exact existing grant", async () => {
		const f = await fixture();
		const result = await f.client.createGrant({ kind: "native", ...f.enrollment() });
		expect(result).toMatchObject({
			kind: "native",
			signer: { status: "active", authority: "solana" },
			permission: { status: "active", sequence: 0n, grantId: 1n },
			enrollmentSignature: expect.any(String),
		});
		expect(f.actions.map((action) => action.tag)).toEqual([18]);
		expect(f.actions[0]!.action).toEqual(
			wallet.encodePasskeyWalletEnrollNativeAuthorityAction({
				signerAddress: f.record.publicKey.toBytes(),
				grantId: 1n,
				authorityAddress: f.authoritySigner.publicKey.toBytes(),
				policy: f.policy,
			}),
		);
		expect(f.request).toHaveBeenCalledOnce();
		expect(f.sent).toHaveLength(1);
		const tx = f.sent[0]!;
		expect(
			tx.message.staticAccountKeys.some((key) => key.equals(f.authoritySigner.publicKey)),
		).toBe(false);
		const allocation = instructions(tx).find(
			(ix) =>
				ix.program.equals(SystemProgram.programId) &&
				new DataView(ix.data.buffer, ix.data.byteOffset).getUint32(0, true) === 0,
		)!;
		expect(
			new DataView(allocation.data.buffer, allocation.data.byteOffset).getBigUint64(12, true),
		).toBe(416n);
		const retry = await f.client.createGrant({ kind: "native", ...f.enrollment() });
		expect(retry.permission).toEqual(result.permission);
		expect(retry.signer).toEqual(result.signer);
		expect(f.request).toHaveBeenCalledOnce();
		expect(f.sent).toHaveLength(1);
		await expect(
			f.client.createNativePermissionGrant({
				...f.enrollment(),
				authorityAddress: f.recipient.toBase58(),
			}),
		).rejects.toThrow(/cannot be reused/);
		await expect(
			f.client.createNativePermissionGrant({
				...f.enrollment(),
				policy: wallet.permissions.fullExecution({
					validUntil: f.policy.validUntil,
					maxTransactions: 9n,
				}),
			}),
		).rejects.toThrow(/different.*policy/);
		expect(f.request).toHaveBeenCalledOnce();
	});

	it("reconciles an uncertain atomic enrollment then retries without another root approval or activation proof", async () => {
		const f = await fixture();
		const original = f.send.getMockImplementation()!;
		f.send.mockImplementationOnce(async (...args) => {
			await original(...args);
			throw new Error("lost native enrollment response");
		});
		const error = await f.client
			.createNativePermissionGrant(f.enrollment())
			.catch((cause) => cause as PasskeyWalletTransactionError);
		expect(error).toBeInstanceOf(PasskeyWalletTransactionError);
		expect(error).toMatchObject({ outcome: "unknown" });
		await expect(f.client.createNativePermissionGrant(f.enrollment())).rejects.toThrow(
			/needs reconciliation/,
		);
		expect(
			await f.client.reconcileTransaction({
				signature: (error as PasskeyWalletTransactionError).signature,
				lastValidBlockHeight: 1000n,
			}),
		).toBe("confirmed");
		expect((await f.client.createNativePermissionGrant(f.enrollment())).signer.status).toBe(
			"active",
		);
		expect(f.actions.map((action) => action.tag)).toEqual([18]);
		expect(f.sent).toHaveLength(1);
		expect(f.request).toHaveBeenCalledOnce();
	});

	it("signs the exact native execution with the real authority and commits policy sequence instead of wallet nonce", async () => {
		const f = await fixture();
		const data = await f.install();
		new DataView(data.buffer).setBigUint64(104, 7n, true);
		new DataView(f.root.buffer).setBigUint64(16, 77n, true);
		await f.client.execute({
			...f.execution(),
			authorization: {
				kind: "grant",
				proof: {
					kind: "native",
					signerAddress: f.record.publicKey.toBase58(),
					authoritySigner: f.authoritySigner,
				},
			},
		});
		const tx = f.sent[0]!;
		const ix = instructions(tx).find((entry) => entry.program.equals(f.program))!;
		const transfer = f.transfer();
		const inner = wallet.encodePasskeyWalletCpiAction({
			targetProgram: transfer.programId.toBytes(),
			accounts: transfer.keys.map((account) => ({
				address: account.pubkey.toBytes(),
				isSigner: account.isSigner,
				isWritable: account.isWritable,
			})),
			data: transfer.data,
		});
		const header = new Uint8Array(19);
		header[0] = 23;
		const view = new DataView(header.buffer);
		view.setBigUint64(1, 7n, true);
		view.setBigInt64(9, 1_800_000_300n, true);
		view.setUint16(17, inner.length, true);
		expect(ix.data).toEqual(concat(header, inner));
		expect(ix.accounts.map((account) => account.address.toBase58())).toEqual([
			f.parent.publicKey.toBase58(),
			f.authoritySigner.publicKey.toBase58(),
			f.record.publicKey.toBase58(),
			new PublicKey(f.pdas.policyAddress).toBase58(),
			new PublicKey(f.pdas.controlAddress).toBase58(),
			f.vault.toBase58(),
			SystemProgram.programId.toBase58(),
			f.vault.toBase58(),
			f.recipient.toBase58(),
		]);
		expect(ix.accounts.map(({ isSigner, isWritable }) => [isSigner, isWritable])).toEqual([
			[false, true],
			[true, false],
			[false, false],
			[false, true],
			[false, false],
			[false, true],
			[false, false],
			[false, true],
			[false, true],
		]);
		const signerIndex = tx.message.staticAccountKeys.findIndex((key) =>
			key.equals(f.authoritySigner.publicKey),
		);
		expect(signerIndex).toBeGreaterThanOrEqual(0);
		expect(tx.message.isAccountSigner(signerIndex)).toBe(true);
		const publicKey = createPublicKey({
			key: Buffer.concat([
				Buffer.from("302a300506032b6570032100", "hex"),
				Buffer.from(f.authoritySigner.publicKey.toBytes()),
			]),
			format: "der",
			type: "spki",
		});
		expect(verify(null, tx.message.serialize(), publicKey, tx.signatures[signerIndex]!)).toBe(true);
		expect(f.actions[0]!.nonce).toBe(7n);
		expect(new DataView(f.root.buffer).getBigUint64(16, true)).toBe(78n);
		expect(new DataView(data.buffer).getBigUint64(104, true)).toBe(8n);
		expect(f.request).not.toHaveBeenCalled();
		expect(f.journal.mock.calls[0]![0]).toMatchObject({
			kind: "execute",
			requiredCommitment: "finalized",
		});
	});

	it("rejects a different authority key before journaling without requesting a root fallback", async () => {
		const f = await fixture();
		await f.install();
		await expect(
			executeNativeGrant(f.client, {
				...f.execution(),
				authoritySigner: await Keypair.generate(),
			}),
		).rejects.toThrow(/immutable.*authority/);
		expect(f.sent).toHaveLength(0);
		expect(f.journal).not.toHaveBeenCalled();
		expect(f.request).not.toHaveBeenCalled();
	});

	it("signs an exact native batch table and consumes one transaction for both calls", async () => {
		const f = await fixture();
		const data = await f.install();
		const secondRecipient = (await Keypair.generate()).publicKey;
		const calls = [
			f.transfer(),
			SystemProgram.transfer({ fromPubkey: f.vault, toPubkey: secondRecipient, lamports: 2n }),
		];
		await executeNativeGrant(f.client, { ...f.execution(), instructions: calls });
		const tx = f.sent[0]!;
		const ix = instructions(tx).find((entry) => entry.program.equals(f.program))!;
		const inner = await wallet.encodePasskeyWalletBatchAction({
			instructions: calls.map((call) => ({
				targetProgram: call.programId.toBytes(),
				accounts: call.keys.map((account) => ({
					address: account.pubkey.toBytes(),
					isSigner: account.isSigner,
					isWritable: account.isWritable,
				})),
				data: call.data,
			})),
		});
		const header = new Uint8Array(19);
		header[0] = 24;
		const view = new DataView(header.buffer);
		view.setBigUint64(1, 0n, true);
		view.setBigInt64(9, 1_800_000_300n, true);
		view.setUint16(17, inner.length, true);
		expect(ix.data).toEqual(concat(header, inner));
		expect(
			ix.accounts.slice(6).map((account) => ({
				address: account.address.toBase58(),
				isSigner: account.isSigner,
				isWritable: account.isWritable,
			})),
		).toEqual([
			{ address: SystemProgram.programId.toBase58(), isSigner: false, isWritable: false },
			{ address: f.vault.toBase58(), isSigner: false, isWritable: true },
			{ address: f.recipient.toBase58(), isSigner: false, isWritable: true },
			{ address: secondRecipient.toBase58(), isSigner: false, isWritable: true },
		]);
		expect(
			ix.accounts
				.filter((account) => account.isSigner)
				.map((account) => account.address.toBase58()),
		).toEqual([f.authoritySigner.publicKey.toBase58()]);
		const signerIndex = tx.message.staticAccountKeys.findIndex((key) =>
			key.equals(f.authoritySigner.publicKey),
		);
		const publicKey = createPublicKey({
			key: Buffer.concat([
				Buffer.from("302a300506032b6570032100", "hex"),
				Buffer.from(f.authoritySigner.publicKey.toBytes()),
			]),
			format: "der",
			type: "spki",
		});
		expect(verify(null, tx.message.serialize(), publicKey, tx.signatures[signerIndex]!)).toBe(true);
		expect(new DataView(data.buffer).getBigUint64(104, true)).toBe(1n);
		expect(new DataView(data.buffer).getBigUint64(112, true)).toBe(9n);
		expect(new DataView(f.root.buffer).getBigUint64(16, true)).toBe(2n);
		expect(f.request).not.toHaveBeenCalled();
	});

	it("adds a real external authority signature to the payer-signed v1 transaction without root approval", async () => {
		const f = await fixture();
		await f.install();
		const authoritySigner = f.externalSigner();
		const controller = new AbortController();
		await executeNativeGrant(f.client, {
			...f.execution(),
			authoritySigner,
			signal: controller.signal,
		});
		expect(authoritySigner.signTransaction).toHaveBeenCalledOnce();
		const [wire, signal] = authoritySigner.signTransaction.mock.calls[0]!;
		expect(signal).toBe(controller.signal);
		const unsigned = VersionedTransaction.deserialize(wire);
		expect(unsigned.version).toBe(1);
		expect(validSignature(unsigned, f.payer.publicKey)).toBe(true);
		const index = unsigned.message.staticAccountKeys.findIndex((key) =>
			key.equals(f.authoritySigner.publicKey),
		);
		expect(unsigned.message.isAccountSigner(index)).toBe(true);
		expect(unsigned.signatures[index]!.every((byte) => byte === 0)).toBe(true);
		expect(f.sent).toHaveLength(1);
		const signed = f.sent[0]!;
		expect(signed.message.serialize()).toEqual(unsigned.message.serialize());
		expect(signed.signatures[0]).toEqual(unsigned.signatures[0]);
		expect(validSignature(signed, f.payer.publicKey)).toBe(true);
		expect(validSignature(signed, f.authoritySigner.publicKey)).toBe(true);
		expect(f.simulate).toHaveBeenCalledOnce();
		expect(f.simulate.mock.calls[0]![1]).toMatchObject({ sigVerify: true });
		expect(f.journal).toHaveBeenCalledOnce();
		expect(f.journal.mock.calls[0]![0]).toMatchObject({
			kind: "execute",
			requiredCommitment: "finalized",
			transaction: signed.serialize(),
		});
		expect(f.journal.mock.invocationCallOrder[0]).toBeLessThan(f.send.mock.invocationCallOrder[0]!);
		expect(f.request).not.toHaveBeenCalled();
	});

	it("rejects a different external callback address before asking it to sign", async () => {
		const f = await fixture();
		await f.install();
		const authoritySigner = { ...f.externalSigner(), address: f.recipient.toBase58() };
		await expect(
			executeNativeGrant(f.client, { ...f.execution(), authoritySigner }),
		).rejects.toThrow(/immutable.*authority/);
		expect(authoritySigner.signTransaction).not.toHaveBeenCalled();
		expect(f.simulate).not.toHaveBeenCalled();
		expect(f.journal).not.toHaveBeenCalled();
		expect(f.sent).toHaveLength(0);
		expect(f.request).not.toHaveBeenCalled();
	});

	it.each([
		"message",
		"payer signature",
		"missing authority signature",
		"invalid authority signature",
	] as const)(
		"rejects an external callback's changed %s before simulation or broadcast",
		async (change) => {
			const f = await fixture();
			await f.install();
			const authoritySigner = f.externalSigner();
			authoritySigner.signTransaction.mockImplementationOnce(async (wire) => {
				const tx = VersionedTransaction.deserialize(wire);
				if (change === "missing authority signature") return tx.serialize();
				if (change === "message") {
					tx.message.recentBlockhash =
						"11111111111111111111111111111112" as typeof tx.message.recentBlockhash;
					await tx.sign([f.payer, f.authoritySigner]);
					// Both signatures are valid for this different message. The exact approved
					// message must still be retained, independent of signature validity.
					expect(validSignature(tx, f.payer.publicKey)).toBe(true);
					expect(validSignature(tx, f.authoritySigner.publicKey)).toBe(true);
				} else {
					await tx.sign([f.authoritySigner]);
					const index =
						change === "payer signature"
							? 0
							: tx.message.staticAccountKeys.findIndex((key) =>
									key.equals(f.authoritySigner.publicKey),
								);
					tx.signatures[index]![0] = tx.signatures[index]![0]! ^ 1;
				}
				return tx.serialize();
			});
			await expect(
				executeNativeGrant(f.client, { ...f.execution(), authoritySigner }),
			).rejects.toThrow(
				change === "message" || change === "payer signature"
					? /unchanged transaction.*retain existing signatures/
					: /missing or invalid signatures/,
			);
			expect(authoritySigner.signTransaction).toHaveBeenCalledOnce();
			expect(f.simulate).not.toHaveBeenCalled();
			expect(f.journal).not.toHaveBeenCalled();
			expect(f.sent).toHaveLength(0);
			expect(f.request).not.toHaveBeenCalled();
		},
	);

	it.each(["sequence", "epoch", "authority"] as const)(
		"rechecks %s after external signing and journaling before broadcast",
		async (change) => {
			const f = await fixture();
			const data = await f.install();
			const authoritySigner = f.externalSigner();
			f.journal.mockImplementationOnce(async () => {
				if (change === "sequence") new DataView(data.buffer).setBigUint64(104, 1n, true);
				else if (change === "epoch") new DataView(f.control.buffer).setBigUint64(48, 1n, true);
				else f.records.get(f.record.publicKey.toBase58())!.set(f.recipient.toBytes(), 384);
			});
			await expect(
				executeNativeGrant(f.client, { ...f.execution(), authoritySigner }),
			).rejects.toThrow(change === "epoch" ? /stale epoch/ : /sequence.*authority/);
			expect(authoritySigner.signTransaction).toHaveBeenCalledOnce();
			expect(f.simulate).toHaveBeenCalledOnce();
			expect(f.journal).toHaveBeenCalledOnce();
			expect(f.sent).toHaveLength(0);
			expect(f.request).not.toHaveBeenCalled();
		},
	);

	it("revalidates the host after chain validation and retains the exact durable intent when it refuses broadcast", async () => {
		const f = await fixture();
		await f.install();
		f.beforeBroadcast.mockImplementationOnce(async (intent) => {
			expect(intent).toEqual(f.journal.mock.calls[0]![0]);
			expect(f.journal).toHaveBeenCalledOnce();
			expect(f.simulate).toHaveBeenCalledOnce();
			throw new Error("The host identity changed");
		});
		await expect(executeNativeGrant(f.client, f.execution())).rejects.toThrow(
			"host identity changed",
		);
		expect(f.beforeBroadcast).toHaveBeenCalledOnce();
		expect(f.sent).toHaveLength(0);
		expect(f.request).not.toHaveBeenCalled();
	});

	it("runs the final host hook after the durable journal and awaited latest chain preflight", async () => {
		const f = await fixture();
		await f.install();
		let reachedPreflight!: () => void;
		let releasePreflight!: () => void;
		const reached = new Promise<void>((resolve) => {
			reachedPreflight = resolve;
		});
		const released = new Promise<void>((resolve) => {
			releasePreflight = resolve;
		});
		const readAccount = f.accountInfo.getMockImplementation()!;
		f.accountInfo.mockImplementation(async (...args) => {
			if (args[0].equals(f.authoritySigner.publicKey)) {
				reachedPreflight();
				await released;
			}
			return readAccount(...args);
		});
		const pending = executeNativeGrant(f.client, f.execution());
		await reached;
		try {
			expect(f.journal).toHaveBeenCalledOnce();
			expect(f.multiple.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
				f.journal.mock.invocationCallOrder[0]!,
			);
			expect(f.beforeBroadcast).not.toHaveBeenCalled();
			expect(f.send).not.toHaveBeenCalled();
		} finally {
			releasePreflight();
			await pending;
		}
		expect(f.beforeBroadcast).toHaveBeenCalledOnce();
		const journal = f.journal.mock.calls[0]![0];
		const intent = f.beforeBroadcast.mock.calls[0]![0];
		expect(intent).toEqual(journal);
		expect(intent).toEqual({
			signature: base58(f.sent[0]!.signatures[0]!),
			kind: "execute",
			lastValidBlockHeight: 1000n,
			requiredCommitment: "finalized",
			transaction: f.sent[0]!.serialize(),
		});
		expect(Object.isFrozen(intent)).toBe(true);
		expect(Object.isFrozen(journal)).toBe(true);
		expect(intent).not.toBe(journal);
		expect(f.beforeBroadcast.mock.invocationCallOrder[0]).toBeGreaterThan(
			f.accountInfo.mock.invocationCallOrder.at(-1)!,
		);
		expect(f.beforeBroadcast.mock.invocationCallOrder[0]).toBeLessThan(
			f.send.mock.invocationCallOrder[0]!,
		);
		expect(f.request).not.toHaveBeenCalled();
	});

	it("retains the durable signed journal when the final host hook rejects an identity change during preflight", async () => {
		const f = await fixture();
		await f.install();
		const durable = new Map<string, PasskeyWalletTransactionIntent>();
		let identityCurrent = true;
		f.journal.mockImplementationOnce(async (intent) => {
			expect(identityCurrent).toBe(true);
			durable.set(intent.signature, intent);
		});
		const readAccount = f.accountInfo.getMockImplementation()!;
		f.accountInfo.mockImplementation(async (...args) => {
			if (args[0].equals(f.authoritySigner.publicKey)) identityCurrent = false;
			return readAccount(...args);
		});
		const rejected = new Error("Host identity changed before broadcast");
		f.beforeBroadcast.mockImplementationOnce(async (intent) => {
			expect(identityCurrent).toBe(false);
			expect(durable.get(intent.signature)).toEqual(intent);
			throw rejected;
		});
		const authoritySigner = f.externalSigner();
		await expect(executeNativeGrant(f.client, { ...f.execution(), authoritySigner })).rejects.toBe(
			rejected,
		);
		expect(authoritySigner.signTransaction).toHaveBeenCalledOnce();
		expect(f.simulate).toHaveBeenCalledOnce();
		expect(f.journal).toHaveBeenCalledOnce();
		expect(f.beforeBroadcast).toHaveBeenCalledOnce();
		expect(f.send).not.toHaveBeenCalled();
		expect(durable.size).toBe(1);
		const intent = f.journal.mock.calls[0]![0];
		expect(durable.get(intent.signature)).toBe(intent);
		expect(intent.requiredCommitment).toBe("finalized");
		const signed = VersionedTransaction.deserialize(intent.transaction);
		expect(validSignature(signed, f.payer.publicKey)).toBe(true);
		expect(validSignature(signed, f.authoritySigner.publicKey)).toBe(true);
		expect(f.beforeBroadcast.mock.invocationCallOrder[0]).toBeGreaterThan(
			f.accountInfo.mock.invocationCallOrder.at(-1)!,
		);
		expect(f.request).not.toHaveBeenCalled();
	});

	it("isolates final host hook transaction mutations from the journal and broadcast wire while freezing metadata", async () => {
		const f = await fixture();
		await f.install();
		f.beforeBroadcast.mockImplementationOnce(async (intent) => {
			const journal = f.journal.mock.calls[0]![0];
			expect(intent).toEqual(journal);
			expect(intent.transaction).not.toBe(journal.transaction);
			expect(intent.transaction.buffer).not.toBe(journal.transaction.buffer);
			for (const key of [
				"signature",
				"kind",
				"lastValidBlockHeight",
				"requiredCommitment",
			] as const) {
				expect(Reflect.set(intent, key, null)).toBe(false);
			}
			intent.transaction.fill(0);
		});
		await executeNativeGrant(f.client, f.execution());
		expect(f.beforeBroadcast).toHaveBeenCalledOnce();
		expect(f.sent).toHaveLength(1);
		const intent = f.beforeBroadcast.mock.calls[0]![0];
		const journal = f.journal.mock.calls[0]![0];
		expect(intent.transaction.every((byte) => byte === 0)).toBe(true);
		expect(journal.transaction).toEqual(f.sent[0]!.serialize());
		expect(validSignature(f.sent[0]!, f.payer.publicKey)).toBe(true);
		expect(validSignature(f.sent[0]!, f.authoritySigner.publicKey)).toBe(true);
		expect(intent.signature).toBe(journal.signature);
		expect(intent.kind).toBe("execute");
		expect(intent.lastValidBlockHeight).toBe(1000n);
		expect(intent.requiredCommitment).toBe("finalized");
		expect(f.request).not.toHaveBeenCalled();
	});

	it("executes with unchanged policy sequence when the shared wallet nonce advances during journaling", async () => {
		const f = await fixture();
		const data = await f.install();
		const authoritySigner = f.externalSigner();
		f.journal.mockImplementationOnce(async () => {
			new DataView(f.root.buffer).setBigUint64(16, 200n, true);
		});
		await executeNativeGrant(f.client, { ...f.execution(), authoritySigner });
		expect(authoritySigner.signTransaction).toHaveBeenCalledOnce();
		expect(f.journal).toHaveBeenCalledOnce();
		expect(f.sent).toHaveLength(1);
		expect(f.actions[0]).toMatchObject({ tag: 23, nonce: 0n });
		expect(new DataView(data.buffer).getBigUint64(104, true)).toBe(1n);
		expect(new DataView(f.root.buffer).getBigUint64(16, true)).toBe(201n);
		expect(f.request).not.toHaveBeenCalled();
	});

	it.each(["sequence", "epoch"] as const)(
		"rejects a %s change in beforeTransactionSubmit before broadcasting",
		async (change) => {
			const f = await fixture();
			const data = await f.install();
			f.journal.mockImplementationOnce(async () => {
				if (change === "sequence") new DataView(data.buffer).setBigUint64(104, 1n, true);
				else new DataView(f.control.buffer).setBigUint64(48, 1n, true);
			});
			await expect(executeNativeGrant(f.client, f.execution())).rejects.toThrow(
				change === "sequence" ? /sequence/ : /stale epoch/,
			);
			expect(f.journal).toHaveBeenCalledOnce();
			expect(f.beforeBroadcast).not.toHaveBeenCalled();
			expect(f.sent).toHaveLength(0);
			expect(f.request).not.toHaveBeenCalled();
		},
	);

	it.each(["initial", "journal"] as const)(
		"rejects an exhausted shared wallet nonce at %s even with policy sequence zero",
		async (stage) => {
			const f = await fixture();
			const data = await f.install();
			const exhaust = () => new DataView(f.root.buffer).setBigUint64(16, (1n << 64n) - 1n, true);
			if (stage === "initial") {
				exhaust();
				expect(
					(await f.client.getNativePermissionGrant({
						signerAddress: f.record.publicKey.toBase58(),
					}))!.executable,
				).toBe(false);
			} else
				f.journal.mockImplementationOnce(async () => {
					exhaust();
				});
			await expect(executeNativeGrant(f.client, f.execution())).rejects.toThrow(/exhausted/);
			expect(new DataView(data.buffer).getBigUint64(104, true)).toBe(0n);
			expect(f.sent).toHaveLength(0);
			expect(f.request).not.toHaveBeenCalled();
		},
	);

	it.each(["executable", "wallet-owned"] as const)(
		"rejects a %s authority account before broadcast",
		async (kind) => {
			const f = await fixture();
			await f.install();
			f.extras.set(f.authoritySigner.publicKey.toBase58(), {
				owner: kind === "wallet-owned" ? f.program : SystemProgram.programId,
				executable: kind === "executable",
				data: new Uint8Array(),
				lamports: 1n,
			});
			await expect(executeNativeGrant(f.client, f.execution())).rejects.toThrow(
				/executable or owned/,
			);
			expect(f.sent).toHaveLength(0);
			expect(f.request).not.toHaveBeenCalled();
		},
	);

	it("revokes native and crypto grants together then closes policy rent while retaining native tombstones", async () => {
		const f = await fixture();
		await f.install();
		const sibling = await Keypair.generate();
		await f.install(sibling.publicKey, f.policy, 1n, 1);
		expect(await f.client.listNativePermissionGrants()).toHaveLength(1);
		await expect(
			f.client.closeInactivePolicies({ signerAddresses: [f.record.publicKey.toBase58()] }),
		).rejects.toThrow(/permanently inactive/);
		const signerAddresses = [f.record.publicKey.toBase58(), sibling.publicKey.toBase58()];
		await f.client.revokeScopedSigners({ signerAddresses });
		expect(f.actions.map((action) => action.tag)).toEqual([19]);
		const snapshot = await f.client.getNativePermissionGrant({
			signerAddress: f.record.publicKey.toBase58(),
		});
		expect(snapshot).toMatchObject({
			signer: { status: "revoked" },
			permission: { status: "revoked" },
			executable: false,
		});
		const pointer = f.records.get(f.record.publicKey.toBase58())!.slice(320, 352);
		await f.client.closeInactivePolicies({ signerAddresses });
		expect(f.actions.map((action) => action.tag)).toEqual([19, 20]);
		expect(f.records.get(f.record.publicKey.toBase58())!.slice(320, 352)).toEqual(pointer);
		expect(f.records.get(f.record.publicKey.toBase58())![10]).toBe(2);
		expect(
			await f.client.getNativePermissionGrant({ signerAddress: f.record.publicKey.toBase58() }),
		).toBeNull();
		expect(
			await f.client.getPermissionGrant({ signerAddress: sibling.publicKey.toBase58() }),
		).toBeNull();
		expect(f.request).toHaveBeenCalledTimes(2);
	});
});
