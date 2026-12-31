import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	Connection,
	Keypair,
	PublicKey,
	SYSVAR_INSTRUCTIONS_PUBKEY,
	VersionedTransaction,
	TransactionMessage,
	type TransactionInstruction,
} from "@solana/web3.js";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import {
	createPasskeyWalletChallenge,
	encodePasskeyWalletRevokeScopedSignersAction,
} from "@vegakey/sdk/passkey-wallet";
import {
	createAccountWalletSend,
	createAccountWalletSendDriver,
	AccountWalletFreshApprovalRequired,
	type AccountWalletSendState,
	type AccountWalletSendIntent,
	type AccountWalletSendTransport,
	type AccountWalletSendTransaction,
} from "../../src/api/auth/account-wallet-send";
import type {
	AccountWalletPermissionSnapshot,
	AccountWalletPermissionGrant,
} from "../../src/api/auth/account-wallet-permissions";
import * as sdk from "../../../sdk/src/passkey-wallet";

vi.mock("@vegakey/sdk/passkey-wallet", async () => import("../../../sdk/src/passkey-wallet"));

const ORIGIN = "https://account.example.test";
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const url64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
afterEach(() => vi.restoreAllMocks());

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

async function fixture(
	algorithm: "es256" | "ml-dsa-44" = "es256",
	authorityKind: "cryptographic" | "native" = "cryptographic",
) {
	const pair =
		algorithm === "es256" ? generateKeyPairSync("ec", { namedCurve: "prime256v1" }) : undefined;
	const jwk = pair?.publicKey.export({ format: "jwk" });
	const rawKey = jwk
		? Buffer.concat([
				Buffer.from([2 | (Buffer.from(jwk.y!, "base64url")[31]! & 1)]),
				Buffer.from(jwk.x!, "base64url"),
			])
		: new Uint8Array(1312).fill(3);
	const [wallet, vault, program, payer, signer, policy] = await Promise.all(
		Array.from({ length: 6 }, () => Keypair.generate()),
	);
	const state: AccountWalletSendState = {
		algorithm,
		proofTransport: "inline",
		walletAddress: wallet!.publicKey.toBase58(),
		vaultAddress: vault!.publicKey.toBase58(),
		programAddress: program!.publicKey.toBase58(),
		payerAddress: payer!.publicKey.toBase58(),
		rawPublicKeyBase64: b64(rawKey),
		domain: b64(new Uint8Array(32).fill(2)),
		rpId: "example.test",
		origins: [ORIGIN],
		genesisHash: program!.publicKey.toBase58(),
		rpcUrl: "http://127.0.0.1:8899",
	};
	const target = {
		signerAddress: signer!.publicKey.toBase58(),
		policyAddress: policy!.publicKey.toBase58(),
		grantId: "1",
		policyHash: "ab".repeat(32),
	};
	const grant: AccountWalletPermissionGrant = {
		...target,
		...(authorityKind === "native"
			? { authorityKind: "native" as const, authorityAddress: base58(new Uint8Array(32).fill(33)) }
			: { algorithm: sdk.PasskeyWalletAlgorithm.Es256 }),
		signerStatus: "active",
		grantStatus: "active",
		status: "active",
		controlAddress: program!.publicKey.toBase58(),
		sequence: "0",
		enrollmentEpoch: "0",
		controlEpoch: "0",
		walletNonce: "1",
		remainingTransactions: null,
		remainingInstructions: null,
		remainingNative: "0",
		remainingTokens: [],
		policyBase64: "",
	};
	const snapshot: AccountWalletPermissionSnapshot = {
		observedSlot: "20",
		chainTime: "1000",
		grants: [grant],
	};
	let nonce = 1n;
	let ownerSequence = 1n;
	let chainTime = 1000n;
	let durable: AccountWalletSendIntent | undefined;
	let broadcastFailure = false;
	let revokeOnBroadcast = true;
	let finality: string | null = "20";
	const statuses = new Map<string, "pending" | "confirmed" | "failed" | "expired">();
	const built: { record: AccountWalletSendTransaction; instructions: TransactionInstruction[] }[] =
		[];
	const broadcasts: AccountWalletSendTransaction[] = [];
	const transport: AccountWalletSendTransport = {
		payerAddress: payer!.publicKey,
		readState: vi.fn(async () => ({ nonce, ownerSequence, chainTime })),
		readPermissions: vi.fn(async () => structuredClone(snapshot)),
		finalizedSignatureSlot: vi.fn(async () => finality),
		build: vi.fn(async (instructions) => {
			// A sponsor must never see a signing request before the original proof commits.
			expect(durable?.authorizationBase64).toBeTruthy();
			expect(durable?.nativeAssertionHash).toBeTruthy();
			const record = {
				signature: `signature-${built.length}`,
				wireBase64: b64(Uint8Array.of(built.length)),
				lastValidBlockHeight: "123",
			};
			built.push({ record, instructions });
			return record;
		}),
		reconcile: vi.fn(async (record) => statuses.get(record.signature) ?? "pending"),
		broadcast: vi.fn(async (record) => {
			expect(
				durable?.journal.some(
					(entry) =>
						entry.transaction.signature === record.signature &&
						entry.transaction.wireBase64 === record.wireBase64,
				),
			).toBe(true);
			broadcasts.push(structuredClone(record));
			if (broadcastFailure) throw new Error("Unknown broadcast outcome");
			statuses.set(record.signature, "confirmed");
			if (
				built
					.find((entry) => entry.record.signature === record.signature)!
					.instructions.some((ix) => (ix.data[0]! & 0x7f) === 19)
			) {
				nonce++;
				ownerSequence++;
				if (revokeOnBroadcast) {
					grant.signerStatus = "revoked";
					grant.grantStatus = "revoked";
					grant.status = "revoked";
				}
			}
		}),
	};
	const driver = createAccountWalletSendDriver({ transport: () => transport });
	const prepared = await driver.prepareRevoke(state, { ...target, origin: ORIGIN });
	function responseFor(challenge: string): AuthenticationResponseJSON {
		const auth = new Uint8Array(37);
		auth.set(createHash("sha256").update(state.rpId).digest());
		auth[32] = 5;
		const client = Buffer.from(
			JSON.stringify({ type: "webauthn.get", origin: ORIGIN, challenge, crossOrigin: false }),
		);
		const signature = pair
			? sign(
					"sha256",
					Buffer.concat([auth, createHash("sha256").update(client).digest()]),
					pair.privateKey,
				)
			: new Uint8Array(2420).fill(9);
		return {
			id: "aWQ",
			rawId: "aWQ",
			type: "public-key",
			clientExtensionResults: {},
			response: {
				authenticatorData: url64(auth),
				clientDataJSON: url64(client),
				signature: url64(signature),
			},
		};
	}
	const save = vi.fn(async (intent: AccountWalletSendIntent) => {
		durable = structuredClone(intent);
	});
	return {
		state,
		target,
		grant,
		snapshot,
		driver,
		prepared,
		response: responseFor(prepared.challenge),
		responseFor,
		save,
		built,
		broadcasts,
		statuses,
		transport,
		payer: payer!,
		get durable() {
			return durable!;
		},
		setNonce(value: bigint) {
			nonce = value;
			ownerSequence = value;
		},
		delegateSpend() {
			nonce++;
		},
		setTime(value: bigint) {
			chainTime = value;
		},
		setBroadcastFailure(value: boolean) {
			broadcastFailure = value;
		},
		setRevokeOnBroadcast(value: boolean) {
			revokeOnBroadcast = value;
		},
		setFinality(value: string | null) {
			finality = value;
		},
	};
}

