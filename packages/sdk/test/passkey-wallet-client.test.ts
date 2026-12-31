// @vitest-environment node
import { shake256 } from "@noble/hashes/sha3.js";
import {
	AddressLookupTableAccount,
	ComputeBudgetProgram,
	Connection,
	Keypair,
	PublicKey,
	SystemInstruction,
	SystemProgram,
	SYSVAR_CLOCK_PUBKEY,
	TransactionInstruction,
	TransactionMessage,
	VersionedTransaction,
} from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recoveryFixture } from "./recovery-fixture";
import {
	createPasskeyWalletClient,
	PasskeyWalletTransactionError,
	type PasskeyWalletClientOptions,
	type PasskeyWalletTransactionIntent,
} from "../src/passkey-wallet-client";
import {
	createPasskeyWalletChallenge,
	decodePasskeyWalletState,
	encodePasskeyWalletAssertionMessage,
	encodePasskeyWalletActivationAction,
	encodePasskeyWalletMultiOriginInitialization,
	getPasskeyWalletVaultSeeds,
	PASSKEY_WALLET_INSTRUCTIONS_SYSVAR,
	PASSKEY_WALLET_SECP256R1_PROGRAM,
	PasskeyWalletAlgorithm,
	type PasskeyWalletAssertion,
} from "../src/passkey-wallet";
import { base64url, sha256 } from "../src/passkey-wallet/bytes";

const GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const SYSVAR_OWNER = new PublicKey("Sysvar1111111111111111111111111111111111111");
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes: Uint8Array) {
	let n = 0n;
	for (const b of bytes) n = (n << 8n) | BigInt(b);
	let out = "";
	while (n) {
		out = BASE58[Number(n % 58n)]! + out;
		n /= 58n;
	}
	for (const b of bytes) {
		if (b) break;
		out = `1${out}`;
	}
	return out;
}
function instructions(tx: VersionedTransaction): TransactionInstruction[] {
	return tx.message.compiledInstructions.map(
		(ix) =>
			new TransactionInstruction({
				programId: tx.message.staticAccountKeys[ix.programIdIndex]!,
				data: ix.data,
				keys: [...ix.accountKeyIndexes].map((index) => ({
					pubkey: tx.message.staticAccountKeys[index]!,
					isSigner: tx.message.isAccountSigner(index),
					isWritable: tx.message.isAccountWritable(index),
				})),
			}),
	);
}
async function fixture(
	initialized = true,
	beforeTransactionSubmit?: PasskeyWalletClientOptions["beforeTransactionSubmit"],
	remoteSign?: (transaction: Uint8Array, payer: Keypair) => Promise<Uint8Array>,
	algorithm: PasskeyWalletAlgorithm = PasskeyWalletAlgorithm.MlDsa44,
) {
	const payer = await Keypair.generate();
	const wallet = await Keypair.generate();
	const program = (await Keypair.generate()).publicKey;
	const [vault, bump] = await PublicKey.findProgramAddress(
		[...getPasskeyWalletVaultSeeds(wallet.publicKey.toBytes())],
		program,
	);
	const domain = new Uint8Array(32).fill(1);
	const publicKey =
		algorithm === PasskeyWalletAlgorithm.Es256
			? new Uint8Array(
					Buffer.from("036b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296", "hex"),
				)
			: algorithm === PasskeyWalletAlgorithm.Falcon512
				? new Uint8Array([0x09, ...new Uint8Array(896).fill(7)])
				: new Uint8Array(1312).fill(7);
	const rpIdHash = await sha256(new TextEncoder().encode("localhost"));
	const origin = "http://localhost:3000";
	const state = new Uint8Array(algorithm === PasskeyWalletAlgorithm.Falcon512 ? 1440 : 20928);
	state.set(new TextEncoder().encode("VGWAL001"));
	state[9] = bump;
	state[11] = 1;
	state[13] = initialized ? 1 : 0;
	new DataView(state.buffer).setBigUint64(16, initialized ? 1n : 0n, true);
	state.set(domain, 24);
	state.set(rpIdHash, 56);
	new DataView(state.buffer).setUint16(88, origin.length, true);
	state.set(new TextEncoder().encode(origin), 90);
	if (algorithm === PasskeyWalletAlgorithm.Es256) {
		state[11] = 1;
		state[12] = 1;
		state.set(publicKey, 384);
	} else if (algorithm === PasskeyWalletAlgorithm.Falcon512) {
		state[11] = 1;
		state[12] = 2;
		state.fill(17, 384, 1408);
		state.set(await sha256(publicKey), 1408);
	} else state.set(shake256(publicKey, { dkLen: 64 }), 20928 - 64);
	let exists = initialized;
	const payloads: Uint8Array[] = [];
	const sent: VersionedTransaction[] = [];
	const genesis = vi
		.spyOn(Connection.prototype, "getGenesisHash")
		.mockResolvedValue(GENESIS as never);
	const accounts = vi
		.spyOn(Connection.prototype, "getAccountInfo")
		.mockImplementation(async (key) => {
			if (key.equals(program))
				return { owner: LOADER, executable: true, data: new Uint8Array(36), lamports: 1n } as never;
			if (key.equals(wallet.publicKey) && exists)
				return { owner: program, executable: false, data: state, lamports: 1n } as never;
			return null;
		});
	const clock = new Uint8Array(40);
	new DataView(clock.buffer).setBigInt64(32, 1800000000n, true);
	const snapshots = vi
		.spyOn(Connection.prototype, "getMultipleAccountsInfoAndContext")
		.mockImplementation(
			async () =>
				({
					context: { slot: 100n },
					value: [
						exists ? { owner: program, executable: false, data: state, lamports: 1n } : null,
						{ owner: SYSVAR_OWNER, executable: false, data: clock, lamports: 1n },
					],
				}) as never,
		);

	vi.spyOn(Connection.prototype, "getLatestBlockhash").mockResolvedValue({
		blockhash: "11111111111111111111111111111111",
		lastValidBlockHeight: 1000n,
	} as never);
	vi.spyOn(Connection.prototype, "getMinimumBalanceForRentExemption").mockResolvedValue(
		1000000n as never,
	);
	vi.spyOn(Connection.prototype, "getSlot").mockResolvedValue(100n as never);
	vi.spyOn(Connection.prototype, "getBlockTime").mockResolvedValue(1800000000n as never);
	const simulate = vi
		.spyOn(Connection.prototype, "simulateTransaction")
		.mockResolvedValue({ context: { slot: 100n }, value: { err: null, logs: [] } } as never);
	const statuses = vi.spyOn(Connection.prototype, "getSignatureStatuses").mockResolvedValue({
		context: { slot: 100n },
		value: [{ slot: 100n, confirmations: 1n, err: null, confirmationStatus: "confirmed" }],
	} as never);
	const send = vi
		.spyOn(Connection.prototype, "sendRawTransaction")
		.mockImplementation(async (wire) => {
			const tx = VersionedTransaction.deserialize(Uint8Array.from(wire));
			sent.push(tx);
			for (const ix of instructions(tx)) {
				if (!ix.programId.equals(program)) continue;
				const tag = ix.data[0]! & 0x7f;
				const proof = ix.data.slice(1);
				if (tag === 7 || tag === 8 || tag === 11) {
					exists = true;
					payloads.push(proof);
					if (tag === 7 || tag === 8 || tag === 11) {
						state[11] = 1;
						const originLength = new DataView(proof.buffer).getUint16(64, true);
						state.fill(0, 90, 282);
						state.set(proof.slice(64, 66 + originLength), 88);
					}
				}
				if (tag === 2 || tag === 9 || tag === 10) {
					payloads.push(proof);
					new DataView(state.buffer).setBigUint64(
						16,
						decodePasskeyWalletState(state).nonce + 1n,
						true,
					);
					const view = new DataView(state.buffer);
					view.setBigUint64(368, view.getBigUint64(368, true) + 1n, true);
					if (tag === 9) state[13] = 1;
				}
			}
			return base58(tx.signatures[0]!);
		});
	const balance = vi.spyOn(Connection.prototype, "getBalance").mockResolvedValue(123n as never);
	const airdrop = vi
		.spyOn(Connection.prototype, "requestAirdrop")
		.mockResolvedValue(base58(new Uint8Array(64).fill(4)));
	const signAssertion = vi.fn(async (_message: Uint8Array, _signal?: AbortSignal) =>
		algorithm === PasskeyWalletAlgorithm.Falcon512
			? new Uint8Array([0x39, ...new Uint8Array(639).fill(8)])
			: new Uint8Array(2420).fill(8),
	);
	const requestAssertion = vi.fn(async (input: Parameters<RequestAssertion>[0]) => ({
		...(await nativeAssertion(input)),
		signature: Uint8Array.of(48, 6, 2, 1, 1, 2, 1, 1),
	}));
	const sponsorSign = vi.fn(async (transaction: Uint8Array, _signal?: AbortSignal) => {
		return remoteSign!(transaction, payer);
	});
	const recovery = recoveryFixture();
	const options: PasskeyWalletClientOptions & { origin: string } = {
		recovery,
		rpcUrl: "http://localhost:8899",
		programAddress: program.toBase58(),
		genesisHash: GENESIS,
		...(remoteSign
			? { sponsor: { address: payer.publicKey.toBase58(), signTransaction: sponsorSign } }
			: { payer }),
		wallet,
		domain,
		rpId: "localhost",
		origin,
		publicKey,
		...(algorithm === PasskeyWalletAlgorithm.Es256
			? { algorithm, requestAssertion }
			: algorithm === PasskeyWalletAlgorithm.Falcon512
				? { algorithm, signAssertion }
				: { signAssertion }),
		...(beforeTransactionSubmit ? { beforeTransactionSubmit } : {}),
	};
	const client = await createPasskeyWalletClient(options);
	const recipient = (await Keypair.generate()).publicKey.toBase58();
	return {
		client,
		recovery,
		options,
		payer,
		wallet,
		program,
		vault,
		state,
		rpIdHash,
		sent,
		send,
		accounts,
		snapshots,
		clock,
		genesis,
		simulate,
		statuses,
		balance,
		airdrop,
		signAssertion,
		requestAssertion,
		payloads,
		recipient,
		sponsorSign,
	};
}
function ownerTransfer(f: Awaited<ReturnType<typeof fixture>>) {
	return {
		authorization: { kind: "owner" as const },
		authority: f.client.vaultAddress,
		instructions: [
			SystemProgram.transfer({
				fromPubkey: f.vault,
				toPubkey: new PublicKey(f.recipient),
				lamports: 1n,
			}),
		],
	};
}

afterEach(() => vi.restoreAllMocks());

describe("custom Falcon-512 wallet client", () => {
	it("initializes, activates and executes owner operations", async () => {
		const journal = vi.fn(async (_intent: PasskeyWalletTransactionIntent) => {});
		const f = await fixture(false, journal, undefined, PasskeyWalletAlgorithm.Falcon512);
		const client = await createPasskeyWalletClient(f.options);
		await client.activate();
		const activation = f.payloads.at(-1)!;
		expect(activation.slice(18, 114)).toEqual(
			await encodePasskeyWalletActivationAction({
				domain: f.options.domain,
				rpIdHash: f.rpIdHash,
				origins: [f.options.origin],
				originMode: 1,
				algorithm: PasskeyWalletAlgorithm.Falcon512,
				publicKey: f.options.publicKey,
				genesisHash: new PublicKey(GENESIS).toBytes(),
				ceremonyContext: activation.slice(82, 114),
			}),
		);
		await client.sendSol({ recipient: f.recipient, amount: "0.000000001" });
		await client.execute({
			authorization: { kind: "owner" },
			authority: client.vaultAddress,
			instructions: [
				SystemProgram.transfer({
					fromPubkey: f.vault,
					toPubkey: new PublicKey(f.recipient),
					lamports: 1n,
				}),
			],
		});
		expect(decodePasskeyWalletState(f.state)).toMatchObject({
			algorithm: PasskeyWalletAlgorithm.Falcon512,
			activated: true,
			nonce: 3n,
			rootIdentity: await sha256(f.options.publicKey),
		});
		expect(f.signAssertion).toHaveBeenCalledTimes(3);
		expect(journal.mock.calls.map(([intent]) => intent.kind)).toEqual([
			"activate",
			"transfer",
			"execute",
		]);
		const programInstructions = f.sent
			.flatMap(instructions)
			.filter((ix) => ix.programId.equals(f.program));
		expect(programInstructions.filter((ix) => [11, 139].includes(ix.data[0]!))).toHaveLength(1);
		expect(
			programInstructions
				.filter((ix) => [2, 9, 10].includes(ix.data[0]! & 0x7f))
				.map((ix) => ix.data[0]! & 0x7f),
		).toEqual([9, 2, 10]);
		for (const payload of f.payloads.slice(1)) {
			expect(payload.slice(-666, -665)).toEqual(Uint8Array.of(0x39));
			expect(payload.slice(-26)).toEqual(new Uint8Array(26));
		}
		const walletCreates = f.sent
			.flatMap(instructions)
			.filter((ix) => ix.programId.equals(SystemProgram.programId))
			.map((ix) => SystemInstruction.decodeCreateAccount(ix))
			.filter((ix) => ix.newAccountPubkey.equals(f.wallet.publicKey));
		expect(walletCreates.map((ix) => ix.space)).toEqual([1440n]);
		expect(Connection.prototype.getMinimumBalanceForRentExemption).toHaveBeenCalledWith(1440);
		expect(
			f.sent
				.flatMap(instructions)
				.some((ix) =>
					ix.programId
						.toBytes()
						.every((value, index) => value === PASSKEY_WALLET_SECP256R1_PROGRAM[index]),
				),
		).toBe(false);
	});

	it("passes the algorithm to a custom assertion provider and preserves its original fields", async () => {
		const f = await fixture(true, undefined, undefined, PasskeyWalletAlgorithm.Falcon512);
		const { signAssertion: _sign, requestAssertion: _request, ...options } = f.options;
		const requestAssertion = vi.fn(async (input: Parameters<RequestAssertion>[0]) => ({
			...(await nativeAssertion(input)),
			signature: new Uint8Array([0x39, ...new Uint8Array(640).fill(9)]),
		}));
		const client = await createPasskeyWalletClient({
			...options,
			requestAssertion,
		});
		await client.sendSol({ recipient: f.recipient, amount: "1" });
		expect(requestAssertion.mock.calls[0]![0]).toMatchObject({
			algorithm: PasskeyWalletAlgorithm.Falcon512,
		});
		const assertion = await requestAssertion.mock.results[0]!.value;
		const payload = f.payloads.at(-1)!;
		const actionLength = new DataView(payload.buffer).getUint16(16, true);
		expect(payload.slice(20 + actionLength, 57 + actionLength)).toEqual(
			assertion.authenticatorData,
		);
		expect(payload.slice(59 + actionLength, -666)).toEqual(assertion.clientDataJSON);
		expect(payload.slice(-666, -25)).toEqual(assertion.signature);
		expect(f.signAssertion).not.toHaveBeenCalled();
	});

	it("rejects mismatched key hashes, algorithms and malformed configured keys before signing", async () => {
		const f = await fixture(true, undefined, undefined, PasskeyWalletAlgorithm.Falcon512);
		f.state[1408]! ^= 1;
		await expect(f.client.sendSol({ recipient: f.recipient, amount: "1" })).rejects.toThrow(
			"configured key",
		);
		f.state[1408]! ^= 1;
		f.state[12] = 0;
		await expect(f.client.sendSol({ recipient: f.recipient, amount: "1" })).rejects.toThrow("size");
		f.state[12] = 2;
		for (const publicKey of [
			new Uint8Array(896),
			new Uint8Array(898),
			new Uint8Array(897).fill(8),
			new Uint8Array(1312),
			new Uint8Array(33),
		])
			await expect(createPasskeyWalletClient({ ...f.options, publicKey })).rejects.toThrow();
		const changedKey = f.options.publicKey.slice();
		changedKey[896]! ^= 1;
		const client = await createPasskeyWalletClient({ ...f.options, publicKey: changedKey });
		await expect(client.sendSol({ recipient: f.recipient, amount: "1" })).rejects.toThrow(
			"configured key",
		);
		expect(f.signAssertion).not.toHaveBeenCalled();
		expect(f.sent).toHaveLength(0);
	});

	it.each([40, 667, 2420])(
		"rejects a %i-byte Falcon signature before creating an activation wallet",
		async (length) => {
			const f = await fixture(false, undefined, undefined, PasskeyWalletAlgorithm.Falcon512);
			const signature = new Uint8Array(length).fill(7);
			signature[0] = 0x39;
			f.signAssertion.mockResolvedValueOnce(signature);
			await expect(f.client.activate()).rejects.toThrow("signature");
			expect(f.sent).toHaveLength(0);
			expect(Connection.prototype.getMinimumBalanceForRentExemption).not.toHaveBeenCalled();
		},
	);
});

