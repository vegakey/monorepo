import { createECDH, createHash } from "node:crypto";
import {
	Connection,
	Keypair,
	PublicKey,
	SYSVAR_CLOCK_PUBKEY,
	VersionedTransaction,
} from "@solana/web3.js";
import { accountWalletRuntimeFromEnvironment } from "../../src/api/auth/account-wallet-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as sdk from "../../../sdk/src/passkey-wallet";
import {
	createAccountWalletChain,
	type AccountWalletChainState,
} from "../../src/api/auth/account-wallet-chain";
import {
	accountWalletPermissionStatus,
	readAccountWalletPermissions,
} from "../../src/api/auth/account-wallet-permissions";
vi.mock("@vegakey/sdk/passkey-wallet", async () => import("../../../sdk/src/passkey-wallet"));
afterEach(() => vi.restoreAllMocks());
const bytes = (n: number, len = 32) => new Uint8Array(len).fill(n);
const key = (n: number) => new PublicKey(bytes(n));
const loader = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const sysvar = new PublicKey("Sysvar1111111111111111111111111111111111111");
const tokenProgram = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const token2022Program = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const maximum = (1n << 64n) - 1n;
const account = (data: Buffer, owner: PublicKey, executable = false) =>
	({ data, owner, executable, lamports: 1n }) as never;
function wireAccount(value: unknown) {
	const record = value as { data: Uint8Array; owner: PublicKey; executable: boolean } | null;
	return record
		? {
				data: [Buffer.from(record.data).toString("base64"), "base64"],
				owner: record.owner.toBase58(),
				executable: record.executable,
				lamports: 1,
				rentEpoch: 0,
			}
		: null;
}
async function fixture(
	algorithm: sdk.PasskeyWalletAlgorithm = sdk.PasskeyWalletAlgorithm.Es256,
	deployment: { rpcUrl?: string; genesisHash?: string; permissionClockMode?: "surfpool" } = {},
) {
	const program = key(21),
		wallet = key(22),
		signer = key(23),
		genesis = deployment.genesisHash ?? key(24).toBase58();
	const payer = await Keypair.generate();
	const curve = createECDH("prime256v1");
	curve.generateKeys();
	const rootKey = curve.getPublicKey(undefined, "compressed");
	const [vault, vaultBump] = await PublicKey.findProgramAddress(
		[...sdk.getPasskeyWalletVaultSeeds(wallet.toBytes())],
		program,
	);
	const pdas = await sdk.derivePasskeyWalletPermissionAddresses({
		programAddress: program.toBytes(),
		walletAddress: wallet.toBytes(),
		signerAddress: signer.toBytes(),
	});
	const policyAddress = new PublicKey(pdas.policyAddress),
		control = new PublicKey(pdas.controlAddress);
	const state: AccountWalletChainState = {
		version: 1,
		algorithm: sdk.PasskeyWalletAlgorithm.Es256,
		proofTransport: "inline",
		programAddress: program.toBase58(),
		walletAddress: wallet.toBase58(),
		vaultAddress: vault.toBase58(),
		genesisHash: genesis,
		rpcUrl: deployment.rpcUrl ?? "http://127.0.0.1:8899",
		domain: Buffer.from(bytes(1)).toString("base64"),
		rawPublicKeyBase64: rootKey.toString("base64"),
		payerAddress: payer.publicKey.toBase58(),
		walletSecretBase64: "unused",
		rpId: "wallet.example",
		origins: ["https://wallet.example"],
		transactions: [],
	};
	function baseData(isSigner: boolean, recordAlgorithm: sdk.PasskeyWalletAlgorithm) {
		const adapter = sdk.getPasskeyWalletAlgorithmAdapter(recordAlgorithm),
			data = Buffer.alloc(adapter.accountSize);
		data.write(isSigner ? "VGSIG001" : "VGWAL001");
		data[9] = vaultBump;
		data[11] = 1;
		data[12] = adapter.id;
		data.set(bytes(1), 24);
		data.set(createHash("sha256").update(state.rpId).digest(), 56);
		const origins = Buffer.from(state.origins.join("\n"));
		data.writeUInt16LE(origins.length, 88);
		data.set(origins, 90);
		if (isSigner) {
			data[10] = 1;
			data.set(wallet.toBytes(), 288);
			data.set(pdas.policyAddress, 320);
		} else {
			data[13] = 1;
			data.writeBigUInt64LE(9007199254740993n, 16);
		}
		if (recordAlgorithm === "es256") data.set(rootKey, 384);
		else {
			const pub = bytes(7, adapter.publicKeySize);
			if (recordAlgorithm === "falcon-512") pub[0] = 9;
			const identity = adapter.rootIdentityFromPublicKey(pub);
			data.set(identity, data.length - identity.length);
		}
		return data;
	}
	const parent = baseData(false, sdk.PasskeyWalletAlgorithm.Es256),
		signerData = baseData(true, algorithm),
		controlData = Buffer.alloc(64);
	controlData.write("VGGC0001");
	controlData[8] = 1;
	controlData[9] = pdas.controlBump;
	controlData.set(wallet.toBytes(), 16);
	const policy = sdk.permissions.transfers({
		validFrom: 50n,
		validUntil: 200n,
		nativeSol: { total: 99n },
		maxTransactions: 10,
	});
	const policyBytes = sdk.encodePasskeyWalletPermissionPolicy(policy),
		policyData = Buffer.alloc(1536);
	policyData.write("VGGRT001");
	policyData[8] = 1;
	policyData[9] = 1;
	policyData[10] = pdas.policyBump;
	policyData[11] = sdk.getPasskeyWalletAlgorithmAdapter(algorithm).id;
	policyData.writeUInt16LE(policyBytes.length, 12);
	policyData[14] = 1;
	policyData.set(wallet.toBytes(), 16);
	policyData.writeBigUInt64LE(9007199254740994n, 48);
	policyData.set(signer.toBytes(), 56);
	policyData.writeBigInt64LE(50n, 88);
	policyData.writeBigInt64LE(200n, 96);
	policyData.writeBigUInt64LE(2n, 104);
	policyData.writeBigUInt64LE(9n, 112);
	policyData.writeBigUInt64LE(0n, 120);
	policyData.writeBigUInt64LE(98n, 128);
	policyData.set(await sdk.hashPasskeyWalletPermissionPolicy(policyBytes), 200);
	policyData.set(policyBytes, 256);
	const clock = Buffer.alloc(40);
	clock.writeBigUInt64LE(101n, 0);
	clock.writeBigInt64LE(100n, 32);
	let bank: unknown[] = [
		account(parent, program),
		account(clock, sysvar),
		account(controlData, program),
		account(policyData, program),
		account(signerData, program),
	];
	let records = [{ pubkey: policyAddress, account: account(Buffer.from(policyData), program) }];
	const connection = new Connection(state.rpcUrl);
	const genesisCall = vi
		.spyOn(Connection.prototype, "getGenesisHash")
		.mockResolvedValue(genesis as never);
	vi.spyOn(Connection.prototype, "getAccountInfo").mockImplementation(async (address) => {
		expect(address.equals(program)).toBe(true);
		return account(Buffer.alloc(36), loader, true);
	});
	vi.spyOn(Connection.prototype, "getAccountInfoAndContext").mockImplementation(
		async (key, config) =>
			({
				context: { slot: 100n },
				value: await Connection.prototype.getAccountInfo(key, config),
			}) as never,
	);
	const discover = vi
		.spyOn(Connection.prototype, "getProgramAccounts")
		.mockImplementation(async () => ({ context: { slot: 100n }, value: records }) as never);
	const fetchBank = vi
		.spyOn(Connection.prototype, "getMultipleAccountsInfoAndContext")
		.mockImplementation(async (keys, config) => {
			expect(config).toEqual({ commitment: "finalized", minContextSlot: 100n });
			expect(keys.map((k) => k.toBase58())).toEqual(
				records.length
					? [wallet, SYSVAR_CLOCK_PUBKEY, control, policyAddress, signer].map((k) => k.toBase58())
					: [wallet, SYSVAR_CLOCK_PUBKEY, control].map((k) => k.toBase58()),
			);
			return { context: { slot: 101n }, value: bank } as never;
		});
	const history = vi.spyOn(Connection.prototype, "getSignaturesForAddress").mockResolvedValue([]);
	const transactions = vi.spyOn(Connection.prototype, "getTransaction").mockResolvedValue(null);
	const sign = vi.spyOn(VersionedTransaction.prototype, "sign").mockImplementation(() => {
		throw new Error("read signed");
	});
	const broadcast = vi
		.spyOn(Connection.prototype, "sendRawTransaction")
		.mockRejectedValue(new Error("read broadcast"));
	const driver = await createAccountWalletChain({
		rpcUrl: state.rpcUrl,
		programAddress: state.programAddress,
		genesisHash: genesis,
		domain: state.domain,
		payer,
		proofTransport: "inline",
		...(deployment.permissionClockMode
			? { permissionClockMode: deployment.permissionClockMode }
			: {}),
	});
	return {
		state,
		connection,
		driver,
		policy,
		parent,
		signerData,
		controlData,
		policyData,
		clock,
		bank,
		records,
		discover,
		fetchBank,
		history,
		transactions,
		genesisCall,
		sign,
		broadcast,
		setBank(value: unknown[]) {
			bank = value;
		},
		setRecords(value: typeof records) {
			records = value;
		},
	};
}

