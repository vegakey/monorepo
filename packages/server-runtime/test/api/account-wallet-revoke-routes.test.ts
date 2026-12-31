import type { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAccountWalletHandler } from "../../src/api/auth/account-wallet";
import type {
	AccountWalletChain,
	AccountWalletChainState,
} from "../../src/api/auth/account-wallet-chain";
import {
	AccountWalletFreshApprovalRequired,
	type AccountWalletSendIntent,
	type createAccountWalletSend,
} from "../../src/api/auth/account-wallet-send";
import { accountPasskeyConfig } from "../../src/api/auth/passkeys";
import { createNativePasskeyFixture, NATIVE_ORIGIN, NATIVE_RP } from "./native-passkey-fixture";

function result(value: unknown[] = [], rowCount = value.length) {
	return { rows: value, rowCount };
}

function fixture(algorithm: "es256" | "ml-dsa-44" = "es256", origins = [NATIVE_ORIGIN]) {
	const native = createNativePasskeyFixture(algorithm);
	const key = {
		id: "root",
		credentialID: native.id,
		publicKey: Buffer.from(native.credentialPublicKey).toString("base64"),
		counter: 0,
	};
	const state = {
		version: 1,
		algorithm,
		programAddress: "program",
		genesisHash: "offline",
		rpcUrl: "http://127.0.0.1:8899",
		domain: "domain",
		payerAddress: "payer",
		walletAddress: "wallet",
		vaultAddress: "vault",
		walletSecretBase64: "secret",
		rawPublicKeyBase64: Buffer.from(native.publicKey).toString("base64"),
		rpId: NATIVE_RP,
		origins: [...origins],
		transactions: [],
	} satisfies AccountWalletChainState;
	const wallet = {
		account_id: "account",
		genesis_hash: state.genesisHash,
		operation_id: "binding",
		passkey_id: key.id,
		credential_id: key.credentialID,
		cose_public_key: key.publicKey,
		chain_state: state,
		status: "ready",
		receipt: {},
	};
	const target = {
		signerAddress: "signer",
		policyAddress: "policy",
		grantId: "1",
		policyHash: "ab".repeat(32),
	};
	const challenge = Buffer.alloc(32, 9).toString("base64url");
	const intent = {
		version: 1,
		binding: "binding",
		recipient: "",
		lamports: "0",
		nonce: "4",
		expiry: "2000",
		challenge,
		origin: NATIVE_ORIGIN,
		journal: [],
		revoke: target,
	} as AccountWalletSendIntent;
	type Row = {
		operation_id: string;
		account_id: string;
		genesis_hash: string;
		session_id: string;
		origin: string;
		intent: AccountWalletSendIntent;
		approval: unknown;
		status: string;
		expires_at: Date;
		consumed_at: Date | null;
		signature: string | null;
	};
	const rows = { send: new Map<string, Row>(), revoke: new Map<string, Row>() };
	let live = true;
	let sessionId = "session";
	let transaction = false;
	let failApproval = false;
	const query = vi.fn(async (sql: string, values: unknown[] = []) => {
		if (sql === "BEGIN") {
			transaction = true;
			return result();
		}
		if (sql === "COMMIT" || sql === "ROLLBACK") {
			transaction = false;
			return result();
		}
		if (sql.includes("pg_advisory_")) return result();
		if (sql.includes('FROM "session"'))
			return result(live ? [{ checked_at: new Date(), id: sessionId }] : []);
		if (sql.includes('FROM "passkey"')) return result([key]);
		if (sql.includes('UPDATE "passkey"')) {
			key.counter = values[4] as number;
			return result([], 1);
		}
		if (sql.includes('FROM "vegakey_account_wallet"')) return result([wallet]);
		if (sql.includes('UPDATE "vegakey_account_wallet"')) return result([], 1);
		if (sql.includes("UNION ALL"))
			return result(
				[...rows.send.values(), ...rows.revoke.values()]
					.filter((row) => row.status === "pending")
					.slice(0, 1),
			);
		const table = sql.includes('"vegakey_account_wallet_revoke"') ? rows.revoke : rows.send;
		if (sql.startsWith("INSERT")) {
			const row: Row = {
				operation_id: values[0] as string,
				account_id: values[1] as string,
				genesis_hash: values[6] as string,
				session_id: values[2] as string,
				origin: values[3] as string,
				intent: JSON.parse(values[4] as string),
				expires_at: values[5] as Date,
				status: "awaiting",
				approval: null,
				consumed_at: null,
				signature: null,
			};
			table.set(row.operation_id, row);
			return result([], 1);
		}
		if (sql.startsWith("SELECT") && sql.includes("->'revoke'"))
			return result(
				[...table.values()]
					.filter(
						(row) =>
							row.account_id === values[0] &&
							row.genesis_hash === values[1] &&
							(row.status === "pending" || row.intent.revoke?.signerAddress === values[2]),
					)
					.toSorted((a, b) => Number(b.status === "pending") - Number(a.status === "pending"))
					.slice(0, 1),
			);
		if (sql.startsWith("SELECT")) {
			const matching = [...table.values()].filter(
				(row) => row.account_id === values[0] && row.genesis_hash === values[1],
			);
			return result(
				sql.includes('"operation_id" = $3')
					? matching.filter((row) => row.operation_id === values[2]).slice(0, 1)
					: matching.slice(-1),
			);
		}
		if (sql.startsWith("UPDATE")) {
			if (sql.includes("AND \"status\" = 'awaiting'")) {
				for (const row of table.values()) if (row.status === "awaiting") row.status = "failed";
				return result([], 1);
			}
			const row = table.get(values[0] as string);
			if (!row) return result();
			if (sql.includes('SET "consumed_at"')) {
				if (row.consumed_at) return result();
				row.consumed_at = new Date();
			} else if (sql.includes('SET "intent"')) row.intent = JSON.parse(values[1] as string);
			else if (sql.includes('"approval" = $2')) {
				if (failApproval) throw new Error("proof commit failed");
				expect(transaction).toBe(true);
				row.approval = JSON.parse(values[1] as string);
				row.status = "pending";
			} else if (sql.includes("'confirmed'")) {
				row.status = "confirmed";
				row.signature = values[1] as string;
			} else if (sql.includes("'failed'")) row.status = "failed";
			return result([], 1);
		}
		throw new Error(`Unexpected query ${sql}`);
	});
	const chain = {
		reconcile: vi.fn(async () => ({ status: "finalized", receipt: {} })),
	} as unknown as AccountWalletChain;
	const prepareRevoke = vi.fn(async (_state, input) => {
		expect(input).toEqual({ ...target, origin: NATIVE_ORIGIN });
		return { challenge, intent: structuredClone(intent) };
	});
	const prepareSend = vi.fn(async () => ({ challenge, intent: structuredClone(intent) }));
	const executeRevoke = vi.fn(async (_state, approved, proof, save) => {
		expect(transaction).toBe(false);
		const retained = [...rows.revoke.values()].at(-1)!;
		expect(retained.status).toBe("pending");
		expect(retained.approval).toEqual(proof);
		expect(key.counter).toBe(1);
		await save({
			...approved,
			journal: [
				{
					step: "execute",
					transaction: {
						wireBase64: "exact-wire",
						signature: "signature",
						lastValidBlockHeight: "100",
					},
				},
			],
		});
		expect(retained.intent.journal[0]?.transaction.wireBase64).toBe("exact-wire");
		return { status: "pending", signature: "signature" };
	});
	const reconcileRevoke = vi.fn(async () => ({ status: "pending", signature: "signature" }));
	const driver = {
		prepareRevoke,
		executeRevoke,
		reconcileRevoke,
		prepareSend,
	} as unknown as ReturnType<typeof createAccountWalletSend>;
	const handler = createAccountWalletHandler({
		pool: { query, connect: async () => ({ query, release() {} }) } as unknown as Pool,
		passkeys: accountPasskeyConfig(NATIVE_RP, origins),
		chain: async () => chain,
		send: async () => driver,
		getSession: async () => ({
			session: { id: sessionId, userId: "account", expiresAt: new Date(Date.now() + 604_800_000) },
			user: { id: "account", email: null, emailVerified: false, name: "Account" },
		}),
	});
	async function call(
		path: string,
		body?: Record<string, unknown>,
		headers: HeadersInit = { origin: NATIVE_ORIGIN },
	) {
		const url = `${NATIVE_ORIGIN}/api/v1/account/wallet${path}${body ? "" : `${path.includes("?") ? "&" : "?"}expectedAccountId=account`}`;
		return handler(
			new Request(url, {
				method: body ? "POST" : "GET",
				headers,
				...(body ? { body: JSON.stringify({ expectedAccountId: "account", ...body }) } : {}),
			}),
		);
	}
	async function options() {
		const response = await call("/grants/revoke-options", target);
		expect(response.status).toBe(200);
		return (await response.json()) as {
			operationId: string;
			publicKey: { challenge: string; allowCredentials: { id: string }[] };
		};
	}
	function pending(kind: "send" | "revoke") {
		rows[kind].set("pending", {
			operation_id: "pending",
			account_id: "account",
			genesis_hash: state.genesisHash,
			session_id: "session",
			origin: NATIVE_ORIGIN,
			intent: structuredClone(intent),
			status: "pending",
			approval: {},
			expires_at: new Date(Date.now() + 300000),
			consumed_at: new Date(),
			signature: null,
		});
	}
	return {
		native,
		target,
		intent,
		key,
		wallet,
		rows,
		query,
		call,
		options,
		pending,
		prepareRevoke,
		prepareSend,
		executeRevoke,
		reconcileRevoke,
		revokeSession: () => {
			live = false;
		},
		changeSession: () => {
			sessionId = "another";
		},
		failApproval: () => {
			failApproval = true;
		},
	};
}
afterEach(() => vi.restoreAllMocks());

