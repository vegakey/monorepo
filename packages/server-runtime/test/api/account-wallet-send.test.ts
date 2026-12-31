import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	Connection,
	ComputeBudgetProgram,
	Keypair,
	PublicKey,
	SystemProgram,
	SYSVAR_CLOCK_PUBKEY,
	SYSVAR_INSTRUCTIONS_PUBKEY,
	VersionedTransaction,
	TransactionMessage,
	type TransactionInstruction,
} from "@solana/web3.js";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import {
	encodePasskeyWalletAuthorization,
	encodePasskeyWalletCpiAction,
} from "@vegakey/sdk/passkey-wallet";
import {
	AccountWalletFreshApprovalRequired,
	createAccountWalletSendDriver,
	createAccountWalletSend,
	type AccountWalletSendIntent,
	type AccountWalletSendState,
	type AccountWalletSendTransaction,
	type AccountWalletSendTransport,
} from "../../src/api/auth/account-wallet-send";
import {
	accountWalletRpcErrorCode,
	accountWalletRpcHttpStatus,
} from "../../src/api/auth/account-wallet-chain";

vi.mock("@vegakey/sdk/passkey-wallet", async () => import("../../../sdk/src/passkey-wallet"));

const ORIGIN = "https://account.example.test";
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const url64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
function base58(value: Uint8Array): string {
	const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
	let number = 0n;
	for (const byte of value) number = number * 256n + BigInt(byte);
	let result = "";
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
const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

function derInteger(bytes: Uint8Array): Buffer {
	let value = Buffer.from(bytes);
	while (value.length > 1 && value[0] === 0) value = value.subarray(1);
	if (value[0]! >= 128) value = Buffer.concat([Buffer.from([0]), value]);
	return Buffer.concat([Buffer.from([2, value.length]), value]);
}

function derSignature(compact: Uint8Array): Uint8Array {
	const sequence = Buffer.concat([derInteger(compact.slice(0, 32)), derInteger(compact.slice(32))]);
	return new Uint8Array(Buffer.concat([Buffer.from([0x30, sequence.length]), sequence]));
}

async function fixture(
	algorithm: "es256" | "ml-dsa-44" = "ml-dsa-44",
	proofTransport: "inline" = "inline",
) {
	const nativePair =
		algorithm === "es256" ? generateKeyPairSync("ec", { namedCurve: "prime256v1" }) : undefined;
	const nativeJwk = nativePair?.publicKey.export({ format: "jwk" });
	const publicKey = nativeJwk
		? Buffer.concat([
				Buffer.from([2 | (Buffer.from(nativeJwk.y!, "base64url")[31]! & 1)]),
				Buffer.from(nativeJwk.x!, "base64url"),
			])
		: new Uint8Array(1312).fill(3);
	const [wallet, vault, program, recipient, payer] = await Promise.all(
		Array.from({ length: 5 }, () => Keypair.generate()),
	);
	const state: AccountWalletSendState = {
		proofTransport,
		walletAddress: wallet!.publicKey.toBase58(),
		vaultAddress: vault!.publicKey.toBase58(),
		programAddress: program!.publicKey.toBase58(),
		payerAddress: payer!.publicKey.toBase58(),
		rawPublicKeyBase64: b64(publicKey),
		...(nativePair ? { algorithm: "es256" as const } : {}),
		domain: b64(new Uint8Array(32).fill(2)),
		rpId: "example.test",
		origins: [ORIGIN],
		genesisHash: program!.publicKey.toBase58(),
		rpcUrl: "http://127.0.0.1:8899",
	};
	let nonce = 1n; // Activation consumes nonce zero before transfers become available.
	let chainTime = 1000n;
	let nextStatus: "confirmed" | "pending" | "failed" | "expired" = "confirmed";
	let failBroadcast = false;
	let failSaveStep: string | undefined;
	let durable: AccountWalletSendIntent | undefined;
	const built: { record: AccountWalletSendTransaction; instructions: TransactionInstruction[] }[] =
		[];
	const broadcast: AccountWalletSendTransaction[] = [];
	const statuses = new Map<string, "confirmed" | "pending" | "failed" | "expired">();
	const transport: AccountWalletSendTransport = {
		payerAddress: payer!.publicKey,
		async readState() {
			return { nonce, ownerSequence: nonce, chainTime };
		},
		async build(instructions) {
			const record = {
				signature: `signature-${built.length}`,
				wireBase64: b64(new Uint8Array([built.length + 1])),
				lastValidBlockHeight: "123",
			};
			built.push({ record, instructions });
			return record;
		},
		async reconcile(record) {
			return statuses.get(record.signature) ?? "pending";
		},
		async broadcast(record) {
			// This invariant catches missing save-before-broadcast on every transaction.
			expect(
				durable?.journal.some(
					(entry) =>
						entry.transaction.signature === record.signature &&
						entry.transaction.wireBase64 === record.wireBase64,
				),
			).toBe(true);
			broadcast.push(structuredClone(record));
			if (failBroadcast) throw new Error("Connection dropped after submission");
			statuses.set(record.signature, nextStatus);
			const request = built.find((entry) => entry.record.signature === record.signature)!;
			if (
				nextStatus === "confirmed" &&
				request.instructions.some(
					(ix) => ix.programId.equals(program!.publicKey) && (ix.data[0]! & 0x7f) === 2,
				)
			)
				nonce++;
		},
	};
	const driver = createAccountWalletSendDriver({ transport: () => transport });
	const prepared = await driver.prepareSend(state, {
		recipient: recipient!.publicKey.toBase58(),
		amount: "1.000000001",
		origin: ORIGIN,
	});
	const auth = new Uint8Array(37);
	auth.set(createHash("sha256").update(state.rpId).digest());
	auth[32] = 5;
	// Whitespace is deliberately retained: the native signature covers these exact bytes.
	const client = new TextEncoder().encode(
		`{ "origin": "${ORIGIN}", "type":"webauthn.get", "challenge":"${prepared.challenge}", "crossOrigin":false }`,
	);
	const signClient = (clientDataJSON: Uint8Array) => {
		if (!nativePair) return new Uint8Array(2420).fill(9);
		const compact = sign(
			"sha256",
			Buffer.concat([auth, createHash("sha256").update(clientDataJSON).digest()]),
			{ key: nativePair.privateKey, dsaEncoding: "ieee-p1363" },
		);
		const s = BigInt(`0x${compact.subarray(32).toString("hex")}`);
		// Browser signatures may have high S. Always exercise normalization with a real signature.
		if (s <= P256_ORDER / 2n)
			compact.set(Buffer.from((P256_ORDER - s).toString(16).padStart(64, "0"), "hex"), 32);
		return derSignature(compact);
	};
	const signature = signClient(client);
	const response: AuthenticationResponseJSON = {
		id: "aWQ",
		rawId: "aWQ",
		type: "public-key",
		clientExtensionResults: {},
		authenticatorAttachment: "platform",
		response: {
			authenticatorData: url64(auth),
			clientDataJSON: url64(client),
			signature: url64(signature),
		},
	};
	const save = async (next: AccountWalletSendIntent) => {
		if (failSaveStep && next.journal.some((entry) => entry.step === failSaveStep))
			throw new Error("Database write failed");
		durable = structuredClone(next);
	};
	return {
		state,
		driver,
		prepared,
		response,
		save,
		built,
		broadcast,
		statuses,
		auth,
		client,
		signature,
		signClient,
		nativePublicKey: nativePair?.publicKey,
		get durable() {
			return durable!;
		},
		get nonce() {
			return nonce;
		},
		setNonce(value: bigint) {
			nonce = value;
		},
		setTime(value: bigint) {
			chainTime = value;
		},
		setStatus(value: typeof nextStatus) {
			nextStatus = value;
		},
		setBroadcastFailure(value: boolean) {
			failBroadcast = value;
		},
		setSaveFailure(step: string | undefined) {
			failSaveStep = step;
		},
	};
}

describe("durable root-approved account wallet sends", () => {
	it.each(["es256", "ml-dsa-44"] as const)(
		"carries exact %s authorization inline in one execution without payload setup",
		async (algorithm) => {
			const f = await fixture(algorithm, "inline");
			expect(f.prepared.intent.proofTransport).toBe("inline");
			expect(f.prepared.intent).not.toHaveProperty("payloadSecretBase64");
			const result = await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
			expect(result.status).toBe("confirmed");
			expect(f.nonce).toBe(2n);
			expect(f.built).toHaveLength(1);
			expect(f.broadcast).toHaveLength(1);
			expect(f.durable.journal.map((entry) => entry.step)).toEqual(["execute"]);
			const instructions = f.built[0]!.instructions;
			expect(instructions).toHaveLength(algorithm === "es256" ? 2 : 1);
			expect(instructions.some((ix) => ix.programId.equals(ComputeBudgetProgram.programId))).toBe(
				false,
			);
			const execute = instructions.at(-1)!;
			expect(execute.data[0]).toBe(0x82);
			expect(execute.data.subarray(1)).toEqual(
				new Uint8Array(Buffer.from(f.durable.authorizationBase64!, "base64")),
			);
			const addresses = execute.keys.map((key) => key.pubkey.toBase58());
			expect(addresses).toEqual([
				f.state.walletAddress,
				f.state.vaultAddress,
				SystemProgram.programId.toBase58(),
				f.state.vaultAddress,
				f.prepared.intent.recipient,
				...(algorithm === "es256" ? [SYSVAR_INSTRUCTIONS_PUBKEY.toBase58()] : []),
			]);
		},
	);

	it("never broadcasts inline execution if its signed journal save fails", async () => {
		const f = await fixture("es256", "inline");
		f.setSaveFailure("execute");
		await expect(
			f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save),
		).rejects.toThrow("Database write failed");
		expect(f.built).toHaveLength(1);
		expect(f.broadcast).toHaveLength(0);
		expect(f.durable.authorizationBase64).toBeDefined();
		expect(f.durable.journal).toEqual([]);
		expect(f.prepared.intent.journal).toEqual([]);
	});

	it("does not construct inline execution when the native approval cannot be saved", async () => {
		const f = await fixture("es256", "inline");
		await expect(
			f.driver.executeSend(f.state, f.prepared.intent, f.response, async () => {
				throw new Error("Approval write failed");
			}),
		).rejects.toThrow("Approval write failed");
		expect(f.built).toHaveLength(0);
		expect(f.broadcast).toHaveLength(0);
		expect(f.prepared.intent.authorizationBase64).toBeUndefined();
	});

	it("reconciles inline execution before stale nonce or expiry and polls without sending", async () => {
		const f = await fixture("es256", "inline");
		f.setBroadcastFailure(true);
		const first = await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
		f.setTime(1400n);
		f.setNonce(2n);
		expect(await f.driver.reconcileSend(f.state, f.durable)).toEqual(first);
		expect(f.broadcast).toHaveLength(1);
		expect(await f.driver.executeSend(f.state, f.durable, f.response, f.save)).toEqual(first);
		expect(f.built).toHaveLength(1);
		expect(f.broadcast[1]).toEqual(f.broadcast[0]);
		f.statuses.set(first.signature!, "confirmed");
		expect(await f.driver.executeSend(f.state, f.durable, f.response, f.save)).toEqual({
			...first,
			status: "confirmed",
		});
		expect(await f.driver.reconcileSend(f.state, f.durable)).toEqual({
			...first,
			status: "confirmed",
		});
		expect(f.broadcast).toHaveLength(2);
	});

	it("does not report a finalized inline send until its nonce advances", async () => {
		const f = await fixture("es256", "inline");
		f.setBroadcastFailure(true);
		const first = await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
		f.statuses.set(first.signature!, "confirmed");
		await expect(f.driver.reconcileSend(f.state, f.durable)).rejects.toThrow("did not advance");
		await expect(f.driver.executeSend(f.state, f.durable, f.response, f.save)).rejects.toThrow(
			"did not advance",
		);
	});

	it.each([undefined, "payload"] as const)(
		"rejects obsolete retained transport %s before reads, writes, signing or replay",
		async (oldTransport) => {
			const f = await fixture("es256");
			f.setBroadcastFailure(true);
			await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
			const retained = structuredClone(f.durable);
			const save = vi.fn();
			const access = vi.fn(() => {
				throw new Error("Transport must not be reached");
			});
			const driver = createAccountWalletSendDriver({ transport: access });
			const oldState = {
				...f.state,
				proofTransport: oldTransport,
			} as unknown as AccountWalletSendState;
			const oldIntent = {
				...retained,
				proofTransport: oldTransport,
			} as unknown as AccountWalletSendIntent;
			for (const [state, intent] of [
				[oldState, retained],
				[f.state, oldIntent],
				[oldState, oldIntent],
			] as const) {
				await expect(driver.executeSend(state, intent, f.response, save)).rejects.toThrow(
					"Keep its transaction journal",
				);
				await expect(driver.reconcileSend(state, intent)).rejects.toMatchObject({
					code: "wallet_journal_migration_required",
				});
			}
			await expect(
				driver.prepareSend(oldState, {
					recipient: retained.recipient,
					amount: "1",
					origin: ORIGIN,
				}),
			).rejects.toThrow("Keep its transaction journal");
			expect(access).not.toHaveBeenCalled();
			expect(save).not.toHaveBeenCalled();
			expect(f.durable).toEqual(retained);
			expect(f.built).toHaveLength(1);
			expect(f.broadcast).toHaveLength(1);
		},
	);

	it.each([
		{ step: "setup" },
		{ step: "upload:0" },
		{ step: "execute", payloadSecretBase64: "obsolete-key" },
	])("rejects obsolete $step journals even with a changed inline marker", async (obsolete) => {
		const f = await fixture();
		f.setBroadcastFailure(true);
		await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
		const retained = structuredClone(f.durable);
		Object.assign(
			retained,
			obsolete.payloadSecretBase64 ? { payloadSecretBase64: obsolete.payloadSecretBase64 } : {},
		);
		retained.journal[0]!.step = obsolete.step;
		const before = structuredClone(retained);
		const save = vi.fn();
		await expect(f.driver.executeSend(f.state, retained, f.response, save)).rejects.toThrow(
			"Keep its transaction journal",
		);
		await expect(f.driver.reconcileSend(f.state, retained)).rejects.toThrow(
			"Keep its transaction journal",
		);
		expect(retained).toEqual(before);
		expect(save).not.toHaveBeenCalled();
		expect(f.built).toHaveLength(1);
		expect(f.broadcast).toHaveLength(1);
	});

	it.each(["payloadAddress", "payloadSecretBase64"])(
		"rejects retained state %s even with an inline marker",
		async (key) => {
			const f = await fixture();
			const access = vi.fn(() => {
				throw new Error("Transport must not be reached");
			});
			const driver = createAccountWalletSendDriver({ transport: access });
			for (const obsolete of [{ [key]: "obsolete" }, { activation: { [key]: "obsolete" } }]) {
				const state = { ...f.state, ...obsolete };
				const save = vi.fn();
				await expect(
					driver.executeSend(state, f.prepared.intent, f.response, save),
				).rejects.toMatchObject({ code: "wallet_journal_migration_required" });
				await expect(driver.reconcileSend(state, f.prepared.intent)).rejects.toThrow(
					"Keep its transaction journal",
				);
				expect(save).not.toHaveBeenCalled();
			}
			expect(access).not.toHaveBeenCalled();
		},
	);

	it("retains exact native assertion bytes inline for the exact SOL transfer", async () => {
		const f = await fixture();
		const result = await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
		expect(result.status).toBe("confirmed");
		expect(f.nonce).toBe(2n);
		expect(f.prepared.intent.authorizationBase64).toBeUndefined();
		const transfer = SystemProgram.transfer({
			fromPubkey: new PublicKey(f.state.vaultAddress),
			toPubkey: new PublicKey(f.prepared.intent.recipient),
			lamports: 1_000_000_001n,
		});
		const expected = await encodePasskeyWalletAuthorization(
			{
				programAddress: new PublicKey(f.state.programAddress).toBytes(),
				walletAddress: new PublicKey(f.state.walletAddress).toBytes(),
				domain: Buffer.from(f.state.domain, "base64"),
				nonce: 1n,
				expiry: 1300n,
				kind: 2,
				action: encodePasskeyWalletCpiAction({
					targetProgram: SystemProgram.programId.toBytes(),
					accounts: transfer.keys.map((key) => ({
						address: key.pubkey.toBytes(),
						isSigner: key.isSigner,
						isWritable: key.isWritable,
					})),
					data: transfer.data,
				}),
			},
			{ authenticatorData: f.auth, clientDataJSON: f.client, signature: f.signature },
			{ rpIdHash: f.auth.slice(0, 32), origin: ORIGIN },
		);
		expect(f.durable.authorizationBase64).toBe(b64(expected));
		expect(f.built[0]!.instructions.at(-1)!.data).toEqual(new Uint8Array([0x82, ...expected]));
		expect(f.durable.journal.map((entry) => entry.step)).toEqual(["execute"]);
	});

	it("never broadcasts a transaction when its signed wire journal cannot commit", async () => {
		const f = await fixture();
		f.setSaveFailure("execute");
		await expect(
			f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save),
		).rejects.toThrow("Database write failed");
		expect(f.nonce).toBe(1n);
		expect(f.broadcast).toHaveLength(0);
		expect(f.durable.journal.some((entry) => entry.step === "execute")).toBe(false);
	});

	it("reconciles finalized execution after receipt persistence fails without another spend", async () => {
		const f = await fixture();
		const first = await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
		const count = f.built.length;
		const broadcasts = f.broadcast.length;
		// The HTTP handler crashed before its separate confirmed receipt write.
		const retried = await f.driver.executeSend(
			f.state,
			structuredClone(f.durable),
			f.response,
			f.save,
		);
		expect(retried).toEqual(first);
		expect(f.built).toHaveLength(count);
		expect(f.broadcast).toHaveLength(broadcasts);
		expect(f.nonce).toBe(2n);
	});

	it("retains unknown signed inline execution and only replays the same wire", async () => {
		const f = await fixture();
		f.setBroadcastFailure(true);
		const first = await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
		const retried = await f.driver.executeSend(f.state, f.durable, f.response, f.save);
		expect(first.status).toBe("pending");
		expect(retried).toEqual(first);
		expect(f.built).toHaveLength(1);
		expect(f.broadcast[1]).toEqual(f.broadcast[0]);
	});

	it("retains unresolved execution after ceremony expiry until exact history settles", async () => {
		const f = await fixture();
		f.setBroadcastFailure(true);
		const first = await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
		f.setTime(1400n);
		expect(await f.driver.executeSend(f.state, f.durable, f.response, f.save)).toEqual(first);
		expect(f.built).toHaveLength(1);
		expect(f.broadcast).toHaveLength(2);
		f.statuses.set(f.durable.journal[0]!.transaction.signature, "expired");
		await expect(
			f.driver.executeSend(f.state, f.durable, f.response, f.save),
		).rejects.toBeInstanceOf(AccountWalletFreshApprovalRequired);
	});

	it("provides read-only status polling without building or broadcasting transactions", async () => {
		const f = await fixture();
		expect(await f.driver.reconcileSend(f.state, f.prepared.intent)).toEqual({ status: "pending" });
		expect(f.built).toHaveLength(0);
		f.setBroadcastFailure(true);
		const first = await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
		const broadcasts = f.broadcast.length;
		expect(await f.driver.reconcileSend(f.state, f.durable)).toEqual(first);
		expect(f.broadcast).toHaveLength(broadcasts);
		f.setBroadcastFailure(false);
		await f.driver.executeSend(f.state, f.durable, f.response, f.save);
		const result = await f.driver.reconcileSend(f.state, f.durable);
		expect(result.status).toBe("confirmed");
		const completeBroadcasts = f.broadcast.length;
		expect(await f.driver.reconcileSend(f.state, f.durable)).toEqual(result);
		expect(f.broadcast).toHaveLength(completeBroadcasts);
	});

	it("does not replace an unknown spend when the nonce changed or approval expired", async () => {
		const f = await fixture();
		await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
		const execute = f.durable.journal.at(-1)!;
		f.statuses.set(execute.transaction.signature, "pending");
		f.setTime(1400n);
		const built = f.built.length;
		f.setBroadcastFailure(true);
		expect(await f.driver.executeSend(f.state, f.durable, f.response, f.save)).toEqual({
			status: "pending",
			signature: execute.transaction.signature,
		});
		expect(f.built).toHaveLength(built);
		expect(f.broadcast.at(-1)).toEqual(execute.transaction);
	});

	it.each(["failed", "expired"] as const)(
		"requires fresh native approval after exact execution is %s",
		async (outcome) => {
			const f = await fixture();
			await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
			const execute = f.durable.journal.at(-1)!;
			f.setNonce(1n);
			f.statuses.set(execute.transaction.signature, outcome);
			const count = f.built.length;
			await expect(
				f.driver.executeSend(f.state, f.durable, f.response, f.save),
			).rejects.toBeInstanceOf(AccountWalletFreshApprovalRequired);
			expect(f.built).toHaveLength(count);
		},
	);

	it("rejects changed recipient, amount, origin, deployment and native response during recovery", async () => {
		const f = await fixture();
		for (const changed of [
			{ recipient: f.state.payerAddress },
			{ lamports: "2" },
			{ origin: "https://playground.example.test" },
		]) {
			await expect(
				f.driver.executeSend(f.state, { ...f.prepared.intent, ...changed }, f.response, f.save),
			).rejects.toThrow();
		}
		await expect(
			f.driver.executeSend(
				{ ...f.state, genesisHash: f.state.walletAddress },
				f.prepared.intent,
				f.response,
				f.save,
			),
		).rejects.toThrow("does not match");
		f.setBroadcastFailure(true);
		await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
		const changedResponse = structuredClone(f.response);
		changedResponse.response.signature = url64(new Uint8Array(2420).fill(8));
		await expect(f.driver.executeSend(f.state, f.durable, changedResponse, f.save)).rejects.toThrow(
			"approval changed",
		);
	});

	it("rejects stale nonce and expiry before building execution", async () => {
		const f = await fixture();
		f.setNonce(2n);
		await expect(
			f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save),
		).rejects.toBeInstanceOf(AccountWalletFreshApprovalRequired);
		f.setNonce(1n);
		f.setTime(1300n);
		await expect(
			f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save),
		).rejects.toBeInstanceOf(AccountWalletFreshApprovalRequired);
		expect(f.built).toHaveLength(0);
	});

	it.each(["0", "-1", "1e-9", "0.0000000001", "01", " 1", "18446744074"])(
		"rejects invalid SOL amount %s",
		async (amount) => {
			const f = await fixture();
			await expect(
				f.driver.prepareSend(f.state, {
					recipient: f.prepared.intent.recipient,
					amount,
					origin: ORIGIN,
				}),
			).rejects.toThrow();
		},
	);
});