async function nativeFixture(authority = key(31)) {
	const f = await fixture();
	const signerData = Buffer.alloc(416);
	signerData.set(f.signerData.subarray(0, 384));
	signerData[12] = 4;
	signerData.set(authority.toBytes(), 384);
	f.policyData[11] = 4;
	f.bank[4] = account(signerData, new PublicKey(f.state.programAddress));
	return { ...f, signerData, authority };
}

describe("finalized native authority grants", () => {
	it("reads native and cryptographic grants in one bank and preserves independent records for one native address", async () => {
		const f = await nativeFixture();
		const program = new PublicKey(f.state.programAddress);
		const accounts = new Map([
			[f.state.walletAddress, f.bank[0]],
			[SYSVAR_CLOCK_PUBKEY.toBase58(), f.bank[1]],
			[f.records[0]!.pubkey.toBase58(), f.bank[3]],
			[key(23).toBase58(), f.bank[4]],
		]);
		const originalPdas = await sdk.derivePasskeyWalletPermissionAddresses({
			programAddress: program.toBytes(),
			walletAddress: new PublicKey(f.state.walletAddress).toBytes(),
			signerAddress: key(23).toBytes(),
		});
		accounts.set(new PublicKey(originalPdas.controlAddress).toBase58(), f.bank[2]);
		for (const [record, native] of [
			[key(40), true],
			[key(41), false],
		] as const) {
			const pdas = await sdk.derivePasskeyWalletPermissionAddresses({
				programAddress: program.toBytes(),
				walletAddress: new PublicKey(f.state.walletAddress).toBytes(),
				signerAddress: record.toBytes(),
			});
			const policyData = Buffer.from(f.policyData);
			policyData[10] = pdas.policyBump;
			policyData[11] = native ? 4 : 1;
			policyData.writeBigUInt64LE(native ? 9007199254740995n : 9007199254740996n, 48);
			policyData.set(record.toBytes(), 56);
			const signerData = Buffer.from(native ? f.signerData : f.parent);
			signerData.write("VGSIG001");
			signerData[10] = 1;
			signerData[13] = 0;
			signerData.fill(0, 14, 24);
			signerData.set(new PublicKey(f.state.walletAddress).toBytes(), 288);
			signerData.set(pdas.policyAddress, 320);
			const policyAddress = new PublicKey(pdas.policyAddress);
			f.records.push({ pubkey: policyAddress, account: account(policyData, program) });
			accounts.set(policyAddress.toBase58(), account(policyData, program));
			accounts.set(record.toBase58(), account(signerData, program));
		}
		f.fetchBank.mockImplementation(async (addresses, config) => {
			expect(config).toEqual({ commitment: "finalized", minContextSlot: 100n });
			return {
				context: { slot: 101n },
				value: addresses.map((address) => accounts.get(address.toBase58())),
			} as never;
		});
		const snapshot = await f.driver.getGrants!(f.state, { displayMetadata: "none" });
		expect(snapshot.grants).toHaveLength(3);
		const native = snapshot.grants.filter((grant) => grant.authorityKind === "native");
		expect(native.map((grant) => grant.authorityAddress)).toEqual([
			f.authority.toBase58(),
			f.authority.toBase58(),
		]);
		expect(new Set(native.map((grant) => grant.signerAddress)).size).toBe(2);
		expect(snapshot.grants.find((grant) => grant.authorityKind !== "native")).toMatchObject({
			algorithm: "es256",
			status: "active",
		});
		expect(f.fetchBank).toHaveBeenCalledOnce();
	});
	it.each(["wallet", "program-pda"])(
		"reads the approved %s address separately from its signer record without signing",
		async (kind) => {
			const authority =
				kind === "wallet"
					? (await Keypair.generate()).publicKey
					: (await PublicKey.findProgramAddress([Buffer.from("approved-authority")], key(32)))[0];
			const f = await nativeFixture(authority);
			const result = await f.driver.getGrants!(f.state, { displayMetadata: "none" });
			expect(result).toMatchObject({
				observedSlot: "101",
				chainTime: "100",
				grants: [
					{
						authorityKind: "native",
						authorityAddress: authority.toBase58(),
						signerAddress: key(23).toBase58(),
						status: "active",
						signerStatus: "active",
						remainingNative: "98",
						remainingTransactions: "9",
						grantId: "9007199254740994",
						walletNonce: "9007199254740993",
					},
				],
			});
			expect(result.grants[0]).not.toHaveProperty("algorithm");
			expect(result.grants[0]!.policyHash).toBe(
				Buffer.from(await sdk.hashPasskeyWalletPermissionPolicy(f.policy)).toString("hex"),
			);
			expect(f.fetchBank).toHaveBeenCalledOnce();
			expect(f.sign).not.toHaveBeenCalled();
			expect(f.broadcast).not.toHaveBeenCalled();
		},
	);
	it.each([
		"parent",
		"domain",
		"pointer",
		"zero-address",
		"policy-kind",
		"hash",
		"pending",
		"root-kind",
		"root-key",
	])("rejects broken native binding or root identity: %s", async (field) => {
		const f = await nativeFixture();
		if (field === "parent") f.signerData[288] = f.signerData[288]! ^ 1;
		if (field === "domain") f.signerData[24] = f.signerData[24]! ^ 1;
		if (field === "pointer") f.signerData[320] = f.signerData[320]! ^ 1;
		if (field === "zero-address") f.signerData.fill(0, 384);
		if (field === "policy-kind") f.policyData[11] = 1;
		if (field === "hash") f.policyData[200] = f.policyData[200]! ^ 1;
		if (field === "pending") f.signerData[10] = 0;
		if (field === "root-kind") f.parent[12] = 4;
		if (field === "root-key") f.parent[384] = f.parent[384]! ^ 1;
		await expect(f.driver.getGrants!(f.state)).rejects.toThrow();
	});
	it.each(["revoked", "epoch", "expiry", "transactions", "budget", "nonce", "sequence"])(
		"shares finalized native status and budget rules: %s",
		async (field) => {
			const f = await nativeFixture();
			if (field === "revoked") {
				f.signerData[10] = 2;
				f.policyData[9] = 2;
			}
			if (field === "epoch") f.controlData.writeBigUInt64LE(1n, 48);
			if (field === "expiry") f.clock.writeBigInt64LE(200n, 32);
			if (field === "transactions") f.policyData.writeBigUInt64LE(0n, 112);
			if (field === "budget") f.policyData.writeBigUInt64LE(0n, 128);
			if (field === "nonce") f.parent.writeBigUInt64LE(maximum, 16);
			if (field === "sequence") f.policyData.writeBigUInt64LE(maximum, 104);
			const expected = ["revoked", "epoch"].includes(field)
				? "revoked"
				: field === "expiry"
					? "expired"
					: ["nonce", "sequence"].includes(field)
						? "unavailable"
						: "exhausted";
			expect((await f.driver.getGrants!(f.state)).grants[0]).toMatchObject({
				status: expected,
				authorityAddress: f.authority.toBase58(),
			});
		},
	);
	it("validates native tombstones before omitting a closed policy", async () => {
		const f = await nativeFixture();
		f.bank[3] = null;
		expect((await f.driver.getGrants!(f.state)).grants).toEqual([]);
		f.signerData[320] = f.signerData[320]! ^ 1;
		await expect(f.driver.getGrants!(f.state)).rejects.toThrow();
	});
	it.each(["wallet", "record", "policy", "control", "vault", "program"])(
		"rejects native %s aliases even when its policy has closed",
		async (kind) => {
			const f = await nativeFixture();
			const pdas = await sdk.derivePasskeyWalletPermissionAddresses({
				programAddress: new PublicKey(f.state.programAddress).toBytes(),
				walletAddress: new PublicKey(f.state.walletAddress).toBytes(),
				signerAddress: key(23).toBytes(),
			});
			const addresses = {
				wallet: f.state.walletAddress,
				record: key(23).toBase58(),
				policy: f.records[0]!.pubkey.toBase58(),
				control: new PublicKey(pdas.controlAddress).toBase58(),
				vault: f.state.vaultAddress,
				program: f.state.programAddress,
			};
			const selected = new PublicKey(addresses[kind as keyof typeof addresses]).toBytes();
			f.signerData.set(selected, 384);
			f.bank[3] = null;
			await expect(f.driver.getGrants!(f.state)).rejects.toThrow();
		},
	);
});

