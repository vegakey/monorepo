// @vitest-environment node
import { webcrypto } from "node:crypto";
import {
	Keypair,
	SystemInstruction,
	SystemProgram,
	TransactionInstruction,
	VersionedTransaction,
} from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlaygroundDevnetWallet } from "./devnet-wallet";

beforeEach(() => {
	vi.stubEnv("DEV", false);
});

afterEach(() => {
	vi.unstubAllEnvs();
});

const BLOCKHASH = "11111111111111111111111111111111";
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const AIRDROP_SIGNATURE = base58(new Uint8Array(64).fill(7));

function base58(bytes: Uint8Array): string {
	let value = BigInt(`0x${Buffer.from(bytes).toString("hex")}`);
	let encoded = "";
	while (value > 0n) {
		encoded = BASE58[Number(value % 58n)] + encoded;
		value /= 58n;
	}
	for (const byte of bytes) {
		if (byte) break;
		encoded = `1${encoded}`;
	}
	return encoded;
}

// Minimal IndexedDB event transport with serialized readwrite transactions and
// commit/abort semantics. The application uses real WebCrypto and real web3.js.
function indexedDBTransport() {
	let records = new Map<IDBValidKey, unknown>();
	let transactions = Promise.resolve();
	let created = false;
	let failCommit = false;
	const modes: IDBTransactionMode[] = [];
	const database = {
		close: vi.fn(),
		createObjectStore: vi.fn(),
		transaction: (name: string, mode: IDBTransactionMode) => {
			modes.push(mode);
			const local = new Map<IDBValidKey, unknown>();
			const requests: (() => void)[] = [];
			let aborted = false;
			const transaction = Object.assign(new EventTarget(), {
				error: null,
				abort: () => {
					aborted = true;
				},
				objectStore: () => ({
					get: (key: IDBValidKey) => {
						const request = Object.assign(new EventTarget(), {
							result: undefined as unknown,
						});
						requests.push(() => {
							request.result = local.get(key);
							request.dispatchEvent(new Event("success"));
						});
						return request;
					},
					add: (value: Uint8Array, key: IDBValidKey) => {
						if (local.has(key)) throw new Error("ConstraintError");
						local.set(key, Uint8Array.from(value));
					},
				}),
			});
			transactions = transactions.then(
				() =>
					new Promise<void>((resolve) => {
						for (const [key, value] of records) local.set(key, value);
						for (const request of requests) request();
						queueMicrotask(() => {
							if (aborted || failCommit) transaction.dispatchEvent(new Event("abort"));
							else {
								records = local;
								transaction.dispatchEvent(new Event("complete"));
							}
							resolve();
						});
					}),
			);
			return transaction;
		},
	};
	return {
		factory: {
			open: vi.fn(() => {
				const request = Object.assign(new EventTarget(), {
					result: database,
				});
				queueMicrotask(() => {
					if (!created) {
						created = true;
						request.dispatchEvent(new Event("upgradeneeded"));
					}
					request.dispatchEvent(new Event("success"));
				});
				return request;
			}),
		} as unknown as IDBFactory,
		modes,
		close: database.close,
		get records() {
			return records;
		},
		set failCommit(value: boolean) {
			failCommit = value;
		},
	};
}

function webLocksTransport() {
	const held = new Set<string>();
	return {
		request: vi.fn(
			async (
				name: string,
				_options: unknown,
				callback: (lock: object | null) => Promise<unknown>,
			) => {
				if (held.has(name)) return callback(null);
				held.add(name);
				try {
					return await callback({});
				} finally {
					held.delete(name);
				}
			},
		),
	};
}

type RpcRequest = { id: string; method: string; params: unknown[] };
type Status = {
	slot: number;
	confirmations: number | null;
	err: unknown;
	confirmationStatus: string;
};
const confirmed: Status = {
	slot: 10,
	confirmations: 1,
	err: null,
	confirmationStatus: "confirmed",
};

