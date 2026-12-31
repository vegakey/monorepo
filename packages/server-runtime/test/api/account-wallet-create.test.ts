import { afterEach, describe, expect, it, vi } from "vitest";
import {
	Keypair,
	PublicKey,
	SystemProgram,
	SYSVAR_INSTRUCTIONS_PUBKEY,
	Connection,
	VersionedTransaction,
	TransactionMessage,
	type TransactionInstruction,
} from "@solana/web3.js";
import {
	createAccountWalletSendDriver,
	createAccountWalletSend,
	accountWalletCreatedGrant,
	AccountWalletFreshApprovalRequired,
	type AccountWalletSendState,
	type AccountWalletSendIntent,
	type AccountWalletSendTransport,
	type AccountWalletSendTransaction,
} from "../../src/api/auth/account-wallet-send";
import type { AccountWalletPermissionSnapshot } from "../../src/api/auth/account-wallet-permissions";
import { createNativePasskeyFixture, NATIVE_ORIGIN, NATIVE_RP } from "./native-passkey-fixture";
import * as sdk from "../../../sdk/src/passkey-wallet";
import * as chainModule from "../../src/api/auth/account-wallet-chain";
import * as permissionsModule from "../../src/api/auth/account-wallet-permissions";
vi.mock("@vegakey/sdk/passkey-wallet", async () => import("../../../sdk/src/passkey-wallet"));
afterEach(() => vi.restoreAllMocks());
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

async function fixture(algorithm: "es256" | "ml-dsa-44" = "es256") {
	const root = createNativePasskeyFixture(algorithm),
		agent = createNativePasskeyFixture("es256");
	const [wallet, program, payer] = await Promise.all(
		Array.from({ length: 3 }, () => Keypair.generate()),
	);
	const state: AccountWalletSendState = {
		algorithm,
		proofTransport: "inline",
		walletAddress: wallet!.publicKey.toBase58(),
		vaultAddress: (await Keypair.generate()).publicKey.toBase58(),
		programAddress: program!.publicKey.toBase58(),
		payerAddress: payer!.publicKey.toBase58(),
		rawPublicKeyBase64: b64(root.publicKey),
		domain: b64(new Uint8Array(32).fill(2)),
		rpId: NATIVE_RP,
		origins: [NATIVE_ORIGIN],
		genesisHash: program!.publicKey.toBase58(),
		rpcUrl: "http://127.0.0.1:8899",
	};
	const policy = sdk.permissions.transfers({
		validFrom: 1000n,
		validUntil: 2000n,
		maxTransactions: 5,
		nativeSol: { total: 99n },
	});
	const input = {
		publicKey: b64(agent.publicKey),
		policyBase64: b64(sdk.encodePasskeyWalletPermissionPolicy(policy)),
		origin: NATIVE_ORIGIN,
	};
	let nonce = 1n,
		chainTime = 1000n,
		failBroadcast = false,
		applyEnrollment = true,
		finalizedSlot: string | null = "20";
	const snapshot: AccountWalletPermissionSnapshot = {
		observedSlot: "20",
		chainTime: "1000",
		grants: [],
	};
	let durable: AccountWalletSendIntent;
	const built: {
		record: AccountWalletSendTransaction;
		instructions: TransactionInstruction[];
		signers: Keypair[];
	}[] = [];
	const broadcasts: AccountWalletSendTransaction[] = [];
	const statuses = new Map<string, "pending" | "confirmed" | "failed" | "expired">();
	const transport: AccountWalletSendTransport = {
		payerAddress: payer!.publicKey,
		readState: vi.fn(async () => ({ nonce, ownerSequence: nonce, chainTime })),
		readPermissions: vi.fn(async () => structuredClone(snapshot)),
		getSignerRent: vi.fn(async () => 1234n),
		finalizedSignatureSlot: vi.fn(async () => finalizedSlot),
		build: vi.fn(async (instructions, signers) => {
			expect(durable.authorizationBase64).toBeTruthy();
			expect(durable.nativeAssertionHash).toBeTruthy();
			const record = {
				signature: `sig-${built.length}`,
				wireBase64: b64(Uint8Array.of(built.length)),
				lastValidBlockHeight: "100",
			};
			built.push({ record, instructions, signers });
			return record;
		}),
		reconcile: vi.fn(async (record) => statuses.get(record.signature) ?? "pending"),
		broadcast: vi.fn(async (record) => {
			expect(
				durable.journal.find((entry) => entry.transaction.signature === record.signature)
					?.transaction,
			).toEqual(record);
			broadcasts.push(structuredClone(record));
			if (failBroadcast) throw new Error("Unknown broadcast");
			statuses.set(record.signature, "confirmed");
			if (
				built
					.find((entry) => entry.record.signature === record.signature)!
					.instructions.some(
						(ix) => ix.programId.equals(program!.publicKey) && (ix.data[0]! & 127) === 18,
					)
			) {
				nonce++;
				if (applyEnrollment)
					snapshot.grants = [
						{
							...accountWalletCreatedGrant(durable),
							grantId: durable.nonce,
							algorithm: sdk.PasskeyWalletAlgorithm.Es256,
							signerStatus: "pending",
							grantStatus: "active",
						} as never,
					];
			}
		}),
	};
	const driver = createAccountWalletSendDriver({
		permissionVersion: 3,
		transport: () => transport,
	});
	const prepared = await driver.prepareCreate(state, input);
	const response = root.authentication(prepared.challenge);
	const save = vi.fn(async (intent: AccountWalletSendIntent) => {
		durable = structuredClone(intent);
	});
	return {
		state,
		input,
		policy,
		root,
		payer: payer!,
		driver,
		prepared,
		response,
		save,
		built,
		broadcasts,
		statuses,
		snapshot,
		transport,
		get durable() {
			return durable!;
		},
		setFailure(value: boolean) {
			failBroadcast = value;
		},
		setNonce(value: bigint) {
			nonce = value;
		},
		setTime(value: bigint) {
			chainTime = value;
		},
		setApply(value: boolean) {
			applyEnrollment = value;
		},
		setFinality(value: string | null) {
			finalizedSlot = value;
		},
	};
}

