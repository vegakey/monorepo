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
import { recoveryFixture } from "./recovery-fixture";
import {
	createPasskeyWalletClient,
	PasskeyWalletTransactionError,
	type PasskeyWalletSignerConfiguration,
	type PasskeyWalletClientOptions,
	type PasskeyWalletTransactionIntent,
} from "../src/passkey-wallet-client";
import {
	getPasskeyWalletAlgorithmAdapter,
	getPasskeyWalletVaultSeeds,
	PASSKEY_WALLET_INSTRUCTIONS_SYSVAR,
	PASSKEY_WALLET_SECP256R1_PROGRAM,
	PasskeyWalletAlgorithm,
} from "../src/passkey-wallet";
import { base64url, sha256 } from "../src/passkey-wallet/bytes";
import {
	createPasskeyWalletPrfCredential,
	createPasskeyWalletPrfSigner,
} from "../src/passkey-wallet-keys";

import {
	permissions,
	type PasskeyWalletPermissionPolicy,
	encodePasskeyWalletPermissionPolicy,
	decodePasskeyWalletPermissionPolicy,
	hashPasskeyWalletPermissionPolicy,
	derivePasskeyWalletPermissionAddresses,
} from "../src/passkey-wallet/permissions";

type TestClient = Awaited<ReturnType<typeof createPasskeyWalletClient>>;
function executeSignatureGrant(
	client: TestClient,
	{
		signer,
		...execution
	}: Omit<Parameters<TestClient["execute"]>[0], "authorization"> & {
		signer: PasskeyWalletSignerConfiguration;
	},
) {
	return client.execute({
		...execution,
		authorization: { kind: "grant", proof: { kind: "signature", signer } },
	});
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
	if (algorithm === PasskeyWalletAlgorithm.Es256) return ESKEY.slice();
	if (algorithm === PasskeyWalletAlgorithm.Falcon512)
		return Uint8Array.of(9, ...new Uint8Array(896).fill(7));
	return new Uint8Array(1312).fill(7);
}
async function fixture(
	rootAlgorithm: PasskeyWalletAlgorithm = PasskeyWalletAlgorithm.Es256,
	programOverride?: PublicKey,
) {
	const payer = await Keypair.generate();
	const wallet = await Keypair.generate();
	const program = programOverride ?? (await Keypair.generate()).publicKey;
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
	const extraAccounts = new Map<
		string,
		{ owner: PublicKey; executable: boolean; data: Uint8Array; lamports: bigint }
	>();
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
	let hasControl = false;
	const clock = new Uint8Array(40);
	new DataView(clock.buffer).setBigInt64(32, 1800000000n, true);
	const policy = permissions.fullExecution({
		validUntil: 1800003600n,
		maxTransactions: 10n,
	});
	async function permissionData(
		address: PublicKey,
		algorithm: PasskeyWalletAlgorithm,
		requested: PasskeyWalletPermissionPolicy = policy,
		grantId = 1n,
	) {
		const addresses = await derivePasskeyWalletPermissionAddresses({
			programAddress: program.toBytes(),
			walletAddress: wallet.publicKey.toBytes(),
			signerAddress: address.toBytes(),
		});
		const data = new Uint8Array(1536),
			view = new DataView(data.buffer),
			encoded = encodePasskeyWalletPermissionPolicy(requested);
		data.set(new TextEncoder().encode("VGGRT001"));
		data[8] = 1;
		data[9] = 1;
		data[10] = addresses.policyBump;
		data[11] = getPasskeyWalletAlgorithmAdapter(algorithm).id;
		view.setUint16(12, encoded.length, true);
		data[14] = requested.maxTransactions ? 1 : 0;
		data.set(wallet.publicKey.toBytes(), 16);
		view.setBigUint64(48, grantId, true);
		data.set(address.toBytes(), 56);
		view.setBigInt64(88, requested.validFrom, true);
		view.setBigInt64(96, requested.validUntil, true);
		view.setBigUint64(112, requested.maxTransactions, true);
		view.setBigUint64(120, 0n, true);
		if (requested.mode === "direct-transfers") {
			if (requested.nativeSol.kind === "capped")
				view.setBigUint64(128, requested.nativeSol.total, true);
			if (requested.tokens.kind === "exact")
				requested.tokens.rules.forEach((rule, i) =>
					view.setBigUint64(136 + i * 8, rule.totalRawAmount ?? 0n, true),
				);
		}
		data.set(await hashPasskeyWalletPermissionPolicy(encoded), 200);
		data.set(control.slice(48, 56), 232);
		data.set(encoded, 256);
		return { data, addresses };
	}
	async function install(
		address = record.publicKey,
		algorithm: PasskeyWalletAlgorithm = PasskeyWalletAlgorithm.Falcon512,
		requested: PasskeyWalletPermissionPolicy = policy,
	) {
		const { data, addresses } = await permissionData(address, algorithm, requested);
		const signer = recordData(algorithm, 1);
		signer.set(addresses.policyAddress, 320);
		records.set(address.toBase58(), signer);
		policies.set(new PublicKey(addresses.policyAddress).toBase58(), data);
		hasControl = true;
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
		return data;
	}
	const sent: VersionedTransaction[] = [];
	const journal = vi.fn(async (_input: PasskeyWalletTransactionIntent) => {});
	vi.spyOn(Connection.prototype, "getGenesisHash").mockResolvedValue(GENESIS as never);
	function account(address: PublicKey) {
		if (extraAccounts.has(address.toBase58())) return extraAccounts.get(address.toBase58())!;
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
				? hasControl
					? control
					: undefined
				: (records.get(address.toBase58()) ?? policies.get(address.toBase58()));
		return data ? { owner: program, executable: false, data, lamports: 1000000n } : null;
	}
	const accounts = vi
		.spyOn(Connection.prototype, "getAccountInfo")
		.mockImplementation(async (address) => account(address) as never);
	const multiple = vi
		.spyOn(Connection.prototype, "getMultipleAccountsInfoAndContext")
		.mockImplementation(
			async (addresses) => ({ context: { slot: 100n }, value: addresses.map(account) }) as never,
		);
	const discover = vi.spyOn(Connection.prototype, "getProgramAccounts").mockImplementation(
		async () =>
			({
				context: { slot: 100n },
				value: [...policies].map(([address, data]) => ({
					pubkey: new PublicKey(address),
					account: { owner: program, executable: false, data, lamports: 1000000n },
				})),
			}) as never,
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
	const proofs: {
		tag: number;
		action: Uint8Array;
		nonce: bigint;
		accounts: ReturnType<typeof instructions>[number]["accounts"];
	}[] = [];
	const send = vi
		.spyOn(Connection.prototype, "sendRawTransaction")
		.mockImplementation(async (wire) => {
			const tx = VersionedTransaction.deserialize(Uint8Array.from(wire));
			sent.push(tx);
			for (const ix of instructions(tx)) {
				if (!ix.program.equals(program)) continue;
				const tag = ix.data[0]! & 0x7f;
				expect(ix.data[0]! & 0x80).toBe(0x80);
				const proof = ix.data.slice(1);
				const action =
					tag === 15
						? proof
						: proof.slice(
								18,
								18 + new DataView(proof.buffer, proof.byteOffset).getUint16(16, true),
							);
				proofs.push({
					tag,
					action,
					nonce:
						tag === 15 ? -1n : new DataView(proof.buffer, proof.byteOffset).getBigUint64(0, true),
					accounts: ix.accounts,
				});
				const address = new PublicKey(action.slice(0, 32)).toBase58();
				if (tag === 12 || tag === 15) {
					const algorithm =
						action[32] === 0
							? PasskeyWalletAlgorithm.MlDsa44
							: action[32] === 1
								? PasskeyWalletAlgorithm.Es256
								: PasskeyWalletAlgorithm.Falcon512;
					if (tag === 12 && algorithm === PasskeyWalletAlgorithm.MlDsa44)
						records.get(address)![10] = 0;
					else records.set(address, recordData(algorithm, tag === 15 ? 3 : 0, action.slice(33)));
				}
				if (tag === 18) {
					const algorithm: PasskeyWalletAlgorithm =
						action[40] === 0
							? PasskeyWalletAlgorithm.MlDsa44
							: action[40] === 1
								? PasskeyWalletAlgorithm.Es256
								: PasskeyWalletAlgorithm.Falcon512;
					const keySize =
						algorithm === PasskeyWalletAlgorithm.MlDsa44
							? 64
							: getPasskeyWalletAlgorithmAdapter(algorithm).publicKeySize;
					const requested = decodePasskeyWalletPermissionPolicy(action.slice(43 + keySize));
					const signer =
						algorithm === PasskeyWalletAlgorithm.MlDsa44
							? records.get(address)!
							: recordData(algorithm, 0, action.slice(41, 41 + keySize));
					signer[10] = 0;
					const { data, addresses } = await permissionData(
						new PublicKey(address),
						algorithm,
						requested,
						new DataView(action.buffer, action.byteOffset).getBigUint64(32, true),
					);
					signer.set(addresses.policyAddress, 320);
					records.set(address, signer);
					policies.set(new PublicKey(addresses.policyAddress).toBase58(), data);
					hasControl = true;
				}
				if (tag === 14) records.get(address)![10] = 1;
				if (tag === 13) records.get(address)![10] = 2;
				if (tag === 16 || tag === 17) {
					const signer = records.get(address)!;
					if (signer.slice(320, 352).some(Boolean)) {
						const policyData = policies.get(new PublicKey(signer.slice(320, 352)).toBase58())!,
							view = new DataView(policyData.buffer);
						if (proofs.at(-1)!.nonce !== view.getBigUint64(104, true))
							throw new Error("mock scoped replay");
						view.setBigUint64(104, view.getBigUint64(104, true) + 1n, true);
						const count = BigInt(tag === 16 ? 1 : action[65]!);
						if (policyData[14]! & 1)
							view.setBigUint64(112, view.getBigUint64(112, true) - 1n, true);
						if (policyData[14]! & 2)
							view.setBigUint64(120, view.getBigUint64(120, true) - count, true);
					}
				}
				if (tag === 19 || tag === 20) {
					for (let i = 0; i < action[0]!; i++) {
						const revokedAddress = new PublicKey(action.slice(1 + i * 32, 33 + i * 32)).toBase58(),
							signer = records.get(revokedAddress)!;
						const policyAddress = new PublicKey(signer.slice(320, 352)).toBase58();
						if (tag === 19) {
							signer[10] = 2;
							policies.get(policyAddress)![9] = 2;
						} else policies.delete(policyAddress);
					}
				}
				if (tag === 21) control.set(action, 48);
				if (tag !== 15) {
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
	const clientOptions: PasskeyWalletClientOptions = {
		recovery,
		rpcUrl: "http://localhost:8899",
		programAddress: program.toBase58(),
		genesisHash: GENESIS,
		payer,
		wallet,
		domain,
		rpId: "localhost",
		origin,
		allowedOrigins: [origin],
		publicKey: rootKey,
		algorithm: rootAlgorithm,
		beforeTransactionSubmit: journal,
		...(rootAlgorithm === PasskeyWalletAlgorithm.Es256
			? { requestAssertion: request }
			: { signAssertion: rootSign }),
	};
	const client = await createPasskeyWalletClient(clientOptions);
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
		client,
		reload: () => createPasskeyWalletClient(clientOptions),
		extraAccounts,
		policy,
		pdas,
		policies,
		control,
		clock,
		multiple,
		discover,
		install,
		permissionData,
		record,
		records,
		recordData,
		selection,
		transfer,
		vault,
		root,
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

describe("scoped permission RPC client", () => {
	it("executes owner approval through the existing vault batch wire contract", async () => {
		const f = await fixture();
		const call = f.transfer();
		await f.client.execute({
			authority: f.vault.toBase58(),
			instructions: [call],
			authorization: { kind: "owner" },
		});
		const tx = f.sent[0]!;
		const decoded = instructions(tx);
		const index = decoded.findIndex((ix) => ix.program.equals(f.program));
		expect(decoded[index]!.data[0]).toBe(0x80 | 10);
		expect(decoded[index - 1]!.program.toBase58()).toBe(base58(PASSKEY_WALLET_SECP256R1_PROGRAM));
		expect(f.proofs[0]!.tag).toBe(10);
		expect(f.proofs[0]!.accounts.some((meta) => meta.address.equals(f.vault))).toBe(true);
		expect(f.request).toHaveBeenCalledOnce();
		expect(f.sign).not.toHaveBeenCalled();
	});
	it("denies a different owner authority before requesting approval", async () => {
		const f = await fixture();
		await expect(
			f.client.execute({
				authority: f.wallet.publicKey.toBase58(),
				instructions: [f.transfer()],
				authorization: { kind: "owner" },
			}),
		).rejects.toThrow("vault");
		expect(f.request).not.toHaveBeenCalled();
		expect(f.sent).toHaveLength(0);
	});
	it.each([
		undefined,
		{ kind: "other" },
		{ kind: "grant" },
		{ kind: "grant", proof: { kind: "other" } },
	])("rejects malformed execution authorization before approval: %j", async (authorization) => {
		const f = await fixture();
		expect(() =>
			f.client.execute({
				authority: f.vault.toBase58(),
				instructions: [f.transfer()],
				authorization: authorization as never,
			}),
		).toThrow(/authorization|proof/);
		expect(f.request).not.toHaveBeenCalled();
		expect(f.sign).not.toHaveBeenCalled();
		expect(f.sent).toHaveLength(0);
	});
	it.each(["unrestricted", "missing", "revoked", "closed"] as const)(
		"refuses %s signature grants before any credential prompt",
		async (status) => {
			const f = await fixture();
			if (status === "unrestricted")
				f.records.set(
					f.record.publicKey.toBase58(),
					f.recordData(PasskeyWalletAlgorithm.Falcon512, 1),
				);
			if (status === "closed" || status === "revoked") {
				const policy = await f.install();
				if (status === "closed") f.policies.clear();
				else {
					f.records.get(f.record.publicKey.toBase58())![10] = 2;
					policy[9] = 2;
				}
			}
			await expect(
				f.client.execute({
					authority: f.vault.toBase58(),
					instructions: [f.transfer()],
					authorization: { kind: "grant", proof: { kind: "signature", signer: f.selection() } },
				}),
			).rejects.toThrow(/scoped policy|does not exist|revoked|missing|closed/i);
			expect(f.sign).not.toHaveBeenCalled();
			expect(f.request).not.toHaveBeenCalled();
			expect(f.sent).toHaveLength(0);
			expect(f.journal).not.toHaveBeenCalled();
		},
	);
	it("snapshots unified signature proof and instructions before asynchronous work", async () => {
		const f = await fixture();
		await f.install();
		const signer = f.selection();
		const call = f.transfer();
		const data = Uint8Array.from(call.data);
		const authorization = { kind: "grant" as const, proof: { kind: "signature" as const, signer } };
		const pending = f.client.execute({
			authority: f.vault.toBase58(),
			instructions: [call],
			authorization,
		});
		signer.publicKey.fill(0);
		signer.signAssertion = async () => {
			throw new Error("mutated callback");
		};
		call.data.fill(0);
		call.keys.length = 0;
		await pending;
		expect(f.sign).toHaveBeenCalledOnce();
		expect(f.request).not.toHaveBeenCalled();
		expect(f.proofs[0]!.action.slice(-data.length)).toEqual(data);
	});
	it("reads and revokes signature grants through the unified API", async () => {
		const f = await fixture();
		await f.install();
		const input = { signerAddress: f.record.publicKey.toBase58() };
		expect(await f.client.getGrant(input)).toMatchObject({ kind: "signature", executable: true });
		expect(await f.client.listGrants()).toMatchObject([{ kind: "signature" }]);
		await f.client.revokeGrant(input);
		expect(f.proofs.at(-1)!.tag).toBe(19);
		expect(await f.client.getGrant(input)).toMatchObject({ kind: "signature", executable: false });
		await f.client.closeInactivePolicies({ signerAddresses: [input.signerAddress] });
		expect(await f.client.getGrant(input)).toBeNull();
		expect(await f.client.listGrants()).toEqual([]);
	});
	it("requires an explicit V3 policy when creating signature grants", async () => {
		const f = await fixture();
		const input = {
			kind: "signature" as const,
			signer: f.record,
			algorithm: PasskeyWalletAlgorithm.Falcon512,
			publicKey: rawKey(PasskeyWalletAlgorithm.Falcon512),
			credential: f.selection(),
		};
		await expect(f.client.createGrant(input as never)).rejects.toThrow();
		expect(f.request).not.toHaveBeenCalled();
		expect(f.sign).not.toHaveBeenCalled();
		expect(f.sent).toHaveLength(0);
	});
	it.each(["confirmed", "failed"] as const)(
		"retains finalized recovery across a fresh client after a %s observation",
		async (observation) => {
			const f = await fixture();
			await f.install();
			f.send.mockRejectedValueOnce(new Error("response lost"));
			const error = await executeSignatureGrant(f.client, {
				signer: f.selection(),
				authority: f.vault.toBase58(),
				instructions: [f.transfer()],
			}).catch((cause) => cause as PasskeyWalletTransactionError);
			const intent = f.journal.mock.calls[0]![0];
			expect(intent.requiredCommitment).toBe("finalized");
			expect(error).toMatchObject({ lastValidBlockHeight: 1000n, requiredCommitment: "finalized" });
			const fresh = await f.reload();
			const err = observation === "failed" ? { InstructionError: [0, "Custom"] } : null;
			f.statuses.mockResolvedValue({
				context: { slot: 100n },
				value: [{ slot: 100n, err, confirmationStatus: "confirmed" }],
			} as never);
			expect(await fresh.reconcileTransaction(intent)).toBe("pending");
			const { requiredCommitment: _commitment, ...legacy } = intent;
			expect(await fresh.reconcileTransaction(legacy)).toBe("pending");
			await expect(
				f.client.reconcileTransaction({ ...intent, requiredCommitment: "confirmed" }),
			).rejects.toThrow("downgrade");
			await expect(
				executeSignatureGrant(f.client, {
					signer: f.selection(),
					authority: f.vault.toBase58(),
					instructions: [f.transfer()],
				}),
			).rejects.toThrow("needs reconciliation");
			f.statuses.mockResolvedValue({
				context: { slot: 100n },
				value: [{ slot: 100n, err, confirmationStatus: "finalized" }],
			} as never);
			expect(await fresh.reconcileTransaction(intent)).toBe(observation);
			expect(await f.client.reconcileTransaction(intent)).toBe(observation);
			expect(f.send).toHaveBeenCalledTimes(1);
			expect(f.journal).toHaveBeenCalledTimes(1);
		},
	);
	it("rejects malformed recovery commitment and status metadata without releasing uncertainty", async () => {
		const f = await fixture();
		await f.install();
		f.send.mockRejectedValueOnce(new Error("response lost"));
		await expect(
			executeSignatureGrant(f.client, {
				signer: f.selection(),
				authority: f.vault.toBase58(),
				instructions: [f.transfer()],
			}),
		).rejects.toBeInstanceOf(PasskeyWalletTransactionError);
		const intent = f.journal.mock.calls[0]![0];
		await expect(
			f.client.reconcileTransaction({ ...intent, requiredCommitment: "processed" as never }),
		).rejects.toThrow("Required commitment");
		for (const status of [
			{ slot: -1n, err: null, confirmationStatus: "finalized" },
			{ slot: 100n, err: null, confirmationStatus: "unexpected" },
			{ slot: 100n, confirmationStatus: "finalized" },
		]) {
			f.statuses.mockResolvedValueOnce({ context: { slot: 100n }, value: [status] } as never);
			await expect(f.client.reconcileTransaction(intent)).rejects.toThrow(
				"invalid transaction status",
			);
		}
		await expect(f.client.revokeAllScoped()).rejects.toThrow("needs reconciliation");
		expect(f.send).toHaveBeenCalledTimes(1);
	});
	it("assesses fresh finalized permission state without callbacks, simulation, journal or broadcast", async () => {
		const f = await fixture();
		const data = await f.install();
		const { signAssertion: _sign, requestAssertion: _request, ...signer } = f.selection();
		const input = { signer, authority: f.vault.toBase58(), instructions: [f.transfer()] };
		expect(await f.client.preflight(input)).toMatchObject({
			allowed: true,
			observedSlot: 100n,
			chainTime: 1800000000n,
			permission: { executable: true },
		});
		new DataView(data.buffer).setBigUint64(112, 0n, true);
		expect(await f.client.preflight(input)).toMatchObject({
			allowed: false,
			reason: "PERMISSION_INACTIVE",
		});
		expect(
			f.multiple.mock.calls.every(
				([, config]) => typeof config === "object" && config.commitment === "finalized",
			),
		).toBe(true);
		expect(f.sign).not.toHaveBeenCalled();
		expect(f.request).not.toHaveBeenCalled();
		expect(f.simulate).not.toHaveBeenCalled();
		expect(f.journal).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});
	it("assesses root identity and rejects unbound signer state without writing", async () => {
		const f = await fixture();
		expect(f.client.vaultAddress).toBe(f.vault.toBase58());
		expect(f.client.walletStateAddress).toBe(f.wallet.publicKey.toBase58());
		expect(f.client.vaultAddress).not.toBe(f.client.walletStateAddress);
		expect(
			await f.client.preflight({ authority: f.vault.toBase58(), instructions: [f.transfer()] }),
		).toMatchObject({ allowed: true, permission: null });
		expect(
			await f.client.preflight({
				authority: f.vault.toBase58(),
				instructions: [
					SystemProgram.transfer({
						fromPubkey: f.vault,
						toPubkey: f.payer.publicKey,
						lamports: 1n,
					}),
				],
			}),
		).toMatchObject({ allowed: true, permission: null });
		f.records.set(f.record.publicKey.toBase58(), f.recordData(PasskeyWalletAlgorithm.Falcon512, 1));
		await expect(
			f.client.preflight({
				signer: f.selection(),
				authority: f.vault.toBase58(),
				instructions: [f.transfer()],
			}),
		).rejects.toThrow(/scoped policy binding/);
		expect(f.journal).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
		expect(f.sign).not.toHaveBeenCalled();
	});
	it("reports missing scoped policy without falling back to unrestricted authority", async () => {
		const f = await fixture();
		await f.install();
		f.policies.clear();
		expect(
			await f.client.preflight({
				signer: f.selection(),
				authority: f.vault.toBase58(),
				instructions: [f.transfer()],
			}),
		).toMatchObject({ allowed: false, reason: "POLICY_MISSING" });
		expect(f.journal).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});
	it("reports stable malformed instruction and trusted program denials", async () => {
		const f = await fixture();
		await f.install(
			f.record.publicKey,
			PasskeyWalletAlgorithm.Falcon512,
			permissions.trustedPrograms({
				rules: [{ program: f.program.toBytes(), instructionPrefix: Uint8Array.of(1) }],
				validUntil: 1800003600n,
			}),
		);
		const input = {
			signer: f.selection(),
			authority: f.vault.toBase58(),
			instructions: [f.transfer()],
		};
		expect(await f.client.preflight(input)).toMatchObject({
			allowed: false,
			reason: "PROGRAM_NOT_ALLOWED",
		});
		expect(await f.client.preflight({ ...input, instructions: [] })).toMatchObject({
			allowed: false,
			reason: "INVALID_INSTRUCTIONS",
		});
		expect(
			await f.client.preflight({ ...input, authority: f.wallet.publicKey.toBase58() }),
		).toMatchObject({ allowed: false, reason: "INVALID_INSTRUCTIONS" });
		expect(f.sign).not.toHaveBeenCalled();
		expect(f.simulate).not.toHaveBeenCalled();
		expect(f.journal).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});
	it("retains two Jupiter prefixes as independent trusted program alternatives", async () => {
		const f = await fixture();
		const program = new PublicKey("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
		const prefixes = [
			Uint8Array.of(193, 32, 155, 51, 65, 214, 156, 129),
			Uint8Array.of(229, 23, 203, 151, 122, 227, 173, 42),
		];
		const policy = permissions.trustedPrograms({
			validUntil: 1800003600n,
			rules: prefixes.toReversed().map((instructionPrefix) => ({
				program: program.toBytes(),
				instructionPrefix,
			})),
		});
		const bytes = encodePasskeyWalletPermissionPolicy(policy);
		const decoded = decodePasskeyWalletPermissionPolicy(bytes);
		expect(decoded).toMatchObject({
			mode: "trusted-programs",
			rules: prefixes.map((instructionPrefix) => ({
				program: program.toBytes(),
				instructionPrefix,
			})),
		});
		expect(encodePasskeyWalletPermissionPolicy(decoded)).toEqual(bytes);
		await f.install(f.record.publicKey, PasskeyWalletAlgorithm.Falcon512, decoded);
		const assess = (data: Uint8Array, programId = program) =>
			f.client.preflight({
				signer: f.selection(),
				authority: f.vault.toBase58(),
				instructions: [new TransactionInstruction({ programId, keys: [], data })],
			});
		const assessBatch = (data: readonly Uint8Array[]) =>
			f.client.preflight({
				signer: f.selection(),
				authority: f.vault.toBase58(),
				instructions: data.map(
					(instructionData) =>
						new TransactionInstruction({ programId: program, keys: [], data: instructionData }),
				),
			});
		expect(await assessBatch(prefixes)).toMatchObject({ allowed: true });
		expect(await assessBatch([...prefixes, Uint8Array.of(0)])).toMatchObject({
			allowed: false,
			reason: "PROGRAM_NOT_ALLOWED",
		});
		for (const prefix of prefixes) {
			expect(await assess(prefix)).toMatchObject({ allowed: true });
			expect(await assess(Uint8Array.of(...prefix, 42))).toMatchObject({ allowed: true });
			expect(await assess(prefix, SystemProgram.programId)).toMatchObject({
				allowed: false,
				reason: "PROGRAM_NOT_ALLOWED",
			});
		}
		for (const data of [Uint8Array.of(0, 1, 2, 3, 4, 5, 6, 7), prefixes[0]!.slice(0, 7)])
			expect(await assess(data)).toMatchObject({
				allowed: false,
				reason: "PROGRAM_NOT_ALLOWED",
			});
		expect(f.sign).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});
	it("reports stable native budget and recipient denials", async () => {
		const f = await fixture();
		await f.install(
			f.record.publicKey,
			PasskeyWalletAlgorithm.Falcon512,
			permissions.transfers({
				nativeSol: { total: 1n },
				recipients: { kind: "owners", addresses: [f.transfer().keys[1]!.pubkey.toBytes()] },
				validUntil: 1800003600n,
			}),
		);
		const input = {
			signer: f.selection(),
			authority: f.vault.toBase58(),
			instructions: [f.transfer(), f.transfer()],
		};
		expect(await f.client.preflight(input)).toMatchObject({
			allowed: false,
			reason: "NATIVE_BUDGET_EXCEEDED",
		});
		expect(
			await f.client.preflight({
				...input,
				instructions: [
					SystemProgram.transfer({
						fromPubkey: f.vault,
						toPubkey: f.payer.publicKey,
						lamports: 1n,
					}),
				],
			}),
		).toMatchObject({ allowed: false, reason: "TRANSFER_NOT_ALLOWED" });
		expect(f.journal).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});
	it.each(["spl-token", "token-2022"] as const)(
		"preflights %s TransferChecked account identity and rejects unsupported or malformed state",
		async (programKind) => {
			const f = await fixture();
			const tokenProgram = new PublicKey(
				programKind === "spl-token"
					? "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
					: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
			);
			const mintKey = (await Keypair.generate()).publicKey,
				sourceKey = (await Keypair.generate()).publicKey,
				destinationKey = (await Keypair.generate()).publicKey;
			const recipient = f.transfer().keys[1]!.pubkey;
			await f.install(
				f.record.publicKey,
				PasskeyWalletAlgorithm.Falcon512,
				permissions.transfers({
					tokens: {
						kind: "exact",
						rules: [{ program: programKind, mint: mintKey.toBytes(), totalRawAmount: 100n }],
						token2022Profile: programKind === "token-2022" ? 1 : 0,
					},
					recipients: { kind: "owners", addresses: [recipient.toBytes()] },
					validUntil: 1800003600n,
				}),
			);
			const mint = new Uint8Array(82);
			mint[44] = 6;
			mint[45] = 1;
			const source = new Uint8Array(165);
			source.set(mintKey.toBytes());
			source.set(f.vault.toBytes(), 32);
			source[108] = 1;
			new DataView(source.buffer).setBigUint64(64, 100n, true);
			const destination = new Uint8Array(165);
			destination.set(mintKey.toBytes());
			destination.set(recipient.toBytes(), 32);
			destination[108] = 1;
			for (const [key, data] of [
				[mintKey, mint],
				[sourceKey, source],
				[destinationKey, destination],
			] as const)
				f.extraAccounts.set(key.toBase58(), {
					owner: tokenProgram,
					executable: false,
					data,
					lamports: 1000000n,
				});
			const data = new Uint8Array(10);
			data[0] = 12;
			data[9] = 6;
			new DataView(data.buffer).setBigUint64(1, 10n, true);
			const call = new TransactionInstruction({
				programId: tokenProgram,
				keys: [
					{ pubkey: sourceKey, isWritable: true, isSigner: false },
					{ pubkey: mintKey, isWritable: false, isSigner: false },
					{ pubkey: destinationKey, isWritable: true, isSigner: false },
					{ pubkey: f.vault, isWritable: false, isSigner: true },
				],
				data,
			});
			const input = { signer: f.selection(), authority: f.vault.toBase58(), instructions: [call] };
			expect(await f.client.preflight(input)).toMatchObject({ allowed: true });
			for (const [buffer, offset, value] of [
				[mint, 44, 9],
				[mint, 45, 0],
				[source, 108, 2],
				[source, 72, 1],
				[source, 121, 1],
				[source, 32, source[32]! ^ 1],
				[destination, 32, destination[32]! ^ 1],
				[destination, 0, destination[0]! ^ 1],
			] as const) {
				const original = buffer[offset]!;
				buffer[offset] = value;
				expect(await f.client.preflight(input)).toMatchObject({
					allowed: false,
					reason: "TRANSFER_NOT_ALLOWED",
				});
				buffer[offset] = original;
			}
			f.extraAccounts.get(sourceKey.toBase58())!.owner = SystemProgram.programId;
			expect(await f.client.preflight(input)).toMatchObject({
				allowed: false,
				reason: "TRANSFER_NOT_ALLOWED",
			});
			f.extraAccounts.get(sourceKey.toBase58())!.owner = tokenProgram;
			if (programKind === "token-2022") {
				const extended = new Uint8Array(170);
				extended.set(source);
				extended[165] = 2;
				extended[166] = 7;
				f.extraAccounts.get(sourceKey.toBase58())!.data = extended;
				expect(await f.client.preflight(input)).toMatchObject({ allowed: true });
				extended[166] = 2;
				expect(await f.client.preflight(input)).toMatchObject({
					allowed: false,
					reason: "TRANSFER_NOT_ALLOWED",
				});
				extended[166] = 7;
				extended[168] = 1;
				expect(await f.client.preflight(input)).toMatchObject({
					allowed: false,
					reason: "TRANSFER_NOT_ALLOWED",
				});
				f.extraAccounts.get(sourceKey.toBase58())!.data = source;
				const metadataMint = new Uint8Array(250);
				metadataMint.set(mint);
				metadataMint[165] = 1;
				metadataMint[166] = 19;
				metadataMint[168] = 80;
				f.extraAccounts.get(mintKey.toBase58())!.data = metadataMint;
				expect(await f.client.preflight(input)).toMatchObject({
					allowed: false,
					reason: "TRANSFER_NOT_ALLOWED",
				});
				await f.install(
					f.record.publicKey,
					PasskeyWalletAlgorithm.Falcon512,
					permissions.transfers({
						tokens: {
							kind: "exact",
							rules: [{ program: "token-2022", mint: mintKey.toBytes(), totalRawAmount: 100n }],
							token2022Profile: 2,
						},
						recipients: { kind: "owners", addresses: [recipient.toBytes()] },
						validUntil: 1800003600n,
					}),
				);
				expect(await f.client.preflight(input)).toMatchObject({ allowed: true });
				metadataMint[234] = 1;
				metadataMint[238] = 0xff;
				expect(await f.client.preflight(input)).toMatchObject({
					allowed: false,
					reason: "TRANSFER_NOT_ALLOWED",
					message: "Token metadata contains invalid UTF-8",
				});
			}
			expect(f.sign).not.toHaveBeenCalled();
			expect(f.request).not.toHaveBeenCalled();
			expect(f.simulate).not.toHaveBeenCalled();
			expect(f.journal).not.toHaveBeenCalled();
			expect(f.send).not.toHaveBeenCalled();
		},
	);
	it.each([1, 2])(
		"rejects stored policy v%i before scoped approval or execution",
		async (version) => {
			const f = await fixture();
			const raw = await f.install(f.record.publicKey, PasskeyWalletAlgorithm.Falcon512);
			raw[256] = version;
			const before = raw.slice();
			await expect(
				f.client.getPermissionGrant({ signerAddress: f.record.publicKey.toBase58() }),
			).rejects.toThrow(/version/);
			await expect(
				executeSignatureGrant(f.client, {
					signer: f.selection(),
					authority: f.vault.toBase58(),
					instructions: [f.transfer()],
				}),
			).rejects.toThrow(/version/);
			expect(f.sign).not.toHaveBeenCalled();
			expect(f.rootSign).not.toHaveBeenCalled();
			expect(f.request).not.toHaveBeenCalled();
			expect(f.journal).not.toHaveBeenCalled();
			expect(f.sent).toHaveLength(0);
			expect(raw).toEqual(before);
		},
	);
	it("exhausts one current transaction with a 17-call batch and no total instruction cap", async () => {
		const f = await fixture();
		await f.install(
			f.record.publicKey,
			PasskeyWalletAlgorithm.Falcon512,
			permissions.fullExecution({
				validUntil: 1800003600n,
				maxTransactions: 1,
			}),
		);
		await executeSignatureGrant(f.client, {
			signer: f.selection(),
			authority: f.vault.toBase58(),
			instructions: Array.from({ length: 17 }, () => f.transfer()),
		});
		const exhausted = await f.client.getPermissionGrant({
			signerAddress: f.record.publicKey.toBase58(),
		});
		expect(exhausted!.permission.remainingTransactions).toBe(0n);
		expect(exhausted!.permission.remainingInstructions).toBeNull();
		expect(exhausted!.executable).toBe(false);
		const sent = f.sent.length;
		await expect(
			executeSignatureGrant(f.client, {
				signer: f.selection(),
				authority: f.vault.toBase58(),
				instructions: [f.transfer()],
			}),
		).rejects.toThrow("exhausted");
		expect(f.sign).toHaveBeenCalledTimes(1);
		expect(f.sent).toHaveLength(sent);
	});
	it("shares one raw mint budget across every source account and batch call", async () => {
		const f = await fixture(PasskeyWalletAlgorithm.Es256),
			mint = (await Keypair.generate()).publicKey,
			destination = (await Keypair.generate()).publicKey;
		const policy = permissions.transfers({
			tokens: {
				kind: "exact",
				token2022Profile: 0,
				rules: [{ program: "spl-token", mint: mint.toBytes(), totalRawAmount: 10n }],
			},
			validUntil: 1800003600n,
		});
		await f.install(f.record.publicKey, PasskeyWalletAlgorithm.Falcon512, policy);
		const calls = await Promise.all(
			[6n, 5n].map(async (amount) => {
				const data = new Uint8Array(10);
				data[0] = 12;
				new DataView(data.buffer).setBigUint64(1, amount, true);
				return new TransactionInstruction({
					programId: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
					data,
					keys: [
						{ pubkey: (await Keypair.generate()).publicKey, isWritable: true, isSigner: false },
						{ pubkey: mint, isWritable: false, isSigner: false },
						{ pubkey: destination, isWritable: true, isSigner: false },
						{ pubkey: f.vault, isWritable: false, isSigner: true },
					],
				});
			}),
		);
		await expect(
			executeSignatureGrant(f.client, {
				signer: f.selection(),
				authority: f.vault.toBase58(),
				instructions: calls,
			}),
		).rejects.toThrow("token budget");
		expect(f.sign).not.toHaveBeenCalled();
		expect(f.sent).toHaveLength(0);
	});
	it("checks the gross native batch amount against the finalized remaining budget before signing", async () => {
		const f = await fixture(PasskeyWalletAlgorithm.Es256);
		const policy = permissions.transfers({
			nativeSol: { kind: "capped", total: 100n },
			validUntil: 1800003600n,
		});
		await f.install(f.record.publicKey, PasskeyWalletAlgorithm.Falcon512, policy);
		const calls = [60n, 50n].map((lamports) =>
			SystemProgram.transfer({
				fromPubkey: f.vault,
				toPubkey: f.transfer().keys[1]!.pubkey,
				lamports,
			}),
		);
		await expect(
			executeSignatureGrant(f.client, {
				signer: f.selection(),
				authority: f.vault.toBase58(),
				instructions: calls,
			}),
		).rejects.toThrow("native budget");
		expect(f.sign).not.toHaveBeenCalled();
		expect(f.sent).toHaveLength(0);
	});
	it("checks a trusted program prefix before requesting a scoped assertion", async () => {
		const f = await fixture(PasskeyWalletAlgorithm.Es256);
		const policy = permissions.trustedPrograms({
			rules: [{ program: SystemProgram.programId.toBytes(), instructionPrefix: Uint8Array.of(99) }],
			validUntil: 1800003600n,
		});
		await f.install(f.record.publicKey, PasskeyWalletAlgorithm.Falcon512, policy);
		await expect(
			f.client.execute({
				authorization: { kind: "grant", proof: { kind: "signature", signer: f.selection() } },
				authority: f.vault.toBase58(),
				instructions: [f.transfer()],
			}),
		).rejects.toThrow("prefix");
		expect(f.sign).not.toHaveBeenCalled();
		expect(f.request).not.toHaveBeenCalled();
	});
	it("places one ES256 verifier before scoped execution using inline proofs", async () => {
		const f = await fixture(PasskeyWalletAlgorithm.MlDsa44);
		await f.install(f.record.publicKey, PasskeyWalletAlgorithm.Es256, f.policy);
		await f.client.execute({
			authorization: {
				kind: "grant",
				proof: { kind: "signature", signer: f.selection(PasskeyWalletAlgorithm.Es256) },
			},
			authority: f.vault.toBase58(),
			instructions: [f.transfer()],
		});
		const tx = f.sent.find((candidate) =>
			instructions(candidate).some(
				(ix) => ix.program.equals(f.program) && (ix.data[0]! & 0x7f) === 16,
			),
		)!;
		const decoded = instructions(tx),
			index = decoded.findIndex((ix) => ix.program.equals(f.program));
		expect(decoded[index - 1]!.program.toBase58()).toBe(base58(PASSKEY_WALLET_SECP256R1_PROGRAM));
		expect(
			decoded[index]!.accounts.filter(
				(meta) => meta.address.toBase58() === base58(PASSKEY_WALLET_INSTRUCTIONS_SYSVAR),
			),
		).toHaveLength(1);
		expect(f.proofs.at(-1)!.nonce).toBe(0n);
		expect(f.rootSign).not.toHaveBeenCalled();
	});
	it.each([
		PasskeyWalletAlgorithm.Falcon512,
		PasskeyWalletAlgorithm.MlDsa44,
		PasskeyWalletAlgorithm.Es256,
	])("creates and executes an individual grant with a PRF-protected %s key", async (algorithm) => {
		const f = await fixture();
		const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
			"encrypt",
			"decrypt",
		]);
		const unlock = vi.fn(async () => key);
		const scope = JSON.stringify([
			GENESIS,
			f.wallet.publicKey.toBase58(),
			f.record.publicKey.toBase58(),
		]);
		const saved = await createPasskeyWalletPrfCredential({ algorithm, scope, unlock });
		const credential = createPasskeyWalletPrfSigner({
			credential: structuredClone(saved),
			scope,
			signerAddress: f.record.publicKey.toBase58(),
			unlock,
		});
		const created = await f.client.createGrant({
			kind: "signature",
			signer: f.record,
			algorithm,
			publicKey: saved.publicKey,
			policy: f.policy,
			credential,
		});
		expect(created.signer.status).toBe("active");
		expect(created.signer.policyAddress).not.toBeNull();
		const rootPrompts = f.request.mock.calls.length;
		await f.client.execute({
			authority: f.vault.toBase58(),
			instructions: [f.transfer()],
			authorization: { kind: "grant", proof: { kind: "signature", signer: credential } },
		});
		expect(unlock).toHaveBeenCalledTimes(3); // creation, possession activation, execution
		expect(f.request).toHaveBeenCalledTimes(rootPrompts);
		expect(
			(await f.client.getGrant({ signerAddress: f.record.publicKey.toBase58() }))!.permission
				.sequence,
		).toBe(1n);
		if (algorithm === PasskeyWalletAlgorithm.Es256) {
			const tx = f.sent.findLast((candidate) =>
				instructions(candidate).some(
					(ix) => ix.program.equals(f.program) && (ix.data[0]! & 0x7f) === 16,
				),
			)!;
			const decoded = instructions(tx),
				index = decoded.findIndex((ix) => ix.program.equals(f.program));
			expect(decoded[index - 1]!.program.toBase58()).toBe(base58(PASSKEY_WALLET_SECP256R1_PROGRAM));
		}
	});
	it("creates an atomic scoped record then activates and executes through inline proofs", async () => {
		const f = await fixture();
		const input = {
			signer: f.record,
			algorithm: PasskeyWalletAlgorithm.Falcon512,
			publicKey: rawKey(PasskeyWalletAlgorithm.Falcon512),
			policy: f.policy,
			credential: f.selection(),
		};
		const created = await f.client.createGrant({ kind: "signature", ...input });
		expect(created.kind).toBe("signature");
		expect(created.signer.status).toBe("active");
		expect(created.permission.grantId).toBe(1n);
		expect(created.permission.sequence).toBe(0n);
		expect(created.walletNonce).toBe(3n);
		expect(created.enrollmentSignature).toBeDefined();
		expect(created.activationSignature).toBeDefined();
		expect(f.proofs.map((p) => p.tag)).toEqual([18, 14]);
		expect(f.proofs[0]!.accounts.slice(1, 6).map((meta) => meta.address.toBase58())).toEqual([
			f.record.publicKey.toBase58(),
			created.policyAddress,
			created.controlAddress,
			f.payer.publicKey.toBase58(),
			SystemProgram.programId.toBase58(),
		]);
		expect(f.proofs[0]!.accounts.at(-1)!.address.toBase58()).toBe(
			base58(PASSKEY_WALLET_INSTRUCTIONS_SYSVAR),
		);
		const promptCount = f.request.mock.calls.length,
			transactions = f.sent.length;
		await f.client.createGrant({ kind: "signature", ...input });
		expect(f.sent).toHaveLength(transactions);
		expect(f.request).toHaveBeenCalledTimes(promptCount);
		await executeSignatureGrant(f.client, {
			signer: f.selection(),
			authority: f.vault.toBase58(),
			instructions: [f.transfer()],
		});
		await executeSignatureGrant(f.client, {
			signer: f.selection(),
			authority: f.vault.toBase58(),
			instructions: [f.transfer(), f.transfer()],
		});
		expect(f.proofs.map((p) => p.tag)).toEqual([18, 14, 16, 17]);
		expect(f.proofs.map((p) => p.nonce)).toEqual([1n, 2n, 0n, 1n]);
		const executed = await f.client.getPermissionGrant({
			signerAddress: f.record.publicKey.toBase58(),
		});
		expect(executed!.permission.sequence).toBe(2n);
		expect(executed!.walletNonce).toBe(5n);
		expect(executed!.permission.remainingTransactions).toBe(8n);
		expect(executed!.permission.remainingInstructions).toBeNull();
		for (const proof of f.proofs.filter((p) => p.tag === 16 || p.tag === 17)) {
			const offset = 1;
			expect(
				proof.accounts.slice(offset, offset + 4).map((meta) => meta.address.toBase58()),
			).toEqual([
				f.record.publicKey.toBase58(),
				created.policyAddress,
				created.controlAddress,
				f.vault.toBase58(),
			]);
			expect(proof.accounts[offset]!.writable).toBe(false);
			expect(proof.accounts[offset + 1]!.writable).toBe(true);
			expect(proof.accounts[offset + 2]!.writable).toBe(false);
		}
		expect(f.journal.mock.calls.map(([intent]) => intent.kind)).toEqual([
			"enrollScopedSigner",
			"activateSigner",
			"execute",
			"execute",
		]);
		expect(f.multiple.mock.calls[0]![1]).toMatchObject({ commitment: "finalized" });
		expect(
			f.multiple.mock.calls.some(
				([, config]) => typeof config === "object" && config.commitment === "confirmed",
			),
		).toBe(true);
		expect(f.multiple.mock.calls.at(-1)![1]).toMatchObject({ commitment: "finalized" });
	});
	it("pipelines confirmed ML-DSA dependencies but waits for finalized activation and its full snapshot", async () => {
		const f = await fixture();
		let finalize!: () => void;
		const finality = new Promise<void>((resolve) => {
			finalize = resolve;
		});
		let publish!: () => void;
		const snapshot = new Promise<void>((resolve) => {
			publish = resolve;
		});
		let activationPolls = 0;
		let finalSnapshotStarted = false;
		f.statuses.mockImplementation(async () => {
			const activation = f.proofs.at(-1)!.tag === 14;
			if (activation && ++activationPolls > 1) await finality;
			return {
				context: { slot: 103n },
				value: [
					{
						slot: BigInt(100 + f.proofs.length),
						err: null,
						confirmationStatus: activation && activationPolls > 1 ? "finalized" : "confirmed",
					},
				],
			} as never;
		});
		const original = f.multiple.getMockImplementation()!;
		f.multiple.mockImplementation(async (...args) => {
			const config = args[1] as { commitment: string; minContextSlot: bigint };
			if (f.proofs.at(-1)?.tag === 14 && config.commitment === "finalized") {
				expect(args[0]).toHaveLength(5);
				expect(config.minContextSlot).toBe(103n);
				finalSnapshotStarted = true;
				await snapshot;
			}
			const response = await original(...args);
			response.context.slot = config.minContextSlot > 100n ? config.minContextSlot : 100n;
			return response;
		});
		let settled = false;
		const grant = f.client
			.createPermissionGrant({
				signer: f.record,
				algorithm: PasskeyWalletAlgorithm.MlDsa44,
				publicKey: rawKey(PasskeyWalletAlgorithm.MlDsa44),
				policy: f.policy,
				credential: f.selection(PasskeyWalletAlgorithm.MlDsa44),
			})
			.then((value) => {
				settled = true;
				return value;
			});
		await vi.waitFor(() => expect(f.proofs.map((proof) => proof.tag)).toEqual([15, 18, 14]));
		expect(settled).toBe(false);
		expect(
			f.multiple.mock.calls.filter(
				([, config]) => typeof config === "object" && config.commitment === "finalized",
			),
		).toHaveLength(1);
		finalize();
		await vi.waitFor(() => expect(finalSnapshotStarted).toBe(true));
		expect(settled).toBe(false);
		publish();
		expect(await grant).toMatchObject({
			observedSlot: 103n,
			walletNonce: 3n,
			signer: { status: "active" },
		});
		const floors = f.multiple.mock.calls.map(
			([, config]) => (config as { minContextSlot: bigint }).minContextSlot,
		);
		expect(floors.every((slot, index) => index === 0 || slot >= floors[index - 1]!)).toBe(true);
		expect(f.request).toHaveBeenCalledOnce();
	});
	it.each([15, 18])(
		"stops a combined grant cancelled after confirmed kind %s and resumes the retained record",
		async (stage) => {
			const f = await fixture();
			const controller = new AbortController();
			f.statuses.mockImplementation(
				async () =>
					({
						context: { slot: 100n },
						value: [
							{
								slot: 100n,
								err: null,
								confirmationStatus: f.proofs.at(-1)!.tag === 14 ? "finalized" : "confirmed",
							},
						],
					}) as never,
			);
			const original = f.send.getMockImplementation()!;
			f.send.mockImplementation(async (...args) => {
				const signature = await original(...args);
				if (f.proofs.at(-1)!.tag === stage) controller.abort();
				return signature;
			});
			const input = {
				signer: f.record,
				algorithm: PasskeyWalletAlgorithm.MlDsa44,
				publicKey: rawKey(PasskeyWalletAlgorithm.MlDsa44),
				policy: f.policy,
				credential: f.selection(PasskeyWalletAlgorithm.MlDsa44),
			};
			await expect(
				f.client.createPermissionGrant({ ...input, signal: controller.signal }),
			).rejects.toMatchObject({ outcome: "confirmed" });
			expect(f.proofs.map((proof) => proof.tag)).toEqual(stage === 15 ? [15] : [15, 18]);
			expect(f.records.get(f.record.publicKey.toBase58())![10]).toBe(stage === 15 ? 3 : 0);
			f.send.mockImplementation(original);
			expect((await f.client.createPermissionGrant(input)).signer.status).toBe("active");
			expect(f.proofs.map((proof) => proof.tag)).toEqual([15, 18, 14]);
			expect(f.request).toHaveBeenCalledTimes(stage === 15 ? 2 : 1);
		},
	);
	it.each([15, 18, 14])(
		"reconciles an unknown combined kind %s without duplicating its submission",
		async (stage) => {
			const f = await fixture();
			const original = f.send.getMockImplementation()!;
			f.send.mockImplementation(async (...args) => {
				const signature = await original(...args);
				if (f.proofs.at(-1)!.tag === stage) throw new Error("Lost intermediate response");
				return signature;
			});
			const input = {
				signer: f.record,
				algorithm: PasskeyWalletAlgorithm.MlDsa44,
				publicKey: rawKey(PasskeyWalletAlgorithm.MlDsa44),
				policy: f.policy,
				credential: f.selection(PasskeyWalletAlgorithm.MlDsa44),
			};
			await expect(f.client.createPermissionGrant(input)).rejects.toMatchObject({
				outcome: "unknown",
			});
			const count = f.sent.length;
			await expect(f.client.createPermissionGrant(input)).rejects.toThrow("needs reconciliation");
			expect(f.sent).toHaveLength(count);
			const intent = f.journal.mock.calls.at(-1)![0];
			f.statuses.mockResolvedValueOnce({
				context: { slot: 100n },
				value: [{ slot: 100n, err: null, confirmationStatus: "confirmed" }],
			} as never);
			if (stage === 14) {
				expect(await f.client.reconcileTransaction(intent)).toBe("pending");
				await expect(f.client.createPermissionGrant(input)).rejects.toThrow("needs reconciliation");
			}
			expect(await f.client.reconcileTransaction(intent)).toBe("confirmed");
			f.send.mockImplementation(original);
			expect((await f.client.createPermissionGrant(input)).signer.status).toBe("active");
			expect(f.proofs.map((proof) => proof.tag)).toEqual([15, 18, 14]);
		},
	);
	it.each(["nonce", "epoch", "expiry"])(
		"rejects a changed %s after combined confirmed preparation",
		async (change) => {
			const f = await fixture();
			await f.install((await Keypair.generate()).publicKey);
			const original = f.send.getMockImplementation()!;
			f.send.mockImplementationOnce(async (...args) => {
				const signature = await original(...args);
				if (change === "expiry")
					new DataView(f.clock.buffer).setBigInt64(32, f.policy.validUntil, true);
				else
					new DataView((change === "nonce" ? f.root : f.control).buffer).setBigUint64(
						change === "nonce" ? 16 : 48,
						2n,
						true,
					);
				return signature;
			});
			await expect(
				f.client.createPermissionGrant({
					signer: f.record,
					algorithm: PasskeyWalletAlgorithm.MlDsa44,
					publicKey: rawKey(PasskeyWalletAlgorithm.MlDsa44),
					policy: f.policy,
					credential: f.selection(PasskeyWalletAlgorithm.MlDsa44),
				}),
			).rejects.toThrow("nonce");
			expect(f.proofs.map((proof) => proof.tag)).toEqual([15]);
		},
	);
	it("rejects a different valid policy in confirmed enrollment before requesting delegate possession", async () => {
		const f = await fixture();
		const original = f.send.getMockImplementation()!;
		f.send.mockImplementation(async (...args) => {
			const signature = await original(...args);
			if (f.proofs.at(-1)!.tag === 18) {
				const changed = await f.permissionData(f.record.publicKey, PasskeyWalletAlgorithm.MlDsa44, {
					...f.policy,
					maxTransactions: 9n,
				});
				f.policies.set(new PublicKey(changed.addresses.policyAddress).toBase58(), changed.data);
			}
			return signature;
		});
		await expect(
			f.client.createPermissionGrant({
				signer: f.record,
				algorithm: PasskeyWalletAlgorithm.MlDsa44,
				publicKey: rawKey(PasskeyWalletAlgorithm.MlDsa44),
				policy: f.policy,
				credential: f.selection(PasskeyWalletAlgorithm.MlDsa44),
			}),
		).rejects.toMatchObject({
			outcome: "confirmed",
			cause: expect.objectContaining({
				message: "Scoped enrollment does not match the approved policy",
			}),
		});
		expect(f.proofs.map((proof) => proof.tag)).toEqual([15, 18]);
		expect(f.rootSign).not.toHaveBeenCalled();
	});
	it("prepares ML-DSA once and commits identity64 with scoped kind18 using inline proofs", async () => {
		const f = await fixture(PasskeyWalletAlgorithm.MlDsa44);
		const genesis = vi.mocked(Connection.prototype.getGenesisHash);
		genesis.mockRejectedValue(new Error("Genesis RPC must not be called"));
		const input = {
			signer: f.record,
			algorithm: PasskeyWalletAlgorithm.MlDsa44,
			publicKey: rawKey(PasskeyWalletAlgorithm.MlDsa44),
			policy: f.policy,
		};
		const pending = await f.client.enrollScopedSigner(input);
		expect(pending.signer.status).toBe("pending");
		expect(pending.executable).toBe(false);
		expect(f.proofs.map((p) => p.tag)).toEqual([15, 18]);
		expect(f.proofs[0]!.action.length).toBe(1345);
		expect(f.proofs[1]!.action.length).toBe(
			32 + 8 + 1 + 64 + 2 + encodePasskeyWalletPermissionPolicy(f.policy).length,
		);
		expect(f.proofs[1]!.action.slice(41, 105)).toEqual(
			getPasskeyWalletAlgorithmAdapter(PasskeyWalletAlgorithm.MlDsa44).rootIdentityFromPublicKey(
				rawKey(PasskeyWalletAlgorithm.MlDsa44),
			),
		);
		await f.client.createPermissionGrant({
			...input,
			credential: f.selection(PasskeyWalletAlgorithm.MlDsa44),
		});
		expect(f.proofs.map((p) => p.tag)).toEqual([15, 18, 14]);
		expect(f.sent.every((tx) => tx.serialize().length <= 4096)).toBe(true);
		expect(genesis).not.toHaveBeenCalled();
	});
	it("waits for root approval before ML-DSA preparation or transaction writes using inline proofs", async () => {
		const f = await fixture();
		let release!: () => void;
		const approval = new Promise<void>((resolve) => {
			release = resolve;
		});
		const original = f.request.getMockImplementation()!;
		f.request.mockImplementationOnce(async (input) => {
			await approval;
			return original(input);
		});
		const enrollment = f.client.enrollScopedSigner({
			signer: f.record,
			algorithm: PasskeyWalletAlgorithm.MlDsa44,
			publicKey: rawKey(PasskeyWalletAlgorithm.MlDsa44),
			policy: f.policy,
		});
		await vi.waitFor(() => expect(f.request).toHaveBeenCalledOnce());
		expect(f.sent).toHaveLength(0);
		expect(f.simulate).not.toHaveBeenCalled();
		expect(f.journal).not.toHaveBeenCalled();
		release();
		expect((await enrollment).signer.status).toBe("pending");
		expect(f.proofs.map((proof) => proof.tag)).toEqual([15, 18]);
		expect(f.journal.mock.calls.map(([intent]) => intent.kind)).toEqual([
			"prepareSigner",
			"enrollScopedSigner",
		]);
	});
	it("leaves no ML-DSA preparation after root cancellation using inline proofs", async () => {
		const f = await fixture();
		const input = {
			signer: f.record,
			algorithm: PasskeyWalletAlgorithm.MlDsa44,
			publicKey: rawKey(PasskeyWalletAlgorithm.MlDsa44),
			policy: f.policy,
		};
		f.request.mockRejectedValueOnce(new DOMException("Declined", "NotAllowedError"));
		await expect(f.client.enrollScopedSigner(input)).rejects.toMatchObject({
			name: "NotAllowedError",
		});
		expect(f.sent).toHaveLength(0);
		expect(f.records.size).toBe(0);
		expect(f.journal).not.toHaveBeenCalled();
		await f.client.enrollScopedSigner(input);
		expect(f.proofs.map((proof) => proof.tag)).toEqual([15, 18]);
	});
	it.each(["nonce", "epoch", "proof-expiry", "policy-expiry"] as const)(
		"rejects changed %s before preparing an approved ML-DSA signer",
		async (change) => {
			const f = await fixture();
			await f.install((await Keypair.generate()).publicKey);
			const original = f.request.getMockImplementation()!;
			f.request.mockImplementationOnce(async (input) => {
				if (change === "nonce") new DataView(f.root.buffer).setBigUint64(16, 2n, true);
				else if (change === "epoch") new DataView(f.control.buffer).setBigUint64(48, 1n, true);
				else
					new DataView(f.clock.buffer).setBigInt64(
						32,
						change === "proof-expiry" ? 1800000300n : 1800003600n,
						true,
					);
				return original(input);
			});
			await expect(
				f.client.enrollScopedSigner({
					signer: f.record,
					algorithm: PasskeyWalletAlgorithm.MlDsa44,
					publicKey: rawKey(PasskeyWalletAlgorithm.MlDsa44),
					policy: f.policy,
				}),
			).rejects.toThrow("nonce, epoch or expiry changed");
			expect(f.sent).toHaveLength(0);
			expect(f.journal).not.toHaveBeenCalled();
		},
	);
	it("rejects changed wallet binding after root approval without preparing a signer", async () => {
		const f = await fixture();
		const original = f.request.getMockImplementation()!;
		f.request.mockImplementationOnce(async (input) => {
			f.root[24] = 9;
			return original(input);
		});
		await expect(
			f.client.enrollScopedSigner({
				signer: f.record,
				algorithm: PasskeyWalletAlgorithm.MlDsa44,
				publicKey: rawKey(PasskeyWalletAlgorithm.MlDsa44),
				policy: f.policy,
			}),
		).rejects.toThrow("configured key or WebAuthn policy");
		expect(f.sent).toHaveLength(0);
		expect(f.journal).not.toHaveBeenCalled();
	});
	it("waits for preparation finalization after root approval before enrolling the ML-DSA key", async () => {
		const f = await fixture();
		f.statuses.mockImplementationOnce(async () => {
			expect(f.request).toHaveBeenCalledOnce();
			expect(f.proofs.map((proof) => proof.tag)).toEqual([15]);
			return {
				context: { slot: 100n },
				value: [{ slot: 100n, err: null, confirmationStatus: "confirmed" }],
			} as never;
		});
		f.statuses.mockImplementationOnce(async () => {
			expect(f.proofs.map((proof) => proof.tag)).toEqual([15]);
			return {
				context: { slot: 100n },
				value: [{ slot: 100n, err: null, confirmationStatus: "finalized" }],
			} as never;
		});
		await f.client.enrollScopedSigner({
			signer: f.record,
			algorithm: PasskeyWalletAlgorithm.MlDsa44,
			publicKey: rawKey(PasskeyWalletAlgorithm.MlDsa44),
			policy: f.policy,
		});
		expect(f.proofs.map((proof) => proof.tag)).toEqual([15, 18]);
	});
	it("rechecks the approved nonce after journaling ML-DSA preparation", async () => {
		const f = await fixture();
		f.journal.mockImplementationOnce(async () => {
			new DataView(f.root.buffer).setBigUint64(16, 2n, true);
		});
		await expect(
			f.client.enrollScopedSigner({
				signer: f.record,
				algorithm: PasskeyWalletAlgorithm.MlDsa44,
				publicKey: rawKey(PasskeyWalletAlgorithm.MlDsa44),
				policy: f.policy,
			}),
		).rejects.toThrow("nonce, epoch or expiry changed");
		expect(f.journal.mock.calls[0]![0].kind).toBe("prepareSigner");
		expect(f.sent).toHaveLength(0);
	});
	it("keeps the approved nonce fixed through preparation and reuses the prepared key on explicit retry", async () => {
		const f = await fixture();
		const original = f.send.getMockImplementation()!;
		f.send.mockImplementationOnce(async (...args) => {
			const signature = await original(...args);
			new DataView(f.root.buffer).setBigUint64(16, 2n, true);
			return signature;
		});
		const input = {
			signer: f.record,
			algorithm: PasskeyWalletAlgorithm.MlDsa44,
			publicKey: rawKey(PasskeyWalletAlgorithm.MlDsa44),
			policy: f.policy,
		};
		await expect(f.client.enrollScopedSigner(input)).rejects.toThrow("nonce changed");
		expect(f.proofs.map((proof) => proof.tag)).toEqual([15]);
		expect(f.records.get(f.record.publicKey.toBase58())![10]).toBe(3);
		expect(f.policies.size).toBe(0);
		await f.client.enrollScopedSigner(input);
		expect(f.proofs.map((proof) => proof.tag)).toEqual([15, 18]);
		expect(f.proofs[1]!.nonce).toBe(2n);
		expect(
			new DataView(f.proofs[1]!.action.buffer, f.proofs[1]!.action.byteOffset).getBigUint64(
				32,
				true,
			),
		).toBe(2n);
		expect(f.request).toHaveBeenCalledTimes(2);
		expect(f.request.mock.calls[0]![0].challenge).not.toEqual(
			f.request.mock.calls[1]![0].challenge,
		);
	});
	it("blocks uncertain ML-DSA preparation until reconciliation and retains its exact signer", async () => {
		const f = await fixture();
		const original = f.send.getMockImplementation()!;
		f.send.mockImplementationOnce(async (...args) => {
			await original(...args);
			throw new Error("lost preparation response");
		});
		const input = {
			signer: f.record,
			algorithm: PasskeyWalletAlgorithm.MlDsa44,
			publicKey: rawKey(PasskeyWalletAlgorithm.MlDsa44),
			policy: f.policy,
		};
		let error!: PasskeyWalletTransactionError;
		try {
			await f.client.enrollScopedSigner(input);
		} catch (cause) {
			error = cause as PasskeyWalletTransactionError;
		}
		expect(error.outcome).toBe("unknown");
		expect(f.journal.mock.calls[0]![0]).toMatchObject({
			kind: "prepareSigner",
			signature: error.signature,
		});
		await expect(f.client.enrollScopedSigner(input)).rejects.toThrow("needs reconciliation");
		expect(f.request).toHaveBeenCalledOnce();
		await f.client.reconcileTransaction({
			signature: error.signature,
			lastValidBlockHeight: 1000n,
		});
		await f.client.enrollScopedSigner(input);
		expect(f.proofs.map((proof) => proof.tag)).toEqual([15, 18]);
		expect(f.request).toHaveBeenCalledTimes(2);
	});
	it("resumes pending scoped enrollment after an activation cancellation without adding root authority", async () => {
		const f = await fixture();
		const input = {
			signer: f.record,
			algorithm: PasskeyWalletAlgorithm.Falcon512,
			publicKey: rawKey(PasskeyWalletAlgorithm.Falcon512),
			policy: f.policy,
			credential: f.selection(),
		};
		f.sign.mockRejectedValueOnce(new DOMException("Declined", "NotAllowedError"));
		await expect(f.client.createPermissionGrant(input)).rejects.toMatchObject({
			name: "NotAllowedError",
		});
		expect(
			(await f.client.getPermissionGrant({ signerAddress: f.record.publicKey.toBase58() }))!.signer
				.status,
		).toBe("pending");
		expect(f.proofs.map((p) => p.tag)).toEqual([18]);
		await f.client.createPermissionGrant(input);
		expect(f.proofs.map((p) => p.tag)).toEqual([18, 14]);
		expect(f.request).toHaveBeenCalledTimes(1);
	});
	it("keeps sibling policy sequences independent of the shared nonce and tolerates unrelated root activity during scoped approval", async () => {
		const f = await fixture();
		await f.install();
		const sibling = await Keypair.generate();
		await f.install(sibling.publicKey);
		new DataView(f.root.buffer).setBigUint64(16, 77n, true);
		f.sign.mockImplementationOnce(async () => {
			new DataView(f.root.buffer).setBigUint64(16, 78n, true);
			return Uint8Array.of(0x39, ...new Uint8Array(639).fill(8));
		});
		await executeSignatureGrant(f.client, {
			signer: f.selection(),
			authority: f.vault.toBase58(),
			instructions: [f.transfer()],
		});
		await executeSignatureGrant(f.client, {
			signer: { ...f.selection(), signerAddress: sibling.publicKey.toBase58() },
			authority: f.vault.toBase58(),
			instructions: [f.transfer()],
		});
		expect(f.proofs.map((p) => p.nonce)).toEqual([0n, 0n]);
		expect(new DataView(f.root.buffer).getBigUint64(16, true)).toBe(80n);
		expect(
			(await f.client.getPermissionGrant({ signerAddress: sibling.publicKey.toBase58() }))!
				.permission.sequence,
		).toBe(1n);
		expect(f.request).not.toHaveBeenCalled();
	});
	it.each(["sequence", "epoch", "signer-key", "revocation"] as const)(
		"rejects %s changes after signing and never substitutes a root proof",
		async (change) => {
			const f = await fixture();
			const policy = await f.install();
			f.sign.mockImplementationOnce(async () => {
				if (change === "sequence") new DataView(policy.buffer).setBigUint64(104, 1n, true);
				if (change === "epoch") new DataView(f.control.buffer).setBigUint64(48, 1n, true);
				if (change === "signer-key")
					f.records.get(f.record.publicKey.toBase58())![1439] =
						f.records.get(f.record.publicKey.toBase58())![1439]! ^ 1;
				if (change === "revocation") f.records.get(f.record.publicKey.toBase58())![10] = 2;
				return Uint8Array.of(0x39, ...new Uint8Array(639).fill(8));
			});
			await expect(
				executeSignatureGrant(f.client, {
					signer: f.selection(),
					authority: f.vault.toBase58(),
					instructions: [f.transfer()],
				}),
			).rejects.toThrow(
				change === "sequence"
					? /sequence/
					: change === "epoch"
						? /stale epoch/
						: change === "revocation"
							? /revoked/
							: /identity/,
			);
			expect(f.sent).toHaveLength(0);
			expect(f.request).not.toHaveBeenCalled();
		},
	);
	it("rechecks sequence immediately before broadcast after the journal hook", async () => {
		const f = await fixture();
		const policy = await f.install();
		f.journal.mockImplementationOnce(async () => {
			new DataView(policy.buffer).setBigUint64(104, 1n, true);
		});
		await expect(
			executeSignatureGrant(f.client, {
				signer: f.selection(),
				authority: f.vault.toBase58(),
				instructions: [f.transfer()],
			}),
		).rejects.toThrow("sequence");
		expect(f.sent).toHaveLength(0);
	});
	it.each([
		"missing-policy",
		"pointer-swap",
		"exhausted",
		"instruction-budget",
		"future",
		"expired",
		"counter-overflow",
	] as const)("rejects %s from authoritative state before prompting", async (change) => {
		const f = await fixture();
		const requested =
			change === "future"
				? permissions.fullExecution({ validFrom: 1800000100n, validUntil: 1800003600n })
				: f.policy;
		const data = await f.install(f.record.publicKey, PasskeyWalletAlgorithm.Falcon512, requested);
		if (change === "missing-policy") f.policies.clear();
		if (change === "pointer-swap")
			f.records.get(f.record.publicKey.toBase58())![320] =
				f.records.get(f.record.publicKey.toBase58())![320]! ^ 1;
		if (change === "exhausted") new DataView(data.buffer).setBigUint64(112, 0n, true);
		if (change === "instruction-budget") new DataView(data.buffer).setBigUint64(120, 1n, true);
		if (change === "counter-overflow") new DataView(data.buffer).setBigUint64(112, 11n, true);
		if (change === "expired") new DataView(f.clock.buffer).setBigInt64(32, 1800003600n, true);
		await expect(
			executeSignatureGrant(f.client, {
				signer: f.selection(),
				authority: f.vault.toBase58(),
				instructions:
					change === "instruction-budget" ? [f.transfer(), f.transfer()] : [f.transfer()],
			}),
		).rejects.toThrow();
		expect(f.sign).not.toHaveBeenCalled();
		expect(f.request).not.toHaveBeenCalled();
		expect(f.sent).toHaveLength(0);
	});
	it("validates finalized owners, Clock and stale bank contexts", async () => {
		const f = await fixture();
		await f.install();
		const original = f.multiple.getMockImplementation()!;
		f.multiple.mockImplementationOnce(async (...args) => {
			const response = await original(...args);
			response.value[3] = { ...response.value[3]!, owner: SystemProgram.programId };
			return response;
		});
		await expect(
			f.client.getPermissionGrant({ signerAddress: f.record.publicKey.toBase58() }),
		).rejects.toThrow("owner");
		f.multiple.mockImplementationOnce(async (...args) => {
			const response = await original(...args);
			response.value[4] = { ...response.value[4]!, data: Buffer.alloc(39) };
			return response;
		});
		await expect(
			f.client.getPermissionGrant({ signerAddress: f.record.publicKey.toBase58() }),
		).rejects.toThrow("Clock");
		f.multiple.mockImplementationOnce(async (...args) => {
			const response = await original(...args);
			response.context.slot = 99n;
			return response;
		});
		await expect(
			f.client.getPermissionGrant({ signerAddress: f.record.publicKey.toBase58() }),
		).rejects.toThrow("stale");
		expect(f.sign).not.toHaveBeenCalled();
	});
	it("discovers finalized policies, revokes sorted pairs atomically and closes only inactive policy rent", async () => {
		const f = await fixture();
		await f.install();
		const sibling = await Keypair.generate();
		await f.install(sibling.publicKey);
		const records = await f.client.listPermissionGrants();
		expect(records).toHaveLength(2);
		expect(f.discover.mock.calls[0]![1]).toMatchObject({
			commitment: "finalized",
			withContext: true,
		});
		await expect(
			f.client.closeInactivePolicies({ signerAddresses: [f.record.publicKey.toBase58()] }),
		).rejects.toThrow("permanently inactive");
		await f.client.revokeScopedSigners({
			signerAddresses: [sibling.publicKey.toBase58(), f.record.publicKey.toBase58()],
		});
		const proof = f.proofs.at(-1)!;
		expect(proof.tag).toBe(19);
		expect(proof.action[0]).toBe(2);
		expect(
			Buffer.compare(
				Buffer.from(proof.action.slice(1, 33)),
				Buffer.from(proof.action.slice(33, 65)),
			),
		).toBeLessThan(0);
		expect(
			(await f.client.listPermissionGrants()).every(
				(record) => record.signer.status === "revoked" && record.permission.status === "revoked",
			),
		).toBe(true);
		const pointer = f.records.get(f.record.publicKey.toBase58())!.slice(320, 352);
		await f.client.closeInactivePolicies({
			signerAddresses: [f.record.publicKey.toBase58(), sibling.publicKey.toBase58()],
		});
		expect(f.proofs.at(-1)!.tag).toBe(20);
		expect(
			await f.client.getPermissionGrant({ signerAddress: f.record.publicKey.toBase58() }),
		).toBeNull();
		expect(f.records.get(f.record.publicKey.toBase58())!.slice(320, 352)).toEqual(pointer);
		await expect(
			executeSignatureGrant(f.client, {
				signer: f.selection(),
				authority: f.vault.toBase58(),
				instructions: [f.transfer()],
			}),
		).rejects.toThrow("revoked");
		expect(
			await f.client.closeInactivePolicies({ signerAddresses: [f.record.publicKey.toBase58()] }),
		).toBeUndefined();
	});
	it("invalidates all scoped epochs and refuses unrestricted signer execution", async () => {
		const f = await fixture();
		await f.install();
		const unrestricted = await Keypair.generate();
		f.records.set(
			unrestricted.publicKey.toBase58(),
			f.recordData(PasskeyWalletAlgorithm.Falcon512, 1),
		);
		await f.client.revokeAllScoped();
		expect(f.proofs.at(-1)!.tag).toBe(21);
		expect(new DataView(f.control.buffer).getBigUint64(48, true)).toBe(1n);
		expect(
			(await f.client.getPermissionGrant({ signerAddress: f.record.publicKey.toBase58() }))!
				.executable,
		).toBe(false);
		await expect(
			executeSignatureGrant(f.client, {
				signer: f.selection(),
				authority: f.vault.toBase58(),
				instructions: [f.transfer()],
			}),
		).rejects.toThrow("stale epoch");
		const sent = f.sent.length;
		await expect(
			executeSignatureGrant(f.client, {
				signer: { ...f.selection(), signerAddress: unrestricted.publicKey.toBase58() },
				authority: f.vault.toBase58(),
				instructions: [f.transfer()],
			}),
		).rejects.toThrow(/scoped policy/);
		expect(f.sent).toHaveLength(sent);
		expect(f.sign).not.toHaveBeenCalled();
		await f.client.closeInactivePolicies({ signerAddresses: [f.record.publicKey.toBase58()] });
		expect(f.proofs.at(-1)!.tag).toBe(20);
	});
	it("blocks uncertain scoped spend until its exact journaled transaction finalizes and never retries automatically", async () => {
		const f = await fixture();
		await f.install();
		const original = f.send.getMockImplementation()!;
		f.send.mockImplementationOnce(async (...args) => {
			await original(...args);
			throw new Error("lost response after spend");
		});
		let error!: PasskeyWalletTransactionError;
		try {
			await f.client.execute({
				authorization: { kind: "grant", proof: { kind: "signature", signer: f.selection() } },
				authority: f.vault.toBase58(),
				instructions: [f.transfer()],
			});
		} catch (cause) {
			error = cause as PasskeyWalletTransactionError;
		}
		expect(error.outcome).toBe("unknown");
		expect(f.journal.mock.calls[0]![0].signature).toBe(error.signature);
		const journaled = VersionedTransaction.deserialize(f.journal.mock.calls[0]![0].transaction);
		expect(base58(journaled.signatures[0]!)).toBe(error.signature);
		await expect(
			f.client.execute({
				authorization: { kind: "grant", proof: { kind: "signature", signer: f.selection() } },
				authority: f.vault.toBase58(),
				instructions: [f.transfer()],
			}),
		).rejects.toThrow("needs reconciliation");
		expect(f.sent).toHaveLength(1);
		await expect(
			f.client.reconcileTransaction({ signature: error.signature, lastValidBlockHeight: 999n }),
		).rejects.toThrow("does not match");
		f.statuses.mockResolvedValueOnce({
			context: { slot: 100n },
			value: [{ slot: 100n, err: null, confirmationStatus: "confirmed" }],
		} as never);
		expect(
			await f.client.reconcileTransaction({
				signature: error.signature,
				lastValidBlockHeight: 1000n,
			}),
		).toBe("pending");
		expect(
			await f.client.reconcileTransaction({
				signature: error.signature,
				lastValidBlockHeight: 1000n,
			}),
		).toBe("confirmed");
		expect(f.sent).toHaveLength(1);
		const snapshot = await f.client.getPermissionGrant({
			signerAddress: f.record.publicKey.toBase58(),
		});
		expect(snapshot!.permission.sequence).toBe(1n);
		expect(snapshot!.permission.remainingTransactions).toBe(9n);
		await f.client.execute({
			authorization: { kind: "grant", proof: { kind: "signature", signer: f.selection() } },
			authority: f.vault.toBase58(),
			instructions: [f.transfer()],
		});
		expect(f.proofs.map((p) => p.nonce)).toEqual([0n, 1n]);
	});
	it("retains an uncertain atomic enrollment and resumes only activation after reconciliation", async () => {
		const f = await fixture();
		const original = f.send.getMockImplementation()!;
		f.send.mockImplementationOnce(async (...args) => {
			await original(...args);
			throw new Error("lost enrollment response");
		});
		const input = {
			signer: f.record,
			algorithm: PasskeyWalletAlgorithm.Falcon512,
			publicKey: rawKey(PasskeyWalletAlgorithm.Falcon512),
			policy: f.policy,
			credential: f.selection(),
		};
		let error!: PasskeyWalletTransactionError;
		try {
			await f.client.createPermissionGrant(input);
		} catch (cause) {
			error = cause as PasskeyWalletTransactionError;
		}
		expect(error.outcome).toBe("unknown");
		expect(f.sign).not.toHaveBeenCalled();
		await expect(f.client.createPermissionGrant(input)).rejects.toThrow("needs reconciliation");
		await f.client.reconcileTransaction({
			signature: error.signature,
			lastValidBlockHeight: 1000n,
		});
		expect((await f.client.createPermissionGrant(input)).signer.status).toBe("active");
		expect(f.proofs.map((p) => p.tag)).toEqual([18, 14]);
	});
});
