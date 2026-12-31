// @vitest-environment node
import { blockhash } from "@solana/kit";
import {
	Keypair,
	PublicKey,
	TransactionInstruction,
	TransactionMessage,
	VersionedTransaction,
} from "@solana/web3.js";
import type {
	Wallet,
	WalletAccount,
	WindowAppReadyEventAPI,
	WindowRegisterWalletEventCallback,
} from "@wallet-standard/core";
import { getWallets } from "@wallet-standard/app";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createVegakeyAccountClient,
	type VegakeyAccountClient,
	type VegakeyAccountProvider,
	type VegakeyAccountSession,
} from "../src/accounts";
import {
	createVegakeyWallet,
	registerVegakeyWallet,
	type VegakeyWallet,
	type VegakeyWalletMessageSigner,
} from "../src/wallet";
import type { VegakeySolanaTransactionSigner } from "../src/solana";

const NOW = 1_800_000_000_000;
const CHAIN = "solana:devnet";
const SYSTEM = "11111111111111111111111111111111";
const wallets: VegakeyWallet[] = [];
const clients: VegakeyAccountClient[] = [];

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

function transaction(payer: PublicKey, other: PublicKey[] = [], version: "legacy" | 0 | 1 = 1) {
	const message = new TransactionMessage({
		payerKey: payer,
		recentBlockhash: blockhash(SYSTEM),
		instructions: [
			new TransactionInstruction({
				programId: new PublicKey(SYSTEM),
				keys: other.map((pubkey) => ({ pubkey, isSigner: true, isWritable: false })),
				data: Uint8Array.of(1, 2, 3),
			}),
		],
	});
	return new VersionedTransaction(
		version === "legacy"
			? message.compileToLegacyMessage()
			: version === 0
				? message.compileToV0Message()
				: message.compileToV1Message({
						computeUnitLimit: 1_400_000,
						loadedAccountsDataSizeLimit: 64 * 1024 * 1024,
						priorityFeeLamports: 0n,
					}),
	);
}

async function signWire(wire: Uint8Array, ...signers: Keypair[]) {
	const signed = VersionedTransaction.deserialize(wire);
	await signed.sign(signers);
	return signed.serialize();
}

async function fixture(
	options: { signedIn?: boolean; messages?: boolean; connect?: () => Promise<unknown> } = {},
) {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NOW);
	const keypair = await Keypair.generate();
	const session: VegakeyAccountSession = {
		id: "session-1",
		account: { id: "account-1", address: keypair.address, chain: CHAIN },
		expiresAt: NOW + 60_000,
	};
	const provider = {
		beginPasskey: vi.fn<VegakeyAccountProvider["beginPasskey"]>(async ({ mode }) => ({
			id: "challenge-1",
			mode,
			options: {},
			expiresAt: NOW + 10_000,
		})),
		completePasskey: vi.fn<VegakeyAccountProvider["completePasskey"]>(async () => session),
		signOut: vi.fn<VegakeyAccountProvider["signOut"]>(async () => undefined),
		grantAgentAccess: vi.fn<NonNullable<VegakeyAccountProvider["grantAgentAccess"]>>(),
		listAgentGrants: vi.fn<NonNullable<VegakeyAccountProvider["listAgentGrants"]>>(),
		revokeAgentAccess: vi.fn<NonNullable<VegakeyAccountProvider["revokeAgentAccess"]>>(),
	};
	const accounts = createVegakeyAccountClient({
		provider,
		passkeys: { get: async () => ({}), create: async () => ({}) },
	});
	clients.push(accounts);
	if (options.signedIn) await accounts.signIn();
	const signer = {
		signTransaction: vi.fn<VegakeySolanaTransactionSigner["signTransaction"]>(
			async ({ transaction: wire }) => signWire(wire, keypair),
		),
	};
	const signMessage = vi.fn<VegakeyWalletMessageSigner>(async ({ message }) =>
		keypair.signBytes(message),
	);
	const wallet = createVegakeyWallet({
		accounts,
		chain: CHAIN,
		signer,
		...(options.messages ? { signMessage } : {}),
		...(options.connect ? { connect: options.connect } : {}),
	});
	wallets.push(wallet);
	return { wallet, accounts, session, provider, keypair, signer, signMessage };
}