afterEach(() => vi.restoreAllMocks());

async function concreteFixture(
	algorithm: "es256" | "ml-dsa-44" = "ml-dsa-44",
	proofTransport: "inline" = "inline",
	sponsorSign?: (wire: Uint8Array, payer: Keypair) => Promise<Uint8Array>,
) {
	const f = await fixture(algorithm, proofTransport);
	const payer = await Keypair.generate();
	f.state.payerAddress = payer.publicKey.toBase58();
	const program = new PublicKey(f.state.programAddress);
	const wallet = new PublicKey(f.state.walletAddress);
	const [vault, bump] = await PublicKey.findProgramAddress(
		[new TextEncoder().encode("vegakey-vault-v1"), wallet.toBytes()],
		program,
	);
	f.state.vaultAddress = vault.toBase58();
	const data = new Uint8Array(20928);
	data.set(new TextEncoder().encode("VGWAL001"));
	data[9] = bump;
	data[11] = 1;
	data[13] = 1;
	new DataView(data.buffer).setBigUint64(16, 1n, true);
	data.set(Buffer.from(f.state.domain, "base64"), 24);
	data.set(createHash("sha256").update(f.state.rpId).digest(), 56);
	const origins = new TextEncoder().encode(f.state.origins.join("\n"));
	new DataView(data.buffer).setUint16(88, origins.length, true);
	data.set(origins, 90);
	if (algorithm === "es256") {
		data[12] = 1;
		data.set(Buffer.from(f.state.rawPublicKeyBase64, "base64"), 384);
	} else {
		data.set(
			createHash("shake256", { outputLength: 64 })
				.update(Buffer.from(f.state.rawPublicKeyBase64, "base64"))
				.digest(),
			data.length - 64,
		);
	}
	const clock = new Uint8Array(40);
	new DataView(clock.buffer).setBigInt64(32, 1000n, true);
	const genesis = vi
		.spyOn(Connection.prototype, "getGenesisHash")
		.mockResolvedValue(f.state.genesisHash as never);
	vi.spyOn(Connection.prototype, "getAccountInfo").mockImplementation(async (key) => {
		if (key.equals(program))
			return {
				owner: new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"),
				executable: true,
				data: new Uint8Array(36),
				lamports: 1n,
			} as never;
		if (key.equals(wallet))
			return { owner: program, executable: false, data, lamports: 1n } as never;
		if (key.equals(SYSVAR_CLOCK_PUBKEY))
			return {
				owner: new PublicKey("Sysvar1111111111111111111111111111111111111"),
				executable: false,
				data: clock,
				lamports: 1n,
			} as never;
		return null;
	});
	vi.spyOn(Connection.prototype, "getAccountInfoAndContext").mockImplementation(
		async (key, config) =>
			({
				context: { slot: 200n },
				value: await Connection.prototype.getAccountInfo(key, config),
			}) as never,
	);
	const snapshots = vi
		.spyOn(Connection.prototype, "getMultipleAccountsInfoAndContext")
		.mockImplementation(
			async (keys, config) =>
				({
					context: { slot: 200n },
					value: await Promise.all(
						keys.map((key) => Connection.prototype.getAccountInfo(key, config)),
					),
				}) as never,
		);
	let counter = 1;
	const latest = vi.spyOn(Connection.prototype, "getLatestBlockhashAndContext").mockImplementation(
		async () =>
			({
				context: { slot: 200n },
				value: {
					blockhash: new PublicKey(new Uint8Array(32).fill(counter++)).toBase58(),
					lastValidBlockHeight: 100n,
				},
			}) as never,
	);
	vi.spyOn(Connection.prototype, "getMinimumBalanceForRentExemption").mockResolvedValue(
		1000n as never,
	);
	const statuses = vi
		.spyOn(Connection.prototype, "getSignatureStatuses")
		.mockResolvedValue({ context: { slot: 10n }, value: [null] } as never);
	let height = 1n;
	vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
		const request = JSON.parse(String(init?.body));
		expect(request.method).toBe("getBlockHeight");
		return new Response(
			JSON.stringify({ jsonrpc: "2.0", id: request.id, result: Number(height) }),
			{ headers: { "Content-Type": "application/json" } },
		);
	});
	let durable: AccountWalletSendIntent;
	const sent: Uint8Array[] = [];
	const send = vi
		.spyOn(Connection.prototype, "sendRawTransaction")
		.mockImplementation(async (wire) => {
			const owned = Uint8Array.from(wire);
			expect(durable.journal.some((entry) => entry.transaction.wireBase64 === b64(owned))).toBe(
				true,
			);
			sent.push(owned);
			throw new Error("Unknown transaction outcome");
		});
	const driver = createAccountWalletSend({
		rpcUrl: f.state.rpcUrl,
		genesisHash: f.state.genesisHash,
		programAddress: f.state.programAddress,
		domain: f.state.domain,
		proofTransport,
		...(sponsorSign
			? {
					sponsor: {
						address: payer.publicKey.toBase58(),
						signTransaction: (wire: Uint8Array) => sponsorSign(wire, payer),
					},
				}
			: { payer }),
	});
	const prepared = await driver.prepareSend(f.state, {
		recipient: f.prepared.intent.recipient,
		amount: "0.1",
		origin: ORIGIN,
	});
	const response = structuredClone(f.response);
	response.response.clientDataJSON = url64(
		new TextEncoder().encode(
			JSON.stringify({
				type: "webauthn.get",
				origin: ORIGIN,
				challenge: prepared.challenge,
				crossOrigin: false,
			}),
		),
	);
	response.response.signature = url64(
		f.signClient(Buffer.from(response.response.clientDataJSON, "base64url")),
	);
	const save = async (next: AccountWalletSendIntent) => {
		durable = structuredClone(next);
	};
	return {
		state: f.state,
		payer,
		driver,
		prepared,
		response,
		save,
		genesis,
		latest,
		snapshots,
		statuses,
		sent,
		send,
		data,
		nativePublicKey: f.nativePublicKey,
		get durable() {
			return durable;
		},
		setHeight(value: bigint) {
			height = value;
		},
	};
}

