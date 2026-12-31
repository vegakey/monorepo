// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	Connection,
	Keypair,
	PublicKey,
	SystemProgram,
	VersionedTransaction,
} from "@solana/web3.js";
import {
	PasskeyWalletAlgorithm,
	getPasskeyWalletAlgorithmAdapter,
	getPasskeyWalletVaultSeeds,
} from "@vegakey/sdk/passkey-wallet";
import {
	createPasskeyWalletClient,
	type PasskeyWalletClient,
	type PasskeyWalletClientOptions,
	type PasskeyWalletTransactionIntent,
} from "@vegakey/sdk/passkey-wallet/client";
import {
	accountGrantExecutionBindings,
	type AccountProgramGrantDependencies,
} from "./account-program-grant";
import type { AccountGrantRecord } from "./account-program-grant-storage";
import { base64 } from "./account-program-grant-credential";
import { createOwnerExecutionService } from "./owner-execution";

const address = (byte: number) => new PublicKey(new Uint8Array(32).fill(byte)).toBase58();
const origin = "https://playground.vegakey.localhost";
const identity = { id: "account-a", email: null, name: "Account" };
const signal = () => new AbortController().signal;
const intent = (): PasskeyWalletTransactionIntent => ({
	kind: "execute",
	signature: "owner-signature",
	requiredCommitment: "confirmed",
	lastValidBlockHeight: 99n,
	transaction: Uint8Array.of(1, 2, 3),
});