describe("native ES256 wallet client", () => {
	it("requests activation proof before creating a missing wallet and journals tag 9", async () => {
		const journal = vi.fn(async (_intent: PasskeyWalletTransactionIntent) => {});
		const f = await fixture(false, journal, undefined, PasskeyWalletAlgorithm.Es256);
		let nativeClientJSON: Uint8Array | undefined;
		f.requestAssertion.mockImplementationOnce(async (input) => {
			expect(f.sent).toHaveLength(0);
			const assertion = await nativeAssertion(input);
			const fields = JSON.parse(new TextDecoder().decode(assertion.clientDataJSON));
			nativeClientJSON = new TextEncoder().encode(
				JSON.stringify({
					type: fields.type,
					challenge: fields.challenge,
					origin: fields.origin,
					crossOrigin: false,
					other_keys_can_be_added_here:
						"do not compare clientDataJSON against a template. See https://goo.gl/yabPex",
				}),
			);
			return {
				...assertion,
				clientDataJSON: nativeClientJSON,
				signature: Uint8Array.of(48, 6, 2, 1, 1, 2, 1, 1),
			};
		});
		const signature = await f.client.activate();
		expect(signature).toEqual(expect.any(String));
		expect(f.requestAssertion).toHaveBeenCalledTimes(1);
		expect(decodePasskeyWalletState(f.state)).toMatchObject({ activated: true, nonce: 1n });
		const proofPayload = f.payloads.at(-1)!;
		expect(proofPayload.slice(155, -64)).toEqual(nativeClientJSON);
		expect(new DataView(proofPayload.buffer).getUint16(16, true)).toBe(96);
		expect(proofPayload.slice(18, 114)).toEqual(
			await encodePasskeyWalletActivationAction({
				domain: f.options.domain,
				rpIdHash: f.rpIdHash,
				origins: [f.options.origin],
				originMode: 1,
				algorithm: PasskeyWalletAlgorithm.Es256,
				publicKey: f.options.publicKey,
				genesisHash: new PublicKey(GENESIS).toBytes(),
				ceremonyContext: proofPayload.slice(82, 114),
			}),
		);
		const tx = f.sent
			.map(instructions)
			.find((list) => list.some((ix) => ix.programId.equals(f.program) && ix.data[0] === 137))!;
		expect(tx).toHaveLength(2);
		expect(tx[0]!.programId.toBytes()).toEqual(PASSKEY_WALLET_SECP256R1_PROGRAM);
		expect(tx[1]!.keys.at(-1)!.pubkey.toBytes()).toEqual(PASSKEY_WALLET_INSTRUCTIONS_SYSVAR);
		expect(journal).toHaveBeenCalledTimes(1);
		expect(journal.mock.calls[0]![0]).toMatchObject({ kind: "activate", signature });
	});

	it("activates an existing wallet at its current nonce and returns without prompting once active", async () => {
		const f = await fixture(true, undefined, undefined, PasskeyWalletAlgorithm.Es256);
		f.state[13] = 0;
		new DataView(f.state.buffer).setBigUint64(16, 7n, true);
		await f.client.activate();
		expect(decodePasskeyWalletState(f.state)).toMatchObject({ activated: true, nonce: 8n });
		const count = f.sent.length;
		expect(await f.client.activate()).toBeUndefined();
		expect(f.sent).toHaveLength(count);
		expect(f.requestAssertion).toHaveBeenCalledTimes(1);
	});

	it("does not initialize when the native activation proof is malformed", async () => {
		const f = await fixture(false, undefined, undefined, PasskeyWalletAlgorithm.Es256);
		f.requestAssertion.mockImplementationOnce(async (input) => ({
			...(await nativeAssertion(input)),
			signature: new Uint8Array(64),
		}));
		await expect(f.client.activate()).rejects.toThrow();
		expect(f.sent).toHaveLength(0);
		const rejectedChallenge = f.requestAssertion.mock.calls[0]![0].challenge;
		await f.client.activate();
		expect(f.requestAssertion.mock.calls[1]![0].challenge).not.toEqual(rejectedChallenge);
	});

	it("uses the stored list mode when recovering a single-member origin list wallet", async () => {
		const f = await fixture();
		f.state[13] = 0;
		await f.client.activate();
		const payload = f.payloads.at(-1)!;
		expect(payload.slice(18, 114)).toEqual(
			await encodePasskeyWalletActivationAction({
				domain: f.options.domain,
				rpIdHash: f.rpIdHash,
				origins: [f.options.origin],
				originMode: 1,
				algorithm: PasskeyWalletAlgorithm.MlDsa44,
				publicKey: f.options.publicKey,
				genesisHash: new PublicKey(GENESIS).toBytes(),
				ceremonyContext: payload.slice(82, 114),
			}),
		);
		expect(decodePasskeyWalletState(f.state)).toMatchObject({ activated: true, originMode: 1 });
	});

	it("initializes tag 8 with the short native key payload", async () => {
		const f = await fixture(false, undefined, undefined, PasskeyWalletAlgorithm.Es256);
		await f.client.initialize();
		expect(f.payloads[0]!.length).toBe(99 + f.options.origin.length);
		expect(
			f.sent
				.flatMap(instructions)
				.filter((ix) => ix.programId.equals(f.program))
				.some((ix) => ix.data[0] === 136),
		).toBe(true);
		expect(f.requestAssertion).not.toHaveBeenCalled();
		expect(f.signAssertion).not.toHaveBeenCalled();
	});

	it("submits v1 resource config with exact precompile immediately before root for owner transfer and batch execution", async () => {
		const f = await fixture(true, undefined, undefined, PasskeyWalletAlgorithm.Es256);
		await f.client.sendSol({ recipient: f.recipient, amount: "0.01" });
		await f.client.execute(ownerTransfer(f));
		const rootTransactions = f.sent
			.map(instructions)
			.filter((list) =>
				list.some((ix) => ix.programId.equals(f.program) && [2, 10].includes(ix.data[0]! & 0x7f)),
			);
		expect(rootTransactions).toHaveLength(2);
		for (const [index, list] of rootTransactions.entries()) {
			expect(list).toHaveLength(2);
			const verify = list[0]!;
			const root = list[1]!;
			expect(verify.programId.toBytes()).toEqual(PASSKEY_WALLET_SECP256R1_PROGRAM);
			expect(verify.keys).toHaveLength(0);
			expect(verify.data).toHaveLength(182);
			expect(verify.data.slice(16, 49)).toEqual(f.options.publicKey);
			expect(root.keys.at(-1)).toEqual({
				pubkey: new PublicKey(PASSKEY_WALLET_INSTRUCTIONS_SYSVAR),
				isSigner: false,
				isWritable: false,
			});
			const payload = f.payloads[index]!;
			const actionLength = new DataView(
				payload.buffer,
				payload.byteOffset,
				payload.byteLength,
			).getUint16(16, true);
			expect(verify.data.slice(49, 113)).toEqual(payload.slice(-64));
			expect(verify.data.slice(113, 150)).toEqual(
				payload.slice(20 + actionLength, 57 + actionLength),
			);
		}
		expect(f.requestAssertion).toHaveBeenCalledTimes(2);
		expect(f.requestAssertion.mock.calls[0]![0].algorithm).toBe(PasskeyWalletAlgorithm.Es256);
		expect(f.signAssertion).not.toHaveBeenCalled();
	});

	it("rejects a software signer and never confuses the stored ES256 key with a prepared ML-DSA hash", async () => {
		const f = await fixture(true, undefined, undefined, PasskeyWalletAlgorithm.Es256);
		const { requestAssertion: _native, ...options } = f.options;
		await expect(
			createPasskeyWalletClient({ ...options, signAssertion: f.signAssertion }),
		).rejects.toThrow("native requestAssertion");
		f.state[385] = f.state[385]! ^ 1;
		await expect(f.client.sendSol({ recipient: f.recipient, amount: "0.01" })).rejects.toThrow(
			"configured key",
		);
		expect(f.requestAssertion).not.toHaveBeenCalled();
		f.state[385] = f.state[385]! ^ 1;
		f.state[12] = 0;
		await expect(f.client.sendSol({ recipient: f.recipient, amount: "0.01" })).rejects.toThrow(
			"configured key",
		);
		expect(f.requestAssertion).not.toHaveBeenCalled();
	});
});

type RequestAssertion = NonNullable<PasskeyWalletClientOptions["requestAssertion"]>;
function nativeOptions(
	f: Awaited<ReturnType<typeof fixture>>,
	requestAssertion: RequestAssertion,
): PasskeyWalletClientOptions {
	const { signAssertion: _signAssertion, ...options } = f.options;
	return { ...options, requestAssertion };
}
async function nativeAssertion(
	input: Parameters<RequestAssertion>[0],
): Promise<PasskeyWalletAssertion> {
	const authenticatorData = new Uint8Array(37);
	authenticatorData.set(await sha256(new TextEncoder().encode(input.rpId)));
	// Preserve native backup flags and the signature counter rather than synthesizing them.
	authenticatorData[32] = 0x1d;
	new DataView(authenticatorData.buffer).setUint32(33, 123, false);
	return {
		authenticatorData,
		clientDataJSON: new TextEncoder().encode(
			`{ "origin": "${input.origin}", "crossOrigin": false,\n "challenge": "${base64url(input.challenge)}", "type": "webauthn.get" }`,
		),
		signature: new Uint8Array(2420).fill(9),
	};
}
function proofAssertion(payload: Uint8Array): PasskeyWalletAssertion {
	const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
	const authStart = 20 + view.getUint16(16, true);
	const clientStart = authStart + 39;
	const clientLength = view.getUint16(authStart + 37, true);
	return {
		authenticatorData: payload.slice(authStart, authStart + 37),
		clientDataJSON: payload.slice(clientStart, clientStart + clientLength),
		signature: payload.slice(clientStart + clientLength),
	};
}