describe("native account grant revocation routes", () => {
	it.each(["es256", "ml-dsa-44"] as const)(
		"retains verified %s proof and counter before chain work",
		async (algorithm) => {
			const f = fixture(algorithm);
			const prepared = await f.options();
			expect(prepared.publicKey.allowCredentials).toEqual([
				{ id: f.native.id, type: "public-key" },
			]);
			const response = await f.call("/grants/revoke", {
				operationId: prepared.operationId,
				response: f.native.authentication(prepared.publicKey.challenge),
			});
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({
				status: "pending",
				signature: "signature",
				operationId: prepared.operationId,
				target: f.target,
			});
			expect(f.executeRevoke).toHaveBeenCalledTimes(1);
		},
	);
	it.each(["send", "revoke"] as const)(
		"a pending %s blocks options for the other operation",
		async (kind) => {
			const f = fixture();
			f.pending(kind);
			const response = await f.call(
				kind === "send" ? "/grants/revoke-options" : "/send-options",
				kind === "send" ? f.target : { recipient: "recipient", amount: "1" },
			);
			expect(response.status).toBe(409);
			expect(await response.json()).toMatchObject({ error: { code: "wallet_action_pending" } });
			expect(f.prepareRevoke).not.toHaveBeenCalled();
			expect(f.prepareSend).not.toHaveBeenCalled();
		},
	);
	it("crossed options cannot commit once another shared-nonce action is pending", async () => {
		const f = fixture();
		const prepared = await f.options();
		f.pending("send");
		expect(
			(
				await f.call("/grants/revoke", {
					operationId: prepared.operationId,
					response: f.native.authentication(prepared.publicKey.challenge),
				})
			).status,
		).toBe(409);
		expect(f.key.counter).toBe(0);
		expect(f.executeRevoke).not.toHaveBeenCalled();
	});
	it("crossed transfer options cannot commit after a revoke becomes pending", async () => {
		const f = fixture();
		const options = await f.call("/send-options", { recipient: "recipient", amount: "1" });
		const prepared = await options.json();
		f.pending("revoke");
		expect(
			(
				await f.call("/send", {
					operationId: prepared.operationId,
					response: f.native.authentication(prepared.publicKey.challenge),
				})
			).status,
		).toBe(409);
		expect(f.key.counter).toBe(0);
	});
	it.each(["credential", "challenge", "uv", "session", "expiry", "identity", "origin"])(
		"rejects mismatched %s before chain mutation",
		async (bad) => {
			const f = fixture();
			const prepared = await f.options();
			let response = f.native.authentication(prepared.publicKey.challenge);
			if (bad === "credential")
				response = createNativePasskeyFixture("es256").authentication(prepared.publicKey.challenge);
			if (bad === "challenge") response = f.native.authentication("other");
			if (bad === "uv")
				response = f.native.authentication(prepared.publicKey.challenge, { flags: 1 });
			if (bad === "session") f.changeSession();
			if (bad === "expiry") f.rows.revoke.get(prepared.operationId)!.expires_at = new Date(0);
			const approvalResult = await f.call(
				"/grants/revoke",
				{
					operationId: prepared.operationId,
					response,
					...(bad === "identity" ? { expectedAccountId: "other" } : {}),
				},
				{ origin: bad === "origin" ? "https://evil.test" : NATIVE_ORIGIN },
			);
			expect(approvalResult.status).toBe(bad === "origin" ? 403 : 401);
			expect(f.executeRevoke).not.toHaveBeenCalled();
		},
	);
	it("a proof persistence failure cannot enter the chain driver", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const f = fixture();
		const prepared = await f.options();
		f.failApproval();
		expect(
			(
				await f.call("/grants/revoke", {
					operationId: prepared.operationId,
					response: f.native.authentication(prepared.publicKey.challenge),
				})
			).status,
		).toBe(503);
		expect(f.executeRevoke).not.toHaveBeenCalled();
	});
	it("recovers latest pending state with read-only checks and retained proof on explicit resume", async () => {
		const f = fixture();
		const prepared = await f.options();
		const proof = f.native.authentication(prepared.publicKey.challenge);
		await f.call("/grants/revoke", { operationId: prepared.operationId, response: proof });
		f.executeRevoke.mockClear();
		const status = await f.call("/grants/revoke");
		expect(await status.json()).toMatchObject({
			status: "pending",
			operationId: prepared.operationId,
			target: f.target,
		});
		expect(f.executeRevoke).not.toHaveBeenCalled();
		expect(f.reconcileRevoke).toHaveBeenCalledTimes(1);
		await f.call("/grants/revoke/reconcile", {
			operationId: prepared.operationId,
			response: { changed: true },
		});
		expect(f.executeRevoke.mock.calls[0]?.[2]).toEqual(proof);
	});
	it("resumes the retained exact approval from another live account session and configured host", async () => {
		const otherOrigin = "https://playground.example.test";
		const f = fixture("es256", [NATIVE_ORIGIN, otherOrigin]);
		const prepared = await f.options();
		const proof = f.native.authentication(prepared.publicKey.challenge);
		await f.call("/grants/revoke", { operationId: prepared.operationId, response: proof });
		f.executeRevoke.mockClear();
		f.changeSession();
		const response = await f.call(
			"/grants/revoke/reconcile",
			{ operationId: prepared.operationId },
			{ origin: otherOrigin },
		);
		expect(response.status).toBe(200);
		expect(f.executeRevoke.mock.calls[0]?.[2]).toEqual(proof);
		expect(f.rows.revoke.get(prepared.operationId)!.intent.origin).toBe(NATIVE_ORIGIN);
	});
	it("targeted recovery ignores an unrelated terminal journal but still finds a pending action", async () => {
		const f = fixture();
		f.pending("revoke");
		f.rows.revoke.get("pending")!.status = "confirmed";
		const other = "/grants/revoke?signerAddress=other";
		expect(await (await f.call(other)).json()).toEqual({ status: "none" });
		expect(f.reconcileRevoke).not.toHaveBeenCalled();
		f.rows.revoke.get("pending")!.status = "pending";
		expect(await (await f.call(other)).json()).toMatchObject({
			status: "pending",
			operationId: "pending",
			target: f.target,
		});
	});
	it("terminal exact-transaction recovery releases the shared nonce without publishing success", async () => {
		const f = fixture();
		const prepared = await f.options();
		await f.call("/grants/revoke", {
			operationId: prepared.operationId,
			response: f.native.authentication(prepared.publicKey.challenge),
		});
		f.reconcileRevoke.mockRejectedValueOnce(
			new AccountWalletFreshApprovalRequired("Review the current grant before approving again."),
		);
		const status = await f.call(`/grants/revoke?operationId=${prepared.operationId}`);
		expect(status.status).toBe(200);
		expect(await status.json()).toEqual({
			status: "failed",
			operationId: prepared.operationId,
			signature: "signature",
			code: "wallet_fresh_approval_required",
			target: f.target,
		});
		expect(f.rows.revoke.get(prepared.operationId)!.status).toBe("failed");
		expect((await f.call("/send-options", { recipient: "recipient", amount: "1" })).status).toBe(
			200,
		);
		expect((await f.call("/grants/revoke-options", f.target)).status).toBe(200);
	});
	it("rejects a session revoked during driver work before publishing a result", async () => {
		const f = fixture();
		const prepared = await f.options();
		f.executeRevoke.mockImplementationOnce(async () => {
			f.revokeSession();
			return { status: "pending", signature: "signature" };
		});
		expect(
			(
				await f.call("/grants/revoke", {
					operationId: prepared.operationId,
					response: f.native.authentication(prepared.publicKey.challenge),
				})
			).status,
		).toBe(401);
		expect(f.rows.revoke.get(prepared.operationId)!.status).toBe("pending");
	});
	it("rejects a session revoked during terminal recovery before publishing a failure", async () => {
		const f = fixture();
		f.pending("revoke");
		f.reconcileRevoke.mockImplementationOnce(async () => {
			f.revokeSession();
			throw new AccountWalletFreshApprovalRequired();
		});
		expect((await f.call("/grants/revoke?operationId=pending")).status).toBe(401);
		expect(f.rows.revoke.get("pending")!.status).toBe("failed");
	});
});
