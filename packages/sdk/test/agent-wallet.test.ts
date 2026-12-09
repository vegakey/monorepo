import { PasskeyWalletAlgorithm } from "../src/passkey-wallet";
// @vitest-environment node
import { createHash, createPrivateKey, createPublicKey, verify } from "node:crypto";
import { chmod, mkdtemp, readFile, readdir, realpath, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	agentWalletRequest,
	assertAgentWalletSnapshot,
	createAgentSoftwareAssertion,
	createAgentWalletKey,
	parseAgentWalletBinding,
	parseAgentWalletInstructions,
	parseAgentWalletKey,
	parseAgentWalletRequest,
	readAgentWalletJson,
	reconcileAgentWallet,
	withAgentWalletLock,
	writeAgentWalletJson,
	type AgentWalletBinding,
	type AgentWalletJournal,
} from "../src/agent-wallet";
import { normalizePasskeyWalletEs256Signature } from "../src/passkey-wallet";
import type { PasskeyWalletPermissionSnapshot } from "../src/passkey-wallet-client";
import { validateNativeWalletGrantBinding } from "../src/native-wallet-session";
import {
	derivePasskeyWalletPermissionAddresses,
	encodePasskeyWalletPermissionPolicy,
	hashPasskeyWalletPermissionPolicy,
	permissions,
	type PasskeyWalletPermissionPolicy,
} from "../src/passkey-wallet/permissions";

const key = createAgentWalletKey("Local agent");
const rpId = "example.com";
const origin = "https://agents.example.com";
const policy = permissions.transfers({
	validUntil: 2_000_000_000n,
	nativeSol: { total: 100n },
	maxTransactions: 3,
});

describe("agent instruction input", () => {
	it.each([9, 17, 255])("parses %i instructions within the batch wire count", (count) => {
		const call = {
			programId: "11111111111111111111111111111111",
			keys: [],
			dataBase64: "",
		};
		expect(
			parseAgentWalletInstructions(Array.from({ length: count }, () => ({ ...call }))),
		).toHaveLength(count);
	});
	it("retains the wire count and instruction data bounds", () => {
		const call = {
			programId: "11111111111111111111111111111111",
			keys: [],
			dataBase64: "",
		};
		expect(() => parseAgentWalletInstructions([])).toThrow("1..255");
		expect(() =>
			parseAgentWalletInstructions(Array.from({ length: 256 }, () => ({ ...call }))),
		).toThrow("1..255");
		expect(() =>
			parseAgentWalletInstructions([
				{ ...call, dataBase64: Buffer.alloc(1025).toString("base64") },
			]),
		).toThrow("1024");
	});
});

