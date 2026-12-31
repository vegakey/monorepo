import { createECDH, createHash } from "node:crypto";
import {
	Connection,
	Keypair,
	PublicKey,
	SYSVAR_CLOCK_PUBKEY,
	VersionedTransaction,
	SystemProgram,
	TransactionMessage,
	SolanaJSONRPCError,
	SolanaJSONRPCErrorCode,
} from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createAccountWalletChain,
	accountWalletRpcErrorCode,
	accountWalletRpcHttpStatus,
	isAccountWalletRpcTransientError,
	type AccountWalletChainState,
	type AccountWalletChainAlgorithm,
} from "../../src/api/auth/account-wallet-chain";
import {
	createAccountWalletSend,
	type AccountWalletSendIntent,
} from "../../src/api/auth/account-wallet-send";

// Test the current source contract while the independent SDK build runs.
vi.mock("@vegakey/sdk/passkey-wallet", async () => import("../../../sdk/src/passkey-wallet"));
const GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const clone = <T>(value: T): T => structuredClone(value);
const realAccountInfo = Connection.prototype.getAccountInfo;
const realAccountInfoAndContext = Connection.prototype.getAccountInfoAndContext;
function base58(value: Uint8Array) {
	const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
	let n = 0n;
	for (const b of value) n = (n << 8n) | BigInt(b);
	let out = "";
	while (n) {
		out = alphabet[Number(n % 58n)]! + out;
		n /= 58n;
	}
	for (const b of value) {
		if (b) break;
		out = `1${out}`;
	}
	return out;
}
async function fixture(
	maxRounds = 16,
	algorithm: AccountWalletChainAlgorithm = "ml-dsa-44",
	proofTransport?: "inline",
	initialFunding = false,
) {
	const fixtureGenesis = initialFunding
		? new PublicKey(new Uint8Array(32).fill(42)).toBase58()
		: GENESIS;
	const payer = await Keypair.generate();
	const program = (await Keypair.generate()).publicKey;
	const domain = Buffer.alloc(32, 1).toString("base64");
	const curve = createECDH("prime256v1");
	curve.generateKeys();
	const root = (
		algorithm === "es256" ? curve.getPublicKey(undefined, "compressed") : Buffer.alloc(1312, 7)
	).toString("base64");
	let durable: AccountWalletChainState;
	let data: Uint8Array | null = null;
	let block = 1;
	let height = 1n;
	let landed = true;
	let sendError = false;
	let finality = "finalized";
	let txError: object | null = null;
	let now = 1800000000n;
	let activationLanded = true;
	let stagingLamports = 0n;
	let vaultLamports = 0n;
	let airdropError = false;
	const history = new Map<
		string,
		{ slot: bigint; err: object | null; confirmationStatus: string }
	>();
	const genesis = vi
		.spyOn(Connection.prototype, "getGenesisHash")
		.mockResolvedValue(fixtureGenesis as never);
	const account = vi
		.spyOn(Connection.prototype, "getAccountInfo")
		.mockImplementation(async (key) => {
			if (key.equals(SYSVAR_CLOCK_PUBKEY)) {
				const clock = new Uint8Array(40);
				new DataView(clock.buffer).setBigInt64(32, now, true);
				return {
					owner: new PublicKey("Sysvar1111111111111111111111111111111111111"),
					executable: false,
					data: clock,
					lamports: 1n,
				} as never;
			}
			if (key.equals(program))
				return { owner: LOADER, executable: true, data: new Uint8Array(36), lamports: 1n } as never;
			if (durable && key.toBase58() === durable.walletAddress && data)
				return { owner: program, executable: false, data, lamports: 1n } as never;
			return null;
		});
	const accountContext = vi
		.spyOn(Connection.prototype, "getAccountInfoAndContext")
		.mockImplementation(async (key, config) => {
			const minimum = typeof config === "object" ? (config.minContextSlot ?? 0n) : 0n;
			return {
				context: { slot: minimum > 200n ? minimum : 200n },
				value: await Connection.prototype.getAccountInfo(key, config),
			} as never;
		});
	const latest = vi.spyOn(Connection.prototype, "getLatestBlockhash").mockImplementation(
		async () =>
			({
				blockhash: new PublicKey(new Uint8Array(32).fill(block++)).toBase58(),
				lastValidBlockHeight: 100n,
			}) as never,
	);
	vi.spyOn(Connection.prototype, "getMinimumBalanceForRentExemption").mockResolvedValue(
		1000000n as never,
	);
	const statuses = vi.spyOn(Connection.prototype, "getSignatureStatuses").mockImplementation(
		async (signatures) =>
			({
				context: { slot: 200n },
				value: signatures.map((signature) => history.get(signature) ?? null),
			}) as never,
	);
	const heights = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
		const request = JSON.parse(String(init?.body));
		expect(request.method).toBe("getBlockHeight");
		return new Response(
			JSON.stringify({ jsonrpc: "2.0", id: request.id, result: Number(height) }),
			{ headers: { "Content-Type": "application/json" } },
		);
	});
	vi.spyOn(Connection.prototype, "getBalance").mockImplementation(async (key) => {
		if (!initialFunding) return 123n as never;
		return (key.toBase58() === durable.vaultAddress ? vaultLamports : stagingLamports) as never;
	});
	const airdrop = vi
		.spyOn(Connection.prototype, "requestAirdrop")
		.mockImplementation(async (_key, amount) => {
			stagingLamports += BigInt(amount);
			if (airdropError) throw new Error("Lost faucet response");
			return base58(new Uint8Array(64).fill(3)) as never;
		});
	const sent: Uint8Array[] = [];
	const send = vi
		.spyOn(Connection.prototype, "sendRawTransaction")
		.mockImplementation(async (wire) => {
			const bytes = Uint8Array.from(wire);
			const tx = VersionedTransaction.deserialize(bytes);
			const signature = base58(tx.signatures[0]!);
			// A durable exact wire must already exist even when broadcast throws.
			expect(
				[...durable.transactions, ...(durable.localnetFundingTransactions ?? [])].some(
					(record) =>
						record.signature === signature &&
						record.wireBase64 === Buffer.from(bytes).toString("base64"),
				),
			).toBe(true);
			sent.push(bytes);
			const activating = tx.message.compiledInstructions.some(
				(ix) =>
					tx.message.staticAccountKeys[ix.programIdIndex]!.equals(program) &&
					(ix.data[0]! & 0x7f) === 9,
			);
			if (landed && (!activating || activationLanded)) {
				if (!txError && !history.has(signature)) {
					const transfer = tx.message.compiledInstructions.find(
						(ix) =>
							tx.message.staticAccountKeys[ix.programIdIndex]!.equals(SystemProgram.programId) &&
							ix.data[0] === 2,
					);
					if (transfer) {
						const amount = new DataView(
							transfer.data.buffer,
							transfer.data.byteOffset,
							transfer.data.byteLength,
						).getBigUint64(4, true);
						vaultLamports += amount;
						stagingLamports -= amount + 5000n;
					}
				}
				history.set(signature, { slot: 200n, err: txError, confirmationStatus: finality });
				if (
					!txError &&
					tx.message.compiledInstructions.some(
						(ix) =>
							tx.message.staticAccountKeys[ix.programIdIndex]!.equals(program) &&
							((ix.data[0]! & 0x7f) === 7 || (ix.data[0]! & 0x7f) === 8),
					)
				) {
					data = new Uint8Array(20928);
					data.set(new TextEncoder().encode("VGWAL001"));
					const [, bump] = await PublicKey.findProgramAddress(
						[
							new TextEncoder().encode("vegakey-vault-v1"),
							new PublicKey(durable.walletAddress).toBytes(),
						],
						program,
					);
					data[9] = bump;
					data[11] = 1;
					data[12] = durable.algorithm === "es256" ? 1 : 0;
					data.set(Buffer.from(domain, "base64"), 24);
					data.set(createHash("sha256").update(durable.rpId).digest(), 56);
					const origins = new TextEncoder().encode(durable.origins.join("\n"));
					new DataView(data.buffer).setUint16(88, origins.length, true);
					data.set(origins, 90);
					if (durable.algorithm === "es256") data.set(Buffer.from(root, "base64"), 384);
					else
						data.set(
							createHash("shake256", { outputLength: 64 })
								.update(Buffer.from(root, "base64"))
								.digest(),
							20928 - 64,
						);
				}
			}
			if (landed && activationLanded && activating && !txError && data) {
				data[13] = 1;
				const view = new DataView(data.buffer);
				view.setBigUint64(16, view.getBigUint64(16, true) + 1n, true);
			}
			if (sendError) throw new Error("Connection lost after broadcast");
			return signature;
		});
	const config = {
		rpcUrl: "http://127.0.0.1:8899",
		programAddress: program.toBase58(),
		genesisHash: fixtureGenesis,
		domain,
		payer,
		maxRounds,
		initialFunding,
		...(proofTransport === "inline" ? { proofTransport } : {}),
	};
	const driver = await createAccountWalletChain(config);
	durable = await driver.prepare({
		algorithm,
		rawPublicKeyBase64: root,
		rpId: "vegakey.localhost",
		origins: ["https://account.vegakey.localhost", "https://playground.vegakey.localhost"],
	});
	function approve(state = durable) {
		const auth = Buffer.alloc(37);
		createHash("sha256").update(state.rpId).digest().copy(auth);
		auth[32] = 5;
		state.activation!.assertion = {
			authenticatorDataBase64: auth.toString("base64"),
			clientDataJSONBase64: Buffer.from(
				JSON.stringify({
					type: "webauthn.get",
					challenge: state.activation!.challenge,
					origin: state.origins[0],
					crossOrigin: false,
				}),
			).toString("base64"),
			signatureBase64: (algorithm === "es256"
				? Buffer.from("3006020101020101", "hex")
				: Buffer.alloc(2420, 3)
			).toString("base64"),
		};
		return state;
	}
	approve();
	const save = vi.fn(async (state: AccountWalletChainState) => {
		durable = clone(state);
	});
	return {
		driver,
		approve,
		get expectedCount() {
			return 2;
		},
		set now(value: bigint) {
			now = value;
		},
		set activationLanded(value: boolean) {
			activationLanded = value;
		},
		config,
		save,
		airdrop,
		get vaultLamports() {
			return vaultLamports;
		},
		set vaultLamports(value: bigint) {
			vaultLamports = value;
		},
		set airdropError(value: boolean) {
			airdropError = value;
		},
		send,
		sent,
		latest,
		statuses,
		heights,
		genesis,
		account,
		accountContext,
		history,
		get durable() {
			return durable;
		},
		set durable(value) {
			durable = value;
		},
		get data() {
			return data!;
		},
		set landed(value: boolean) {
			landed = value;
		},
		set sendError(value: boolean) {
			sendError = value;
		},
		set finality(value: string) {
			finality = value;
		},
		set height(value: bigint) {
			height = value;
		},
		set txError(value: object | null) {
			txError = value;
		},
	};
}
afterEach(() => vi.restoreAllMocks());
describe("current deployment binding", () => {
	it("rejects foreign state before reads, signing or journal changes", async () => {
		const f = await fixture(16, "es256");
		const sign = vi.spyOn(VersionedTransaction.prototype, "sign");
		const changes: Partial<AccountWalletChainState>[] = [
			{ version: 0 as never },
			{ programAddress: f.durable.walletAddress },
			{ genesisHash: f.durable.walletAddress },
			{ domain: Buffer.alloc(32, 8).toString("base64") },
			{ rpcUrl: "https://other.example.test" },
			{ payerAddress: f.durable.walletAddress },
		];
		vi.clearAllMocks();
		for (const change of changes) {
			const state = { ...f.durable, ...change };
			expect(() => f.driver.getCapabilities!(state)).toThrow("deployment binding mismatch");
			for (const read of [
				() => f.driver.prepareApproval(state, f.save),
				() => f.driver.reconcile(state, f.save),
				() => f.driver.getBalance(state),
				() => f.driver.getGrants!(state),
				() => f.driver.fundLocalnet!(state, f.save),
			]) {
				await expect(read()).rejects.toThrow("deployment binding mismatch");
			}
		}
		for (const effect of [
			f.genesis,
			f.account,
			f.latest,
			f.statuses,
			f.send,
			f.heights,
			f.save,
			sign,
		])
			expect(effect).not.toHaveBeenCalled();
	});
	it.each([
		"missing transport",
		"payload transport",
		"initialization payload address",
		"initialization payload secret",
		"activation payload address",
		"activation payload secret",
		"single-origin approval",
	] as const)(
		"rejects retained %s before effects and preserves the exact pending wire",
		async (invalid) => {
			const f = await fixture(16, "es256");
			f.landed = false;
			await f.driver.reconcile(f.durable, f.save);
			const original = clone(f.durable);
			const changed = clone(original);
			if (invalid === "missing transport") Reflect.deleteProperty(changed, "proofTransport");
			else if (invalid === "payload transport")
				Object.assign(changed, { proofTransport: "payload" });
			else if (invalid === "single-origin approval")
				Object.assign(changed.activation!, { originMode: 0 });
			else {
				const target = invalid.startsWith("activation") ? changed.activation! : changed;
				Object.assign(
					target,
					invalid.endsWith("address")
						? { payloadAddress: original.walletAddress }
						: { payloadSecretBase64: original.walletSecretBase64 },
				);
			}
			const before = clone(changed);
			const sign = vi.spyOn(VersionedTransaction.prototype, "sign");
			const error = /Unsupported retained.*Preserve.*journal/;
			vi.clearAllMocks();
			expect(() => f.driver.getCapabilities!(changed)).toThrow(error);
			for (const call of [
				() => f.driver.prepareApproval(changed, f.save),
				() => f.driver.reconcile(changed, f.save),
				() => f.driver.getBalance(changed),
				() => f.driver.getGrants!(changed),
				() => f.driver.fundLocalnet!(changed, f.save),
			])
				await expect(call()).rejects.toThrow(error);
			for (const effect of [
				f.genesis,
				f.account,
				f.latest,
				f.statuses,
				f.heights,
				f.send,
				f.save,
				sign,
			])
				expect(effect).not.toHaveBeenCalled();
			expect(changed).toEqual(before);
			expect(f.durable).toEqual(original);
			const restarted = await createAccountWalletChain(f.config);
			expect(await restarted.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
			expect(f.durable).toEqual(original);
			expect(Buffer.from(f.sent.at(-1)!).toString("base64")).toBe(
				original.transactions[0]!.wireBase64,
			);
			expect(f.latest).not.toHaveBeenCalled();
		},
	);

	it("rejects obsolete payload configuration before any RPC", async () => {
		const f = await fixture();
		vi.clearAllMocks();
		await expect(
			createAccountWalletChain({ ...f.config, proofTransport: "payload" as never }),
		).rejects.toThrow(/proof transport|inline/i);
		for (const effect of [f.genesis, f.account, f.latest, f.statuses, f.send, f.save])
			expect(effect).not.toHaveBeenCalled();
	});
});

describe("pending setup read stage", () => {
	it.each(["es256", "ml-dsa-44"] as const)(
		"completes fresh inline %s setup in 28 RPC calls with closed read brackets",
		async (algorithm) => {
			const f = await fixture(16, algorithm, "inline");
			const sign = vi.spyOn(VersionedTransaction.prototype, "sign");
			vi.clearAllMocks();
			expect((await f.driver.reconcile(f.durable, f.save)).status).toBe("finalized");
			const rent = vi.mocked(Connection.prototype.getMinimumBalanceForRentExemption);
			expect(
				[f.genesis, f.account, f.latest, f.statuses, f.send, rent].reduce(
					(count, rpc) => count + rpc.mock.calls.length,
					0,
				),
			).toBe(28);
			expect(f.send).toHaveBeenCalledTimes(2);
			expect(f.heights).not.toHaveBeenCalled();
			const clockOrders = f.account.mock.calls.flatMap(([key], index) =>
				key.equals(SYSVAR_CLOCK_PUBKEY) ? [f.account.mock.invocationCallOrder[index]!] : [],
			);
			expect(clockOrders).toHaveLength(2);
			for (const [index, clockOrder] of clockOrders.entries()) {
				const closed = f.account.mock.invocationCallOrder.find((order) => order > clockOrder)!;
				for (const mutation of [f.save, sign, f.send]) {
					const nextMutation = mutation.mock.invocationCallOrder.find(
						(order) => order > clockOrder,
					)!;
					expect(nextMutation).toBeGreaterThan(closed);
				}
				expect(f.latest.mock.invocationCallOrder[index]!).toBeGreaterThan(closed);
			}
		},
	);
	it.each(["initialization", "activation"] as const)(
		"blocks %s mutations when the setup bracket cannot close",
		async (stage) => {
			const f = await fixture(1, "es256", "inline");
			if (stage === "activation")
				expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
			const before = clone(f.durable);
			const sign = vi.spyOn(VersionedTransaction.prototype, "sign");
			const read = f.account.getMockImplementation()!;
			let programReads = 0;
			vi.clearAllMocks();
			f.account.mockImplementation(async (...args) => {
				if (args[0].toBase58() === f.config.programAddress && ++programReads === 2)
					throw new DOMException("RPC timed out", "TimeoutError");
				return read(...args);
			});
			expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
			for (const mutation of [f.save, sign, f.send, f.latest])
				expect(mutation).not.toHaveBeenCalled();
			expect(f.durable).toEqual(before);
		},
	);
	it.each(["missing", "executable", "owner", "length"] as const)(
		"rejects a %s expiry Clock before setup mutations",
		async (invalid) => {
			const f = await fixture(16, "es256", "inline");
			const read = f.account.getMockImplementation()!;
			f.account.mockImplementation(async (...args) => {
				const account = await read(...args);
				if (!args[0].equals(SYSVAR_CLOCK_PUBKEY)) return account;
				if (invalid === "missing") return null;
				return {
					...account!,
					...(invalid === "executable" ? { executable: true } : {}),
					...(invalid === "owner" ? { owner: new PublicKey(f.config.programAddress) } : {}),
					...(invalid === "length" ? { data: new Uint8Array(39) } : {}),
				};
			});
			await expect(f.driver.reconcile(f.durable, f.save)).rejects.toThrow(
				"Invalid finalized Clock",
			);
			expect(f.save).not.toHaveBeenCalled();
			expect(f.latest).not.toHaveBeenCalled();
			expect(f.send).not.toHaveBeenCalled();
		},
	);
	it("requires renewed approval when the bracketed Clock proves expiry", async () => {
		const f = await fixture(16, "es256", "inline");
		f.now = BigInt(f.durable.activation!.expiry) + 1n;
		vi.clearAllMocks();
		expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "approval_required" });
		expect(f.genesis).not.toHaveBeenCalled();
		expect(f.account.mock.calls.filter(([key]) => key.equals(SYSVAR_CLOCK_PUBKEY))).toHaveLength(1);
		expect(f.save).not.toHaveBeenCalled();
		expect(f.latest).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});
	it("rereads the expiry Clock before activation after initialization", async () => {
		const f = await fixture(16, "es256", "inline");
		const send = f.send.getMockImplementation()!;
		f.send.mockImplementation(async (...args) => {
			const signature = await send(...args);
			f.now = BigInt(f.durable.activation!.expiry) + 1n;
			return signature;
		});
		vi.clearAllMocks();
		expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "approval_required" });
		expect(f.durable.transactions.map((tx) => tx.step)).toEqual(["initialize"]);
		expect(f.account.mock.calls.filter(([key]) => key.equals(SYSVAR_CLOCK_PUBKEY))).toHaveLength(2);
		expect(f.send).toHaveBeenCalledTimes(1);
		expect(f.latest).toHaveBeenCalledTimes(1);
	});
	it.each(["missing assertion", "nonce mismatch", "funding"] as const)(
		"skips the expiry Clock for %s",
		async (scenario) => {
			const f = await fixture(16, "es256", "inline", scenario === "funding");
			if (scenario === "missing assertion") delete f.durable.activation!.assertion;
			if (scenario === "nonce mismatch") f.durable.activation!.nonce = "1";
			vi.clearAllMocks();
			if (scenario === "funding")
				expect(await f.driver.fundLocalnet!(f.durable, f.save)).toBe("pending");
			else
				expect(await f.driver.reconcile(f.durable, f.save)).toEqual({
					status: "approval_required",
				});
			expect(f.account.mock.calls.filter(([key]) => key.equals(SYSVAR_CLOCK_PUBKEY))).toHaveLength(
				0,
			);
			expect(f.genesis).not.toHaveBeenCalled();
			expect(f.save).not.toHaveBeenCalled();
			expect(f.latest).not.toHaveBeenCalled();
			expect(f.send).not.toHaveBeenCalled();
		},
	);
});
describe("finalized wallet RPC context", () => {
	async function realReads(
		f: Awaited<ReturnType<typeof fixture>>,
		unavailable: (address: string) => number | undefined,
	) {
		const account = f.account.getMockImplementation()!;
		f.accountContext.mockImplementation(realAccountInfoAndContext);
		f.heights.mockImplementation(async (_url, init) => {
			const request = JSON.parse(String(init?.body));
			expect(request.method).toBe("getAccountInfo");
			const httpStatus = unavailable(request.params[0]);
			if (httpStatus) return new Response(null, { status: httpStatus });
			const value = await account(new PublicKey(request.params[0]), request.params[1]);
			return Response.json({
				jsonrpc: "2.0",
				id: request.id,
				result: {
					context: { slot: 200 },
					value: value && {
						owner: value.owner.toBase58(),
						executable: value.executable,
						data: [Buffer.from(value.data).toString("base64"), "base64"],
						lamports: Number(value.lamports),
						rentEpoch: 0,
						space: value.data.length,
					},
				},
			});
		});
	}
	it.each(["deployment", "clock"] as const)(
		"preserves typed HTTP429 from initial enrollment prepare at the %s read",
		async (stage) => {
			const f = await fixture(16, "es256", "inline");
			const retained = clone(f.durable);
			const address =
				stage === "deployment" ? retained.programAddress : SYSVAR_CLOCK_PUBKEY.toBase58();
			await realReads(f, (key) => (key === address ? 429 : undefined));
			vi.clearAllMocks();
			const failure = await f.driver
				.prepare({
					algorithm: "es256",
					rawPublicKeyBase64: retained.rawPublicKeyBase64,
					rpId: retained.rpId,
					origins: retained.origins,
				})
				.catch((error: unknown) => error);
			expect(failure).toMatchObject({
				name: "SolanaError",
				context: { __code: 8100002, statusCode: 429 },
			});
			expect(accountWalletRpcHttpStatus(failure)).toBe(429);
			expect(isAccountWalletRpcTransientError(failure)).toBe(true);
			expect(f.durable).toEqual(retained);
			expect(f.save).not.toHaveBeenCalled();
			expect(f.latest).not.toHaveBeenCalled();
			expect(f.send).not.toHaveBeenCalled();
		},
	);
	it.each(["deployment", "wallet", "clock"] as const)(
		"preserves the installed Connection's HTTP429 at the %s read and resumes the same approval",
		async (stage) => {
			const f = await fixture(16, "es256", "inline");
			const retained = clone(f.durable);
			const address =
				stage === "deployment"
					? retained.programAddress
					: stage === "wallet"
						? retained.walletAddress
						: SYSVAR_CLOCK_PUBKEY.toBase58();
			let unavailable = true;
			await realReads(f, (key) => (unavailable && key === address ? 429 : undefined));
			const probe = new Connection(f.config.rpcUrl, {
				disableRetryOnRateLimit: true,
				fetch: ((...args: Parameters<typeof fetch>) => fetch(...args)) as typeof fetch,
			});
			const wrapped = await realAccountInfo
				.call(probe, new PublicKey(address), "finalized")
				.catch((error: unknown) => error);
			expect(wrapped).toBeInstanceOf(Error);
			expect(accountWalletRpcErrorCode(wrapped)).toBeUndefined();
			const typed = await probe
				.getAccountInfoAndContext(new PublicKey(address), "finalized")
				.catch((error: unknown) => error);
			expect(accountWalletRpcErrorCode(typed)).toBe(8100002);
			expect(accountWalletRpcHttpStatus(typed)).toBe(429);
			expect(isAccountWalletRpcTransientError(typed)).toBe(true);
			vi.clearAllMocks();
			for (let poll = 0; poll < 5; poll++)
				expect(await f.driver.reconcile(retained, f.save)).toEqual({ status: "pending" });
			await expect(f.driver.prepareApproval(retained, f.save)).rejects.toMatchObject({
				name: "SolanaError",
			});
			expect(f.durable).toEqual(retained);
			expect(f.save).not.toHaveBeenCalled();
			expect(f.latest).not.toHaveBeenCalled();
			expect(f.send).not.toHaveBeenCalled();
			unavailable = false;
			const restarted = await createAccountWalletChain(f.config);
			expect((await restarted.reconcile(retained, f.save)).status).toBe("finalized");
			expect(f.durable.activation).toEqual(retained.activation);
			expect(f.durable.walletSecretBase64).toBe(retained.walletSecretBase64);
			expect(f.sent).toHaveLength(2);
			const completed = clone(f.durable);
			vi.clearAllMocks();
			expect((await restarted.reconcile(completed, f.save)).status).toBe("finalized");
			expect(f.durable).toEqual(completed);
			expect(f.save).not.toHaveBeenCalled();
			expect(f.latest).not.toHaveBeenCalled();
			expect(f.send).not.toHaveBeenCalled();
		},
	);
	it.each([429, 502, 503, 504])(
		"keeps a completed journal pending through real HTTP%s and settles without another approval or send",
		async (httpStatus) => {
			const f = await fixture(16, "es256", "inline");
			await f.driver.reconcile(f.durable, f.save);
			const retained = clone(f.durable);
			let unavailable = true;
			await realReads(f, () => (unavailable ? httpStatus : undefined));
			vi.clearAllMocks();
			expect(await f.driver.reconcile(retained, f.save)).toEqual({ status: "pending" });
			expect(f.durable).toEqual(retained);
			unavailable = false;
			expect((await f.driver.reconcile(retained, f.save)).status).toBe("finalized");
			expect(f.durable).toEqual(retained);
			expect(f.save).not.toHaveBeenCalled();
			expect(f.latest).not.toHaveBeenCalled();
			expect(f.send).not.toHaveBeenCalled();
		},
	);
	it("does not advance the approved journal when real HTTP429 prevents closing its deployment bracket", async () => {
		const f = await fixture(16, "es256", "inline");
		const retained = clone(f.durable);
		let programReads = 0;
		await realReads(f, (address) =>
			address === retained.programAddress && ++programReads >= 2 && programReads <= 4
				? 429
				: undefined,
		);
		vi.clearAllMocks();
		expect(await f.driver.reconcile(retained, f.save)).toEqual({ status: "pending" });
		expect(f.durable).toEqual(retained);
		expect(f.save).not.toHaveBeenCalled();
		expect(f.latest).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
		expect((await f.driver.reconcile(retained, f.save)).status).toBe("finalized");
		expect(f.durable.activation).toEqual(retained.activation);
		expect(f.sent).toHaveLength(2);
	});
	it("recovers a transient deployment HTTP429 within the same read without changing approval or sending", async () => {
		const f = await fixture(16, "es256", "inline");
		await f.driver.reconcile(f.durable, f.save);
		const retained = clone(f.durable);
		let programReads = 0;
		await realReads(f, (address) =>
			address === retained.programAddress && ++programReads === 1 ? 429 : undefined,
		);
		vi.clearAllMocks();
		expect((await f.driver.reconcile(retained, f.save)).status).toBe("finalized");
		expect(programReads).toBeGreaterThan(1);
		expect(f.durable).toEqual(retained);
		expect(f.save).not.toHaveBeenCalled();
		expect(f.latest).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});
	it("does not infer transient RPC failures from plain errors or non-error context lookalikes", () => {
		for (const error of [
			new Error("HTTP 429 timeout node unhealthy"),
			{ name: "SolanaError", context: { __code: 8100002, statusCode: 429 } },
			new Error("HTTP 503", { cause: new DOMException("Timeout", "TimeoutError") }),
		]) {
			expect(accountWalletRpcHttpStatus(error)).toBeUndefined();
			expect(isAccountWalletRpcTransientError(error)).toBe(false);
		}
	});
	it.each([400, 401, 403, 404, 500])(
		"preserves real hard HTTP%s without treating it as a transient observation",
		async (httpStatus) => {
			const f = await fixture(16, "es256", "inline");
			const retained = clone(f.durable);
			await realReads(f, () => httpStatus);
			vi.clearAllMocks();
			await expect(f.driver.reconcile(retained, f.save)).rejects.toMatchObject({
				name: "SolanaError",
				context: { __code: 8100002, statusCode: httpStatus },
			});
			expect(f.durable).toEqual(retained);
			expect(f.save).not.toHaveBeenCalled();
			expect(f.latest).not.toHaveBeenCalled();
			expect(f.send).not.toHaveBeenCalled();
		},
	);
	it("keeps a typed unhealthy node pending without changing retained approval or signed wires", async () => {
		const f = await fixture(16, "es256", "inline");
		await f.driver.reconcile(f.durable, f.save);
		const retained = clone(f.durable);
		const read = f.accountContext.getMockImplementation()!;
		f.accountContext.mockRejectedValue(
			new SolanaJSONRPCError({ code: -32005, message: "Node unhealthy" }),
		);
		vi.clearAllMocks();
		expect(await f.driver.reconcile(retained, f.save)).toEqual({ status: "pending" });
		f.accountContext.mockImplementation(read);
		expect((await f.driver.reconcile(retained, f.save)).status).toBe("finalized");
		expect(f.durable).toEqual(retained);
		expect(f.save).not.toHaveBeenCalled();
		expect(f.latest).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});
	it.each([
		["es256", 1],
		["es256", 2],
		["ml-dsa-44", 1],
		["ml-dsa-44", 2],
	] as const)(
		"keeps the original %s operation pending when activated wallet read %s lags its finalized slot",
		async (algorithm, lagAt) => {
			const f = await fixture(16, algorithm, "inline");
			const approved = clone(f.durable);
			const send = f.send.getMockImplementation()!;
			f.send.mockImplementation(async (...args) => {
				const signature = await send(...args);
				if (f.durable.transactions.at(-1)!.step.endsWith(":activate"))
					f.history.get(signature)!.slot = 250n;
				return signature;
			});
			const read = f.accountContext.getMockImplementation()!;
			let activatedReads = 0;
			f.accountContext.mockImplementation(async (...args) => {
				const activation = f.durable.transactions.at(-1);
				if (
					args[0].toBase58() === f.durable.walletAddress &&
					activation?.step.endsWith(":activate") &&
					activation.status === "finalized"
				) {
					expect(args[1]).toEqual({ commitment: "finalized", minContextSlot: 250n });
					if (++activatedReads === lagAt)
						throw new SolanaJSONRPCError({
							code: SolanaJSONRPCErrorCode.JSON_RPC_SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED,
							message: "Minimum context slot has not been reached",
							data: { contextSlot: 249 },
						});
				}
				return read(...args);
			});
			expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
			const retained = clone(f.durable);
			expect(retained.activation).toEqual(approved.activation);
			expect(retained.walletSecretBase64).toBe(approved.walletSecretBase64);
			expect(retained.transactions.map((tx) => tx.status)).toEqual(["finalized", "finalized"]);
			expect(retained.transactions.map((tx) => tx.wireBase64)).toEqual(
				f.sent.map((wire) => Buffer.from(wire).toString("base64")),
			);
			f.accountContext.mockImplementation(read);
			vi.clearAllMocks();
			const restarted = await createAccountWalletChain(f.config);
			expect(await restarted.reconcile(retained, f.save)).toMatchObject({
				status: "finalized",
				receipt: { signature: retained.transactions[1]!.signature, slot: "250" },
			});
			expect(f.durable).toEqual(retained);
			expect(f.sent).toHaveLength(2);
			expect(f.save).not.toHaveBeenCalled();
			expect(f.send).not.toHaveBeenCalled();
			expect(f.latest).not.toHaveBeenCalled();
		},
	);
	it("decodes the real RPC error envelope as pending while retaining the completed journal", async () => {
		const f = await fixture(16, "es256", "inline");
		await f.driver.reconcile(f.durable, f.save);
		const retained = clone(f.durable);
		f.accountContext.mockRestore();
		f.heights.mockImplementation(async (_url, init) => {
			const request = JSON.parse(String(init?.body));
			expect(request.method).toBe("getAccountInfo");
			if (request.params[0] === retained.programAddress)
				return Response.json({
					jsonrpc: "2.0",
					id: request.id,
					result: {
						context: { slot: 200 },
						value: {
							owner: LOADER.toBase58(),
							executable: true,
							data: ["", "base64"],
							lamports: 1,
							rentEpoch: 0,
							space: 0,
						},
					},
				});
			// The typed transport omits the RPC's default finalized commitment.
			expect(request.params[1]).toMatchObject({ encoding: "base64", minContextSlot: 200 });
			return Response.json({
				jsonrpc: "2.0",
				id: request.id,
				error: {
					code: -32016,
					message: "Minimum context slot has not been reached",
					data: { contextSlot: 199 },
				},
			});
		});
		vi.clearAllMocks();
		expect(await f.driver.reconcile(retained, f.save)).toEqual({ status: "pending" });
		expect(f.heights).toHaveBeenCalledTimes(2);
		expect(f.durable).toEqual(retained);
		expect(f.save).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
		expect(f.latest).not.toHaveBeenCalled();
	});
	it("blocks a new approval while the finalized wallet bank is behind", async () => {
		const f = await fixture(16, "es256", "inline");
		await f.driver.reconcile(f.durable, f.save);
		const retained = clone(f.durable);
		const read = f.accountContext.getMockImplementation()!;
		f.accountContext.mockImplementation(async (...args) => {
			if (args[0].toBase58() === retained.walletAddress)
				throw new SolanaJSONRPCError({
					code: -32016,
					message: "Minimum context slot has not been reached",
				});
			return read(...args);
		});
		vi.clearAllMocks();
		await expect(f.driver.prepareApproval(retained, f.save)).rejects.toMatchObject({
			code: "wallet_activation_pending",
		});
		expect(f.durable).toEqual(retained);
		expect(f.save).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
		expect(f.latest).not.toHaveBeenCalled();
	});
	it.each(["missing", "unactivated", "root"])(
		"rejects %s state at the required finalized slot without replacing the operation",
		async (kind) => {
			const f = await fixture(16, "es256", "inline");
			await f.driver.reconcile(f.durable, f.save);
			const retained = clone(f.durable);
			const read = f.account.getMockImplementation()!;
			f.account.mockImplementation(async (...args) => {
				const account = await read(...args);
				if (args[0].toBase58() !== retained.walletAddress) return account;
				expect(args[1]).toEqual({ commitment: "finalized", minContextSlot: 200n });
				if (kind === "missing") return null;
				const data = account!.data.slice();
				if (kind === "root") data[384] = data[384]! ^ 1;
				else {
					data[13] = 0;
					new DataView(data.buffer).setBigUint64(16, 0n, true);
				}
				return { ...account!, data };
			});
			vi.clearAllMocks();
			await expect(f.driver.reconcile(retained, f.save)).rejects.toThrow(/Finalized/);
			expect(f.durable).toEqual(retained);
			expect(f.save).not.toHaveBeenCalled();
			expect(f.send).not.toHaveBeenCalled();
			expect(f.latest).not.toHaveBeenCalled();
		},
	);
	it.each([-32002, -32003, -32006, -32602])(
		"preserves hard RPC failure %s instead of treating it as finality lag",
		async (code) => {
			const f = await fixture(16, "es256", "inline");
			await f.driver.reconcile(f.durable, f.save);
			const retained = clone(f.durable);
			const failure = new SolanaJSONRPCError({ code, message: "Hard RPC failure" });
			f.accountContext.mockRejectedValue(failure);
			vi.clearAllMocks();
			await expect(f.driver.reconcile(retained, f.save)).rejects.toBe(failure);
			expect(f.durable).toEqual(retained);
			expect(f.save).not.toHaveBeenCalled();
			expect(f.send).not.toHaveBeenCalled();
			expect(f.latest).not.toHaveBeenCalled();
		},
	);
});
describe("ready wallet read stage", () => {
	it("keeps preparation, empty recovery, execution, confirmation and balance below one provider method budget", async () => {
		const f = await fixture(16, "es256", "inline");
		await f.driver.reconcile(f.durable, f.save);
		const counts: Record<string, number> = {};
		const count = (method: string) => {
			counts[method] = (counts[method] ?? 0) + 1;
			if (counts[method]! > 40)
				throw Object.assign(new Error("Provider method budget exhausted"), {
					name: "SolanaError",
					context: { __code: 8100002, statusCode: 429 },
				});
		};
		const read = f.accountContext.getMockImplementation()!;
		f.accountContext.mockImplementation(async (...args) => {
			count("getAccountInfo");
			return read(...args);
		});
		vi.spyOn(Connection.prototype, "getMultipleAccountsInfoAndContext").mockImplementation(
			async (keys, config) => {
				count("getMultipleAccounts");
				return {
					context: { slot: 200n },
					value: await Promise.all(
						keys.map((key) => Connection.prototype.getAccountInfo(key, config)),
					),
				} as never;
			},
		);
		const history = f.statuses.getMockImplementation()!;
		f.statuses.mockImplementation(async (...args) => {
			count("getSignatureStatuses");
			return history(...args);
		});
		const height = f.heights.getMockImplementation()!;
		f.heights.mockImplementation(async (...args) => {
			count("getBlockHeight");
			return height(...args);
		});
		vi.spyOn(Connection.prototype, "getLatestBlockhashAndContext").mockImplementation(
			async (config) => {
				count("getLatestBlockhash");
				return {
					context: { slot: 200n },
					value: await Connection.prototype.getLatestBlockhash(config),
				} as never;
			},
		);
		const send = createAccountWalletSend(f.config);
		const ready = async () =>
			expect((await f.driver.reconcile(f.durable, f.save)).status).toBe("finalized");
		await ready();
		const prepared = await send.prepareSend(f.durable, {
			recipient: f.config.payer.publicKey.toBase58(),
			amount: "0.12",
			origin: f.durable.origins[0]!,
		});
		const afterOptions = { ...counts };
		await ready();
		expect(await send.reconcileSend(f.durable, prepared.intent)).toEqual({ status: "pending" });
		const afterDiscovery = { ...counts };
		const assertion = f.durable.activation!.assertion!;
		const response = {
			id: "credential",
			rawId: "credential",
			type: "public-key" as const,
			clientExtensionResults: {},
			response: {
				authenticatorData: Buffer.from(assertion.authenticatorDataBase64, "base64").toString(
					"base64url",
				),
				clientDataJSON: Buffer.from(
					JSON.stringify({
						type: "webauthn.get",
						challenge: prepared.challenge,
						origin: f.durable.origins[0],
						crossOrigin: false,
					}),
				).toString("base64url"),
				signature: Buffer.from(assertion.signatureBase64, "base64").toString("base64url"),
			},
		};
		let durable: AccountWalletSendIntent;
		f.send.mockImplementation(async (wire) => {
			count("sendTransaction");
			const entry = durable.journal.find(
				(item) => item.transaction.wireBase64 === Buffer.from(wire).toString("base64"),
			);
			expect(entry).toBeDefined();
			f.history.set(entry!.transaction.signature, {
				slot: 200n,
				err: null,
				confirmationStatus: "finalized",
			});
			new DataView(f.data.buffer).setBigUint64(16, 2n, true);
			return entry!.transaction.signature;
		});
		await ready();
		expect(
			(
				await send.executeSend(f.durable, prepared.intent, response, async (next) => {
					durable = structuredClone(next);
				})
			).status,
		).toBe("confirmed");
		const afterExecution = { ...counts };
		await ready();
		expect((await send.reconcileSend(f.durable, durable!)).status).toBe("confirmed");
		const afterConfirmation = { ...counts };
		await f.driver.getBalance(f.durable);
		expect(afterOptions).toEqual({
			getAccountInfo: 5,
			getSignatureStatuses: 1,
			getMultipleAccounts: 1,
		});
		expect(afterDiscovery.getAccountInfo! - afterOptions.getAccountInfo!).toBe(5);
		expect(afterExecution.getAccountInfo! - afterDiscovery.getAccountInfo!).toBe(16);
		expect(afterConfirmation.getAccountInfo! - afterExecution.getAccountInfo!).toBe(8);
		expect(counts.getAccountInfo).toBe(38);
		expect(counts.getMultipleAccounts).toBe(6);
		expect(counts.sendTransaction).toBe(1);
		expect(Object.values(counts).every((value) => value <= 40)).toBe(true);
	});
	it.each([
		["es256", "inline"],
		["ml-dsa-44", "inline"],
	] as const)(
		"revalidates %s %s readiness in five RPC calls without mutation",
		async (algorithm, transport) => {
			const f = await fixture(16, algorithm, transport);
			await f.driver.reconcile(f.durable, f.save);
			const before = clone(f.durable);
			const initialization = before.transactions.find((tx) => tx.step === "initialize")!;
			const activation = before.transactions.at(-1)!;
			f.history.set(activation.signature, {
				slot: 250n,
				err: null,
				confirmationStatus: "finalized",
			});
			const restarted = await createAccountWalletChain(f.config);
			for (let invocation = 0; invocation < 2; invocation++) {
				vi.clearAllMocks();
				expect(await restarted.reconcile(before, f.save)).toEqual({
					status: "finalized",
					receipt: {
						walletAddress: before.walletAddress,
						vaultAddress: before.vaultAddress,
						signature: activation.signature,
						slot: "250",
					},
				});
				// Two program reads, two wallet reads and one history batch.
				expect(f.genesis).not.toHaveBeenCalled();
				expect(f.account).toHaveBeenCalledTimes(4);
				expect(f.statuses).toHaveBeenCalledExactlyOnceWith(
					[initialization.signature, activation.signature],
					{ searchTransactionHistory: true },
				);
				expect(f.account.mock.calls.map(([key]) => key.toBase58())).toEqual([
					before.programAddress,
					before.walletAddress,
					before.walletAddress,
					before.programAddress,
				]);
				expect(f.account.mock.calls[2]![1]).toEqual({
					commitment: "finalized",
					minContextSlot: 250n,
				});
				const historyOrder = f.statuses.mock.invocationCallOrder[0]!;
				expect(historyOrder).toBeGreaterThan(f.account.mock.invocationCallOrder[1]!);
				expect(historyOrder).toBeLessThan(f.account.mock.invocationCallOrder[2]!);
				expect(f.account.mock.invocationCallOrder[3]!).toBeGreaterThan(
					f.account.mock.invocationCallOrder[2]!,
				);
				expect(f.save).not.toHaveBeenCalled();
				expect(f.send).not.toHaveBeenCalled();
				expect(f.latest).not.toHaveBeenCalled();
				expect(f.heights).not.toHaveBeenCalled();
				expect(f.durable).toEqual(before);
			}
		},
	);
	it("rechecks ready evidence before preserving the existing approval", async () => {
		const f = await fixture(16, "es256", "inline");
		await f.driver.reconcile(f.durable, f.save);
		const before = clone(f.durable);
		vi.clearAllMocks();
		expect(await f.driver.prepareApproval(before, f.save)).toEqual(before);
		expect(f.genesis).not.toHaveBeenCalled();
		expect(f.account).toHaveBeenCalledTimes(4);
		expect(f.statuses).toHaveBeenCalledTimes(1);
		f.history.delete(before.transactions.at(-1)!.signature);
		await expect(f.driver.prepareApproval(before, f.save)).rejects.toMatchObject({
			code: "wallet_activation_pending",
		});
		expect(f.save).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});
	it("returns pending when the closing deployment read times out after successful wallet evidence", async () => {
		const f = await fixture(16, "es256", "inline");
		await f.driver.reconcile(f.durable, f.save);
		const read = f.account.getMockImplementation()!;
		let programReads = 0;
		f.account.mockImplementation(async (...args) => {
			if (args[0].toBase58() === f.config.programAddress && ++programReads === 2)
				throw new DOMException("RPC timed out", "TimeoutError");
			return read(...args);
		});
		vi.clearAllMocks();
		expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
		expect(
			f.account.mock.calls.filter(([key]) => key.toBase58() === f.durable.walletAddress),
		).toHaveLength(2);
		expect(f.statuses).toHaveBeenCalledTimes(1);
		expect(f.save).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});
	it("validates the fetched snapshot instead of discarding an invalid first read", async () => {
		const f = await fixture(16, "es256", "inline");
		await f.driver.reconcile(f.durable, f.save);
		const read = f.account.getMockImplementation()!;
		let walletReads = 0;
		f.account.mockImplementation(async (...args) => {
			const account = await read(...args);
			if (args[0].toBase58() !== f.durable.walletAddress || ++walletReads !== 1) return account;
			const data = account!.data.slice();
			data[384] = data[384]! ^ 1;
			return { ...account!, data };
		});
		vi.clearAllMocks();
		await expect(f.driver.reconcile(f.durable, f.save)).rejects.toThrow("root or policy mismatch");
		expect(walletReads).toBe(1);
		expect(f.statuses).not.toHaveBeenCalled();
		expect(f.save).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});
	it.each(["initialize", "activation:1:activate"])(
		"keeps missing %s history pending with one batch per caller poll",
		async (step) => {
			const f = await fixture(16, "es256", "inline");
			await f.driver.reconcile(f.durable, f.save);
			f.history.delete(f.durable.transactions.find((tx) => tx.step === step)!.signature);
			f.height = 101n;
			for (let poll = 0; poll < 2; poll++) {
				vi.clearAllMocks();
				expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
				expect(f.statuses).toHaveBeenCalledTimes(1);
				expect(f.genesis).not.toHaveBeenCalled();
				expect(f.account).toHaveBeenCalledTimes(3);
				expect(f.heights).not.toHaveBeenCalled();
				expect(f.save).not.toHaveBeenCalled();
				expect(f.send).not.toHaveBeenCalled();
			}
		},
	);
	it.each(["length", "initialization error", "activation error"])(
		"rejects malformed batched history: %s",
		async (kind) => {
			const f = await fixture(16, "es256", "inline");
			await f.driver.reconcile(f.durable, f.save);
			const value: object[] = [
				{ slot: 200n, err: null, confirmationStatus: "finalized" },
				{ slot: 200n, err: null, confirmationStatus: "finalized" },
			];
			if (kind === "length") value.pop();
			else
				value[kind === "initialization error" ? 0 : 1] = {
					slot: 200n,
					confirmationStatus: "finalized",
				};
			f.statuses.mockResolvedValueOnce({ context: { slot: 200n }, value } as never);
			vi.clearAllMocks();
			await expect(f.driver.reconcile(f.durable, f.save)).rejects.toThrow(
				/Invalid .* (response|status)/,
			);
			expect(f.save).not.toHaveBeenCalled();
			expect(f.send).not.toHaveBeenCalled();
		},
	);
	it("reads readiness without querying genesis", async () => {
		const f = await fixture(16, "es256", "inline");
		f.genesis.mockRejectedValue(new Error("Genesis RPC must not be used"));
		expect((await f.driver.reconcile(f.durable, f.save)).status).toBe("finalized");
		expect(f.genesis).not.toHaveBeenCalled();
	});
	it.each([0, 1])(
		"rejects malformed or missing finalized slot evidence at batch index %s",
		async (index) => {
			const f = await fixture(16, "es256", "inline");
			await f.driver.reconcile(f.durable, f.save);
			for (const slot of [undefined, null, -1n, 1.5, "200", "invalid"]) {
				const value: object[] = [
					{ slot: 200n, err: null, confirmationStatus: "finalized" },
					{ slot: 200n, err: null, confirmationStatus: "finalized" },
				];
				value[index] = {
					...(slot === undefined ? {} : { slot }),
					err: null,
					confirmationStatus: "finalized",
				};
				f.statuses.mockResolvedValueOnce({ context: { slot: 200n }, value } as never);
				vi.clearAllMocks();
				await expect(f.driver.reconcile(f.durable, f.save)).rejects.toThrow(
					"Invalid finalized transaction status",
				);
				expect(
					f.account.mock.calls.filter(([key]) => key.toBase58() === f.durable.walletAddress),
				).toHaveLength(1);
				expect(f.save).not.toHaveBeenCalled();
				expect(f.send).not.toHaveBeenCalled();
			}
		},
	);
	it("requires nonce consumption in the activation-slot read even when the earlier snapshot consumed it", async () => {
		const f = await fixture(1, "es256", "inline");
		expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
		new DataView(f.data.buffer).setBigUint64(16, 8n, true);
		f.durable = f.approve(await f.driver.prepareApproval(f.durable, f.save));
		expect(f.durable.activation!.nonce).toBe("8");
		const restarted = await createAccountWalletChain({ ...f.config, maxRounds: 16 });
		expect((await restarted.reconcile(f.durable, f.save)).status).toBe("finalized");
		expect(new DataView(f.data.buffer).getBigUint64(16, true)).toBe(9n);
		const read = f.statuses.getMockImplementation()!;
		f.statuses.mockImplementationOnce(async (...args) => {
			const response = await read(...args);
			new DataView(f.data.buffer).setBigUint64(16, 8n, true);
			return response;
		});
		vi.clearAllMocks();
		await expect(restarted.reconcile(f.durable, f.save)).rejects.toThrow(
			"did not consume its approved nonce",
		);
		expect(f.account).toHaveBeenCalledWith(new PublicKey(f.durable.walletAddress), {
			commitment: "finalized",
			minContextSlot: 200n,
		});
		expect(f.save).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});
	it("rejects changed program ownership at the end of the read stage", async () => {
		const f = await fixture(16, "es256", "inline");
		await f.driver.reconcile(f.durable, f.save);
		const read = f.account.getMockImplementation()!;
		let programReads = 0;
		f.account.mockImplementation(async (...args) => {
			const account = await read(...args);
			return args[0].toBase58() === f.durable.programAddress && ++programReads === 2
				? { ...account!, owner: SystemProgram.programId }
				: account;
		});
		vi.clearAllMocks();
		await expect(f.driver.reconcile(f.durable, f.save)).rejects.toThrow(
			"owned by the upgradeable loader",
		);
		expect(f.save).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});
	it.each(["root", "activation", "nonce"])(
		"validates %s again in the wallet read bounded by the activation slot",
		async (kind) => {
			const f = await fixture(16, "es256", "inline");
			await f.driver.reconcile(f.durable, f.save);
			const read = f.statuses.getMockImplementation()!;
			f.statuses.mockImplementationOnce(async (...args) => {
				const response = await read(...args);
				if (kind === "root") f.data[384] = f.data[384]! ^ 1;
				if (kind === "activation") f.data[13] = 0;
				if (kind === "nonce") new DataView(f.data.buffer).setBigUint64(16, 0n, true);
				return response;
			});
			vi.clearAllMocks();
			await expect(f.driver.reconcile(f.durable, f.save)).rejects.toThrow();
			expect(f.account).toHaveBeenCalledWith(new PublicKey(f.durable.walletAddress), {
				commitment: "finalized",
				minContextSlot: 200n,
			});
			expect(f.save).not.toHaveBeenCalled();
			expect(f.send).not.toHaveBeenCalled();
		},
	);
});
describe("initial Localnet wallet funding", () => {
	it.each([
		["es256", "inline"],
		["ml-dsa-44", "inline"],
	] as const)(
		"funds a new %s %s vault once and never refills it on reopen",
		async (algorithm, transport) => {
			const f = await fixture(16, algorithm, transport, true);
			expect((await f.driver.reconcile(f.durable, f.save)).status).toBe("finalized");
			expect(f.airdrop).not.toHaveBeenCalled();
			expect(await f.driver.fundLocalnet!(f.durable, f.save)).toBe("funded");
			expect(f.vaultLamports).toBe(1_000_000_000n);
			expect(f.airdrop).toHaveBeenCalledOnce();
			const funding = await Keypair.fromSecretKey(
				Buffer.from(f.durable.localnetFundingSecretBase64!, "base64"),
			);
			expect(f.airdrop).toHaveBeenCalledWith(funding.publicKey, 1_001_000_000, "finalized");
			expect(funding.publicKey.toBase58()).not.toBe(f.durable.vaultAddress);
			const record = f.durable.localnetFundingTransactions!.find((tx) => tx.step === "fund-vault")!;
			expect(record.status).toBe("finalized");
			const transfer = VersionedTransaction.deserialize(Buffer.from(record.wireBase64, "base64"));
			expect(transfer.version).toBe(1);
			expect(transfer.message.staticAccountKeys[0]!.equals(funding.publicKey)).toBe(true);
			expect(transfer.message.compiledInstructions).toHaveLength(1);
			const instruction = transfer.message.compiledInstructions[0]!;
			expect(
				transfer.message.staticAccountKeys[instruction.accountKeyIndexes[1]!]!.toBase58(),
			).toBe(f.durable.vaultAddress);
			expect(Buffer.from(instruction.data).readBigUInt64LE(4)).toBe(1_000_000_000n);
			const sent = f.sent.length;
			f.vaultLamports = 0n;
			const restarted = await createAccountWalletChain(f.config);
			expect(await restarted.fundLocalnet!(f.durable, f.save)).toBe("funded");
			expect(f.airdrop).toHaveBeenCalledOnce();
			expect(f.sent).toHaveLength(sent);
			expect(f.vaultLamports).toBe(0n);
		},
	);
	it("recovers a lost faucet response from the staged balance without a second vault payment", async () => {
		const f = await fixture(16, "es256", "inline", true);
		f.airdropError = true;
		expect((await f.driver.reconcile(f.durable, f.save)).status).toBe("finalized");
		expect(await f.driver.fundLocalnet!(f.durable, f.save)).toBe("pending");
		expect((await f.driver.reconcile(f.durable, f.save)).status).toBe("finalized");
		expect(f.vaultLamports).toBe(0n);
		const restarted = await createAccountWalletChain(f.config);
		expect(await restarted.fundLocalnet!(f.durable, f.save)).toBe("funded");
		expect(f.vaultLamports).toBe(1_000_000_000n);
		expect(f.airdrop).toHaveBeenCalledOnce();
	});
	it("funds sponsored wallets without asking the fee sponsor to transfer SOL", async () => {
		const f = await fixture(16, "es256", "inline", true);
		const { payer, ...config } = f.config;
		const signTransaction = vi.fn(async (wire: Uint8Array) => {
			const tx = VersionedTransaction.deserialize(wire);
			expect(
				tx.message.compiledInstructions.every(
					(ix) =>
						!tx.message.staticAccountKeys[ix.programIdIndex]!.equals(SystemProgram.programId) ||
						ix.data[0] !== 2,
				),
			).toBe(true);
			await tx.sign([payer]);
			return tx.serialize();
		});
		const driver = await createAccountWalletChain({
			...config,
			sponsor: { address: payer.publicKey.toBase58(), signTransaction },
		});
		expect((await driver.reconcile(f.durable, f.save)).status).toBe("finalized");
		expect(await driver.fundLocalnet!(f.durable, f.save)).toBe("funded");
		expect(f.vaultLamports).toBe(1_000_000_000n);
		expect(signTransaction).toHaveBeenCalledTimes(f.expectedCount);
	});
	it.each([false, true])("recovers an uncertain funding wire with landed=%s", async (landed) => {
		const f = await fixture(16, "es256", "inline", true);
		expect((await f.driver.reconcile(f.durable, f.save)).status).toBe("finalized");
		const save = async (state: AccountWalletChainState) => {
			await f.save(state);
			if (
				(state.localnetFundingTransactions ?? []).some(
					(tx) => tx.step === "fund-vault" && tx.status === "signed",
				)
			) {
				f.landed = landed;
				f.sendError = true;
			}
		};
		expect(await f.driver.fundLocalnet!(f.durable, save)).toBe("pending");
		expect((await f.driver.reconcile(f.durable, f.save)).status).toBe("finalized");
		const original = f.durable.localnetFundingTransactions!.at(-1)!;
		expect(original.step).toBe("fund-vault");
		f.landed = true;
		f.sendError = false;
		const restarted = await createAccountWalletChain(f.config);
		expect(await restarted.fundLocalnet!(f.durable, f.save)).toBe("funded");
		expect(f.vaultLamports).toBe(1_000_000_000n);
		expect(f.airdrop).toHaveBeenCalledOnce();
		expect(
			f.durable.localnetFundingTransactions!.filter((tx) => tx.step === "fund-vault"),
		).toHaveLength(1);
		expect(f.durable.localnetFundingTransactions!.at(-1)!.wireBase64).toBe(original.wireBase64);
	});
	it("recovers transfer finality after its durable write fails", async () => {
		const f = await fixture(16, "es256", "inline", true);
		expect((await f.driver.reconcile(f.durable, f.save)).status).toBe("finalized");
		await expect(
			f.driver.fundLocalnet!(f.durable, async (state) => {
				if (
					(state.localnetFundingTransactions ?? []).some(
						(tx) => tx.step === "fund-vault" && tx.status === "finalized",
					)
				)
					throw new Error("Database unavailable");
				await f.save(state);
			}),
		).rejects.toThrow("Database unavailable");
		expect(f.vaultLamports).toBe(1_000_000_000n);
		const sent = f.sent.length;
		const restarted = await createAccountWalletChain(f.config);
		expect(await restarted.fundLocalnet!(f.durable, f.save)).toBe("funded");
		expect(f.sent).toHaveLength(sent);
		expect(f.airdrop).toHaveBeenCalledOnce();
	});
	it("rejects automatic funding on a public network", async () => {
		const f = await fixture();
		await expect(createAccountWalletChain({ ...f.config, initialFunding: true })).rejects.toThrow(
			"offline Localnet",
		);
		expect(f.airdrop).not.toHaveBeenCalled();
	});
});
describe("durable native account wallet initialization", () => {
	it("retains a v1 initialization after cancellation following broadcast and settles its original signature", async () => {
		const f = await fixture(16, "es256", "inline");
		const send = f.send.getMockImplementation()!;
		f.send.mockImplementationOnce(async (...args) => {
			await send(...args);
			throw new DOMException("Request cancelled after broadcast", "AbortError");
		});
		expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
		const first = clone(f.durable.transactions[0]!);
		expect(first.status).toBe("signed");
		expect(VersionedTransaction.deserialize(Buffer.from(first.wireBase64, "base64")).version).toBe(
			1,
		);
		const restarted = await createAccountWalletChain(f.config);
		expect((await restarted.reconcile(f.durable, f.save)).status).toBe("finalized");
		expect(f.sent).toHaveLength(2);
		expect(f.durable.transactions[0]).toEqual({ ...first, status: "finalized", slot: "200" });
		expect(f.latest).toHaveBeenCalledTimes(2);
	});

	it("builds every inline transaction as v1 with signed resource fields", async () => {
		const f = await fixture();
		expect((await f.driver.reconcile(f.durable, f.save)).status).toBe("finalized");
		for (const wire of f.sent) {
			const tx = VersionedTransaction.deserialize(wire);
			expect(tx.version).toBe(1);
			if (tx.message.version !== 1) throw new Error("Expected v1");
			expect(tx.message.transactionConfig).toEqual({
				computeUnitLimit: 1_400_000,
				loadedAccountsDataSizeLimit: 67_108_864,
				priorityFeeLamports: 0n,
			});
			expect(wire.length).toBeLessThanOrEqual(4096);
			expect(
				tx.message.staticAccountKeys.some(
					(key) => key.toBase58() === "ComputeBudget111111111111111111111111111111",
				),
			).toBe(false);
		}
	});

	it("rejects a retained v0 initialization without changing its exact journal", async () => {
		const f = await fixture(16, "es256");
		f.landed = false;
		await f.driver.reconcile(f.durable, f.save);
		const legacy = clone(f.durable);
		const record = legacy.transactions[0]!;
		const original = VersionedTransaction.deserialize(Buffer.from(record.wireBase64, "base64"));
		const tx = new VersionedTransaction(
			TransactionMessage.decompile(original.message).compileToV0Message(),
		);
		await tx.sign([
			f.config.payer,
			await Keypair.fromSecretKey(Buffer.from(legacy.walletSecretBase64, "base64")),
		]);
		record.signature = base58(tx.signatures[0]!);
		record.wireBase64 = Buffer.from(tx.serialize()).toString("base64");
		const before = clone(legacy);
		vi.clearAllMocks();
		await expect(f.driver.reconcile(legacy, f.save)).rejects.toThrow(
			"proof transport binding mismatch",
		);
		expect(legacy).toEqual(before);
		for (const effect of [f.account, f.statuses, f.save, f.latest, f.send])
			expect(effect).not.toHaveBeenCalled();
	});

	it.each(["computeUnitLimit", "loadedAccountsDataSizeLimit", "priorityFeeLamports"] as const)(
		"rejects a re-signed retained v1 initialization with changed %s",
		async (field) => {
			const f = await fixture(16, "es256", "inline");
			f.landed = false;
			await f.driver.reconcile(f.durable, f.save);
			const changed = clone(f.durable);
			const record = changed.transactions[0]!;
			const tx = VersionedTransaction.deserialize(Buffer.from(record.wireBase64, "base64"));
			if (tx.message.version !== 1) throw new Error("Expected v1");
			if (field === "priorityFeeLamports") tx.message.transactionConfig![field] = 1n;
			else tx.message.transactionConfig![field] = 1;
			await tx.sign([
				f.config.payer,
				await Keypair.fromSecretKey(Buffer.from(changed.walletSecretBase64, "base64")),
			]);
			record.signature = base58(tx.signatures[0]!);
			record.wireBase64 = Buffer.from(tx.serialize()).toString("base64");
			await expect(f.driver.reconcile(changed, f.save)).rejects.toThrow("resources changed");
			expect(f.sent).toHaveLength(1);
			expect(f.latest).toHaveBeenCalledTimes(1);
		},
	);

	it("initializes the exact compressed native ES256 root with its explicit algorithm", async () => {
		const f = await fixture(16, "es256");
		expect(f.durable.algorithm).toBe("es256");
		expect(Buffer.from(f.durable.rawPublicKeyBase64, "base64")).toHaveLength(33);
		expect((await f.driver.reconcile(f.durable, f.save)).status).toBe("finalized");
		expect(f.durable.transactions.map((tx) => tx.step)).toEqual([
			"initialize",
			"activation:1:activate",
		]);
		expect(f.data[12]).toBe(1);
		expect(f.data.slice(384, 417)).toEqual(
			Uint8Array.from(Buffer.from(f.durable.rawPublicKeyBase64, "base64")),
		);
		expect(f.data.slice(417).some(Boolean)).toBe(false);
		expect(
			VersionedTransaction.deserialize(f.sent.at(-1)!).message.compiledInstructions.at(-1)!.data[0],
		).toBe(0x89);
		expect(await f.driver.getBalance(f.durable)).toBe(123n);
		expect(f.genesis).not.toHaveBeenCalled();
	});
	it("recovers an unknown ES256 initialization without replacing its wallet address or signed wire", async () => {
		const f = await fixture(16, "es256");
		f.landed = false;
		await f.driver.reconcile(f.durable, f.save);
		const address = f.durable.walletAddress;
		const first = f.durable.transactions[0]!.wireBase64;
		f.landed = true;
		const restarted = await createAccountWalletChain(f.config);
		expect((await restarted.reconcile(f.durable, f.save)).status).toBe("finalized");
		expect(Buffer.from(f.sent[1]!).toString("base64")).toBe(first);
		expect(f.durable.walletAddress).toBe(address);
		expect(f.durable.algorithm).toBe("es256");
	});
	it.each(["root", "algorithm", "padding", "domain", "rp", "origins"])(
		"rejects finalized ES256 %s mismatch",
		async (kind) => {
			const f = await fixture(16, "es256");
			await f.driver.reconcile(f.durable, f.save);
			if (kind === "root") f.data[384] = f.data[384]! ^ 1;
			if (kind === "algorithm") f.data[12] = 0;
			if (kind === "padding") f.data[417] = 1;
			if (kind === "domain") f.data[24] = 8;
			if (kind === "rp") f.data[56] = 8;
			if (kind === "origins") f.data[98] = "x".charCodeAt(0);
			await expect(f.driver.reconcile(f.durable, f.save)).rejects.toThrow();
			expect(f.sent).toHaveLength(f.expectedCount);
		},
	);
	it("does not reinterpret an ES256 record as an implicit legacy root", async () => {
		const f = await fixture(16, "es256");
		await f.driver.reconcile(f.durable, f.save);
		delete f.durable.algorithm;
		await expect(f.driver.reconcile(f.durable, f.save)).rejects.toThrow("base64 data or length");
		expect(f.sent).toHaveLength(f.expectedCount);
	});
	it("rejects a root whose encoding belongs to another algorithm before saving", async () => {
		const f = await fixture();
		await expect(
			f.driver.prepare({
				algorithm: "es256",
				rawPublicKeyBase64: f.durable.rawPublicKeyBase64,
				rpId: f.durable.rpId,
				origins: f.durable.origins,
			}),
		).rejects.toThrow("base64 data or length");
		expect(f.save).not.toHaveBeenCalled();
		expect(f.sent).toHaveLength(0);
	});
	it.each(["prefix", "point"])(
		"rejects an invalid ES256 compressed %s before saving",
		async (kind) => {
			const f = await fixture(16, "es256");
			const raw = Buffer.from(f.durable.rawPublicKeyBase64, "base64");
			if (kind === "prefix") raw[0] = 4;
			else raw.fill(255, 1);
			await expect(
				f.driver.prepare({
					algorithm: "es256",
					rawPublicKeyBase64: raw.toString("base64"),
					rpId: f.durable.rpId,
					origins: f.durable.origins,
				}),
			).rejects.toThrow("Invalid ES256 root key");
			expect(f.save).not.toHaveBeenCalled();
			expect(f.sent).toHaveLength(0);
		},
	);
	it("keeps legacy records without an algorithm bound to ML-DSA", async () => {
		const f = await fixture();
		expect(f.durable.algorithm).toBe("ml-dsa-44");
		delete f.durable.algorithm;
		expect((await f.driver.reconcile(f.durable, f.save)).status).toBe("finalized");
	});
	it("rejects an unsupported root algorithm before preparing initialization", async () => {
		const f = await fixture();
		await expect(
			f.driver.prepare({
				algorithm: "rsa" as never,
				rawPublicKeyBase64: f.durable.rawPublicKeyBase64,
				rpId: f.durable.rpId,
				origins: f.durable.origins,
			}),
		).rejects.toThrow("Unsupported wallet root algorithm");
		expect(f.sent).toHaveLength(0);
	});
	it("journals every exact signed wire before broadcast and confirms the exact finalized immutable wallet", async () => {
		const f = await fixture();
		const original = clone(f.durable);
		const result = await f.driver.reconcile(original, f.save);
		expect(result.status).toBe("finalized");
		expect(f.durable.walletAddress).toBe(original.walletAddress);
		expect(original.transactions).toEqual([]);
		expect(f.durable.transactions.map((tx) => tx.step)).toEqual([
			"initialize",
			"activation:1:activate",
		]);
		expect(f.durable.transactions.every((tx) => tx.status === "finalized")).toBe(true);
		expect(await f.driver.getBalance(f.durable)).toBe(123n);
		expect(f.genesis).not.toHaveBeenCalled();
		expect(f.account).toHaveBeenCalledWith(new PublicKey(f.durable.walletAddress), {
			commitment: "finalized",
			minContextSlot: 200n,
		});
	});
	it("does not broadcast or mutate caller state when durable persistence fails", async () => {
		const f = await fixture();
		await expect(
			f.driver.reconcile(f.durable, async () => {
				throw new Error("DB unavailable");
			}),
		).rejects.toThrow("DB unavailable");
		expect(f.send).not.toHaveBeenCalled();
		expect(f.durable.transactions).toEqual([]);
	});
	it("reconciles a crash after broadcast before any finality save without creating another account", async () => {
		const f = await fixture();
		f.sendError = true;
		expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
		const initial = clone(f.durable);
		expect(initial.transactions[0]!.status).toBe("signed");
		f.sendError = false;
		const restarted = await createAccountWalletChain(f.config);
		expect((await restarted.reconcile(initial, f.save)).status).toBe("finalized");
		expect(f.sent).toHaveLength(f.expectedCount);
		expect(f.durable.walletAddress).toBe(initial.walletAddress);
		expect(f.durable.proofTransport).toBe("inline");
	});
	it("retains and rebroadcasts identical unknown wire across restart until finalized expiry proves replacement safe", async () => {
		const f = await fixture();
		f.landed = false;
		expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
		const first = clone(f.durable.transactions[0]!);
		const restarted = await createAccountWalletChain(f.config);
		expect(await restarted.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
		expect(f.latest).toHaveBeenCalledTimes(1);
		expect(f.sent[1]).toEqual(f.sent[0]);
		f.height = 101n;
		f.landed = true;
		expect((await restarted.reconcile(f.durable, f.save)).status).toBe("finalized");
		expect(f.durable.transactions[0]).toEqual({ ...first, status: "expired" });
		expect(f.durable.transactions[1]!.signature).not.toBe(first.signature);
		expect(f.statuses).toHaveBeenCalledWith([first.signature], { searchTransactionHistory: true });
	});
	it("does not replace a transaction seen in confirmed history even after blockheight expiry", async () => {
		const f = await fixture();
		f.finality = "confirmed";
		await f.driver.reconcile(f.durable, f.save);
		f.height = 101n;
		expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
		expect(f.latest).toHaveBeenCalledTimes(1);
		expect(f.sent[1]).toEqual(f.sent[0]);
	});
	it("rechecks history after finalized expiry to avoid replacing a transaction that landed during lookup", async () => {
		const f = await fixture();
		f.activationLanded = false;
		await f.driver.reconcile(f.durable, f.save);
		const original = clone(f.durable.transactions.at(-1)!);
		expect(original.step).toBe("activation:1:activate");
		f.height = 101n;
		const readHistory = f.statuses.getMockImplementation()!;
		f.statuses
			.mockResolvedValueOnce({ context: { slot: 200n }, value: [null] } as never)
			.mockImplementationOnce(async (...args) => {
				// The already broadcast activation lands during the expiry-history recheck.
				f.data[13] = 1;
				new DataView(f.data.buffer).setBigUint64(16, 1n, true);
				f.history.set(original.signature, {
					slot: 200n,
					err: null,
					confirmationStatus: "finalized",
				});
				return readHistory(...args);
			});
		expect((await f.driver.reconcile(f.durable, f.save)).status).toBe("finalized");
		expect(f.durable.transactions.filter((tx) => tx.step === original.step)).toHaveLength(1);
		expect(f.durable.transactions.at(-1)).toEqual({
			...original,
			status: "finalized",
			slot: "200",
		});
		expect(f.sent).toHaveLength(2);
		expect(f.latest).toHaveBeenCalledTimes(2);
	});

	it("reconciles a crash after chain finality before saving the receipt without broadcasting again", async () => {
		const f = await fixture();
		await f.driver.reconcile(f.durable, f.save);
		const restarted = await createAccountWalletChain(f.config);
		expect((await restarted.reconcile(clone(f.durable), f.save)).status).toBe("finalized");
		expect(f.sent).toHaveLength(f.expectedCount);
	});
	it("recovers when finalized broadcast succeeds but its durable finality update fails", async () => {
		const f = await fixture();
		await expect(
			f.driver.reconcile(f.durable, async (state) => {
				if (state.transactions.some((tx) => tx.status === "finalized"))
					throw new Error("DB commit failed");
				await f.save(state);
			}),
		).rejects.toThrow("DB commit failed");
		expect(f.durable.transactions[0]!.status).toBe("signed");
		const restarted = await createAccountWalletChain(f.config);
		expect((await restarted.reconcile(f.durable, f.save)).status).toBe("finalized");
		expect(f.sent).toHaveLength(f.expectedCount);
	});
	it("requires successful finalized initialization history even with matching wallet state", async () => {
		const f = await fixture();
		await f.driver.reconcile(f.durable, f.save);
		const initialization = f.durable.transactions.find((tx) => tx.step === "initialize")!;
		f.history.set(initialization.signature, {
			slot: 200n,
			err: null,
			confirmationStatus: "confirmed",
		});
		expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
		f.history.set(initialization.signature, {
			slot: 200n,
			err: { InstructionError: [0, "failed"] },
			confirmationStatus: "finalized",
		});
		expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
		expect(f.sent).toHaveLength(f.expectedCount);
	});
	it("retains a signed record and returns pending when history lookup times out", async () => {
		const f = await fixture();
		f.landed = false;
		await f.driver.reconcile(f.durable, f.save);
		const before = clone(f.durable);
		f.statuses.mockRejectedValueOnce(new DOMException("RPC timed out", "TimeoutError"));
		expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
		expect(f.durable).toEqual(before);
		expect(f.sent).toHaveLength(1);
	});
	it("replaces a definitively failed finalized transaction while retaining its original journal", async () => {
		const f = await fixture(1);
		f.txError = { InstructionError: [0, "failed"] };
		await f.driver.reconcile(f.durable, f.save);
		const failed = clone(f.durable.transactions[0]!);
		expect(failed.status).toBe("failed");
		f.txError = null;
		await f.driver.reconcile(f.durable, f.save);
		expect(f.durable.transactions).toHaveLength(2);
		expect(f.durable.transactions[0]).toEqual(failed);
		expect(f.durable.transactions[1]!.signature).not.toBe(failed.signature);
	});
	it("rejects sponsor message substitution before persistence or broadcast", async () => {
		const f = await fixture();
		const { payer, ...config } = f.config;
		const driver = await createAccountWalletChain({
			...config,
			sponsor: {
				address: payer.publicKey.toBase58(),
				async signTransaction(wire) {
					const tx = VersionedTransaction.deserialize(wire);
					tx.message.recentBlockhash = new PublicKey(
						new Uint8Array(32).fill(9),
					).toBase58() as unknown as unknown as typeof tx.message.recentBlockhash;
					await tx.sign([payer]);
					return tx.serialize();
				},
			},
		});
		await expect(driver.reconcile(f.durable, f.save)).rejects.toThrow("Sponsor changed");
		expect(f.save).not.toHaveBeenCalled();
		expect(f.sent).toHaveLength(0);
	});
	it.each(["root", "domain", "rp", "origins", "bump"])(
		"rejects finalized %s mismatch before issuing a receipt",
		async (kind) => {
			const f = await fixture();
			await f.driver.reconcile(f.durable, f.save);
			if (kind === "root") f.data[20927] = f.data[20927]! ^ 1;
			if (kind === "domain") f.data[24] = 8;
			if (kind === "rp") f.data[56] = 8;
			if (kind === "origins") f.data[98] = "x".charCodeAt(0);
			if (kind === "bump") f.data[9] = f.data[9]! ^ 1;
			await expect(f.driver.reconcile(f.durable, f.save)).rejects.toThrow(
				/root or policy mismatch/,
			);
			expect(f.sent).toHaveLength(f.expectedCount);
		},
	);
	it("rejects a nonexecutable program before any broadcast", async () => {
		const f = await fixture();
		f.account.mockResolvedValueOnce({
			owner: LOADER,
			executable: false,
			data: new Uint8Array(),
			lamports: 1n,
		} as never);
		await expect(f.driver.reconcile(f.durable, f.save)).rejects.toThrow("must be executable");
		expect(f.sent).toHaveLength(0);
	});
	it.each(["ml-dsa-44", "es256"] as const)(
		"requires retained native activation bytes before any %s transaction",
		async (algorithm) => {
			const f = await fixture(16, algorithm);
			delete f.durable.activation!.assertion;
			expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "approval_required" });
			expect(f.sent).toHaveLength(0);
		},
	);
	it("never treats initialized policy alone as a ready wallet", async () => {
		const f = await fixture(1);
		expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
		expect(f.data[13]).toBe(0);
		await expect(f.driver.getBalance(f.durable)).rejects.toThrow("no native activation proof");
		delete f.durable.activation!.assertion;
		expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "approval_required" });
	});
	it("renews an expired partial initialization at the same wallet with a unique same-second ceremony", async () => {
		const f = await fixture(1);
		await f.driver.reconcile(f.durable, f.save);
		const previous = clone(f.durable);
		f.now = BigInt(previous.activation!.expiry) + 1n;
		expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "approval_required" });
		expect(f.sent).toHaveLength(1);
		const renewed = await f.driver.prepareApproval(f.durable, f.save);
		expect(renewed.walletAddress).toBe(previous.walletAddress);
		expect(renewed.transactions).toEqual(previous.transactions);
		expect(renewed.activation!.generation).toBe(2);
		expect(renewed.activation!.nonce).toBe("0");
		expect(renewed.activation!.assertion).toBeUndefined();
		expect(renewed.activation!.ceremonyContextBase64).not.toBe(
			previous.activation!.ceremonyContextBase64,
		);
		const again = await f.driver.prepareApproval(renewed, f.save);
		expect(again.activation!.expiry).toBe(renewed.activation!.expiry);
		expect(again.activation!.ceremonyContextBase64).not.toBe(
			renewed.activation!.ceremonyContextBase64,
		);
		expect(again.activation!.challenge).not.toBe(renewed.activation!.challenge);
		f.durable = f.approve(again);
		const restart = await createAccountWalletChain({ ...f.config, maxRounds: 16 });
		expect((await restart.reconcile(f.durable, f.save)).status).toBe("finalized");
		expect(f.durable.transactions.filter((tx) => tx.step === "initialize")).toHaveLength(1);
	});
	it("renews expired ES256 setup after recovering initialization finality missing from its journal", async () => {
		const f = await fixture(16, "es256");
		await expect(
			f.driver.reconcile(f.durable, async (state) => {
				if (state.transactions.some((tx) => tx.step === "initialize" && tx.status === "finalized"))
					throw new Error("initialization finality commit lost");
				await f.save(state);
			}),
		).rejects.toThrow("initialization finality commit lost");
		const original = clone(f.durable);
		expect(original.transactions.at(-1)).toMatchObject({
			step: "initialize",
			status: "signed",
		});
		expect(f.data[13]).toBe(0);
		f.now = BigInt(original.activation!.expiry) + 1n;
		const sent = f.sent.length;
		const restarted = await createAccountWalletChain(f.config);
		expect(await restarted.reconcile(f.durable, f.save)).toEqual({ status: "approval_required" });
		expect(f.durable.transactions.at(-1)!.status).toBe("finalized");
		expect(f.sent).toHaveLength(sent);
		await expect(restarted.getBalance(f.durable)).rejects.toThrow("no native activation proof");
		const renewed = await restarted.prepareApproval(f.durable, f.save);
		expect(renewed.walletAddress).toBe(original.walletAddress);
		expect(renewed.rawPublicKeyBase64).toBe(original.rawPublicKeyBase64);
		expect(renewed.transactions).toEqual(f.durable.transactions);
		expect(renewed.activation!.generation).toBe(2);
		expect(renewed.activation!.assertion).toBeUndefined();
		f.durable = f.approve(renewed);
		expect((await restarted.reconcile(f.durable, f.save)).status).toBe("finalized");
		expect(f.durable.transactions.filter((tx) => tx.step === "initialize")).toHaveLength(1);
		expect(f.durable.transactions.some((tx) => tx.step === "activation:1:activate")).toBe(false);
	});
	it("blocks renewal while an activation outcome is unknown and rebroadcasts its exact original wire", async () => {
		const f = await fixture();
		f.activationLanded = false;
		expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
		const before = clone(f.durable);
		const last = before.transactions.at(-1)!;
		expect(last.step).toBe("activation:1:activate");
		f.now = BigInt(before.activation!.expiry) + 1n;
		await expect(f.driver.prepareApproval(f.durable, f.save)).rejects.toMatchObject({
			code: "wallet_activation_pending",
		});
		expect(f.durable).toEqual(before);
		expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
		expect(Buffer.from(f.sent.at(-1)!).toString("base64")).toBe(last.wireBase64);
		f.height = 101n;
		const renewed = await f.driver.prepareApproval(f.durable, f.save);
		expect(renewed.transactions.at(-1)!.status).toBe("expired");
		expect(renewed.activation!.generation).toBe(2);
		expect(renewed.walletAddress).toBe(before.walletAddress);
	});
	it("recovers activation finality before its durable commit without broadcasting again", async () => {
		const f = await fixture();
		await expect(
			f.driver.reconcile(f.durable, async (state) => {
				if (
					state.transactions.some(
						(tx) => tx.step.endsWith(":activate") && tx.status === "finalized",
					)
				)
					throw new Error("activation commit lost");
				await f.save(state);
			}),
		).rejects.toThrow("activation commit lost");
		expect(f.durable.transactions.at(-1)!.status).toBe("signed");
		expect(f.data[13]).toBe(1);
		const before = f.sent.length;
		const restart = await createAccountWalletChain(f.config);
		const result = await restart.reconcile(f.durable, f.save);
		expect(result.status).toBe("finalized");
		if (result.status === "finalized")
			expect(result.receipt.signature).toBe(f.durable.transactions.at(-1)!.signature);
		expect(f.sent).toHaveLength(before);
	});
	it("requires the activation flag and durable successful activation history independently", async () => {
		const f = await fixture();
		await f.driver.reconcile(f.durable, f.save);
		const proof = f.durable.transactions.at(-1)!;
		f.history.set(proof.signature, { slot: 200n, err: null, confirmationStatus: "confirmed" });
		expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
		f.history.set(proof.signature, {
			slot: 200n,
			err: { InstructionError: [0, "failed"] },
			confirmationStatus: "finalized",
		});
		expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
		f.durable.transactions = f.durable.transactions.filter((tx) => !tx.step.endsWith(":activate"));
		await expect(f.driver.reconcile(f.durable, f.save)).rejects.toThrow(
			"no durable native activation receipt",
		);
	});
	it("renews unactivated state at its actual current nonce", async () => {
		const f = await fixture(1);
		await f.driver.reconcile(f.durable, f.save);
		new DataView(f.data.buffer).setBigUint64(16, 8n, true);
		delete f.durable.activation;
		const renewed = await f.driver.prepareApproval(f.durable, f.save);
		expect(renewed.activation!.nonce).toBe("8");
		f.durable = f.approve(renewed);
		const restart = await createAccountWalletChain({ ...f.config, maxRounds: 16 });
		expect((await restart.reconcile(f.durable, f.save)).status).toBe("finalized");
		expect(new DataView(f.data.buffer).getBigUint64(16, true)).toBe(9n);
	});
	it("binds the caller ceremony context and rejects mutation before signing a transaction", async () => {
		const f = await fixture();
		const context = Buffer.alloc(32, 42).toString("base64");
		const renewed = await f.driver.prepareApproval(f.durable, f.save, {
			ceremonyContextBase64: context,
		});
		expect(renewed.activation!.ceremonyContextBase64).toBe(context);
		f.durable = f.approve(renewed);
		f.durable.activation!.ceremonyContextBase64 = Buffer.alloc(32, 43).toString("base64");
		await expect(f.driver.reconcile(f.durable, f.save)).rejects.toThrow("challenge changed");
		expect(f.sent).toHaveLength(0);
		await expect(
			f.driver.prepareApproval(f.durable, f.save, {
				ceremonyContextBase64: Buffer.alloc(32).toString("base64"),
			}),
		).rejects.toThrow();
	});

	it("rejects a legacy single-origin wallet when renewing approval", async () => {
		const f = await fixture(1);
		await f.driver.reconcile(f.durable, f.save);
		f.data[11] = 0;
		delete f.durable.activation;
		const before = clone(f.durable);
		vi.clearAllMocks();
		await expect(f.driver.prepareApproval(f.durable, f.save)).rejects.toThrow(
			/origin|policy|wallet state header/,
		);
		expect(f.durable).toEqual(before);
		expect(f.save).not.toHaveBeenCalled();
		expect(f.latest).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});

	it("does not change an approval or broadcast while its renewed state cannot be committed", async () => {
		const f = await fixture();
		const before = clone(f.durable);
		await expect(
			f.driver.prepareApproval(f.durable, async () => {
				throw new Error("renewal save failed");
			}),
		).rejects.toThrow("renewal save failed");
		expect(f.durable).toEqual(before);
		expect(f.sent).toHaveLength(0);
	});
	it.each(["origin", "rp", "challenge"])(
		"rejects a native activation %s mismatch before broadcast",
		async (kind) => {
			const f = await fixture();
			const assertion = f.durable.activation!.assertion!;
			if (kind === "rp") assertion.authenticatorDataBase64 = Buffer.alloc(37, 1).toString("base64");
			else {
				const client = JSON.parse(Buffer.from(assertion.clientDataJSONBase64, "base64").toString());
				if (kind === "origin") client.origin = "https://other.vegakey.localhost";
				else client.challenge = "another-challenge";
				assertion.clientDataJSONBase64 = Buffer.from(JSON.stringify(client)).toString("base64");
			}
			await expect(f.driver.reconcile(f.durable, f.save)).rejects.toThrow();
			expect(f.sent).toHaveLength(0);
		},
	);
	it("bounds each invocation and retains a pending durable record", async () => {
		const f = await fixture(1);
		expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
		expect(f.sent).toHaveLength(1);
		expect(f.durable.transactions[0]!.status).toBe("finalized");
	});
});

