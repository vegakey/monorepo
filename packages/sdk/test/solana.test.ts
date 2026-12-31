// @vitest-environment node
import { blockhash as solanaBlockhash, lamports } from "@solana/kit";
import {
	ComputeBudgetProgram,
	Connection,
	Keypair,
	PublicKey,
	TransactionInstruction,
	TransactionMessage,
	VersionedTransaction,
} from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createVegakeyAccountClient,
	type VegakeyAccountClient,
	type VegakeyAccountProvider,
	type VegakeyAccountSession,
} from "../src/accounts";
import {
	createVegakeySolanaClient,
	VegakeySolanaError,
	type VegakeySolanaClient,
	type VegakeySolanaTransactionSigner,
} from "../src/solana";

const NOW = 1_800_000_000_000;
const ADDRESS = "11111111111111111111111111111111";
const DEVNET = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const SIGNATURE = "1".repeat(64);
const LIFETIME = { blockhash: solanaBlockhash(ADDRESS), lastValidBlockHeight: 9007199254740993n };
const accountClients: VegakeyAccountClient[] = [];
const solanaClients: VegakeySolanaClient[] = [];

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

function transaction(payer: PublicKey, additionalSigners: PublicKey[] = []) {
	return new VersionedTransaction(
		new TransactionMessage({
			payerKey: payer,
			recentBlockhash: LIFETIME.blockhash,
			instructions: [
				new TransactionInstruction({
					programId: new PublicKey(ADDRESS),
					keys: additionalSigners.map((pubkey) => ({
						pubkey,
						isSigner: true,
						isWritable: false,
					})),
					data: Uint8Array.of(1, 2, 3),
				}),
			],
		}).compileToV1Message({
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
	connection = new Connection("https://rpc.example.test", {
		commitment: "confirmed",
		disableRetryOnRateLimit: true,
	}),
) {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NOW);
	const keypair = await Keypair.generate();
	const session: VegakeyAccountSession = {
		id: "session-1",
		account: { id: "account-1", address: keypair.publicKey.toBase58(), chain: "solana:devnet" },
		expiresAt: NOW + 60_000,
	};
	const provider = {
		beginPasskey: vi.fn<VegakeyAccountProvider["beginPasskey"]>(async ({ mode }) => ({
			id: "challenge-1",
			mode,
			expiresAt: NOW + 10_000,
			options: {},
		})),
		completePasskey: vi.fn<VegakeyAccountProvider["completePasskey"]>(async () => session),
		signOut: vi.fn<VegakeyAccountProvider["signOut"]>(async () => undefined),
		grantAgentAccess: vi.fn<NonNullable<VegakeyAccountProvider["grantAgentAccess"]>>(),
		listAgentGrants: vi.fn<NonNullable<VegakeyAccountProvider["listAgentGrants"]>>(),
		revokeAgentAccess: vi.fn<NonNullable<VegakeyAccountProvider["revokeAgentAccess"]>>(),
	};
	const accounts = createVegakeyAccountClient({
		provider,
		passkeys: { create: async () => ({}), get: async () => ({}) },
	});
	accountClients.push(accounts);
	await accounts.signIn();
	const signer = {
		signTransaction: vi.fn<VegakeySolanaTransactionSigner["signTransaction"]>(async (input) =>
			signWire(input.transaction, keypair),
		),
	};
	const client = createVegakeySolanaClient({
		accounts,
		connection,
		chain: "solana:devnet",
		signer,
	});
	solanaClients.push(client);
	return {
		accounts,
		provider,
		session: accounts.getState().session!,
		keypair,
		signer,
		connection,
		client,
	};
}

async function rpcFixture() {
	const fixtureValue = await fixture();
	const { connection } = fixtureValue;
	const genesis = vi
		.spyOn(connection, "getGenesisHash")
		.mockRejectedValue(new Error("Unexpected genesis RPC"));
	const balance = vi.spyOn(connection, "getBalance").mockResolvedValue(lamports(42n));
	const info = vi.spyOn(connection, "getAccountInfo").mockResolvedValue(null);
	const blockhash = vi.spyOn(connection, "getLatestBlockhash").mockResolvedValue(LIFETIME);
	const simulate = vi.spyOn(connection, "simulateTransaction").mockResolvedValue({
		context: { slot: 1n },
		value: { err: null, logs: [] },
	});
	const send = vi.spyOn(connection, "sendRawTransaction").mockResolvedValue(SIGNATURE);
	return { ...fixtureValue, genesis, balance, info, blockhash, simulate, send };
}

afterEach(() => {
	for (const client of solanaClients.splice(0)) client.close();
	for (const client of accountClients.splice(0)) client.close();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("Solana RPC adapter", () => {
	it("uses a real Connection for reads, v1 preparation, simulation and exact signed submission", async () => {
		const requests: { method: string; params: unknown[] }[] = [];
		const responses: Record<string, string> = {
			getBalance: '{"context":{"slot":42},"value":9007199254740993}',
			getAccountInfo: JSON.stringify({
				context: { slot: 42 },
				value: {
					data: ["AQID", "base64"],
					executable: false,
					lamports: 123,
					owner: ADDRESS,
					rentEpoch: 7,
					space: 3,
				},
			}),
			getLatestBlockhash: `{"context":{"slot":42},"value":{"blockhash":"${ADDRESS}","lastValidBlockHeight":9007199254740993}}`,
			simulateTransaction:
				'{"context":{"slot":42},"value":{"err":null,"logs":["ok"],"unitsConsumed":12}}',
			sendTransaction: JSON.stringify(SIGNATURE),
		};
		const fetch = vi.fn<(...args: Parameters<typeof globalThis.fetch>) => Promise<Response>>(
			async (_url, init) => {
				const request = JSON.parse(String(init?.body)) as {
					id: string;
					method: string;
					params: unknown[];
				};
				requests.push({ method: request.method, params: request.params });
				if (!responses[request.method]) throw new Error(`Unexpected RPC method ${request.method}`);
				return new Response(
					`{"jsonrpc":"2.0","id":${JSON.stringify(request.id)},"result":${responses[request.method]}}`,
					{
						headers: { "content-type": "application/json" },
					},
				);
			},
		);
		const connection = new Connection("https://rpc.example.test", {
			commitment: "confirmed",
			disableRetryOnRateLimit: true,
			fetch: Object.assign(fetch, { preconnect: vi.fn() }),
		});
		const { client, signer, session, keypair } = await fixture(connection);
		expect(client.getPublicKey()).toEqual(keypair.publicKey);
		await expect(client.getBalance()).resolves.toBe(9007199254740993n);
		const info = await client.getAccountInfo();
		expect(info).toMatchObject({
			data: Uint8Array.of(1, 2, 3),
			lamports: 123n,
			rentEpoch: 7n,
			executable: false,
		});
		expect(info?.owner).toEqual(new PublicKey(ADDRESS));
		const payer = await Keypair.generate();
		const instruction = new TransactionInstruction({
			programId: new PublicKey(ADDRESS),
			keys: [],
			data: Uint8Array.of(7),
		});
		const prepared = await client.prepareTransaction({
			feePayer: payer.publicKey,
			instructions: [instruction],
		});
		expect(prepared).toMatchObject(LIFETIME);
		expect(prepared.transaction.version).toBe(1);
		expect(prepared.transaction.message.staticAccountKeys[0]).toEqual(payer.publicKey);
		expect(prepared.transaction.message.recentBlockhash).toBe(ADDRESS);
		expect(Array.from(prepared.transaction.message.compiledInstructions[0]!.data)).toEqual([7]);
		await expect(client.simulateTransaction(prepared.transaction)).resolves.toMatchObject({
			context: { slot: 42n },
			value: { err: null, logs: ["ok"], unitsConsumed: 12n },
		});
		const unsigned = transaction(keypair.publicKey);
		const expectedWire = await signWire(unsigned.serialize(), keypair);
		await expect(client.signAndSendTransaction(unsigned)).resolves.toEqual({
			signature: SIGNATURE,
		});
		expect(signer.signTransaction).toHaveBeenCalledWith({
			session,
			chain: "solana:devnet",
			transaction: unsigned.serialize(),
		});
		expect(signer.signTransaction.mock.calls[0]![0].session).toBe(session);
		expect(unsigned.signatures[0]!.every((byte) => byte === 0)).toBe(true);
		expect(requests.find((request) => request.method === "getBalance")?.params).toEqual([
			session.account.address,
			{ commitment: "confirmed" },
		]);
		expect(requests.find((request) => request.method === "getAccountInfo")?.params).toEqual([
			session.account.address,
			{ commitment: "confirmed", encoding: "base64" },
		]);
		const simulation = requests.find((request) => request.method === "simulateTransaction")!;
		expect(simulation.params[0]).toBe(
			Buffer.from(prepared.transaction.serialize()).toString("base64"),
		);
		expect(simulation.params[1]).toMatchObject({ commitment: "confirmed", encoding: "base64" });
		expect(simulation.params[1]).not.toHaveProperty("sigVerify", true);
		const sends = requests.filter((request) => request.method === "sendTransaction");
		expect(sends).toHaveLength(1);
		expect(sends[0]!.params[0]).toBe(Buffer.from(expectedWire).toString("base64"));
		expect(sends[0]!.params[1]).toMatchObject({
			encoding: "base64",
			preflightCommitment: "confirmed",
			maxRetries: 0,
		});
		expect(sends[0]!.params[1]).not.toHaveProperty("skipPreflight", true);
		expect(requests.filter((request) => request.method === "getGenesisHash")).toHaveLength(0);
	});

	it("requires a signed-in account and matching configured chain", async () => {
		const { accounts, connection, client } = await rpcFixture();
		expect(() =>
			createVegakeySolanaClient({ accounts, connection, chain: "solana:mainnet" }),
		).toThrow(expect.objectContaining({ code: "CHAIN_MISMATCH" }));
		await accounts.signOut();
		expect(() =>
			createVegakeySolanaClient({ accounts, connection, chain: "solana:devnet" }),
		).toThrow(expect.objectContaining({ code: "SESSION_REQUIRED" }));
		expect(() => client.getPublicKey()).toThrow(
			expect.objectContaining({ code: "STALE_OPERATION" }),
		);
		accounts.close();
		expect(() =>
			createVegakeySolanaClient({ accounts, connection, chain: "solana:devnet" }),
		).toThrow(expect.objectContaining({ code: "CLIENT_CLOSED" }));
	});

	it("supports read-only use and refuses signing without a trusted signer", async () => {
		const { accounts, connection, keypair, genesis, send } = await rpcFixture();
		const client = createVegakeySolanaClient({ accounts, connection, chain: "solana:devnet" });
		solanaClients.push(client);
		await expect(client.getBalance()).resolves.toBe(42n);
		genesis.mockClear();
		for (const method of ["signTransaction", "signAndSendTransaction"] as const) {
			await expect(client[method](transaction(keypair.publicKey))).rejects.toMatchObject({
				code: "SIGNER_UNAVAILABLE",
			});
		}
		expect(genesis).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
	});

	it("preserves RPC failure causes and never retries submission", async () => {
		const { client, keypair, balance, send, signer } = await rpcFixture();
		const offline = new Error("RPC offline");
		balance.mockRejectedValueOnce(offline);
		await expect(client.getBalance()).rejects.toMatchObject({ code: "RPC_ERROR", cause: offline });
		expect(balance).toHaveBeenCalledOnce();
		send.mockRejectedValueOnce(offline);
		await expect(
			client.signAndSendTransaction(transaction(keypair.publicKey)),
		).rejects.toMatchObject({ code: "RPC_ERROR", cause: offline });
		expect(send).toHaveBeenCalledOnce();
		expect(signer.signTransaction).toHaveBeenCalledOnce();
	});

	it("releases the adapter subscription once without closing or signing out the account client", async () => {
		const { accounts, provider, connection, signer } = await rpcFixture();
		const unsubscribe = vi.fn();
		const originalSubscribe = accounts.subscribe.bind(accounts);
		const subscribe = vi.spyOn(accounts, "subscribe");
		subscribe.mockImplementation((listener) => {
			const release = originalSubscribe(listener);
			return () => {
				unsubscribe();
				release();
			};
		});
		const close = vi.spyOn(accounts, "close");
		const client = createVegakeySolanaClient({
			accounts,
			connection,
			chain: "solana:devnet",
			signer,
		});
		solanaClients.push(client);
		expect(subscribe).toHaveBeenCalledOnce();
		client.close();
		client.close();
		expect(unsubscribe).toHaveBeenCalledOnce();
		expect(close).not.toHaveBeenCalled();
		expect(provider.signOut).not.toHaveBeenCalled();
		expect(accounts.getState().status).toBe("signed-in");
		expect(() => client.getPublicKey()).toThrow(expect.objectContaining({ code: "CLIENT_CLOSED" }));
	});
});

describe("trusted signer validation", () => {
	it.each(["legacy", 0] as const)(
		"rejects %s signing and simulation before external work",
		async (version) => {
			const { client, keypair, signer, genesis, simulate, send } = await rpcFixture();
			const message = new TransactionMessage({
				payerKey: keypair.publicKey,
				recentBlockhash: LIFETIME.blockhash,
				instructions: [],
			});
			const tx = new VersionedTransaction(
				version === 0 ? message.compileToV0Message() : message.compileToLegacyMessage(),
			);
			await expect(client.signAndSendTransaction(tx)).rejects.toMatchObject({
				code: "INVALID_TRANSACTION",
			});
			await expect(client.simulateTransaction(tx)).rejects.toMatchObject({
				code: "INVALID_TRANSACTION",
			});
			for (const mock of [signer.signTransaction, genesis, simulate, send])
				expect(mock).not.toHaveBeenCalled();
		},
	);

	it("rejects missing v1 resources and oversized transactions before signing", async () => {
		const { client, keypair, signer, genesis, send } = await rpcFixture();
		const missing = transaction(keypair.publicKey);
		if (missing.message.version === 1) delete missing.message.transactionConfig;
		await expect(client.signTransaction(missing)).rejects.toMatchObject({
			code: "INVALID_TRANSACTION",
		});
		const oversized = transaction(keypair.publicKey);
		oversized.message.compiledInstructions[0]!.data = new Uint8Array(4096);
		await expect(client.signAndSendTransaction(oversized)).rejects.toThrow("4,096");
		for (const mock of [signer.signTransaction, genesis, send]) expect(mock).not.toHaveBeenCalled();
	});

	it("signs and broadcasts a v1 transaction above the old packet limit", async () => {
		const { client, keypair, send } = await rpcFixture();
		const tx = transaction(keypair.publicKey);
		tx.message.compiledInstructions[0]!.data = new Uint8Array(1500);
		expect(tx.serialize().length).toBeGreaterThan(1232);
		await client.signAndSendTransaction(tx);
		expect(send.mock.calls[0]![0].length).toBeLessThanOrEqual(4096);
	});

	it("returns a new genuinely signed v1 transaction and submits those exact bytes with preflight enabled", async () => {
		const { client, keypair, signer, send } = await rpcFixture();
		const tx = transaction(keypair.publicKey);
		const wire = tx.serialize();
		const signed = await client.signTransaction(tx);
		expect(signed).toBeInstanceOf(VersionedTransaction);
		expect(signed).not.toBe(tx);
		expect(signed.message.serialize()).toEqual(tx.message.serialize());
		await expect(
			keypair.publicKey.verifySignature(signed.signatures[0]!, signed.message.serialize()),
		).resolves.toBe(true);
		expect(tx.serialize()).toEqual(wire);
		await expect(client.signAndSendTransaction(tx)).resolves.toEqual({ signature: SIGNATURE });
		expect(send).toHaveBeenCalledExactlyOnceWith(signed.serialize(), {
			skipPreflight: false,
			preflightCommitment: "confirmed",
			maxRetries: 0n,
		});
		expect(signer.signTransaction).toHaveBeenCalledTimes(2);
	});

	it.each([
		"changed message",
		"malformed bytes",
		"wrong return type",
		"invalid signature",
		"missing signature",
		"missing cosigner",
	] as const)("rejects %s before submission", async (kind) => {
		const { client, keypair, signer, send } = await rpcFixture();
		const cosigner = await Keypair.generate();
		const tx = transaction(
			keypair.publicKey,
			kind === "missing cosigner" ? [cosigner.publicKey] : [],
		);
		signer.signTransaction.mockImplementationOnce(async (input) => {
			if (kind === "malformed bytes") return Uint8Array.of(255, 0, 1);
			if (kind === "wrong return type") return "not transaction bytes" as never;
			const response = VersionedTransaction.deserialize(input.transaction);
			if (kind === "changed message") response.message.recentBlockhash = solanaBlockhash(DEVNET);
			if (kind !== "missing signature") await response.sign([keypair]);
			if (kind === "invalid signature")
				response.signatures[0]![0] = response.signatures[0]![0]! ^ 1;
			return response.serialize();
		});
		const error = await client.signAndSendTransaction(tx).catch((value) => value);
		expect(error).toBeInstanceOf(VegakeySolanaError);
		expect(error).toMatchObject({ code: "INVALID_SIGNER_RESPONSE", cause: expect.any(Error) });
		expect(send).not.toHaveBeenCalled();
	});

	it("validates every required signature and accepts fully signed multi-signer transactions", async () => {
		const { client, keypair, signer, send } = await rpcFixture();
		const cosigner = await Keypair.generate();
		const tx = transaction(keypair.publicKey, [cosigner.publicKey]);
		signer.signTransaction.mockImplementation(async (input) =>
			signWire(input.transaction, keypair, cosigner),
		);
		const signed = await client.signTransaction(tx);
		expect(signed.signatures).toHaveLength(2);
		for (let index = 0; index < 2; index++) {
			await expect(
				signed.message.staticAccountKeys[index]!.verifySignature(
					signed.signatures[index]!,
					signed.message.serialize(),
				),
			).resolves.toBe(true);
		}
		signer.signTransaction.mockImplementationOnce(async (input) => {
			const invalid = VersionedTransaction.deserialize(
				await signWire(input.transaction, keypair, cosigner),
			);
			invalid.signatures[1]![0] = invalid.signatures[1]![0]! ^ 1;
			return invalid.serialize();
		});
		await expect(client.signAndSendTransaction(tx)).rejects.toMatchObject({
			code: "INVALID_SIGNER_RESPONSE",
		});
		expect(send).not.toHaveBeenCalled();
	});

	it("preserves a signer rejection cause without submitting or retrying", async () => {
		const { client, keypair, signer, send } = await rpcFixture();
		const denied = new Error("Approval denied");
		signer.signTransaction.mockRejectedValueOnce(denied);
		await expect(
			client.signAndSendTransaction(transaction(keypair.publicKey)),
		).rejects.toMatchObject({ code: "SIGNER_ERROR", cause: denied });
		expect(signer.signTransaction).toHaveBeenCalledOnce();
		expect(send).not.toHaveBeenCalled();
	});

	it("snapshots caller bytes before signing and detects a signer mutating its own input", async () => {
		const { client, keypair, signer, send } = await rpcFixture();
		const tx = transaction(keypair.publicKey);
		const originalWire = tx.serialize();
		const signing = client.signTransaction(tx);
		tx.message.recentBlockhash = solanaBlockhash(DEVNET);
		tx.message.compiledInstructions[0]!.data[0] = 99;
		tx.signatures[0]!.fill(7);
		const signed = await signing;
		expect(signer.signTransaction.mock.calls[0]![0].transaction).toEqual(originalWire);
		expect(signed.message.serialize()).toEqual(
			VersionedTransaction.deserialize(originalWire).message.serialize(),
		);
		signer.signTransaction.mockImplementationOnce(async (input) => {
			const changed = VersionedTransaction.deserialize(input.transaction);
			changed.message.recentBlockhash = solanaBlockhash(DEVNET);
			await changed.sign([keypair]);
			input.transaction.set(changed.serialize());
			return input.transaction;
		});
		await expect(
			client.signAndSendTransaction(transaction(keypair.publicKey)),
		).rejects.toMatchObject({ code: "INVALID_SIGNER_RESPONSE" });
		expect(send).not.toHaveBeenCalled();
	});
});

describe("mutable preparation and simulation inputs", () => {
	it("rejects Compute Budget instructions before contacting the RPC", async () => {
		const { client, keypair, genesis } = await rpcFixture();
		await expect(
			client.prepareTransaction({
				feePayer: keypair.publicKey,
				instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 })],
			}),
		).rejects.toMatchObject({ code: "INVALID_TRANSACTION" });
		expect(genesis).not.toHaveBeenCalled();
	});

	it("snapshots instruction keys and data before waiting for the blockhash", async () => {
		const { client, keypair, blockhash } = await rpcFixture();
		const entered = deferred<void>();
		const pending = deferred<typeof LIFETIME>();
		blockhash.mockImplementationOnce(async () => {
			entered.resolve();
			return pending.promise;
		});
		const instruction = new TransactionInstruction({
			programId: new PublicKey(ADDRESS),
			keys: [{ pubkey: keypair.publicKey, isSigner: true, isWritable: true }],
			data: Uint8Array.of(1, 2, 3),
		});
		const expected = new TransactionMessage({
			payerKey: keypair.publicKey,
			recentBlockhash: LIFETIME.blockhash,
			instructions: [instruction],
		})
			.compileToV1Message({
				computeUnitLimit: 1_400_000,
				loadedAccountsDataSizeLimit: 64 * 1024 * 1024,
				priorityFeeLamports: 0n,
			})
			.serialize();
		const input = { feePayer: keypair.publicKey, instructions: [instruction] };
		const preparing = client.prepareTransaction(input);
		await entered.promise;
		instruction.data[0] = 99;
		instruction.keys[0]!.pubkey = new PublicKey(ADDRESS);
		instruction.keys[0]!.isSigner = false;
		instruction.programId = keypair.publicKey;
		input.feePayer = new PublicKey(ADDRESS);
		input.instructions.length = 0;
		pending.resolve(LIFETIME);
		const prepared = await preparing;
		expect(prepared.transaction.message.serialize()).toEqual(expected);
	});

	it("simulates a snapshot with signature verification disabled", async () => {
		const { client, keypair, simulate } = await rpcFixture();
		const tx = transaction(keypair.publicKey);
		const originalWire = tx.serialize();
		const simulating = client.simulateTransaction(tx);
		tx.message.recentBlockhash = solanaBlockhash(DEVNET);
		tx.message.compiledInstructions[0]!.data[0] = 42;
		await simulating;
		const [snapshot, config] = simulate.mock.calls[0]!;
		expect(snapshot).not.toBe(tx);
		expect((snapshot as VersionedTransaction).serialize()).toEqual(originalWire);
		expect(config).toEqual({ commitment: "confirmed", sigVerify: false });
	});
});

const interruptions = [
	"sign-out",
	"expiry",
	"adapter close",
	"account close",
	"same-address replacement",
] as const;
type Interruption = (typeof interruptions)[number];

async function interrupt(f: Awaited<ReturnType<typeof rpcFixture>>, interruption: Interruption) {
	if (interruption === "sign-out") await f.accounts.signOut();
	if (interruption === "expiry") vi.setSystemTime(f.session.expiresAt);
	if (interruption === "adapter close") f.client.close();
	if (interruption === "account close") f.accounts.close();
	if (interruption === "same-address replacement") {
		await f.accounts.signOut();
		f.provider.completePasskey.mockResolvedValueOnce({ ...f.session, id: "session-2" });
		await f.accounts.signIn();
		expect(f.accounts.getState().session?.account.address).toBe(f.session.account.address);
		expect(f.accounts.getState().session).not.toBe(f.session);
	}
	return interruption === "expiry"
		? "SESSION_EXPIRED"
		: interruption.endsWith("close")
			? "CLIENT_CLOSED"
			: "STALE_OPERATION";
}

describe("session-bound asynchronous work", () => {
	const cases = ["balance", "info", "blockhash", "simulate", "signer", "send"] as const;
	for (const stage of cases) {
		for (const outcome of ["resolve", "reject"] as const) {
			it.each(interruptions)(
				`rejects ${stage} ${outcome} after %s and dispatches no further work`,
				async (interruption) => {
					const f = await rpcFixture();
					const entered = deferred<void>();
					const pending = deferred<void>();
					const wait = async <T>(value: T): Promise<T> => {
						entered.resolve();
						await pending.promise;
						return value;
					};
					if (stage === "balance") f.balance.mockImplementationOnce(() => wait(lamports(42n)));
					if (stage === "info") f.info.mockImplementationOnce(() => wait(null));
					if (stage === "simulate")
						f.simulate.mockImplementationOnce(() =>
							wait({ context: { slot: 1n }, value: { err: null, logs: [] } }),
						);
					if (stage === "blockhash") f.blockhash.mockImplementationOnce(() => wait(LIFETIME));
					if (stage === "signer")
						f.signer.signTransaction.mockImplementationOnce(async (input) =>
							wait(await signWire(input.transaction, f.keypair)),
						);
					if (stage === "send") f.send.mockImplementationOnce(() => wait(SIGNATURE));
					const operation =
						stage === "balance"
							? f.client.getBalance()
							: stage === "info"
								? f.client.getAccountInfo()
								: stage === "simulate"
									? f.client.simulateTransaction(transaction(f.keypair.publicKey))
									: stage === "blockhash"
										? f.client.prepareTransaction({
												feePayer: f.keypair.publicKey,
												instructions: [],
											})
										: f.client.signAndSendTransaction(transaction(f.keypair.publicKey));
					await entered.promise;
					const code = await interrupt(f, interruption);
					const assertion = expect(operation).rejects.toMatchObject({ code });
					if (outcome === "resolve") pending.resolve();
					else pending.reject(new Error("Late external rejection"));
					await assertion;
					expect(f.genesis).not.toHaveBeenCalled();
					expect(f.blockhash).toHaveBeenCalledTimes(stage === "blockhash" ? 1 : 0);
					expect(f.signer.signTransaction).toHaveBeenCalledTimes(
						stage === "signer" || stage === "send" ? 1 : 0,
					);
					expect(f.send).toHaveBeenCalledTimes(stage === "send" ? 1 : 0);
				},
			);
		}
	}

	it.each(interruptions)(
		"prevents new reads, preparation, simulation, signing and dispatch after %s",
		async (interruption) => {
			const f = await rpcFixture();
			const code = await interrupt(f, interruption);
			expect(() => f.client.getPublicKey()).toThrow(expect.objectContaining({ code }));
			const tx = transaction(f.keypair.publicKey);
			const calls = [
				() => f.client.getBalance(),
				() => f.client.getAccountInfo(),
				() => f.client.prepareTransaction({ feePayer: f.keypair.publicKey, instructions: [] }),
				() => f.client.simulateTransaction(tx),
				() => f.client.signTransaction(tx),
				() => f.client.signAndSendTransaction(tx),
			];
			for (const call of calls) await expect(call()).rejects.toMatchObject({ code });
			for (const mock of [
				f.genesis,
				f.balance,
				f.info,
				f.blockhash,
				f.simulate,
				f.signer.signTransaction,
				f.send,
			])
				expect(mock).not.toHaveBeenCalled();
		},
	);
});