describe("durable root-approved agent enrollment", () => {
	it.each(["es256", "ml-dsa-44"] as const)(
		"allocates and enrolls atomically with %s root and inline proof",
		async (algorithm) => {
			const f = await fixture(algorithm);
			const record = f.prepared.intent.create!;
			expect(f.prepared.challenge).toBe(
				Buffer.from(
					await sdk.createPasskeyWalletChallenge({
						programAddress: new PublicKey(f.state.programAddress).toBytes(),
						walletAddress: new PublicKey(f.state.walletAddress).toBytes(),
						domain: Buffer.from(f.state.domain, "base64"),
						nonce: 1n,
						expiry: 1300n,
						kind: 18,
						action: sdk.encodePasskeyWalletEnrollScopedSignerAction({
							signerAddress: new PublicKey(record.signerAddress).toBytes(),
							grantId: 1n,
							algorithm: sdk.PasskeyWalletAlgorithm.Es256,
							publicKey: Buffer.from(f.input.publicKey, "base64"),
							policy: f.policy,
						}),
					}),
				).toString("base64url"),
			);
			expect(
				await f.driver.executeCreate(f.state, f.prepared.intent, f.response, f.save),
			).toMatchObject({ status: "confirmed", finalizedSlot: "20" });
			const execute = f.built.at(-1)!;
			expect(execute.instructions[0]!.programId.equals(SystemProgram.programId)).toBe(true);
			expect(Buffer.from(execute.instructions[0]!.data).readBigUInt64LE(4)).toBe(1234n);
			expect(Buffer.from(execute.instructions[0]!.data).readBigUInt64LE(12)).toBe(
				BigInt(sdk.getPasskeyWalletAlgorithmAdapter(sdk.PasskeyWalletAlgorithm.Es256).accountSize),
			);
			expect(execute.signers.map((key) => key.publicKey.toBase58())).toEqual([
				record.signerAddress,
			]);
			const enrollment = execute.instructions.at(-1)!;
			expect(enrollment.data[0]).toBe(146);
			expect(
				enrollment.keys.find((key) => key.pubkey.toBase58() === record.signerAddress),
			).toMatchObject({ isSigner: true, isWritable: true });
			if (algorithm === "es256")
				expect(enrollment.keys.some((key) => key.pubkey.equals(SYSVAR_INSTRUCTIONS_PUBKEY))).toBe(
					true,
				);
			expect(f.snapshot.grants[0]!.signerStatus).toBe("pending");
			expect(accountWalletCreatedGrant(f.durable)).toEqual({
				publicKey: f.input.publicKey,
				signerAddress: record.signerAddress,
				policyAddress: record.policyAddress,
				policyBase64: f.input.policyBase64,
				policyHash: record.policyHash,
			});
		},
	);

	it("retains exact inline wire across unknown broadcast and expired approval", async () => {
		const f = await fixture();
		f.setFailure(true);
		const pending = await f.driver.executeCreate(f.state, f.prepared.intent, f.response, f.save);
		const retained = structuredClone(f.durable);
		f.setTime(5000n);
		f.snapshot.chainTime = "5000";
		expect((await f.driver.reconcileCreate(f.state, retained)).status).toBe("pending");
		expect(await f.driver.executeCreate(f.state, retained, f.response, f.save)).toEqual(pending);
		expect(f.built).toHaveLength(1);
		expect(f.broadcasts).toHaveLength(2);
		expect(f.broadcasts[1]).toEqual(f.broadcasts[0]);
	});

	it.each([
		["state", undefined],
		["state", "payload"],
		["intent", undefined],
		["intent", "payload"],
	] as const)(
		"preserves retained enrollment without replay when %s proof transport is %s",
		async (owner, proofTransport) => {
			const f = await fixture();
			f.setFailure(true);
			await f.driver.executeCreate(f.state, f.prepared.intent, f.response, f.save);
			const state = structuredClone(f.state);
			const intent = structuredClone(f.durable);
			const legacy = owner === "state" ? state : intent;
			if (proofTransport === undefined) delete legacy.proofTransport;
			else Object.assign(legacy, { proofTransport });
			const retained = structuredClone(intent);
			const retainedState = structuredClone(state);
			vi.clearAllMocks();
			const error = new chainModule.AccountWalletUnsupportedJournalError(
				"This retained wallet operation does not use inline proofs. Keep its transaction journal and resolve its outcome before requesting a new approval.",
			);
			for (const operation of [
				() => f.driver.reconcileCreate(state, intent),
				() => f.driver.executeCreate(state, intent, f.response, f.save),
			]) {
				const rejected = await operation().catch((cause: unknown) => cause);
				expect(rejected).toEqual(error);
				expect(rejected).not.toBeInstanceOf(AccountWalletFreshApprovalRequired);
			}
			expect(intent).toEqual(retained);
			expect(state).toEqual(retainedState);
			expect(f.durable.journal).toEqual(retained.journal);
			expect(f.transport.readState).not.toHaveBeenCalled();
			expect(f.transport.readPermissions).not.toHaveBeenCalled();
			expect(f.transport.reconcile).not.toHaveBeenCalled();
			expect(f.transport.build).not.toHaveBeenCalled();
			expect(f.transport.broadcast).not.toHaveBeenCalled();
			expect(f.save).not.toHaveBeenCalled();
			expect(f.built).toHaveLength(1);
			expect(f.broadcasts).toHaveLength(1);
		},
	);

	it.each([
		"policyBase64",
		"publicKey",
		"signerAddress",
		"policyAddress",
		"recordRentLamports",
	] as const)("rejects changed %s before signing", async (field) => {
		const f = await fixture();
		const changed = structuredClone(f.prepared.intent);
		changed.create![field] += "x";
		await expect(f.driver.executeCreate(f.state, changed, f.response, f.save)).rejects.toThrow();
		expect(f.built).toEqual([]);
	});
	it("rejects cross-action mutation and changed native proof before another wire", async () => {
		const f = await fixture();
		const changed = { ...f.prepared.intent, action: "send" as const };
		await expect(f.driver.executeSend(f.state, changed, f.response, f.save)).rejects.toThrow();
		await expect(
			f.driver.executeRevoke(f.state, f.prepared.intent, f.response, f.save),
		).rejects.toThrow();
		f.setFailure(true);
		await f.driver.executeCreate(f.state, f.prepared.intent, f.response, f.save);
		await expect(
			f.driver.executeCreate(
				f.state,
				f.durable,
				f.root.authentication(f.prepared.challenge, { counter: 2 }),
				f.save,
			),
		).rejects.toThrow("native approval changed");
		expect(f.built).toHaveLength(1);
	});
	it.each(["slot", "missing", "policy", "status", "finality"])(
		"requires exact finalized enrollment evidence: %s",
		async (bad) => {
			const f = await fixture();
			f.setFailure(true);
			const pending = await f.driver.executeCreate(f.state, f.prepared.intent, f.response, f.save);
			f.setNonce(2n);
			f.statuses.set(pending.signature!, "confirmed");
			f.snapshot.grants = [
				{
					...accountWalletCreatedGrant(f.durable),
					grantId: "1",
					algorithm: sdk.PasskeyWalletAlgorithm.Es256,
					signerStatus: "pending",
					grantStatus: "active",
				} as never,
			];
			if (bad === "slot") f.snapshot.observedSlot = "19";
			if (bad === "missing") f.snapshot.grants = [];
			if (bad === "policy") f.snapshot.grants[0]!.policyHash = "00".repeat(32);
			if (bad === "status") f.snapshot.grants[0]!.signerStatus = "revoked";
			if (bad === "finality") f.setFinality(null);
			await expect(f.driver.reconcileCreate(f.state, f.durable)).rejects.toThrow();
			expect(f.built).toHaveLength(1);
			expect(f.broadcasts).toHaveLength(1);
		},
	);
	it("resolves a finalized exact enrollment without another allocation", async () => {
		const f = await fixture();
		await f.driver.executeCreate(f.state, f.prepared.intent, f.response, f.save);
		expect((await f.driver.reconcileCreate(f.state, f.durable)).status).toBe("confirmed");
		expect(f.built).toHaveLength(1);
		expect(f.broadcasts).toHaveLength(1);
	});
	it.each(["failed", "expired"] as const)(
		"requires fresh approval after terminal %s execution",
		async (outcome) => {
			const f = await fixture();
			f.setFailure(true);
			const pending = await f.driver.executeCreate(f.state, f.prepared.intent, f.response, f.save);
			f.statuses.set(pending.signature!, outcome);
			await expect(
				f.driver.executeCreate(f.state, f.durable, f.response, f.save),
			).rejects.toBeInstanceOf(AccountWalletFreshApprovalRequired);
			expect(f.built).toHaveLength(1);
			expect(f.broadcasts).toHaveLength(1);
		},
	);
	it.each([
		"full",
		"unlimited-transactions",
		"expired",
		"too-long",
		"invalid-clock",
		"noncanonical-policy",
		"noncanonical-key",
		"invalid-point",
	])("rejects unsafe or invalid policy/key: %s", async (bad) => {
		const f = await fixture();
		let policy = f.policy;
		if (bad === "full")
			policy = sdk.permissions.fullExecution({
				validUntil: 2000n,
				maxTransactions: 5,
			});
		if (bad === "unlimited-transactions") policy = { ...policy, maxTransactions: 0n };
		if (bad === "expired") policy = { ...policy, validFrom: 0n, validUntil: 1000n };
		if (bad === "too-long") policy = { ...policy, validUntil: 1000n + 30n * 86400n + 1n };
		const input = {
			...f.input,
			policyBase64: b64(sdk.encodePasskeyWalletPermissionPolicy(policy)),
		};
		if (bad === "invalid-clock") f.snapshot.chainTime = "-1";
		if (bad === "noncanonical-policy") input.policyBase64 += "\n";
		if (bad === "noncanonical-key") input.publicKey += "\n";
		if (bad === "invalid-point")
			input.publicKey = b64(Buffer.concat([Buffer.from([2]), Buffer.alloc(32, 255)]));
		await expect(f.driver.prepareCreate(f.state, input)).rejects.toThrow();
		expect(f.built).toEqual([]);
	});
	it("accepts trusted programs with finite common limits and no financial cap", async () => {
		const f = await fixture();
		const policy = sdk.permissions.trustedPrograms({
			validUntil: 2000n,
			maxTransactions: 3,
			rules: [
				{
					program: new PublicKey(f.state.programAddress).toBytes(),
					instructionPrefix: Uint8Array.of(9),
				},
			],
		});
		const result = await f.driver.prepareCreate(f.state, {
			...f.input,
			policyBase64: b64(sdk.encodePasskeyWalletPermissionPolicy(policy)),
		});
		expect(
			sdk.decodePasskeyWalletPermissionPolicy(
				Buffer.from(result.intent.create!.policyBase64, "base64"),
			).mode,
		).toBe("trusted-programs");
	});
});