describe.each(["ml-dsa-44", "es256"] as const)(
	"inline %s account wallet activation",
	(algorithm) => {
		it("uses two exact v1 wires with message budgets and no proof accounts or uploads", async () => {
			const f = await fixture(16, algorithm, "inline");
			expect(f.durable.proofTransport).toBe("inline");
			expect(f.durable).not.toHaveProperty("payloadAddress");
			expect(f.durable).not.toHaveProperty("payloadSecretBase64");
			expect(f.durable.activation).not.toHaveProperty("payloadAddress");
			expect(f.durable.activation).not.toHaveProperty("payloadSecretBase64");
			expect((await f.driver.reconcile(f.durable, f.save)).status).toBe("finalized");
			expect(f.durable.transactions.map((tx) => tx.step)).toEqual([
				"initialize",
				"activation:1:activate",
			]);
			expect(f.sent).toHaveLength(2);
			const [initialization, activation] = f.sent.map((wire) =>
				VersionedTransaction.deserialize(wire),
			);
			for (const tx of [initialization!, activation!]) {
				expect(tx.version).toBe(1);
				expect(tx.serialize().length).toBeLessThanOrEqual(4096);
				if (tx.message.version !== 1) throw new Error("Expected v1 message");
				expect(tx.message.transactionConfig).toMatchObject({
					computeUnitLimit: 1_400_000,
					loadedAccountsDataSizeLimit: 64 * 1024 * 1024,
					priorityFeeLamports: 0n,
				});
				expect(
					tx.message.staticAccountKeys.some(
						(key) => key.toBase58() === "ComputeBudget111111111111111111111111111111",
					),
				).toBe(false);
			}
			expect(initialization!.message.compiledInstructions).toHaveLength(2);
			const init = initialization!.message.compiledInstructions[1]!;
			expect(init.data[0]).toBe(0x80 | (algorithm === "es256" ? 8 : 7));
			expect(init.data.length).toBeGreaterThan(algorithm === "es256" ? 33 : 1312);
			expect(init.accountKeyIndexes).toHaveLength(1);
			const walletIndex = init.accountKeyIndexes[0]!;
			expect(initialization!.message.staticAccountKeys[walletIndex]!.toBase58()).toBe(
				f.durable.walletAddress,
			);
			expect(initialization!.message.isAccountSigner(walletIndex)).toBe(true);
			expect(initialization!.message.isAccountWritable(walletIndex)).toBe(true);
			const activate = activation!.message.compiledInstructions.at(-1)!;
			expect(activate.data[0]).toBe(0x89);
			expect(activation!.message.compiledInstructions).toHaveLength(algorithm === "es256" ? 2 : 1);
			expect(activate.accountKeyIndexes).toHaveLength(algorithm === "es256" ? 2 : 1);
			if (algorithm === "es256") {
				const sysvar = activation!.message.staticAccountKeys[activate.accountKeyIndexes.at(-1)!]!;
				expect(sysvar.toBase58()).toBe("Sysvar1nstructions1111111111111111111111111");
			}
			expect(f.account).toHaveBeenCalledWith(new PublicKey(f.durable.walletAddress), {
				commitment: "finalized",
				minContextSlot: 200n,
			});
			const restart = await createAccountWalletChain(f.config);
			expect((await restart.reconcile(f.durable, f.save)).status).toBe("finalized");
			expect(f.sent).toHaveLength(2);
		});

		it("resumes a finalized initialization with one activation transaction after fresh approval", async () => {
			const f = await fixture(1, algorithm, "inline");
			expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
			expect(f.durable.transactions).toHaveLength(1);
			expect(f.data[13]).toBe(0);
			f.now = BigInt(f.durable.activation!.expiry) + 1n;
			expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "approval_required" });
			const renewed = await f.driver.prepareApproval(f.durable, f.save);
			expect(renewed.activation!.generation).toBe(2);
			expect(renewed.activation).not.toHaveProperty("payloadSecretBase64");
			f.durable = f.approve(renewed);
			const restart = await createAccountWalletChain({ ...f.config, maxRounds: 16 });
			expect((await restart.reconcile(f.durable, f.save)).status).toBe("finalized");
			expect(f.durable.transactions.map((tx) => tx.step)).toEqual([
				"initialize",
				"activation:2:activate",
			]);
			expect(f.sent).toHaveLength(2);
		});

		it("replays the original pending v1 wire after restart and replaces it only after finalized expiry", async () => {
			const f = await fixture(16, algorithm, "inline");
			f.landed = false;
			expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
			const first = clone(f.durable.transactions[0]!);
			const restart = await createAccountWalletChain(f.config);
			expect(await restart.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
			expect(f.sent[1]).toEqual(f.sent[0]);
			expect(f.latest).toHaveBeenCalledTimes(1);
			f.height = 101n;
			f.landed = true;
			expect((await restart.reconcile(f.durable, f.save)).status).toBe("finalized");
			expect(f.durable.transactions[0]).toEqual({ ...first, status: "expired" });
			expect(f.durable.transactions[1]!.signature).not.toBe(first.signature);
			expect(f.sent).toHaveLength(4);
		});

		it("blocks renewal while activation is unknown and recovers finality without signing another wire", async () => {
			const f = await fixture(16, algorithm, "inline");
			f.activationLanded = false;
			await f.driver.reconcile(f.durable, f.save);
			const pending = clone(f.durable.transactions.at(-1)!);
			expect(pending.step).toBe("activation:1:activate");
			f.now = BigInt(f.durable.activation!.expiry) + 1n;
			await expect(f.driver.prepareApproval(f.durable, f.save)).rejects.toMatchObject({
				code: "wallet_activation_pending",
			});
			const restart = await createAccountWalletChain(f.config);
			expect(await restart.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
			expect(Buffer.from(f.sent.at(-1)!).toString("base64")).toBe(pending.wireBase64);
			f.height = 101n;
			const renewed = await restart.prepareApproval(f.durable, f.save);
			expect(renewed.transactions.at(-1)!.status).toBe("expired");
			expect(renewed.activation!.generation).toBe(2);
			expect(f.latest).toHaveBeenCalledTimes(2);
		});

		it("keeps a signed v1 wire when the live ownership save blocks broadcast", async () => {
			const f = await fixture(16, algorithm, "inline");
			let saves = 0;
			await expect(
				f.driver.reconcile(f.durable, async (state) => {
					if (++saves === 2) throw new Error("Session owner changed");
					await f.save(state);
				}),
			).rejects.toThrow("Session owner changed");
			expect(f.sent).toHaveLength(0);
			expect(f.durable.transactions[0]!.status).toBe("signed");
			const wire = f.durable.transactions[0]!.wireBase64;
			const restart = await createAccountWalletChain(f.config);
			expect((await restart.reconcile(f.durable, f.save)).status).toBe("finalized");
			expect(Buffer.from(f.sent[0]!).toString("base64")).toBe(wire);
		});

		it("recovers activation finality after its journal commit fails without rebroadcast", async () => {
			const f = await fixture(16, algorithm, "inline");
			await expect(
				f.driver.reconcile(f.durable, async (state) => {
					if (
						state.transactions.some(
							(tx) => tx.step.endsWith(":activate") && tx.status === "finalized",
						)
					)
						throw new Error("Activation receipt save failed");
					await f.save(state);
				}),
			).rejects.toThrow("Activation receipt save failed");
			expect(f.durable.transactions.at(-1)!.status).toBe("signed");
			const restart = await createAccountWalletChain(f.config);
			expect((await restart.reconcile(f.durable, f.save)).status).toBe("finalized");
			expect(f.sent).toHaveLength(2);
		});

		it("sponsors the exact v1 inline message and preserves initialization signatures", async () => {
			const f = await fixture(16, algorithm, "inline");
			const { payer, ...config } = f.config;
			const requests: Uint8Array[] = [];
			const signTransaction = vi.fn(async (wire: Uint8Array) => {
				requests.push(wire.slice());
				const tx = VersionedTransaction.deserialize(wire);
				expect(tx.version).toBe(1);
				await tx.sign([payer]);
				return tx.serialize();
			});
			const sponsored = await createAccountWalletChain({
				...config,
				sponsor: {
					address: payer.publicKey.toBase58(),
					signTransaction,
				},
			});
			expect((await sponsored.reconcile(f.durable, f.save)).status).toBe("finalized");
			expect(signTransaction).toHaveBeenCalledTimes(2);
			for (let index = 0; index < requests.length; index++) {
				const before = VersionedTransaction.deserialize(requests[index]!);
				const after = VersionedTransaction.deserialize(f.sent[index]!);
				expect(after.message.serialize()).toEqual(before.message.serialize());
				for (let signature = 1; signature < before.signatures.length; signature++)
					expect(after.signatures[signature]).toEqual(before.signatures[signature]);
			}
		});

		it("requires independent finalized initialization and activation receipts", async () => {
			const f = await fixture(16, algorithm, "inline");
			await f.driver.reconcile(f.durable, f.save);
			for (const record of f.durable.transactions) {
				f.history.set(record.signature, { slot: 200n, err: null, confirmationStatus: "confirmed" });
				expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
				f.history.set(record.signature, {
					slot: 200n,
					err: { InstructionError: [0, "failed"] },
					confirmationStatus: "finalized",
				});
				expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "pending" });
				f.history.set(record.signature, { slot: 200n, err: null, confirmationStatus: "finalized" });
			}
			f.durable.activation!.nonce = "1";
			await expect(f.driver.reconcile(f.durable, f.save)).rejects.toThrow(
				"Activation challenge changed",
			);
			expect(f.sent).toHaveLength(2);
		});

		it("checks the current nonce and approved ceremony context before signing", async () => {
			const f = await fixture(1, algorithm, "inline");
			await f.driver.reconcile(f.durable, f.save);
			new DataView(f.data.buffer).setBigUint64(16, 8n, true);
			expect(await f.driver.reconcile(f.durable, f.save)).toEqual({ status: "approval_required" });
			const renewed = await f.driver.prepareApproval(f.durable, f.save);
			expect(renewed.activation!.nonce).toBe("8");
			f.durable = f.approve(renewed);
			f.durable.activation!.ceremonyContextBase64 = Buffer.alloc(32, 43).toString("base64");
			await expect(f.driver.reconcile(f.durable, f.save)).rejects.toThrow("challenge changed");
			expect(f.sent).toHaveLength(1);
		});

		it("rejects a retained v1 wire whose instruction uses the legacy tag", async () => {
			const f = await fixture(16, algorithm, "inline");
			f.landed = false;
			await f.driver.reconcile(f.durable, f.save);
			const changed = clone(f.durable);
			const record = changed.transactions[0]!;
			const tx = VersionedTransaction.deserialize(Buffer.from(record.wireBase64, "base64"));
			const proof = tx.message.compiledInstructions.at(-1)!;
			proof.data[0] = proof.data[0]! & 0x7f;
			const wallet = await Keypair.fromSecretKey(Buffer.from(changed.walletSecretBase64, "base64"));
			await tx.sign([f.config.payer, wallet]);
			record.signature = base58(tx.signatures[0]!);
			record.wireBase64 = Buffer.from(tx.serialize()).toString("base64");
			await expect(f.driver.reconcile(changed, f.save)).rejects.toThrow(
				"Invalid inline wallet journal wire",
			);
			expect(f.sent).toHaveLength(1);
		});
	},
);