describe("durable scoped permission revoke driver", () => {
	it.each(["es256", "ml-dsa-44"] as const)(
		"revokes a native authority using only its immutable %s root proof",
		async (algorithm) => {
			const f = await fixture(algorithm, "native");
			const result = await f.driver.executeRevoke(f.state, f.prepared.intent, f.response, f.save);
			expect(result).toMatchObject({
				status: "confirmed",
				finalizedSlot: "20",
				snapshot: {
					grants: [
						{
							...f.target,
							authorityKind: "native",
							authorityAddress: f.grant.authorityAddress,
							signerStatus: "revoked",
							grantStatus: "revoked",
						},
					],
				},
			});
			const action = encodePasskeyWalletRevokeScopedSignersAction({
				signerAddresses: [new PublicKey(f.target.signerAddress).toBytes()],
			});
			const authorization = Buffer.from(f.durable.authorizationBase64!, "base64");
			expect(authorization.subarray(18, 18 + authorization.readUInt16LE(16))).toEqual(
				Buffer.from(action),
			);
			const instruction = f.built.at(-1)!.instructions.at(-1)!;
			expect(instruction.data[0]).toBe(147);
			expect(instruction.keys.map((key) => key.pubkey.toBase58())).not.toContain(
				f.grant.authorityAddress,
			);
			expect(f.grant).not.toHaveProperty("algorithm");
		},
	);
	it.each(["es256", "ml-dsa-44"] as const)(
		"executes one exact pair with %s inline proofs",
		async (algorithm) => {
			const f = await fixture(algorithm);
			const expectedAction = encodePasskeyWalletRevokeScopedSignersAction({
				signerAddresses: [new PublicKey(f.target.signerAddress).toBytes()],
			});
			expect(f.prepared.challenge).toBe(
				url64(
					await createPasskeyWalletChallenge({
						programAddress: new PublicKey(f.state.programAddress).toBytes(),
						walletAddress: new PublicKey(f.state.walletAddress).toBytes(),
						domain: Buffer.from(f.state.domain, "base64"),
						nonce: 1n,
						expiry: 1300n,
						kind: 19,
						action: expectedAction,
					}),
				),
			);
			const result = await f.driver.executeRevoke(f.state, f.prepared.intent, f.response, f.save);
			expect(result).toMatchObject({
				status: "confirmed",
				finalizedSlot: "20",
				observedSlot: "20",
				snapshot: { grants: [{ signerStatus: "revoked", grantStatus: "revoked", ...f.target }] },
			});
			const execute = f.built.at(-1)!.instructions;
			expect(execute).toHaveLength(algorithm === "es256" ? 2 : 1);
			const ix = execute.at(-1)!;
			expect(ix.data[0]).toBe(147);
			expect(
				ix.keys.filter((key) => key.pubkey.toBase58() === f.target.signerAddress),
			).toHaveLength(1);
			expect(
				ix.keys.filter((key) => key.pubkey.toBase58() === f.target.policyAddress),
			).toHaveLength(1);
			expect(ix.keys.map((key) => key.pubkey.toBase58())).not.toContain(f.state.vaultAddress);
			for (const address of [f.target.signerAddress, f.target.policyAddress])
				expect(ix.keys.find((key) => key.pubkey.toBase58() === address)).toMatchObject({
					isSigner: false,
					isWritable: true,
				});
			if (algorithm === "es256")
				expect(ix.keys.some((key) => key.pubkey.equals(SYSVAR_INSTRUCTIONS_PUBKEY))).toBe(true);
			const content = Buffer.from(f.durable.authorizationBase64!, "base64");
			expect(content.readBigUInt64LE(0)).toBe(1n);
			expect(content.subarray(18, 18 + content.readUInt16LE(16))).toEqual(
				Buffer.from(expectedAction),
			);
			expect(f.durable.journal.map((entry) => entry.step)).toEqual(["execute"]);
		},
	);

	it.each(["signerAddress", "policyAddress", "grantId", "policyHash"] as const)(
		"rejects a changed finalized %s at preparation and execution",
		async (field) => {
			const f = await fixture();
			f.grant[field] = field.endsWith("Address")
				? (await Keypair.generate()).publicKey.toBase58()
				: field === "grantId"
					? "2"
					: "cd".repeat(32);
			await expect(
				f.driver.prepareRevoke(f.state, { ...f.target, origin: ORIGIN }),
			).rejects.toThrow("finalized permission authority");
			await expect(
				f.driver.executeRevoke(f.state, f.prepared.intent, f.response, f.save),
			).rejects.toThrow("finalized permission authority");
			expect(f.built).toHaveLength(0);
			expect(f.broadcasts).toHaveLength(0);
		},
	);

	it.each(["policyAddress", "grantId", "policyHash"] as const)(
		"binds immutable %s even though kind 19 signs only the signer address",
		async (field) => {
			const f = await fixture();
			const changed = structuredClone(f.prepared.intent);
			changed.revoke[field] =
				field === "policyAddress"
					? (await Keypair.generate()).publicKey.toBase58()
					: field === "grantId"
						? "2"
						: "cd".repeat(32);
			await expect(f.driver.executeRevoke(f.state, changed, f.response, f.save)).rejects.toThrow(
				"does not match",
			);
			expect(f.save).not.toHaveBeenCalled();
			expect(f.built).toHaveLength(0);
		},
	);

	it.each(["signerStatus", "grantStatus", "observedSlot", "finality"] as const)(
		"does not confirm when %s evidence is missing",
		async (field) => {
			const f = await fixture();
			f.setRevokeOnBroadcast(false);
			f.grant.signerStatus = "revoked";
			f.grant.grantStatus = "revoked";
			if (field === "signerStatus") f.grant.signerStatus = "active";
			if (field === "grantStatus") f.grant.grantStatus = "active";
			if (field === "observedSlot") f.snapshot.observedSlot = "19";
			if (field === "finality") f.setFinality(null);
			await expect(
				f.driver.executeRevoke(f.state, f.prepared.intent, f.response, f.save),
			).rejects.toThrow(
				field === "finality" ? "not finalized successfully" : "both permission accounts",
			);
		},
	);

	it("retains the exact wire after unknown submission and read-only recovery cannot replace or broadcast it", async () => {
		const f = await fixture();
		f.setBroadcastFailure(true);
		const first = await f.driver.executeRevoke(f.state, f.prepared.intent, f.response, f.save);
		expect(first.status).toBe("pending");
		const durable = structuredClone(f.durable);
		f.setTime(9999n);
		f.setNonce(2n); // Neither expiry nor a changed nonce can replace an unresolved wire.
		expect(await f.driver.reconcileRevoke(f.state, durable)).toEqual(first);
		expect(f.broadcasts).toHaveLength(1);
		expect(await f.driver.executeRevoke(f.state, durable, f.response, f.save)).toEqual(first);
		expect(f.built).toHaveLength(1);
		expect(f.broadcasts).toHaveLength(2);
		expect(f.broadcasts[1]).toEqual(f.broadcasts[0]);
		expect(f.durable).toEqual(durable);
		f.statuses.set(first.signature!, "confirmed");
		f.grant.signerStatus = "revoked";
		f.grant.grantStatus = "revoked";
		expect(await f.driver.reconcileRevoke(f.state, durable)).toMatchObject({
			...first,
			status: "confirmed",
			finalizedSlot: "20",
		});
		expect(f.broadcasts).toHaveLength(2);
		expect(f.built).toHaveLength(1);
	});

	it.each(["proof", "wire"] as const)(
		"does not cross a failed durable %s write",
		async (failure) => {
			const f = await fixture();
			const save = async (next: AccountWalletSendIntent) => {
				if (failure === "proof" || next.journal.length) throw new Error("Database write failed");
				await f.save(next);
			};
			await expect(
				f.driver.executeRevoke(f.state, f.prepared.intent, f.response, save),
			).rejects.toThrow("Database write failed");
			expect(f.built).toHaveLength(failure === "proof" ? 0 : 1);
			expect(f.broadcasts).toHaveLength(0);
			expect(f.prepared.intent.journal).toHaveLength(0);
		},
	);

	it("keeps unknown inline wire pending after its target closes", async () => {
		const f = await fixture();
		f.setBroadcastFailure(true);
		const pending = await f.driver.executeRevoke(f.state, f.prepared.intent, f.response, f.save);
		const retained = structuredClone(f.durable);
		f.snapshot.grants = [];
		f.setNonce(3n);
		f.setTime(9999n);
		vi.mocked(f.transport.readPermissions!).mockClear();
		expect(await f.driver.reconcileRevoke(f.state, retained)).toEqual(pending);
		expect(await f.driver.executeRevoke(f.state, retained, f.response, f.save)).toEqual(pending);
		expect(f.transport.readPermissions).not.toHaveBeenCalled();
		expect(f.built).toHaveLength(1);
		expect(f.broadcasts).toHaveLength(2);
		expect(f.broadcasts[1]).toEqual(f.broadcasts[0]);
	});

	it.each([
		["failed", 1n],
		["failed", 3n],
		["expired", 1n],
		["expired", 3n],
	] as const)(
		"releases exact inline %s outcome with nonce %s after target closure",
		async (outcome, nonce) => {
			const f = await fixture();
			f.setBroadcastFailure(true);
			const pending = await f.driver.executeRevoke(f.state, f.prepared.intent, f.response, f.save);
			const retained = structuredClone(f.durable);
			f.snapshot.grants = [];
			f.statuses.set(pending.signature!, outcome);
			f.setNonce(nonce);
			vi.mocked(f.transport.readPermissions!).mockClear();
			await expect(f.driver.reconcileRevoke(f.state, retained)).rejects.toBeInstanceOf(
				AccountWalletFreshApprovalRequired,
			);
			await expect(
				f.driver.executeRevoke(f.state, retained, f.response, f.save),
			).rejects.toBeInstanceOf(AccountWalletFreshApprovalRequired);
			expect(f.transport.readPermissions).not.toHaveBeenCalled();
			expect(f.built).toHaveLength(1);
			expect(f.broadcasts).toHaveLength(1);
		},
	);

	it.each(["closed", "policyHash", "grantId"] as const)(
		"releases confirmed execution with fresh %s target evidence without claiming success",
		async (change) => {
			const f = await fixture();
			f.setBroadcastFailure(true);
			const pending = await f.driver.executeRevoke(f.state, f.prepared.intent, f.response, f.save);
			const retained = structuredClone(f.durable);
			f.statuses.set(pending.signature!, "confirmed");
			f.setNonce(3n);
			if (change === "closed") f.snapshot.grants = [];
			else f.grant[change] = change === "grantId" ? "2" : "cd".repeat(32);
			await expect(f.driver.reconcileRevoke(f.state, retained)).rejects.toBeInstanceOf(
				AccountWalletFreshApprovalRequired,
			);
			await expect(
				f.driver.executeRevoke(f.state, retained, f.response, f.save),
			).rejects.toBeInstanceOf(AccountWalletFreshApprovalRequired);
			expect(f.built).toHaveLength(1);
			expect(f.broadcasts).toHaveLength(1);
		},
	);

	it("keeps stale missing authority retryable after exact successful finalization", async () => {
		const f = await fixture();
		f.setBroadcastFailure(true);
		const pending = await f.driver.executeRevoke(f.state, f.prepared.intent, f.response, f.save);
		const retained = structuredClone(f.durable);
		f.statuses.set(pending.signature!, "confirmed");
		f.setNonce(3n);
		f.snapshot.grants = [];
		f.snapshot.observedSlot = "19";
		for (const recover of [
			() => f.driver.reconcileRevoke(f.state, retained),
			() => f.driver.executeRevoke(f.state, retained, f.response, f.save),
		]) {
			const error = await recover().catch((cause: unknown) => cause);
			expect(error).toBeInstanceOf(Error);
			expect(error).not.toBeInstanceOf(AccountWalletFreshApprovalRequired);
		}
		f.snapshot.observedSlot = "20";
		await expect(f.driver.reconcileRevoke(f.state, retained)).rejects.toBeInstanceOf(
			AccountWalletFreshApprovalRequired,
		);
		expect(f.built).toHaveLength(1);
		expect(f.broadcasts).toHaveLength(1);
	});

	it.each([
		["state", undefined],
		["state", "payload"],
		["intent", undefined],
		["intent", "payload"],
	] as const)(
		"retains an old %s journal with %s proof transport without replay or fresh approval",
		async (target, proofTransport) => {
			const f = await fixture();
			const state = structuredClone(f.state);
			const retained = structuredClone(f.prepared.intent);
			Object.assign(retained, {
				authorizationBase64: b64(Uint8Array.of(1, 2, 3)),
				nativeAssertionHash: "ab".repeat(32),
				payloadSecretBase64: b64(new Uint8Array(64).fill(7)),
			});
			retained.journal.push({
				step: "setup",
				transaction: {
					signature: "old-setup-signature",
					wireBase64: b64(Uint8Array.of(4, 5, 6)),
					lastValidBlockHeight: "123",
				},
			});
			const legacy = target === "state" ? state : retained;
			// Model persisted records from before the inline-only contract.
			if (proofTransport === undefined) delete legacy.proofTransport;
			else Object.assign(legacy, { proofTransport });
			await f.save(retained);
			const original = structuredClone(retained);
			const durable = structuredClone(f.durable);
			f.save.mockClear();
			vi.mocked(f.transport.reconcile).mockClear();
			vi.mocked(f.transport.readState).mockClear();
			vi.mocked(f.transport.readPermissions!).mockClear();
			for (const recover of [
				() => f.driver.reconcileRevoke(state, retained),
				() => f.driver.executeRevoke(state, retained, f.response, f.save),
			]) {
				const error = await recover().catch((cause: unknown) => cause);
				expect(error).toBeInstanceOf(Error);
				expect(error).not.toBeInstanceOf(AccountWalletFreshApprovalRequired);
				expect((error as Error).message).toBe(
					"This retained wallet operation does not use inline proofs. Keep its transaction journal and resolve its outcome before requesting a new approval.",
				);
			}
			expect(retained).toEqual(original);
			expect(f.durable).toEqual(durable);
			expect(f.save).not.toHaveBeenCalled();
			expect(f.transport.reconcile).not.toHaveBeenCalled();
			expect(f.transport.readState).not.toHaveBeenCalled();
			expect(f.transport.readPermissions).not.toHaveBeenCalled();
			expect(f.built).toHaveLength(0);
			expect(f.broadcasts).toHaveLength(0);
		},
	);

	it("retains retryable RPC failures after finalized execution", async () => {
		const f = await fixture();
		f.setBroadcastFailure(true);
		const pending = await f.driver.executeRevoke(f.state, f.prepared.intent, f.response, f.save);
		f.statuses.set(pending.signature!, "confirmed");
		f.setNonce(2n);
		vi.mocked(f.transport.readPermissions!).mockRejectedValue(
			new Error("Permission RPC unavailable"),
		);
		const error = await f.driver
			.reconcileRevoke(f.state, f.durable)
			.catch((cause: unknown) => cause);
		expect(error).toBeInstanceOf(Error);
		expect(error).not.toBeInstanceOf(AccountWalletFreshApprovalRequired);
		expect(f.built).toHaveLength(1);
		expect(f.broadcasts).toHaveLength(1);
	});

	it("retains the same approved owner sequence across delegate activity with inline proofs", async () => {
		const f = await fixture();
		expect(f.prepared.intent.nonce).toBe("1");
		f.delegateSpend();
		const build = f.transport.build;
		f.transport.build = async (...args) => {
			// Delegate activity can interleave the signing boundary
			// immediately before the revoke broadcast.
			f.delegateSpend();
			return build(...args);
		};
		const result = await f.driver.executeRevoke(f.state, f.prepared.intent, f.response, f.save);
		expect(result.status).toBe("confirmed");
		const state = await f.transport.readState();
		expect(state.ownerSequence).toBe(2n);
		expect(state.nonce).toBeGreaterThan(state.ownerSequence);
		expect(f.durable.nonce).toBe("1");
		expect((await f.driver.reconcileRevoke(f.state, f.durable)).status).toBe("confirmed");
	});

	it("does not mistake delegate nonce progress for finalized root revocation", async () => {
		const f = await fixture();
		f.setBroadcastFailure(true);
		const pending = await f.driver.executeRevoke(f.state, f.prepared.intent, f.response, f.save);
		f.delegateSpend();
		f.statuses.set(pending.signature!, "confirmed");
		await expect(f.driver.reconcileRevoke(f.state, f.durable)).rejects.toThrow("did not advance");
	});

	it("rejects consumed nonce or expired approval before signing", async () => {
		const f = await fixture();
		f.setNonce(2n);
		await expect(
			f.driver.executeRevoke(f.state, f.prepared.intent, f.response, f.save),
		).rejects.toBeInstanceOf(AccountWalletFreshApprovalRequired);
		f.setNonce(1n);
		f.setTime(1300n);
		await expect(
			f.driver.executeRevoke(f.state, f.prepared.intent, f.response, f.save),
		).rejects.toBeInstanceOf(AccountWalletFreshApprovalRequired);
		expect(f.built).toHaveLength(0);
	});
});