function mintData(decimals: number, length = 82) {
	const data = Buffer.alloc(length);
	data[44] = decimals;
	data[45] = 1;
	if (length > 165) data[165] = 1;
	return data;
}

async function setTokenRules(
	f: Awaited<ReturnType<typeof fixture>>,
	rules: sdk.PermissionMintRule[],
) {
	const policy = sdk.permissions.transfers({
		validFrom: 50n,
		validUntil: 200n,
		nativeSol: { total: 99n },
		maxTransactions: 10,
		tokens: sdk.exactMints(rules, { token2022Profile: 1 }),
	});
	const policyBytes = sdk.encodePasskeyWalletPermissionPolicy(policy);
	f.policyData.writeUInt16LE(policyBytes.length, 12);
	f.policyData.fill(0, 256);
	f.policyData.set(policyBytes, 256);
	f.policyData.set(await sdk.hashPasskeyWalletPermissionPolicy(policyBytes), 200);
	return policy;
}

function mockMetadata(
	f: Awaited<ReturnType<typeof fixture>>,
	readMints: (keys: PublicKey[]) => Promise<unknown>,
) {
	const bankRead = f.fetchBank.getMockImplementation()!;
	const metadata = vi.fn(readMints);
	f.fetchBank.mockImplementation(async (keys, config) => {
		if (typeof config === "object" && config.minContextSlot === 100n) return bankRead(keys, config);
		expect(config).toEqual({ commitment: "finalized", minContextSlot: 101n });
		return (await metadata(keys)) as never;
	});
	return metadata;
}

function creationRecord(f: Awaited<ReturnType<typeof fixture>>, kind = 13) {
	const event = Buffer.alloc(258);
	event.write("VGEVENT1");
	event[8] = 1;
	event[9] = kind;
	event.set(new PublicKey(f.state.walletAddress).toBytes(), 10);
	event.set(f.policyData.subarray(48, 56), 42);
	event.set(f.policyData.subarray(56, 88), 50);
	event.set(f.records[0]!.pubkey.toBytes(), 82);
	event.set(f.policyData.subarray(232, 240), 114);
	event.set(f.policyData.subarray(48, 56), 122);
	event.set(f.policyData.subarray(200, 232), 138);
	return event;
}
function signature(
	name: string,
	slot = 80,
): Awaited<ReturnType<Connection["getSignaturesForAddress"]>>[number] {
	return {
		signature: name,
		slot: BigInt(slot),
		err: null,
		memo: null,
		blockTime: 90n,
		confirmationStatus: "finalized" as const,
	} as Awaited<ReturnType<Connection["getSignaturesForAddress"]>>[number];
}
function historyTransaction(
	f: Awaited<ReturnType<typeof fixture>>,
	event = creationRecord(f),
	blockTime: number | bigint | null = 40n,
) {
	return {
		slot: 80n,
		blockTime,
		meta: {
			err: null,
			logMessages: [
				`Program ${f.state.programAddress} invoke [1]`,
				`Program data: ${event.toString("base64")}`,
				`Program ${f.state.programAddress} success`,
			],
		},
	} as never;
}