describe("native ML-DSA assertion transport", () => {
	it("requires exactly one callable assertion option before sponsorship or RPC requests", async () => {
		const f = await fixture();
		const fetch = vi.fn<typeof globalThis.fetch>();
		const { signAssertion: _signAssertion, payer: _payer, ...base } = f.options;
		const options = {
			...base,
			sponsorship: {
				network: "localnet",
				url: "http://localhost:8080",
				authenticationKey: "server-key",
				fetch,
			},
		};
		for (const callbacks of [
			{},
			{ signAssertion: f.signAssertion, requestAssertion: nativeAssertion },
			{ signAssertion: null },
			{ requestAssertion: 42 },
		]) {
			await expect(
				createPasskeyWalletClient({
					...options,
					...callbacks,
				} as unknown as PasskeyWalletClientOptions),
			).rejects.toThrow("exactly one signAssertion or requestAssertion callback");
		}
		expect(fetch).not.toHaveBeenCalled();
		expect(f.genesis).not.toHaveBeenCalled();
	});
	it("preserves original authenticator fields and JSON bytes with a complete execute challenge", async () => {
		const f = await fixture();
		const request = vi.fn<RequestAssertion>(nativeAssertion);
		const client = await createPasskeyWalletClient(nativeOptions(f, request));
		const controller = new AbortController();
		await client.sendSol({
			recipient: f.recipient,
			amount: "0.000000123",
			signal: controller.signal,
		});
		expect(request).toHaveBeenCalledOnce();
		const assertion = await request.mock.results[0]!.value;
		const payload = f.payloads[0]!;
		const wire = proofAssertion(payload);
		expect(wire).toEqual(assertion);
		expect(wire.authenticatorData[32]).toBe(0x1d);
		expect(new DataView(wire.authenticatorData.buffer).getUint32(33, false)).toBe(123);
		expect(new TextDecoder().decode(wire.clientDataJSON)).toContain("\n");
		expect(await encodePasskeyWalletAssertionMessage(wire)).toEqual(
			await encodePasskeyWalletAssertionMessage(assertion),
		);
		const actionLength = new DataView(payload.buffer).getUint16(16, true);
		const challenge = await createPasskeyWalletChallenge({
			programAddress: f.program.toBytes(),
			walletAddress: f.wallet.publicKey.toBytes(),
			domain: f.options.domain,
			nonce: 1n,
			expiry: 1800000300n,
			kind: 2,
			action: payload.slice(18, 18 + actionLength),
		});
		expect(request.mock.calls[0]![0]).toEqual({
			challenge,
			rpId: "localhost",
			origin: f.options.origin,
			signal: controller.signal,
		});
		expect(f.signAssertion).not.toHaveBeenCalled();
	});
	it("copies native assertion storage before compiling the transaction", async () => {
		const f = await fixture();
		let original!: PasskeyWalletAssertion;
		let snapshot!: PasskeyWalletAssertion;
		const request = vi.fn<RequestAssertion>(async (input) => {
			original = await nativeAssertion(input);
			snapshot = {
				authenticatorData: original.authenticatorData.slice(),
				clientDataJSON: original.clientDataJSON.slice(),
				signature: original.signature.slice(),
			};
			return original;
		});
		const client = await createPasskeyWalletClient(nativeOptions(f, request));
		const compile = TransactionMessage.prototype.compileToV1Message;
		vi.spyOn(TransactionMessage.prototype, "compileToV1Message").mockImplementation(
			function (this: TransactionMessage, config) {
				original.authenticatorData.fill(0);
				original.clientDataJSON.fill(0);
				original.signature.fill(0);
				return compile.call(this, config);
			},
		);
		await client.sendSol({ recipient: f.recipient, amount: "1" });
		expect(proofAssertion(f.payloads[0]!)).toEqual(snapshot);
	});
	it.each([
		"signature64",
		"signature2419",
		"signature2421",
		"authenticatorLength",
		"rp",
		"up",
		"uv",
		"challenge",
		"origin",
	] as const)("rejects native %s mismatch before signing or broadcast", async (mode) => {
		const f = await fixture();
		const request = vi.fn<RequestAssertion>(async (input) => {
			const assertion = { ...(await nativeAssertion(input)) };
			if (mode.startsWith("signature")) assertion.signature = new Uint8Array(Number(mode.slice(9)));
			if (mode === "authenticatorLength") assertion.authenticatorData = new Uint8Array(38);
			if (mode === "rp") assertion.authenticatorData[0] = assertion.authenticatorData[0]! ^ 1;
			if (mode === "up") assertion.authenticatorData[32] = 4;
			if (mode === "uv") assertion.authenticatorData[32] = 1;
			if (mode === "challenge" || mode === "origin") {
				const json = JSON.parse(new TextDecoder().decode(assertion.clientDataJSON));
				json[mode] =
					mode === "challenge" ? base64url(new Uint8Array(32)) : "http://other.localhost:3000";
				assertion.clientDataJSON = new TextEncoder().encode(JSON.stringify(json));
			}
			return assertion;
		});
		const client = await createPasskeyWalletClient(nativeOptions(f, request));
		const rent = vi.spyOn(Connection.prototype, "getMinimumBalanceForRentExemption");
		await expect(client.sendSol({ recipient: f.recipient, amount: "1" })).rejects.toThrow();
		expect(rent).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});
	it("rejects wrong configured key length and state key digest before assertion requests", async () => {
		const f = await fixture();
		const request = vi.fn<RequestAssertion>(nativeAssertion);
		const options = nativeOptions(f, request);
		await expect(
			createPasskeyWalletClient({ ...options, publicKey: new Uint8Array(33) }),
		).rejects.toThrow("1312");
		expect(f.genesis).not.toHaveBeenCalled();
		const client = await createPasskeyWalletClient({
			...options,
			publicKey: new Uint8Array(1312).fill(6),
		});
		await expect(client.sendSol({ recipient: f.recipient, amount: "1" })).rejects.toThrow(
			"configured key",
		);
		expect(request).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});
	it("snapshots native configuration and callbacks before the factory's first await", async () => {
		const f = await fixture();
		const request = vi.fn<RequestAssertion>(nativeAssertion);
		const options = nativeOptions(f, request);
		const pending = createPasskeyWalletClient(options);
		options.origin = "http://other.localhost:3000";
		options.rpId = "other.localhost";
		options.rpcUrl = "invalid";
		options.programAddress = f.recipient;
		options.genesisHash = "other-chain";
		options.domain.fill(6);
		options.publicKey.fill(6);
		options.requestAssertion = async () => {
			throw new Error("Replaced callback");
		};
		const client = await pending;
		await client.sendSol({ recipient: f.recipient, amount: "1" });
		expect(request).toHaveBeenCalledOnce();
		expect(request.mock.calls[0]![0]).toMatchObject({
			rpId: "localhost",
			origin: "http://localhost:3000",
		});
		expect(client.programAddress).toBe(f.program.toBase58());
	});
	it("retains committed initialization without requesting proof of key possession", async () => {
		const f = await fixture(false);
		const request = vi.fn<RequestAssertion>(nativeAssertion);
		const client = await createPasskeyWalletClient(nativeOptions(f, request));
		await client.initialize();
		expect(request).not.toHaveBeenCalled();
		expect(f.payloads[0]).toEqual(
			encodePasskeyWalletMultiOriginInitialization({
				domain: f.options.domain,
				rpIdHash: f.rpIdHash,
				origins: [f.options.origin],
				publicKey: f.options.publicKey,
			}),
		);
	});
	it("does not broadcast when native assertion request rejects or cancellation arrives", async () => {
		const f = await fixture();
		const controller = new AbortController();
		const request = vi
			.fn<RequestAssertion>()
			.mockRejectedValueOnce(new Error("Credential unavailable"));
		const client = await createPasskeyWalletClient(nativeOptions(f, request));
		await expect(client.sendSol({ recipient: f.recipient, amount: "1" })).rejects.toThrow(
			"Credential unavailable",
		);
		request.mockImplementationOnce(async (input) => {
			const assertion = await nativeAssertion(input);
			controller.abort();
			return assertion;
		});
		await expect(
			client.sendSol({ recipient: f.recipient, amount: "1", signal: controller.signal }),
		).rejects.toMatchObject({
			name: "AbortError",
		});
		await expect(
			client.sendSol({ recipient: f.recipient, amount: "1", signal: controller.signal }),
		).rejects.toMatchObject({
			name: "AbortError",
		});
		expect(request).toHaveBeenCalledTimes(2);
		expect(f.send).not.toHaveBeenCalled();
	});
});

describe("immutable origin allowlist transport", () => {
	it("initializes the list format and permits native assertions from its selected second origin", async () => {
		const f = await fixture(false);
		const request = vi.fn<RequestAssertion>(nativeAssertion);
		const allowedOrigins = [f.options.origin, "https://shop.localhost:3000"];
		const options = { ...nativeOptions(f, request), origin: allowedOrigins[1]!, allowedOrigins };
		const pending = createPasskeyWalletClient(options);
		allowedOrigins[1] = "https://changed.localhost:3000";
		const client = await pending;
		await client.initialize();
		const origins = [f.options.origin, options.origin];
		expect(f.payloads[0]).toEqual(
			encodePasskeyWalletMultiOriginInitialization({
				domain: f.options.domain,
				rpIdHash: f.rpIdHash,
				origins,
				publicKey: f.options.publicKey,
			}),
		);
		const init = f.sent
			.flatMap(instructions)
			.find((ix) => ix.programId.equals(f.program) && ix.data[0] === 135)!;
		expect(init.data.slice(1)).toEqual(f.payloads[0]!);
		expect(init.keys[0]!.isSigner).toBe(true);
		await client.activate();
		await client.sendSol({ recipient: f.recipient, amount: "1" });
		expect(request.mock.calls[0]![0].origin).toBe(options.origin);
		expect(decodePasskeyWalletState(f.state).origins).toEqual(origins);
	});
	it("rejects absent selected origins before network and rejects reordered or substituted onchain allowlists", async () => {
		const f = await fixture();
		const request = vi.fn<RequestAssertion>(nativeAssertion);
		const options = nativeOptions(f, request);
		await expect(
			createPasskeyWalletClient({ ...options, allowedOrigins: ["http://other.localhost:3000"] }),
		).rejects.toThrow("allowedOrigins");
		expect(f.genesis).not.toHaveBeenCalled();
		const origins = [f.options.origin, "https://shop.localhost:3000"];
		f.state[11] = 1;
		const blob = new TextEncoder().encode(origins.join("\n"));
		new DataView(f.state.buffer).setUint16(88, blob.length, true);
		f.state.fill(0, 90, 282);
		f.state.set(blob, 90);
		for (const allowedOrigins of [
			[origins[1]!, origins[0]!],
			[origins[0]!, "https://other.localhost:3000"],
		]) {
			const client = await createPasskeyWalletClient({ ...options, allowedOrigins });
			await expect(client.sendSol({ recipient: f.recipient, amount: "1" })).rejects.toThrow(
				"policy",
			);
		}
		expect(request).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});
});

async function signSponsored(transaction: Uint8Array, payer: Keypair) {
	const signed = VersionedTransaction.deserialize(transaction);
	await signed.sign([payer]);
	return signed.serialize();
}

