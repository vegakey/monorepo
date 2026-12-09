import { PasskeyWalletAlgorithm } from "../src/passkey-wallet";
// @vitest-environment node
import {
	Connection,
	Keypair,
	PublicKey,
	SystemProgram,
	TransactionMessage,
	VersionedTransaction,
} from "@solana/web3.js";
import { getBase58Decoder } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as walletClient from "../src/passkey-wallet-client";
import { createAgentWalletKey } from "../src/agent-wallet";
import { normalizePasskeyWalletEs256Signature } from "../src/passkey-wallet";
import {
	type PasskeyWalletClientOptions,
	type PasskeyWalletPermissionSnapshot,
} from "../src/passkey-wallet-client";
import {
	derivePasskeyWalletPermissionAddresses,
	encodePasskeyWalletPermissionPolicy,
	hashPasskeyWalletPermissionPolicy,
	permissions,
} from "../src/passkey-wallet/permissions";
import {
	createVegakeyWalletSessionClient,
	type NativeWalletSessionOptions,
	type NativeWalletSessionRecord,
	type NativeWalletGrantBinding,
} from "../src/wallet-session";
import {
	WalletSessionDeviceError,
	createWalletSessionDeviceTransport,
	type WalletSessionDeviceTransport,
} from "../src/wallet-session-device";
import type { NativeWalletSessionStore } from "../src/wallet-session-storage";
import { createNativeWalletSessionStore } from "../src/wallet-session-storage";

const origin = "https://app.example.com",
	accountOrigin = "https://account.example.com";