describe("proven grant creation times", () => {
	it("uses the matching creation transaction rather than validity, observation or later mutation time", async () => {
		const f = await fixture();
		f.history.mockResolvedValue([signature("execution"), signature("created")]);
		f.transactions.mockImplementation(async (id) =>
			historyTransaction(
				f,
				creationRecord(f, id === "created" ? 13 : 15),
				id === "created" ? 40 : 90,
			),
		);
		const result = await f.driver.getGrants!(f.state);
		expect(result.grants[0]).toMatchObject({
			createdAt: 40_000,
			sequence: "2",
			status: "active",
			remainingNative: "98",
		});
		expect(f.history).toHaveBeenCalledWith(
			f.records[0]!.pubkey,
			{ limit: 16, minContextSlot: 101n },
			"finalized",
		);
		expect(f.transactions).toHaveBeenCalledWith("created", {
			commitment: "finalized",
			maxSupportedTransactionVersion: 1,
		});
	});
	it("finds creation on a later bounded page without assuming the oldest available transaction created it", async () => {
		const f = await fixture();
		const first = Array.from({ length: 16 }, (_, i) => signature(`mutation-${i}`));
		f.history.mockResolvedValueOnce(first).mockResolvedValueOnce([signature("created")]);
		f.transactions.mockImplementation(async (id) =>
			historyTransaction(f, creationRecord(f, id === "created" ? 13 : 15)),
		);
		expect((await f.driver.getGrants!(f.state)).grants[0]!.createdAt).toBe(40_000);
		expect(f.history.mock.calls[1]![1]).toEqual({
			limit: 16,
			minContextSlot: 101n,
			before: "mutation-15",
		});
	});
	it.each(["pruned", "missing-transaction", "history-error", "transaction-error"])(
		"keeps grants with null creation time when %s",
		async (failure) => {
			const f = await fixture();
			f.history.mockResolvedValue([signature("oldest-retained-execution")]);
			f.transactions.mockResolvedValue(historyTransaction(f, creationRecord(f, 15)));
			if (failure === "missing-transaction") f.transactions.mockResolvedValue(null);
			if (failure === "history-error") f.history.mockRejectedValue(new Error("index unavailable"));
			if (failure === "transaction-error")
				f.transactions.mockRejectedValue(new Error("transaction pruned"));
			expect((await f.driver.getGrants!(f.state)).grants[0]).toMatchObject({
				createdAt: null,
				status: "active",
				remainingNative: "98",
			});
		},
	);
	it.each([
		"wallet",
		"grant-id",
		"signer",
		"policy",
		"epoch",
		"nonce",
		"sequence",
		"hash",
		"version",
		"length",
	])("rejects a creation event with different %s", async (field) => {
		const f = await fixture();
		const event = creationRecord(f);
		const offsets: Record<string, number> = {
			wallet: 10,
			"grant-id": 42,
			signer: 50,
			policy: 82,
			epoch: 114,
			nonce: 122,
			sequence: 130,
			hash: 138,
			version: 8,
		};
		if (field !== "length") event[offsets[field]!] = event[offsets[field]!]! ^ 1;
		f.history.mockResolvedValue([signature("created")]);
		f.transactions.mockResolvedValue(
			historyTransaction(f, field === "length" ? event.subarray(0, 257) : event),
		);
		expect((await f.driver.getGrants!(f.state)).grants[0]!.createdAt).toBeNull();
	});
	it.each([
		"other-program",
		"failed-transaction",
		"failed-invocation",
		"failed-ancestor",
		"truncated",
		"log-spoof",
	])("rejects %s logs", async (failure) => {
		const f = await fixture();
		const tx = historyTransaction(f) as unknown as {
			meta: { err: unknown; logMessages: string[] };
		};
		const logs = tx.meta.logMessages;
		if (failure === "other-program")
			tx.meta.logMessages = logs.map((line) =>
				line.replaceAll(f.state.programAddress, key(88).toBase58()),
			);
		if (failure === "failed-transaction") tx.meta.err = { InstructionError: [0, "Custom"] };
		if (failure === "failed-invocation")
			logs[2] = `Program ${f.state.programAddress} failed: error`;
		if (failure === "failed-ancestor")
			tx.meta.logMessages = [
				`Program ${key(88)} invoke [1]`,
				logs[0]!.replace("[1]", "[2]"),
				logs[1]!,
				logs[2]!,
				`Program ${key(88)} failed: error`,
			];
		if (failure === "truncated") logs.pop();
		if (failure === "log-spoof") logs[1] = `Program log: ${logs[1]}`;
		f.history.mockResolvedValue([signature("created")]);
		f.transactions.mockResolvedValue(tx as never);
		expect((await f.driver.getGrants!(f.state)).grants[0]!.createdAt).toBeNull();
	});
	it("accepts an authenticated creation event nested in a successful CPI", async () => {
		const f = await fixture();
		const tx = historyTransaction(f) as unknown as { meta: { logMessages: string[] } };
		tx.meta.logMessages = [
			`Program ${key(88)} invoke [1]`,
			...tx.meta.logMessages.map((line) => line.replace("[1]", "[2]")),
			`Program ${key(88)} success`,
		];
		f.history.mockResolvedValue([signature("created")]);
		f.transactions.mockResolvedValue(tx as never);
		expect((await f.driver.getGrants!(f.state)).grants[0]!.createdAt).toBe(40_000);
	});
	it.each([null, -1, 1.5, Number.MAX_SAFE_INTEGER, Infinity])(
		"rejects unavailable or invalid block time %s",
		async (time) => {
			const f = await fixture();
			f.history.mockResolvedValue([signature("created")]);
			f.transactions.mockResolvedValue(historyTransaction(f, creationRecord(f), time));
			expect((await f.driver.getGrants!(f.state)).grants[0]!.createdAt).toBeNull();
		},
	);
	it("rejects history newer than the bank and transactions at a different slot", async () => {
		const f = await fixture();
		f.history.mockResolvedValue([signature("future", 102), signature("mismatch", 79)]);
		f.transactions.mockResolvedValue(historyTransaction(f));
		expect((await f.driver.getGrants!(f.state)).grants[0]!.createdAt).toBeNull();
		expect(f.transactions).toHaveBeenCalledExactlyOnceWith("mismatch", {
			commitment: "finalized",
			maxSupportedTransactionVersion: 1,
		});
	});
	it("stops after three history pages and 48 transactions for a busy grant", async () => {
		const f = await fixture();
		let page = 0;
		f.history.mockImplementation(async () =>
			Array.from({ length: 16 }, (_, i) => signature(`${page++}-${i}`)),
		);
		f.transactions.mockResolvedValue(historyTransaction(f, creationRecord(f, 15)));
		expect((await f.driver.getGrants!(f.state)).grants[0]!.createdAt).toBeNull();
		expect(f.history).toHaveBeenCalledTimes(3);
		expect(f.transactions).toHaveBeenCalledTimes(48);
	});
	it("returns verified grants after two seconds and never changes them when late history arrives", async () => {
		const f = await fixture();
		let resolveHistory!: (value: ReturnType<typeof signature>[]) => void;
		f.history.mockImplementation(
			() =>
				new Promise((resolve) => {
					resolveHistory = resolve;
				}),
		);
		const started = Date.now();
		const result = await f.driver.getGrants!(f.state);
		expect(Date.now() - started).toBeLessThan(3_000);
		expect(result.grants[0]).toMatchObject({ createdAt: null, status: "active" });
		resolveHistory([signature("created")]);
		await Promise.resolve();
		await Promise.resolve();
		expect(f.transactions).not.toHaveBeenCalled();
		expect(result.grants[0]!.createdAt).toBeNull();
	});
});