function account(data: Buffer, owner: PublicKey, executable = false) {
	return { data, owner, executable, lamports: 1n } as never;
}

async function concreteFixture(
	sponsorSign?: (wire: Uint8Array, payer: Keypair) => Promise<Uint8Array>,
) {
	const f = await fixture();
	const program = new PublicKey(f.state.programAddress),
		wallet = new PublicKey(f.state.walletAddress),
		signer = new PublicKey(f.target.signerAddress);
	const [vault, vaultBump] = await PublicKey.findProgramAddress(
		[...sdk.getPasskeyWalletVaultSeeds(wallet.toBytes())],
		program,
	);
	const pdas = await sdk.derivePasskeyWalletPermissionAddresses({
		programAddress: program.toBytes(),
		walletAddress: wallet.toBytes(),
		signerAddress: signer.toBytes(),
	});
	f.state.vaultAddress = vault.toBase58();
	f.target.policyAddress = new PublicKey(pdas.policyAddress).toBase58();
	function baseData(isSigner: boolean) {
		const data = Buffer.alloc(
			sdk.getPasskeyWalletAlgorithmAdapter(sdk.PasskeyWalletAlgorithm.Es256).accountSize,
		);
		data.write(isSigner ? "VGSIG001" : "VGWAL001");
		data[9] = vaultBump;
		data[11] = 1;
		data[12] = 1;
		data.set(Buffer.from(f.state.domain, "base64"), 24);
		data.set(createHash("sha256").update(f.state.rpId).digest(), 56);
		const origins = Buffer.from(f.state.origins.join("\n"));
		data.writeUInt16LE(origins.length, 88);
		data.set(origins, 90);
		data.set(Buffer.from(f.state.rawPublicKeyBase64, "base64"), 384);
		if (isSigner) {
			data[10] = 1;
			data.set(wallet.toBytes(), 288);
			data.set(pdas.policyAddress, 320);
		} else {
			data[13] = 1;
			data.writeBigUInt64LE(1n, 16);
			data.writeBigUInt64LE(1n, 368);
		}
		return data;
	}
	const parent = baseData(false),
		signerData = baseData(true),
		controlData = Buffer.alloc(64);
	controlData.write("VGGC0001");
	controlData[8] = 1;
	controlData[9] = pdas.controlBump;
	controlData.set(wallet.toBytes(), 16);
	const policy = sdk.permissions.transfers({
		validFrom: 500n,
		validUntil: 1500n,
		nativeSol: { total: 99n },
		maxTransactions: 10,
	});
	const policyBytes = sdk.encodePasskeyWalletPermissionPolicy(policy),
		policyData = Buffer.alloc(1536);
	policyData.write("VGGRT001");
	policyData[8] = 1;
	policyData[9] = 1;
	policyData[10] = pdas.policyBump;
	policyData[11] = 1;
	policyData.writeUInt16LE(policyBytes.length, 12);
	policyData[14] = policy.maxTransactions === 0n ? 0 : 1;
	policyData.set(wallet.toBytes(), 16);
	policyData.writeBigUInt64LE(1n, 48);
	policyData.set(signer.toBytes(), 56);
	policyData.writeBigInt64LE(500n, 88);
	policyData.writeBigInt64LE(1500n, 96);
	policyData.writeBigUInt64LE(policy.maxTransactions, 112);
	policyData.writeBigUInt64LE(0n, 120);
	policyData.writeBigUInt64LE(99n, 128);
	const policyHash = await sdk.hashPasskeyWalletPermissionPolicy(policyBytes);
	policyData.set(policyHash, 200);
	policyData.set(policyBytes, 256);
	f.target.policyHash = Buffer.from(policyHash).toString("hex");
	const clock = Buffer.alloc(40);
	clock.writeBigUInt64LE(20n, 0);
	clock.writeBigInt64LE(1000n, 32);
	let observedSlot = 20n;
	let policyClosed = false;
	const genesis = vi
		.spyOn(Connection.prototype, "getGenesisHash")
		.mockRejectedValue(new Error("Genesis must not be read"));
	vi.spyOn(Connection.prototype, "getAccountInfo").mockImplementation(async (address) => {
		if (address.equals(program))
			return account(
				Buffer.alloc(36),
				new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"),
				true,
			);
		if (address.equals(wallet)) return account(parent, program);
		if (address.toBase58() === "SysvarC1ock11111111111111111111111111111111")
			return account(clock, new PublicKey("Sysvar1111111111111111111111111111111111111"));
		throw new Error("Unexpected account read");
	});
	vi.spyOn(Connection.prototype, "getAccountInfoAndContext").mockImplementation(
		async (key, config) =>
			({
				context: { slot: observedSlot },
				value: await Connection.prototype.getAccountInfo(key, config),
			}) as never,
	);
	const discover = vi.spyOn(Connection.prototype, "getProgramAccounts").mockImplementation(
		async () =>
			({
				context: { slot: 19n },
				value: policyClosed
					? []
					: [{ pubkey: new PublicKey(pdas.policyAddress), account: account(policyData, program) }],
			}) as never,
	);
	vi.spyOn(Connection.prototype, "getMultipleAccountsInfoAndContext").mockImplementation(
		async (keys, config) =>
			({
				context: {
					slot:
						keys[0]?.equals(program) &&
						typeof config === "object" &&
						(config.minContextSlot ?? 0n) > observedSlot
							? config.minContextSlot
							: observedSlot,
				},
				value: keys[0]?.equals(program)
					? await Promise.all(keys.map((key) => Connection.prototype.getAccountInfo(key, config)))
					: [
							account(parent, program),
							account(clock, new PublicKey("Sysvar1111111111111111111111111111111111111")),
							account(controlData, program),
							account(policyData, program),
							account(signerData, program),
						].slice(0, policyClosed ? 3 : 5),
			}) as never,
	);
	const history = vi
		.spyOn(Connection.prototype, "getSignaturesForAddress")
		.mockRejectedValue(new Error("Display metadata must not be read"));
	const transactions = vi
		.spyOn(Connection.prototype, "getTransaction")
		.mockRejectedValue(new Error("Display metadata must not be read"));
	const latest = vi.spyOn(Connection.prototype, "getLatestBlockhashAndContext").mockResolvedValue({
		context: { slot: 200n },
		value: { blockhash: f.state.programAddress, lastValidBlockHeight: 123n },
	} as never);
	const statuses = vi
		.spyOn(Connection.prototype, "getSignatureStatuses")
		.mockResolvedValue({ context: { slot: 20n }, value: [null] } as never);
	const rpcFetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
		const request = JSON.parse(String(init?.body));
		if (request.method === "getProgramAccounts") {
			expect(request.params[1].commitment).toBe("finalized");
			expect(request.params[1].withContext).toBe(true);
			return Response.json({
				jsonrpc: "2.0",
				id: request.id,
				result: {
					context: { slot: 19 },
					value: [
						{
							pubkey: f.target.policyAddress,
							account: {
								data: [policyData.toString("base64"), "base64"],
								owner: program.toBase58(),
								executable: false,
								lamports: 1,
								rentEpoch: 0,
							},
						},
					],
				},
			});
		}
		expect(request.method).toBe("getBlockHeight");
		return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: 1 }), {
			headers: { "Content-Type": "application/json" },
		});
	});
	const driver = createAccountWalletSend({
		rpcUrl: f.state.rpcUrl,
		genesisHash: f.state.genesisHash,
		programAddress: f.state.programAddress,
		domain: f.state.domain,
		...(sponsorSign
			? {
					sponsor: {
						address: f.payer.publicKey.toBase58(),
						signTransaction: (wire: Uint8Array) => sponsorSign(wire, f.payer),
					},
				}
			: { payer: f.payer }),
		proofTransport: "inline",
	});
	const prepared = await driver.prepareRevoke!(f.state, { ...f.target, origin: ORIGIN });
	let durable: AccountWalletSendIntent;
	const sent: Uint8Array[] = [];
	vi.spyOn(Connection.prototype, "sendRawTransaction").mockImplementation(async (wire) => {
		expect(durable.authorizationBase64).toBeTruthy();
		expect(durable.journal[0]!.transaction.wireBase64).toBe(b64(Uint8Array.from(wire)));
		sent.push(Uint8Array.from(wire));
		throw new Error("Unknown submission");
	});
	return {
		...f,
		driver,
		prepared,
		response: f.responseFor(prepared.challenge),
		save: async (next: AccountWalletSendIntent) => {
			durable = structuredClone(next);
		},
		get retained() {
			return durable;
		},
		genesis,
		latest,
		statuses,
		sent,
		history,
		transactions,
		discover,
		rpcFetch,
		setNonce(value: bigint) {
			parent.writeBigUInt64LE(value, 16);
			parent.writeBigUInt64LE(value, 368);
		},
		revoke() {
			signerData[10] = 2;
			policyData[9] = 2;
		},
		closePolicy() {
			policyClosed = true;
		},
		setObservedSlot(value: bigint) {
			observedSlot = value;
			clock.writeBigUInt64LE(value, 0);
		},
	};
}