async function fixture(algorithm = PasskeyWalletAlgorithm.Es256) {
	const programAddress = address(2),
		walletAddress = address(3);
	const [vault, bump] = await PublicKey.findProgramAddress(
		[...getPasskeyWalletVaultSeeds(new PublicKey(walletAddress).toBytes())],
		new PublicKey(programAddress),
	);
	const publicKey =
		algorithm === PasskeyWalletAlgorithm.Es256
			? Uint8Array.of(2, ...new Uint8Array(32).fill(1))
			: new Uint8Array(1312).fill(1);
	const domain = new Uint8Array(32).fill(8);
	const binding = {
		accountId: identity.id,
		passkeyId: "root",
		credentialId: "AQID",
		algorithm,
		publicKey: base64(publicKey),
		domain: base64(domain),
		programAddress,
		walletAddress,
		address: vault.toBase58(),
		genesisHash: address(5),
		network: "localnet" as const,
		rpId: "vegakey.localhost",
		origins: [origin],
	};
	const adapter = getPasskeyWalletAlgorithmAdapter(algorithm);
	const root = new Uint8Array(adapter.accountSize);
	root.set(new TextEncoder().encode("VGWAL001"));
	root[9] = bump;
	root[11] = 1;
	root[12] = adapter.id;
	new DataView(root.buffer).setBigUint64(16, 1n, true);
	root.set(domain, 24);
	root.set(
		new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(binding.rpId))),
		56,
	);
	new DataView(root.buffer).setUint16(88, origin.length, true);
	root.set(new TextEncoder().encode(origin), 90);
	const rootIdentity = adapter.rootIdentityFromPublicKey(publicKey);
	root.set(rootIdentity, adapter.storesPublicKey ? 384 : root.length - rootIdentity.length);
	let stored: AccountGrantRecord | null = null;
	let currentIdentity = identity;
	let options!: PasskeyWalletClientOptions;
	let reconcile: "pending" | "confirmed" | "failed" = "confirmed";
	let afterPrompt: (() => void) | undefined;
	let afterPersist: (() => void) | undefined;
	let beforeBroadcast: (() => void) | undefined;
	let afterRelease: (() => void) | undefined;
	let failWrite = false,
		failEvidence = false;
	const order: string[] = [];
	const broadcasts = vi.fn(async () => {
		order.push("broadcast");
		return intent().signature;
	});
	const credentials = {
		create: vi.fn(),
		get: vi.fn(async (request: CredentialRequestOptions) => {
			order.push("prompt");
			afterPrompt?.();
			const authenticatorData = new Uint8Array(37);
			authenticatorData.set(
				new Uint8Array(
					await crypto.subtle.digest("SHA-256", new TextEncoder().encode(binding.rpId)),
				),
			);
			authenticatorData[32] = 5;
			const challenge = base64(new Uint8Array(request.publicKey!.challenge as ArrayBuffer))
				.replace(/\+/g, "-")
				.replace(/\//g, "_")
				.replace(/=+$/, "");
			return {
				type: "public-key",
				id: "AQID",
				rawId: Uint8Array.of(1, 2, 3).buffer,
				response: {
					authenticatorData: authenticatorData.buffer,
					clientDataJSON: new TextEncoder().encode(
						JSON.stringify({ type: "webauthn.get", challenge, origin, crossOrigin: false }),
					).buffer,
					signature:
						algorithm === PasskeyWalletAlgorithm.Es256
							? Uint8Array.of(48, 6, 2, 1, 1, 2, 1, 1).buffer
							: new Uint8Array(2420).fill(9).buffer,
				},
			} as unknown as PublicKeyCredential;
		}),
	};
	const client = {
		walletStateAddress: walletAddress,
		vaultAddress: vault.toBase58(),
		programAddress,
		execute: vi.fn(async (input: Parameters<PasskeyWalletClient["execute"]>[0]) => {
			expect(input.authorization).toEqual({ kind: "owner" });
			await options.requestAssertion!({
				algorithm,
				challenge: new Uint8Array(32).fill(7),
				rpId: binding.rpId,
				origin,
				signal: input.signal!,
			});
			await options.beforeTransactionSubmit!(intent());
			beforeBroadcast?.();
			await options.beforeTransactionBroadcast!(intent());
			return broadcasts();
		}),
		reconcileTransaction: vi.fn(async () => reconcile),
	} as unknown as PasskeyWalletClient;
	const writes: AccountGrantRecord[] = [];
	const deps: AccountProgramGrantDependencies = {
		network: "localnet",
		rpcUrl: "/__vegakey/localnet/rpc",
		origin,
		getSession: vi.fn(async () => currentIdentity),
		getWallet: vi.fn(async () => structuredClone(binding)),
		store: {
			read: vi.fn(async () => (stored ? structuredClone(stored) : null)),
			write: vi.fn(async (_scope, record) => {
				if (failWrite) throw new Error("durability failed");
				stored = structuredClone(record);
				writes.push(structuredClone(record));
				order.push("persist");
				afterPersist?.();
			}),
		},
		lock: vi.fn(async (_name, _signal, run) => {
			const result = await run();
			afterRelease?.();
			return result;
		}),
		credentials,
		fetch: vi.fn(async (_url, init) => {
			if (!init?.body)
				return Response.json({
					rpcPath: "/__vegakey/localnet/rpc",
					sponsorshipPath: "/__vegakey/localnet/sponsorship",
					programAddress,
					genesisHash: binding.genesisHash,
				});
			const request = JSON.parse(String(init.body));
			if (failEvidence && request.method === "getTransaction")
				throw new Error("transaction evidence unavailable");
			const result =
				request.method === "getGenesisHash"
					? binding.genesisHash
					: request.method === "getMultipleAccounts"
						? {
								context: { slot: 10 },
								value: [
									{ owner: programAddress, executable: false, data: [base64(root), "base64"] },
									{
										owner: SystemProgram.programId.toBase58(),
										executable: false,
										data: ["", "base64"],
										lamports: 20_000_000_000,
									},
								],
							}
						: request.method === "getTransaction"
							? {
									meta: {
										err: null,
										logMessages: [`Program ${SystemProgram.programId.toBase58()} invoke [2]`],
									},
								}
							: null;
			return Response.json({ jsonrpc: "2.0", id: request.id, result });
		}),
		createClient: vi.fn(async (value) => {
			options = value;
			return client;
		}),
		createSponsor: vi.fn(async () => ({ address: address(9), signTransaction: vi.fn() })),
		createDelegate: vi.fn(),
		connection: vi.fn(),
	};
	const record = () => ({
		version: 1 as const,
		binding: accountGrantExecutionBindings.bindingKey(
			accountGrantExecutionBindings.binding(binding as never, deps.network, deps.origin),
		),
		completed: {},
	});
	return {
		deps,
		client,
		binding,
		root,
		credentials,
		broadcasts,
		writes,
		order,
		service: createOwnerExecutionService(deps),
		stored: () => stored,
		options: () => options,
		input: () => ({ signal: signal(), expectedIdentity: identity }),
		submit: () => ({
			signal: signal(),
			expectedIdentity: identity,
			expectedWalletAddress: binding.walletAddress,
			mode: "single" as const,
			recipient: address(20),
			amountSol: "0.01",
			scenario: "valid" as const,
		}),
		setPending: (owner = true, fields: Partial<PasskeyWalletTransactionIntent> = {}) => {
			stored = {
				...record(),
				intent: {
					...intent(),
					...fields,
					...(owner
						? {
								ownerExecution: {
									kind: "owner",
									signature: intent().signature,
									binding: record().binding,
								},
							}
						: {}),
				} as PasskeyWalletTransactionIntent,
			};
		},
		setReconcile: (value: typeof reconcile) => {
			reconcile = value;
		},
		changeIdentity: () => {
			currentIdentity = { ...identity, id: "account-b" };
		},
		afterPrompt: (fn: () => void) => {
			afterPrompt = fn;
		},
		afterPersist: (fn: () => void) => {
			afterPersist = fn;
		},
		beforeBroadcast: (fn: () => void) => {
			beforeBroadcast = fn;
		},
		afterRelease: (fn: () => void) => {
			afterRelease = fn;
		},
		failWrite: () => {
			failWrite = true;
		},
		failEvidence: () => {
			failEvidence = true;
		},
	};
}

