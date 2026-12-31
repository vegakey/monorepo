import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { test } from "node:test";
import {
	Keypair,
	PublicKey,
	SYSVAR_CLOCK_PUBKEY,
	SystemProgram,
	TransactionMessage,
	VersionedTransaction,
} from "@solana/web3.js";
import {
	PasskeyWalletAlgorithm,
	decodePasskeyWalletPermissionPolicy,
	derivePasskeyWalletPermissionAddresses,
	encodePasskeyWalletPermissionPolicy,
	getPasskeyWalletAlgorithmAdapter,
	getPasskeyWalletVaultSeeds,
	hashPasskeyWalletPermissionPolicy,
	permissions,
	sol,
} from "@vegakey/sdk/passkey-wallet";
import { createSolanaCrank, type CrankRpc, type PreparedClosure } from "../src/solana.ts";

const address = (byte: number) => new PublicKey(new Uint8Array(32).fill(byte));
const program = address(7);
const payer = await Keypair.fromSeed(new Uint8Array(32).fill(8));
const account = (data: Uint8Array, owner = program) => ({
	data,
	owner,
	executable: false,
	lamports: 1_000_000n,
	rentEpoch: 0n,
	space: BigInt(data.length),
});
const clock = (timestamp: bigint) => {
	const data = new Uint8Array(40);
	new DataView(data.buffer).setBigInt64(32, timestamp, true);
	return account(data, SYSVAR_CLOCK_PUBKEY);
};