describe("remote rent and fee sponsorship", () => {
	it("requires exactly one payer or sponsor at runtime", async () => {
		const f = await fixture();
		const { payer, ...rest } = f.options;
		await expect(createPasskeyWalletClient(rest as PasskeyWalletClientOptions)).rejects.toThrow(
			"exactly one",
		);
		await expect(
			createPasskeyWalletClient({
				...rest,
				payer,
				sponsor: {
					address: f.payer.publicKey.toBase58(),
					signTransaction: signSponsored,
				},
			} as unknown as PasskeyWalletClientOptions),
		).rejects.toThrow("exactly one");
	});
	it("creates a direct authenticated sponsorship transport only when configured", async () => {
		const f = await fixture();
		const { payer: _payer, sponsor: _sponsor, sponsorship: _sponsorship, ...base } = f.options;
		const fetch = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
			async (_url, init) => {
				expect(new Headers(init?.headers).get("x-api-key")).toBe("server-authentication-key");
				const request = JSON.parse(String(init?.body));
				if (request.method === "getPayerSigner")
					return Response.json({
						jsonrpc: "2.0",
						id: request.id,
						result: {
							signer_address: f.payer.publicKey.toBase58(),
							payment_address: f.payer.publicKey.toBase58(),
						},
					});
				expect(request.method).toBe("signTransaction");
				expect(request.params.signer_key).toBe(f.payer.publicKey.toBase58());
				const partial = Uint8Array.from(atob(request.params.transaction), (char) =>
					char.charCodeAt(0),
				);
				const signed = await signSponsored(partial, f.payer);
				return Response.json({
					jsonrpc: "2.0",
					id: request.id,
					result: {
						signer_pubkey: f.payer.publicKey.toBase58(),
						signed_transaction: btoa(String.fromCharCode(...signed)),
					},
				});
			},
		);
		const client = await createPasskeyWalletClient({
			...base,
			sponsorship: {
				network: "localnet",
				url: "http://localhost:8080",
				authenticationKey: "server-authentication-key",
				fetch,
			},
		});
		await client.sendSol({
			recipient: f.recipient,
			amount: "0.000000100",
		});
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(f.send).toHaveBeenCalledOnce();
	});
	it("rejects sponsorship combined with either local payer or an advanced sponsor", async () => {
		const f = await fixture();
		const sponsorship = {
			network: "localnet" as const,
			url: "http://localhost:8080",
			authenticationKey: "server-key",
		};
		await expect(
			createPasskeyWalletClient({
				...f.options,
				sponsorship,
			} as unknown as PasskeyWalletClientOptions),
		).rejects.toThrow("exactly one");
		const { payer: _payer, sponsor: _sponsor, ...base } = f.options;
		await expect(
			createPasskeyWalletClient({
				...base,
				sponsorship,
				sponsor: {
					address: f.payer.publicKey.toBase58(),
					signTransaction: async (wire: Uint8Array) => wire,
				},
			} as unknown as PasskeyWalletClientOptions),
		).rejects.toThrow("exactly one");
	});
	it("initializes and executes owner actions using remote rent and fees", async () => {
		const journal = vi.fn(async (_intent: PasskeyWalletTransactionIntent) => undefined);
		const f = await fixture(false, journal, signSponsored);
		await f.client.initialize();
		await f.client.activate();
		await f.client.sendSol({
			recipient: f.recipient,
			amount: "0.000000100",
		});
		await f.client.sendSol({ recipient: f.recipient, amount: "0.000000100" });
		await f.client.execute(ownerTransfer(f));
		expect(f.sponsorSign).toHaveBeenCalledTimes(f.sent.length);
		expect(journal.mock.calls.map(([intent]) => intent.kind)).toEqual([
			"activate",
			"transfer",
			"transfer",
			"execute",
		]);
		for (const tx of f.sent) {
			expect(tx.message.staticAccountKeys[0]!.equals(f.payer.publicKey)).toBe(true);
			for (const [index, signature] of tx.signatures.entries())
				expect(
					await tx.message.staticAccountKeys[index]!.verifySignature(
						signature,
						tx.message.serialize(),
					),
				).toBe(true);
		}
		const createAccounts = f.sent
			.flatMap(instructions)
			.filter((ix) => ix.programId.equals(SystemProgram.programId));
		expect(createAccounts).toHaveLength(1);
		for (const ix of createAccounts)
			expect(SystemInstruction.decodeCreateAccount(ix).fromPubkey.equals(f.payer.publicKey)).toBe(
				true,
			);
		for (const [wire] of f.sponsorSign.mock.calls) {
			const partial = VersionedTransaction.deserialize(wire);
			expect(partial.signatures[0]!.every((byte) => byte === 0)).toBe(true);
			for (let index = 1; index < partial.signatures.length; index++)
				expect(
					await partial.message.staticAccountKeys[index]!.verifySignature(
						partial.signatures[index]!,
						partial.message.serialize(),
					),
				).toBe(true);
		}
	});
	it.each([
		"message",
		"resource config",
		"version 0",
		"zero",
		"invalid",
		"count",
		"trailing",
		"unexpected signer",
		"reject",
	] as const)(
		"rejects %s before simulation, journal or broadcast and permits a safe retry",
		async (mode) => {
			let malicious = true;
			const journal = vi.fn(async (_intent: PasskeyWalletTransactionIntent) => undefined);
			const f = await fixture(true, journal, async (wire, payer) => {
				if (!malicious) return signSponsored(wire, payer);
				if (mode === "reject") throw new Error("Sponsor refused");
				if (mode === "count") return Uint8Array.from([wire[0]! + 1, ...wire.slice(1)]);
				if (mode === "trailing") return Uint8Array.from([...wire, 0]);
				const tx = VersionedTransaction.deserialize(await signSponsored(wire, payer));
				if (mode === "message")
					tx.message.recentBlockhash =
						"11111111111111111111111111111112" as typeof tx.message.recentBlockhash;
				if (mode === "resource config" && tx.message.version === 1)
					tx.message.transactionConfig!.computeUnitLimit = 1_399_999;
				if (mode === "version 0")
					return new VersionedTransaction(
						new TransactionMessage({
							payerKey: payer.publicKey,
							recentBlockhash: tx.message.recentBlockhash,
							instructions: instructions(tx),
						}).compileToV0Message(),
					).serialize();
				if (mode === "zero") tx.signatures[0]!.fill(0);
				if (mode === "invalid") tx.signatures[0]![0] = tx.signatures[0]![0]! ^ 1;
				if (mode === "unexpected signer") {
					const wrong = await Keypair.generate();
					tx.message.staticAccountKeys[0] = wrong.publicKey;
					await tx.sign([wrong]);
					tx.message.staticAccountKeys[0] = payer.publicKey;
				}
				return tx.serialize();
			});
			const action = { recipient: f.recipient, amount: "0.000000100" };
			await expect(f.client.sendSol(action)).rejects.toThrow();
			expect(f.simulate).not.toHaveBeenCalled();
			expect(journal).not.toHaveBeenCalled();
			expect(f.send).not.toHaveBeenCalled();
			malicious = false;
			await f.client.sendSol(action);
			expect(f.send).toHaveBeenCalledOnce();
		},
	);
	it("finishes remote signing and simulation before journaling, then broadcasts once", async () => {
		const order: string[] = [];
		const f = await fixture(
			true,
			async () => {
				order.push("journal");
			},
			async (wire, payer) => {
				order.push("sponsor");
				return signSponsored(wire, payer);
			},
		);
		f.simulate.mockImplementation(async () => {
			order.push("simulate");
			return { context: { slot: 100n }, value: { err: null, logs: [] } } as never;
		});
		const send = f.send.getMockImplementation()!;
		f.send.mockImplementation(async (...args) => {
			order.push("broadcast");
			return send(...args);
		});
		await f.client.sendSol({
			recipient: f.recipient,
			amount: "0.000000100",
		});
		expect(order).toEqual(["sponsor", "simulate", "journal", "broadcast"]);
		expect(f.send).toHaveBeenCalledOnce();
	});
	it("discards a sponsor result after cancellation before any simulation or broadcast", async () => {
		const controller = new AbortController();
		const f = await fixture(true, undefined, async (wire, payer) => {
			const signed = await signSponsored(wire, payer);
			controller.abort();
			return signed;
		});
		await expect(
			f.client.sendSol({
				recipient: f.recipient,
				amount: "0.000000100",
				signal: controller.signal,
			}),
		).rejects.toMatchObject({ name: "AbortError" });
		expect(f.sponsorSign.mock.calls[0]![1]).toBe(controller.signal);
		expect(f.simulate).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});
	it("prevents a sponsored action broadcast when its journal rejects", async () => {
		const f = await fixture(
			true,
			async () => {
				throw new Error("Journal unavailable");
			},
			signSponsored,
		);
		await expect(
			f.client.sendSol({
				recipient: f.recipient,
				amount: "0.000000100",
			}),
		).rejects.toThrow("Journal unavailable");
		expect(f.sponsorSign).toHaveBeenCalledOnce();
		expect(f.simulate).toHaveBeenCalledOnce();
		expect(f.send).not.toHaveBeenCalled();
	});
	it("retains the unknown-outcome lock after a sponsored broadcast loses its response", async () => {
		const f = await fixture(true, undefined, signSponsored);
		const action = { recipient: f.recipient, amount: "0.000000100" };
		f.send.mockRejectedValueOnce(new Error("Lost response"));
		await expect(f.client.sendSol(action)).rejects.toMatchObject({ outcome: "unknown" });
		await expect(f.client.sendSol(action)).rejects.toMatchObject({ outcome: "unknown" });
		expect(f.sponsorSign).toHaveBeenCalledOnce();
		expect(f.send).toHaveBeenCalledOnce();
	});
	it("waits for confirmed success after a merely processed error", async () => {
		const f = await fixture(true, undefined, signSponsored);
		f.statuses.mockResolvedValueOnce({
			context: { slot: 100n },
			value: [
				{
					slot: 100n,
					err: { InstructionError: [0, "Custom"] },
					confirmationStatus: "processed",
				},
			],
		} as never);
		const signature = await f.client.sendSol({
			recipient: f.recipient,
			amount: "0.000000100",
		});
		expect(signature).toBe(base58(f.sent[0]!.signatures[0]!));
		expect(f.statuses).toHaveBeenCalledTimes(2);
		expect(f.send).toHaveBeenCalledOnce();
	});
	it("keeps a processed error unresolved at confirmation timeout and blocks another action", async () => {
		const f = await fixture(true, undefined, signSponsored);
		f.statuses.mockResolvedValue({
			context: { slot: 100n },
			value: [
				{
					slot: 100n,
					err: { InstructionError: [0, "Custom"] },
					confirmationStatus: "processed",
				},
			],
		} as never);
		vi.spyOn(Date, "now").mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValue(61_000);
		const action = { recipient: f.recipient, amount: "0.000000100" };
		await expect(f.client.sendSol(action)).rejects.toMatchObject({ outcome: "unknown" });
		await expect(f.client.sendSol(action)).rejects.toMatchObject({ outcome: "unknown" });
		expect(f.send).toHaveBeenCalledOnce();
		expect(f.sponsorSign).toHaveBeenCalledOnce();
	});
});

function mockBlockHeight(height: number) {
	return vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
		const request = JSON.parse(String(init?.body));
		expect(request.method).toBe("getBlockHeight");
		// The installed RPC transformer omits the default finalized commitment.
		expect(request.params[0].commitment ?? "finalized").toBe("finalized");
		expect(request.params[0].minContextSlot).toBe(0);
		return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: height }), {
			headers: { "Content-Type": "application/json" },
		});
	});
}

async function uncertainTransfer() {
	const journal = vi.fn(async (_intent: PasskeyWalletTransactionIntent) => undefined);
	const f = await fixture(true, journal);
	f.send.mockRejectedValueOnce(new Error("Lost broadcast response"));
	await expect(
		f.client.sendSol({
			recipient: f.recipient,
			amount: "0.000000100",
		}),
	).rejects.toMatchObject({ outcome: "unknown" });
	return { ...f, journal, intent: journal.mock.calls[0]![0] };
}

describe("durable action intent and explicit reconciliation", () => {
	it("guards initialization and tagged actions with isolated exact signed transaction metadata", async () => {
		const f = await fixture(false);
		const intents: Omit<PasskeyWalletTransactionIntent, "kind">[] = [];
		const journal = vi.fn(async (_intent: PasskeyWalletTransactionIntent) => {});
		const broadcast = vi.fn(async (_intent: PasskeyWalletTransactionIntent) => {});
		const beforeSend = vi.fn(async (intent: Omit<PasskeyWalletTransactionIntent, "kind">) => {
			expect(f.simulate).toHaveBeenCalledTimes(intents.length + 1);
			expect(f.send).toHaveBeenCalledTimes(intents.length);
			expect(Object.isFrozen(intent)).toBe(true);
			if (intents.length === 1) {
				expect(journal).toHaveBeenCalledOnce();
				expect(broadcast).toHaveBeenCalledOnce();
			}
			intents.push({ ...intent, transaction: intent.transaction.slice() });
			// The observer owns its copy, not the bytes submitted to the RPC.
			intent.transaction.fill(0);
		});
		const client = await createPasskeyWalletClient({
			...f.options,
			beforeTransactionSubmit: journal,
			beforeTransactionBroadcast: broadcast,
			beforeTransactionSend: beforeSend,
		});
		await client.activate();
		expect(beforeSend).toHaveBeenCalledTimes(2);
		expect(f.sent).toHaveLength(2);
		expect(
			f.sent
				.flatMap(instructions)
				.filter((ix) => ix.programId.equals(f.program))
				.map((ix) => ix.data[0]),
		).toEqual([0x87, 0x89]);
		for (const [index, intent] of intents.entries()) {
			expect(intent.transaction).toEqual(f.sent[index]!.serialize());
			expect(intent.signature).toBe(base58(f.sent[index]!.signatures[0]!));
			expect(intent.lastValidBlockHeight).toBe(1000n);
			expect(intent.requiredCommitment).toBe("confirmed");
		}
	});
	it("prevents initialization broadcast when custody changes during simulation", async () => {
		const f = await fixture(false);
		let host = "http://localhost:3000";
		f.simulate.mockImplementationOnce(async () => {
			host = "http://changed.example";
			return { context: { slot: 100n }, value: { err: null, logs: [] } } as never;
		});
		const beforeSend = vi.fn(async (_intent: Omit<PasskeyWalletTransactionIntent, "kind">) => {
			if (host !== f.options.origin) throw new Error("Root custody changed");
		});
		const client = await createPasskeyWalletClient({
			...f.options,
			beforeTransactionSend: beforeSend,
		});
		await expect(client.initialize()).rejects.toThrow("Root custody changed");
		expect(beforeSend).toHaveBeenCalledOnce();
		expect(f.simulate).toHaveBeenCalledOnce();
		expect(f.send).not.toHaveBeenCalled();
		expect(f.signAssertion).not.toHaveBeenCalled();
	});
	it("checks custody after the existing tagged action hooks before broadcasting", async () => {
		const f = await fixture(true);
		const order: string[] = [];
		let host = f.options.origin;
		const client = await createPasskeyWalletClient({
			...f.options,
			beforeTransactionSubmit: async () => {
				order.push("persist");
			},
			beforeTransactionBroadcast: async () => {
				await Promise.resolve();
				order.push("existing broadcast");
				host = "http://changed.example";
			},
			beforeTransactionSend: async () => {
				order.push("final send");
				if (host !== f.options.origin) throw new Error("Root custody changed after journaling");
			},
		});
		await expect(client.sendSol({ recipient: f.recipient, amount: "0.000000100" })).rejects.toThrow(
			"Root custody changed after journaling",
		);
		expect(order).toEqual(["persist", "existing broadcast", "final send"]);
		expect(f.simulate).toHaveBeenCalledOnce();
		expect(f.send).not.toHaveBeenCalled();
		expect(decodePasskeyWalletState(f.state).nonce).toBe(1n);
	});
	it("journals only signed action transactions with exact signatures and blockhash expiry", async () => {
		const journal = vi.fn(async (_intent: PasskeyWalletTransactionIntent) => undefined);
		const f = await fixture(false, journal);
		await f.client.initialize();
		expect(journal).not.toHaveBeenCalled();
		await f.client.activate();
		await f.client.sendSol({
			recipient: f.recipient,
			amount: "0.000000100",
		});
		await f.client.sendSol({ recipient: f.recipient, amount: "0.000000100" });
		await f.client.execute(ownerTransfer(f));
		expect(journal.mock.calls.map(([intent]) => intent.kind)).toEqual([
			"activate",
			"transfer",
			"transfer",
			"execute",
		]);
		const actions = f.sent.filter((tx) =>
			instructions(tx).some(
				(ix) => ix.programId.equals(f.program) && [2, 9, 10].includes(ix.data[0]! & 0x7f),
			),
		);
		expect(actions).toHaveLength(4);
		for (const [index, [intent]] of journal.mock.calls.entries()) {
			expect(intent.signature).toBe(base58(actions[index]!.signatures[0]!));
			expect(intent.lastValidBlockHeight).toBe(1000n);
			expect(intent.requiredCommitment).toBe("confirmed");
			expect(Object.isFrozen(intent)).toBe(true);
		}
	});
	it("waits for durable storage before broadcasting the signed action", async () => {
		let release!: () => void;
		let entered!: () => void;
		const stored = new Promise<void>((resolve) => {
			release = resolve;
		});
		const writing = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const f = await fixture(true, async () => {
			entered();
			await stored;
		});
		const pending = f.client.sendSol({
			recipient: f.recipient,
			amount: "0.000000100",
		});
		await writing;
		expect(f.simulate).toHaveBeenCalledOnce();
		expect(f.send).not.toHaveBeenCalled();
		release();
		await pending;
		expect(f.send).toHaveBeenCalledOnce();
	});
	it.each(["transfer", "execute"] as const)(
		"prevents owner %s broadcast if durable storage rejects",
		async (kind) => {
			const journal = vi.fn(async () => {
				throw new Error("Intent persistence failed");
			});
			const f = await fixture(true, journal);
			const pending =
				kind === "execute"
					? f.client.execute(ownerTransfer(f))
					: f.client.sendSol({ recipient: f.recipient, amount: "0.000000100" });
			await expect(pending).rejects.toThrow("Intent persistence failed");
			expect(journal).toHaveBeenCalledOnce();
			expect(f.send).not.toHaveBeenCalled();
			expect(decodePasskeyWalletState(f.state).nonce).toBe(1n);
		},
	);

	it("keeps a processed result pending and only clears the exact blocked signature at confirmation", async () => {
		const f = await uncertainTransfer();
		f.statuses.mockResolvedValueOnce({
			context: { slot: 100n },
			value: [{ slot: 100n, err: null, confirmationStatus: "processed" }],
		} as never);
		await expect(f.client.reconcileTransaction(f.intent)).resolves.toBe("pending");
		await expect(f.client.sendSol({ recipient: f.recipient, amount: "1" })).rejects.toThrow(
			"reconciliation",
		);
		await expect(
			f.client.reconcileTransaction({ ...f.intent, signature: base58(new Uint8Array(64).fill(9)) }),
		).resolves.toBe("confirmed");
		await expect(f.client.sendSol({ recipient: f.recipient, amount: "1" })).rejects.toThrow(
			"reconciliation",
		);
		await expect(f.client.reconcileTransaction(f.intent)).resolves.toBe("confirmed");
		expect(f.statuses).toHaveBeenCalledWith([f.intent.signature], {
			searchTransactionHistory: true,
		});
		await f.client.sendSol({
			recipient: f.recipient,
			amount: "0.000000100",
		});
		expect(f.send).toHaveBeenCalledTimes(2);
		expect(f.signAssertion).toHaveBeenCalledTimes(2);
	});
	it("requires subsequent wallet reads to include the reconciled transaction slot", async () => {
		const f = await uncertainTransfer();
		f.statuses.mockResolvedValueOnce({
			context: { slot: 260n },
			value: [{ slot: 250n, err: null, confirmationStatus: "confirmed" }],
		} as never);
		await expect(f.client.reconcileTransaction(f.intent)).resolves.toBe("confirmed");
		await f.client.initialize();
		expect(f.accounts).toHaveBeenLastCalledWith(f.wallet.publicKey, {
			commitment: "confirmed",
			minContextSlot: 250n,
		});
	});

	it("clears a confirmed failed signature but keeps a merely processed error pending", async () => {
		const f = await uncertainTransfer();
		f.statuses.mockResolvedValueOnce({
			context: { slot: 100n },
			value: [
				{
					slot: 100n,
					err: { InstructionError: [0, "InvalidArgument"] },
					confirmationStatus: "processed",
				},
			],
		} as never);
		await expect(f.client.reconcileTransaction(f.intent)).resolves.toBe("pending");
		await expect(f.client.sendSol({ recipient: f.recipient, amount: "1" })).rejects.toThrow(
			"reconciliation",
		);
		f.statuses.mockResolvedValueOnce({
			context: { slot: 100n },
			value: [
				{
					slot: 100n,
					err: { InstructionError: [0, "InvalidArgument"] },
					confirmationStatus: "confirmed",
				},
			],
		} as never);
		await expect(f.client.reconcileTransaction(f.intent)).resolves.toBe("failed");
		await f.client.sendSol({
			recipient: f.recipient,
			amount: "0.000000100",
		});
		expect(f.send).toHaveBeenCalledTimes(2);
	});
	it("keeps an absent transaction pending through its last valid finalized block height", async () => {
		const f = await uncertainTransfer();
		f.statuses.mockResolvedValue({ context: { slot: 100n }, value: [null] } as never);
		mockBlockHeight(1000);
		await expect(f.client.reconcileTransaction(f.intent)).resolves.toBe("pending");
		await expect(f.client.sendSol({ recipient: f.recipient, amount: "1" })).rejects.toThrow(
			"reconciliation",
		);
	});
	it("requires expired finalized height and a second history lookup before treating absence as failure", async () => {
		const f = await uncertainTransfer();
		f.statuses
			.mockResolvedValueOnce({ context: { slot: 100n }, value: [null] } as never)
			.mockResolvedValueOnce({ context: { slot: 100n }, value: [null] } as never);
		const height = mockBlockHeight(1001);
		await expect(f.client.reconcileTransaction(f.intent)).resolves.toBe("failed");
		expect(height).toHaveBeenCalledOnce();
		expect(f.statuses).toHaveBeenCalledTimes(2);
		await f.client.sendSol({
			recipient: f.recipient,
			amount: "0.000000100",
		});
		expect(f.send).toHaveBeenCalledTimes(2);
	});
	it("detects a transaction that confirms between the initial absent status and expiry observation", async () => {
		const f = await uncertainTransfer();
		f.statuses.mockResolvedValueOnce({ context: { slot: 100n }, value: [null] } as never);
		mockBlockHeight(1001);
		await expect(f.client.reconcileTransaction(f.intent)).resolves.toBe("confirmed");
		expect(f.statuses).toHaveBeenCalledTimes(2);
	});
	it("reconciles a persisted intent on a new client without signing or broadcasting", async () => {
		const f = await uncertainTransfer();
		const fresh = await createPasskeyWalletClient(f.options);
		await expect(fresh.reconcileTransaction(f.intent)).resolves.toBe("confirmed");
		expect(f.send).toHaveBeenCalledOnce();
		expect(f.journal).toHaveBeenCalledOnce();
		expect(f.signAssertion).toHaveBeenCalledOnce();
	});
	it("rejects substituted expiry metadata and malformed input without clearing the blocked action", async () => {
		const f = await uncertainTransfer();
		await expect(
			f.client.reconcileTransaction({ ...f.intent, lastValidBlockHeight: 0n }),
		).rejects.toThrow("does not match");
		await expect(
			f.client.reconcileTransaction({ ...f.intent, signature: "invalid" }),
		).rejects.toThrow("signature");
		await expect(
			f.client.reconcileTransaction({ ...f.intent, lastValidBlockHeight: -1n }),
		).rejects.toThrow("block height");
		await expect(f.client.sendSol({ recipient: f.recipient, amount: "1" })).rejects.toThrow(
			"reconciliation",
		);
		expect(f.statuses).not.toHaveBeenCalled();
	});
	it("leaves uncertainty intact after RPC failure or cancellation", async () => {
		const f = await uncertainTransfer();
		f.statuses.mockRejectedValueOnce(new Error("History unavailable"));
		await expect(f.client.reconcileTransaction(f.intent)).rejects.toThrow("History unavailable");
		const read = f.statuses.getMockImplementation()!;
		const controller = new AbortController();
		f.statuses.mockImplementationOnce(async (...args) => {
			const result = await read(...args);
			controller.abort();
			return result;
		});
		await expect(
			f.client.reconcileTransaction({ ...f.intent, signal: controller.signal }),
		).rejects.toMatchObject({ name: "AbortError" });
		await expect(f.client.sendSol({ recipient: f.recipient, amount: "1" })).rejects.toThrow(
			"reconciliation",
		);
	});
});