/** Exercise production execute -> approveRoot -> submit.
 * Only browser credential data, sponsor custody and RPC transport are fixtures.
 */
async function sdkFixture(algorithm = PasskeyWalletAlgorithm.Es256) {
	const f = await fixture(algorithm);
	const payer = await Keypair.generate();
	const program = new PublicKey(f.binding.programAddress);
	const emitted: PasskeyWalletTransactionIntent[] = [];
	const broadcastIntents: PasskeyWalletTransactionIntent[] = [];
	const sent: VersionedTransaction[] = [];
	let confirmationStatus: "confirmed" | "finalized" = "finalized";
	vi.spyOn(Connection.prototype, "getAccountInfo").mockImplementation(async (key) => {
		if (key.equals(program))
			return {
				owner: new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"),
				executable: true,
				data: new Uint8Array(36),
				lamports: 1n,
			} as never;
		if (key.toBase58() === f.binding.walletAddress)
			return { owner: program, executable: false, data: f.root, lamports: 1n } as never;
		throw new Error(`Unexpected SDK account read: ${key.toBase58()}`);
	});
	vi.spyOn(Connection.prototype, "getSlot").mockResolvedValue(10n as never);
	vi.spyOn(Connection.prototype, "getBlockTime").mockResolvedValue(1_800_000_000n as never);
	vi.spyOn(Connection.prototype, "getLatestBlockhash").mockResolvedValue({
		blockhash: address(0),
		lastValidBlockHeight: 99n,
	} as never);
	vi.spyOn(Connection.prototype, "simulateTransaction").mockResolvedValue({
		context: { slot: 10n },
		value: { err: null, logs: [] },
	} as never);
	vi.spyOn(Connection.prototype, "getSignatureStatuses").mockImplementation(async () => ({
		context: { slot: 10n },
		value: [{ slot: 10n, confirmations: 1n, err: null, confirmationStatus }],
	}));
	vi.spyOn(Connection.prototype, "sendRawTransaction").mockImplementation(async (wire) => {
		const saved = f.stored()!.intent!;
		// Causal boundary: no transport may run before the exact signed bytes commit.
		expect(saved.transaction).toEqual(Uint8Array.from(wire));
		expect(saved.requiredCommitment).toBe("finalized");
		expect(saved).toHaveProperty("ownerExecution.kind", "owner");
		sent.push(VersionedTransaction.deserialize(Uint8Array.from(wire)));
		await f.broadcasts();
		return saved.signature;
	});
	vi.mocked(f.deps.createSponsor).mockResolvedValue({
		address: payer.publicKey.toBase58(),
		async signTransaction(wire) {
			const transaction = VersionedTransaction.deserialize(wire);
			await transaction.sign([payer]);
			return transaction.serialize();
		},
	});
	vi.mocked(f.deps.createClient).mockImplementation(async (options) =>
		createPasskeyWalletClient({
			...options,
			beforeTransactionSubmit: async (value) => {
				emitted.push(structuredClone(value));
				await options.beforeTransactionSubmit!(value);
			},
			beforeTransactionBroadcast: async (value) => {
				broadcastIntents.push(structuredClone(value));
				await options.beforeTransactionBroadcast!(value);
			},
		}),
	);
	return {
		...f,
		emitted,
		broadcastIntents,
		sent,
		setConfirmation: (value: typeof confirmationStatus) => {
			confirmationStatus = value;
		},
	};
}