describe.each([
	{ network: "devnet", label: "Devnet" },
	{ network: "testnet", label: "Testnet" },
])("persistent playground $label wallet", ({ network }) => {
	async function loadWalletModule() {
		if (network === "devnet") {
			const module = await import("./devnet-wallet");
			return { getWallet: module.getPlaygroundDevnetWallet };
		}
		const module = await import("./testnet-wallet");
		return { getWallet: module.getPlaygroundTestnetWallet };
	}
	let storage: ReturnType<typeof indexedDBTransport>;
	let wallet: PlaygroundDevnetWallet;
	let recipient: string;
	let status: Status | null;
	let calls: RpcRequest[];
	let submitted: VersionedTransaction[];
	let hook: ((request: RpcRequest) => Promise<void>) | undefined;
	let errors: Map<string, { code: number; message: string }>;
	let airdropSignature: string;

	beforeEach(async () => {
		vi.resetModules();
		vi.stubGlobal("crypto", webcrypto);
		storage = indexedDBTransport();
		vi.stubGlobal("indexedDB", storage.factory);
		vi.stubGlobal("navigator", { locks: webLocksTransport() });
		status = confirmed;
		calls = [];
		submitted = [];
		hook = undefined;
		errors = new Map();
		airdropSignature = AIRDROP_SIGNATURE;
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string, options: RequestInit) => {
				expect(url).toBe(`https://api.${network}.solana.com`);
				const request = JSON.parse(options.body as string) as RpcRequest;
				calls.push(request);
				await hook?.(request);
				let result: unknown;
				if (!errors.has(request.method)) {
					switch (request.method) {
						case "getBalance":
							result = { context: { slot: 10 }, value: 1234567890 };
							break;
						case "getLatestBlockhash":
							result = {
								context: { slot: 10 },
								value: { blockhash: BLOCKHASH, lastValidBlockHeight: 100 },
							};
							break;
						case "requestAirdrop":
							result = airdropSignature;
							break;
						case "getSignatureStatuses":
							result = { context: { slot: 10 }, value: [status] };
							break;
						case "sendTransaction": {
							const transaction = VersionedTransaction.deserialize(
								Buffer.from(request.params[0] as string, "base64"),
							);
							submitted.push(transaction);
							result = base58(transaction.signatures[0]!);
							break;
						}
						default:
							throw new Error(`Unexpected RPC ${request.method}`);
					}
				}
				return new Response(
					JSON.stringify({
						jsonrpc: "2.0",
						id: request.id,
						...(errors.has(request.method) ? { error: errors.get(request.method) } : { result }),
					}),
					{ headers: { "Content-Type": "application/json" } },
				);
			}),
		);
		recipient = (await Keypair.generate()).publicKey.toBase58();
		wallet = await (await loadWalletModule()).getWallet();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("memoizes initialization and keeps the committed destination across reloads", async () => {
		const module = await loadWalletModule();
		expect(await module.getWallet()).toBe(wallet);
		vi.resetModules();
		const other = await (await loadWalletModule()).getWallet();
		expect(other.address).toBe(wallet.address);
		expect(storage.records.size).toBe(1);
		expect(storage.modes).toEqual(["readwrite", "readwrite"]);
		expect(Object.keys(wallet).toSorted()).toEqual([
			"address",
			"getBalance",
			"network",
			"requestAirdrop",
			"sendSol",
		]);
		expect(wallet.network).toBe(network);
	});

	it("atomically chooses one destination when two popup contexts initialize together", async () => {
		// Both contexts start against an empty database with separate module caches.
		storage = indexedDBTransport();
		vi.stubGlobal("indexedDB", storage.factory);
		vi.resetModules();
		const firstModule = await loadWalletModule();
		vi.resetModules();
		const secondModule = await loadWalletModule();
		const [first, second] = await Promise.all([firstModule.getWallet(), secondModule.getWallet()]);
		expect(first.address).toBe(second.address);
		expect(storage.records.size).toBe(1);
		expect(storage.modes).toEqual(["readwrite", "readwrite"]);
	});

	it("opens storage while generating the key but starts the transaction only after both finish", async () => {
		storage = indexedDBTransport();
		vi.stubGlobal("indexedDB", storage.factory);
		const candidate = await Keypair.generate();
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		vi.spyOn(Keypair, "generate").mockImplementationOnce(async () => {
			await gate;
			return candidate;
		});
		vi.resetModules();
		const initialization = (await loadWalletModule()).getWallet();
		await vi.waitFor(() => expect(storage.factory.open).toHaveBeenCalledTimes(1));
		expect(storage.modes).toEqual([]);
		release();
		expect((await initialization).address).toBe(candidate.publicKey.toBase58());
		expect(storage.modes).toEqual(["readwrite"]);
	});

	it("closes opened storage when parallel key generation fails without committing a destination", async () => {
		storage = indexedDBTransport();
		vi.stubGlobal("indexedDB", storage.factory);
		vi.spyOn(Keypair, "generate").mockRejectedValueOnce(new Error("Key generation failed"));
		vi.resetModules();
		await expect((await loadWalletModule()).getWallet()).rejects.toThrow("Key generation failed");
		expect(storage.close).toHaveBeenCalledTimes(1);
		expect(storage.modes).toEqual([]);
		expect(storage.records.size).toBe(0);
	});

	it("does not expose a destination before persistence commits and retries a failed initialization", async () => {
		storage = indexedDBTransport();
		storage.failCommit = true;
		vi.stubGlobal("indexedDB", storage.factory);
		vi.resetModules();
		const module = await loadWalletModule();
		await expect(module.getWallet()).rejects.toThrow("could not be saved");
		expect(storage.records.size).toBe(0);
		storage.failCommit = false;
		const recovered = await module.getWallet();
		expect(recovered.address).toBeTruthy();
		expect(storage.records.size).toBe(1);
	});

	it("fails closed for corrupt storage instead of replacing its destination", async () => {
		storage.records.set(`${network}-v1`, new Uint8Array(3));
		vi.resetModules();
		await expect((await loadWalletModule()).getWallet()).rejects.toThrow("not replaced");
		expect(storage.records.get(`${network}-v1`)).toEqual(new Uint8Array(3));
	});

	it("reads a real bigint balance without a genesis RPC", async () => {
		expect(await wallet.getBalance()).toBe(1234567890n);
		expect(calls.map(({ method }) => method)).toEqual(["getBalance"]);
		expect(calls[0]!.params[0]).toBe(wallet.address);
	});

	it.each([
		["0.000000001", 1n],
		["1.000000009", 1000000009n],
		["9007199.254740993", 9007199254740993n],
		["18446744073.709551615", 18446744073709551615n],
	])("signs a v1 transfer of exactly %s SOL", async (amount, lamports) => {
		const signature = await wallet.sendSol({ recipient, amount });
		expect(signature).toBe(base58(submitted[0]!.signatures[0]!));
		expect(submitted).toHaveLength(1);
		const transaction = submitted[0]!;
		expect(transaction.version).toBe(1);
		if (transaction.message.version !== 1) throw new Error("Expected a v1 transaction");
		expect(transaction.message.transactionConfig).toMatchObject({
			computeUnitLimit: 1_400_000,
			loadedAccountsDataSizeLimit: 64 * 1024 * 1024,
			priorityFeeLamports: 0n,
		});
		expect(transaction.serialize().length).toBeLessThanOrEqual(4096);
		expect(transaction.message.staticAccountKeys[0]!.toBase58()).toBe(wallet.address);
		expect(
			await transaction.message.staticAccountKeys[0]!.verifySignature(
				transaction.signatures[0]!,
				transaction.message.serialize(),
			),
		).toBe(true);
		const instruction = transaction.message.compiledInstructions[0]!;
		expect(
			transaction.message.staticAccountKeys[instruction.programIdIndex]!.equals(
				SystemProgram.programId,
			),
		).toBe(true);
		const decoded = SystemInstruction.decodeTransfer(
			new TransactionInstruction({
				programId: SystemProgram.programId,
				keys: instruction.accountKeyIndexes.map((index) => ({
					pubkey: transaction.message.staticAccountKeys[index]!,
					isSigner: index === 0,
					isWritable: true,
				})),
				data: instruction.data,
			}),
		);
		expect(decoded.fromPubkey.toBase58()).toBe(wallet.address);
		expect(decoded.toPubkey.toBase58()).toBe(recipient);
		expect(decoded.lamports).toBe(lamports);
		expect(calls.map(({ method }) => method)).toEqual([
			"getLatestBlockhash",
			"sendTransaction",
			"getSignatureStatuses",
		]);
		expect(calls.find(({ method }) => method === "sendTransaction")!.params[1]).toMatchObject({
			maxRetries: 0,
			preflightCommitment: "confirmed",
		});
	});

	it.each([
		"0",
		"0.000000000",
		"-1",
		"+1",
		"1e-9",
		"0.0000000001",
		"1.",
		".1",
		"01",
		" 1",
		"NaN",
		"18446744073.709551616",
	])("rejects invalid amount %s before RPC", async (amount) => {
		await expect(wallet.sendSol({ recipient, amount })).rejects.toThrow();
		expect(calls).toHaveLength(0);
	});

	it.each(["invalid", "self"])("rejects %s recipients before RPC", async (value) => {
		await expect(
			wallet.sendSol({ recipient: value === "self" ? wallet.address : value, amount: "1" }),
		).rejects.toThrow(/recipient/);
		expect(calls).toHaveLength(0);
	});

	it("requires a confirmed or finalized status with no execution error", async () => {
		status = { ...confirmed, err: { InstructionError: [0, "InsufficientFunds"] } };
		await expect(wallet.sendSol({ recipient, amount: "1" })).rejects.toThrow(
			/transaction .* failed/,
		);
		expect(submitted).toHaveLength(1);
	});

	it("does not accept processed as success and never resubmits after timeout", async () => {
		vi.useFakeTimers();
		status = { ...confirmed, confirmationStatus: "processed" };
		const pending = wallet.sendSol({ recipient, amount: "1" });
		const result = expect(pending).rejects.toThrow(
			/Confirmation timed out.*may still complete.*before sending again/,
		);
		// Signing is real asynchronous WebCrypto, so let native I/O complete first.
		await vi.waitFor(() => expect(submitted).toHaveLength(1));
		await vi.advanceTimersByTimeAsync(61_000);
		await result;
		expect(calls.filter(({ method }) => method === "sendTransaction")).toHaveLength(1);
	});

	it("keeps the public signature when confirmation RPC fails", async () => {
		errors.set("getSignatureStatuses", { code: -32000, message: "node unavailable" });
		await expect(wallet.sendSol({ recipient, amount: "1" })).rejects.toThrow(
			/Confirmation could not be read.*may still complete/,
		);
		expect(submitted).toHaveLength(1);
	});

	it("retains the signed transaction signature after an uncertain submission without retrying", async () => {
		errors.set("sendTransaction", { code: -32000, message: "node disconnected" });
		const error: unknown = await wallet
			.sendSol({ recipient, amount: "1" })
			.catch((cause: unknown) => cause);
		const requests = calls.filter(({ method }) => method === "sendTransaction");
		expect(requests).toHaveLength(1);
		const signed = VersionedTransaction.deserialize(
			Buffer.from(requests[0]!.params[0] as string, "base64"),
		);
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toContain(base58(signed.signatures[0]!));
		expect((error as Error).message).toContain("may still complete");
		expect(calls.some(({ method }) => method === "getSignatureStatuses")).toBe(false);
	});

	it("accepts finalized confirmation", async () => {
		status = { ...confirmed, confirmations: null, confirmationStatus: "finalized" };
		await expect(wallet.sendSol({ recipient, amount: "1" })).resolves.toBeTruthy();
	});

	it("suppresses concurrent sends and airdrops across calls and popup contexts", async () => {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		hook = async ({ method }) => {
			if (method === "getLatestBlockhash") await gate;
		};
		const first = wallet.sendSol({ recipient, amount: "1" });
		await expect(wallet.sendSol({ recipient, amount: "1" })).rejects.toThrow("already in progress");
		await expect(wallet.requestAirdrop()).rejects.toThrow("already in progress");
		vi.resetModules();
		const popup = await (await loadWalletModule()).getWallet();
		await expect(popup.requestAirdrop()).rejects.toThrow("another window");
		expect(navigator.locks.request).toHaveBeenCalledWith(
			`vegakey-playground-${network}-mutation:${wallet.address}`,
			{ ifAvailable: true },
			expect.any(Function),
		);
		await expect(wallet.getBalance()).resolves.toBe(1234567890n);
		await expect(popup.getBalance()).resolves.toBe(1234567890n);
		release();
		await first;
		expect(submitted).toHaveLength(1);
	});

	it.each(["initial", "blockhash", "signing"])(
		"prevents sending when aborted at %s",
		async (phase) => {
			const controller = new AbortController();
			if (phase === "initial") controller.abort();
			if (phase === "signing") {
				const sign = VersionedTransaction.prototype.sign;
				vi.spyOn(VersionedTransaction.prototype, "sign").mockImplementationOnce(
					async function (this: VersionedTransaction, signers) {
						await sign.call(this, signers);
						controller.abort();
					},
				);
			}
			hook = async ({ method }) => {
				if (phase === "blockhash" && method === "getLatestBlockhash") controller.abort();
			};
			await expect(
				wallet.sendSol({ recipient, amount: "1", signal: controller.signal }),
			).rejects.toMatchObject({ name: "AbortError" });
			expect(submitted).toHaveLength(0);
		},
	);

	it("continues confirmation after submission even if the UI aborts", async () => {
		const controller = new AbortController();
		hook = async ({ method }) => {
			if (method === "sendTransaction") controller.abort();
		};
		await expect(
			wallet.sendSol({ recipient, amount: "1", signal: controller.signal }),
		).resolves.toBeTruthy();
		expect(submitted).toHaveLength(1);
	});

	it("requests exactly 1 SOL and confirms the faucet signature", async () => {
		expect(await wallet.requestAirdrop()).toBe(AIRDROP_SIGNATURE);
		expect(calls.map(({ method }) => method)).toEqual(["requestAirdrop", "getSignatureStatuses"]);
		expect(calls[0]!.params.slice(0, 2)).toEqual([wallet.address, 1_000_000_000]);
	});

	it("reports faucet RPC errors without claiming success or retrying", async () => {
		errors.set("requestAirdrop", { code: 429, message: "faucet limit reached" });
		await expect(wallet.requestAirdrop()).rejects.toThrow(/airdrop request failed.*rate limited/);
		expect(calls.map(({ method }) => method)).toEqual(["requestAirdrop"]);
	});

	it("does not retry a 429 HTTP response", async () => {
		vi.mocked(fetch).mockResolvedValueOnce(
			new Response("Too Many Requests", { status: 429, statusText: "Too Many Requests" }),
		);
		await expect(wallet.requestAirdrop()).rejects.toThrow("rate limited");
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it.each(["bad-signature", "1".repeat(64), "2".repeat(64)])(
		"rejects malformed faucet signature %s",
		async (value) => {
			airdropSignature = value;
			await expect(wallet.requestAirdrop()).rejects.toThrow("signature");
			expect(calls.some(({ method }) => method === "getSignatureStatuses")).toBe(false);
		},
	);

	it("does not report an airdrop as successful when its transaction failed", async () => {
		status = { ...confirmed, err: { InstructionError: [0, "Custom"] } };
		await expect(wallet.requestAirdrop()).rejects.toThrow(
			`transaction ${AIRDROP_SIGNATURE} failed`,
		);
	});
});

async function loadBoth() {
	const [devnetModule, testnetModule] = await Promise.all([
		import("./devnet-wallet"),
		import("./testnet-wallet"),
	]);
	const [devnet, testnet] = await Promise.all([
		devnetModule.getPlaygroundDevnetWallet(),
		testnetModule.getPlaygroundTestnetWallet(),
	]);
	return { devnet, testnet, devnetModule, testnetModule };
}

describe("development wallet RPC routing", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("uses the same-origin Devnet proxy and keeps Testnet on its public endpoint", async () => {
		vi.resetModules();
		vi.stubEnv("DEV", true);
		vi.stubGlobal("crypto", webcrypto);
		vi.stubGlobal("indexedDB", indexedDBTransport().factory);
		vi.stubGlobal("location", { origin: "https://playground.vegakey.localhost" });
		const fetcher = vi.fn(async (_url: string, options: RequestInit) => {
			const request = JSON.parse(options.body as string) as RpcRequest;
			expect(request.method).toBe("getBalance");
			return Response.json({
				jsonrpc: "2.0",
				id: request.id,
				result: { context: { slot: 10 }, value: 1234567890 },
			});
		});
		vi.stubGlobal("fetch", fetcher);
		const { devnet, testnet } = await loadBoth();
		await expect(devnet.getBalance()).resolves.toBe(1234567890n);
		await expect(testnet.getBalance()).resolves.toBe(1234567890n);
		expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
			"https://playground.vegakey.localhost/__vegakey/devnet/rpc",
			"https://api.testnet.solana.com",
		]);
	});
});

