// @vitest-environment node
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import type {
	PasskeyWalletClientOptions,
	PasskeyWalletNativePermissionSnapshot,
	PasskeyWalletCreateGrantOptions,
} from "@vegakey/sdk/passkey-wallet/client";
import type { LocalnetApprovalRequest, LocalnetSessionSnapshot } from "./localnet-session-policy";
import { PLAYGROUND_SEND_RECIPIENT } from "./playground-recipient";
import { afterEach, expect, it, vi } from "vitest";
import {
	LocalnetTransactionRecoveryError,
	type LocalnetTransactionRecord,
	type LocalnetTransactionStore,
} from "./localnet-transaction-journal";

const mock = vi.hoisted(() => ({
	createClient: vi.fn(),
	store: undefined as LocalnetTransactionStore | undefined,
}));
vi.mock("./localnet-config", () => ({ playgroundLocalnetEnabled: true }));
vi.mock("@vegakey/sdk/passkey-wallet/client", () => ({
	createPasskeyWalletClient: mock.createClient,
}));
vi.mock("./localnet-transaction-journal", async (importOriginal) => ({
	...(await importOriginal<typeof import("./localnet-transaction-journal")>()),
	createIndexedDBTransactionStore: () => mock.store,
}));

const GENESIS = "11111111111111111111111111111111";
const savedAction: LocalnetTransactionRecord = {
	signature: "2".repeat(88),
	kind: "execute",
	lastValidBlockHeight: 1000n,
};
const revokeAction = {
	signature: "3".repeat(88),
	kind: "revokeScopedSigners",
	lastValidBlockHeight: 1100n,
} satisfies LocalnetTransactionRecord;

/** Existing credentials only: unexpected key writes/deletions fail the test. */
function existingCredentials(
	secret: Uint8Array,
	delegate: Uint8Array,
	records: Map<string, unknown>,
) {
	return {
		open: () => {
			const request = new EventTarget();
			const database = {
				close() {},
				transaction: () => {
					const transaction = new EventTarget();
					Object.assign(transaction, {
						objectStore: () => ({
							put: (value: unknown, key: string) => {
								if (!key.startsWith("native-grant-v1:")) throw new Error("Unexpected key write");
								records.set(key, structuredClone(value));
							},
							get: (key: string) => {
								const read = new EventTarget();
								Object.assign(read, {
									result: key.startsWith("native-grant-v1:")
										? records.get(key)
										: key.startsWith("initial-funding-v1:")
											? { state: "complete" }
											: key.startsWith("delegate-v1:")
												? delegate
												: secret,
								});
								queueMicrotask(() => {
									read.dispatchEvent(new Event("success"));
									queueMicrotask(() => transaction.dispatchEvent(new Event("complete")));
								});
								return read;
							},
						}),
					});
					return transaction;
				},
			};
			Object.assign(request, { result: database });
			queueMicrotask(() => request.dispatchEvent(new Event("success")));
			return request;
		},
	};
}