describe("account send concrete Solana transport", () => {
	it("uses one atomic authority/Clock bank and one fresh closing deployment check per empty recovery", async () => {
		const f = await concreteFixture("es256", "inline");
		vi.clearAllMocks();
		expect(await f.driver.reconcileSend(f.state, f.prepared.intent)).toEqual({ status: "pending" });
		expect(f.snapshots).toHaveBeenCalledExactlyOnceWith(
			[
				new PublicKey(f.state.programAddress),
				new PublicKey(f.state.walletAddress),
				SYSVAR_CLOCK_PUBKEY,
			],
			{ commitment: "finalized", minContextSlot: 0n },
		);
		const closing = vi.mocked(Connection.prototype.getAccountInfoAndContext);
		expect(closing).toHaveBeenCalledExactlyOnceWith(
			new PublicKey(f.state.programAddress),
			"finalized",
		);
		expect(closing.mock.invocationCallOrder[0]).toBeGreaterThan(
			f.snapshots.mock.invocationCallOrder[0]!,
		);
		expect(f.latest).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
	});

	it("rejects a deployment change at the closing check after a valid atomic snapshot", async () => {
		const f = await concreteFixture("es256", "inline");
		vi.mocked(Connection.prototype.getAccountInfoAndContext).mockResolvedValue({
			context: { slot: 201n },
			value: {
				owner: SystemProgram.programId,
				executable: false,
				data: new Uint8Array(),
				lamports: 1n,
			},
		} as never);
		await expect(
			f.driver.prepareSend(f.state, {
				recipient: f.prepared.intent.recipient,
				amount: "0.12",
				origin: ORIGIN,
			}),
		).rejects.toThrow("Wallet program must");
		expect(f.latest).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
		expect(f.durable).toBeUndefined();
	});

	it.each(["program", "wallet", "clock", "cardinality", "context"] as const)(
		"rejects an invalid atomic %s snapshot before signing",
		async (invalid) => {
			const f = await concreteFixture("es256", "inline");
			const read = f.snapshots.getMockImplementation()!;
			f.snapshots.mockImplementation(async (...args) => {
				const response = await read(...args);
				if (invalid === "program") response.value[0] = null;
				if (invalid === "wallet") response.value[1] = null;
				if (invalid === "clock") response.value[2] = null;
				if (invalid === "cardinality") response.value.pop();
				if (invalid === "context") response.context.slot = -1n;
				return response;
			});
			await expect(
				f.driver.prepareSend(f.state, {
					recipient: f.prepared.intent.recipient,
					amount: "0.12",
					origin: ORIGIN,
				}),
			).rejects.toThrow();
			expect(f.latest).not.toHaveBeenCalled();
			expect(f.send).not.toHaveBeenCalled();
			expect(f.durable).toBeUndefined();
		},
	);

	it("rereads the atomic bank at the finalized send slot before confirming its advanced nonce", async () => {
		const f = await concreteFixture("es256", "inline");
		await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
		new DataView(f.data.buffer).setBigUint64(16, 2n, true);
		f.statuses.mockResolvedValue({
			context: { slot: 250n },
			value: [{ slot: 250n, err: null, confirmationStatus: "finalized" }],
		} as never);
		const read = f.snapshots.getMockImplementation()!;
		f.snapshots.mockImplementation(async (keys, config) => {
			const response = await read(keys, config);
			if (typeof config === "object" && config.minContextSlot === 250n)
				response.context.slot = 249n;
			return response;
		});
		const sends = f.sent.length;
		await expect(f.driver.reconcileSend(f.state, f.durable)).rejects.toThrow(
			"Invalid finalized wallet context slot",
		);
		expect(f.snapshots.mock.calls.at(-1)![1]).toEqual({
			commitment: "finalized",
			minContextSlot: 250n,
		});
		expect(f.sent).toHaveLength(sends);
	});

	it("completes send preparation after a transient snapshot HTTP429 without another approval", async () => {
		const f = await concreteFixture("es256", "inline");
		const snapshot = await f.snapshots.getMockImplementation()!(
			[
				new PublicKey(f.state.programAddress),
				new PublicKey(f.state.walletAddress),
				SYSVAR_CLOCK_PUBKEY,
			],
			"finalized",
		);
		f.snapshots.mockRestore();
		const rpc = vi
			.mocked(globalThis.fetch)
			.mockResolvedValueOnce(new Response("busy", { status: 429 }))
			.mockImplementation(async (_url, init) => {
				const request = JSON.parse(String(init?.body));
				expect(request.method).toBe("getMultipleAccounts");
				expect(request.params[0]).toEqual([
					f.state.programAddress,
					f.state.walletAddress,
					SYSVAR_CLOCK_PUBKEY.toBase58(),
				]);
				return Response.json({
					jsonrpc: "2.0",
					id: request.id,
					result: {
						context: { slot: 200 },
						value: snapshot.value.map(
							(account) =>
								account && {
									executable: account.executable,
									owner: account.owner.toBase58(),
									data: [b64(account.data), "base64"],
									lamports: 1,
									rentEpoch: 0,
								},
						),
					},
				});
			});
		const prepared = await f.driver.prepareSend(f.state, {
			recipient: f.prepared.intent.recipient,
			amount: "0.12",
			origin: ORIGIN,
		});
		expect(prepared.intent.lamports).toBe("120000000");
		expect(rpc).toHaveBeenCalledTimes(2);
		expect(f.latest).not.toHaveBeenCalled();
		expect(f.send).not.toHaveBeenCalled();
		expect(f.durable).toBeUndefined();
	});

	it.each([429, 503])(
		"preserves HTTP %s failures while reading the finalized snapshot",
		async (status) => {
			const f = await concreteFixture("es256", "inline");
			f.snapshots.mockRestore();
			vi.mocked(globalThis.fetch).mockImplementation(async (_url, init) => {
				const request = JSON.parse(String(init?.body));
				expect(request.method).toBe("getMultipleAccounts");
				return new Response("private RPC response", { status });
			});
			const failure = await f.driver
				.prepareSend(f.state, {
					recipient: f.prepared.intent.recipient,
					amount: "0.12",
					origin: ORIGIN,
				})
				.catch((error: unknown) => error);
			expect(accountWalletRpcErrorCode(failure)).toBe(8100002);
			expect(accountWalletRpcHttpStatus(failure)).toBe(status);
			expect(f.latest).not.toHaveBeenCalled();
			expect(f.send).not.toHaveBeenCalled();
			expect(f.durable).toBeUndefined();
		},
	);

	it.each([429, 503])(
		"retains an approved send after HTTP %s while reading its blockhash",
		async (status) => {
			const f = await concreteFixture("es256", "inline");
			f.latest.mockRestore();
			vi.mocked(globalThis.fetch).mockImplementation(async (_url, init) => {
				const request = JSON.parse(String(init?.body));
				expect(request.method).toBe("getLatestBlockhash");
				return new Response("private RPC response", { status });
			});
			const failure = await f.driver
				.executeSend(f.state, f.prepared.intent, f.response, f.save)
				.catch((error: unknown) => error);
			expect(accountWalletRpcErrorCode(failure)).toBe(8100002);
			expect(accountWalletRpcHttpStatus(failure)).toBe(status);
			expect(f.durable.authorizationBase64).toBeDefined();
			expect(f.durable.journal).toEqual([]);
			expect(f.send).not.toHaveBeenCalled();
		},
	);

	it("retains a v1 execution when its request is cancelled after broadcast and reconciles without another send", async () => {
		const f = await concreteFixture("es256", "inline");
		f.genesis.mockRejectedValue(new Error("Genesis RPC must not be used"));
		f.send.mockImplementation(async (wire) => {
			const owned = Uint8Array.from(wire);
			expect(f.durable.journal[0]!.transaction.wireBase64).toBe(b64(owned));
			f.sent.push(owned);
			new DataView(f.data.buffer).setBigUint64(16, 2n, true);
			f.statuses.mockResolvedValue({
				context: { slot: 20n },
				value: [{ slot: 20n, err: null, confirmationStatus: "finalized" }],
			} as never);
			throw new DOMException("Request cancelled after broadcast", "AbortError");
		});
		const result = await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
		expect(result.status).toBe("pending");
		expect(VersionedTransaction.deserialize(f.sent[0]!).version).toBe(1);
		const saved = structuredClone(f.durable);
		expect(await f.driver.reconcileSend(f.state, saved)).toEqual({
			...result,
			status: "confirmed",
		});
		expect(await f.driver.executeSend(f.state, saved, f.response, f.save)).toEqual({
			...result,
			status: "confirmed",
		});
		expect(f.sent).toHaveLength(1);
		expect(f.latest).toHaveBeenCalledTimes(1);
		expect(f.genesis).not.toHaveBeenCalled();
	});

	it.each(["computeUnitLimit", "loadedAccountsDataSizeLimit", "priorityFeeLamports"] as const)(
		"rejects a retained v1 send with changed %s even when it is re-signed",
		async (field) => {
			const f = await concreteFixture("es256", "inline");
			await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
			const changed = structuredClone(f.durable);
			const record = changed.journal[0]!.transaction;
			const tx = VersionedTransaction.deserialize(Buffer.from(record.wireBase64, "base64"));
			if (tx.message.version !== 1) throw new Error("Expected v1");
			if (field === "priorityFeeLamports") tx.message.transactionConfig![field] = 1n;
			else tx.message.transactionConfig![field] = 1;
			await tx.sign([f.payer]);
			record.signature = base58(tx.signatures[0]!);
			record.wireBase64 = b64(tx.serialize());
			await expect(f.driver.executeSend(f.state, changed, f.response, f.save)).rejects.toThrow(
				"resources changed",
			);
			await expect(f.driver.reconcileSend(f.state, changed)).rejects.toThrow("resources changed");
			expect(f.sent).toHaveLength(1);
			expect(f.latest).toHaveBeenCalledTimes(1);
		},
	);

	it("rejects re-signed inline authorization bytes that differ from the retained native approval", async () => {
		const f = await concreteFixture("es256", "inline");
		await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
		const changed = structuredClone(f.durable);
		const record = changed.journal[0]!.transaction;
		const tx = VersionedTransaction.deserialize(Buffer.from(record.wireBase64, "base64"));
		const data = tx.message.compiledInstructions.at(-1)!.data;
		data[data.length - 1] = data[data.length - 1]! ^ 1;
		await tx.sign([f.payer]);
		record.signature = base58(tx.signatures[0]!);
		record.wireBase64 = b64(tx.serialize());
		await expect(f.driver.executeSend(f.state, changed, f.response, f.save)).rejects.toThrow(
			"approved operation",
		);
		expect(f.sent).toHaveLength(1);
	});

	it("reconciles an old v0 send journal without broadcasting it or signing a replacement", async () => {
		const f = await concreteFixture("es256", "inline");
		await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
		const legacy = structuredClone(f.durable);
		const record = legacy.journal[0]!.transaction;
		const original = VersionedTransaction.deserialize(Buffer.from(record.wireBase64, "base64"));
		const tx = new VersionedTransaction(
			TransactionMessage.decompile(original.message).compileToV0Message(),
		);
		await tx.sign([f.payer]);
		record.signature = base58(tx.signatures[0]!);
		record.wireBase64 = b64(tx.serialize());
		expect(await f.driver.reconcileSend(f.state, legacy)).toEqual({
			status: "pending",
			signature: record.signature,
		});
		await expect(f.driver.executeSend(f.state, legacy, f.response, f.save)).rejects.toThrow(
			"require v1 before broadcast",
		);
		expect(f.sent).toHaveLength(1);
		expect(f.latest).toHaveBeenCalledTimes(1);
		f.setHeight(101n);
		await expect(f.driver.reconcileSend(f.state, legacy)).rejects.toBeInstanceOf(
			AccountWalletFreshApprovalRequired,
		);
		expect(f.sent).toHaveLength(1);
	});

	it.each(["es256", "ml-dsa-44"] as const)(
		"journals and recovers one signed %s v1 inline execution",
		async (algorithm) => {
			const f = await concreteFixture(algorithm, "inline");
			const rent = vi.mocked(Connection.prototype.getMinimumBalanceForRentExemption);
			const result = await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
			expect(result.status).toBe("pending");
			expect(f.sent).toHaveLength(1);
			expect(rent).not.toHaveBeenCalled();
			expect(f.durable.journal.map((entry) => entry.step)).toEqual(["execute"]);
			expect(f.durable).not.toHaveProperty("payloadSecretBase64");
			const tx = VersionedTransaction.deserialize(f.sent[0]!);
			expect(tx.version).toBe(1);
			if (tx.message.version !== 1) throw new Error("Expected v1 message");
			expect(tx.message.transactionConfig).toEqual({
				computeUnitLimit: 1_400_000,
				loadedAccountsDataSizeLimit: 67_108_864,
				priorityFeeLamports: 0n,
			});
			expect(f.sent[0]!.length).toBeLessThanOrEqual(4096);
			if (algorithm === "ml-dsa-44") expect(f.sent[0]!.length).toBeGreaterThan(1232);
			expect(tx.signatures).toHaveLength(1);
			expect(
				await tx.message.staticAccountKeys[0]!.verifySignature(
					tx.signatures[0]!,
					tx.message.serialize(),
				),
			).toBe(true);
			const instructions = tx.message.compiledInstructions;
			expect(instructions).toHaveLength(algorithm === "es256" ? 2 : 1);
			expect(
				tx.message.staticAccountKeys.some((key) => key.equals(ComputeBudgetProgram.programId)),
			).toBe(false);
			const execute = instructions.at(-1)!;
			expect(execute.data[0]).toBe(0x82);
			expect(execute.data.subarray(1)).toEqual(
				new Uint8Array(Buffer.from(f.durable.authorizationBase64!, "base64")),
			);
			expect(execute.accountKeyIndexes).toHaveLength(algorithm === "es256" ? 6 : 5);
			if (algorithm === "es256") {
				const proof = instructions[0]!;
				expect(tx.message.staticAccountKeys[proof.programIdIndex]!.toBase58()).toBe(
					"Secp256r1SigVerify1111111111111111111111111",
				);
				const sysvar = execute.accountKeyIndexes.at(-1)!;
				expect(tx.message.staticAccountKeys[sysvar]!.equals(SYSVAR_INSTRUCTIONS_PUBKEY)).toBe(true);
				expect(tx.message.isAccountWritable(sysvar)).toBe(false);
			}
			// The uncertain signed wire and every approval binding survive transport recreation.
			const retained = structuredClone(f.durable);
			const retrySave = vi.fn(f.save);
			expect(await f.driver.executeSend(f.state, retained, f.response, retrySave)).toEqual(result);
			expect(f.durable).toEqual(retained);
			expect(retrySave).not.toHaveBeenCalled();
			expect(f.sent[1]).toEqual(f.sent[0]);
			expect(f.latest).toHaveBeenCalledTimes(1);
			f.statuses.mockResolvedValue({
				context: { slot: 20n },
				value: [{ slot: 20n, err: null, confirmationStatus: "finalized" }],
			} as never);
			new DataView(f.data.buffer).setBigUint64(16, 2n, true);
			expect(await f.driver.reconcileSend(f.state, f.durable)).toEqual({
				...result,
				status: "confirmed",
			});
			expect(await f.driver.executeSend(f.state, f.durable, f.response, f.save)).toEqual({
				...result,
				status: "confirmed",
			});
			expect(f.sent).toHaveLength(2);
		},
	);

	it.each(["es256", "ml-dsa-44"] as const)(
		"sponsors and recovers an exact %s v1 inline message",
		async (algorithm) => {
			let requested: Uint8Array | undefined;
			const sponsor = vi.fn(async (wire: Uint8Array, payer: Keypair) => {
				requested = wire.slice();
				const tx = VersionedTransaction.deserialize(wire);
				expect(tx.version).toBe(1);
				await tx.sign([payer]);
				return tx.serialize();
			});
			const f = await concreteFixture(algorithm, "inline", sponsor);
			const result = await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
			expect(result.status).toBe("pending");
			expect(VersionedTransaction.deserialize(f.sent[0]!).message.serialize()).toEqual(
				VersionedTransaction.deserialize(requested!).message.serialize(),
			);
			if (algorithm === "ml-dsa-44") expect(f.sent[0]!.length).toBeGreaterThan(1232);
			expect(await f.driver.executeSend(f.state, f.durable, f.response, f.save)).toEqual(result);
			expect(sponsor).toHaveBeenCalledTimes(1);
			expect(f.sent[1]).toEqual(f.sent[0]);
		},
	);

	it.each(["inline"] as const)(
		"rejects foreign %s bindings before reads, signing or replay",
		async (proofTransport) => {
			const f = await concreteFixture("es256", proofTransport);
			await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
			const save = vi.fn();
			const sign = vi.spyOn(VersionedTransaction.prototype, "sign");
			const config = {
				rpcUrl: f.state.rpcUrl,
				programAddress: f.state.programAddress,
				genesisHash: f.state.genesisHash,
				domain: f.state.domain,
				proofTransport,
				payer: f.payer,
			};
			const changes = [
				{ programAddress: f.state.walletAddress },
				{ genesisHash: f.state.walletAddress },
				{ domain: b64(new Uint8Array(32).fill(8)) },
				{ rpcUrl: "https://other.example.test" },
				{ payer: await Keypair.generate() },
			];
			vi.clearAllMocks();
			for (const change of changes) {
				const driver = createAccountWalletSend({ ...config, ...change });
				await expect(
					driver.prepareSend(f.state, {
						recipient: f.prepared.intent.recipient,
						amount: "0.1",
						origin: ORIGIN,
					}),
				).rejects.toThrow("deployment binding mismatch");
				await expect(driver.reconcileSend(f.state, f.durable)).rejects.toThrow(
					"deployment binding mismatch",
				);
				await expect(driver.executeSend(f.state, f.durable, f.response, save)).rejects.toThrow(
					"deployment binding mismatch",
				);
			}
			for (const effect of [
				f.genesis,
				Connection.prototype.getAccountInfo,
				f.latest,
				f.statuses,
				f.send,
				save,
				sign,
			])
				expect(effect).not.toHaveBeenCalled();
		},
	);

	it.each(["message", "resources", "v0 downgrade", "payer signature"] as const)(
		"rejects sponsor-mutated %s before an execution journal commit or broadcast",
		async (mutation) => {
			const f = await concreteFixture("es256", "inline", async (wire, payer) => {
				let tx = VersionedTransaction.deserialize(wire);
				expect(tx.version).toBe(1);
				if (mutation === "message")
					tx.message.recentBlockhash =
						"11111111111111111111111111111111" as typeof tx.message.recentBlockhash;
				if (mutation === "resources" && tx.message.version === 1)
					tx.message.transactionConfig!.computeUnitLimit = 1;
				if (mutation === "v0 downgrade")
					tx = new VersionedTransaction(
						TransactionMessage.decompile(tx.message).compileToV0Message(),
					);
				await tx.sign([payer]);
				if (mutation === "payer signature") tx.signatures[0]!.fill(1);
				return tx.serialize();
			});
			await expect(
				f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save),
			).rejects.toThrow(mutation === "payer signature" ? "invalid signatures" : "Sponsor changed");
			expect(f.durable.authorizationBase64).toBeDefined();
			expect(f.durable.journal).toEqual([]);
			expect(f.sent).toHaveLength(0);
		},
	);

	it.each(["es256", "ml-dsa-44"] as const)(
		"rejects unactivated %s wallets before preparation or broadcast",
		async (algorithm) => {
			const f = await concreteFixture(algorithm);
			f.data[13] = 0;
			new DataView(f.data.buffer).setBigUint64(16, 0n, true);
			await expect(
				f.driver.prepareSend(f.state, {
					recipient: f.prepared.intent.recipient,
					amount: "0.1",
					origin: ORIGIN,
				}),
			).rejects.toThrow();
			await expect(
				f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save),
			).rejects.toThrow();
			expect(f.latest).not.toHaveBeenCalled();
			expect(f.sent).toHaveLength(0);
		},
	);

	it("journals real ES256 signatures with canonical precompile proof immediately before exact root transfer", async () => {
		const f = await concreteFixture("es256");
		const history = new Map<string, { slot: bigint; err: null; confirmationStatus: string }>();
		f.statuses.mockImplementation(
			async ([signature]) =>
				({ context: { slot: 20n }, value: [history.get(signature!) ?? null] }) as never,
		);
		f.send.mockImplementation(async (wire) => {
			const bytes = Uint8Array.from(wire);
			const entry = f.durable.journal.find((item) => item.transaction.wireBase64 === b64(bytes));
			expect(entry).toBeDefined();
			f.sent.push(bytes);
			history.set(entry!.transaction.signature, {
				slot: 20n,
				err: null,
				confirmationStatus: "finalized",
			});
			if (entry!.step === "execute") new DataView(f.data.buffer).setBigUint64(16, 2n, true);
			return entry!.transaction.signature;
		});
		const result = await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
		expect(result.status).toBe("confirmed");
		expect(f.sent).toHaveLength(1);
		const tx = VersionedTransaction.deserialize(f.sent.at(-1)!);
		const message = tx.message.serialize();
		expect(
			await Promise.all(
				tx.signatures.map((signature, index) =>
					tx.message.staticAccountKeys[index]!.verifySignature(signature, message),
				),
			),
		).toEqual([true]);
		const instructions = tx.message.compiledInstructions;
		expect(instructions).toHaveLength(2);
		const proof = instructions[0]!;
		const execute = instructions[1]!;
		expect(tx.message.staticAccountKeys[proof.programIdIndex]!.toBase58()).toBe(
			"Secp256r1SigVerify1111111111111111111111111",
		);
		expect(proof.data).toHaveLength(182);
		expect(Array.from(proof.data.slice(0, 2))).toEqual([1, 0]);
		const offsets = new DataView(proof.data.buffer, proof.data.byteOffset, proof.data.byteLength);
		expect(Array.from({ length: 7 }, (_, index) => offsets.getUint16(2 + index * 2, true))).toEqual(
			[49, 0xffff, 16, 0xffff, 113, 69, 0xffff],
		);
		expect(proof.data.slice(16, 49)).toEqual(
			new Uint8Array(Buffer.from(f.state.rawPublicKeyBase64, "base64")),
		);
		const originalAuth = Buffer.from(f.response.response.authenticatorData, "base64url");
		const originalClient = Buffer.from(f.response.response.clientDataJSON, "base64url");
		const signedMessage = Buffer.concat([
			originalAuth,
			createHash("sha256").update(originalClient).digest(),
		]);
		expect(proof.data.slice(113)).toEqual(new Uint8Array(signedMessage));
		const compactSignature = proof.data.slice(49, 113);
		expect(
			verify(
				"sha256",
				signedMessage,
				{ key: f.nativePublicKey!, dsaEncoding: "ieee-p1363" },
				compactSignature,
			),
		).toBe(true);
		expect(
			BigInt(`0x${Buffer.from(compactSignature.slice(32)).toString("hex")}`),
		).toBeLessThanOrEqual(P256_ORDER / 2n);
		const lastAccount = execute.accountKeyIndexes.at(-1)!;
		expect(tx.message.staticAccountKeys[lastAccount]!.equals(SYSVAR_INSTRUCTIONS_PUBKEY)).toBe(
			true,
		);
		expect(tx.message.isAccountWritable(lastAccount)).toBe(false);
		expect(tx.message.isAccountSigner(lastAccount)).toBe(false);
		expect(tx.message.staticAccountKeys[execute.programIdIndex]!.toBase58()).toBe(
			f.state.programAddress,
		);
		expect(execute.data).toEqual(
			new Uint8Array([0x82, ...Buffer.from(f.durable.authorizationBase64!, "base64")]),
		);
		const content = Buffer.from(f.durable.authorizationBase64!, "base64");
		expect(new Uint8Array(content.subarray(-64))).toEqual(compactSignature);
		const actionLength = content.readUInt16LE(16);
		const action = content.subarray(18, 18 + actionLength);
		expect(action.subarray(0, 32)).toEqual(Buffer.from(SystemProgram.programId.toBytes()));
		expect(action.readUInt32LE(action.length - 12)).toBe(2);
		expect(action.readBigUInt64LE(action.length - 8)).toBe(100_000_000n);
		const authenticatorLength = content.readUInt16LE(18 + actionLength);
		expect(content.subarray(20 + actionLength, 20 + actionLength + authenticatorLength)).toEqual(
			originalAuth,
		);
		const clientOffset = 20 + actionLength + authenticatorLength;
		expect(
			content.subarray(clientOffset + 2, clientOffset + 2 + content.readUInt16LE(clientOffset)),
		).toEqual(originalClient);
		// A mathematically identical low-S DER signature cannot replace the original high-S browser bytes.
		const changed = structuredClone(f.response);
		changed.response.signature = url64(derSignature(compactSignature));
		await expect(f.driver.executeSend(f.state, f.durable, changed, f.save)).rejects.toThrow(
			"approval changed",
		);
		const broadcasts = f.sent.length;
		expect(await f.driver.executeSend(f.state, f.durable, f.response, f.save)).toEqual(result);
		expect(f.sent).toHaveLength(broadcasts);
	});

	it("rejects ES256 algorithm or immutable compressed root changes before a send", async () => {
		const f = await concreteFixture("es256");
		await expect(
			f.driver.executeSend(
				{ ...f.state, algorithm: "ml-dsa-44" },
				f.prepared.intent,
				f.response,
				f.save,
			),
		).rejects.toThrow("does not match");
		f.data[384] = f.data[384] === 2 ? 3 : 2;
		await expect(
			f.driver.prepareSend(f.state, {
				recipient: f.prepared.intent.recipient,
				amount: "0.1",
				origin: ORIGIN,
			}),
		).rejects.toThrow();
		expect(f.sent).toHaveLength(0);
	});

	it("retains exact ES256 execution wire through unknown outcome and blocks malformed DER", async () => {
		const f = await fixture("es256");
		const malformed = structuredClone(f.response);
		malformed.response.signature = url64(new Uint8Array(64).fill(1));
		await expect(
			f.driver.executeSend(f.state, f.prepared.intent, malformed, f.save),
		).rejects.toThrow();
		expect(f.built).toHaveLength(0);
		await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
		const execution = f.durable.journal.at(-1)!;
		f.statuses.set(execution.transaction.signature, "pending");
		f.setBroadcastFailure(true);
		const count = f.built.length;
		expect(await f.driver.executeSend(f.state, f.durable, f.response, f.save)).toEqual({
			status: "pending",
			signature: execution.transaction.signature,
		});
		expect(f.built).toHaveLength(count);
		expect(f.broadcast.at(-1)).toEqual(execution.transaction);
	});

	it("keeps inline ML-DSA intent bindings when algorithm metadata becomes explicit", async () => {
		const f = await fixture();
		const legacy = structuredClone(f.prepared.intent);
		delete legacy.algorithm;

		expect(
			(
				await f.driver.executeSend(
					{ ...f.state, algorithm: "ml-dsa-44", proofTransport: "inline" },
					legacy,
					f.response,
					f.save,
				)
			).status,
		).toBe("confirmed");
	});

	it("persists valid signed wire and replays identical bytes across transport recreation", async () => {
		const f = await concreteFixture();
		expect(
			(await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save)).status,
		).toBe("pending");
		const transaction = VersionedTransaction.deserialize(f.sent[0]!);
		expect(transaction.version).toBe(1);
		const message = transaction.message.serialize();
		expect(
			await Promise.all(
				transaction.signatures.map((sig, index) =>
					transaction.message.staticAccountKeys[index]!.verifySignature(sig, message),
				),
			),
		).toEqual([true]);
		expect((await f.driver.executeSend(f.state, f.durable, f.response, f.save)).status).toBe(
			"pending",
		);
		expect(f.latest).toHaveBeenCalledTimes(1);
		expect(f.sent[1]).toEqual(f.sent[0]);
	});

	it("keeps a confirmed transaction pending after height expiry until finalized history settles", async () => {
		const f = await concreteFixture();
		await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
		f.setHeight(101n);
		f.statuses.mockResolvedValue({
			context: { slot: 10n },
			value: [{ slot: 10n, err: null, confirmationStatus: "confirmed" }],
		} as never);
		expect((await f.driver.reconcileSend(f.state, f.durable)).status).toBe("pending");
		expect(f.latest).toHaveBeenCalledTimes(1);
	});

	it("requires fresh approval after absent history is rechecked beyond finalized expiry", async () => {
		const f = await concreteFixture();
		await f.driver.executeSend(f.state, f.prepared.intent, f.response, f.save);
		f.setHeight(101n);
		const before = f.statuses.mock.calls.length;
		await expect(f.driver.reconcileSend(f.state, f.durable)).rejects.toBeInstanceOf(
			AccountWalletFreshApprovalRequired,
		);
		expect(f.statuses.mock.calls.length - before).toBe(2);
		expect(f.sent).toHaveLength(1);
	});

	it("rejects changed root before preparing or broadcasting a send", async () => {
		const f = await concreteFixture();

		f.data[f.data.length - 1] = f.data[f.data.length - 1]! ^ 1;
		await expect(
			f.driver.prepareSend(f.state, {
				recipient: f.prepared.intent.recipient,
				amount: "0.1",
				origin: ORIGIN,
			}),
		).rejects.toThrow("root or policy mismatch");
		expect(f.send).not.toHaveBeenCalled();
	});
});