// Database names and lock names affect browser isolation, so the transport routes
// by those names instead of giving every caller the same in-memory database.
describe("public test wallet isolation", () => {
	let databases: Map<string, ReturnType<typeof indexedDBTransport>>;
	let open: ReturnType<typeof vi.fn>;
	let calls: (RpcRequest & { url: string })[];
	let hook: ((request: RpcRequest & { url: string }) => Promise<void>) | undefined;

	function database(name: string) {
		let storage = databases.get(name);
		if (!storage) {
			storage = indexedDBTransport();
			databases.set(name, storage);
		}
		return storage;
	}

	beforeEach(() => {
		vi.resetModules();
		vi.stubGlobal("crypto", webcrypto);
		databases = new Map();
		open = vi.fn((name: string, version: number) => database(name).factory.open(name, version));
		vi.stubGlobal("indexedDB", { open });
		vi.stubGlobal("navigator", { locks: webLocksTransport() });
		calls = [];
		hook = undefined;
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string, options: RequestInit) => {
				expect(["https://api.devnet.solana.com", "https://api.testnet.solana.com"]).toContain(url);
				const request = { ...(JSON.parse(options.body as string) as RpcRequest), url };
				calls.push(request);
				await hook?.(request);
				let result: unknown;
				switch (request.method) {
					case "getBalance":
						result = { context: { slot: 10 }, value: 1234567890 };
						break;
					case "getLatestBlockhash":
						result = {
							context: { slot: 10 },
							value: { blockhash: BLOCKHASH, lastValidBlockHeight: 100 },
						};
						break;
					case "requestAirdrop":
						result = AIRDROP_SIGNATURE;
						break;
					case "getSignatureStatuses":
						result = { context: { slot: 10 }, value: [confirmed] };
						break;
					case "sendTransaction":
						result = base58(
							VersionedTransaction.deserialize(Buffer.from(request.params[0] as string, "base64"))
								.signatures[0]!,
						);
						break;
					default:
						throw new Error(`Unexpected RPC ${request.method}`);
				}
				return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }), {
					headers: { "Content-Type": "application/json" },
				});
			}),
		);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("keeps the Devnet storage API and gives Testnet a distinct frozen database and key", async () => {
		const { devnetModule, testnetModule } = await loadBoth();
		expect(devnetModule.PLAYGROUND_DEVNET_WALLET_STORAGE).toEqual({
			database: "vegakey-playground-devnet",
			version: 1,
			store: "wallet",
			key: "devnet-v1",
		});
		expect(testnetModule.PLAYGROUND_TESTNET_WALLET_STORAGE).toEqual({
			database: "vegakey-playground-testnet",
			version: 1,
			store: "wallet",
			key: "testnet-v1",
		});
		expect(Object.isFrozen(devnetModule.PLAYGROUND_DEVNET_WALLET_STORAGE)).toBe(true);
		expect(Object.isFrozen(testnetModule.PLAYGROUND_TESTNET_WALLET_STORAGE)).toBe(true);
		expect(open.mock.calls.toSorted()).toEqual([
			["vegakey-playground-devnet", 1],
			["vegakey-playground-testnet", 1],
		]);
	});

	it("generates separate credentials and memoizes and reloads each without replacing the other", async () => {
		const { devnet, testnet, devnetModule, testnetModule } = await loadBoth();
		expect(devnet.address).not.toBe(testnet.address);
		expect(await devnetModule.getPlaygroundDevnetWallet()).toBe(devnet);
		expect(await testnetModule.getPlaygroundTestnetWallet()).toBe(testnet);
		const devnetRecords = new Map(database("vegakey-playground-devnet").records);
		const testnetRecords = new Map(database("vegakey-playground-testnet").records);
		expect([...devnetRecords.keys()]).toEqual(["devnet-v1"]);
		expect([...testnetRecords.keys()]).toEqual(["testnet-v1"]);
		expect(devnetRecords.get("devnet-v1")).not.toEqual(testnetRecords.get("testnet-v1"));
		vi.resetModules();
		const reloaded = await loadBoth();
		expect(reloaded.devnet.address).toBe(devnet.address);
		expect(reloaded.testnet.address).toBe(testnet.address);
		expect(database("vegakey-playground-devnet").records).toEqual(devnetRecords);
		expect(database("vegakey-playground-testnet").records).toEqual(testnetRecords);
	});

	it.each(["devnet", "testnet"] as const)(
		"clearing %s credentials does not change the other network",
		async (network) => {
			const original = await loadBoth();
			const other = network === "devnet" ? "testnet" : "devnet";
			const otherRecords = new Map(database(`vegakey-playground-${other}`).records);
			database(`vegakey-playground-${network}`).records.clear();
			vi.resetModules();
			const reloaded = await loadBoth();
			expect(reloaded[network].address).not.toBe(original[network].address);
			expect(reloaded[other].address).toBe(original[other].address);
			expect(database(`vegakey-playground-${other}`).records).toEqual(otherRecords);
		},
	);

	it("does not share failed initialization or retry state between networks", async () => {
		database("vegakey-playground-testnet").failCommit = true;
		const devnetModule = await import("./devnet-wallet");
		const testnetModule = await import("./testnet-wallet");
		const [devnetResult, testnetResult] = await Promise.allSettled([
			devnetModule.getPlaygroundDevnetWallet(),
			testnetModule.getPlaygroundTestnetWallet(),
		]);
		expect(devnetResult.status).toBe("fulfilled");
		expect(testnetResult.status).toBe("rejected");
		if (devnetResult.status !== "fulfilled") throw devnetResult.reason;
		if (testnetResult.status !== "rejected") throw new Error("Testnet initialization should fail");
		expect(testnetResult.reason).toHaveProperty(
			"message",
			expect.stringContaining("Testnet wallet could not be saved"),
		);
		const devnetRecords = new Map(database("vegakey-playground-devnet").records);
		database("vegakey-playground-testnet").failCommit = false;
		const testnet = await testnetModule.getPlaygroundTestnetWallet();
		expect(testnet.address).not.toBe(devnetResult.value.address);
		expect(await devnetModule.getPlaygroundDevnetWallet()).toBe(devnetResult.value);
		expect(database("vegakey-playground-devnet").records).toEqual(devnetRecords);
	});

	it("keeps both local busy state and cross-window mutation locks independent", async () => {
		const { devnet, testnet } = await loadBoth();
		const recipient = (await Keypair.generate()).publicKey.toBase58();
		const devnetRecords = new Map(database("vegakey-playground-devnet").records);
		const testnetRecords = new Map(database("vegakey-playground-testnet").records);
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		hook = async ({ url, method }) => {
			if (url === "https://api.devnet.solana.com" && method === "getLatestBlockhash") await gate;
		};
		const pending = devnet.sendSol({ recipient, amount: "0.000000001" });
		try {
			await vi.waitFor(() =>
				expect(calls.some(({ method }) => method === "getLatestBlockhash")).toBe(true),
			);
			await expect(devnet.requestAirdrop()).rejects.toThrow("already in progress");
			await expect(testnet.requestAirdrop()).resolves.toBe(AIRDROP_SIGNATURE);
			vi.resetModules();
			const popup = await loadBoth();
			await expect(popup.devnet.requestAirdrop()).rejects.toThrow("another window");
			await expect(popup.testnet.requestAirdrop()).resolves.toBe(AIRDROP_SIGNATURE);
			expect(navigator.locks.request).toHaveBeenCalledWith(
				`vegakey-playground-devnet-mutation:${devnet.address}`,
				{ ifAvailable: true },
				expect.any(Function),
			);
			expect(navigator.locks.request).toHaveBeenCalledWith(
				`vegakey-playground-testnet-mutation:${testnet.address}`,
				{ ifAvailable: true },
				expect.any(Function),
			);
		} finally {
			release();
			await pending;
		}
		expect(calls.filter(({ method }) => method === "sendTransaction")).toHaveLength(1);
		expect(calls.filter(({ method }) => method === "sendTransaction")[0]!.url).toBe(
			"https://api.devnet.solana.com",
		);
		expect(calls.filter(({ method }) => method === "requestAirdrop").map(({ url }) => url)).toEqual(
			["https://api.testnet.solana.com", "https://api.testnet.solana.com"],
		);
		expect(database("vegakey-playground-devnet").records).toEqual(devnetRecords);
		expect(database("vegakey-playground-testnet").records).toEqual(testnetRecords);
	});

	it("rejects Mainnet and inherited property names instead of exposing configurable signing profiles", async () => {
		const { createPublicTestWalletGetter } = await import("./public-test-wallet");
		for (const network of ["mainnet", "mainnet-beta", "localnet", "toString", "__proto__"]) {
			expect(() => createPublicTestWalletGetter(network as "devnet")).toThrow(
				"Only Devnet and Testnet",
			);
		}
		expect(open).not.toHaveBeenCalled();
		expect(fetch).not.toHaveBeenCalled();
	});
});