afterEach(() => vi.restoreAllMocks());

describe("current passkey owner execution", () => {
	it("pins Devnet owner sponsor discovery to the authenticated account wallet", async () => {
		const f = await fixture();
		f.deps.network = "devnet";
		Object.assign(f.binding, {
			network: "devnet",
			genesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
		});
		// This checks routing only. The production endpoint's grant-only policy
		// does not sponsor owner transfers, so do not model execution success.
		f.deps.createSponsor = vi.fn(async () => {
			throw new Error("Stopped at the sponsor discovery boundary.");
		});
		expect(await f.service.submit(f.submit())).toMatchObject({
			status: "client-blocked",
			message: "Stopped at the sponsor discovery boundary.",
		});
		expect(f.broadcasts).toHaveLength(0);
		expect(f.deps.createSponsor).toHaveBeenCalledExactlyOnceWith({
			url: `${origin}/api/v1/account/wallet/sponsorship`,
			expectedAccountId: identity.id,
			walletAddress: f.binding.walletAddress,
			signal: expect.any(AbortSignal),
		});
	});
	it.each([
		[PasskeyWalletAlgorithm.Es256, "single"],
		[PasskeyWalletAlgorithm.Es256, "batch"],
		[PasskeyWalletAlgorithm.MlDsa44, "single"],
		[PasskeyWalletAlgorithm.MlDsa44, "batch"],
	] as const)("accepts actual SDK %s %s inline v1 execution intents", async (algorithm, mode) => {
		const f = await sdkFixture(algorithm);
		const result = await f.service.submit({ ...f.submit(), mode });
		expect(result.status).toBe("finalized");
		expect(f.emitted).toHaveLength(1);
		expect(f.emitted[0]).toMatchObject({ kind: "execute", requiredCommitment: "confirmed" });
		expect(f.broadcastIntents).toEqual(f.emitted);
		expect(result.signature).toBe(f.emitted[0]!.signature);
		expect(f.writes[0]!.intent).toMatchObject({
			...f.emitted[0],
			requiredCommitment: "finalized",
		});
		expect(f.sent).toHaveLength(1);
		expect(f.sent[0]!.version).toBe(1);
		const rootInstruction = f.sent[0]!.message.compiledInstructions.at(-1)!;
		expect(f.sent[0]!.message.staticAccountKeys[rootInstruction.programIdIndex]!.toBase58()).toBe(
			f.binding.programAddress,
		);
		expect(rootInstruction.data[0]).toBe(0x80 | 10);
		expect(f.order).toEqual(["prompt", "persist", "broadcast", "persist"]);
		expect(f.stored()!.intent).toBeUndefined();
	});
	it("retains actual SDK confirmed execution until finality; retries only reconcile", async () => {
		const f = await sdkFixture();
		f.setConfirmation("confirmed");
		const first = await f.service.submit(f.submit());
		expect(first.status).toBe("unknown");
		expect(f.stored()!.intent?.requiredCommitment).toBe("finalized");
		const pending = await f.service.submit(f.submit());
		expect(pending.status).toBe("unknown");
		expect(pending.signature).toBe(first.signature);
		f.setConfirmation("finalized");
		const final = await f.service.submit(f.submit());
		expect(final.status).toBe("finalized");
		expect(final.signature).toBe(first.signature);
		expect(f.stored()!.intent).toBeUndefined();
		expect(f.emitted).toHaveLength(1);
		expect(f.credentials.get).toHaveBeenCalledOnce();
		expect(f.broadcasts).toHaveBeenCalledOnce();
		expect(f.deps.createSponsor).toHaveBeenCalledOnce();
	});
	it.each(["persist", "account"])(
		"blocks actual SDK broadcast when the %s boundary fails",
		async (boundary) => {
			const f = await sdkFixture();
			if (boundary === "persist") f.failWrite();
			else f.afterPersist(f.changeIdentity);
			const result = await f.service.submit(f.submit());
			expect(result.status).toBe("unknown");
			expect(f.emitted).toHaveLength(1);
			expect(f.sent).toHaveLength(0);
			expect(f.broadcasts).not.toHaveBeenCalled();
		},
	);
	it("lists safe root metadata without storage, SDK, RPC, prompts or signing", async () => {
		const f = await fixture();
		const result = await f.service.current(f.input());
		expect(result).toEqual({
			kind: "owner",
			label: "Current passkey account",
			signerAddress: f.binding.walletAddress,
			walletAddress: f.binding.walletAddress,
			vaultAddress: f.binding.address,
			algorithm: "es256",
		});
		expect(f.deps.store.read).not.toHaveBeenCalled();
		expect(f.deps.fetch).not.toHaveBeenCalled();
		expect(f.deps.createClient).not.toHaveBeenCalled();
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.credentials.create).not.toHaveBeenCalled();
	});
	it("refreshes the actual root and vault without prompts, sponsorship or writes", async () => {
		const f = await fixture();
		const result = await f.service.refresh(f.input());
		expect(result).toMatchObject({
			kind: "owner",
			status: "active",
			executable: true,
			walletNonce: 1n,
			balanceLamports: 20_000_000_000n,
			observedSlot: 10n,
		});
		expect(f.writes).toHaveLength(0);
		expect(f.deps.createSponsor).not.toHaveBeenCalled();
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.credentials.create).not.toHaveBeenCalled();
		expect(f.client.execute).not.toHaveBeenCalled();
		await expect(
			f.options().requestAssertion!({
				challenge: new Uint8Array(32),
				rpId: f.binding.rpId,
				origin,
			}),
		).rejects.toThrow("only reads");
	});
	it.each(["single", "batch"] as const)(
		"executes %s with explicit owner authorization and a durable shared journal",
		async (mode) => {
			const f = await fixture();
			const result = await f.service.submit({ ...f.submit(), mode });
			expect(result.status).toBe("finalized");
			expect(result.kind).toBe("owner");
			expect(result.cpiPrograms).toEqual([SystemProgram.programId.toBase58()]);
			expect(f.order).toEqual(["prompt", "persist", "broadcast", "persist"]);
			const call = vi.mocked(f.client.execute).mock.calls[0]![0];
			expect(call.authorization).toEqual({ kind: "owner" });
			expect(call.instructions).toHaveLength(mode === "single" ? 1 : 2);
			for (const instruction of call.instructions) {
				expect(instruction.programId.toBase58()).toBe(SystemProgram.programId.toBase58());
				expect(instruction.keys[0]!.pubkey.toBase58()).toBe(f.binding.address);
			}
			expect(f.writes[0]!.completed).toEqual({});
			expect(f.writes[0]!.intent).not.toHaveProperty("execution");
			expect(f.writes[0]!.intent).toHaveProperty("ownerExecution.kind", "owner");
			expect(f.stored()!.intent).toBeUndefined();
			expect(f.deps.lock).toHaveBeenCalledWith(
				expect.stringContaining("vegakey-account-program-grant:"),
				expect.any(AbortSignal),
				expect.any(Function),
			);
			expect(f.credentials.create).not.toHaveBeenCalled();
			expect(f.deps.createDelegate).not.toHaveBeenCalled();
		},
	);
	it("preserves existing legacy ML-DSA root credential routing", async () => {
		const f = await fixture(PasskeyWalletAlgorithm.MlDsa44);
		const result = await f.service.submit(f.submit());
		expect(result.status).toBe("finalized");
		expect(f.options().algorithm).toBe("ml-dsa-44");
		expect(f.credentials.get).toHaveBeenCalledOnce();
		expect(f.credentials.create).not.toHaveBeenCalled();
	});
	it.each(["over-budget", "wrong-recipient", "stale", "wrong-signer"])(
		"rejects grant-only %s scenarios before any signer or RPC access",
		async (scenario) => {
			const f = await fixture();
			const result = await f.service.submit({ ...f.submit(), scenario } as never);
			expect(result.status).toBe("client-blocked");
			expect(f.deps.fetch).not.toHaveBeenCalled();
			expect(f.client.execute).not.toHaveBeenCalled();
			expect(f.credentials.get).not.toHaveBeenCalled();
		},
	);
	it.each(["0", "-1", "1.0000000001", "NaN", "18446744074"])(
		"rejects invalid amount %s before prompting",
		async (amountSol) => {
			const f = await fixture();
			expect((await f.service.submit({ ...f.submit(), amountSol })).status).toBe("client-blocked");
			expect(f.client.execute).not.toHaveBeenCalled();
		},
	);
	it("blocks insufficient balances and batch overflow before prompting", async () => {
		const f = await fixture();
		expect((await f.service.submit({ ...f.submit(), amountSol: "21" })).status).toBe(
			"client-blocked",
		);
		expect(
			(await f.service.submit({ ...f.submit(), mode: "batch", amountSol: "18446744073" })).status,
		).toBe("client-blocked");
		expect(f.credentials.get).not.toHaveBeenCalled();
	});
	it.each(["prompt", "persist", "broadcast"])(
		"blocks account changes at the %s boundary",
		async (boundary) => {
			const f = await fixture();
			if (boundary === "prompt") f.afterPrompt(f.changeIdentity);
			if (boundary === "persist") f.afterPersist(f.changeIdentity);
			if (boundary === "broadcast") f.beforeBroadcast(f.changeIdentity);
			const result = await f.service.submit(f.submit());
			expect(["client-blocked", "unknown"]).toContain(result.status);
			expect(f.broadcasts).not.toHaveBeenCalled();
			expect(f.stored()?.intent !== undefined).toBe(boundary !== "prompt");
			expect(result.after).toBeUndefined();
			expect(result.before).toBeUndefined();
		},
	);
	it.each(["root", "network", "origin", "RPC"])(
		"blocks a changed %s before broadcast and retains its receipt",
		async (field) => {
			const f = await fixture();
			f.beforeBroadcast(() => {
				if (field === "root") f.binding.passkeyId = "different-root";
				if (field === "network") f.deps.network = "devnet";
				if (field === "origin") f.deps.origin = "https://other.vegakey.localhost";
				if (field === "RPC") f.deps.rpcUrl = "https://other.invalid";
			});
			const result = await f.service.submit(f.submit());
			expect(result.status).toBe("unknown");
			expect(f.broadcasts).not.toHaveBeenCalled();
			expect(f.stored()?.intent).toBeDefined();
		},
	);
	it("rejects metadata publication after identity changes during lock release", async () => {
		const f = await fixture();
		f.afterRelease(f.changeIdentity);
		await expect(f.service.refresh(f.input())).rejects.toThrow("changed");
	});
	it("prevents broadcast when strict persistence fails", async () => {
		const f = await fixture();
		f.failWrite();
		const result = await f.service.submit(f.submit());
		expect(result.status).toBe("unknown");
		expect(f.broadcasts).not.toHaveBeenCalled();
		expect(f.stored()).toBeNull();
		expect(f.client.reconcileTransaction).not.toHaveBeenCalled();
	});
	it("pins the wallet rendered in the draft before SDK construction or any prompt", async () => {
		const f = await fixture();
		const result = await f.service.submit({ ...f.submit(), expectedWalletAddress: address(77) });
		expect(result.status).toBe("client-blocked");
		expect(result.message).toContain("changed");
		expect(f.deps.createClient).not.toHaveBeenCalled();
		expect(f.deps.createSponsor).not.toHaveBeenCalled();
		expect(f.deps.fetch).not.toHaveBeenCalled();
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.writes).toHaveLength(0);
	});
	it("returns the established public receipt if account changes after receipt deletion commits", async () => {
		const f = await fixture();
		f.afterPersist(() => {
			if (f.writes.length === 2) f.changeIdentity();
		});
		const result = await f.service.submit(f.submit());
		expect(result.status).toBe("finalized");
		expect(result.signature).toBe(intent().signature);
		expect(result.before).toBeUndefined();
		expect(result.after).toBeUndefined();
		expect(result.logs).toEqual([]);
		expect(f.stored()!.intent).toBeUndefined();
		expect(f.broadcasts).toHaveBeenCalledOnce();
	});
	it("keeps pending owner transactions and never signs again on retry", async () => {
		const f = await fixture();
		f.setPending();
		f.setReconcile("pending");
		const result = await f.service.submit(f.submit());
		expect(result.status).toBe("unknown");
		expect(result.signature).toBe(intent().signature);
		expect(f.credentials.get).not.toHaveBeenCalled();
		expect(f.client.execute).not.toHaveBeenCalled();
		expect(f.writes).toHaveLength(0);
		expect(f.deps.createSponsor).not.toHaveBeenCalled();
	});
	it.each(["confirmed", "failed"] as const)(
		"reports retained %s owner receipts before any new action",
		async (status) => {
			const f = await fixture();
			f.setPending();
			f.setReconcile(status);
			const result = await f.service.submit(f.submit());
			expect(result.status).toBe("finalized");
			expect(f.stored()!.intent).toBeUndefined();
			expect(f.client.execute).not.toHaveBeenCalled();
			expect(f.credentials.get).not.toHaveBeenCalled();
			expect(f.client.reconcileTransaction).toHaveBeenCalledWith(
				expect.objectContaining({ requiredCommitment: "finalized" }),
			);
		},
	);
	it("refresh reports a retained receipt without acknowledging it or prompting", async () => {
		const f = await fixture();
		f.setPending();
		const read = await f.service.refresh(f.input());
		expect(read.receipt?.status).toBe("finalized");
		expect(f.stored()!.intent).toBeDefined();
		expect(f.writes).toHaveLength(0);
		expect(f.credentials.get).not.toHaveBeenCalled();
	});
	it("does not attribute or clear another grant's journal even when its signature is terminal", async () => {
		const f = await fixture();
		f.setPending(false);
		const result = await f.service.submit(f.submit());
		expect(result.status).toBe("unknown");
		expect(result.before).toBeUndefined();
		expect(result.after).toBeUndefined();
		expect(f.stored()!.intent).toBeDefined();
		expect(f.writes).toHaveLength(0);
		expect(f.client.execute).not.toHaveBeenCalled();
	});
	it.each(["binding", "signature", "grant-marker", "enrollment-kind"])(
		"does not recover a foreign owner journal with a different %s",
		async (field) => {
			const f = await fixture();
			f.setPending();
			const saved = f.stored()!.intent as PasskeyWalletTransactionIntent & {
				ownerExecution: { kind: "owner"; signature: string; binding: string };
				execution?: object;
			};
			if (field === "binding") saved.ownerExecution.binding = "other-account";
			if (field === "signature") saved.ownerExecution.signature = "other-signature";
			if (field === "grant-marker") saved.execution = {};
			if (field === "enrollment-kind") f.setPending(true, { kind: "enrollScopedSigner" });
			const result = await f.service.submit(f.submit());
			expect(result.status).toBe("unknown");
			expect(f.stored()!.intent).toBeDefined();
			expect(f.writes).toHaveLength(0);
			expect(f.client.reconcileTransaction).not.toHaveBeenCalled();
			expect(f.client.execute).not.toHaveBeenCalled();
			expect(f.credentials.get).not.toHaveBeenCalled();
			expect(f.deps.createSponsor).not.toHaveBeenCalled();
		},
	);
	it.each([
		{ kind: "grant" },
		{ requiredCommitment: "processed" },
		{ execution: {} },
		{ ownerExecution: {} },
	])("rejects an unexpected SDK journal before persistence: %j", async (fields) => {
		const f = await fixture();
		vi.mocked(f.client.execute).mockImplementation(async () => {
			await f.options().beforeTransactionSubmit!({ ...intent(), ...fields } as never);
			return f.broadcasts();
		});
		const result = await f.service.submit(f.submit());
		expect(result.status).toBe("client-blocked");
		expect(result.message).toBe("Unexpected owner transaction journal.");
		expect(f.writes).toHaveLength(0);
		expect(f.broadcasts).not.toHaveBeenCalled();
	});
	it.each([
		{ kind: "grant" },
		{ requiredCommitment: "finalized" },
		{ lastValidBlockHeight: 100n },
		{ transaction: Uint8Array.of(9) },
		{ signature: "different-signature" },
	])("rejects SDK broadcast changes from its original intent: %o", async (fields) => {
		const f = await fixture();
		f.setReconcile("pending");
		vi.mocked(f.client.execute).mockImplementation(async () => {
			await f.options().beforeTransactionSubmit!(intent());
			await f.options().beforeTransactionBroadcast!({ ...intent(), ...fields } as never);
			return f.broadcasts();
		});
		const result = await f.service.submit(f.submit());
		expect(result.status).toBe("unknown");
		expect(f.writes).toHaveLength(1);
		expect(f.stored()!.intent?.requiredCommitment).toBe("finalized");
		expect(f.broadcasts).not.toHaveBeenCalled();
	});
	it("retains final owner evidence on failed transaction reads; retry cannot create a second transfer", async () => {
		const f = await fixture();
		f.failEvidence();
		const first = await f.service.submit(f.submit());
		expect(first.status).toBe("finalized");
		expect(f.stored()!.intent).toBeDefined();
		const second = await f.service.submit(f.submit());
		expect(second.signature).toBe(first.signature);
		expect(f.client.execute).toHaveBeenCalledOnce();
		expect(f.broadcasts).toHaveBeenCalledOnce();
	});
	it("rejects wrong finalized root identity and nonce exhaustion without prompting", async () => {
		const f = await fixture();
		f.root[384] = 3;
		await expect(f.service.refresh(f.input())).rejects.toThrow("root differs");
		f.root[384] = 2;
		new DataView(f.root.buffer).setBigUint64(16, (1n << 64n) - 1n, true);
		expect((await f.service.submit(f.submit())).status).toBe("client-blocked");
		expect(f.credentials.get).not.toHaveBeenCalled();
	});
	it("rejects an expected-account mismatch or already aborted input before credential access", async () => {
		const f = await fixture();
		await expect(
			f.service.current({ ...f.input(), expectedIdentity: { ...identity, id: "other" } }),
		).rejects.toThrow("changed");
		const abort = new AbortController();
		abort.abort();
		await expect(f.service.refresh({ signal: abort.signal })).rejects.toThrow();
		expect(f.credentials.get).not.toHaveBeenCalled();
	});
});