async function fixture(expiry = 1000n, seed = 10, native = true) {
	const wallet = address(seed);
	const signer = address(seed + 1);
	const derived = await derivePasskeyWalletPermissionAddresses({
		programAddress: program.toBytes(),
		walletAddress: wallet.toBytes(),
		signerAddress: signer.toBytes(),
	});
	const policy = new PublicKey(derived.policyAddress);
	const [vault, bump] = await PublicKey.findProgramAddress(
		[...getPasskeyWalletVaultSeeds(wallet.toBytes())],
		program,
	);
	const size = getPasskeyWalletAlgorithmAdapter(PasskeyWalletAlgorithm.Es256).accountSize;
	const parent = new Uint8Array(size);
	parent.set(Buffer.from("VGWAL001"));
	parent[9] = bump;
	parent[11] = 1;
	parent[12] = 1;
	parent.fill(20, 24, 56);
	parent.fill(21, 56, 88);
	const origin = Buffer.from("https://wallet.example");
	new DataView(parent.buffer).setUint16(88, origin.length, true);
	parent.set(origin, 90);
	parent[384] = 2;
	parent.fill(12, 385, 417);
	const record = new Uint8Array(native ? 416 : size);
	record.set(parent.subarray(0, 288));
	record.set(Buffer.from("VGSIG001"));
	record[10] = 2; // Revoked records remain valid cleanup targets.
	record[12] = native ? 4 : 1;
	record.set(wallet.toBytes(), 288);
	record.set(policy.toBytes(), 320);
	if (native) record.fill(31, 384, 416);
	else record.set(parent.subarray(384), 384);
	const currentPolicy = permissions.transfers({
		nativeSol: { total: sol("1") },
		validUntil: expiry,
		maxTransactions: 10,
	});
	const encoded = encodePasskeyWalletPermissionPolicy(currentPolicy);
	const data = new Uint8Array(1536);
	data.set(Buffer.from("VGGRT001"));
	data[8] = 1;
	data[9] = 2;
	data[10] = derived.policyBump;
	data[11] = native ? 4 : 1;
	data[14] = 1;
	data.set(wallet.toBytes(), 16);
	data.set(signer.toBytes(), 56);
	new DataView(data.buffer).setUint16(12, encoded.length, true);
	new DataView(data.buffer).setBigInt64(96, expiry, true);
	data.set(await hashPasskeyWalletPermissionPolicy(encoded), 200);
	data.set(encoded, 256);
	return {
		wallet,
		signer,
		policy,
		vault,
		parent,
		record,
		data,
		candidate: {
			walletAddress: wallet.toBase58(),
			signerAddress: signer.toBase58(),
			policyAddress: policy.toBase58(),
			validUntil: expiry.toString(),
		},
	};
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
type Status = { confirmationStatus: "processed" | "confirmed" | "finalized"; err: unknown } | null;

function mockRpc(fixtures: Fixture[]) {
	const state = {
		genesis: "ledger-a",
		timestamp: 1000n,
		scanSlot: 40n,
		clockSlot: 41n,
		finalizedSlot: 50n,
		statusSlot: 45n,
		policyMinimums: [] as bigint[],
		height: 100n,
		blockhashValid: true,
		missing: false,
		statuses: [null] as Status[],
		sent: [] as Uint8Array[],
		events: [] as string[],
		sendError: false,
		scanError: false,
		statusError: false,
		latestCalls: 0,
		signature: "",
		scanConfig: undefined as unknown,
		clockConfig: undefined as unknown,
		extra: [] as { pubkey: PublicKey; account: ReturnType<typeof account> }[],
	};
	const rpc = {
		async getGenesisHash() {
			state.events.push("genesis");
			return state.genesis;
		},
		async getProgramAccounts(_program: PublicKey, config: unknown) {
			state.scanConfig = config;
			if (state.scanError) throw new Error("scan unavailable");
			return {
				context: { slot: state.scanSlot },
				value: [
					...fixtures.map((f) => ({ pubkey: f.policy, account: account(f.data) })),
					...state.extra,
				],
			};
		},
		async getAccountInfoAndContext(key: PublicKey, config: unknown) {
			if (key.equals(SYSVAR_CLOCK_PUBKEY)) {
				state.clockConfig = config;
				return { context: { slot: state.clockSlot }, value: clock(state.timestamp) };
			}
			state.events.push("policy");
			if (config && typeof config === "object" && "minContextSlot" in config) {
				const minimum = BigInt(config.minContextSlot as number | bigint);
				state.policyMinimums.push(minimum);
				if (minimum > state.finalizedSlot) throw new Error("Minimum context slot not reached");
			}
			const f = fixtures.find((entry) => key.equals(entry.policy));
			return {
				context: { slot: state.finalizedSlot },
				value: f && !state.missing ? account(f.data) : null,
			};
		},
		async getMultipleAccountsInfoAndContext(keys: PublicKey[]) {
			return {
				context: { slot: state.finalizedSlot },
				value: keys.map((key) => {
					if (key.equals(SYSVAR_CLOCK_PUBKEY)) return clock(state.timestamp);
					for (const f of fixtures) {
						if (key.equals(f.wallet)) return account(f.parent);
						if (key.equals(f.signer)) return account(f.record);
						if (key.equals(f.vault)) return account(new Uint8Array(), SystemProgram.programId);
					}
					return null;
				}),
			};
		},
		async getLatestBlockhash() {
			state.latestCalls++;
			return { blockhash: address(90).toBase58(), lastValidBlockHeight: 150n };
		},
		async getSignatureStatuses() {
			state.events.push("status");
			if (state.statusError) throw new Error("status unavailable");
			const status = state.statuses.length > 1 ? state.statuses.shift()! : state.statuses[0]!;
			return { context: { slot: state.statusSlot }, value: [status] };
		},
		async getBlockHeight() {
			state.events.push("height");
			return state.height;
		},
		async isBlockhashValid() {
			state.events.push("valid");
			return { context: { slot: 45n }, value: state.blockhashValid };
		},
		async sendRawTransaction(wire: Uint8Array) {
			state.events.push("send");
			state.sent.push(Uint8Array.from(wire));
			if (state.sendError) throw new Error("send response lost");
			return state.signature;
		},
	};
	const create = (overrides: Partial<Parameters<typeof createSolanaCrank>[0]> = {}) =>
		createSolanaCrank({
			rpcUrl: "http://127.0.0.1:8899",
			programAddress: program.toBase58(),
			expectedGenesisHash: "ledger-a",
			payer,
			maxPoliciesPerRun: 20,
			connection: rpc as unknown as CrankRpc,
			...overrides,
		});
	return { state, rpc, create };
}

async function setup() {
	const f = await fixture();
	const m = mockRpc([f]);
	const crank = m.create();
	const prepared = await crank.prepareClosure(f.candidate);
	assert.ok(prepared);
	m.state.signature = prepared.signature;
	m.state.events = [];
	return { f, ...m, crank, prepared };
}

test("global scan includes old and recently expired policies at the exact boundary, sorted and bounded", async () => {
	const recent = await fixture(999n, 10);
	const oldest = await fixture(1n, 20);
	const boundary = await fixture(1000n, 30);
	const future = await fixture(1001n, 40);
	const m = mockRpc([boundary, future, recent, oldest]);
	assert.deepEqual(await m.create().discoverExpiredPolicies(), [
		oldest.candidate,
		recent.candidate,
		boundary.candidate,
	]);
	assert.deepEqual(await m.create({ maxPoliciesPerRun: 2 }).discoverExpiredPolicies(), [
		oldest.candidate,
		recent.candidate,
	]);
	assert.deepEqual(m.state.scanConfig, {
		commitment: "finalized",
		withContext: true,
		filters: [
			{ dataSize: 1536 },
			{
				memcmp: {
					offset: 0,
					bytes: Buffer.from("VGGRT001").toString("base64"),
					encoding: "base64",
				},
			},
		],
	});
	assert.deepEqual(m.state.clockConfig, { commitment: "finalized", minContextSlot: 40n });
});

test("old policy version bytes cannot consume the discovery limit or prepare a closure", async () => {
	const supported = await fixture(20n, 40);
	const unsupported = await Promise.all(
		[1, 2].map(async (version) => {
			const f = await fixture(1n, version * 10, false);
			// Mutate raw account bytes: the SDK only encodes canonical v3 policies.
			f.data[256] = version;
			const length = new DataView(f.data.buffer).getUint16(12, true);
			assert.throws(
				() => decodePasskeyWalletPermissionPolicy(f.data.slice(256, 256 + length)),
				/Unknown policy version/,
			);
			return f;
		}),
	);
	const m = mockRpc([...unsupported, supported]);
	assert.deepEqual(await m.create({ maxPoliciesPerRun: 1 }).discoverExpiredPolicies(), [
		supported.candidate,
	]);
	for (const f of unsupported) {
		assert.equal(await m.create().prepareClosure(f.candidate), null);
	}
	assert.equal(m.state.latestCalls, 0);
	assert.ok(await m.create().prepareClosure(supported.candidate));
	assert.equal(m.state.sent.length, 0);
});

test("v3 rejects instruction flags and every nonzero reserved instruction counter byte", async () => {
	for (const offset of [14, ...Array.from({ length: 8 }, (_, i) => 120 + i)]) {
		const f = await fixture();
		f.data[offset] = offset === 14 ? 3 : 1;
		const m = mockRpc([f]);
		assert.deepEqual(await m.create().discoverExpiredPolicies(), [], `offset ${offset}`);
		assert.equal(await m.create().prepareClosure(f.candidate), null, `offset ${offset}`);
		assert.equal(m.state.latestCalls, 0);
	}
});

test("scan checks owner, executable flag, canonical PDA and malformed policy bytes", async () => {
	const f = await fixture();
	const m = mockRpc([f]);
	const wrongMagic = f.data.slice();
	wrongMagic[0] = 0;
	const wrongMarker = f.data.slice();
	wrongMarker[11] = 5;
	const wrongHash = f.data.slice();
	wrongHash[200] = wrongHash[200]! ^ 1;
	const wrongSize = f.data.slice(0, 1535);
	m.state.extra = [
		{ pubkey: address(60), account: account(f.data) },
		...[wrongMagic, wrongMarker, wrongHash, wrongSize].map((data) => ({
			pubkey: f.policy,
			account: account(data),
		})),
		{ pubkey: f.policy, account: account(f.data, SystemProgram.programId) },
		{ pubkey: f.policy, account: { ...account(f.data), executable: true } },
	];
	assert.deepEqual(await m.create().discoverExpiredPolicies(), [f.candidate]);
});

test("stale Clock context and RPC scan errors throw instead of returning an empty pass", async () => {
	const m = mockRpc([]);
	m.state.clockSlot = 39n;
	await assert.rejects(m.create().discoverExpiredPolicies(), /predates/);
	m.state.scanError = true;
	await assert.rejects(m.create().discoverExpiredPolicies(), /scan unavailable/);
});

test("prepare signs v1 with only the payer and canonical refund, without broadcasting", async () => {
	const { prepared, state, f } = await setup();
	assert.equal(state.sent.length, 0);
	assert.equal(prepared.genesisHash, "ledger-a");
	assert.equal(prepared.programAddress, program.toBase58());
	assert.equal(prepared.payerAddress, payer.publicKey.toBase58());
	assert.equal(prepared.observedSlot, "50");
	const transaction = VersionedTransaction.deserialize(Buffer.from(prepared.wireBase64, "base64"));
	assert.equal(transaction.message.version, 1);
	assert.equal(transaction.signatures.length, 1);
	const message = TransactionMessage.decompile(transaction.message);
	assert.equal(message.payerKey.toBase58(), payer.publicKey.toBase58());
	assert.equal(message.instructions.length, 1);
	const instruction = message.instructions[0]!;
	assert.deepEqual([...instruction.data], [22]);
	assert.deepEqual(
		instruction.keys.map((key) => key.pubkey.toBase58()),
		[f.wallet, f.signer, f.policy, f.vault].map((key) => key.toBase58()),
	);
	assert.deepEqual(
		instruction.keys.map((key) => key.isWritable),
		[true, false, true, true],
	);
	assert.ok(instruction.keys.every((key) => !key.isSigner));
	assert.ok(!JSON.stringify(prepared).includes("secretKey"));
});

test("prepare rejects stale bindings, missing policy, early expiry and invalid parent records without signing", async () => {
	const { f, state, crank } = await setup();
	const initialCalls = state.latestCalls;
	assert.equal(
		await crank.prepareClosure({ ...f.candidate, signerAddress: address(70).toBase58() }),
		null,
	);
	state.missing = true;
	assert.equal(await crank.prepareClosure(f.candidate), null);
	state.missing = false;
	state.timestamp = 999n;
	assert.equal(await crank.prepareClosure(f.candidate), null);
	state.timestamp = 1000n;
	f.record[320] = f.record[320]! ^ 1;
	assert.equal(await crank.prepareClosure(f.candidate), null);
	f.record[320] = f.record[320]! ^ 1;
	f.parent[9] = f.parent[9]! ^ 1;
	assert.equal(await crank.prepareClosure(f.candidate), null);
	assert.equal(state.latestCalls, initialCalls);
	assert.equal(state.sent.length, 0);
});

test("prepare supports an ES256 signer as well as marker 4 native records", async () => {
	const f = await fixture(1000n, 10, false);
	assert.ok(await mockRpc([f]).create().prepareClosure(f.candidate));
});

test("lost send response is retried from retained bytes after restart, with no replacement transaction", async () => {
	const { state, create, crank, prepared } = await setup();
	state.sendError = true;
	await assert.rejects(crank.settleClosure(prepared), /send response lost/);
	state.sendError = false;
	const retained = JSON.parse(JSON.stringify(prepared)) as PreparedClosure;
	assert.deepEqual(await create().settleClosure(retained), { state: "pending" });
	assert.equal(state.sent.length, 2);
	assert.deepEqual(state.sent[0], state.sent[1]);
	assert.deepEqual(state.sent[0], Uint8Array.from(Buffer.from(prepared.wireBase64, "base64")));
	assert.equal(state.latestCalls, 1);
	state.statuses = [{ confirmationStatus: "finalized", err: null }];
	state.missing = true;
	assert.deepEqual(await create().settleClosure(retained), {
		state: "closed",
		signature: prepared.signature,
	});
	assert.equal(state.sent.length, 2);
});

test("lost send response followed by finalized success never sends again", async () => {
	const { state, crank, prepared } = await setup();
	state.sendError = true;
	await assert.rejects(crank.settleClosure(prepared));
	state.statuses = [{ confirmationStatus: "finalized", err: null }];
	assert.equal((await crank.settleClosure(prepared)).state, "closed");
	assert.equal(state.sent.length, 1);
});

test("unseen expiry requires finalized height strictly beyond validity then a second history lookup", async () => {
	const { state, crank, prepared } = await setup();
	state.height = 150n;
	assert.equal((await crank.settleClosure(prepared)).state, "pending");
	assert.equal(state.sent.length, 1);
	state.height = 151n;
	state.events = [];
	assert.deepEqual(await crank.settleClosure(prepared), {
		state: "expired",
		signature: prepared.signature,
	});
	assert.deepEqual(state.events, ["genesis", "status", "policy", "height", "status", "policy"]);
	assert.equal(state.sent.length, 1);
});

test("settlement uses retained finalized preparation slot when signature context is ahead", async () => {
	const { state, create, prepared } = await setup();
	const retained = JSON.parse(JSON.stringify(prepared)) as PreparedClosure;
	state.statusSlot = 82n;
	assert.equal(retained.observedSlot, "50");
	// The mock rejects finalized reads gated by the processed signature tip.
	assert.deepEqual(await create().settleClosure(retained), { state: "pending" });
	assert.deepEqual(state.policyMinimums, [50n]);
	assert.equal(state.sent.length, 1);
	state.height = 151n;
	state.statusSlot = 90n;
	assert.deepEqual(await create().settleClosure(retained), {
		state: "expired",
		signature: retained.signature,
	});
	// Both missing-policy reads around the repeated expiry status lookup use
	// preparation's finalized slot, independent of each status response context.
	assert.deepEqual(state.policyMinimums, [50n, 50n, 50n]);
	assert.equal(state.sent.length, 1);
	state.missing = true;
	assert.deepEqual(await create().settleClosure(retained), {
		state: "already-closed",
		signature: retained.signature,
	});
	assert.deepEqual(state.policyMinimums, [50n, 50n, 50n, 50n]);
});

test("finalized signature outcomes take priority without requiring a newer finalized account context", async () => {
	for (const err of [null, "failure"]) {
		const { state, crank, prepared } = await setup();
		state.statusSlot = 82n;
		state.finalizedSlot = 49n;
		state.height = 151n;
		state.statuses = [{ confirmationStatus: "finalized", err }];
		assert.equal((await crank.settleClosure(prepared)).state, err ? "failed" : "closed");
		assert.deepEqual(state.policyMinimums, []);
		assert.equal(state.sent.length, 0);
	}
});

test("processed and confirmed transactions stay pending past expiry, including repeated history lookup", async () => {
	for (const confirmationStatus of ["processed", "confirmed"] as const) {
		const { state, crank, prepared } = await setup();
		state.height = 151n;
		state.statuses = [{ confirmationStatus, err: { InstructionError: [0, "BadState"] } }];
		assert.deepEqual(await crank.settleClosure(prepared), { state: "pending" });
		assert.equal(state.sent.length, 0);
		state.statuses = [null, { confirmationStatus, err: null }];
		assert.deepEqual(await crank.settleClosure(prepared), { state: "pending" });
		assert.equal(state.sent.length, 0);
	}
});

test("finalized success or failure found after expiry wins over blockhash expiry", async () => {
	for (const err of [null, { InstructionError: [0, "BadState"] }]) {
		const { state, crank, prepared } = await setup();
		state.height = 151n;
		state.statuses = [null, { confirmationStatus: "finalized", err }];
		const result = await crank.settleClosure(prepared);
		assert.equal(result.state, err ? "failed" : "closed");
		assert.equal(state.sent.length, 0);
	}
});

test("a finalized missing policy is already closed unless this transaction has finalized", async () => {
	const { state, crank, prepared } = await setup();
	state.missing = true;
	assert.deepEqual(await crank.settleClosure(prepared), {
		state: "already-closed",
		signature: prepared.signature,
	});
	state.statuses = [{ confirmationStatus: "finalized", err: null }];
	assert.equal((await crank.settleClosure(prepared)).state, "closed");
	state.statuses = [{ confirmationStatus: "finalized", err: "failure" }];
	assert.equal((await crank.settleClosure(prepared)).state, "failed");
	state.statuses = [{ confirmationStatus: "confirmed", err: null }];
	assert.equal((await crank.settleClosure(prepared)).state, "pending");
	assert.equal(state.sent.length, 0);
});

test("an invalid blockhash is never sent and RPC failures remain retryable errors", async () => {
	const { state, crank, prepared } = await setup();
	state.blockhashValid = false;
	assert.equal((await crank.settleClosure(prepared)).state, "pending");
	assert.equal(state.sent.length, 0);
	state.statusError = true;
	await assert.rejects(crank.settleClosure(prepared), /status unavailable/);
});

test("foreign genesis and changed retained deployment cannot discover, prepare or send", async () => {
	const { f, state, create, crank, prepared } = await setup();
	state.genesis = "ledger-b";
	await assert.rejects(crank.discoverExpiredPolicies(), /genesis/);
	await assert.rejects(crank.prepareClosure(f.candidate), /genesis/);
	await assert.rejects(crank.settleClosure(prepared), /genesis/);
	state.genesis = "ledger-a";
	await assert.rejects(
		create({ programAddress: address(77).toBase58() }).settleClosure(prepared),
		/different deployment/,
	);
	await assert.rejects(
		create({ expectedGenesisHash: "ledger-b" }).settleClosure(prepared),
		/different deployment/,
	);
	await assert.rejects(
		create({ payer: await Keypair.generate() }).settleClosure(prepared),
		/different deployment/,
	);
	await assert.rejects(crank.settleClosure({ ...prepared, signature: "wrong" }), /does not match/);
	await assert.rejects(
		crank.settleClosure({
			...prepared,
			candidate: { ...prepared.candidate, walletAddress: address(70).toBase58() },
		}),
		/cleanup instruction/,
	);
	assert.equal(state.sent.length, 0);
});