describe("owner mutation transport", () => {
	it.each([
		PasskeyWalletAlgorithm.MlDsa44,
		PasskeyWalletAlgorithm.Es256,
		PasskeyWalletAlgorithm.Falcon512,
	])("requires activation before any %s owner approval", async (algorithm) => {
		const f = await fixture(true, undefined, undefined, algorithm);
		f.state[13] = 0;
		await expect(f.client.execute(ownerTransfer(f))).rejects.toThrow(/activat/i);
		await expect(f.client.sendSol({ recipient: f.recipient, amount: "1" })).rejects.toThrow(
			/activat/i,
		);
		expect(f.signAssertion).not.toHaveBeenCalled();
		expect(f.requestAssertion).not.toHaveBeenCalled();
		expect(f.simulate).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});
	it.each(["transfer", "execute"] as const)(
		"blocks owner %s when activation changes during signing",
		async (kind) => {
			const f = await fixture();
			f.signAssertion.mockImplementationOnce(async () => {
				f.state[13] = 0;
				return new Uint8Array(2420).fill(8);
			});
			const pending =
				kind === "execute"
					? f.client.execute(ownerTransfer(f))
					: f.client.sendSol({ recipient: f.recipient, amount: "1" });
			await expect(pending).rejects.toThrow(/activat/i);
			expect(f.send).not.toHaveBeenCalled();
		},
	);

	it("shares the mutation lock across owner methods and snapshots the reviewed execution", async () => {
		const f = await fixture();
		let release!: () => void;
		let entered!: () => void;
		const paused = new Promise<void>((resolve) => {
			release = resolve;
		});
		const signing = new Promise<void>((resolve) => {
			entered = resolve;
		});
		f.signAssertion.mockImplementationOnce(async () => {
			entered();
			await paused;
			return new Uint8Array(2420).fill(8);
		});
		const action = ownerTransfer(f);
		const reviewed = action.instructions[0]!.data.slice();
		const pending = f.client.execute(action);
		await signing;
		const secondClient = await createPasskeyWalletClient(f.options);
		try {
			await expect(secondClient.execute(ownerTransfer(f))).rejects.toThrow("already in progress");
			await expect(
				f.client.sendSol({
					recipient: f.recipient,
					amount: "0.000000100",
				}),
			).rejects.toThrow("already in progress");
			action.instructions[0]!.data.fill(0);
			action.instructions[0]!.keys[1]!.pubkey = f.payer.publicKey;
		} finally {
			release();
		}
		await pending;
		const payload = f.payloads.at(-1)!;
		const actionLength = new DataView(payload.buffer).getUint16(16, true);
		expect(payload.slice(18 + actionLength - reviewed.length, 18 + actionLength)).toEqual(reviewed);
		expect(decodePasskeyWalletState(f.state).nonce).toBe(2n);
	});
	it.each(["transfer", "execute"] as const)(
		"blocks stale owner %s approvals when the nonce changes while signing",
		async (kind) => {
			const f = await fixture();
			f.signAssertion.mockImplementationOnce(async () => {
				new DataView(f.state.buffer).setBigUint64(16, 9n, true);
				return new Uint8Array(2420).fill(8);
			});
			const pending =
				kind === "execute"
					? f.client.execute(ownerTransfer(f))
					: f.client.sendSol({ recipient: f.recipient, amount: "1" });
			await expect(pending).rejects.toThrow("nonce changed");
			expect(f.send).not.toHaveBeenCalled();
		},
	);

	it("preserves uncertain owner outcomes across execution and transfer", async () => {
		const f = await fixture();
		const original = f.send.getMockImplementation()!;
		f.send.mockImplementation(async (wire, config) => {
			const tx = VersionedTransaction.deserialize(Uint8Array.from(wire));
			if (instructions(tx).some((ix) => ix.programId.equals(f.program) && ix.data[0] === 138))
				throw new Error("Lost execution submission");
			return original(wire, config);
		});
		await expect(f.client.execute(ownerTransfer(f))).rejects.toMatchObject({
			outcome: "unknown",
			signature: expect.any(String),
		});
		const count = f.send.mock.calls.length;
		await expect(f.client.sendSol({ recipient: f.recipient, amount: "1" })).rejects.toThrow(
			"reconciliation",
		);
		await expect(
			f.client.sendSol({
				recipient: f.recipient,
				amount: "0.000000001",
			}),
		).rejects.toThrow("reconciliation");
		expect(f.send).toHaveBeenCalledTimes(count);
		expect(f.signAssertion).toHaveBeenCalledOnce();
		expect(
			f.sent.flatMap(instructions).some((ix) => ix.programId.equals(f.program) && ix.data[0] === 6),
		).toBe(false);
	});
	it("retains an owner submission signature and blocks later mutations when confirmation is unknown", async () => {
		const f = await fixture();
		f.statuses.mockRejectedValueOnce(new Error("Lost confirmation"));
		await expect(
			f.client.sendSol({
				recipient: f.recipient,
				amount: "0.000000100",
			}),
		).rejects.toMatchObject({ outcome: "unknown", signature: expect.any(String) });
		await expect(f.client.sendSol({ recipient: f.recipient, amount: "1" })).rejects.toThrow(
			"reconciliation",
		);
		expect(f.send).toHaveBeenCalledOnce();
		expect(f.signAssertion).toHaveBeenCalledOnce();
	});
	it("blocks an owner submission on cancellation after simulation", async () => {
		const f = await fixture();
		const controller = new AbortController();
		f.simulate.mockImplementationOnce(async () => {
			controller.abort();
			return { context: { slot: 100n }, value: { err: null, logs: [] } } as never;
		});
		await expect(
			f.client.sendSol({
				recipient: f.recipient,
				amount: "0.000000100",
				signal: controller.signal,
			}),
		).rejects.toThrow(/cancel/i);
		expect(f.send).not.toHaveBeenCalled();
		expect(f.signAssertion).toHaveBeenCalledOnce();
	});
	it("reports a confirmed owner send when cancellation arrives after submission", async () => {
		const f = await fixture();
		const controller = new AbortController();
		const original = f.send.getMockImplementation()!;
		f.send.mockImplementationOnce(async (wire, config) => {
			const result = await original(wire, config);
			controller.abort();
			return result;
		});
		await expect(
			f.client.sendSol({
				recipient: f.recipient,
				amount: "0.000000100",
				signal: controller.signal,
			}),
		).rejects.toMatchObject({ outcome: "confirmed", signature: expect.any(String) });
		expect(decodePasskeyWalletState(f.state)).toMatchObject({
			nonce: 2n,
		});
		expect(f.send).toHaveBeenCalledOnce();
		expect(f.signAssertion).toHaveBeenCalledOnce();
	});
});