describe("finalized retained program grants", () => {
	it.each([1, 2] as const)(
		"rejects an on-chain policy with unsupported version %s",
		async (version) => {
			const f = await fixture();
			const current = Buffer.from(sdk.encodePasskeyWalletPermissionPolicy(f.policy));
			const caps = Buffer.alloc(version === 1 ? 9 : 8);
			caps.writeBigUInt64LE(9n);
			if (version === 1) caps[8] = 3;
			const previous = Buffer.concat([current.subarray(0, 26), caps, current.subarray(26)]);
			previous[0] = version;
			const hash = createHash("sha256")
				.update(sdk.PASSKEY_WALLET_PERMISSION_POLICY_DOMAIN)
				.update(previous)
				.digest();
			f.policyData.writeUInt16LE(previous.length, 12);
			f.policyData.fill(0, 256);
			f.policyData.set(previous, 256);
			f.policyData.set(hash, 200);
			await expect(f.driver.getGrants!(f.state, { displayMetadata: "none" })).rejects.toThrow();
			expect(f.sign).not.toHaveBeenCalled();
			expect(f.broadcast).not.toHaveBeenCalled();
		},
	);

	it("proves creation through the installed server RPC transport with explicit finalized reads", async () => {
		const f = await fixture(sdk.PasskeyWalletAlgorithm.Falcon512);
		vi.restoreAllMocks();
		const calls: { method: string; params: unknown[] }[] = [];
		const creationSignature = "1".repeat(64);
		vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
			const request = JSON.parse(String(init?.body));
			calls.push(request);
			let result: unknown;
			switch (request.method) {
				case "getGenesisHash":
					result = f.state.genesisHash;
					break;
				case "getAccountInfo":
					result = {
						context: { slot: 101 },
						value: {
							data: [Buffer.alloc(36).toString("base64"), "base64"],
							owner: loader.toBase58(),
							executable: true,
							lamports: 1,
							rentEpoch: 0,
						},
					};
					break;
				case "getProgramAccounts":
					result = {
						context: { slot: 100 },
						value: f.records.map((record) => ({
							pubkey: record.pubkey.toBase58(),
							account: wireAccount(record.account),
						})),
					};
					break;
				case "getMultipleAccounts":
					result = { context: { slot: 101 }, value: f.bank.map(wireAccount) };
					break;
				case "getSignaturesForAddress":
					// Match the bounded gateway: missing commitment is an optional
					// metadata failure, so assertions must run after the read returns.
					if (request.params[1]?.commitment !== "finalized")
						return Response.json(
							{ error: "Only bounded finalized address history is available" },
							{ status: 403 },
						);
					result = [
						{
							signature: creationSignature,
							slot: 80,
							err: null,
							memo: null,
							blockTime: 40,
							confirmationStatus: "finalized",
						},
					];
					break;
				case "getTransaction":
					result = {
						slot: 80,
						blockTime: 40,
						version: "legacy",
						transaction: {
							signatures: [creationSignature],
							message: {
								header: {
									numRequiredSignatures: 1,
									numReadonlySignedAccounts: 0,
									numReadonlyUnsignedAccounts: 0,
								},
								accountKeys: [f.state.walletAddress],
								recentBlockhash: f.state.genesisHash,
								instructions: [],
							},
						},
						meta: {
							err: null,
							fee: 5_000,
							preBalances: [1],
							postBalances: [1],
							logMessages: [
								`Program ${f.state.programAddress} invoke [1]`,
								`Program data: ${creationRecord(f).toString("base64")}`,
								`Program ${f.state.programAddress} success`,
							],
						},
					};
					break;
				default:
					throw new Error(`Unexpected read RPC ${request.method}`);
			}
			return Response.json({ jsonrpc: "2.0", id: request.id, result });
		});
		const result = await f.driver.getGrants!(f.state);
		expect(result.grants[0]).toMatchObject({ status: "active", createdAt: 40_000 });
		expect(calls.filter((call) => call.method === "getProgramAccounts")).toMatchObject([
			{ params: [f.state.programAddress, { commitment: "finalized", withContext: true }] },
		]);
		expect(calls.filter((call) => call.method === "getSignaturesForAddress")).toMatchObject([
			{
				params: [
					f.records[0]!.pubkey.toBase58(),
					{ commitment: "finalized", limit: 16, minContextSlot: 101 },
				],
			},
		]);
		expect(calls.filter((call) => call.method === "getTransaction")).toMatchObject([
			{ params: [creationSignature, { maxSupportedTransactionVersion: 1 }] },
		]);
	});
	it.each([
		sdk.PasskeyWalletAlgorithm.Es256,
		sdk.PasskeyWalletAlgorithm.MlDsa44,
		sdk.PasskeyWalletAlgorithm.Falcon512,
	] as const)(
		"reads active %s with exact integer and policy evidence without signing",
		async (algorithm) => {
			const f = await fixture(algorithm);
			const result = await f.driver.getGrants!(f.state);
			expect(result).toMatchObject({
				observedSlot: "101",
				chainTime: "100",
				grants: [
					{
						algorithm,
						status: "active",
						grantId: "9007199254740994",
						walletNonce: "9007199254740993",
						remainingTransactions: "9",
						remainingInstructions: null,
						remainingNative: "98",
					},
				],
			});
			expect(result.grants[0]!.remainingTokens).toEqual(Array(8).fill("0"));
			expect(result.grants[0]!.tokenDecimals).toEqual(Array(8).fill(null));
			expect(Buffer.from(result.grants[0]!.policyBase64, "base64")).toEqual(
				Buffer.from(sdk.encodePasskeyWalletPermissionPolicy(f.policy)),
			);
			expect(result.grants[0]!.policyHash).toMatch(/^[0-9a-f]{64}$/);
			expect(f.sign).not.toHaveBeenCalled();
			expect(f.broadcast).not.toHaveBeenCalled();
			expect(f.fetchBank).toHaveBeenCalledOnce();
			expect(f.discover.mock.calls[0]![1]).toMatchObject({
				commitment: "finalized",
				withContext: true,
				filters: [
					{ dataSize: 1536 },
					{ memcmp: { offset: 0 } },
					{ memcmp: { offset: 16, bytes: f.state.walletAddress } },
				],
			});
		},
	);
	it("skips all optional RPC reads in authority-only mode and preserves verified grants", async () => {
		const f = await fixture();
		await setTokenRules(f, [{ program: "spl-token", mint: bytes(31), totalRawAmount: 100n }]);
		const metadata = mockMetadata(f, async () => ({
			context: { slot: 102n },
			value: [account(mintData(6), tokenProgram)],
		}));
		f.history.mockResolvedValue([signature("created")]);
		f.transactions.mockResolvedValue(historyTransaction(f, creationRecord(f)));
		f.genesisCall.mockClear();
		const authority = await f.driver.getGrants!(f.state, { displayMetadata: "none" });
		expect(metadata).not.toHaveBeenCalled();
		expect(f.history).not.toHaveBeenCalled();
		expect(f.transactions).not.toHaveBeenCalled();
		expect(f.fetchBank).toHaveBeenCalledOnce();
		expect(f.genesisCall).not.toHaveBeenCalled();
		expect(authority.grants[0]).toMatchObject({
			createdAt: null,
			tokenDecimals: Array(8).fill(null),
			status: "active",
		});
		const full = await f.driver.getGrants!(f.state);
		expect(full.grants[0]).toMatchObject({
			createdAt: 40_000,
			tokenDecimals: [6, null, null, null, null, null, null, null],
		});
		expect(metadata).toHaveBeenCalledOnce();
		expect(f.history).toHaveBeenCalledOnce();
		expect(f.transactions).toHaveBeenCalledOnce();
		expect({
			...full,
			grants: full.grants.map((grant) => ({
				...grant,
				createdAt: null,
				tokenDecimals: Array(8).fill(null),
			})),
		}).toEqual(authority);
		f.clock.writeBigUInt64LE(99n, 0);
		await expect(f.driver.getGrants!(f.state, { displayMetadata: "none" })).rejects.toThrow(
			"Clock slot",
		);
	});

	it("reads 6, 9 and zero decimals in canonical exact-rule order from the pinned connection", async () => {
		const f = await fixture();
		await setTokenRules(f, [
			{ program: "token-2022", mint: bytes(33) },
			{ program: "spl-token", mint: bytes(32), totalRawAmount: 100n },
			{ program: "spl-token", mint: bytes(31), totalRawAmount: 100n },
		]);
		f.policyData.writeBigUInt64LE(98n, 136);
		f.policyData.writeBigUInt64LE(97n, 144);
		const metadata = mockMetadata(f, async (keys) => {
			expect(keys.map((mint) => mint.toBase58())).toEqual(
				[31, 32, 33].map((n) => key(n).toBase58()),
			);
			return {
				context: { slot: 102n },
				value: [
					account(mintData(6), tokenProgram),
					account(mintData(9), tokenProgram),
					account(mintData(0, 166), token2022Program),
				],
			};
		});
		const result = await f.driver.getGrants!(f.state);
		expect(result).toMatchObject({
			observedSlot: "101",
			chainTime: "100",
			grants: [{ status: "active" }],
		});
		expect(result.grants[0]!.remainingTokens).toEqual(["98", "97", "0", "0", "0", "0", "0", "0"]);
		expect(result.grants[0]!.tokenDecimals).toEqual([6, 9, 0, null, null, null, null, null]);
		expect(metadata).toHaveBeenCalledOnce();
		expect(f.fetchBank.mock.instances[1]).toBe(f.fetchBank.mock.instances[0]);
		expect(f.sign).not.toHaveBeenCalled();
		expect(f.broadcast).not.toHaveBeenCalled();
	});
	it.each([
		["missing", null],
		["wrong owner", account(mintData(6), key(90))],
		["other token program", account(mintData(6), token2022Program)],
		["executable", account(mintData(6), tokenProgram, true)],
		["uninitialized", account(Buffer.alloc(82), tokenProgram)],
		[
			"invalid initialized flag",
			account(Buffer.from(mintData(6).map((value, i) => (i === 45 ? 2 : value))), tokenProgram),
		],
		["short mint", account(mintData(6).subarray(0, 81), tokenProgram)],
		[
			"invalid mint authority option",
			account(Buffer.from(mintData(6).map((value, i) => (i === 0 ? 2 : value))), tokenProgram),
		],
		[
			"invalid freeze authority option",
			account(Buffer.from(mintData(6).map((value, i) => (i === 46 ? 2 : value))), tokenProgram),
		],
		["oversized classic mint", account(mintData(6, 166), tokenProgram)],
	] as const)(
		"keeps %s mint decimals unavailable without changing verified evidence",
		async (_name, mint) => {
			const f = await fixture();
			await setTokenRules(f, [{ program: "spl-token", mint: bytes(31) }]);
			mockMetadata(f, async () => ({ context: { slot: 101n }, value: [mint] }));
			const before = f.policyData.subarray(200, 232).toString("hex");
			const result = await f.driver.getGrants!(f.state);
			expect(result.grants[0]).toMatchObject({
				status: "active",
				policyHash: before,
				tokenDecimals: Array(8).fill(null),
			});
		},
	);
	it.each([
		["base", mintData(9), 9],
		["extended", mintData(6, 234), 6],
		["short extension envelope", mintData(6, 165), null],
		["reserved multisig size", mintData(6, 355), null],
		[
			"holding account type",
			Buffer.from(mintData(6, 166).map((value, i) => (i === 165 ? 2 : value))),
			null,
		],
		[
			"nonzero mint padding",
			Buffer.from(mintData(6, 166).map((value, i) => (i === 100 ? 1 : value))),
			null,
		],
		[
			"truncated extension",
			Buffer.from(mintData(6, 170).map((value, i) => (i === 166 ? 18 : i === 168 ? 64 : value))),
			null,
		],
		[
			"duplicate extension",
			Buffer.from(mintData(6, 174).map((value, i) => (i === 166 || i === 170 ? 3 : value))),
			null,
		],
	] as const)("validates Token-2022 %s layout", async (_name, data, expected) => {
		const f = await fixture();
		await setTokenRules(f, [{ program: "token-2022", mint: bytes(31) }]);
		mockMetadata(f, async () => ({
			context: { slot: 101n },
			value: [account(data, token2022Program)],
		}));
		expect((await f.driver.getGrants!(f.state)).grants[0]!.tokenDecimals).toEqual([
			expected,
			null,
			null,
			null,
			null,
			null,
			null,
			null,
		]);
	});
	it("deduplicates an address across selected token programs but validates each rule's owner", async () => {
		const f = await fixture();
		await setTokenRules(f, [
			{ program: "token-2022", mint: bytes(31) },
			{ program: "spl-token", mint: bytes(31) },
		]);
		const metadata = mockMetadata(f, async (keys) => {
			expect(keys).toHaveLength(1);
			return { context: { slot: 101n }, value: [account(mintData(6), tokenProgram)] };
		});
		expect((await f.driver.getGrants!(f.state)).grants[0]!.tokenDecimals).toEqual([
			6,
			null,
			null,
			null,
			null,
			null,
			null,
			null,
		]);
		expect(metadata).toHaveBeenCalledOnce();
	});
	it.each(["rpc", "stale", "incomplete"] as const)(
		"preserves verified grants after %s metadata failure",
		async (failure) => {
			const f = await fixture();
			await setTokenRules(f, [{ program: "spl-token", mint: bytes(31) }]);
			mockMetadata(f, async () => {
				if (failure === "rpc") throw new Error("metadata unavailable");
				return {
					context: { slot: failure === "stale" ? 100n : 101n },
					value: failure === "incomplete" ? [] : [account(mintData(6), tokenProgram)],
				};
			});
			expect((await f.driver.getGrants!(f.state)).grants[0]).toMatchObject({
				status: "active",
				tokenDecimals: Array(8).fill(null),
			});
		},
	);
	it("returns verified grants at the deadline and ignores late metadata", async () => {
		const f = await fixture();
		await setTokenRules(f, [{ program: "spl-token", mint: bytes(31) }]);
		let resolveMetadata!: (value: unknown) => void;
		mockMetadata(
			f,
			() =>
				new Promise((resolve) => {
					resolveMetadata = resolve;
				}),
		);
		const result = await readAccountWalletPermissions(f.connection, f.state, 50);
		expect(result.grants[0]).toMatchObject({
			status: "active",
			tokenDecimals: Array(8).fill(null),
		});
		resolveMetadata({ context: { slot: 101n }, value: [account(mintData(6), tokenProgram)] });
		await Promise.resolve();
		expect(result.grants[0]!.tokenDecimals).toEqual(Array(8).fill(null));
	});
	it("deduplicates 48 by eight exact mint references into finalized batches of at most 100", async () => {
		const f = await fixture();
		const program = new PublicKey(f.state.programAddress);
		const wallet = new PublicKey(f.state.walletAddress);
		const records: typeof f.records = [];
		const bankAccounts = new Map<string, unknown>([
			[f.state.walletAddress, f.bank[0]],
			[SYSVAR_CLOCK_PUBKEY.toBase58(), f.bank[1]],
		]);
		const control = await sdk.derivePasskeyWalletPermissionAddresses({
			programAddress: program.toBytes(),
			walletAddress: wallet.toBytes(),
			signerAddress: key(23).toBytes(),
		});
		bankAccounts.set(new PublicKey(control.controlAddress).toBase58(), f.bank[2]);
		for (let index = 0; index < 48; index++) {
			const signer = key(50 + index);
			const addresses = await sdk.derivePasskeyWalletPermissionAddresses({
				programAddress: program.toBytes(),
				walletAddress: wallet.toBytes(),
				signerAddress: signer.toBytes(),
			});
			const rules = Array.from({ length: 8 }, (_, ruleIndex) => {
				const mint = Buffer.alloc(32, 150);
				// One mint shared by every policy and seven distinct mints per policy.
				mint.writeUInt32BE(ruleIndex === 0 ? 0 : 1 + index * 7 + ruleIndex - 1);
				return { program: "spl-token" as const, mint };
			});
			await setTokenRules(f, rules);
			const policyData = Buffer.from(f.policyData);
			policyData[10] = addresses.policyBump;
			policyData.set(signer.toBytes(), 56);
			const signerData = Buffer.from(f.signerData);
			signerData.set(addresses.policyAddress, 320);
			const policyAddress = new PublicKey(addresses.policyAddress);
			const policyAccount = account(policyData, program);
			records.push({ pubkey: policyAddress, account: policyAccount });
			bankAccounts.set(policyAddress.toBase58(), policyAccount);
			bankAccounts.set(signer.toBase58(), account(signerData, program));
		}
		f.setRecords(records);
		const metadata = vi.fn(async (keys: PublicKey[]) => ({
			context: { slot: 102n },
			value: keys.map(() => account(mintData(6), tokenProgram)),
		}));
		f.fetchBank.mockImplementation(async (keys, config) => {
			if (typeof config === "object" && config.minContextSlot === 100n) {
				expect(keys).toHaveLength(99);
				return {
					context: { slot: 101n },
					value: keys.map((address) => bankAccounts.get(address.toBase58()) ?? null),
				} as never;
			}
			expect(config).toEqual({ commitment: "finalized", minContextSlot: 101n });
			return (await metadata(keys)) as never;
		});
		const result = await f.driver.getGrants!(f.state);
		expect(result.grants).toHaveLength(48);
		for (const grant of result.grants) expect(grant.tokenDecimals).toEqual(Array(8).fill(6));
		expect(metadata.mock.calls.map(([keys]) => keys.length)).toEqual([100, 100, 100, 37]);
		const fetched = metadata.mock.calls.flatMap(([keys]) =>
			keys.map((address) => address.toBase58()),
		);
		expect(new Set(fetched).size).toBe(337);
		// A later batch failure discards metadata only, including earlier successful batches.
		metadata
			.mockImplementationOnce(async (keys) => ({
				context: { slot: 102n },
				value: keys.map(() => account(mintData(6), tokenProgram)),
			}))
			.mockRejectedValueOnce(new Error("metadata batch failed"));
		const failed = await f.driver.getGrants!(f.state);
		expect(failed.grants).toHaveLength(48);
		for (const grant of failed.grants) expect(grant.tokenDecimals).toEqual(Array(8).fill(null));
	});
	it("omits closed policies with valid retained signer, validates fresh empty wallets without control", async () => {
		const f = await fixture();
		f.bank[3] = null;
		expect((await f.driver.getGrants!(f.state)).grants).toEqual([]);
		f.setRecords([]);
		f.setBank([f.bank[0], f.bank[1], null]);
		expect((await f.driver.getGrants!(f.state)).grants).toEqual([]);
	});
	it.each([
		[
			"epoch",
			(f: Awaited<ReturnType<typeof fixture>>) => f.controlData.writeBigUInt64LE(1n, 48),
			"revoked",
		],
		[
			"pending",
			(f: Awaited<ReturnType<typeof fixture>>) => {
				f.signerData[10] = 0;
			},
			"pending",
		],
		[
			"start",
			(f: Awaited<ReturnType<typeof fixture>>) => f.clock.writeBigInt64LE(49n, 32),
			"not-started",
		],
		[
			"expiry",
			(f: Awaited<ReturnType<typeof fixture>>) => f.clock.writeBigInt64LE(200n, 32),
			"expired",
		],
		[
			"counter",
			(f: Awaited<ReturnType<typeof fixture>>) => f.policyData.writeBigUInt64LE(0n, 112),
			"exhausted",
		],
		[
			"native",
			(f: Awaited<ReturnType<typeof fixture>>) => f.policyData.writeBigUInt64LE(0n, 128),
			"exhausted",
		],
		[
			"nonce",
			(f: Awaited<ReturnType<typeof fixture>>) => f.parent.writeBigUInt64LE(maximum, 16),
			"unavailable",
		],
	] as const)("derives %s status from same bank", async (_name, mutate, status) => {
		const f = await fixture();
		mutate(f);
		expect((await f.driver.getGrants!(f.state)).grants[0]!.status).toBe(status);
	});
	it.each([
		[
			"hash",
			(f: Awaited<ReturnType<typeof fixture>>) => {
				f.policyData[200] = f.policyData[200]! ^ 1;
			},
		],
		[
			"parent",
			(f: Awaited<ReturnType<typeof fixture>>) => {
				f.signerData[288] = f.signerData[288]! ^ 1;
			},
		],
		[
			"domain",
			(f: Awaited<ReturnType<typeof fixture>>) => {
				f.signerData[24] = f.signerData[24]! ^ 1;
			},
		],
		[
			"pointer",
			(f: Awaited<ReturnType<typeof fixture>>) => {
				f.signerData[320] = f.signerData[320]! ^ 1;
			},
		],
		[
			"policy parent",
			(f: Awaited<ReturnType<typeof fixture>>) => {
				f.policyData[16] = f.policyData[16]! ^ 1;
			},
		],
		[
			"policy PDA bump",
			(f: Awaited<ReturnType<typeof fixture>>) => {
				f.policyData[10] = f.policyData[10]! ^ 1;
			},
		],
		[
			"owner",
			(f: Awaited<ReturnType<typeof fixture>>) => {
				f.bank[3] = { ...(f.bank[3] as object), owner: key(70) };
			},
		],
		[
			"executable",
			(f: Awaited<ReturnType<typeof fixture>>) => {
				f.bank[4] = { ...(f.bank[4] as object), executable: true };
			},
		],
		[
			"missing signer",
			(f: Awaited<ReturnType<typeof fixture>>) => {
				f.bank[4] = null;
			},
		],
		[
			"missing control",
			(f: Awaited<ReturnType<typeof fixture>>) => {
				f.bank[2] = null;
			},
		],
		[
			"root",
			(f: Awaited<ReturnType<typeof fixture>>) => {
				f.parent[384] = f.parent[384]! ^ 1;
			},
		],
		[
			"activation",
			(f: Awaited<ReturnType<typeof fixture>>) => {
				f.parent[13] = 0;
			},
		],
		["clock", (f: Awaited<ReturnType<typeof fixture>>) => f.clock.writeBigInt64LE(-1n, 32)],
		["clock slot", (f: Awaited<ReturnType<typeof fixture>>) => f.clock.writeBigUInt64LE(100n, 0)],
		[
			"control bump",
			(f: Awaited<ReturnType<typeof fixture>>) => {
				f.controlData[9] = f.controlData[9]! ^ 1;
			},
		],
		[
			"policy algorithm",
			(f: Awaited<ReturnType<typeof fixture>>) => {
				f.policyData[11] = 2;
			},
		],
		[
			"closed policy missing signer",
			(f: Awaited<ReturnType<typeof fixture>>) => {
				f.bank[3] = null;
				f.bank[4] = null;
			},
		],
		[
			"Clock owner",
			(f: Awaited<ReturnType<typeof fixture>>) => {
				f.bank[1] = { ...(f.bank[1] as object), owner: key(70) };
			},
		],
	] as const)("fails whole read for %s", async (_name, mutate) => {
		const f = await fixture();
		mutate(f);
		await expect(f.driver.getGrants!(f.state)).rejects.toThrow();
	});

	it.each([31n, 32n])(
		"allows explicitly configured hosted Surfpool Clock difference %s",
		async (difference) => {
			const f = await fixture(sdk.PasskeyWalletAlgorithm.MlDsa44, {
				rpcUrl: "http://test-surfpool.railway.internal:8080/rpc",
				permissionClockMode: "surfpool",
			});
			f.clock.writeBigUInt64LE(101n + difference, 0);
			expect((await f.driver.getGrants!(f.state)).grants[0]!.status).toBe("active");
		},
	);
	it.each([33n, -1n])(
		"rejects configured hosted Surfpool Clock difference %s",
		async (difference) => {
			const f = await fixture(sdk.PasskeyWalletAlgorithm.Es256, {
				rpcUrl: "http://test-surfpool.railway.internal:8080/rpc",
				permissionClockMode: "surfpool",
			});
			f.clock.writeBigUInt64LE(101n + difference, 0);
			await expect(f.driver.getGrants!(f.state)).rejects.toThrow("Clock slot");
		},
	);
	it.each([
		"EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
		"4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
		"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
	])("rejects a public genesis even with configured Surfpool mode (%s)", async (genesisHash) => {
		const f = await fixture(sdk.PasskeyWalletAlgorithm.Es256, {
			rpcUrl: "http://test-surfpool.railway.internal:8080/rpc",
			genesisHash,
			permissionClockMode: "surfpool",
		});
		f.clock.writeBigUInt64LE(132n, 0);
		await expect(f.driver.getGrants!(f.state)).rejects.toThrow("Clock slot");
	});
	it("requires matching trusted RPC and genesis even with configured Surfpool mode", async () => {
		const f = await fixture(sdk.PasskeyWalletAlgorithm.Es256, {
			rpcUrl: "http://test-surfpool.railway.internal:8080/rpc",
		});
		f.clock.writeBigUInt64LE(132n, 0);
		for (const binding of [
			{ rpcUrl: "http://other.internal:8080/rpc", genesisHash: f.state.genesisHash },
			{ rpcUrl: f.state.rpcUrl, genesisHash: key(70).toBase58() },
		]) {
			await expect(
				readAccountWalletPermissions(f.connection, f.state, 15000, {
					...binding,
					permissionClockMode: "surfpool",
				}),
			).rejects.toThrow("Clock slot");
		}
		await expect(
			f.driver.getGrants!({
				...f.state,
				permissionClockMode: "surfpool",
			} as AccountWalletChainState),
		).rejects.toThrow("Clock slot");
	});
	it.each([
		"http://user@test-surfpool.railway.internal:8080/rpc",
		"http://user:password@test-surfpool.railway.internal:8080/rpc",
		"http://test-surfpool.railway.internal:8080/rpc#fragment",
	])("rejects Surfpool Clock allowance for URL credentials or fragment (%s)", async (rpcUrl) => {
		const f = await fixture(sdk.PasskeyWalletAlgorithm.Es256, {
			rpcUrl,
			permissionClockMode: "surfpool",
		});
		f.clock.writeBigUInt64LE(132n, 0);
		await expect(f.driver.getGrants!(f.state)).rejects.toThrow("Clock slot");
	});
	it.each([31n, 32n])("allows trusted offline loopback Clock difference %s", async (difference) => {
		const f = await fixture();
		f.clock.writeBigUInt64LE(101n + difference, 0);
		expect(await f.driver.getGrants!(f.state)).toMatchObject({
			observedSlot: "101",
			chainTime: "100",
			grants: [{ status: "active" }],
		});
	});
	it.each([33n, -1n, -31n, -32n, -33n])(
		"rejects offline loopback Clock difference %s beyond the bound",
		async (difference) => {
			const f = await fixture();
			f.clock.writeBigUInt64LE(101n + difference, 0);
			await expect(f.driver.getGrants!(f.state)).rejects.toThrow("Clock slot");
		},
	);
	it.each([
		{ rpcUrl: "https://rpc.example.test/offline" },
		{ rpcUrl: "http://localhost.evil.test:8899" },
		{ genesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" },
		{ genesisHash: "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY" },
		{ genesisHash: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" },
	])(
		"keeps exact Clock matching for public genesis or non-loopback RPC (%j)",
		async (deployment) => {
			const f = await fixture(sdk.PasskeyWalletAlgorithm.Es256, deployment);
			f.clock.writeBigUInt64LE(132n, 0);
			await expect(f.driver.getGrants!(f.state)).rejects.toThrow("Clock slot");
			f.clock.writeBigUInt64LE(100n, 0);
			await expect(f.driver.getGrants!(f.state)).rejects.toThrow("Clock slot");
			f.clock.writeBigUInt64LE(101n, 0);
			expect((await f.driver.getGrants!(f.state)).grants[0]!.status).toBe("active");
		},
	);
	it("requires explicit matching trusted deployment for the Localnet Clock allowance", async () => {
		const f = await fixture();
		f.clock.writeBigUInt64LE(132n, 0);
		await expect(readAccountWalletPermissions(f.connection, f.state)).rejects.toThrow("Clock slot");
		await expect(
			readAccountWalletPermissions(f.connection, f.state, 15000, {
				rpcUrl: "http://localhost:8899",
				genesisHash: f.state.genesisHash,
			}),
		).rejects.toThrow("Clock slot");
		await expect(
			readAccountWalletPermissions(f.connection, f.state, 15000, {
				rpcUrl: f.state.rpcUrl,
				genesisHash: key(70).toBase58(),
			}),
		).rejects.toThrow("Clock slot");
	});
	it("rejects stale banks, noncanonical discovery, duplicates and excess records", async () => {
		const f = await fixture();
		f.fetchBank.mockResolvedValueOnce({ context: { slot: 99n }, value: f.bank } as never);
		await expect(f.driver.getGrants!(f.state)).rejects.toThrow("Stale");
		f.setRecords([{ ...f.records[0]!, pubkey: key(71) }]);
		await expect(f.driver.getGrants!(f.state)).rejects.toThrow("Noncanonical");
		f.setRecords([f.records[0]!, f.records[0]!]);
		await expect(f.driver.getGrants!(f.state)).rejects.toThrow("duplicate");
		f.setRecords(Array(49).fill(f.records[0]!));
		await expect(f.driver.getGrants!(f.state)).rejects.toThrow("48");
	});
	it("reads grants without querying genesis and preserves trusted config", async () => {
		const f = await fixture();
		f.genesisCall.mockRejectedValue(new Error("Genesis RPC must not be used"));
		await f.driver.getGrants!(f.state);
		expect(f.genesisCall).not.toHaveBeenCalled();
		await expect(
			f.driver.getGrants!({ ...f.state, rpcUrl: "https://attacker.invalid" }),
		).rejects.toThrow("binding mismatch");
	});

	it("requires executable program loader evidence and exact derived vault", async () => {
		const f = await fixture();
		vi.mocked(Connection.prototype.getAccountInfo).mockResolvedValueOnce({
			owner: key(70),
			executable: true,
			data: Buffer.alloc(36),
			lamports: 1n,
		} as never);
		await expect(f.driver.getGrants!(f.state)).rejects.toThrow("owned by the upgradeable loader");
		await expect(
			f.driver.getGrants!({ ...f.state, vaultAddress: key(70).toBase58() }),
		).rejects.toThrow("vault binding mismatch");
	});
	it("uses explicit status precedence and keeps unlimited financial permissions usable", async () => {
		const f = await fixture();
		const decoded = await sdk.decodePasskeyWalletPermissionState(f.policyData, {
			programAddress: new PublicKey(f.state.programAddress).toBytes(),
			walletAddress: new PublicKey(f.state.walletAddress).toBytes(),
			signerAddress: key(23).toBytes(),
			policyAddress: f.records[0]!.pubkey.toBytes(),
			controlAddress: new PublicKey(
				(await f.driver.getGrants!(f.state)).grants[0]!.controlAddress,
			).toBytes(),
			signerData: f.signerData,
			controlData: f.controlData,
		});
		expect(
			accountWalletPermissionStatus(
				{ ...decoded, status: "revoked" },
				"pending",
				1n,
				300n,
				maximum,
			),
		).toBe("revoked");
		expect(accountWalletPermissionStatus(decoded, "pending", 0n, 300n, maximum)).toBe("pending");
		expect(
			accountWalletPermissionStatus(
				{ ...decoded, remainingNative: 0n },
				"active",
				0n,
				300n,
				maximum,
			),
		).toBe("expired");
		expect(
			accountWalletPermissionStatus(
				{ ...decoded, remainingNative: 0n },
				"active",
				0n,
				100n,
				maximum,
			),
		).toBe("exhausted");
		for (const policy of [
			sdk.permissions.fullExecution({ validUntil: 200n }),
			sdk.permissions.transfers({ validUntil: 200n, nativeSol: sdk.unlimited() }),
			sdk.permissions.transfers({
				validUntil: 200n,
				tokens: sdk.allSupportedMints({ programs: ["spl-token"] }),
			}),
			sdk.permissions.transfers({
				validUntil: 200n,
				tokens: sdk.exactMints([{ program: "spl-token", mint: bytes(9) }]),
			}),
		])
			expect(
				accountWalletPermissionStatus(
					{
						...decoded,
						policy,
						remainingTransactions: null,
						remainingInstructions: null,
						remainingNative: 0n,
					},
					"active",
					0n,
					100n,
					1n,
				),
			).toBe("active");
	});

	it("rejects a grant read for a different program without routing or RPC", async () => {
		const f = await fixture();
		const createChain = vi.fn(createAccountWalletChain);
		const runtime = accountWalletRuntimeFromEnvironment(
			{
				VEGAKEY_ACCOUNT_WALLET_RPC_URL: f.state.rpcUrl,
				VEGAKEY_ACCOUNT_WALLET_PROGRAM_ADDRESS: key(25).toBase58(),
				VEGAKEY_ACCOUNT_WALLET_GENESIS_HASH: f.state.genesisHash,
				VEGAKEY_ACCOUNT_WALLET_DOMAIN: f.state.domain,
				VEGAKEY_ACCOUNT_WALLET_PAYER_SEED: "ab".repeat(32),
				VEGAKEY_ACCOUNT_WALLET_PROOF_TRANSPORT: "inline",
			},
			false,
			{
				readKey: vi.fn(),
				getGenesisHash: vi.fn(async () => f.state.genesisHash),
				createSponsorship: vi.fn(),
				createSend: vi.fn(),
				createChain,
			},
		);
		const driver = await runtime.chain();
		vi.mocked(Connection.prototype.getAccountInfo).mockClear();
		await expect(driver.getGrants!(f.state)).rejects.toThrow("deployment binding mismatch");
		await expect(driver.getGrants!(f.state, { displayMetadata: "none" })).rejects.toThrow(
			"deployment binding mismatch",
		);
		expect(createChain).toHaveBeenCalledOnce();
		expect(Connection.prototype.getAccountInfo).not.toHaveBeenCalled();
		expect(f.discover).not.toHaveBeenCalled();
	});

	it("bounds stalled RPC reads", async () => {
		const f = await fixture();
		f.discover.mockImplementation(() => new Promise(() => {}));
		await expect(readAccountWalletPermissions(f.connection, f.state, 10)).rejects.toMatchObject({
			name: "TimeoutError",
		});
	});
});