/** Exercise the real v1 message reconstruction and all Ed25519 signatures. Authority
 * readers have separate finalized-bank tests; this fixture isolates the signed journal. */
async function concreteFixture(
	sponsor?: (wire: Uint8Array, payer: Keypair) => Promise<Uint8Array>,
) {
	const f = await fixture();
	vi.spyOn(chainModule, "assertAccountWalletChainDeployment").mockResolvedValue();
	vi.spyOn(chainModule, "validateAccountWalletChainDeployment").mockReturnValue();
	vi.spyOn(chainModule, "validateAccountWalletChainState").mockResolvedValue({
		nonce: 1n,
	} as never);
	vi.spyOn(permissionsModule, "readAccountWalletPermissions").mockImplementation(async () =>
		structuredClone(f.snapshot),
	);
	const clock = Buffer.alloc(40);
	clock.writeBigInt64LE(1000n, 32);
	vi.spyOn(Connection.prototype, "getAccountInfo").mockResolvedValue({
		data: clock,
		owner: new PublicKey("Sysvar1111111111111111111111111111111111111"),
		executable: false,
		lamports: 1n,
	} as never);
	vi.spyOn(Connection.prototype, "getAccountInfoAndContext").mockImplementation(
		async (key, config) =>
			({
				context: { slot: 200n },
				value: await Connection.prototype.getAccountInfo(key, config),
			}) as never,
	);
	vi.spyOn(Connection.prototype, "getMinimumBalanceForRentExemption").mockResolvedValue(
		1234n as never,
	);
	vi.spyOn(Connection.prototype, "getMultipleAccountsInfoAndContext").mockImplementation(
		async (keys, config) =>
			({
				context: { slot: 200n },
				value: await Promise.all(
					keys.map((key) => Connection.prototype.getAccountInfo(key, config)),
				),
			}) as never,
	);
	const latest = vi.spyOn(Connection.prototype, "getLatestBlockhashAndContext").mockResolvedValue({
		context: { slot: 200n },
		value: { blockhash: f.state.programAddress, lastValidBlockHeight: 123n },
	} as never);
	vi.spyOn(Connection.prototype, "getSignatureStatuses").mockResolvedValue({
		context: { slot: 20n },
		value: [null],
	} as never);
	vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
		const request = JSON.parse(String(init?.body));
		expect(request.method).toBe("getBlockHeight");
		return Response.json({ jsonrpc: "2.0", id: request.id, result: 1 });
	});
	let durable: AccountWalletSendIntent;
	const sent: Uint8Array[] = [];
	vi.spyOn(Connection.prototype, "sendRawTransaction").mockImplementation(async (wire) => {
		expect(durable.journal.at(-1)!.transaction.wireBase64).toBe(b64(Uint8Array.from(wire)));
		sent.push(Uint8Array.from(wire));
		throw new Error("Unknown submission");
	});
	const driver = createAccountWalletSend({
		permissionVersion: 3,
		rpcUrl: f.state.rpcUrl,
		genesisHash: f.state.genesisHash,
		programAddress: f.state.programAddress,
		domain: f.state.domain,
		proofTransport: "inline",
		...(sponsor
			? {
					sponsor: {
						address: f.payer.publicKey.toBase58(),
						signTransaction: (wire: Uint8Array) => sponsor(wire, f.payer),
					},
				}
			: { payer: f.payer }),
	});
	const prepared = await driver.prepareCreate!(f.state, f.input);
	const response = f.root.authentication(prepared.challenge);
	const save = async (next: AccountWalletSendIntent) => {
		durable = structuredClone(next);
	};
	return {
		...f,
		driver,
		prepared,
		response,
		save,
		latest,
		sent,
		get retained() {
			return durable!;
		},
	};
}