describe("confirmed wallet state discovery", () => {
	it("returns root state and chain context from one confirmed snapshot without signing", async () => {
		const f = await fixture();
		new DataView(f.state.buffer).setBigUint64(16, 7n, true);
		const snapshot = await f.client.getWalletState();
		expect(snapshot).toMatchObject({
			programAddress: f.program.toBase58(),
			walletStateAddress: f.wallet.publicKey.toBase58(),
			genesisHash: GENESIS,
			observedSlot: 100n,
			nonce: 7n,
			chainTime: 1800000000n,
			state: { nonce: 7n, originMode: 1, algorithm: PasskeyWalletAlgorithm.MlDsa44 },
		});
		expect(Object.isFrozen(snapshot)).toBe(true);
		expect(f.snapshots).toHaveBeenCalledWith([f.wallet.publicKey, SYSVAR_CLOCK_PUBKEY], {
			commitment: "confirmed",
			minContextSlot: 0n,
		});
		expect(f.signAssertion).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});
	it("requires initialization before returning a wallet snapshot", async () => {
		const f = await fixture(false);
		await expect(f.client.getWalletState()).rejects.toThrow("Initialize");
		expect(f.signAssertion).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});
	it.each(["transaction", "snapshot"] as const)(
		"retains the minimum slot from %s and rejects older wallet snapshots",
		async (source) => {
			const f = await fixture();
			if (source === "transaction") await f.client.requestAirdrop();
			else await f.client.getWalletState();
			await expect(f.client.getWalletState()).resolves.toMatchObject({ observedSlot: 100n });
			expect(f.snapshots).toHaveBeenLastCalledWith([f.wallet.publicKey, SYSVAR_CLOCK_PUBKEY], {
				commitment: "confirmed",
				minContextSlot: 100n,
			});
			const read = f.snapshots.getMockImplementation()!;
			f.snapshots.mockImplementationOnce(async (...args) => ({
				...(await read(...args)),
				context: { slot: 99n },
			}));
			await expect(f.client.getWalletState()).rejects.toThrow("invalid wallet snapshot");
			expect(f.signAssertion).not.toHaveBeenCalled();
		},
	);
	it.each([
		"number slot",
		"negative slot",
		"missing account",
		"extra account",
		"non-array accounts",
	] as const)("rejects malformed wallet snapshot with %s", async (mode) => {
		const f = await fixture();
		const read = f.snapshots.getMockImplementation()!;
		f.snapshots.mockImplementationOnce(async (...args) => {
			const snapshot = await read(...args);
			if (mode === "number slot") return { ...snapshot, context: { slot: 100 } } as never;
			if (mode === "negative slot") return { ...snapshot, context: { slot: -1n } } as never;
			if (mode === "missing account")
				return { ...snapshot, value: snapshot.value.slice(0, 1) } as never;
			if (mode === "extra account")
				return { ...snapshot, value: [...snapshot.value, null] } as never;
			return { ...snapshot, value: null } as never;
		});
		await expect(f.client.getWalletState()).rejects.toThrow("invalid wallet snapshot");
		expect(f.signAssertion).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});

	it("rejects missing or malformed Clock data and RPC failure", async () => {
		const f = await fixture();
		for (const clock of [
			null,
			{ owner: SYSVAR_OWNER, executable: false, data: new Uint8Array(39) },
			{ owner: SystemProgram.programId, executable: false, data: f.clock },
			{ owner: SYSVAR_OWNER, executable: true, data: f.clock },
		]) {
			f.snapshots.mockResolvedValueOnce({
				context: { slot: 100n },
				value: [{ owner: f.program, executable: false, data: f.state }, clock],
			} as never);
			await expect(f.client.getWalletState()).rejects.toThrow("Clock");
		}
		f.snapshots.mockRejectedValueOnce(new Error("RPC unavailable"));
		await expect(f.client.getWalletState()).rejects.toThrow("RPC unavailable");
		expect(f.signAssertion).not.toHaveBeenCalled();
	});

	it("rejects an exhausted nonce instead of reporting executable policy", async () => {
		const f = await fixture();
		new DataView(f.state.buffer).setBigUint64(16, (1n << 64n) - 1n, true);
		await expect(f.client.sendSol({ recipient: f.recipient, amount: "1" })).rejects.toThrow(
			"nonce is exhausted",
		);
	});
	it("retains configured genesis context without querying the endpoint", async () => {
		const f = await fixture();
		f.genesis.mockRejectedValue(new Error("Genesis RPC must not be called"));
		await expect(f.client.getWalletState()).resolves.toMatchObject({ genesisHash: GENESIS });
		expect(f.snapshots).toHaveBeenCalledOnce();
		expect(f.genesis).not.toHaveBeenCalled();
		expect(f.signAssertion).not.toHaveBeenCalled();
	});
	it("validates deployment, wallet owner and the configured root policy", async () => {
		const f = await fixture();
		f.accounts.mockResolvedValueOnce({ owner: SystemProgram.programId, executable: true } as never);
		await expect(f.client.getWalletState()).rejects.toThrow("upgradeable loader");
		expect(f.snapshots).not.toHaveBeenCalled();
		for (const offset of [9, 24, 56, 90, 20927]) {
			f.state[offset] = f.state[offset]! ^ 1;
			await expect(f.client.getWalletState()).rejects.toThrow(/policy|origin/);
			f.state[offset] = f.state[offset]! ^ 1;
		}
		f.snapshots.mockResolvedValueOnce({
			context: { slot: 100n },
			value: [
				{ owner: SystemProgram.programId, executable: false, data: f.state },
				{ owner: SYSVAR_OWNER, executable: false, data: f.clock },
			],
		} as never);
		await expect(f.client.getWalletState()).rejects.toThrow("owner");
	});
	it("honors cancellation before and after the account snapshot read", async () => {
		const f = await fixture();
		const before = new AbortController();
		before.abort();
		await expect(f.client.getWalletState(before.signal)).rejects.toThrow(/cancel/i);
		expect(f.snapshots).not.toHaveBeenCalled();
		const after = new AbortController();
		const read = f.snapshots.getMockImplementation()!;
		f.snapshots.mockImplementationOnce(async (...args) => {
			const result = await read(...args);
			after.abort();
			return result;
		});
		await expect(f.client.getWalletState(after.signal)).rejects.toThrow(/cancel/i);
		expect(f.signAssertion).not.toHaveBeenCalled();
	});
});

describe("passkey wallet browser RPC client", () => {
	it("reads, funds, initializes and sends without querying genesis", async () => {
		const f = await fixture();
		f.genesis.mockRejectedValue(new Error("Genesis RPC must not be called"));
		await f.client.getBalance();
		await f.client.requestAirdrop();
		await f.client.initialize();
		await f.client.sendSol({ recipient: f.recipient, amount: "1" });
		expect(f.balance).toHaveBeenCalledOnce();
		expect(f.airdrop).toHaveBeenCalledOnce();
		expect(f.send).toHaveBeenCalled();
		expect(f.signAssertion).toHaveBeenCalledOnce();
		expect(f.genesis).not.toHaveBeenCalled();
	});
	it("requires the executable upgradeable-loader program", async () => {
		const f = await fixture();
		f.accounts.mockResolvedValue({ owner: SystemProgram.programId, executable: true } as never);
		await expect(f.client.getBalance()).rejects.toThrow("upgradeable loader");
		expect(f.balance).not.toHaveBeenCalled();
	});
	it("validates policy, owner, bump and the pinned prepared public-key hash", async () => {
		const f = await fixture();
		await f.client.initialize();
		expect(f.send).not.toHaveBeenCalled();
		for (const offset of [9, 24, 56, 90, 20927]) {
			f.state[offset] = f.state[offset]! ^ 1;
			await expect(f.client.initialize()).rejects.toThrow(/policy|origin/);
			f.state[offset] = f.state[offset]! ^ 1;
		}
		f.accounts.mockImplementation(async (key) =>
			key.equals(f.program)
				? ({ owner: LOADER, executable: true } as never)
				: ({ owner: SystemProgram.programId, data: f.state } as never),
		);
		await expect(f.client.initialize()).rejects.toThrow("owner");
	});
	it("allocates only wallet state with committed inline origin-list initialization", async () => {
		const f = await fixture(false);
		await f.client.initialize();
		const all = f.sent.flatMap(instructions);
		const creates = all
			.filter((ix) => ix.programId.equals(SystemProgram.programId))
			.map((ix) => SystemInstruction.decodeCreateAccount(ix));
		expect(creates.map((ix) => Number(ix.space))).toEqual([20928]);
		expect(creates.every((ix) => ix.programId.equals(f.program))).toBe(true);
		const payload = encodePasskeyWalletMultiOriginInitialization({
			domain: f.options.domain,
			rpIdHash: f.rpIdHash,
			origins: [f.options.origin],
			publicKey: f.options.publicKey,
		});
		expect(f.payloads[0]).toEqual(payload);
		const init = all.find((ix) => ix.programId.equals(f.program) && ix.data[0] === 135)!;
		expect(init.data.slice(1)).toEqual(payload);
		expect(init.keys[0]!.isSigner).toBe(true);
		expect(f.state[10]).toBe(0);
		expect(f.state.slice(288, 368)).toEqual(new Uint8Array(80));
		expect(f.sent).toHaveLength(1);
		expect(f.sent[0]!.version).toBe(1);
		expect(f.sent[0]!.serialize().length).toBeLessThanOrEqual(4096);
		expect(
			f.simulate.mock.calls.every((call) => (call[1] as { sigVerify: boolean }).sigVerify),
		).toBe(true);
		expect(
			f.send.mock.calls.every(
				(call) => call[1]?.skipPreflight === false && call[1]?.maxRetries === 0n,
			),
		).toBe(true);
	});

	it("assembles a vault System CPI with canonical program-bound synthetic WebAuthn assertion", async () => {
		const f = await fixture();
		const signature = await f.client.sendSol({ recipient: f.recipient, amount: "0.000000123" });
		expect(signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]+$/);
		const payload = f.payloads[0]!;
		const view = new DataView(payload.buffer);
		const actionLength = view.getUint16(16, true);
		const action = payload.slice(18, 18 + actionLength);
		expect(view.getBigUint64(0, true)).toBe(1n);
		expect(view.getBigInt64(8, true)).toBe(1800000300n);
		expect(action.slice(0, 32)).toEqual(SystemProgram.programId.toBytes());
		expect(action[32]).toBe(2);
		expect(action.slice(33, 65)).toEqual(f.vault.toBytes());
		expect(action[65]).toBe(3);
		expect(new DataView(action.buffer).getBigUint64(action.length - 8, true)).toBe(123n);
		const authStart = 18 + actionLength + 2;
		const auth = payload.slice(authStart, authStart + 37);
		expect(auth.slice(0, 32)).toEqual(f.rpIdHash);
		expect(auth[32]).toBe(5);
		const clientStart = authStart + 37 + 2;
		const clientLength = view.getUint16(authStart + 37, true);
		const client = payload.slice(clientStart, clientStart + clientLength);
		const challenge = await createPasskeyWalletChallenge({
			programAddress: f.program.toBytes(),
			walletAddress: f.wallet.publicKey.toBytes(),
			domain: f.options.domain,
			nonce: 1n,
			expiry: 1800000300n,
			kind: 2,
			action,
		});
		expect(JSON.parse(new TextDecoder().decode(client))).toEqual({
			type: "webauthn.get",
			challenge: base64url(challenge),
			origin: f.options.origin,
			crossOrigin: false,
		});
		expect(f.signAssertion.mock.calls[0]![0]).toEqual(
			await encodePasskeyWalletAssertionMessage({
				authenticatorData: auth,
				clientDataJSON: client,
			}),
		);
		const execute = f.sent
			.flatMap(instructions)
			.find((ix) => ix.programId.equals(f.program) && (ix.data[0]! & 0x7f) === 2)!;
		expect(execute.keys.map((key) => key.pubkey.toBase58())).toEqual([
			f.wallet.publicKey.toBase58(),
			f.vault.toBase58(),
			SystemProgram.programId.toBase58(),
			f.vault.toBase58(),
			f.recipient,
		]);
		expect(execute.keys.every((key) => !key.isSigner)).toBe(true);
		expect(decodePasskeyWalletState(f.state).nonce).toBe(2n);
	});
	it("checks cancellation before signing, after signing and before submission", async () => {
		const f = await fixture();
		const controller = new AbortController();
		controller.abort();
		await expect(
			f.client.sendSol({ recipient: f.recipient, amount: "1", signal: controller.signal }),
		).rejects.toMatchObject({ name: "AbortError" });
		expect(f.signAssertion).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
		const second = new AbortController();
		f.signAssertion.mockImplementation(async () => {
			second.abort();
			return new Uint8Array(2420);
		});
		await expect(
			f.client.sendSol({ recipient: f.recipient, amount: "1", signal: second.signal }),
		).rejects.toMatchObject({ name: "AbortError" });
		expect(f.send).not.toHaveBeenCalled();
	});
	it("never retries an uncertain execution and retains its signature", async () => {
		const f = await fixture();
		const original = f.send.getMockImplementation()!;
		f.send.mockImplementation(async (wire, config) => {
			const tx = VersionedTransaction.deserialize(Uint8Array.from(wire));
			if (
				instructions(tx).some((ix) => ix.programId.equals(f.program) && (ix.data[0]! & 0x7f) === 2)
			)
				throw new Error("Connection lost after write");
			return original(wire, config);
		});
		const error = await f.client
			.sendSol({ recipient: f.recipient, amount: "1" })
			.catch((cause: unknown) => cause);
		expect(error).toBeInstanceOf(PasskeyWalletTransactionError);
		expect(error).toMatchObject({ outcome: "unknown", signature: expect.any(String) });
		const count = f.send.mock.calls.length;
		await expect(f.client.sendSol({ recipient: f.recipient, amount: "1" })).rejects.toThrow(
			"reconciliation",
		);
		expect(f.send).toHaveBeenCalledTimes(count);
		expect(
			f.sent
				.flatMap(instructions)
				.filter((ix) => ix.programId.equals(f.program) && ix.data[0] === 6),
		).toHaveLength(0);
	});
	it("does not report success when cancelled while an execution confirms", async () => {
		const f = await fixture();
		const controller = new AbortController();
		const original = f.send.getMockImplementation()!;
		f.send.mockImplementation(async (wire, config) => {
			const signature = await original(wire, config);
			if (
				instructions(VersionedTransaction.deserialize(Uint8Array.from(wire))).some(
					(ix) => ix.programId.equals(f.program) && (ix.data[0]! & 0x7f) === 2,
				)
			)
				controller.abort();
			return signature;
		});
		await expect(
			f.client.sendSol({ recipient: f.recipient, amount: "1", signal: controller.signal }),
		).rejects.toMatchObject({ outcome: "confirmed", signature: expect.any(String) });
		expect(decodePasskeyWalletState(f.state).nonce).toBe(2n);
	});
	it("blocks execution if the nonce changes during signing", async () => {
		const f = await fixture();
		f.signAssertion.mockImplementationOnce(async () => {
			new DataView(f.state.buffer).setBigUint64(16, 9n, true);
			return new Uint8Array(2420).fill(8);
		});
		await expect(f.client.sendSol({ recipient: f.recipient, amount: "1" })).rejects.toThrow(
			"nonce changed",
		);
		expect(f.send).not.toHaveBeenCalled();
	});

	it("rejects cancellation after simulation before submission", async () => {
		const f = await fixture();
		const controller = new AbortController();
		f.simulate.mockImplementation(async () => {
			controller.abort();
			return { context: { slot: 100n }, value: { err: null, logs: [] } } as never;
		});
		await expect(
			f.client.sendSol({ recipient: f.recipient, amount: "1", signal: controller.signal }),
		).rejects.toThrow(/cancel/i);
		expect(f.send).not.toHaveBeenCalled();
	});
	it("reports failed confirmation by signature and stops the action", async () => {
		const f = await fixture();
		f.statuses.mockResolvedValue({
			context: { slot: 100n },
			value: [
				{
					slot: 100n,
					err: { InstructionError: [0, "InvalidArgument"] },
					confirmationStatus: "confirmed",
				},
			],
		} as never);
		await expect(f.client.sendSol({ recipient: f.recipient, amount: "1" })).rejects.toMatchObject({
			outcome: "failed",
			signature: expect.any(String),
		});
		expect(f.send).toHaveBeenCalledTimes(1);
	});
	it("stops at signed simulation failures and preserves unknown airdrop outcomes", async () => {
		const f = await fixture();
		f.simulate.mockResolvedValue({
			context: { slot: 100n },
			value: { err: { InstructionError: [0, "InvalidArgument"] }, logs: [] },
		} as never);
		await expect(f.client.sendSol({ recipient: f.recipient, amount: "1" })).rejects.toThrow(
			"simulation failed",
		);
		expect(f.send).not.toHaveBeenCalled();
		f.airdrop.mockRejectedValue(new Error("Lost faucet response"));
		await expect(f.client.requestAirdrop()).rejects.toThrow("did not return a signature");
		await expect(f.client.requestAirdrop()).rejects.toThrow("unknown outcome");
		expect(f.airdrop).toHaveBeenCalledTimes(1);
	});
});

