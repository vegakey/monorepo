// @vitest-environment node
import { Connection } from "@solana/web3.js";
import type { PasskeyWalletClientOptions } from "@vegakey/sdk/passkey-wallet/client";
import { afterEach, expect, it, vi } from "vitest";
import { localnetInitialFundingStorageKey } from "./localnet-wallet-funding";

const mock = vi.hoisted(() => ({
	createClient: vi.fn(),
	createSponsor: vi.fn(async () => ({})),
	enabled: true,
}));
vi.mock("./localnet-config", () => ({
	get playgroundLocalnetEnabled() {
		return mock.enabled;
	},
}));
vi.mock("@vegakey/sdk/passkey-wallet/client", () => ({
	createPasskeyWalletClient: mock.createClient,
}));
vi.mock("@vegakey/sdk/passkey-wallet/sponsorship", () => ({
	createPasskeyWalletSponsorshipProxy: mock.createSponsor,
}));

const GENESIS = "11111111111111111111111111111111";
const VAULT = "1nc1nerator11111111111111111111111111111111";
const SIGNATURE = "2".repeat(88);

async function openWallet() {
	const { getPlaygroundLocalnetWallet } = await import("./localnet-wallet");
	return getPlaygroundLocalnetWallet();
}

/** Small transactional IndexedDB fixture. New credentials and funding evidence share storage. */
function indexedDatabase(records: Map<string, unknown>) {
	return {
		open: () => {
			const open = new EventTarget();
			const database = {
				close() {},
				transaction: () => {
					const transaction = new EventTarget();
					const changes = new Map(records);
					let pending = 0;
					let aborted = false;
					const abort = () => {
						aborted = true;
						transaction.dispatchEvent(new Event("abort"));
					};
					const request = (operation: () => unknown) => {
						pending++;
						const result = new EventTarget();
						queueMicrotask(() => {
							if (aborted) return;
							try {
								Object.assign(result, { result: operation() });
							} catch {
								abort();
								return;
							}
							result.dispatchEvent(new Event("success"));
							pending--;
							queueMicrotask(() => {
								if (pending || aborted) return;
								records.clear();
								for (const [key, value] of changes) records.set(key, value);
								transaction.dispatchEvent(new Event("complete"));
							});
						});
						return result;
					};
					Object.assign(transaction, {
						abort,
						objectStore: () => ({
							get: (key: string) => request(() => changes.get(key)),
							add: (value: unknown, key: string) =>
								request(() => {
									if (changes.has(key)) throw new Error("Existing record retained");
									changes.set(key, structuredClone(value));
								}),
							put: (value: unknown, key: string) =>
								request(() => changes.set(key, structuredClone(value))),
						}),
					});
					return transaction;
				},
			};
			Object.assign(open, { result: database });
			queueMicrotask(() => open.dispatchEvent(new Event("success")));
			return open;
		},
	};
}

async function fixture(sponsored = false) {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
	vi.resetModules();
	mock.enabled = true;
	const records = new Map<string, unknown>();
	const events: string[] = [];
	let locked = false;
	let balance = 0n;
	let walletAddress = "";
	const requireLock = () => expect(locked).toBe(true);
	const initialize = vi.fn(async () => {
		requireLock();
		events.push("initialize");
	});
	const client = { vaultAddress: VAULT, initialize, getWalletState: vi.fn(async () => ({})) };
	mock.createClient.mockImplementation(async (options: PasskeyWalletClientOptions) => {
		walletAddress = (
			"publicKey" in options.wallet ? options.wallet.publicKey : options.wallet
		).toBase58();
		return { ...client, walletStateAddress: walletAddress };
	});
	vi.stubGlobal("navigator", {
		locks: {
			request: vi.fn(async (_name, settings, callback) => {
				if (typeof settings === "function") callback = settings;
				expect(locked).toBe(false);
				locked = true;
				try {
					return await callback({});
				} finally {
					locked = false;
				}
			}),
		},
	});
	vi.stubGlobal("location", { origin: "http://localhost:3000", hostname: "localhost" });
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => ({
			ok: true,
			json: async () => ({
				programAddress: GENESIS,
				genesisHash: GENESIS,
				rpcPath: "/__vegakey/localnet/rpc",
				...(sponsored ? { sponsorshipPath: "/__vegakey/localnet/sponsorship" } : {}),
			}),
		})),
	);
	vi.stubGlobal("indexedDB", indexedDatabase(records));
	const genesis = vi.spyOn(Connection.prototype, "getGenesisHash").mockImplementation(async () => {
		requireLock();
		return GENESIS as Awaited<ReturnType<Connection["getGenesisHash"]>>;
	});
	const account = vi.spyOn(Connection.prototype, "getAccountInfo").mockImplementation(async () => {
		requireLock();
		return { executable: false } as Awaited<ReturnType<Connection["getAccountInfo"]>>;
	});
	vi.spyOn(Connection.prototype, "getBalance").mockImplementation(async (address) => {
		requireLock();
		return (address.toBase58() === VAULT ? balance : 5_000_000_000n) as Awaited<
			ReturnType<Connection["getBalance"]>
		>;
	});
	const airdrop = vi
		.spyOn(Connection.prototype, "requestAirdrop")
		.mockImplementation(async (address, amount) => {
			requireLock();
			expect(address.toBase58()).toBe(VAULT);
			expect(amount).toBe(1_000_000_000);
			events.push("airdrop");
			balance += 1_000_000_000n;
			return SIGNATURE;
		});
	vi.spyOn(Connection.prototype, "getSignatureStatuses").mockImplementation(async () => {
		requireLock();
		return {
			context: { slot: 1n },
			value: [{ confirmationStatus: "confirmed", err: null, slot: 1n, confirmations: 1n }],
		} as Awaited<ReturnType<Connection["getSignatureStatuses"]>>;
	});
	return {
		openWallet,
		records,
		events,
		airdrop,
		genesis,
		account,
		initialize,
		fundingKey: () =>
			localnetInitialFundingStorageKey(location.origin, GENESIS, GENESIS, walletAddress),
		spend: () => {
			balance = 0n;
		},
	};
}

afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

it.each([false, true])(
	"funds a new vault after returning the adapter (sponsored: %s)",
	async (sponsored) => {
		const f = await fixture(sponsored);
		const wallet = await f.openWallet();
		expect(wallet.address).toBe(VAULT);
		expect(mock.createClient.mock.calls[0]![0]).toMatchObject({
			transactionVersion: 1,
		});
		expect(f.events).toEqual(["initialize"]);
		expect(f.records.get(f.fundingKey())).toEqual({ state: "ready" });
		expect(f.airdrop).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(0);
		expect(f.events).toEqual(["initialize", "airdrop"]);
		expect(f.records.get(f.fundingKey())).toEqual({ state: "complete" });
		expect(f.genesis).not.toHaveBeenCalled();
		if (sponsored) {
			expect(mock.createClient.mock.calls[0]![0].payer).toBeUndefined();
			expect((f.records.get(GENESIS) as Uint8Array).slice(0, 64).some((byte) => byte !== 0)).toBe(
				false,
			);
		}
		f.spend();
		vi.resetModules();
		await f.openWallet();
		await vi.advanceTimersByTimeAsync(0);
		expect(f.airdrop).toHaveBeenCalledOnce();
	},
);

it("does not fail account creation or issue a second airdrop after a background faucet error", async () => {
	const f = await fixture(true);
	f.airdrop.mockRejectedValueOnce(new Error("Faucet unavailable"));
	await expect(f.openWallet()).resolves.toHaveProperty("address", VAULT);
	await vi.advanceTimersByTimeAsync(0);
	expect(f.records.get(f.fundingKey())).toEqual({ state: "requested", balance: 0n });
	vi.resetModules();
	await expect(f.openWallet()).resolves.toHaveProperty("address", VAULT);
	await vi.advanceTimersByTimeAsync(0);
	expect(f.airdrop).toHaveBeenCalledOnce();
});

it("returns the wallet while the background faucet remains pending", async () => {
	const f = await fixture(true);
	let finish!: (signature: string) => void;
	f.airdrop.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				finish = resolve;
			}),
	);
	await expect(f.openWallet()).resolves.toHaveProperty("address", VAULT);
	await vi.advanceTimersByTimeAsync(0);
	expect(f.airdrop).toHaveBeenCalledOnce();
	expect(f.records.get(f.fundingKey())).toEqual({ state: "requested", balance: 0n });
	finish(SIGNATURE);
	await vi.advanceTimersByTimeAsync(0);
	expect(f.records.get(f.fundingKey())).toEqual({ state: "complete" });
});

it("retains corrupt funding evidence without failing account creation or contacting the faucet", async () => {
	const f = await fixture(true);
	await f.openWallet();
	f.records.set(f.fundingKey(), { state: "broken" });
	await vi.advanceTimersByTimeAsync(0);
	expect(f.airdrop).not.toHaveBeenCalled();
	vi.resetModules();
	await expect(f.openWallet()).resolves.toHaveProperty("address", VAULT);
	await vi.advanceTimersByTimeAsync(0);
	expect(f.airdrop).not.toHaveBeenCalled();
	expect(f.records.get(f.fundingKey())).toEqual({ state: "broken" });
});

it("keeps initial funding behind an unresolved action journal", async () => {
	const f = await fixture(true);
	await f.openWallet();
	// An action reached the journal after the account returned but before background work ran.
	const walletAddress = mock.createClient.mock.calls[0]![0].wallet.publicKey.toBase58();
	f.records.set(
		`transaction-v1:${JSON.stringify([location.origin, GENESIS, GENESIS, walletAddress])}`,
		{
			signature: SIGNATURE,
			kind: "transfer",
			lastValidBlockHeight: 1000n,
		},
	);
	vi.resetModules();
	await expect(f.openWallet()).resolves.toHaveProperty("address", VAULT);
	await vi.advanceTimersByTimeAsync(0);
	expect(f.initialize).toHaveBeenCalledOnce();
	expect(f.airdrop).not.toHaveBeenCalled();
	expect(f.records.get(f.fundingKey())).toEqual({ state: "ready" });
});

it("skips an existing depleted wallet without initial funding evidence", async () => {
	const f = await fixture(true);
	await f.openWallet();
	// Model credentials saved by an older playground version with an existing on-chain wallet.
	f.records.delete(f.fundingKey());
	await vi.advanceTimersByTimeAsync(0);
	expect(f.account).toHaveBeenCalledOnce();
	expect(f.records.get(f.fundingKey())).toEqual({ state: "complete" });
	expect(f.airdrop).not.toHaveBeenCalled();
});

it("excludes public-network mode before a faucet request", async () => {
	const f = await fixture(true);
	mock.enabled = false;
	vi.resetModules();
	await expect(f.openWallet()).rejects.toThrow("Start just playground-localnet");
	expect(f.airdrop).not.toHaveBeenCalled();
});
