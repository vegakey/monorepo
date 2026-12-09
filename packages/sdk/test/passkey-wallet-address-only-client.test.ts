import { PasskeyWalletAlgorithm } from "../src/passkey-wallet";
// @vitest-environment node
import {
	Connection,
	Keypair,
	PublicKey,
	SolanaJSONRPCError,
	SystemProgram,
	SYSVAR_CLOCK_PUBKEY,
	VersionedTransaction,
} from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recoveryFixture } from "./recovery-fixture";
import {
	createPasskeyWalletClient,
	type PasskeyWalletClientOptions,
} from "../src/passkey-wallet-client";
import { createPasskeyWalletChallenge, getPasskeyWalletVaultSeeds } from "../src/passkey-wallet";
import { base64url, sha256 } from "../src/passkey-wallet/bytes";
import {
	decodePasskeyWalletPermissionPolicy,
	derivePasskeyWalletPermissionAddresses,
	hashPasskeyWalletPermissionPolicy,
	permissions,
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
const ORIGIN = "http://localhost:3000";
const ESKEY = new Uint8Array(
	Buffer.from("036b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296", "hex"),
);
function base58(data: Uint8Array) {
	const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
	let value = 0n;
	for (const byte of data) value = value * 256n + BigInt(byte);
	let encoded = "";
	while (value) {
		encoded = alphabet[Number(value % 58n)]! + encoded;
		value /= 58n;
	}
	for (const byte of data) {
		if (byte) break;
		encoded = `1${encoded}`;
	}
	return encoded;
}
async function fixture(exists = true) {
	const payer = await Keypair.generate();
	// No allocation keypair exists in this fixture.
	const wallet = new PublicKey(new Uint8Array(32).fill(41));
	const program = new PublicKey(new Uint8Array(32).fill(42));
	const domain = new Uint8Array(32).fill(1);
	const rpIdHash = await sha256(new TextEncoder().encode("localhost"));
	const [vault, bump] = await PublicKey.findProgramAddress(
		[...getPasskeyWalletVaultSeeds(wallet.toBytes())],
		program,
	);
	const root = new Uint8Array(20928);
	root.set(new TextEncoder().encode("VGWAL001"));
	root[9] = bump;
	root[11] = 1;
	root[12] = 1;
	root[13] = 1;
	new DataView(root.buffer).setBigUint64(16, 1n, true);
	root.set(domain, 24);
	root.set(rpIdHash, 56);
	new DataView(root.buffer).setUint16(88, ORIGIN.length, true);
	root.set(new TextEncoder().encode(ORIGIN), 90);
	root.set(ESKEY, 384);
	const clock = new Uint8Array(40);
	new DataView(clock.buffer).setBigInt64(32, 1800000000n, true);
	const stored = new Map<string, Uint8Array>();
	function account(address: PublicKey) {
		if (address.equals(program))
			return {
				owner: new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"),
				executable: true,
				data: new Uint8Array(36),
				lamports: 1n,
			};
		if (address.equals(SYSVAR_CLOCK_PUBKEY))
			return {
				owner: new PublicKey("Sysvar1111111111111111111111111111111111111"),
				executable: false,
				data: clock,
				lamports: 1n,
			};
		const data = address.equals(wallet)
			? exists
				? root
				: undefined
			: stored.get(address.toBase58());
		return data ? { owner: program, executable: false, data, lamports: 1000000n } : null;
	}
	vi.spyOn(Connection.prototype, "getGenesisHash").mockResolvedValue(GENESIS as never);
	const accounts = vi
		.spyOn(Connection.prototype, "getAccountInfo")
		.mockImplementation(async (address) => account(address) as never);
	const multiple = vi
		.spyOn(Connection.prototype, "getMultipleAccountsInfoAndContext")
		.mockImplementation(
			async (addresses) =>
				({
					context: { slot: 100n },
					value: addresses.map(account),
				}) as never,
		);
	const rent = vi
		.spyOn(Connection.prototype, "getMinimumBalanceForRentExemption")
		.mockResolvedValue(1000000n as never);
	vi.spyOn(Connection.prototype, "getLatestBlockhash").mockResolvedValue({
		blockhash: "11111111111111111111111111111111",
		lastValidBlockHeight: 1000n,
	} as never);
	vi.spyOn(Connection.prototype, "getSlot").mockResolvedValue(100n as never);
	vi.spyOn(Connection.prototype, "getBlockTime").mockResolvedValue(1800000000n as never);
	vi.spyOn(Connection.prototype, "simulateTransaction").mockResolvedValue({
		context: { slot: 100n },
		value: { err: null, logs: [] },
	} as never);
	vi.spyOn(Connection.prototype, "getSignatureStatuses").mockResolvedValue({
		context: { slot: 100n },
		value: [{ slot: 100n, err: null, confirmationStatus: "finalized" }],
	} as never);
	const sent: VersionedTransaction[] = [];
	const proofs: { tag: number; nonce: bigint; action: Uint8Array }[] = [];

	const send = vi
		.spyOn(Connection.prototype, "sendRawTransaction")
		.mockImplementation(async (wire) => {
			const tx = VersionedTransaction.deserialize(Uint8Array.from(wire));
			sent.push(tx);
			for (const ix of tx.message.compiledInstructions) {
				if (!tx.message.staticAccountKeys[ix.programIdIndex]!.equals(program)) continue;
				const tag = ix.data[0]! & 0x7f;
				const proof = ix.data.slice(1);
				const view = new DataView(proof.buffer, proof.byteOffset);
				const action = proof.slice(18, 18 + view.getUint16(16, true));
				proofs.push({ tag, nonce: view.getBigUint64(0, true), action });
				// Every root/delegate operation references the original wallet without its signature.
				const index = tx.message.staticAccountKeys.findIndex((key) => key.equals(wallet));
				expect(index).toBeGreaterThanOrEqual(0);
				expect(tx.message.isAccountSigner(index)).toBe(false);
				if (tag === 18) {
					const signerAddress = new PublicKey(action.slice(0, 32));
					const record = new Uint8Array(20928);
					record.set(new TextEncoder().encode("VGSIG001"));
					record[9] = bump;
					record[11] = 1;
					record[12] = 1;
					record.set(root.slice(24, 282), 24);
					record.set(wallet.toBytes(), 288);
					record.set(ESKEY, 384);
					stored.set(signerAddress.toBase58(), record);
					const pdas = await derivePasskeyWalletPermissionAddresses({
						programAddress: program.toBytes(),
						walletAddress: wallet.toBytes(),
						signerAddress: signerAddress.toBytes(),
					});
					const encoded = action.slice(76);
					const policy = decodePasskeyWalletPermissionPolicy(encoded);
					const control = new Uint8Array(64);
					control.set(new TextEncoder().encode("VGGC0001"));
					control[8] = 1;
					control[9] = pdas.controlBump;
					control.set(wallet.toBytes(), 16);
					stored.set(new PublicKey(pdas.controlAddress).toBase58(), control);
					const data = new Uint8Array(1536),
						dataView = new DataView(data.buffer);
					data.set(new TextEncoder().encode("VGGRT001"));
					data[8] = 1;
					data[9] = 1;
					data[10] = pdas.policyBump;
					data[11] = 1;
					dataView.setUint16(12, encoded.length, true);
					data[14] = policy.maxTransactions === 0n ? 0 : 1;
					data.set(wallet.toBytes(), 16);
					data.set(action.slice(32, 40), 48);
					data.set(signerAddress.toBytes(), 56);
					dataView.setBigInt64(88, policy.validFrom, true);
					dataView.setBigInt64(96, policy.validUntil, true);
					dataView.setBigUint64(112, policy.maxTransactions, true);
					dataView.setBigUint64(120, 0n, true);
					data.set(await hashPasskeyWalletPermissionPolicy(encoded), 200);
					data.set(encoded, 256);
					stored.set(new PublicKey(pdas.policyAddress).toBase58(), data);
					record.set(pdas.policyAddress, 320);
				}
				if (tag === 14) stored.get(new PublicKey(action.slice(0, 32)).toBase58())![10] = 1;
				if (tag === 9) root[13] = 1;
				if (tag === 16 || tag === 17) {
					const signer = stored.get(new PublicKey(action.slice(0, 32)).toBase58())!;
					const policy = stored.get(new PublicKey(signer.slice(320, 352)).toBase58())!;
					const policyView = new DataView(policy.buffer);
					expect(view.getBigUint64(0, true)).toBe(policyView.getBigUint64(104, true));
					policyView.setBigUint64(104, policyView.getBigUint64(104, true) + 1n, true);
					policyView.setBigUint64(112, policyView.getBigUint64(112, true) - 1n, true);
				} else new DataView(root.buffer).setBigUint64(16, view.getBigUint64(0, true) + 1n, true);
			}
			return base58(tx.signatures[0]!);
		});
	const requestAssertion = vi.fn(async (input: { challenge: Uint8Array }) => ({
		authenticatorData: Uint8Array.of(...rpIdHash, 5, 0, 0, 0, 0),
		clientDataJSON: new TextEncoder().encode(
			JSON.stringify({
				type: "webauthn.get",
				challenge: base64url(input.challenge),
				origin: ORIGIN,
			}),
		),
		signature: Uint8Array.of(48, 6, 2, 1, 1, 2, 1, 1),
	}));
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
		allowedOrigins: [ORIGIN],
		publicKey: ESKEY,
		algorithm: PasskeyWalletAlgorithm.Es256,
		requestAssertion,
	};
	const client = await createPasskeyWalletClient(options);
	return {
		client,
		options,
		wallet,
		vault,
		program,
		domain,
		root,
		requestAssertion,
		accounts,
		multiple,
		rent,
		send,
		sent,
		proofs,
	};
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("existing wallet address-only clients", () => {
	it("loads the configured address and validates its immutable policy without allocation", async () => {
		const f = await fixture();
		await f.client.initialize();
		expect(f.client.walletStateAddress).toBe(f.wallet.toBase58());
		expect(f.client.vaultAddress).toBe(f.vault.toBase58());
		expect((await f.client.getWalletState())!.nonce).toBe(1n);
		expect(f.requestAssertion).not.toHaveBeenCalled();
		expect(f.rent).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
		f.root[24] = f.root[24]! ^ 1;
		await expect(f.client.initialize()).rejects.toThrow("does not match");
	});

	it("enrolls, activates and executes scoped signature delegates with an address-only wallet", async () => {
		const f = await fixture();
		const delegate = await Keypair.generate();
		const scoped = await Keypair.generate();
		const enrolled = await enrollFullExecution(f.client, {
			signer: delegate,
			algorithm: PasskeyWalletAlgorithm.Es256,
			publicKey: ESKEY,
		});
		expect(enrolled.status).toBe("pending");
		const delegateRequest = vi.fn(f.options.requestAssertion!);
		const active = await f.client.activateSigner({
			signerAddress: delegate.publicKey.toBase58(),
			algorithm: PasskeyWalletAlgorithm.Es256,
			publicKey: ESKEY,
			requestAssertion: delegateRequest,
		});
		expect(active).toEqual(expect.any(String));
		expect(
			(await f.client.getSigner({ signerAddress: delegate.publicKey.toBase58() }))?.status,
		).toBe("active");
		expect(delegateRequest).toHaveBeenCalledOnce();
		await f.client.execute({
			authority: f.vault.toBase58(),
			instructions: [
				SystemProgram.transfer({
					fromPubkey: f.vault,
					toPubkey: new PublicKey(new Uint8Array(32).fill(43)),
					lamports: 1n,
				}),
			],
			authorization: {
				kind: "grant",
				proof: {
					kind: "signature",
					signer: {
						signerAddress: delegate.publicKey.toBase58(),
						algorithm: PasskeyWalletAlgorithm.Es256,
						publicKey: ESKEY,
						requestAssertion: delegateRequest,
					},
				},
			},
		});
		expect(delegateRequest).toHaveBeenCalledTimes(2);
		const grant = await f.client.enrollScopedSigner({
			signer: scoped,
			algorithm: PasskeyWalletAlgorithm.Es256,
			publicKey: ESKEY,
			policy: permissions.fullExecution({
				validUntil: 1800003600n,
				maxTransactions: 10n,
			}),
		});
		const pdas = await derivePasskeyWalletPermissionAddresses({
			programAddress: f.program.toBytes(),
			walletAddress: f.wallet.toBytes(),
			signerAddress: scoped.publicKey.toBytes(),
		});
		expect(grant.signer.status).toBe("pending");
		expect(grant.policyAddress).toBe(new PublicKey(pdas.policyAddress).toBase58());
		expect(grant.controlAddress).toBe(new PublicKey(pdas.controlAddress).toBase58());
		expect(f.proofs.map(({ tag }) => tag)).toEqual([18, 14, 16, 18]);
		for (const [index, proof] of f.proofs.entries()) {
			const challenge = await createPasskeyWalletChallenge({
				programAddress: f.program.toBytes(),
				walletAddress: f.wallet.toBytes(),
				domain: f.domain,
				nonce: proof.nonce,
				expiry: 1800000300n,
				kind: proof.tag as 14 | 16 | 18,
				action: proof.action,
			});
			expect(f.requestAssertion.mock.calls[index]![0].challenge).toEqual(challenge);
		}
	});

	it("rejects missing address initialization and activation before effects with inline proofs", async () => {
		const f = await fixture(false);
		const generate = vi.spyOn(Keypair, "generate");
		const sign = vi.spyOn(VersionedTransaction.prototype, "sign");
		await expect(f.client.initialize()).rejects.toThrow("provide its Keypair");
		await expect(f.client.activate()).rejects.toThrow("provide its Keypair");
		expect(f.requestAssertion).not.toHaveBeenCalled();
		expect(generate).not.toHaveBeenCalled();
		expect(sign).not.toHaveBeenCalled();
		expect(f.rent).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});

	it("activates an existing unactivated wallet without an allocation key", async () => {
		const f = await fixture();
		f.root[13] = 0;
		await f.client.activate();
		expect(f.root[13]).toBe(1);
		expect(f.requestAssertion).toHaveBeenCalledOnce();
		expect(f.rent).not.toHaveBeenCalled();
		expect(f.proofs.map(({ tag }) => tag)).toEqual([9]);
	});

	it("shares the mutation lock with keypair clients for the same wallet address", async () => {
		const f = await fixture();
		const allocation = await Keypair.generate();
		// A real Keypair input also normalizes its public address into the same lock name.
		const addressClient = await createPasskeyWalletClient({
			...f.options,
			wallet: allocation.publicKey,
		});
		const keypairClient = await createPasskeyWalletClient({ ...f.options, wallet: allocation });
		let release!: () => void;
		let started!: () => void;
		const ready = new Promise<void>((resolve) => {
			started = resolve;
		});
		const blocked = new Promise<void>((resolve) => {
			release = resolve;
		});
		f.accounts.mockImplementation(async () => {
			started();
			await blocked;
			return null;
		});
		const first = addressClient.initialize();
		const failure = expect(first).rejects.toThrow("must be executable");
		await ready;
		await expect(keypairClient.initialize()).rejects.toThrow("already in progress");
		release();
		await failure;
	});
});

const lag = () =>
	new SolanaJSONRPCError({ code: -32016, message: "Minimum context slot has not been reached" });

const rawAccount = (data: Uint8Array, owner: string) => ({
	data: [Buffer.from(data).toString("base64"), "base64"],
	executable: false,
	lamports: 1,
	owner,
	rentEpoch: 0,
	space: data.length,
});

describe("address-only wallet finalized permission reads", () => {
	it("retries the native web3.js v3 transport error decoded from an RPC response", async () => {
		const f = await fixture();
		f.multiple.mockRestore();
		const requests: { method: string; params: unknown[] }[] = [];
		const clock = new Uint8Array(40);
		new DataView(clock.buffer).setBigInt64(32, 1800000000n, true);

		const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
			const request = JSON.parse(init!.body as string);
			requests.push(request);
			expect(request.method).toBe("getMultipleAccounts");
			return new Response(
				JSON.stringify({
					jsonrpc: "2.0",
					id: request.id,
					...(requests.length === 1
						? {
								error: {
									code: -32016,
									message: "Minimum context slot has not been reached",
									data: { contextSlot: 0 },
								},
							}
						: {
								result: {
									context: { slot: 100 },
									value: [
										rawAccount(f.root, f.program.toBase58()),
										null,
										null,
										null,
										rawAccount(clock, "Sysvar1111111111111111111111111111111111111"),
									],
								},
							}),
				}),
				{ headers: { "content-type": "application/json" } },
			);
		});
		vi.stubGlobal("fetch", fetcher);
		await expect(
			f.client.getPermissionGrant({
				signerAddress: new PublicKey(new Uint8Array(32).fill(44)).toBase58(),
			}),
		).resolves.toBeNull();
		expect(fetcher).toHaveBeenCalledTimes(2);
		expect(requests[0]!.params).toEqual(requests[1]!.params);
		expect(f.send).not.toHaveBeenCalled();
	});
	it("waits for finalized permission state before scoped approval without relaxing its slot floor", async () => {
		const f = await fixture();
		const signer = await Keypair.generate();
		expect(
			await f.client.getPermissionGrant({ signerAddress: signer.publicKey.toBase58() }),
		).toBeNull();
		const original = f.multiple.getMockImplementation()!;
		const lagged: unknown[] = [];
		f.multiple.mockImplementation(async (addresses, config) => {
			if (lagged.length < 2) {
				lagged.push(config);
				expect(f.proofs).toHaveLength(0);
				throw lag();
			}
			return original(addresses, config);
		});
		const grant = await f.client.enrollScopedSigner({
			signer,
			algorithm: PasskeyWalletAlgorithm.Es256,
			publicKey: ESKEY,
			policy: permissions.fullExecution({
				validUntil: 1800003600n,
				maxTransactions: 10n,
			}),
		});
		expect(lagged).toEqual([
			{ commitment: "finalized", minContextSlot: 100n },
			{ commitment: "finalized", minContextSlot: 100n },
		]);
		expect(grant.signer.status).toBe("pending");
		expect(f.proofs.map(({ tag }) => tag)).toEqual([18]);
	});
	it("cancels a finality wait without another RPC read or transaction", async () => {
		const f = await fixture();
		const controller = new AbortController();
		f.multiple.mockRejectedValue(lag());
		const pending = f.client.getPermissionGrant({
			signerAddress: new PublicKey(new Uint8Array(32).fill(44)).toBase58(),
			signal: controller.signal,
		});
		const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
		await vi.waitFor(() => expect(f.multiple).toHaveBeenCalledOnce());
		controller.abort();
		await rejected;
		expect(f.multiple).toHaveBeenCalledOnce();
		expect(f.requestAssertion).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});
	it("bounds persistent finality lag and leaves unrelated RPC errors immediate", async () => {
		const f = await fixture();
		let now = Date.now();
		vi.spyOn(Date, "now").mockImplementation(() => now);
		f.multiple.mockImplementation(async () => {
			if (f.multiple.mock.calls.length > 1) now += 60_000;
			throw lag();
		});
		const signerAddress = new PublicKey(new Uint8Array(32).fill(44)).toBase58();
		const pending = f.client.getPermissionGrant({ signerAddress });
		const rejected = expect(pending).rejects.toThrow("required slot before timeout");
		await rejected;
		expect(f.multiple.mock.calls.length).toBeGreaterThan(1);
		const failure = new SolanaJSONRPCError({ code: -32603, message: "Internal error" });
		f.multiple.mockClear().mockRejectedValue(failure);
		await expect(f.client.getPermissionGrant({ signerAddress })).rejects.toBe(failure);
		expect(f.multiple).toHaveBeenCalledOnce();
		expect(f.send).not.toHaveBeenCalled();
	});
});