async function connect(wallet: VegakeyWallet): Promise<WalletAccount> {
	return (await wallet.features["standard:connect"].connect()).accounts[0]!;
}

afterEach(() => {
	for (const wallet of wallets.splice(0)) wallet.dispose();
	for (const client of clients.splice(0)) client.close();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("Vegakey Wallet Standard provider", () => {
	it("announces across foreign registries before and after app readiness and unregisters every copy", async () => {
		const { accounts, signer } = await fixture();
		const target = new EventTarget();
		vi.stubGlobal("window", target);
		const earlyWallets = new Set<Wallet>();
		const earlyUnregister = vi.fn((wallet: Wallet) => earlyWallets.delete(wallet));
		const early = {
			register: vi.fn((wallet: Wallet) => {
				earlyWallets.add(wallet);
				return () => {
					earlyUnregister(wallet);
				};
			}),
		};
		let announce!: WindowRegisterWalletEventCallback;
		target.addEventListener("wallet-standard:register-wallet", (event) => {
			announce = (event as Event & { detail: WindowRegisterWalletEventCallback }).detail;
			announce(early);
		});
		const registered = registerVegakeyWallet({ accounts, chain: CHAIN, signer });
		wallets.push(registered);
		expect(earlyWallets.has(registered)).toBe(true);
		expect(getWallets().get()).toContain(registered);
		const lateUnregister = vi.fn();
		const late = { register: vi.fn(() => lateUnregister) };
		function ready(api: WindowAppReadyEventAPI) {
			const event = new Event("wallet-standard:app-ready");
			Object.defineProperty(event, "detail", { value: api });
			target.dispatchEvent(event);
		}
		ready(late);
		ready({ register: early.register });
		ready(late);
		expect(early.register).toHaveBeenCalledTimes(1);
		expect(late.register).toHaveBeenCalledTimes(1);
		expect(late.register).toHaveBeenCalledWith(registered);
		const remove = vi.spyOn(target, "removeEventListener");
		registered.dispose();
		registered.dispose();
		expect(earlyWallets.size).toBe(0);
		expect(earlyUnregister).toHaveBeenCalledTimes(1);
		expect(lateUnregister).toHaveBeenCalledTimes(1);
		expect(getWallets().get()).not.toContain(registered);
		expect(remove).toHaveBeenCalledWith("wallet-standard:app-ready", expect.any(Function));
		const later = { register: vi.fn(() => vi.fn()) };
		ready(later);
		announce(later);
		expect(later.register).not.toHaveBeenCalled();
	});

	it("cleans up a foreign registry that disposes the wallet from inside register", async () => {
		const { accounts, signer } = await fixture();
		const target = new EventTarget();
		vi.stubGlobal("window", target);
		const unregister = vi.fn();
		target.addEventListener("wallet-standard:register-wallet", (event) => {
			(event as Event & { detail: WindowRegisterWalletEventCallback }).detail({
				register(wallet) {
					(wallet as VegakeyWallet).dispose();
					return unregister;
				},
			});
		});
		const registered = registerVegakeyWallet({ accounts, chain: CHAIN, signer });
		wallets.push(registered);
		expect(unregister).toHaveBeenCalledTimes(1);
		expect(getWallets().get()).not.toContain(registered);
		await expect(connect(registered)).rejects.toMatchObject({ code: "CLIENT_CLOSED" });
	});

	it("has no discovery or authentication side effects until registration and connect", async () => {
		const { wallet, accounts, provider, signer } = await fixture();
		expect(getWallets().get()).not.toContain(wallet);
		expect(wallet.name).toBe("Vegakey");
		expect(wallet.chains).toEqual([CHAIN]);
		expect(wallet.accounts).toEqual([]);
		expect(wallet.icon).toMatch(/^data:image\/svg\+xml;base64,/);
		expect(atob(wallet.icon.split(",")[1]!)).toContain("M48.2 24.1");
		expect(wallet.features["solana:signMessage"]).toBeUndefined();
		expect(await wallet.features["standard:connect"].connect({ silent: true })).toEqual({
			accounts: [],
		});
		expect(provider.beginPasskey).not.toHaveBeenCalled();
		const registered = registerVegakeyWallet({ accounts, chain: CHAIN, signer });
		wallets.push(registered);
		expect(getWallets().get()).toContain(registered);
		registered.dispose();
		registered.dispose();
		expect(getWallets().get()).not.toContain(registered);
		const account = await connect(wallet);
		expect(account.address).toBe(accounts.getState().session!.account.address);
		expect(provider.beginPasskey).toHaveBeenCalledTimes(1);
	});

	it("connects silently to an existing session, returns immutable key snapshots and emits changes", async () => {
		const { wallet, accounts, provider } = await fixture({ signedIn: true });
		const listener = vi.fn();
		const off = wallet.features["standard:events"].on("change", listener);
		const account = (await wallet.features["standard:connect"].connect({ silent: true }))
			.accounts[0]!;
		const bytes = account.publicKey as Uint8Array;
		bytes.fill(0);
		expect(account.publicKey).not.toEqual(bytes);
		expect(Object.isFrozen(account)).toBe(true);
		expect(Object.isFrozen(wallet.accounts)).toBe(true);
		expect(listener).toHaveBeenLastCalledWith({ accounts: [account] });
		await wallet.features["standard:disconnect"].disconnect();
		expect(listener).toHaveBeenLastCalledWith({ accounts: [] });
		expect(accounts.getState().status).toBe("signed-in");
		expect(provider.signOut).not.toHaveBeenCalled();
		const reconnected = await connect(wallet);
		expect(reconnected).not.toBe(account);
		off();
		const count = listener.mock.calls.length;
		await accounts.signOut();
		expect(wallet.accounts).toEqual([]);
		expect(listener).toHaveBeenCalledTimes(count);
	});

	it("uses host UI connect and rejects callbacks that do not establish an account session", async () => {
		const host = vi.fn(async () => undefined);
		const { wallet, accounts, provider } = await fixture({ connect: host });
		await expect(connect(wallet)).rejects.toMatchObject({ code: "SESSION_REQUIRED" });
		host.mockImplementation(async () => {
			await accounts.signIn();
		});
		expect((await connect(wallet)).address).toBe(accounts.getState().session!.account.address);
		expect(host).toHaveBeenCalledTimes(2);
		expect(provider.beginPasskey).toHaveBeenCalledTimes(1);
	});

	it("keeps a pending connection valid across account action metadata notifications", async () => {
		const completed = deferred<VegakeyAccountSession>();
		const { wallet, accounts, provider, session } = await fixture();
		provider.completePasskey.mockImplementation(() => completed.promise);
		const pending = connect(wallet);
		await vi.waitFor(() => expect(provider.completePasskey).toHaveBeenCalled());
		expect(accounts.getState().pendingOperations).toContain("signIn");
		accounts.resetError();
		completed.resolve(session);
		expect((await pending).address).toBe(session.account.address);
	});

	it.each(["disconnect", "dispose", "sign-out", "close"] as const)(
		"does not expose a late sign-in after %s",
		async (action) => {
			const completed = deferred<VegakeyAccountSession>();
			const { wallet, accounts, provider, session } = await fixture();
			provider.completePasskey.mockImplementation(() => completed.promise);
			const pending = connect(wallet);
			const rejected = expect(pending).rejects.toMatchObject({
				code: action === "dispose" || action === "close" ? "CLIENT_CLOSED" : "STALE_OPERATION",
			});
			await vi.waitFor(() => expect(provider.completePasskey).toHaveBeenCalled());
			if (action === "disconnect") await wallet.features["standard:disconnect"].disconnect();
			if (action === "dispose") wallet.dispose();
			if (action === "sign-out") await accounts.signOut();
			if (action === "close") accounts.close();
			completed.resolve(session);
			await rejected;
			expect(wallet.accounts).toEqual([]);
		},
	);

	it("rejects an old host UI completion after its established session changes", async () => {
		const completed = deferred<void>();
		let establish!: () => Promise<unknown>;
		const { wallet, accounts } = await fixture({
			connect: async () => {
				await establish();
				await completed.promise;
			},
		});
		establish = () => accounts.signIn();
		const pending = connect(wallet);
		const rejected = expect(pending).rejects.toMatchObject({ code: "STALE_OPERATION" });
		await vi.waitFor(() => expect(accounts.getState().status).toBe("signed-in"));
		await accounts.signOut();
		await accounts.signIn();
		completed.resolve();
		await rejected;
		expect(wallet.accounts).toEqual([]);
	});

	it("clears expired sessions and does not expose another account until connect", async () => {
		const { wallet, accounts } = await fixture();
		await connect(wallet);
		const listener = vi.fn();
		wallet.features["standard:events"].on("change", listener);
		vi.setSystemTime(NOW + 60_001);
		expect(wallet.accounts).toEqual([]);
		expect(listener).toHaveBeenCalledWith({ accounts: [] });
		vi.setSystemTime(NOW);
		await accounts.signIn();
		expect(wallet.accounts).toEqual([]);
		expect(await connect(wallet)).toBeDefined();
	});

	it("does not deliver an old account event after a listener disconnects reentrantly", async () => {
		const { wallet } = await fixture({ signedIn: true });
		wallet.features["standard:events"].on("change", ({ accounts }) => {
			if (accounts?.length) void wallet.features["standard:disconnect"].disconnect();
		});
		const listener = vi.fn();
		wallet.features["standard:events"].on("change", listener);
		await expect(connect(wallet)).rejects.toMatchObject({ code: "STALE_OPERATION" });
		expect(listener).toHaveBeenCalledTimes(1);
		expect(listener).toHaveBeenCalledWith({ accounts: [] });
	});

	it("rejects a session on another chain without exposing an account", async () => {
		const { wallet, provider, session } = await fixture();
		provider.completePasskey.mockResolvedValue({
			...session,
			account: { ...session.account, chain: "solana:mainnet" },
		});
		await expect(connect(wallet)).rejects.toMatchObject({ code: "CHAIN_MISMATCH" });
		expect(wallet.accounts).toEqual([]);
	});

	it.each([1] as const)(
		"signs %s wire transactions with verified account signatures",
		async (version) => {
			const { wallet, keypair, signer, accounts } = await fixture();
			const account = await connect(wallet);
			const wire = transaction(keypair.publicKey, [], version).serialize();
			const result = await wallet.features["solana:signTransaction"].signTransaction({
				account,
				transaction: wire,
				chain: CHAIN,
			});
			const signed = VersionedTransaction.deserialize(result[0]!.signedTransaction);
			expect(await keypair.verifySignature(signed.signatures[0]!, signed.message.serialize())).toBe(
				true,
			);
			expect(signer.signTransaction).toHaveBeenCalledWith({
				session: accounts.getState().session,
				chain: CHAIN,
				transaction: wire,
			});
		},
	);
	it.each(["legacy", 0] as const)(
		"rejects %s inputs before invoking the signer",
		async (version) => {
			const { wallet, keypair, signer } = await fixture();
			const account = await connect(wallet);
			expect(wallet.features["solana:signTransaction"].supportedTransactionVersions).toEqual([1]);
			await expect(
				wallet.features["solana:signTransaction"].signTransaction({
					account,
					transaction: transaction(keypair.publicKey, [], version).serialize(),
				}),
			).rejects.toMatchObject({ code: "INVALID_TRANSACTION" });
			expect(signer.signTransaction).not.toHaveBeenCalled();
		},
	);

	it("accepts v1 wires above 1,232 bytes and rejects oversized or unconfigured wires", async () => {
		const { wallet, keypair, signer } = await fixture();
		const account = await connect(wallet);
		const tx = transaction(keypair.publicKey);
		tx.message.compiledInstructions[0]!.data = new Uint8Array(1500);
		expect(tx.serialize().length).toBeGreaterThan(1232);
		const [signed] = await wallet.features["solana:signTransaction"].signTransaction({
			account,
			transaction: tx.serialize(),
		});
		expect(VersionedTransaction.deserialize(signed!.signedTransaction).version).toBe(1);
		signer.signTransaction.mockClear();
		tx.message.compiledInstructions[0]!.data = new Uint8Array(4096);
		await expect(
			wallet.features["solana:signTransaction"].signTransaction({
				account,
				transaction: tx.serialize(),
			}),
		).rejects.toMatchObject({ code: "INVALID_TRANSACTION" });
		const missing = transaction(keypair.publicKey);
		if (missing.message.version === 1) delete missing.message.transactionConfig;
		await expect(
			wallet.features["solana:signTransaction"].signTransaction({
				account,
				transaction: missing.serialize(),
			}),
		).rejects.toMatchObject({ code: "INVALID_TRANSACTION" });
		expect(signer.signTransaction).not.toHaveBeenCalled();
	});

	it("allows partially signed transactions and preserves preexisting other signatures", async () => {
		const { wallet, keypair, signer } = await fixture();
		const account = await connect(wallet);
		const other = await Keypair.generate();
		const unsigned = transaction(other.publicKey, [keypair.publicKey]);
		let result = await wallet.features["solana:signTransaction"].signTransaction({
			account,
			transaction: unsigned.serialize(),
		});
		expect(
			VersionedTransaction.deserialize(result[0]!.signedTransaction).signatures[0]!.every(
				(byte) => byte === 0,
			),
		).toBe(true);
		await unsigned.sign([other]);
		result = await wallet.features["solana:signTransaction"].signTransaction({
			account,
			transaction: unsigned.serialize(),
		});
		expect(VersionedTransaction.deserialize(result[0]!.signedTransaction).signatures[0]).toEqual(
			unsigned.signatures[0],
		);
		signer.signTransaction.mockImplementation(async ({ transaction: wire }) => {
			const signed = VersionedTransaction.deserialize(await signWire(wire, keypair));
			signed.signatures[0]!.fill(0);
			return signed.serialize();
		});
		await expect(
			wallet.features["solana:signTransaction"].signTransaction({
				account,
				transaction: unsigned.serialize(),
			}),
		).rejects.toMatchObject({ code: "INVALID_SIGNER_RESPONSE" });
	});

	it("rejects lookalike and old issued accounts before invoking the signer", async () => {
		const { wallet, keypair, signer } = await fixture();
		const old = await connect(wallet);
		const wire = transaction(keypair.publicKey).serialize();
		await expect(
			wallet.features["solana:signTransaction"].signTransaction({
				account: { ...old },
				transaction: wire,
			}),
		).rejects.toMatchObject({ code: "INVALID_ACCOUNT" });
		await wallet.features["standard:disconnect"].disconnect();
		await connect(wallet);
		await expect(
			wallet.features["solana:signTransaction"].signTransaction({
				account: old,
				transaction: wire,
			}),
		).rejects.toMatchObject({ code: "INVALID_ACCOUNT" });
		expect(signer.signTransaction).not.toHaveBeenCalled();
	});

	it("validates the whole batch for chain, signer membership, version and canonical wire before signing", async () => {
		const { wallet, keypair, signer } = await fixture();
		const account = await connect(wallet);
		const valid = { account, transaction: transaction(keypair.publicKey).serialize() };
		const version = Uint8Array.from(valid.transaction);
		version[0] = 0x82;
		const trailing = Uint8Array.from([...valid.transaction, 0]);
		const badInputs = [
			{ ...valid, chain: "solana:mainnet" as const },
			{ account, transaction: transaction((await Keypair.generate()).publicKey).serialize() },
			{ account, transaction: version },
			{ account, transaction: Uint8Array.of(1, 2, 3) },
			{ account, transaction: trailing },
		];
		for (const invalid of badInputs) {
			await expect(
				wallet.features["solana:signTransaction"].signTransaction(valid, invalid),
			).rejects.toBeDefined();
		}
		expect(signer.signTransaction).not.toHaveBeenCalled();
	});

	it.each(["changed message", "missing signature", "another key"])(
		"rejects signer response with %s",
		async (response) => {
			const { wallet, keypair, signer } = await fixture();
			const account = await connect(wallet);
			const wire = transaction(keypair.publicKey).serialize();
			if (response === "changed message") {
				const changed = transaction(keypair.publicKey);
				changed.message.recentBlockhash = blockhash((await Keypair.generate()).address);
				signer.signTransaction.mockResolvedValue(await signWire(changed.serialize(), keypair));
			} else if (response === "missing signature") signer.signTransaction.mockResolvedValue(wire);
			else {
				const other = await Keypair.generate();
				const bad = VersionedTransaction.deserialize(wire);
				bad.signatures[0] = await other.signBytes(bad.message.serialize());
				signer.signTransaction.mockResolvedValue(bad.serialize());
			}
			await expect(
				wallet.features["solana:signTransaction"].signTransaction({ account, transaction: wire }),
			).rejects.toMatchObject({ code: "INVALID_SIGNER_RESPONSE" });
		},
	);

	it("snapshots every transaction before awaiting and keeps validation bytes separate from signer mutation", async () => {
		const { wallet, keypair, signer } = await fixture();
		const account = await connect(wallet);
		const gate = deferred<void>();
		const first = transaction(keypair.publicKey).serialize();
		const second = Uint8Array.from(first);
		let count = 0;
		signer.signTransaction.mockImplementation(async ({ transaction: wire }) => {
			if (++count === 1) await gate.promise;
			return signWire(wire, keypair);
		});
		const pending = wallet.features["solana:signTransaction"].signTransaction(
			{ account, transaction: first },
			{ account, transaction: second },
		);
		first.fill(0);
		second.fill(0);
		gate.resolve();
		expect(await pending).toHaveLength(2);
		signer.signTransaction.mockImplementation(async ({ transaction: wire }) => {
			const changed = VersionedTransaction.deserialize(wire);
			changed.message.recentBlockhash = blockhash((await Keypair.generate()).address);
			const result = await signWire(changed.serialize(), keypair);
			wire.set(result);
			return wire;
		});
		await expect(
			wallet.features["solana:signTransaction"].signTransaction({
				account,
				transaction: transaction(keypair.publicKey).serialize(),
			}),
		).rejects.toMatchObject({ code: "INVALID_SIGNER_RESPONSE" });
	});

	it.each(["disconnect", "dispose", "sign-out", "expiry", "replacement", "close"] as const)(
		"rejects pending transaction output after %s",
		async (action) => {
			const { wallet, keypair, signer, accounts } = await fixture();
			const account = await connect(wallet);
			const wire = transaction(keypair.publicKey).serialize();
			const gate = deferred<Uint8Array>();
			signer.signTransaction.mockImplementation(() => gate.promise);
			const pending = wallet.features["solana:signTransaction"].signTransaction({
				account,
				transaction: wire,
			});
			const rejected = expect(pending).rejects.toMatchObject({
				code: action === "dispose" || action === "close" ? "CLIENT_CLOSED" : "STALE_OPERATION",
			});
			if (action === "disconnect") await wallet.features["standard:disconnect"].disconnect();
			if (action === "dispose") wallet.dispose();
			if (action === "sign-out" || action === "replacement") await accounts.signOut();
			if (action === "replacement") {
				await accounts.signIn();
				await connect(wallet);
			}
			if (action === "expiry") vi.setSystemTime(NOW + 60_001);
			if (action === "close") accounts.close();
			gate.resolve(await signWire(wire, keypair));
			await rejected;
			if (action !== "replacement") expect(wallet.accounts).toEqual([]);
		},
	);

	it.each(["transaction", "message"] as const)(
		"rechecks the connection after asynchronous %s signature verification",
		async (kind) => {
			const { wallet, keypair } = await fixture({ messages: true });
			const account = await connect(wallet);
			const gate = deferred<boolean>();
			const verify = vi
				.spyOn(PublicKey.prototype, "verifySignature")
				.mockImplementation(() => gate.promise);
			const pending =
				kind === "transaction"
					? wallet.features["solana:signTransaction"].signTransaction({
							account,
							transaction: transaction(keypair.publicKey).serialize(),
						})
					: wallet.features["solana:signMessage"]!.signMessage({
							account,
							message: Uint8Array.of(1),
						});
			const rejected = expect(pending).rejects.toMatchObject({ code: "STALE_OPERATION" });
			await vi.waitFor(() => expect(verify).toHaveBeenCalled());
			await wallet.features["standard:disconnect"].disconnect();
			gate.resolve(true);
			await rejected;
		},
	);

	it("signs exact message snapshots with Ed25519 and rejects signatures by another key or mutated message", async () => {
		const { wallet, keypair, signMessage } = await fixture({ messages: true });
		const account = await connect(wallet);
		const gate = deferred<void>();
		signMessage.mockImplementation(async ({ message }) => {
			await gate.promise;
			return keypair.signBytes(message);
		});
		const message = Uint8Array.of(1, 2, 3);
		const pending = wallet.features["solana:signMessage"]!.signMessage({ account, message });
		message.fill(9);
		gate.resolve();
		const [signed] = await pending;
		expect(signed!.signedMessage).toEqual(Uint8Array.of(1, 2, 3));
		expect(signed!.signatureType).toBe("ed25519");
		expect(await keypair.verifySignature(signed!.signature, signed!.signedMessage)).toBe(true);
		const other = await Keypair.generate();
		signMessage.mockImplementation(({ message: bytes }) => other.signBytes(bytes));
		await expect(
			wallet.features["solana:signMessage"]!.signMessage({ account, message }),
		).rejects.toMatchObject({ code: "INVALID_SIGNER_RESPONSE" });
		signMessage.mockImplementation(({ message: bytes }) => {
			bytes.fill(7);
			return keypair.signBytes(bytes);
		});
		await expect(
			wallet.features["solana:signMessage"]!.signMessage({ account, message }),
		).rejects.toMatchObject({ code: "INVALID_SIGNER_RESPONSE" });
	});

	it.each(["disconnect", "dispose", "expiry"] as const)(
		"rejects pending message signatures after %s",
		async (action) => {
			const { wallet, keypair, signMessage } = await fixture({ messages: true });
			const account = await connect(wallet);
			const gate = deferred<Uint8Array>();
			signMessage.mockImplementation(() => gate.promise);
			const message = Uint8Array.of(1, 2, 3);
			const pending = wallet.features["solana:signMessage"]!.signMessage({ account, message });
			const rejected = expect(pending).rejects.toMatchObject({
				code: action === "dispose" ? "CLIENT_CLOSED" : "STALE_OPERATION",
			});
			if (action === "disconnect") await wallet.features["standard:disconnect"].disconnect();
			if (action === "dispose") wallet.dispose();
			if (action === "expiry") vi.setSystemTime(NOW + 60_001);
			gate.resolve(await keypair.signBytes(message));
			await rejected;
		},
	);
});