function base58(value: Uint8Array): string {
	const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
	let number = 0n,
		result = "";
	for (const byte of value) number = number * 256n + BigInt(byte);
	while (number) {
		result = alphabet[Number(number % 58n)]! + result;
		number /= 58n;
	}
	for (const byte of value) {
		if (byte) break;
		result = `1${result}`;
	}
	return result;
}

describe("agent enrollment signed-wire recovery", () => {
	it("replays the exact v1 allocation and root authorization after reconstruction", async () => {
		const f = await concreteFixture();
		await f.driver.executeCreate!(f.state, f.prepared.intent, f.response, f.save);
		const retained = structuredClone(f.retained);
		expect((await f.driver.reconcileCreate!(f.state, retained)).status).toBe("pending");
		await f.driver.executeCreate!(f.state, retained, f.response, f.save);
		expect(f.latest).toHaveBeenCalledTimes(1);
		expect(f.sent).toHaveLength(2);
		expect(f.sent[1]).toEqual(f.sent[0]);
		const tx = VersionedTransaction.deserialize(f.sent[0]!);
		expect(tx.version).toBe(1);
		expect(
			tx.message.staticAccountKeys
				.slice(0, tx.message.header.numRequiredSignatures)
				.map((key) => key.toBase58()),
		).toEqual([f.state.payerAddress, retained.create!.signerAddress]);
		const instructions = TransactionMessage.decompile(tx.message).instructions;
		expect(instructions).toHaveLength(3);
		expect(instructions[0]!.programId.equals(SystemProgram.programId)).toBe(true);
		expect(instructions.at(-1)!.data[0]).toBe(146);
	});
	it.each(["rent", "policy", "version"] as const)(
		"rejects a validly re-signed journal with altered %s",
		async (bad) => {
			const f = await concreteFixture();
			await f.driver.executeCreate!(f.state, f.prepared.intent, f.response, f.save);
			const retained = structuredClone(f.retained),
				record = retained.journal[0]!.transaction;
			let tx = VersionedTransaction.deserialize(Buffer.from(record.wireBase64, "base64"));
			if (bad === "rent") tx.message.compiledInstructions[0]!.data[4]! ^= 1;
			if (bad === "policy")
				tx.message.staticAccountKeys[
					tx.message.staticAccountKeys.findIndex(
						(key) => key.toBase58() === retained.create!.policyAddress,
					)
				] = (await Keypair.generate()).publicKey;
			if (bad === "version")
				tx = new VersionedTransaction(
					TransactionMessage.decompile(tx.message).compileToV0Message(),
				);
			await tx.sign([
				f.payer,
				await Keypair.fromSecretKey(Buffer.from(retained.create!.recordSecretBase64, "base64")),
			]);
			record.wireBase64 = b64(tx.serialize());
			record.signature = base58(tx.signatures[0]!);
			await expect(f.driver.executeCreate!(f.state, retained, f.response, f.save)).rejects.toThrow(
				bad === "version" ? "v1" : "message",
			);
			expect(f.sent).toHaveLength(1);
			expect(f.latest).toHaveBeenCalledTimes(1);
		},
	);
	it("allows a sponsor to add only its payer signature, preserving the record signature", async () => {
		const sponsor = vi.fn(async (wire: Uint8Array, payer: Keypair) => {
			const tx = VersionedTransaction.deserialize(wire);
			expect(tx.signatures[0]!.some(Boolean)).toBe(false);
			expect(tx.signatures[1]!.some(Boolean)).toBe(true);
			const recordSignature = tx.signatures[1]!.slice(),
				message = tx.message.serialize();
			await tx.sign([payer]);
			expect(tx.signatures[1]).toEqual(recordSignature);
			expect(tx.message.serialize()).toEqual(message);
			return tx.serialize();
		});
		const f = await concreteFixture(sponsor);
		await f.driver.executeCreate!(f.state, f.prepared.intent, f.response, f.save);
		expect(sponsor).toHaveBeenCalledTimes(1);
		expect(f.sent).toHaveLength(1);
	});
	it("rejects a sponsor changing allocation rent before journaling or broadcast", async () => {
		const sponsor = vi.fn(async (wire: Uint8Array, payer: Keypair) => {
			const tx = VersionedTransaction.deserialize(wire);
			tx.message.compiledInstructions[0]!.data[4]! ^= 1;
			await tx.sign([payer]);
			return tx.serialize();
		});
		const f = await concreteFixture(sponsor);
		await expect(
			f.driver.executeCreate!(f.state, f.prepared.intent, f.response, f.save),
		).rejects.toThrow("Sponsor changed");
		expect(f.retained.authorizationBase64).toBeTruthy();
		expect(f.retained.journal).toEqual([]);
		expect(f.sent).toEqual([]);
	});
});