const journal: AgentWalletJournal = {
	signature: "blocked-signature",
	kind: "execute",
	lastValidBlockHeight: "100",
	transaction: "AQ==",
};
const dirs: string[] = [];
afterEach(async () => {
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function temp() {
	const dir = await mkdtemp(join(tmpdir(), "vegakey-agent-wallet-"));
	dirs.push(dir);
	return dir;
}
async function binding(
	requested: PasskeyWalletPermissionPolicy = policy,
): Promise<AgentWalletBinding> {
	const wallet = (await Keypair.generate()).publicKey;
	const program = (await Keypair.generate()).publicKey;
	const signer = (await Keypair.generate()).publicKey;
	const pdas = await derivePasskeyWalletPermissionAddresses({
		programAddress: program.toBytes(),
		walletAddress: wallet.toBytes(),
		signerAddress: signer.toBytes(),
	});
	const bytes = encodePasskeyWalletPermissionPolicy(requested);
	return {
		...agentWalletRequest(key),
		signerAddress: signer.toBase58(),
		policyAddress: new PublicKey(pdas.policyAddress).toBase58(),
		policyBase64: Buffer.from(bytes).toString("base64"),
		policyHash: Buffer.from(await hashPasskeyWalletPermissionPolicy(bytes)).toString("hex"),
		wallet: {
			walletAddress: wallet.toBase58(),
			address: (await Keypair.generate()).publicKey.toBase58(),
			programAddress: program.toBase58(),
			genesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
			domain: Buffer.alloc(32, 1).toString("base64"),
			publicKey: key.publicKey,
			algorithm: PasskeyWalletAlgorithm.Es256,
			rpId,
			origins: [origin],
			network: "devnet",
		},
	};
}
function snapshot(b: AgentWalletBinding): PasskeyWalletPermissionSnapshot {
	const publicKey = Uint8Array.from(Buffer.from(b.publicKey, "base64"));
	return {
		signer: {
			signerAddress: b.signerAddress,
			status: "active",
			parentWalletAddress: new PublicKey(b.wallet.walletAddress).toBytes(),
			vaultBump: 1,
			algorithm: PasskeyWalletAlgorithm.Es256,
			publicKey,
			currentPublicKey: null,
			keyIdentity: publicKey,
			rootIdentity: publicKey,
			publicKeyHash: null,
			domain: Buffer.from(b.wallet.domain, "base64"),
			rpIdHash: createHash("sha256").update(rpId).digest(),
			origin,
			origins: [origin],
			originMode: 1,
			preparedVerifyingKey: new Uint8Array(),
			policyAddress: new PublicKey(b.policyAddress).toBytes(),
		},
		permission: {
			status: "active",
			bump: 1,
			algorithm: PasskeyWalletAlgorithm.Es256,
			walletAddress: new PublicKey(b.wallet.walletAddress).toBytes(),
			signerAddress: new PublicKey(b.signerAddress).toBytes(),
			grantId: 1n,
			sequence: 0n,
			remainingTransactions: 3n,
			remainingInstructions: null,
			remainingNative: 100n,
			remainingTokens: [],
			policyHash: Buffer.from(b.policyHash, "hex"),
			enrollmentEpoch: 0n,
			policy,
		},
		policyAddress: b.policyAddress,
		controlAddress: b.wallet.address,
		controlEpoch: 0n,
		chainTime: 1n,
		observedSlot: 1n,
		walletNonce: 0n,
		executable: true,
	};
}
function rpc(statuses: unknown[], height = 100) {
	const getSignatureStatuses = vi.fn();
	for (const status of statuses)
		getSignatureStatuses.mockResolvedValueOnce({ context: { slot: 1 }, value: [status] });
	const getBlockHeight = vi.fn().mockResolvedValue(height);
	return {
		connection: { getSignatureStatuses, getBlockHeight } as unknown as Pick<
			Connection,
			"getSignatureStatuses" | "getBlockHeight"
		>,
		getSignatureStatuses,
		getBlockHeight,
	};
}

describe("agent software key and assertion", () => {
	it("keeps generated request names within the portal's 80-character limit", () => {
		expect(createAgentWalletKey("a".repeat(80)).name).toHaveLength(80);
		expect(() => createAgentWalletKey("a".repeat(81))).toThrow(/name/);
		expect(() =>
			parseAgentWalletRequest({ ...agentWalletRequest(key), name: "a".repeat(81) }),
		).toThrow(/name/);
	});
	it("generates a matching P-256 key and exports only public request fields", () => {
		expect(parseAgentWalletKey(key)).toEqual(key);
		expect(createPrivateKey(key.privateKey).asymmetricKeyDetails?.namedCurve).toBe("prime256v1");
		expect(Buffer.from(key.publicKey, "base64")).toHaveLength(33);
		expect(agentWalletRequest(key)).toEqual({
			version: 1,
			name: key.name,
			publicKey: key.publicKey,
		});
		expect(() =>
			parseAgentWalletKey({ ...key, publicKey: createAgentWalletKey("Other").publicKey }),
		).toThrow(/does not match/);
		expect(() =>
			parseAgentWalletRequest({ ...agentWalletRequest(key), privateKey: key.privateKey }),
		).toThrow(/fields/);
		expect(() =>
			parseAgentWalletRequest({ ...agentWalletRequest(key), publicKey: `${key.publicKey}=` }),
		).toThrow(/base64/);
	});
	it("signs authenticatorData || SHA256(clientDataJSON) and normalizes to low-S ES256", async () => {
		const assertion = createAgentSoftwareAssertion(key, rpId, origin);
		const challenge = Uint8Array.from({ length: 32 }, (_, i) => i);
		const result = await assertion({
			algorithm: PasskeyWalletAlgorithm.Es256,
			challenge,
			rpId,
			origin,
		});
		expect(JSON.parse(Buffer.from(result.clientDataJSON).toString())).toEqual({
			type: "webauthn.get",
			challenge: Buffer.from(challenge).toString("base64url"),
			origin,
			crossOrigin: false,
		});
		expect(Buffer.from(result.authenticatorData.slice(0, 32))).toEqual(
			createHash("sha256").update(rpId).digest(),
		);
		expect([...result.authenticatorData.slice(32)]).toEqual([5, 0, 0, 0, 0]);
		const payload = Buffer.concat([
			result.authenticatorData,
			createHash("sha256").update(result.clientDataJSON).digest(),
		]);
		const publicKey = createPublicKey(key.privateKey);
		expect(verify("sha256", payload, publicKey, result.signature)).toBe(true);
		const signature = normalizePasskeyWalletEs256Signature(result.signature);
		expect(
			verify("sha256", payload, { key: publicKey, dsaEncoding: "ieee-p1363" }, signature),
		).toBe(true);
		payload[0] = payload[0]! ^ 1;
		expect(
			verify("sha256", payload, { key: publicKey, dsaEncoding: "ieee-p1363" }, signature),
		).toBe(false);
		expect(signature).toHaveLength(64);
		const order = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
		const s = BigInt(`0x${Buffer.from(signature.slice(32)).toString("hex")}`);
		expect(s > 0n && s <= order / 2n).toBe(true);
	});
	it("rejects RP, origin, challenge length, algorithm and cancellation mismatches", async () => {
		const assertion = createAgentSoftwareAssertion(key, rpId, origin);
		const input = { challenge: new Uint8Array(32), rpId, origin };
		for (const change of [
			{ rpId: "other.example.com" },
			{ origin: "https://example.com" },
			{ challenge: new Uint8Array(31) },
			{ challenge: new Uint8Array(33) },
			{ algorithm: PasskeyWalletAlgorithm.MlDsa44 },
		]) {
			await expect(assertion({ ...input, ...change })).rejects.toThrow();
		}
		await expect(assertion({ ...input, signal: AbortSignal.abort() })).rejects.toThrow();
	});
});

describe("agent grant binding", () => {
	it("rejects unlimited transactions", async () => {
		const current = permissions.transfers({
			validUntil: 2_000_000_000,
			maxTransactions: 0,
			nativeSol: { total: 100 },
		});
		await expect(parseAgentWalletBinding(await binding(current))).rejects.toThrow(/finite/);
	});
	it("accepts canonical policy hash and derived policy PDA", async () => {
		const b = await binding();
		expect(await parseAgentWalletBinding(b)).toEqual(b);
	});
	it("rejects extra fields, noncanonical base64, hash, PDA and full execution", async () => {
		const b = await binding();
		await expect(parseAgentWalletBinding({ ...b, unexpected: true })).rejects.toThrow(/fields/);
		await expect(
			parseAgentWalletBinding({ ...b, policyBase64: `${b.policyBase64}\n` }),
		).rejects.toThrow(/base64/);
		await expect(parseAgentWalletBinding({ ...b, policyHash: "00".repeat(32) })).rejects.toThrow(
			/hash/,
		);
		await expect(parseAgentWalletBinding({ ...b, policyAddress: b.signerAddress })).rejects.toThrow(
			/PDA/,
		);
		await expect(
			parseAgentWalletBinding(
				await binding(permissions.fullExecution({ validUntil: 2_000_000_000n })),
			),
		).rejects.toThrow(/Full execution/);
		const bytes = Buffer.concat([Buffer.from(b.policyBase64, "base64"), Buffer.from([0])]);
		await expect(
			parseAgentWalletBinding({
				...b,
				policyBase64: bytes.toString("base64"),
				policyHash: b.policyHash,
			}),
		).rejects.toThrow();
	});
	it.each([
		["agent", parseAgentWalletBinding],
		["native", validateNativeWalletGrantBinding],
	] as const)("enforces exact RP origins in %s grants", async (_, parse) => {
		const b = await binding();
		for (const origins of [
			["https://evil-example.com"],
			[`${origin}/path`],
			[`${origin}/`],
			[`${origin}?query=1`],
			[`${origin}#fragment`],
			["https://user:password@agents.example.com"],
			[origin, origin],
			["http://example.com"],
		]) {
			await expect(parse({ ...b, wallet: { ...b.wallet, origins } })).rejects.toThrow();
		}
		for (const [rpId, validOrigin] of [
			["example.com", origin],
			["example.com", "https://example.com:8443"],
			["localhost", "http://localhost:3000"],
			["127.0.0.1", "http://127.0.0.1:3000"],
			["[::1]", "http://[::1]:3000"],
		] as const) {
			await expect(
				parse({ ...b, wallet: { ...b.wallet, rpId, origins: [validOrigin] } }),
			).resolves.toMatchObject({ wallet: { rpId, origins: [validOrigin] } });
		}
	});
	it("matches finalized signer key, policy pointer, policy bytes and policy hash", async () => {
		const b = await binding(),
			current = snapshot(b);
		expect(() => assertAgentWalletSnapshot(b, current)).not.toThrow();
		expect(() => assertAgentWalletSnapshot(b, null)).toThrow(/does not match/);
		for (const signer of [
			{
				...current.signer,
				publicKey: Buffer.from(createAgentWalletKey("Other").publicKey, "base64"),
			},
			{ ...current.signer, policyAddress: null },
			{ ...current.signer, signerAddress: b.wallet.address },
		]) {
			expect(() => assertAgentWalletSnapshot(b, { ...current, signer })).toThrow(/does not match/);
		}
		const otherPolicy: PasskeyWalletPermissionPolicy = permissions.transfers({
			validUntil: 2_000_000_000n,
			nativeSol: { total: 101n },
		});
		for (const permission of [
			{ ...current.permission, policy: otherPolicy },
			{ ...current.permission, policyHash: new Uint8Array(32) },
		]) {
			expect(() => assertAgentWalletSnapshot(b, { ...current, permission })).toThrow(
				/does not match/,
			);
		}
		expect(() =>
			assertAgentWalletSnapshot(b, { ...current, policyAddress: b.wallet.address }),
		).toThrow(/does not match/);
	});
});

describe("agent transaction reconciliation", () => {
	it("keeps unknown unexpired signatures pending and requests full history", async () => {
		const r = rpc([null]);
		expect(await reconcileAgentWallet(r.connection, journal)).toBe("pending");
		expect(r.getSignatureStatuses).toHaveBeenCalledExactlyOnceWith([journal.signature], {
			searchTransactionHistory: true,
		});
		expect(r.getBlockHeight).toHaveBeenCalledWith("finalized");
	});
	it.each([
		[null, "confirmed"],
		[{ InstructionError: [0, "Custom"] }, "failed"],
	] as const)("resolves finalized status with error %j", async (err, outcome) => {
		const r = rpc([{ confirmationStatus: "finalized", err }]);
		expect(await reconcileAgentWallet(r.connection, journal)).toBe(outcome);
		expect(r.getBlockHeight).not.toHaveBeenCalled();
	});
	it("keeps nonfinalized status pending even after expiry", async () => {
		const r = rpc([{ confirmationStatus: "confirmed", err: null }], 101);
		expect(await reconcileAgentWallet(r.connection, journal)).toBe("pending");
		expect(r.getBlockHeight).not.toHaveBeenCalled();
	});
	it.each([
		[null, "failed"],
		[{ confirmationStatus: "finalized", err: null }, "confirmed"],
		[{ confirmationStatus: "processed", err: null }, "pending"],
	])("rechecks history after expiry before classifying %j", async (second, outcome) => {
		const r = rpc([null, second], 101);
		expect(await reconcileAgentWallet(r.connection, journal)).toBe(outcome);
		expect(r.getSignatureStatuses).toHaveBeenCalledTimes(2);
		expect(r.getSignatureStatuses).toHaveBeenNthCalledWith(2, [journal.signature], {
			searchTransactionHistory: true,
		});
	});
	it("rejects malformed finalized outcomes and propagates RPC failures", async () => {
		await expect(
			reconcileAgentWallet(rpc([{ confirmationStatus: "finalized" }]).connection, journal),
		).rejects.toThrow(/Invalid finalized/);
		const r = rpc([]);
		r.getSignatureStatuses.mockRejectedValueOnce(new Error("RPC unavailable"));
		await expect(reconcileAgentWallet(r.connection, journal)).rejects.toThrow("RPC unavailable");
	});
});

describe("agent private files and durable state", () => {
	it("creates mode 600 keys exclusively without replacing an existing key", async () => {
		const path = join(await temp(), "key.json");
		await writeAgentWalletJson(path, key, true);
		expect((await stat(path)).mode & 0o777).toBe(0o600);
		await expect(writeAgentWalletJson(path, { replacement: true }, true)).rejects.toThrow();
		expect(await readAgentWalletJson(path, true)).toEqual(key);
		await chmod(path, 0o644);
		await expect(readAgentWalletJson(path, true)).rejects.toThrow(/private regular file/);
	});
	it("rejects symlink keys", async () => {
		const dir = await temp(),
			path = join(dir, "key.json"),
			alias = join(dir, "alias.json");
		await writeAgentWalletJson(path, key, true);
		await symlink(path, alias);
		await expect(readAgentWalletJson(alias, true)).rejects.toThrow();
		await expect(withAgentWalletLock(alias, async () => {})).rejects.toThrow();
	});
	it("serializes by canonical key path and releases the lock after action failure", async () => {
		const dir = await temp(),
			path = join(dir, "key.json");
		await writeAgentWalletJson(path, key, true);
		await expect(
			withAgentWalletLock(path, async (paths) => {
				const canonical = await realpath(path);
				expect(paths).toEqual({ key: canonical, state: `${canonical}.state.json` });
				expect((await stat(`${path}.lock`)).mode & 0o777).toBe(0o600);
				await expect(
					withAgentWalletLock(join(dir, ".", "key.json"), async () => {}),
				).rejects.toThrow(/locked/);
				throw new Error("action failed");
			}),
		).rejects.toThrow("action failed");
		await expect(stat(`${path}.lock`)).rejects.toThrow();
		expect(await withAgentWalletLock(path, async () => "released")).toBe("released");
	});
	it("atomically replaces complete state and preserves private permissions", async () => {
		const dir = await temp(),
			path = join(dir, "state.json");
		const before = { version: 1, journal },
			after = {
				version: 1,
				lastResult: { signature: journal.signature, outcome: "confirmed" },
				padding: "x".repeat(65536),
			};
		await writeAgentWalletJson(path, before);
		const observed: unknown[] = [];
		let done = false;
		const reader = (async () => {
			for (;;) {
				observed.push(JSON.parse(await readFile(path, "utf8")));
				if (done) break;
			}
		})();
		try {
			await writeAgentWalletJson(path, after);
		} finally {
			done = true;
			await reader;
		}
		expect(await readAgentWalletJson(path, true)).toEqual(after);
		for (const value of observed) expect([before, after]).toContainEqual(value);
		expect((await stat(path)).mode & 0o777).toBe(0o600);
		expect(await readdir(dir)).toEqual(["state.json"]);
	});
});