async function fixture(
	initialRecord: LocalnetTransactionRecord | null = savedAction,
	retained = true,
) {
	vi.useFakeTimers();
	vi.resetModules();
	const events: string[] = [];
	let locked = false;
	let record = initialRecord;
	let sessionKey = "";
	let native: PasskeyWalletNativePermissionSnapshot | null = null;
	let activated = false;
	const records = new Map<string, unknown>();
	let options: PasskeyWalletClientOptions;
	const requireLock = () => expect(locked).toBe(true);
	const store: LocalnetTransactionStore = {
		read: vi.fn(async () => {
			requireLock();
			events.push("read journal");
			return record;
		}),
		add: vi.fn(async (value) => {
			requireLock();
			if (record) throw new Error("Previous record retained");
			events.push("save revoke");
			record = value;
		}),
		remove: vi.fn(async (value) => {
			requireLock();
			if (
				!record ||
				record.signature !== value.signature ||
				record.kind !== value.kind ||
				record.lastValidBlockHeight !== value.lastValidBlockHeight
			)
				throw new Error("Changed record retained");
			events.push(`remove ${value.kind}`);
			record = null;
		}),
	};
	mock.store = store;
	const client = {
		vaultAddress: GENESIS,
		walletStateAddress: GENESIS,
		initialize: vi.fn(async () => undefined),
		getBalance: vi.fn(),
		getWalletState: vi.fn(async () => {
			requireLock();
			events.push("wallet state");
			return {
				programAddress: GENESIS,
				genesisHash: GENESIS,
				walletStateAddress: GENESIS,
				nonce: 3n,
				state: { nonce: 3n },
				chainTime: 1_800_000_000n,
				observedSlot: 42n,
			};
		}),
		reconcileTransaction: vi.fn(async () => {
			requireLock();
			events.push("reconcile");
			return "confirmed";
		}),
		requestAirdrop: vi.fn(),
		activate: vi.fn(async () => {
			if (activated) return undefined;
			events.push("activate");
			await options.beforeTransactionSubmit!({
				signature: "4".repeat(88),
				kind: "activate",
				lastValidBlockHeight: 1200n,
				requiredCommitment: "confirmed",
				transaction: new Uint8Array(),
			});
			activated = true;
			return "4".repeat(88);
		}),
		getNativePermissionGrant: vi.fn(async () => {
			requireLock();
			events.push("native grant");
			return native;
		}),
		createGrant: vi.fn(
			async (input: Extract<PasskeyWalletCreateGrantOptions, { kind: "native" }>) => {
				if (native) return native;
				events.push("enroll native");
				await options.beforeTransactionSubmit!({
					signature: "5".repeat(88),
					kind: "enrollScopedSigner",
					lastValidBlockHeight: 1300n,
					requiredCommitment: "finalized",
					transaction: new Uint8Array(),
				});
				native = {
					kind: "native",
					signer: {
						signerAddress: input.signer.publicKey.toBase58(),
						authorityAddress: new PublicKey(input.authorityAddress).toBytes(),
						status: "active",
					},
					permission: {
						status: "active",
						authorityAddress: new PublicKey(input.authorityAddress).toBytes(),
						walletAddress: new PublicKey(GENESIS).toBytes(),
						policy: input.policy,
						remainingNative: 1_000_000_000n,
						enrollmentEpoch: 0n,
						grantId: 5n,
						sequence: 0n,
					},
					chainTime: 1_800_000_000n,
					observedSlot: 45n,
					walletNonce: 5n,
					controlEpoch: 0n,
					executable: true,
				} as unknown as PasskeyWalletNativePermissionSnapshot;
				return { ...native, enrollmentSignature: "5".repeat(88) };
			},
		),
		revokeScopedSigners: vi.fn(async () => {
			requireLock();
			events.push("revoke native");
			await options.beforeTransactionSubmit!({
				...revokeAction,
				requiredCommitment: "finalized",
				transaction: new Uint8Array(),
			});
			native = {
				...native!,
				signer: { ...native!.signer, status: "revoked" },
				permission: { ...native!.permission, status: "revoked" },
				executable: false,
			};
			return revokeAction.signature;
		}),
		execute: vi.fn(async () => {
			await options.beforeTransactionSubmit!({
				signature: "7".repeat(88),
				kind: "execute",
				lastValidBlockHeight: 1500n,
				requiredCommitment: "finalized",
				transaction: new Uint8Array(),
			});
			native = {
				...native!,
				permission: {
					...native!.permission,
					remainingNative: native!.permission.remainingNative - 100_000_000n,
				},
			};
			return "7".repeat(88);
		}),
	};
	mock.createClient.mockImplementation(async (input: PasskeyWalletClientOptions) => {
		options = input;
		return client;
	});
	type LockOperation = (lock: object | null) => unknown;
	const lock = vi.fn(async (_name: string, settings: unknown, callback?: LockOperation) => {
		if (typeof settings === "function") callback = settings as LockOperation;
		if (locked) return callback!(null);
		locked = true;
		try {
			return await callback!({});
		} finally {
			locked = false;
		}
	});
	vi.stubGlobal("navigator", { locks: { request: lock } });
	vi.stubGlobal("location", { origin: "http://localhost:3000", hostname: "localhost" });
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => ({
			ok: true,
			json: async () => ({
				programAddress: GENESIS,
				genesisHash: GENESIS,
				rpcPath: "/__vegakey/localnet/rpc",
			}),
		})),
	);
	const secret = new Uint8Array(160);
	secret.set((await Keypair.generate()).secretKey);
	secret.set((await Keypair.generate()).secretKey, 64);
	secret.fill(7, 128);
	const delegate = await Keypair.generate();
	sessionKey = delegate.publicKey.toBase58();
	vi.stubGlobal("indexedDB", existingCredentials(secret, delegate.secretKey, records));
	vi.spyOn(Connection.prototype, "getGenesisHash").mockImplementation(async () => {
		requireLock();
		return GENESIS as Awaited<ReturnType<Connection["getGenesisHash"]>>;
	});
	const funding = vi.spyOn(Connection.prototype, "getBalance").mockImplementation(async () => {
		requireLock();
		events.push("fund payer");
		return 1_000_000_000n as Awaited<ReturnType<Connection["getBalance"]>>;
	});
	const { getPlaygroundLocalnetWallet } = await import("./localnet-wallet");
	let wallet = await getPlaygroundLocalnetWallet();
	// Seed retained native authority through the same approved enrollment path.
	record = null;
	if (retained) {
		const review = (await lock("review", () =>
			wallet.getApprovalRequest(),
		)) as LocalnetApprovalRequest;
		await wallet.approveSession(review);
	}
	record = initialRecord;
	events.length = 0;
	funding.mockClear();
	for (const method of Object.values(client))
		if (typeof method === "function" && "mockClear" in method) method.mockClear();
	return {
		wallet,
		client,
		store,
		events,
		lock,
		funding,
		records,
		native: () => native,
		setNative: (value: PasskeyWalletNativePermissionSnapshot | null) => {
			native = value;
		},
		review: async () =>
			(await lock("review", () => wallet.getApprovalRequest())) as LocalnetApprovalRequest,
		readSession: async () =>
			(await lock("read", () => wallet.getSession())) as LocalnetSessionSnapshot,
		restore: () => lock("restore", () => wallet.restoreSession()),
		reopen: async () => {
			vi.resetModules();
			wallet = await (await import("./localnet-wallet")).getPlaygroundLocalnetWallet();
			return wallet;
		},
		saved: () => record,
	};
}

afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

it("recovers a terminal transfer before funding and revoking the retained native grant under one lock", async () => {
	const f = await fixture();
	await f.wallet.revokeSession();
	expect(f.events).toEqual([
		"read journal",
		"reconcile",
		"remove execute",
		"read journal",
		"native grant",
		"fund payer",
		"revoke native",
		"save revoke",
		"remove revokeScopedSigners",
		"native grant",
	]);
	expect(f.client.revokeScopedSigners).toHaveBeenCalledOnce();
	expect(f.client.createGrant).not.toHaveBeenCalled();
	expect(f.client.execute).not.toHaveBeenCalled();
	expect([...f.records.values()][0]).toMatchObject({ revoked: true });
	expect(f.saved()).toBeNull();
});

it("acknowledges a confirmed revoke then completes repeated sign-out without funding or resubmission", async () => {
	const f = await fixture({ ...savedAction, kind: "revokeScopedSigners" });
	const native = f.native()!;
	f.setNative({ ...native, signer: { ...native.signer, status: "revoked" }, executable: false });
	await f.wallet.revokeSession();
	await f.wallet.revokeSession();
	expect(f.client.reconcileTransaction).toHaveBeenCalledOnce();
	expect(f.client.revokeScopedSigners).not.toHaveBeenCalled();
	expect(f.funding).not.toHaveBeenCalled();
	expect([...f.records.values()][0]).toMatchObject({ revoked: true });
	expect(f.saved()).toBeNull();
});