describe("inline proof transport and native v1 messages", () => {
	it.each([
		PasskeyWalletAlgorithm.MlDsa44,
		PasskeyWalletAlgorithm.Es256,
		PasskeyWalletAlgorithm.Falcon512,
	] as const)(
		"initializes, activates and executes %s proofs with inline v1 proofs",
		async (algorithm) => {
			const journal = vi.fn(async (_intent: PasskeyWalletTransactionIntent) => {});
			const f = await fixture(false, journal, undefined, algorithm);
			const client = await createPasskeyWalletClient({ ...f.options });
			await client.activate();
			await client.sendSol({ recipient: f.recipient, amount: "0.01" });
			await client.execute(ownerTransfer(f));
			expect(f.sent).toHaveLength(4);
			expect(journal).toHaveBeenCalledTimes(3);
			const programInstructions = f.sent
				.flatMap(instructions)
				.filter((ix) => ix.programId.equals(f.program));
			expect(programInstructions.map((ix) => ix.data[0])).toEqual([
				algorithm === PasskeyWalletAlgorithm.Falcon512
					? 0x8b
					: algorithm === PasskeyWalletAlgorithm.Es256
						? 0x88
						: 0x87,
				0x89,
				0x82,
				0x8a,
			]);
			expect(programInstructions[0]!.keys).toHaveLength(1);
			const creates = f.sent
				.flatMap(instructions)
				.filter((ix) => ix.programId.equals(SystemProgram.programId))
				.map((ix) => SystemInstruction.decodeCreateAccount(ix));
			expect(creates.map((ix) => ix.space)).toEqual([
				algorithm === PasskeyWalletAlgorithm.Falcon512 ? 1440n : 20928n,
			]);
			expect(Connection.prototype.getMinimumBalanceForRentExemption).toHaveBeenCalledWith(
				algorithm === PasskeyWalletAlgorithm.Falcon512 ? 1440 : 20928,
			);
			for (const tx of f.sent) {
				expect(tx.version).toBe(1);
				if (tx.message.version !== 1) throw new Error("Expected v1");
				expect(tx.message.transactionConfig).toEqual({
					computeUnitLimit: 1_400_000,
					loadedAccountsDataSizeLimit: 67_108_864,
					priorityFeeLamports: 0n,
				});
				expect(tx.serialize().length).toBeLessThanOrEqual(4096);
			}
			for (const [index, [intent]] of journal.mock.calls.entries()) {
				expect(intent.transaction).toEqual(f.sent[index + 1]!.serialize());
				expect(intent.signature).toBe(
					base58(VersionedTransaction.deserialize(intent.transaction).signatures[0]!),
				);
			}
			if (algorithm === PasskeyWalletAlgorithm.Es256) {
				for (const tx of f.sent.slice(1)) {
					const list = instructions(tx);
					expect(list).toHaveLength(2);
					expect(list[0]!.programId.toBytes()).toEqual(PASSKEY_WALLET_SECP256R1_PROGRAM);
					expect(list[1]!.keys.at(-1)!.pubkey.toBytes()).toEqual(
						PASSKEY_WALLET_INSTRUCTIONS_SYSVAR,
					);
					expect(list[0]!.data.slice(49, 113)).toEqual(list[1]!.data.slice(-64));
				}
			} else if (algorithm === PasskeyWalletAlgorithm.MlDsa44) {
				expect(f.sent[2]!.serialize().length).toBeGreaterThan(1232);
			} else {
				for (const ix of programInstructions.slice(1)) {
					expect(ix.data.slice(-666, -665)).toEqual(Uint8Array.of(0x39));
					expect(ix.data.slice(-26)).toEqual(new Uint8Array(26));
				}
				expect(decodePasskeyWalletState(f.state)).toMatchObject({
					algorithm: PasskeyWalletAlgorithm.Falcon512,
					activated: true,
					nonce: 3n,
				});
			}
		},
	);

	it("rejects v0 before approval or network calls", async () => {
		const journal = vi.fn(async (_intent: PasskeyWalletTransactionIntent) => {});
		const f = await fixture(true, journal, signSponsored, PasskeyWalletAlgorithm.Es256);
		const fetch = vi.fn();
		vi.stubGlobal("fetch", fetch);
		try {
			await expect(
				createPasskeyWalletClient({
					...f.options,
					transactionVersion: 0,
				} as unknown as PasskeyWalletClientOptions),
			).rejects.toThrow("Only transaction version 1");
			const { sponsor: _sponsor, ...options } = f.options;
			await expect(
				createPasskeyWalletClient({
					...options,
					transactionVersion: 0,
					sponsorship: {
						network: "localnet",
						url: "https://relayer.example",
						authenticationKey: "secret",
					},
				} as unknown as PasskeyWalletClientOptions),
			).rejects.toThrow("Only transaction version 1");
			expect(fetch).not.toHaveBeenCalled();
			expect(f.requestAssertion).not.toHaveBeenCalled();
			expect(f.sponsorSign).not.toHaveBeenCalled();
			expect(journal).not.toHaveBeenCalled();
			expect(f.send).not.toHaveBeenCalled();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("defaults to sponsored inline v1 and preserves config, allocation signatures and journal bytes", async () => {
		const journal = vi.fn(async (_intent: PasskeyWalletTransactionIntent) => {});
		const f = await fixture(false, journal, signSponsored);
		const options = f.options;
		const client = await createPasskeyWalletClient(options);
		await client.activate();
		await client.sendSol({ recipient: f.recipient, amount: "0.01" });
		expect(f.sent).toHaveLength(3);
		expect(f.sponsorSign).toHaveBeenCalledTimes(3);
		expect(f.sent[2]!.serialize().length).toBeGreaterThan(1232);
		for (const [index, tx] of f.sent.entries()) {
			expect(tx.version).toBe(1);
			if (tx.message.version !== 1) throw new Error("Expected v1");
			expect(tx.message.transactionConfig).toEqual({
				computeUnitLimit: 1_400_000,
				loadedAccountsDataSizeLimit: 67_108_864,
				priorityFeeLamports: 0n,
			});
			const partial = VersionedTransaction.deserialize(f.sponsorSign.mock.calls[index]![0]);
			expect(partial.message.serialize()).toEqual(tx.message.serialize());
			for (const [i, signature] of partial.signatures.entries()) {
				if (signature.some((byte) => byte !== 0)) expect(tx.signatures[i]).toEqual(signature);
			}
			expect(tx.serialize().length).toBeLessThanOrEqual(4096);
		}
		expect(
			VersionedTransaction.deserialize(f.sponsorSign.mock.calls[0]![0]).signatures[1]!.some(
				(byte) => byte !== 0,
			),
		).toBe(true);
		for (const [index, [intent]] of journal.mock.calls.entries())
			expect(intent.transaction).toEqual(f.sent[index + 1]!.serialize());
		expect(
			f.sent
				.flatMap(instructions)
				.filter((ix) => ix.programId.equals(f.program))
				.map((ix) => ix.data[0]),
		).toEqual([0x87, 0x89, 0x82]);
	});

	it("requires finalization for recovery metadata without commitment across an inline client reload", async () => {
		const f = await fixture(true);
		const old = { signature: base58(new Uint8Array(64).fill(9)), lastValidBlockHeight: 1000n };
		const client = await createPasskeyWalletClient({ ...f.options });
		await expect(client.reconcileTransaction(old)).resolves.toBe("pending");
		await expect(
			client.reconcileTransaction({ ...old, requiredCommitment: "confirmed" }),
		).resolves.toBe("confirmed");
		expect(f.signAssertion).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});

	it("retains the unknown sponsored inline signature and never rebuilds or broadcasts a later operation", async () => {
		const journal = vi.fn(async (_intent: PasskeyWalletTransactionIntent) => {});
		const f = await fixture(true, journal, signSponsored);
		const client = await createPasskeyWalletClient({ ...f.options });
		f.send.mockRejectedValueOnce(new Error("lost RPC response"));
		await expect(client.sendSol({ recipient: f.recipient, amount: "1" })).rejects.toMatchObject({
			outcome: "unknown",
		});
		const retained = journal.mock.calls[0]![0];
		await expect(client.sendSol({ recipient: f.recipient, amount: "0.01" })).rejects.toMatchObject({
			signature: retained.signature,
			outcome: "unknown",
		});
		expect(f.send).toHaveBeenCalledOnce();
		expect(f.signAssertion).toHaveBeenCalledOnce();
		expect(f.sponsorSign).toHaveBeenCalledOnce();
		expect(retained.transaction.length).toBeGreaterThan(1232);
	});
});

describe("inline proof limits and cancellation", () => {
	it.each([false, true])(
		"checks the complete v1 wire cap before allocation, signing or persistence (sponsored: %s)",
		async (sponsored) => {
			const journal = vi.fn(async (_intent: PasskeyWalletTransactionIntent) => {});
			const f = await fixture(false, journal, sponsored ? signSponsored : undefined);
			const client = await createPasskeyWalletClient({ ...f.options });
			const compile = TransactionMessage.prototype.compileToV1Message;
			// Exercise the wire bound independently of current fixed SOL action sizes.
			// A valid compiled message with another instruction can exceed the cap even
			// when its root authorization individually satisfies the proof parser.
			vi.spyOn(TransactionMessage.prototype, "compileToV1Message").mockImplementation(
				function (this: TransactionMessage, config) {
					this.instructions.push(
						new TransactionInstruction({
							programId: SystemProgram.programId,
							keys: [],
							data: new Uint8Array(2000),
						}),
					);
					return compile.call(this, config);
				},
			);
			await expect(client.activate()).rejects.toThrow("4096-byte limit");
			expect(f.sponsorSign).not.toHaveBeenCalled();
			expect(f.send).not.toHaveBeenCalled();
			expect(f.simulate).not.toHaveBeenCalled();
			expect(journal).not.toHaveBeenCalled();
		},
	);

	it("rejects oversized native client JSON without weakening its 1024-byte parser bound", async () => {
		const f = await fixture(false);
		const requestAssertion = vi.fn(async (input: Parameters<RequestAssertion>[0]) => {
			const assertion = await nativeAssertion(input);
			const fields = JSON.parse(new TextDecoder().decode(assertion.clientDataJSON));
			return {
				...assertion,
				clientDataJSON: new TextEncoder().encode(
					JSON.stringify({ ...fields, metadata: "x".repeat(1024) }),
				),
			};
		});
		const { signAssertion: _sign, ...options } = f.options;
		const client = await createPasskeyWalletClient({
			...options,
			requestAssertion,
		} as PasskeyWalletClientOptions);
		await expect(client.activate()).rejects.toThrow("1..1024");
		expect(f.send).not.toHaveBeenCalled();
	});

	it("does not submit when cancelled before submission and retains confirmed cancellation outcomes", async () => {
		const f = await fixture(true);
		const controller = new AbortController();
		const { signAssertion: _sign, ...options } = f.options;
		const requestAssertion = vi.fn(async (input: Parameters<RequestAssertion>[0]) => {
			const assertion = await nativeAssertion(input);
			controller.abort();
			return assertion;
		});
		const client = await createPasskeyWalletClient({
			...options,
			requestAssertion,
		} as PasskeyWalletClientOptions);
		await expect(
			client.sendSol({ recipient: f.recipient, amount: "1", signal: controller.signal }),
		).rejects.toMatchObject({
			name: "AbortError",
		});
		expect(f.send).not.toHaveBeenCalled();
		const active = await createPasskeyWalletClient({ ...f.options });
		const after = new AbortController();
		const send = f.send.getMockImplementation()!;
		f.send.mockImplementationOnce(async (...args) => {
			const signature = await send(...args);
			after.abort();
			return signature;
		});
		await expect(
			active.sendSol({ recipient: f.recipient, amount: "1", signal: after.signal }),
		).rejects.toMatchObject({
			outcome: "confirmed",
		});
		expect(f.sent).toHaveLength(1);
		expect(instructions(f.sent[0]!)).toHaveLength(1);
	});
});

describe("batch CPI execution client", () => {
	it("approves an ordered bundle and journals its exact signed wrapper", async () => {
		const journal = vi.fn(async (_intent: PasskeyWalletTransactionIntent) => {});
		const f = await fixture(true, journal);
		const executionInstructions = [1n, 2n].map((lamports) =>
			SystemProgram.transfer({
				fromPubkey: f.vault,
				toPubkey: new PublicKey(f.recipient),
				lamports,
			}),
		);
		const signature = await f.client.execute({
			authorization: { kind: "owner" },
			authority: f.client.vaultAddress,
			instructions: executionInstructions,
		});
		expect(journal).toHaveBeenCalledTimes(1);
		expect(journal.mock.calls[0]![0]).toMatchObject({ kind: "execute", signature });
		const tx = VersionedTransaction.deserialize(journal.mock.calls[0]![0].transaction);
		expect(tx.message.version).toBe(1);
		expect(f.payloads.at(-1)![18 + 33]).toBe(2);
		expect(decodePasskeyWalletState(f.state).nonce).toBe(2n);
	});

	it("requires explicit vault authority and exact external signers before approval", async () => {
		const f = await fixture();
		const signer = await Keypair.generate();
		const ix = new TransactionInstruction({
			programId: SystemProgram.programId,
			keys: [{ pubkey: signer.publicKey, isSigner: true, isWritable: true }],
			data: new Uint8Array(),
		});
		await expect(
			f.client.execute({
				authorization: { kind: "owner" },
				authority: f.recipient,
				instructions: [ix],
			}),
		).rejects.toThrow("authority");
		await expect(
			f.client.execute({
				authorization: { kind: "owner" },
				authority: f.client.vaultAddress,
				instructions: [ix],
			}),
		).rejects.toThrow("exactly match");
		await expect(
			f.client.execute({
				authorization: { kind: "owner" },
				authority: f.client.vaultAddress,
				instructions: [],
				additionalSigners: [signer],
			}),
		).rejects.toThrow("exactly match");
		expect(f.signAssertion).not.toHaveBeenCalled();
		await f.client.execute({
			authorization: { kind: "owner" },
			authority: f.client.vaultAddress,
			instructions: [ix],
			additionalSigners: [signer],
		});
		const tx = f.sent.find((candidate) =>
			instructions(candidate).some(
				(instruction) => instruction.programId.equals(f.program) && instruction.data[0] === 138,
			),
		)!;
		expect(
			tx.message.staticAccountKeys
				.slice(0, tx.message.header.numRequiredSignatures)
				.some((key) => key.equals(signer.publicKey)),
		).toBe(true);
	});

	for (const version of ["legacy", 0, 1] as const) {
		it(`imports unsigned ${version} instructions into a new wallet wrapper`, async () => {
			const f = await fixture();
			const message = new TransactionMessage({
				payerKey: f.vault,
				recentBlockhash: "11111111111111111111111111111111" as never,
				instructions: [
					SystemProgram.transfer({
						fromPubkey: f.vault,
						toPubkey: new PublicKey(f.recipient),
						lamports: 1n,
					}),
				],
			});
			const transaction = new VersionedTransaction(
				version === "legacy"
					? message.compileToLegacyMessage()
					: version === 0
						? message.compileToV0Message()
						: message.compileToV1Message(),
			);
			await f.client.executeTransaction({ authority: f.client.vaultAddress, transaction });
			expect(f.signAssertion).toHaveBeenCalledTimes(1);
			expect(
				transaction.signatures.every((signature) => signature.every((byte) => byte === 0)),
			).toBe(true);
		});
	}

	it("rejects top-level budget instructions and signed imports before requesting approval", async () => {
		const f = await fixture();
		await expect(
			f.client.execute({
				authorization: { kind: "owner" },
				authority: f.client.vaultAddress,
				instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 100 })],
			}),
		).rejects.toThrow("extract execution instructions");
		const transaction = new VersionedTransaction(
			new TransactionMessage({
				payerKey: f.payer.publicKey,
				recentBlockhash: "11111111111111111111111111111111" as never,
				instructions: [],
			}).compileToV0Message(),
		);
		await transaction.sign([f.payer]);
		await expect(
			f.client.executeTransaction({ authority: f.client.vaultAddress, transaction }),
		).rejects.toThrow("unsigned");
		expect(f.signAssertion).not.toHaveBeenCalled();
	});
});