const genesisHash = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const keys = await Promise.all(Array.from({ length: 5 }, () => Keypair.generate()));
const [payer, program, wallet, vault, signer] = keys as [
	Keypair,
	Keypair,
	Keypair,
	Keypair,
	Keypair,
];
const root = createAgentWalletKey("Root");
const policy = permissions.transfers({
	validUntil: 2_000_000_000n,
	nativeSol: { total: 100n },
	maxTransactions: 3,
});
const encoded = encodePasskeyWalletPermissionPolicy(policy);
const policyBase64 = Buffer.from(encoded).toString("base64");
const policyHash = Buffer.from(await hashPasskeyWalletPermissionPolicy(encoded)).toString("hex");
const pdas = await derivePasskeyWalletPermissionAddresses({
	programAddress: program.publicKey.toBytes(),
	walletAddress: wallet.publicKey.toBytes(),
	signerAddress: signer.publicKey.toBytes(),
});
const challenge = {
	challengeId: "5ddce428-4590-40bb-a763-72cc6171636d",
	deviceCode: "A".repeat(43),
	userCode: "ABCD-EFGH",
	verificationUri: `${accountOrigin}/agents`,
	verificationUriComplete: `${accountOrigin}/agents#device=ABCD-EFGH`,
	expiresAt: 2_000_000_000_000,
	interval: 1,
};
function binding(publicKey: string): NativeWalletGrantBinding {
	return {
		version: 1,
		name: "Browser",
		publicKey,
		signerAddress: signer.publicKey.toBase58(),
		policyAddress: new PublicKey(pdas.policyAddress).toBase58(),
		policyBase64,
		policyHash,
		wallet: {
			walletAddress: wallet.publicKey.toBase58(),
			address: vault.publicKey.toBase58(),
			programAddress: program.publicKey.toBase58(),
			genesisHash,
			domain: Buffer.alloc(32, 1).toString("base64"),
			publicKey: root.publicKey,
			algorithm: PasskeyWalletAlgorithm.Es256,
			rpId: "example.com",
			origins: [origin],
			network: "devnet",
		},
	};
}
function snapshot(b: NativeWalletGrantBinding): PasskeyWalletPermissionSnapshot {
	return {
		signer: {
			signerAddress: b.signerAddress,
			status: "active",
			algorithm: PasskeyWalletAlgorithm.Es256,
			publicKey: Buffer.from(b.publicKey, "base64"),
			policyAddress: new PublicKey(b.policyAddress).toBytes(),
		},
		permission: { status: "active", policy, policyHash: Buffer.from(policyHash, "hex") },
		policyAddress: b.policyAddress,
		controlAddress: new PublicKey(pdas.controlAddress).toBase58(),
		controlEpoch: 0n,
		chainTime: 1n,
		observedSlot: 1n,
		walletNonce: 0n,
		executable: true,
	} as unknown as PasskeyWalletPermissionSnapshot;
}
async function signedIntent() {
	const message = new TransactionMessage({
		payerKey: payer.publicKey,
		recentBlockhash: genesisHash as TransactionMessage["recentBlockhash"],
		instructions: [
			SystemProgram.transfer({
				fromPubkey: payer.publicKey,
				toPubkey: vault.publicKey,
				lamports: 1n,
			}),
		],
	});
	const transaction = new VersionedTransaction(
		message.compileToV1Message({
			computeUnitLimit: 1_400_000,
			loadedAccountsDataSizeLimit: 67_108_864,
			priorityFeeLamports: 0n,
		}),
	);
	await transaction.sign([payer]);
	return {
		kind: "execute" as const,
		signature: getBase58Decoder().decode(transaction.signatures[0]!),
		transaction: transaction.serialize(),
		requiredCommitment: "finalized" as const,
		lastValidBlockHeight: 50n,
	};
}
function fixture() {
	let saved: NativeWalletSessionRecord | null = null,
		locked = false;
	let selected: NativeWalletGrantBinding | undefined, clientOptions: PasskeyWalletClientOptions;
	const events: string[] = [];
	const store: NativeWalletSessionStore<NativeWalletSessionRecord> = {
		read: vi.fn(async () => structuredClone(saved)),
		write: vi.fn(async (_scope, value) => {
			events.push(value.approval ? "import" : value.challenge ? "challenge" : "key");
			saved = structuredClone(value);
		}),
		async withLock(_scope, run) {
			if (locked) throw new Error("locked");
			locked = true;
			try {
				return await run();
			} finally {
				locked = false;
			}
		},
	};
	const popup = {
		closed: false,
		navigate: vi.fn(() => {
			events.push("navigate");
		}),
		close: vi.fn(),
	};
	const transport: WalletSessionDeviceTransport = {
		start: vi.fn(async (input) => {
			events.push("start");
			selected = binding(input.request.publicKey);
			return challenge;
		}),
		poll: vi.fn(async () => {
			events.push("poll");
			return {
				status: "confirmed" as const,
				deliveryId: "delivery",
				result: { ...selected!, wallet: { ...selected!.wallet, accountId: "account-1" } },
			};
		}),
		cancel: vi.fn(async () => {}),
		acknowledge: vi.fn(async () => {
			expect(saved?.approval).toBeDefined();
			events.push("ack");
		}),
	};
	const native = {
		vaultAddress: vault.publicKey.toBase58(),
		walletStateAddress: wallet.publicKey.toBase58(),
		getPermissionGrant: vi.fn(async () => snapshot(selected!)),
		activateSigner: vi.fn(async (_input: unknown) => undefined),
		execute: vi.fn(async (input: walletClient.PasskeyWalletExecuteOptions) => {
			expect(input.authorization).toMatchObject({
				kind: "grant",
				proof: { kind: "signature", signer: { signerAddress: signer.publicKey.toBase58() } },
			});
			return "signature";
		}),
		preflight: vi.fn(async () => ({ allowed: true })),
		reconcileTransaction: vi.fn(async () => "confirmed" as "pending" | "confirmed" | "failed"),
	};
	vi.spyOn(walletClient, "createPasskeyWalletClient").mockImplementation(async (options) => {
		clientOptions = options;
		return native as never;
	});
	const options: NativeWalletSessionOptions = {
		scope: "example",
		name: "Browser",
		accountOrigin,
		origin,
		rpcUrl: "http://127.0.0.1:8899",
		genesisHash,
		programAddress: program.publicKey.toBase58(),
		payer,
		expectedAccountId: "account-1",
		store,
		approval: transport,
		openPopup: () => {
			events.push("popup");
			return popup;
		},
	};
	return {
		options,
		events,
		store,
		transport,
		popup,
		native,
		get saved() {
			return saved;
		},
		get clientOptions() {
			return clientOptions!;
		},
	};
}
const clients: ReturnType<typeof createVegakeyWalletSessionClient>[] = [];
function client(options: NativeWalletSessionOptions) {
	const c = createVegakeyWalletSessionClient(options);
	clients.push(c);
	return c;
}
beforeEach(() => {
	vi.spyOn(Connection.prototype, "getGenesisHash").mockResolvedValue(
		genesisHash as Awaited<ReturnType<Connection["getGenesisHash"]>>,
	);
});
afterEach(() => {
	for (const c of clients.splice(0)) c.close();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("native browser wallet sessions", () => {
	it.each(["snapshot", "disconnect"])(
		"retains finalized success after a later %s failure",
		async (failure) => {
			const f = fixture(),
				c = client(f.options);
			await c.authorize({ policy });
			const intent = await signedIntent();
			f.native.execute.mockImplementationOnce(async () => {
				await f.clientOptions.beforeTransactionSubmit!(intent);
				return intent.signature;
			});
			if (failure === "snapshot") {
				const read = f.native.getPermissionGrant.getMockImplementation()!;
				f.native.getPermissionGrant
					.mockResolvedValueOnce(await read())
					.mockRejectedValueOnce(new Error("snapshot offline"));
			} else
				c.subscribe(() => {
					if (c.getState().operation?.stage === "confirmed") c.disconnect();
				});
			const input = {
				operationId: "terminal",
				recipient: payer.publicKey.toBase58(),
				lamports: 1n,
			};
			await expect(c.transfer(input)).rejects.toMatchObject({
				code: "OPERATION_REFRESH_UNAVAILABLE",
				stage: "confirmed",
				operationId: "terminal",
			});
			expect(f.saved!.operations.terminal).toMatchObject({
				status: "confirmed",
				signature: intent.signature,
			});
			expect(f.saved!.journal).toBeUndefined();
			const restored = client(f.options);
			expect((await restored.operations.get("terminal"))!.getState()).toMatchObject({
				stage: "confirmed",
				signature: intent.signature,
			});
			expect(await restored.transfer(input)).toBe(intent.signature);
			expect(f.native.execute).toHaveBeenCalledOnce();
		},
	);
	it("retains the signed journal when terminal-result persistence fails", async () => {
		const f = fixture(),
			c = client(f.options);
		await c.authorize({ policy });
		const intent = await signedIntent();
		f.native.execute.mockImplementationOnce(async () => {
			await f.clientOptions.beforeTransactionSubmit!(intent);
			vi.mocked(f.store.write).mockRejectedValueOnce(new Error("terminal storage offline"));
			return intent.signature;
		});
		await expect(
			c.transfer({ operationId: "persist", recipient: payer.publicKey.toBase58(), lamports: 1n }),
		).rejects.toMatchObject({ code: "TRANSACTION_UNRESOLVED", stage: "signed" });
		expect(f.saved!.journal?.signature).toBe(intent.signature);
		expect((await c.operations.get("persist"))!.getState().stage).toBe("signed");
		expect((await c.reconcile())!.outcome).toBe("confirmed");
		expect(f.native.execute).toHaveBeenCalledOnce();
	});

	it("restores a pending authorization in read-only mode without polling or writing", async () => {
		const f = fixture(),
			c = client(f.options);
		vi.mocked(f.transport.poll).mockRejectedValueOnce(new Error("offline"));
		await expect(c.authorize({ policy })).rejects.toThrow();
		const polls = vi.mocked(f.transport.poll).mock.calls.length,
			writes = vi.mocked(f.store.write).mock.calls.length;
		const restored = client(f.options);
		expect(await restored.restore({ readOnly: true })).toBeNull();
		expect(restored.getState().status).toBe("pending");
		expect(f.transport.poll).toHaveBeenCalledTimes(polls);
		expect(f.transport.acknowledge).not.toHaveBeenCalled();
		expect(f.store.write).toHaveBeenCalledTimes(writes);
		expect(f.saved!.challenge).toBeDefined();
	});
	it("restores an imported grant in read-only mode without acknowledging lost delivery", async () => {
		const f = fixture(),
			c = client(f.options);
		vi.mocked(f.transport.acknowledge).mockRejectedValueOnce(new Error("lost ack"));
		await expect(c.authorize({ policy })).rejects.toThrow();
		const writes = vi.mocked(f.store.write).mock.calls.length;
		const restored = client(f.options);
		await restored.restore({ readOnly: true });
		expect(restored.getState().status).toBe("active");
		expect(f.transport.acknowledge).toHaveBeenCalledOnce();
		expect(f.store.write).toHaveBeenCalledTimes(writes);
		expect(f.saved!.challenge).toBeDefined();
		expect(f.native.activateSigner).not.toHaveBeenCalled();
		expect(f.native.execute).not.toHaveBeenCalled();
	});

	it("close aborts operation waiting and disposes wait timers while retaining signed recovery", async () => {
		const f = fixture(),
			c = client(f.options);
		await c.authorize({ policy });
		const intent = await signedIntent();
		f.native.execute.mockImplementationOnce(async () => {
			await f.clientOptions.beforeTransactionSubmit!(intent);
			throw new Error("unknown");
		});
		const operation = await c.operations.transfer({
			operationId: "dispose",
			recipient: payer.publicKey.toBase58(),
			lamports: 1n,
		});
		await new Promise((resolve) => setTimeout(resolve, 0));
		vi.useFakeTimers();
		try {
			const waiting = operation.wait();
			c.close();
			await expect(waiting).rejects.toMatchObject({
				code: "OPERATION_WAIT_ABORTED",
				operationId: "dispose",
			});
			expect(vi.getTimerCount()).toBe(0);
			expect(f.saved!.journal).toBeDefined();
			expect(f.native.execute).toHaveBeenCalledOnce();
		} finally {
			vi.useRealTimers();
		}
	});

	it("wait polls exact history to a terminal outcome and times out with a recovery handle", async () => {
		const f = fixture(),
			c = client(f.options);
		await c.authorize({ policy });
		const intent = await signedIntent();
		f.native.execute.mockImplementationOnce(async () => {
			await f.clientOptions.beforeTransactionSubmit!(intent);
			throw new Error("unknown");
		});
		const operation = await c.operations.transfer({
			operationId: "polling",
			recipient: payer.publicKey.toBase58(),
			lamports: 1n,
		});
		f.native.reconcileTransaction.mockResolvedValue("pending");
		await expect(operation.wait({ timeoutMs: 20, pollIntervalMs: 1 })).rejects.toMatchObject({
			code: "OPERATION_PENDING",
			operationId: "polling",
			recoveryAction: "reconcile",
			recoveryHandle: expect.objectContaining({ operationId: "polling" }),
		});
		expect(f.saved!.journal).toBeDefined();
		f.native.reconcileTransaction
			.mockResolvedValueOnce("pending")
			.mockResolvedValueOnce("confirmed");
		expect((await operation.wait({ timeoutMs: 1000, pollIntervalMs: 1 })).outcome).toBe(
			"confirmed",
		);
		expect(f.native.execute).toHaveBeenCalledOnce();
	});

	it("preflights explicit token accounts before signing and never creates token accounts", async () => {
		const f = fixture(),
			c = client(f.options);
		await c.authorize({ policy });
		const input = {
			operationId: "token",
			programAddress: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
			mint: program.publicKey.toBase58(),
			source: vault.publicKey.toBase58(),
			destination: payer.publicKey.toBase58(),
			amount: 1n,
			decimals: 6,
		};
		f.native.preflight.mockResolvedValueOnce({
			allowed: false,
			reason: "TRANSFER_NOT_ALLOWED",
		} as never);
		await expect(c.transferToken(input)).rejects.toMatchObject({
			code: "TRANSFER_NOT_ALLOWED",
			operationId: "token",
		});
		expect(f.native.execute).not.toHaveBeenCalled();
		await c.transferToken(input);
		const call = f.native.execute.mock.calls[0]![0];
		expect(call.instructions).toHaveLength(1);
		expect(call.instructions[0]!.data[0]).toBe(12);
		expect(call.instructions[0]!.keys).toHaveLength(4);
		expect(f.native.activateSigner).not.toHaveBeenCalled();
	});
	it("uses trusted deployment declarations before approval work", async () => {
		const f = fixture();
		const { rpcUrl, genesisHash: deploymentGenesisHash, programAddress, ...rest } = f.options;
		expect(() =>
			client({
				...rest,
				deployment: {
					rpcUrl: rpcUrl!,
					genesisHash: deploymentGenesisHash!,
					programAddress: programAddress!,
					capabilities: {
						policyVersions: [2],
						algorithms: ["es256"],
						proofTransports: ["inline"],
						transactionVersions: [1],
						networks: ["devnet"],
					},
				},
			} as NativeWalletSessionOptions),
		).toThrow("policy version");
		expect(f.events).toEqual([]);
	});

	it("rejects native request policy versions before opening a popup or creating a key", async () => {
		const f = fixture(),
			c = client(f.options);
		await expect(
			c.authorize({ policy: { ...policy, version: 2 } as unknown as typeof policy }),
		).rejects.toThrow();
		expect(f.events).toEqual([]);
		expect(f.store.write).not.toHaveBeenCalled();
		expect(f.transport.start).not.toHaveBeenCalled();
	});
	it("publishes a signed operation immediately and reloads a read-only durable handle", async () => {
		const f = fixture(),
			c = client(f.options);
		await c.authorize({ policy });
		const intent = await signedIntent();
		let journaled!: () => void, release!: () => void;
		const entered = new Promise<void>((resolve) => {
			journaled = resolve;
		});
		const blocked = new Promise<void>((resolve) => {
			release = resolve;
		});
		f.native.execute.mockImplementationOnce(async () => {
			await f.clientOptions.beforeTransactionSubmit!(intent);
			journaled();
			await blocked;
			throw new Error("lost response");
		});
		const operation = await c.operations.transfer({
			operationId: "durable",
			recipient: payer.publicKey.toBase58(),
			lamports: 2n,
		});
		await entered;
		expect(operation.getState()).toEqual({
			operationId: "durable",
			kind: "execute",
			stage: "signed",
			outcome: "pending",
			signature: intent.signature,
		});
		expect(c.getState()).toMatchObject({
			needsReconciliation: true,
			operation: operation.getState(),
		});
		expect(operation.getState()).not.toHaveProperty("transaction");
		release();
		await new Promise((resolve) => setTimeout(resolve, 0));
		f.native.reconcileTransaction.mockResolvedValueOnce("pending");
		expect((await operation.reconcile()).outcome).toBe("pending");
		const loaded = await client(f.options).operations.get("durable");
		expect(loaded?.getState()).toEqual(operation.getState());
		await expect(
			c.transfer({ operationId: "another", recipient: payer.publicKey.toBase58(), lamports: 2n }),
		).rejects.toMatchObject({
			code: "OPERATION_UNRESOLVED",
			operationId: "durable",
			recoveryAction: "reconcile",
		});
		await expect(c.preflight({ instructions: [] })).rejects.toMatchObject({
			code: "NEEDS_RECONCILIATION",
			operationId: "durable",
			recoveryAction: "reconcile",
		});
		expect(f.native.preflight).not.toHaveBeenCalled();
		const reads = f.native.getPermissionGrant.mock.calls.length;
		expect((await loaded!.reconcile()).outcome).toBe("confirmed");
		expect(f.native.getPermissionGrant.mock.calls.length).toBeGreaterThan(reads);
		expect(f.native.reconcileTransaction).toHaveBeenCalledWith(
			expect.objectContaining({ requiredCommitment: "finalized", signature: intent.signature }),
		);
		expect(f.native.execute).toHaveBeenCalledOnce();
		expect((await c.operations.get("durable"))!.getState().stage).toBe("confirmed");
	});
	it("never signs an interrupted prepared operation again and requires explicit reconciliation", async () => {
		const f = fixture(),
			c = client(f.options);
		await c.authorize({ policy });
		f.saved!.operations.interrupted = { fingerprint: "original", status: "prepared" };
		await expect(c.activate({ operationId: "next" })).rejects.toMatchObject({
			code: "OPERATION_UNRESOLVED",
		});
		const operation = await c.operations.get("interrupted");
		expect((await operation!.reconcile()).stage).toBe("failed");
		expect(f.native.activateSigner).not.toHaveBeenCalled();
	});
	it("restarts terminal approval only after server cancellation confirms it is safe", async () => {
		const f = fixture(),
			c = client(f.options);
		vi.mocked(f.transport.poll).mockRejectedValueOnce(
			new WalletSessionDeviceError("device_expired", undefined, "awaiting"),
		);
		await expect(c.authorize({ policy })).rejects.toMatchObject({
			code: "device_expired",
			stage: "awaiting",
			recoveryAction: "restart",
		});
		expect(f.saved!.challenge).toBeDefined();
		vi.mocked(f.transport.cancel!).mockRejectedValueOnce(
			new WalletSessionDeviceError("device_expired", undefined, "awaiting"),
		);
		await c.restartAuthorization({ policy });
		expect(f.transport.start).toHaveBeenCalledTimes(2);
		expect(f.native.activateSigner).not.toHaveBeenCalled();
	});
	it("retains committed or uncertain approvals when cancellation cannot prove a terminal request", async () => {
		for (const error of [
			new WalletSessionDeviceError("device_expired", undefined, "committed"),
			new Error("network lost"),
		]) {
			const f = fixture(),
				c = client(f.options);
			vi.mocked(f.transport.poll).mockRejectedValueOnce(error);
			await expect(c.authorize({ policy })).rejects.toThrow();
			vi.mocked(f.transport.cancel!).mockRejectedValueOnce(error);
			await expect(c.restartAuthorization({ policy })).rejects.toMatchObject({
				stage: "committed",
				recoveryAction: "restore",
			});
			expect(f.saved!.challenge).toBeDefined();
			expect(f.transport.start).toHaveBeenCalledOnce();
		}
	});
	it("copies SOL request inputs before storage and signs the original exact request", async () => {
		const f = fixture(),
			c = client(f.options);
		await c.authorize({ policy });
		const input = { operationId: "copy", recipient: payer.publicKey.toBase58(), lamports: 2n };
		const result = c.transfer(input);
		input.lamports = 8n;
		input.operationId = "changed";
		await result;
		expect(f.saved!.operations.copy).toBeDefined();
		expect(f.saved!.operations.changed).toBeUndefined();
		const ix = f.native.execute.mock.calls[0]![0] as unknown as {
			instructions: { data: Uint8Array }[];
		};
		expect(Buffer.from(ix.instructions[0]!.data).readBigUInt64LE(4)).toBe(2n);
	});

	it("reserves the popup synchronously, saves a non-extractable key and challenge before navigation and imports before ack", async () => {
		const f = fixture(),
			c = client(f.options);
		const result = c.authorize({ policy });
		expect(f.events).toEqual(["popup"]);
		await result;
		expect(f.events.indexOf("challenge")).toBeLessThan(f.events.indexOf("navigate"));
		expect(f.events.indexOf("import")).toBeLessThan(f.events.indexOf("ack"));
		expect(f.saved?.key.privateKey.extractable).toBe(false);
		await expect(crypto.subtle.exportKey("pkcs8", f.saved!.key.privateKey)).rejects.toThrow();
		expect(f.saved?.challenge).toBeUndefined();
		expect(c.getState().status).toBe("active");
		expect(c.getState()).toMatchObject({
			vaultAddress: vault.publicKey.toBase58(),
			walletStateAddress: wallet.publicKey.toBase58(),
		});
		expect(c.getState()).not.toHaveProperty("challenge");
		expect(f.native.activateSigner).not.toHaveBeenCalled();
		expect(f.popup.close).toHaveBeenCalledOnce();
	});
	it("keeps a durable delivery after a lost acknowledgement and restores without another enrollment", async () => {
		const f = fixture(),
			c = client(f.options);
		vi.mocked(f.transport.acknowledge).mockRejectedValueOnce(new Error("ack lost"));
		await expect(c.authorize({ policy })).rejects.toThrow("ack lost");
		expect(f.saved?.approval).toBeDefined();
		expect(f.saved?.challenge).toBeDefined();
		await client(f.options).restore();
		expect(f.transport.start).toHaveBeenCalledOnce();
		expect(f.transport.acknowledge).toHaveBeenCalledTimes(2);
		expect(f.saved?.challenge).toBeUndefined();
	});
	it("snapshots the requested policy before asynchronous key or storage work", async () => {
		const f = fixture(),
			c = client(f.options),
			requested = structuredClone(policy);
		const pending = c.authorize({ policy: requested });
		Object.assign(requested, { validUntil: requested.validUntil + 100n });
		await pending;
		expect(f.transport.start).toHaveBeenCalledWith(expect.objectContaining({ policyBase64 }));
	});
	it("rejects completion when an observer disconnects during the active-state publication", async () => {
		const f = fixture(),
			c = client(f.options);
		c.subscribe(() => {
			if (c.getState().status === "active") c.disconnect();
		});
		await expect(c.authorize({ policy })).rejects.toThrow();
		expect(c.getState().status).toBe("disconnected");
		expect(f.saved?.approval).toBeDefined();
	});
	it("performs a final poll after popup closure and persists an already confirmed result", async () => {
		const f = fixture(),
			c = client(f.options);
		const confirmed = f.transport.poll;
		vi.mocked(f.transport.poll).mockImplementationOnce(async () => {
			f.popup.closed = true;
			return { status: "pending", interval: 1, expiresAt: challenge.expiresAt };
		});
		await c.authorize({ policy });
		expect(confirmed).toHaveBeenCalledTimes(2);
		expect(f.saved?.approval).toBeDefined();
	});
	it("rejects account substitution before acknowledgement", async () => {
		const f = fixture(),
			c = client({ ...f.options, expectedAccountId: "another-account" });
		await expect(c.authorize({ policy })).rejects.toThrow("does not match");
		expect(f.transport.acknowledge).not.toHaveBeenCalled();
		expect(f.saved?.approval).toBeUndefined();
		expect(f.saved?.challenge).toBeDefined();
	});
	it("rejects a different canonical policy even when the delegate and wallet match", async () => {
		const f = fixture(),
			c = client(f.options),
			poll = f.transport.poll;
		const other = encodePasskeyWalletPermissionPolicy(
			permissions.transfers({
				validUntil: 2_000_000_000n,
				nativeSol: { total: 101n },
				maxTransactions: 3,
			}),
		);
		f.transport.poll = async (...args) => {
			const result = await poll(...args);
			if (result.status !== "confirmed") throw new Error("fixture");
			return {
				...result,
				result: {
					...result.result,
					policyBase64: Buffer.from(other).toString("base64"),
					policyHash: Buffer.from(await hashPasskeyWalletPermissionPolicy(other)).toString("hex"),
				},
			};
		};
		await expect(c.authorize({ policy })).rejects.toThrow("policy changed");
		expect(f.transport.acknowledge).not.toHaveBeenCalled();
		expect(f.saved?.approval).toBeUndefined();
	});
	it("restores expiry from chain time and never activates or spends during restore", async () => {
		const f = fixture(),
			c = client(f.options);
		await c.authorize({ policy });
		const read = f.native.getPermissionGrant.getMockImplementation()!;
		f.native.getPermissionGrant.mockImplementation(async () => ({
			...(await read()),
			chainTime: policy.validUntil,
			executable: false,
		}));
		const restored = client(f.options);
		await restored.restore();
		expect(restored.getState().status).toBe("expired");
		await expect(
			restored.transfer({
				operationId: "expired",
				recipient: payer.publicKey.toBase58(),
				lamports: 1n,
			}),
		).rejects.toThrow("cannot execute");
		expect(f.native.activateSigner).not.toHaveBeenCalled();
		expect(f.native.execute).not.toHaveBeenCalled();
	});
	it("invalidates a late approval on disconnect and keeps the original challenge for restore", async () => {
		const f = fixture(),
			c = client(f.options);
		const original = f.transport.poll;
		vi.mocked(f.transport.poll).mockImplementationOnce(async (...args) => {
			c.disconnect();
			return original(...args);
		});
		await expect(c.authorize({ policy })).rejects.toThrow();
		expect(c.getState().status).toBe("disconnected");
		expect(f.saved?.approval).toBeUndefined();
		expect(f.saved?.challenge).toBeDefined();
	});
	it("journals signed bytes before broadcast, blocks replacement after an unknown outcome and only reconciles exact history", async () => {
		const f = fixture(),
			c = client(f.options);
		await c.authorize({ policy });
		const intent = await signedIntent();
		f.native.execute.mockImplementationOnce(async () => {
			await f.clientOptions.beforeTransactionSubmit!(intent);
			expect(f.saved?.journal?.transaction).toEqual(intent.transaction);
			throw new Error("unknown broadcast");
		});
		await expect(
			c.transfer({ operationId: "payment-1", recipient: payer.publicKey.toBase58(), lamports: 2n }),
		).rejects.toThrow("unknown broadcast");
		c.disconnect();
		const restored = client(f.options);
		await restored.restore();
		expect(restored.getState().needsReconciliation).toBe(true);
		await expect(
			restored.transfer({
				operationId: "payment-2",
				recipient: payer.publicKey.toBase58(),
				lamports: 2n,
			}),
		).rejects.toThrow("Reconcile");
		f.native.reconcileTransaction.mockResolvedValueOnce("pending");
		expect((await restored.reconcile())?.outcome).toBe("pending");
		expect(f.saved?.journal).toBeDefined();
		expect((await restored.reconcile())?.outcome).toBe("confirmed");
		expect(f.saved?.journal).toBeUndefined();
		expect(
			await restored.transfer({
				operationId: "payment-1",
				recipient: payer.publicKey.toBase58(),
				lamports: 2n,
			}),
		).toBe(intent.signature);
		expect(f.native.execute).toHaveBeenCalledOnce();
		await expect(
			restored.transfer({
				operationId: "payment-1",
				recipient: payer.publicKey.toBase58(),
				lamports: 3n,
			}),
		).rejects.toThrow("another action");
	});
	it("retains a corrupted signed journal and fails closed instead of clearing or resubmitting it", async () => {
		const f = fixture(),
			c = client(f.options);
		await c.authorize({ policy });
		const intent = await signedIntent();
		f.native.execute.mockImplementationOnce(async () => {
			await f.clientOptions.beforeTransactionSubmit!(intent);
			throw new Error("unknown broadcast");
		});
		await expect(
			c.transfer({ operationId: "payment", recipient: payer.publicKey.toBase58(), lamports: 2n }),
		).rejects.toThrow();
		f.saved!.journal!.transaction[10] = f.saved!.journal!.transaction[10]! ^ 1;
		await expect(client(f.options).restore()).rejects.toThrow("retained");
		expect(f.saved?.journal).toBeDefined();
		expect(f.native.execute).toHaveBeenCalledOnce();
		expect(f.native.reconcileTransaction).not.toHaveBeenCalled();
	});
	it("uses only the retained software delegate for activation, with DER signatures and no root fallback", async () => {
		const f = fixture(),
			c = client(f.options);
		await c.authorize({ policy });
		f.native.activateSigner.mockImplementationOnce(async (input: unknown) => {
			const selected = input as unknown as {
				requestAssertion: NonNullable<PasskeyWalletClientOptions["requestAssertion"]>;
			};
			const assertion = await selected.requestAssertion({
				challenge: new Uint8Array(32).fill(4),
				algorithm: PasskeyWalletAlgorithm.Es256,
				rpId: "example.com",
				origin,
			});
			expect(normalizePasskeyWalletEs256Signature(assertion.signature)).toHaveLength(64);
			return undefined;
		});
		await c.activate({ operationId: "activate" });
		await expect(
			f.clientOptions.requestAssertion!({
				challenge: new Uint8Array(32),
				rpId: "example.com",
				origin,
			}),
		).rejects.toThrow("root");
	});
	it("closes the synchronously reserved popup when policy encoding or storage fails", async () => {
		const f = fixture(),
			c = client(f.options);
		vi.mocked(f.store.write).mockRejectedValueOnce(new Error("storage failed"));
		await expect(c.authorize({ policy })).rejects.toThrow("storage failed");
		expect(f.transport.start).not.toHaveBeenCalled();
		expect(f.popup.close).toHaveBeenCalledOnce();
	});
	it("disconnect releases a restore blocked on an unresponsive genesis read", async () => {
		const f = fixture(),
			c = client(f.options);
		await c.authorize({ policy });
		let entered!: () => void;
		const reading = new Promise<void>((resolve) => {
			entered = resolve;
		});
		vi.mocked(Connection.prototype.getGenesisHash).mockImplementationOnce(() => {
			entered();
			return new Promise(() => {});
		});
		const pending = c.restore();
		const rejected = expect(pending).rejects.toThrow();
		await reading;
		c.disconnect();
		await rejected;
		const successor = client(f.options);
		await expect(successor.restore()).resolves.toMatchObject({ accountId: "account-1" });
	});
	it("does not adopt a deferred start after disconnect and successor restore", async () => {
		const f = fixture(),
			c = client(f.options);
		let entered!: () => void, deliver!: (value: typeof challenge) => void;
		const starting = new Promise<void>((resolve) => {
			entered = resolve;
		});
		vi.mocked(f.transport.start).mockImplementation(() => {
			entered();
			return new Promise((resolve) => {
				deliver = resolve;
			});
		});
		const pending = c.authorize({ policy });
		const rejected = expect(pending).rejects.toThrow();
		await starting;
		c.disconnect();
		await rejected;
		const successor = client(f.options);
		await expect(successor.restore()).resolves.toBeNull();
		const writes = vi.mocked(f.store.write).mock.calls.length;
		deliver(challenge);
		await Promise.resolve();
		await Promise.resolve();
		expect(vi.mocked(f.store.write).mock.calls).toHaveLength(writes);
		expect(f.saved?.challenge).toBeUndefined();
		expect(f.popup.navigate).not.toHaveBeenCalled();
		expect(successor.getState().status).toBe("disconnected");
	});
	it("disconnect settles a custom poll that ignores abort and retains its challenge", async () => {
		const f = fixture(),
			c = client(f.options);
		let entered!: () => void;
		const polling = new Promise<void>((resolve) => {
			entered = resolve;
		});
		vi.mocked(f.transport.poll).mockImplementation(() => {
			entered();
			return new Promise(() => {});
		});
		const pending = c.authorize({ policy });
		const rejected = expect(pending).rejects.toThrow();
		await polling;
		c.disconnect();
		await rejected;
		expect(f.saved?.challenge).toEqual(challenge);
		expect(f.popup.close).toHaveBeenCalledOnce();
	});
	it("fails closed when cross-tab locking is unavailable", async () => {
		vi.stubGlobal("navigator", {});
		await expect(
			createNativeWalletSessionStore().withLock("example", async () => true),
		).rejects.toThrow("Web Locks");
	});
});

describe("device transport", () => {
	it("parses expiry stages and sends cancellation with only the public device proof", async () => {
		const fetcher = vi
			.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
			.mockResolvedValueOnce(
				Response.json({ error: { code: "device_expired", stage: "committed" } }, { status: 410 }),
			)
			.mockResolvedValueOnce(Response.json({ status: "canceled" }));
		const transport = createWalletSessionDeviceTransport({ accountOrigin, fetch: fetcher });
		await expect(transport.poll(challenge, new AbortController().signal)).rejects.toMatchObject({
			code: "device_expired",
			stage: "committed",
		});
		await transport.cancel!(challenge, new AbortController().signal);
		expect(fetcher.mock.calls[1]![0]).toBe(`${accountOrigin}/api/v1/account/wallet/device/cancel`);
		expect(JSON.parse(String(fetcher.mock.calls[1]![1]!.body))).toEqual({
			challengeId: challenge.challengeId,
			deviceCode: challenge.deviceCode,
		});
		expect(fetcher.mock.calls[1]![1]!.credentials).toBe("omit");
	});

	it("settles cancellation even when fetch ignores abort", async () => {
		const transport = createWalletSessionDeviceTransport({
			accountOrigin,
			fetch: vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
				() => new Promise<Response>(() => {}),
			),
		});
		const owner = new AbortController();
		const pending = transport.poll(challenge, owner.signal);
		const rejected = expect(pending).rejects.toThrow("stopped");
		owner.abort(new Error("stopped"));
		await rejected;
	});
	it("times out a fetch that ignores abort", async () => {
		vi.useFakeTimers();
		try {
			const transport = createWalletSessionDeviceTransport({
				accountOrigin,
				fetch: vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
					() => new Promise<Response>(() => {}),
				),
			});
			const rejected = expect(
				transport.poll(challenge, new AbortController().signal),
			).rejects.toThrow("device_outcome_unknown");
			await vi.advanceTimersByTimeAsync(15_001);
			await rejected;
		} finally {
			vi.useRealTimers();
		}
	});
	it("bounds streamed and declared response bodies to 64 KiB", async () => {
		for (const response of [
			new Response(new Uint8Array(65_537)),
			new Response("{}", { headers: { "Content-Length": "65537" } }),
		]) {
			const transport = createWalletSessionDeviceTransport({
				accountOrigin,
				fetch: vi
					.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
					.mockResolvedValue(response),
			});
			await expect(transport.poll(challenge, new AbortController().signal)).rejects.toThrow(
				"invalid_device_response",
			);
		}
	});
	it("uses public POST proofs with cookies omitted and supports 60-second rate limits", async () => {
		const fetcher = vi
			.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
			.mockResolvedValueOnce(Response.json({ ...challenge, interval: 60 }))
			.mockResolvedValueOnce(
				Response.json({ status: "pending", expiresAt: challenge.expiresAt, interval: 60 }),
			);
		const transport = createWalletSessionDeviceTransport({ accountOrigin, fetch: fetcher });
		const started = await transport.start({
			request: { version: 1, name: "Browser", publicKey: root.publicKey },
			policyBase64,
			signal: new AbortController().signal,
		});
		await expect(transport.poll(started, new AbortController().signal)).resolves.toMatchObject({
			interval: 60,
		});
		for (const [, init] of fetcher.mock.calls)
			expect(init).toMatchObject({
				credentials: "omit",
				redirect: "error",
				cache: "no-store",
				method: "POST",
			});
		expect(String(fetcher.mock.calls[0]![1]?.body)).toContain(policyBase64);
		expect(String(fetcher.mock.calls[1]![0])).not.toContain(challenge.deviceCode);
	});
	it("accepts loopback HTTP and rejects credentials, untrusted HTTP and substituted verification URLs", async () => {
		expect(() =>
			createWalletSessionDeviceTransport({ accountOrigin: "http://127.0.0.1:8788" }),
		).not.toThrow();
		for (const url of [
			"http://example.com",
			"https://user@example.com",
			`${accountOrigin}?x=1`,
			`${accountOrigin}#proof`,
		])
			expect(() => createWalletSessionDeviceTransport({ accountOrigin: url })).toThrow();
		const transport = createWalletSessionDeviceTransport({
			accountOrigin,
			fetch: vi
				.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
				.mockResolvedValue(
					Response.json({
						...challenge,
						verificationUriComplete: `${accountOrigin}/agents?device=${challenge.deviceCode}`,
					}),
				),
		});
		await expect(
			transport.start({
				request: { version: 1, name: "Browser", publicKey: root.publicKey },
				signal: new AbortController().signal,
			}),
		).rejects.toThrow("invalid_device_response");
	});
});