it.each(["expired", "exhausted"])("revokes a retained %s native grant", async (status) => {
	const f = await fixture({ ...savedAction, kind: "enrollScopedSigner" });
	const native = f.native()!;
	f.setNative({
		...native,
		chainTime: status === "expired" ? 1_800_003_600n : native.chainTime,
		permission: {
			...native.permission,
			remainingNative: status === "exhausted" ? 0n : native.permission.remainingNative,
		},
		executable: false,
	});
	await f.wallet.revokeSession();
	expect(f.client.revokeScopedSigners).toHaveBeenCalledOnce();
	expect(f.client.createGrant).not.toHaveBeenCalled();
});

it.each(["pending", "RPC unavailable"])(
	"blocks sign-out before authority reads or funding for %s",
	async (result) => {
		const f = await fixture();
		const retained = structuredClone([...f.records.values()][0]);
		if (result === "pending") f.client.reconcileTransaction.mockResolvedValue("pending");
		else f.client.reconcileTransaction.mockRejectedValue(new Error(result));
		await expect(f.wallet.revokeSession()).rejects.toBeInstanceOf(LocalnetTransactionRecoveryError);
		expect(f.saved()).toEqual(savedAction);
		expect([...f.records.values()][0]).toEqual(retained);
		expect(f.client.getWalletState).not.toHaveBeenCalled();
		expect(f.client.getNativePermissionGrant).not.toHaveBeenCalled();
		expect(f.funding).not.toHaveBeenCalled();
		expect(f.client.revokeScopedSigners).not.toHaveBeenCalled();
	},
);

it("retains a newly uncertain revoke then recovers it without a duplicate submission", async () => {
	const f = await fixture();
	const revoke = f.client.revokeScopedSigners.getMockImplementation()!;
	f.client.revokeScopedSigners.mockImplementationOnce(async () => {
		await revoke();
		throw new Error("Confirmation unavailable");
	});
	await expect(f.wallet.revokeSession()).rejects.toThrow("Confirmation unavailable");
	expect(f.saved()).toMatchObject(revokeAction);
	expect([...f.records.values()][0]).toMatchObject({ revoked: false });
	await f.wallet.revokeSession();
	expect(f.client.revokeScopedSigners).toHaveBeenCalledOnce();
	expect(f.saved()).toBeNull();
});

it("keeps ordinary transfers and approvals blocked without reconciling", async () => {
	const f = await fixture();
	await expect(f.wallet.sendSol({ recipient: GENESIS, amount: "0.1" })).rejects.toThrow(
		"Open Manage account",
	);
	await expect(f.wallet.approveSession({} as never)).rejects.toThrow("Open Manage account");
	expect(f.client.reconcileTransaction).not.toHaveBeenCalled();
	expect(f.client.execute).not.toHaveBeenCalled();
	expect(f.client.createGrant).not.toHaveBeenCalled();
	expect(f.funding).not.toHaveBeenCalled();
});

it("does not enter recovery when another tab holds the wallet lock", async () => {
	const f = await fixture();
	f.lock.mockImplementationOnce(async (_name, _settings, callback) => callback!(null));
	await expect(f.wallet.revokeSession()).rejects.toThrow("another window");
	expect(f.client.reconcileTransaction).not.toHaveBeenCalled();
	expect(f.client.revokeScopedSigners).not.toHaveBeenCalled();
	expect(f.saved()).toEqual(savedAction);
});