describe("deployed policy enrollment capability", () => {
	it.each([undefined, 0] as const)(
		"blocks new and resumed enrollment for deployment version %s",
		async (permissionVersion) => {
			const f = await fixture();
			const transport = vi.fn();
			const driver = createAccountWalletSendDriver({
				...(permissionVersion === undefined ? {} : { permissionVersion }),
				transport,
			});
			await expect(driver.prepareCreate(f.state, f.input)).rejects.toThrow(
				"does not support new policy enrollment",
			);
			await expect(
				driver.executeCreate(f.state, f.prepared.intent, f.response, f.save),
			).rejects.toThrow("does not support new policy enrollment");
			expect(transport).not.toHaveBeenCalled();
		},
	);
	it.each([1, 2] as const)(
		"rejects policy version %s before preparation, authority reads or journal recovery",
		async (version) => {
			const f = await fixture();
			const current = Buffer.from(f.input.policyBase64, "base64");
			const caps = Buffer.alloc(version === 1 ? 9 : 8);
			caps.writeBigUInt64LE(9n);
			if (version === 1) caps[8] = 1;
			const previous = Buffer.concat([current.subarray(0, 26), caps, current.subarray(26)]);
			previous[0] = version;
			const policyBase64 = b64(previous);
			vi.clearAllMocks();
			await expect(f.driver.prepareCreate(f.state, { ...f.input, policyBase64 })).rejects.toThrow();
			const intent = structuredClone(f.prepared.intent);
			intent.create!.policyBase64 = policyBase64;
			intent.journal = [
				{
					step: "execute",
					transaction: {
						signature: "unsupported-enrollment",
						wireBase64: "AQ==",
						lastValidBlockHeight: "100",
					},
				},
			];
			const save = vi.fn();
			await expect(f.driver.reconcileCreate(f.state, intent)).rejects.toThrow(/policy version/i);
			await expect(f.driver.executeCreate(f.state, intent, f.response, save)).rejects.toThrow();
			expect(f.transport.readPermissions).not.toHaveBeenCalled();
			expect(f.transport.readState).not.toHaveBeenCalled();
			expect(f.transport.reconcile).not.toHaveBeenCalled();
			expect(f.transport.build).not.toHaveBeenCalled();
			expect(f.transport.broadcast).not.toHaveBeenCalled();
			expect(save).not.toHaveBeenCalled();
		},
	);
});