describe("batch transaction import boundaries", () => {
	it("resolves v0 lookup accounts through the pinned RPC before approving", async () => {
		const f = await fixture();
		const tableKey = (await Keypair.generate()).publicKey;
		const recipient = new PublicKey(f.recipient);
		const table = new AddressLookupTableAccount({
			key: tableKey,
			state: {
				deactivationSlot: (1n << 64n) - 1n,
				lastExtendedSlot: 0n,
				lastExtendedSlotStartIndex: 0,
				addresses: [recipient],
			},
		});
		const lookup = vi
			.spyOn(Connection.prototype, "getAddressLookupTable")
			.mockResolvedValue({ context: { slot: 100n }, value: table });
		const tx = new VersionedTransaction(
			new TransactionMessage({
				payerKey: f.vault,
				recentBlockhash: "11111111111111111111111111111111" as never,
				instructions: [
					SystemProgram.transfer({ fromPubkey: f.vault, toPubkey: recipient, lamports: 1n }),
				],
			}).compileToV0Message([table]),
		);
		expect(tx.message.version === 0 && tx.message.addressTableLookups).toHaveLength(1);
		await f.client.executeTransaction({ authority: f.client.vaultAddress, transaction: tx });
		expect(lookup).toHaveBeenCalledWith(
			tableKey,
			expect.objectContaining({ commitment: "confirmed" }),
		);
		lookup.mockResolvedValue({ context: { slot: 100n }, value: null });
		await expect(
			f.client.executeTransaction({ authority: f.client.vaultAddress, transaction: tx }),
		).rejects.toThrow("required address lookup table");
		expect(f.signAssertion).toHaveBeenCalledTimes(1);
	});

	it("prevents batch broadcast when its durable journal rejects", async () => {
		const f = await fixture(true, async () => {
			throw new Error("storage unavailable");
		});
		await expect(
			f.client.execute({
				authorization: { kind: "owner" },
				authority: f.client.vaultAddress,
				instructions: [
					SystemProgram.transfer({
						fromPubkey: f.vault,
						toPubkey: new PublicKey(f.recipient),
						lamports: 1n,
					}),
				],
			}),
		).rejects.toThrow("storage unavailable");
		expect(
			f.sent.some((tx) =>
				instructions(tx).some((ix) => ix.programId.equals(f.program) && ix.data[0] === 138),
			),
		).toBe(false);
	});
});

it("preserves native ML-DSA assertion fields in an inline batch proof", async () => {
	const f = await fixture();
	const request = vi.fn<RequestAssertion>(nativeAssertion);
	const client = await createPasskeyWalletClient({
		...nativeOptions(f, request),
	});
	await client.execute({
		authorization: { kind: "owner" },
		authority: client.vaultAddress,
		instructions: [
			SystemProgram.transfer({
				fromPubkey: f.vault,
				toPubkey: new PublicKey(f.recipient),
				lamports: 1n,
			}),
		],
	});
	expect(request).toHaveBeenCalledOnce();
	expect(proofAssertion(f.payloads[0]!)).toEqual(await request.mock.results[0]!.value);
	expect(f.sent).toHaveLength(1);
	expect(f.signAssertion).not.toHaveBeenCalled();
});

it("reports bigint simulation errors without broadcasting and permits another batch", async () => {
	const journal = vi.fn(async (_intent: PasskeyWalletTransactionIntent) => {});
	const f = await fixture(true, journal);
	const client = await createPasskeyWalletClient({
		...nativeOptions(f, nativeAssertion),
	});
	f.simulate.mockResolvedValueOnce({
		value: { err: { InstructionError: [0n, "InsufficientFunds"] }, logs: ["overspend"] },
	} as never);
	const input = {
		authorization: { kind: "owner" as const },
		authority: client.vaultAddress,
		instructions: [
			SystemProgram.transfer({
				fromPubkey: f.vault,
				toPubkey: new PublicKey(f.recipient),
				lamports: 1n,
			}),
		],
	};
	await expect(client.execute(input)).rejects.toThrow(
		'Wallet simulation failed: {"InstructionError":["0","InsufficientFunds"]} overspend',
	);
	expect(f.sent).toHaveLength(0);
	expect(journal).not.toHaveBeenCalled();
	expect(decodePasskeyWalletState(f.state).nonce).toBe(1n);
	await client.execute(input);
	expect(f.sent).toHaveLength(1);
});

it("checks the full native ML-DSA batch wire limit including external signatures", async () => {
	const journal = vi.fn(async (_intent: PasskeyWalletTransactionIntent) => {});
	const f = await fixture(true, journal);
	const client = await createPasskeyWalletClient({
		...nativeOptions(f, nativeAssertion),
	});
	const signers = await Promise.all([Keypair.generate(), Keypair.generate(), Keypair.generate()]);
	const call = () =>
		new TransactionInstruction({
			programId: SystemProgram.programId,
			keys: signers.map((key) => ({ pubkey: key.publicKey, isSigner: true, isWritable: true })),
			data: new Uint8Array(700),
		});
	await expect(
		client.execute({
			authorization: { kind: "owner" },
			authority: client.vaultAddress,
			instructions: [call(), call()],
			additionalSigners: signers,
		}),
	).rejects.toThrow(/4096|4,096|too large|exceeds/i);
	expect(f.sent).toHaveLength(0);
	expect(journal).not.toHaveBeenCalled();
	expect(decodePasskeyWalletState(f.state).nonce).toBe(1n);
});

it("retries a batch after journal rejection and reconciles a lost response before another execution", async () => {
	const journal = vi.fn(async (_intent: PasskeyWalletTransactionIntent) => {});
	journal.mockRejectedValueOnce(new Error("durable storage failed"));
	const f = await fixture(true, journal);
	const client = await createPasskeyWalletClient({
		...nativeOptions(f, nativeAssertion),
	});
	const input = {
		authorization: { kind: "owner" as const },
		authority: client.vaultAddress,
		instructions: [
			SystemProgram.transfer({
				fromPubkey: f.vault,
				toPubkey: new PublicKey(f.recipient),
				lamports: 1n,
			}),
		],
	};
	await expect(client.execute(input)).rejects.toThrow("durable storage failed");
	expect(f.send).not.toHaveBeenCalled();
	await client.execute(input);
	expect(f.sent).toHaveLength(1);
	const original = f.send.getMockImplementation()!;
	f.send.mockImplementationOnce(async (wire, config) => {
		await original(wire, config);
		throw new Error("response lost after RPC accepted the batch");
	});
	await expect(client.execute(input)).rejects.toMatchObject({ outcome: "unknown" });
	const intent = journal.mock.calls.at(-1)![0];
	const count = f.send.mock.calls.length;
	await expect(client.execute(input)).rejects.toThrow("reconciliation");
	await expect(
		client.reconcileTransaction({
			...intent,
			lastValidBlockHeight: intent.lastValidBlockHeight + 1n,
		}),
	).rejects.toThrow("does not match");
	await expect(
		client.reconcileTransaction({ ...intent, signature: base58(new Uint8Array(64).fill(9)) }),
	).resolves.toBe("confirmed");
	await expect(client.execute(input)).rejects.toThrow("reconciliation");
	expect(f.send).toHaveBeenCalledTimes(count);
	await expect(client.reconcileTransaction(intent)).resolves.toBe("confirmed");
	await client.execute(input);
	expect(f.send).toHaveBeenCalledTimes(count + 1);
	expect(decodePasskeyWalletState(f.state).nonce).toBe(4n);
});

describe("subaccount composition with the parent transaction lifecycle", () => {
	async function subaccountFixture(journal: PasskeyWalletClientOptions["beforeTransactionSubmit"]) {
		const f = await fixture(true, journal, undefined, PasskeyWalletAlgorithm.Es256);
		f.state[13] = 1;
		new DataView(f.state.buffer).setBigUint64(16, 7n, true);
		const recordAddress = (await Keypair.generate()).publicKey;
		const [childVault, bump] = await PublicKey.findProgramAddress(
			[new TextEncoder().encode("vegakey-subvault-v1"), recordAddress.toBytes()],
			f.program,
		);
		const record = new Uint8Array(128);
		record.set(new TextEncoder().encode("VGSUB001"));
		record[8] = bump;
		record[9] = 1;
		record.set(f.wallet.publicKey.toBytes(), 16);
		new DataView(record.buffer).setBigUint64(48, 2n, true);
		const originalAccounts = f.accounts.getMockImplementation()!;
		f.accounts.mockImplementation(async (address, config) =>
			address.equals(recordAddress)
				? ({ owner: f.program, executable: false, data: record, lamports: 1000000n } as never)
				: originalAccounts(address, config),
		);
		const client = await createPasskeyWalletClient({ ...f.options });
		const instruction = SystemProgram.transfer({
			fromPubkey: childVault,
			toPubkey: new PublicKey(f.recipient),
			lamports: 1n,
		});
		return { ...f, client, recordAddress, childVault, instruction };
	}

	it("signs root kind 42 with the exact child CPI and journals the submitted signature", async () => {
		const journal = vi.fn(async (_intent: PasskeyWalletTransactionIntent) => {});
		const f = await subaccountFixture(journal);
		const signature = await f.client.executeSubaccount({
			subaccountAddress: f.recordAddress.toBase58(),
			instruction: f.instruction,
		});
		expect(f.send).toHaveBeenCalledOnce();
		expect(journal).toHaveBeenCalledOnce();
		const intent = journal.mock.calls[0]![0];
		expect(intent).toMatchObject({ kind: "executeSubaccount", signature });
		const tx = VersionedTransaction.deserialize(intent.transaction);
		expect(signature).toBe(base58(tx.signatures[0]!));
		expect(intent.transaction).toEqual(f.sent[0]!.serialize());
		const root = instructions(tx).find((ix) => ix.programId.equals(f.program))!;
		expect(root.data[0]).toBe(0x80 | 42);
		const proof = root.data.slice(1);
		const length = new DataView(proof.buffer, proof.byteOffset, proof.byteLength).getUint16(
			16,
			true,
		);
		const expectedAction = Uint8Array.from([
			...f.recordAddress.toBytes(),
			...SystemProgram.programId.toBytes(),
			2,
			...f.childVault.toBytes(),
			3,
			...new PublicKey(f.recipient).toBytes(),
			2,
			f.instruction.data.length,
			0,
			...f.instruction.data,
		]);
		expect(proof.slice(18, 18 + length)).toEqual(expectedAction);
		expect(
			new DataView(proof.buffer, proof.byteOffset, proof.byteLength).getBigUint64(0, true),
		).toBe(7n);
		expect(f.requestAssertion.mock.calls[0]![0].challenge).toEqual(
			await createPasskeyWalletChallenge({
				programAddress: f.program.toBytes(),
				walletAddress: f.wallet.publicKey.toBytes(),
				domain: f.options.domain,
				nonce: 7n,
				expiry: 1800000300n,
				kind: 42,
				action: expectedAction,
			}),
		);
		expect(root.keys.slice(0, 4).map((meta) => meta.pubkey.toBase58())).toEqual([
			f.wallet.publicKey.toBase58(),
			f.recordAddress.toBase58(),
			f.childVault.toBase58(),
			SystemProgram.programId.toBase58(),
		]);
		expect(root.keys.find((meta) => meta.pubkey.equals(f.childVault))!.isSigner).toBe(false);
		expect(
			f.accounts.mock.calls.some(
				([address, config]) =>
					address.equals(f.recordAddress) &&
					typeof config === "object" &&
					config.commitment === "confirmed" &&
					typeof config.minContextSlot === "bigint",
			),
		).toBe(true);
	});

	it("retains an uncertain child signature and blocks later main-vault sends", async () => {
		const journal = vi.fn(async (_intent: PasskeyWalletTransactionIntent) => {});
		const f = await subaccountFixture(journal);
		f.send.mockRejectedValueOnce(new Error("child transaction response lost"));
		const failed = f.client.executeSubaccount({
			subaccountAddress: f.recordAddress.toBase58(),
			instruction: f.instruction,
		});
		await expect(failed).rejects.toBeInstanceOf(PasskeyWalletTransactionError);
		const intent = journal.mock.calls[0]![0];
		await expect(failed).rejects.toMatchObject({ signature: intent.signature, outcome: "unknown" });
		expect(intent.kind).toBe("executeSubaccount");
		await expect(
			f.client.sendSol({ recipient: f.recipient, amount: "0.01" }),
		).rejects.toMatchObject({ signature: intent.signature, outcome: "unknown" });
		expect(f.send).toHaveBeenCalledOnce();
		expect(f.requestAssertion).toHaveBeenCalledOnce();
		expect(journal).toHaveBeenCalledOnce();
	});
});