it("creates the exact native transfer policy and reuses its retained signer and remaining budget", async () => {
	const f = await fixture(null, false);
	expect(await f.restore()).toBe(false);
	expect((await f.readSession()).status).toBe("none");
	expect(f.records.size).toBe(0);
	const review = await f.review();
	const enroll = f.client.createGrant.getMockImplementation()!;
	f.client.createGrant.mockImplementationOnce(async (input) => {
		expect([...f.records.values()][0]).toMatchObject({
			activated: true,
			revoked: false,
			deadline: review.deadline,
			signerSecret: expect.any(Uint8Array),
			policy: expect.any(Uint8Array),
		});
		return enroll(input);
	});
	await f.wallet.approveSession(review);
	expect(f.events.indexOf("activate")).toBeLessThan(f.events.indexOf("enroll native"));
	expect(f.client.createGrant).toHaveBeenCalledWith(
		expect.objectContaining({
			kind: "native",
			authorityAddress: review.sessionKey,
			policy: expect.objectContaining({
				mode: "direct-transfers",
				validUntil: review.deadline,
				nativeSol: { kind: "capped", total: review.totalBudget },
				tokens: { kind: "none" },
			}),
		}),
	);
	await f.wallet.sendSol({ recipient: PLAYGROUND_SEND_RECIPIENT, amount: "0.1" });
	expect(f.client.execute).toHaveBeenCalledWith(
		expect.objectContaining({
			authorization: expect.objectContaining({
				kind: "grant",
				proof: expect.objectContaining({ kind: "native" }),
			}),
		}),
	);
	expect(await f.readSession()).toMatchObject({
		remainingLamports: 900_000_000n,
		deadline: review.deadline,
	});
	expect(await f.review()).toEqual(review);
	await f.wallet.approveSession(review);
	expect(f.client.createGrant.mock.calls[1]![0].signer.publicKey.toBase58()).toBe(
		f.client.createGrant.mock.calls[0]![0].signer.publicKey.toBase58(),
	);
	expect(await f.readSession()).toMatchObject({ remainingLamports: 900_000_000n });
	expect(f.saved()).toBeNull();
});

it("retains an uncertain enrollment across reload and resumes the identical signer and policy", async () => {
	const f = await fixture(null, false);
	const review = await f.review();
	const enroll = f.client.createGrant.getMockImplementation()!;
	f.client.createGrant.mockImplementationOnce(async (input) => {
		await enroll(input);
		throw new Error("Enrollment confirmation unavailable");
	});
	await expect(f.wallet.approveSession(review)).rejects.toThrow(
		"Enrollment confirmation unavailable",
	);
	const durable = structuredClone([...f.records.values()][0]);
	expect(f.saved()).toMatchObject({ kind: "enrollScopedSigner", requiredCommitment: "finalized" });
	const reopened = await f.reopen();
	expect(await f.review()).toEqual(review);
	await expect(reopened.approveSession(review)).rejects.toThrow("Open Manage account");
	expect([...f.records.values()][0]).toEqual(durable);
	await reopened.acknowledgeTransaction("5".repeat(88));
	await reopened.approveSession(review);
	expect(f.client.createGrant.mock.calls[1]![0].signer.publicKey.toBase58()).toBe(
		f.client.createGrant.mock.calls[0]![0].signer.publicKey.toBase58(),
	);
	expect(f.client.createGrant.mock.calls[1]![0].policy).toEqual(
		f.client.createGrant.mock.calls[0]![0].policy,
	);
	expect([...f.records.values()][0]).toEqual({ ...(durable as object), grantId: 5n });
	expect(f.saved()).toBeNull();
});

it("acknowledges interrupted root activation in the same adapter before resuming native enrollment", async () => {
	const f = await fixture(null, false);
	const review = await f.review();
	const activate = f.client.activate.getMockImplementation()!;
	f.client.activate.mockImplementationOnce(async () => {
		await activate();
		throw new Error("Activation confirmation unavailable");
	});
	await expect(f.wallet.approveSession(review)).rejects.toThrow(
		"Activation confirmation unavailable",
	);
	const original = structuredClone([...f.records.values()][0]);
	expect(f.client.createGrant).not.toHaveBeenCalled();
	await f.wallet.acknowledgeTransaction("4".repeat(88));
	await f.wallet.approveSession(review);
	expect([...f.records.values()][0]).toMatchObject({ ...(original as object), activated: true });
	expect(f.client.createGrant).toHaveBeenCalledOnce();
	expect(f.saved()).toBeNull();
});