describe("concrete revoke finality and journal validation", () => {
	it("terminates retained successful execution after a later root action closes its policy", async () => {
		const f = await concreteFixture();
		const pending = await f.driver.executeRevoke!(f.state, f.prepared.intent, f.response, f.save);
		f.setNonce(3n);
		f.revoke();
		f.closePolicy();
		f.setObservedSlot(21n);
		f.statuses.mockResolvedValue({
			context: { slot: 21n },
			value: [{ slot: 20n, err: null, confirmationStatus: "finalized" }],
		} as never);
		await expect(f.driver.reconcileRevoke!(f.state, f.retained)).rejects.toBeInstanceOf(
			AccountWalletFreshApprovalRequired,
		);
		await expect(
			f.driver.executeRevoke!(f.state, f.retained, f.response, f.save),
		).rejects.toBeInstanceOf(AccountWalletFreshApprovalRequired);
		expect(pending.status).toBe("pending");
		expect(f.sent).toHaveLength(1);
		expect(f.latest).toHaveBeenCalledTimes(1);
	});

	it("writes explicit finalized discovery commitment through the real RPC request serializer", async () => {
		const f = await concreteFixture();
		f.discover.mockRestore();
		const prepared = await f.driver.prepareRevoke!(f.state, { ...f.target, origin: ORIGIN });
		expect(prepared.intent.revoke).toEqual(f.target);
		expect(f.rpcFetch).toHaveBeenCalledTimes(1);
		const request = JSON.parse(String(f.rpcFetch.mock.calls[0]![1]?.body));
		expect(request.method).toBe("getProgramAccounts");
		expect(request.params[1]).toMatchObject({ commitment: "finalized", withContext: true });
		expect(f.genesis).not.toHaveBeenCalled();
		expect(f.sent).toEqual([]);
	});

	it("sponsors the exact revoke message with no delegate or vault signer after the proof commits", async () => {
		let proofCommitted = false;
		let approvedMessage: Uint8Array | undefined;
		const sponsorSign = vi.fn(async (wire: Uint8Array, payer: Keypair) => {
			expect(proofCommitted).toBe(true);
			const transaction = VersionedTransaction.deserialize(wire);
			expect(transaction.message.header.numRequiredSignatures).toBe(1);
			expect(transaction.message.staticAccountKeys[0]!.equals(payer.publicKey)).toBe(true);
			expect(transaction.signatures[0]!.some(Boolean)).toBe(false);
			approvedMessage = transaction.message.serialize();
			await transaction.sign([payer]);
			return transaction.serialize();
		});
		const f = await concreteFixture(sponsorSign);
		const result = await f.driver.executeRevoke!(
			f.state,
			f.prepared.intent,
			f.response,
			async (next) => {
				await f.save(next);
				proofCommitted = Boolean(next.authorizationBase64 && next.nativeAssertionHash);
			},
		);
		expect(result.status).toBe("pending");
		expect(sponsorSign).toHaveBeenCalledTimes(1);
		const transaction = VersionedTransaction.deserialize(f.sent[0]!);
		expect(transaction.message.serialize()).toEqual(approvedMessage!);
		const signerAddresses = transaction.message.staticAccountKeys
			.slice(0, transaction.message.header.numRequiredSignatures)
			.map((key) => key.toBase58());
		expect(signerAddresses).toEqual([f.state.payerAddress]);
		expect(signerAddresses).not.toContain(f.target.signerAddress);
		expect(signerAddresses).not.toContain(f.state.vaultAddress);
		const revoke = TransactionMessage.decompile(transaction.message).instructions.at(-1)!;
		expect(revoke.data[0]).toBe(147);
		expect(revoke.keys.filter((key) => key.isSigner)).toEqual([]);
		expect(revoke.keys.map((key) => key.pubkey.toBase58())).toContain(f.target.policyAddress);
		expect(f.retained.journal[0]!.transaction.wireBase64).toBe(b64(f.sent[0]!));
	});

	it("rejects a sponsor changing the revoke policy account before journaling or broadcast", async () => {
		const sponsorSign = vi.fn(async (wire: Uint8Array, payer: Keypair) => {
			const transaction = VersionedTransaction.deserialize(wire);
			const revoke = TransactionMessage.decompile(transaction.message).instructions.at(-1)!;
			const policy = revoke.keys[2]!.pubkey;
			const index = transaction.message.staticAccountKeys.findIndex((key) => key.equals(policy));
			transaction.message.staticAccountKeys[index] = (await Keypair.generate()).publicKey;
			await transaction.sign([payer]);
			return transaction.serialize();
		});
		const f = await concreteFixture(sponsorSign);
		await expect(
			f.driver.executeRevoke!(f.state, f.prepared.intent, f.response, f.save),
		).rejects.toThrow("Sponsor changed the transaction");
		expect(sponsorSign).toHaveBeenCalledTimes(1);
		expect(f.retained.authorizationBase64).toBeTruthy();
		expect(f.retained.journal).toEqual([]);
		expect(f.sent).toEqual([]);
	});

	it("uses authority-only reads and exact finalized signature plus fresh revoked state without genesis RPC", async () => {
		const f = await concreteFixture();
		const result = await f.driver.executeRevoke!(f.state, f.prepared.intent, f.response, f.save);
		expect(result.status).toBe("pending");
		expect(VersionedTransaction.deserialize(f.sent[0]!).version).toBe(1);
		expect(f.history).not.toHaveBeenCalled();
		expect(f.transactions).not.toHaveBeenCalled();
		f.setNonce(2n);
		f.revoke();
		f.statuses.mockResolvedValue({
			context: { slot: 20n },
			value: [{ slot: 20n, err: null, confirmationStatus: "finalized" }],
		} as never);
		expect(await f.driver.reconcileRevoke!(f.state, f.retained)).toMatchObject({
			status: "confirmed",
			signature: result.signature,
			finalizedSlot: "20",
			observedSlot: "20",
		});
		expect(f.sent).toHaveLength(1);
		expect(f.latest).toHaveBeenCalledTimes(1);
		expect(f.genesis).not.toHaveBeenCalled();
		expect(
			f.statuses.mock.calls.every(
				(call) => call[0]![0] === result.signature && call[1]?.searchTransactionHistory === true,
			),
		).toBe(true);
	});

	it.each(["confirmed", "missing-error", "failed", "stale"] as const)(
		"cannot confirm %s evidence even when permission accounts show revoked",
		async (evidence) => {
			const f = await concreteFixture();
			await f.driver.executeRevoke!(f.state, f.prepared.intent, f.response, f.save);
			f.revoke();
			const status = {
				slot: 20n,
				confirmationStatus: evidence === "confirmed" ? "confirmed" : "finalized",
				...(evidence === "missing-error"
					? {}
					: { err: evidence === "failed" ? { InstructionError: [0, "InvalidArgument"] } : null }),
			};
			f.statuses.mockResolvedValue({ context: { slot: 20n }, value: [status] } as never);
			if (evidence === "confirmed")
				expect((await f.driver.reconcileRevoke!(f.state, f.retained)).status).toBe("pending");
			else {
				if (evidence === "stale") {
					f.setNonce(2n);
					f.setObservedSlot(19n);
				}
				await expect(f.driver.reconcileRevoke!(f.state, f.retained)).rejects.toThrow(
					evidence === "missing-error"
						? "Invalid finalized transaction status"
						: evidence === "failed"
							? "new native approval"
							: "both permission accounts",
				);
			}
			expect(f.sent).toHaveLength(1);
		},
	);

	it("rejects a changed exact pair in a retained signed transaction before broadcast", async () => {
		const f = await concreteFixture();
		await f.driver.executeRevoke!(f.state, f.prepared.intent, f.response, f.save);
		const changed = structuredClone(f.retained);
		const record = changed.journal[0]!.transaction;
		const tx = VersionedTransaction.deserialize(Buffer.from(record.wireBase64, "base64"));
		const index = tx.message.staticAccountKeys.findIndex(
			(key) => key.toBase58() === f.target.policyAddress,
		);
		tx.message.staticAccountKeys[index] = (await Keypair.generate()).publicKey;
		await tx.sign([f.payer]);
		record.wireBase64 = b64(tx.serialize());
		record.signature = base58(tx.signatures[0]!);
		await expect(f.driver.executeRevoke!(f.state, changed, f.response, f.save)).rejects.toThrow(
			"message",
		);
		expect(f.sent).toHaveLength(1);
	});
	it("reconciles a retained v0 revoke without broadcasting it", async () => {
		const f = await concreteFixture();
		await f.driver.executeRevoke!(f.state, f.prepared.intent, f.response, f.save);
		const changed = structuredClone(f.retained);
		const record = changed.journal[0]!.transaction;
		const original = VersionedTransaction.deserialize(Buffer.from(record.wireBase64, "base64"));
		const message = TransactionMessage.decompile(original.message);
		const tx = new VersionedTransaction(message.compileToV0Message());
		await tx.sign([f.payer]);
		record.wireBase64 = b64(tx.serialize());
		record.signature = base58(tx.signatures[0]!);
		await expect(f.driver.reconcileRevoke!(f.state, changed)).resolves.toMatchObject({
			status: "pending",
		});
		await expect(f.driver.executeRevoke!(f.state, changed, f.response, f.save)).rejects.toThrow(
			"v1",
		);
		expect(f.sent).toHaveLength(1);
	});
});