it("recovers an uncertain native revocation without replacing the record or submitting twice", async () => {
	const f = await fixture(null);
	const durable = structuredClone([...f.records.values()][0]);
	const revoke = f.client.revokeScopedSigners.getMockImplementation()!;
	f.client.revokeScopedSigners.mockImplementationOnce(async () => {
		await revoke();
		throw new Error("Native revocation confirmation unavailable");
	});
	await expect(f.wallet.revokeSession()).rejects.toThrow(
		"Native revocation confirmation unavailable",
	);
	expect(f.saved()).toMatchObject({ kind: "revokeScopedSigners", requiredCommitment: "finalized" });
	await expect(f.wallet.approveSession(await f.review())).rejects.toThrow("Open Manage account");
	f.client.reconcileTransaction.mockResolvedValueOnce("pending");
	await expect(f.wallet.revokeSession()).rejects.toBeInstanceOf(LocalnetTransactionRecoveryError);
	expect([...f.records.values()][0]).toEqual(durable);
	await f.wallet.revokeSession();
	expect(f.client.revokeScopedSigners).toHaveBeenCalledOnce();
	expect([...f.records.values()][0]).toEqual({ ...(durable as object), revoked: true });
	expect(f.saved()).toBeNull();
});

it("retains native signing data when the post-revoke read still reports authority", async () => {
	const f = await fixture(null);
	const durable = structuredClone([...f.records.values()][0]);
	f.client.revokeScopedSigners.mockImplementationOnce(async () => undefined as never);
	await expect(f.wallet.revokeSession()).rejects.toThrow("still present after revocation");
	expect([...f.records.values()][0]).toEqual(durable);
	expect(f.client.createGrant).not.toHaveBeenCalled();
});

it("derives an empty UI snapshot from the validated wallet-state observation", async () => {
	const f = await fixture(null, false);
	expect(await f.readSession()).toEqual({
		programAddress: GENESIS,
		genesisHash: GENESIS,
		walletAddress: GENESIS,
		nonce: 3n,
		chainTime: 1_800_000_000n,
		observedSlot: 42n,
		status: "none",
	});
	expect(f.client.getWalletState).toHaveBeenCalledOnce();
	expect(f.client.getNativePermissionGrant).not.toHaveBeenCalled();
	expect(f.records.size).toBe(0);
});

it("rejects a substituted retained grant ID without replacing signing data", async () => {
	const f = await fixture(null);
	const durable = structuredClone([...f.records.values()][0]);
	const native = f.native()!;
	f.setNative({
		...native,
		permission: { ...native.permission, grantId: native.permission.grantId + 1n },
	});
	await expect(f.readSession()).rejects.toThrow("approved local policy");
	expect([...f.records.values()][0]).toEqual(durable);
	expect(f.client.createGrant).not.toHaveBeenCalled();
});

it("keeps the retained key across reload until an uncertain enrollment resolves and sign-out revokes it", async () => {
	const f = await fixture(null, false);
	const review = await f.review();
	const enroll = f.client.createGrant.getMockImplementation()!;
	f.client.createGrant.mockImplementationOnce(async (input) => {
		await enroll(input);
		throw new Error("Enrollment confirmation unavailable");
	});
	await expect(f.wallet.approveSession(review)).rejects.toThrow(
		"Enrollment confirmation unavailable",
	);
	const durable = structuredClone([...f.records.values()][0]);
	const reopened = await f.reopen();
	f.client.reconcileTransaction.mockResolvedValueOnce("pending");
	await expect(reopened.revokeSession()).rejects.toBeInstanceOf(LocalnetTransactionRecoveryError);
	expect([...f.records.values()][0]).toEqual(durable);
	expect(f.client.revokeScopedSigners).not.toHaveBeenCalled();
	await reopened.revokeSession();
	expect(f.client.revokeScopedSigners).toHaveBeenCalledOnce();
	expect([...f.records.values()][0]).toEqual({ ...(durable as object), revoked: true });
	expect(f.saved()).toBeNull();
});
