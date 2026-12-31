import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAuthPool, createVegakeyAuth } from "../../src/api/auth/auth";
import { createAccountWalletHandler } from "../../src/api/auth/account-wallet";
import { ensureAccountWalletSchema } from "../../src/api/auth/account-wallet-store";
import type { AccountWalletChain } from "../../src/api/auth/account-wallet-chain";
import {
	AccountWalletFreshApprovalRequired,
	type createAccountWalletSend,
} from "../../src/api/auth/account-wallet-send";
import { accountPasskeyConfig } from "../../src/api/auth/passkeys";
import { migrateTestAuthDatabase } from "./auth-database";
import { createNativePasskeyFixture, NATIVE_ORIGIN, NATIVE_RP } from "./native-passkey-fixture";

const database = process.env.TEST_DATABASE_URL?.trim();
const secondOrigin = "https://playground.example.test";
type History = {
	accountId: string;
	checkedAt: number;
	approvals: {
		id: string;
		kind: "wallet-connection" | "sol-transfer";
		origin: string;
		approvedAt: number;
		status: "pending" | "confirmed" | "failed";
		walletAddress: string;
		network: "localnet";
		recipient?: string;
		amountLamports?: string;
		signature?: string;
	}[];
};

describe.skipIf(!database)("durable native account approval history", () => {
	let pool: ReturnType<typeof createAuthPool>;
	const accounts: string[] = [];
	const passkeys = accountPasskeyConfig(NATIVE_RP, [NATIVE_ORIGIN, secondOrigin]);
	beforeAll(async () => {
		pool = createAuthPool({ connectionString: database! });
		await pool.query('CREATE SCHEMA IF NOT EXISTS "auth"');
		const auth = createVegakeyAuth(
			{
				baseUrl: NATIVE_ORIGIN,
				apiAudience: `${NATIVE_ORIGIN}/api`,
				secret: "approval-history-test-secret-at-least-thirty-two-bytes",
				trustedOrigins: [NATIVE_ORIGIN],
				passkeyRPID: NATIVE_RP,
				passkeyOrigins: [NATIVE_ORIGIN],
			},
			pool,
		);
		await migrateTestAuthDatabase(pool, auth);
	});
	afterAll(async () => {
		if (!pool) return;
		await pool.query('DELETE FROM "user" WHERE "id" = ANY($1::text[])', [accounts]);
		await pool.end();
	});

	async function account(algorithm: "es256" | "ml-dsa-44" = "ml-dsa-44") {
		const accountId = randomUUID(),
			sessionId = randomUUID(),
			passkeyId = randomUUID();
		accounts.push(accountId);
		const native = createNativePasskeyFixture(algorithm);
		await pool.query(
			'INSERT INTO "user" ("id","name","email","emailVerified","createdAt","updatedAt") VALUES ($1,\'History test\',NULL,false,now(),now())',
			[accountId],
		);
		await pool.query(
			'INSERT INTO "session" ("id","userId","token","expiresAt","createdAt","updatedAt") VALUES ($1,$2,$3,now() + interval \'1 hour\',now(),now())',
			[sessionId, accountId, randomUUID()],
		);
		await pool.query(
			'INSERT INTO "passkey" ("id","userId","name","publicKey","credentialID","counter","deviceType","backedUp","createdAt") VALUES ($1,$2,\'Native wallet\',$3,$4,0,\'multiDevice\',true,now())',
			[passkeyId, accountId, Buffer.from(native.credentialPublicKey).toString("base64"), native.id],
		);
		const session = {
			session: { id: sessionId, userId: accountId, expiresAt: new Date(Date.now() + 604_800_000) },
			user: { id: accountId, email: null, emailVerified: false, name: "History test" },
		};
		let ready = false,
			offline = false,
			chainCalls = 0,
			sendCalls = 0;
		let outcome: "pending" | "confirmed" | "failed" = "pending";
		const chain: AccountWalletChain = {
			async prepare(input) {
				return {
					version: 1,
					programAddress: "program",
					genesisHash: "retained-local-genesis",
					domain: Buffer.alloc(32, 1).toString("base64"),
					payerAddress: "payer",
					walletAddress: `wallet:${accountId}`,
					vaultAddress: `vault:${accountId}`,
					payloadAddress: "payload",
					walletSecretBase64: "private-wallet-key",
					payloadSecretBase64: "private-payload-key",
					rpcUrl: "http://127.0.0.1:8899",
					...input,
					origins: [...input.origins],
					transactions: [],
					activation: {
						generation: 1,
						ceremonyContextBase64: input.ceremonyContextBase64!,
						challenge: randomBytes(32).toString("base64url"),
						expiry: String(Math.floor(Date.now() / 1000) + 300),
						nonce: "0",
						payloadAddress: "activation-payload",
						payloadSecretBase64: "private-activation-payload",
					},
				};
			},
			async prepareApproval(state, save, options) {
				const next = {
					...state,
					activation: {
						generation: (state.activation?.generation ?? 0) + 1,
						ceremonyContextBase64: options!.ceremonyContextBase64!,
						challenge: randomBytes(32).toString("base64url"),
						expiry: String(Math.floor(Date.now() / 1000) + 300),
						nonce: "0",
						payloadAddress: "activation-payload",
						payloadSecretBase64: "private-activation-payload",
					},
				};
				await save(next);
				return next;
			},
			async reconcile(state) {
				return ready
					? {
							status: "finalized",
							receipt: {
								walletAddress: state.walletAddress,
								vaultAddress: state.vaultAddress,
								signature: "init-signature",
								slot: "1",
							},
						}
					: { status: "pending" };
			},
			async getBalance() {
				return 1n;
			},
		};
		function sendResult() {
			if (outcome === "failed") throw new AccountWalletFreshApprovalRequired();
			return {
				status: outcome,
				signature:
					outcome === "confirmed" ? "confirmed-transaction" : "unconfirmed-private-signature",
			};
		}
		const driver: ReturnType<typeof createAccountWalletSend> = {
			async prepareSend(_state, input) {
				const challenge = randomBytes(32).toString("base64url");
				return {
					challenge,
					intent: {
						version: 1,
						binding: "binding-digest",
						recipient: input.recipient,
						lamports: "123456789",
						origin: input.origin,
						nonce: "0",
						expiry: "9999999999",
						challenge,
						payloadSecretBase64: "private-send-key",
						journal: [],
					},
				};
			},
			async executeSend() {
				return sendResult();
			},
			async reconcileSend() {
				return sendResult();
			},
		};
		function handler() {
			return createAccountWalletHandler({
				pool,
				passkeys,
				getSession: async ({ headers }) => (headers.get("cookie") === sessionId ? session : null),
				chain: async () => {
					chainCalls++;
					if (offline) throw new Error("RPC and signer unavailable");
					return chain;
				},
				send: async () => {
					sendCalls++;
					if (offline) throw new Error("RPC unavailable");
					return driver;
				},
			});
		}
		async function call(
			path: string,
			body?: Record<string, unknown>,
			options: { origin?: string; cookie?: string; expected?: string; authorization?: string } = {},
		) {
			return handler()(
				new Request(
					`${NATIVE_ORIGIN}/api/v1/account/wallet${path}${body ? "" : `${path.includes("?") ? "&" : "?"}expectedAccountId=${options.expected ?? accountId}`}`,
					{
						method: body ? "POST" : "GET",
						headers: {
							origin: options.origin ?? NATIVE_ORIGIN,
							cookie: options.cookie ?? sessionId,
							"content-type": "application/json",
							...(options.authorization ? { authorization: options.authorization } : {}),
						},
						...(body ? { body: JSON.stringify({ expectedAccountId: accountId, ...body }) } : {}),
					},
				),
			);
		}
		async function connectOptions(origin = NATIVE_ORIGIN) {
			const response = await call("/connect-options", { passkeyId }, { origin });
			expect(response.status).toBe(200);
			return (await response.json()) as { operationId: string; publicKey: { challenge: string } };
		}
		async function connect(counter = 1, origin = NATIVE_ORIGIN) {
			const options = await connectOptions(origin);
			const body = {
				operationId: options.operationId,
				response: native.authentication(options.publicKey.challenge, { counter, origin }),
			};
			expect((await call("/connect", body, { origin })).status).toBe(200);
			return body;
		}
		async function history(origin = NATIVE_ORIGIN) {
			const response = await call("/approvals", undefined, { origin });
			expect(response.status).toBe(200);
			expect(response.headers.get("cache-control")).toBe("no-store");
			return (await response.json()) as History;
		}
		async function sendOptions() {
			const response = await call("/send-options", {
				recipient: "exact-retained-recipient",
				amount: "0.123456789",
			});
			expect(response.status).toBe(200);
			return (await response.json()) as { operationId: string; publicKey: { challenge: string } };
		}
		return {
			accountId,
			sessionId,
			passkeyId,
			native,
			call,
			connectOptions,
			connect,
			history,
			sendOptions,
			setReady: () => {
				ready = true;
			},
			offline: () => {
				offline = true;
			},
			calls: () => [chainCalls, sendCalls],
			outcome: (value: typeof outcome) => {
				outcome = value;
			},
		};
	}

	it.each(["es256", "ml-dsa-44"] as const)(
		"records every verified %s connection once across retries, parallel replay and API recreation",
		async (algorithm) => {
			const h = await account(algorithm);
			expect((await h.history()).approvals).toEqual([]);
			const start = Number(
				(
					await pool.query(
						'SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::text AS "now"',
					)
				).rows[0].now,
			);
			const first = await h.connect();
			const initial = await h.history();
			expect(initial.accountId).toBe(h.accountId);
			expect(initial.checkedAt).toBeGreaterThanOrEqual(start);
			expect(initial.approvals).toEqual([
				{
					id: first.operationId,
					kind: "wallet-connection",
					origin: NATIVE_ORIGIN,
					approvedAt: expect.any(Number),
					status: "pending",
					walletAddress: `vault:${h.accountId}`,
					network: "localnet",
				},
			]);
			expect(initial.approvals[0]!.approvedAt).toBeGreaterThanOrEqual(start);
			h.setReady();
			expect((await h.call("/connect", first)).status).toBe(200);
			const second = await h.connect(2, secondOrigin);
			const responses = await Promise.all([
				h.call("/connect", second, { origin: secondOrigin }),
				h.call("/connect", second, { origin: secondOrigin }),
			]);
			expect(responses.map((response) => response.status)).toEqual([200, 200]);
			const history = await h.history(secondOrigin);
			expect(history.approvals).toHaveLength(2);
			expect(history.approvals.every((approval) => approval.status === "confirmed")).toBe(true);
			expect(
				history.approvals.find((approval) => approval.id === first.operationId)!.approvedAt,
			).toBe(initial.approvals[0]!.approvedAt);
			expect(history.approvals.find((approval) => approval.id === second.operationId)!.origin).toBe(
				secondOrigin,
			);
			expect(JSON.stringify(history)).not.toMatch(
				/response|authenticatorData|clientDataJSON|Secret|private|sessionId|signature|expiry|scope/,
			);
		},
	);

	it("uses the database clock at millisecond precision even when the API clock is behind", async () => {
		const h = await account();
		await h.connect();
		const clock = vi.spyOn(Date, "now").mockReturnValue(0);
		try {
			const history = await h.history();
			expect(Number.isSafeInteger(history.checkedAt)).toBe(true);
			expect(history.checkedAt).toBeGreaterThan(0);
			expect(history.approvals[0]!.approvedAt).toBeLessThanOrEqual(history.checkedAt);
			expect(Number.isSafeInteger(history.approvals[0]!.approvedAt)).toBe(true);
		} finally {
			clock.mockRestore();
		}
	});

	it("backfills only the first retained verified binding, without ceremonies or duplicate history", async () => {
		const h = await account();
		const connected = await h.connect();
		await pool.query('DELETE FROM "vegakey_account_wallet_approval" WHERE "account_id" = $1', [
			h.accountId,
		]);
		await pool.query('DELETE FROM "vegakey_account_wallet_ceremony" WHERE "account_id" = $1', [
			h.accountId,
		]);
		const wallet = (
			await pool.query(
				'SELECT "created_at" FROM "vegakey_account_wallet" WHERE "account_id" = $1',
				[h.accountId],
			)
		).rows[0];
		await ensureAccountWalletSchema(pool);
		await ensureAccountWalletSchema(pool);
		expect((await h.history()).approvals).toEqual([
			expect.objectContaining({
				id: connected.operationId,
				approvedAt: wallet.created_at.getTime(),
				origin: NATIVE_ORIGIN,
				walletAddress: `vault:${h.accountId}`,
			}),
		]);
	});

	it("omits unapproved options and consumed invalid connection and transfer assertions", async () => {
		const h = await account();
		const options = await h.connectOptions();
		expect((await h.history()).approvals).toEqual([]);
		expect(
			(
				await h.call("/connect", {
					operationId: options.operationId,
					response: h.native.authentication(options.publicKey.challenge, { flags: 1 }),
				})
			).status,
		).toBe(401);
		expect((await h.history()).approvals).toEqual([]);
		h.setReady();
		await h.connect();
		const send = await h.sendOptions();
		expect(
			(
				await h.call("/send", {
					operationId: send.operationId,
					response: h.native.authentication(send.publicKey.challenge, { flags: 1, counter: 2 }),
				})
			).status,
		).toBe(401);
		await h.sendOptions(); // Replaces the failed ceremony with new unapproved options.
		const history = await h.history();
		expect(history.approvals).toHaveLength(1);
		expect(history.approvals[0]!.kind).toBe("wallet-connection");
	});

	it("shows only approved transfer intents and preserves unknown, confirmed and failed outcomes", async () => {
		const h = await account();
		h.setReady();
		await h.connect();
		const send = await h.sendOptions();
		const body = {
			operationId: send.operationId,
			response: h.native.authentication(send.publicKey.challenge, { counter: 2 }),
		};
		expect((await h.call("/send", body)).status).toBe(200);
		const pending = (await h.history()).approvals.find(
			(approval) => approval.id === send.operationId,
		)!;
		expect(pending).toEqual({
			id: send.operationId,
			kind: "sol-transfer",
			origin: NATIVE_ORIGIN,
			approvedAt: expect.any(Number),
			status: "pending",
			walletAddress: `vault:${h.accountId}`,
			network: "localnet",
			recipient: "exact-retained-recipient",
			amountLamports: "123456789",
		});
		h.outcome("confirmed");
		expect((await h.call("/send/reconcile", { operationId: send.operationId })).status).toBe(200);
		expect(
			(await h.history()).approvals.find((approval) => approval.id === send.operationId),
		).toEqual({ ...pending, status: "confirmed", signature: "confirmed-transaction" });
		const failed = await h.sendOptions();
		h.outcome("failed");
		expect(
			(
				await h.call("/send", {
					operationId: failed.operationId,
					response: h.native.authentication(failed.publicKey.challenge, { counter: 3 }),
				})
			).status,
		).toBe(409);
		const history = await h.history();
		expect(history.approvals.find((approval) => approval.id === failed.operationId)).toEqual(
			expect.objectContaining({
				kind: "sol-transfer",
				status: "failed",
				recipient: "exact-retained-recipient",
				amountLamports: "123456789",
			}),
		);
		expect(
			history.approvals.find((approval) => approval.id === failed.operationId),
		).not.toHaveProperty("signature");
		expect(JSON.stringify(history)).not.toMatch(
			/authenticatorData|clientDataJSON|private|authorizationBase64|expiry|nonce|journal/,
		);
	});

	it.each(["confirmed", "failed"] as const)(
		"durably acknowledges an exact %s result without erasing history or hiding newer transfers",
		async (outcome) => {
			const h = await account("es256");
			h.setReady();
			await h.connect();
			const send = await h.sendOptions();
			h.outcome(outcome);
			expect(
				(
					await h.call("/send", {
						operationId: send.operationId,
						response: h.native.authentication(send.publicKey.challenge, { counter: 2 }),
					})
				).status,
			).toBe(outcome === "failed" ? 409 : 200);
			const history = await h.history();
			expect(await (await h.call("/send")).json()).toMatchObject({
				status: outcome,
				operationId: send.operationId,
			});
			const calls = h.calls();
			const results = await Promise.all([
				h.call("/send/acknowledge", { operationId: send.operationId }),
				h.call("/send/acknowledge", { operationId: send.operationId }, { origin: secondOrigin }),
			]);
			expect(results.map((response) => response.status)).toEqual([200, 200]);
			expect(await results[0]!.json()).toEqual({
				status: "acknowledged",
				operationId: send.operationId,
			});
			expect(h.calls()).toEqual(calls);
			// Each fixture call constructs a fresh handler, matching a service restart.
			expect(await (await h.call("/send")).json()).toEqual({ status: "none" });
			expect(await (await h.call(`/send?operationId=${send.operationId}`)).json()).toMatchObject({
				status: outcome,
				operationId: send.operationId,
			});
			expect((await h.history()).approvals).toEqual(history.approvals);
			const saved = (
				await pool.query('SELECT * FROM "vegakey_account_wallet_send" WHERE "operation_id" = $1', [
					send.operationId,
				])
			).rows[0];
			expect(saved.acknowledged_at).toBeInstanceOf(Date);
			const [next, olderAcknowledgement] = await Promise.all([
				h.sendOptions(),
				h.call("/send/acknowledge", { operationId: send.operationId }),
			]);
			expect(olderAcknowledgement.status).toBe(200);
			h.outcome("pending");
			expect(
				(
					await h.call("/send", {
						operationId: next.operationId,
						response: h.native.authentication(next.publicKey.challenge, { counter: 3 }),
					})
				).status,
			).toBe(200);
			expect((await h.call("/send/acknowledge", { operationId: next.operationId })).status).toBe(
				409,
			);
			expect((await h.call("/send/acknowledge", { operationId: send.operationId })).status).toBe(
				200,
			);
			expect(await (await h.call("/send")).json()).toMatchObject({
				status: "pending",
				operationId: next.operationId,
			});
			expect(
				(
					await h.call("/send-options", {
						recipient: "another-recipient",
						amount: "0.1",
					})
				).status,
			).toBe(409);
			h.outcome("failed");
			await h.call(`/send?operationId=${next.operationId}`);
			h.offline();
			expect((await h.call("/send/acknowledge", { operationId: next.operationId })).status).toBe(
				200,
			);
			expect((await h.history()).approvals).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ id: send.operationId, status: outcome }),
					expect.objectContaining({ id: next.operationId, status: "failed" }),
				]),
			);
		},
	);

	it("does not revive older unacknowledged history after acknowledging the latest result", async () => {
		const h = await account("es256");
		h.setReady();
		await h.connect();
		const older = await h.sendOptions();
		h.outcome("confirmed");
		await h.call("/send", {
			operationId: older.operationId,
			response: h.native.authentication(older.publicKey.challenge, { counter: 2 }),
		});
		const latest = await h.sendOptions();
		h.outcome("failed");
		await h.call("/send", {
			operationId: latest.operationId,
			response: h.native.authentication(latest.publicKey.challenge, { counter: 3 }),
		});
		expect((await h.call("/send/acknowledge", { operationId: latest.operationId })).status).toBe(
			200,
		);
		expect(await (await h.call("/send")).json()).toEqual({ status: "none" });
		expect(await (await h.call(`/send?operationId=${older.operationId}`)).json()).toMatchObject({
			status: "confirmed",
			operationId: older.operationId,
		});
		expect((await h.history()).approvals).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ id: older.operationId, status: "confirmed" }),
				expect.objectContaining({ id: latest.operationId, status: "failed" }),
			]),
		);
	});

	it("rejects acknowledgement of uncertain transfers, another account and invalid session boundaries", async () => {
		const h = await account("es256"),
			other = await account();
		h.setReady();
		await h.connect();
		const send = await h.sendOptions();
		expect((await h.call("/send/acknowledge", { operationId: send.operationId })).status).toBe(409);
		expect(
			(
				await h.call("/send", {
					operationId: send.operationId,
					response: h.native.authentication(send.publicKey.challenge, { counter: 2 }),
				})
			).status,
		).toBe(200);
		const before = (
			await pool.query('SELECT * FROM "vegakey_account_wallet_send" WHERE "operation_id" = $1', [
				send.operationId,
			])
		).rows[0];
		expect((await h.call("/send/acknowledge", { operationId: send.operationId })).status).toBe(409);
		expect(
			(
				await pool.query('SELECT * FROM "vegakey_account_wallet_send" WHERE "operation_id" = $1', [
					send.operationId,
				])
			).rows[0],
		).toEqual(before);
		h.outcome("confirmed");
		await h.call(`/send?operationId=${send.operationId}`);
		expect((await other.call("/send/acknowledge", { operationId: send.operationId })).status).toBe(
			409,
		);
		expect((await h.call("/send/acknowledge", { operationId: randomUUID() })).status).toBe(409);
		expect(
			(
				await h.call("/send/acknowledge", {
					operationId: send.operationId,
					expectedAccountId: other.accountId,
				})
			).status,
		).toBe(401);
		expect(
			(
				await h.call(
					"/send/acknowledge",
					{ operationId: send.operationId },
					{ origin: "https://untrusted.example" },
				)
			).status,
		).toBe(403);
		expect(
			(
				await h.call(
					"/send/acknowledge",
					{ operationId: send.operationId },
					{ cookie: "missing", authorization: "Bearer hosted-token" },
				)
			).status,
		).toBe(401);
		await pool.query('DELETE FROM "session" WHERE "id" = $1', [h.sessionId]);
		expect((await h.call("/send/acknowledge", { operationId: send.operationId })).status).toBe(401);
	});

	it("reads retained proofs while RPC and signer construction are unavailable, without changing state", async () => {
		const h = await account();
		h.setReady();
		await h.connect();
		const send = await h.sendOptions();
		expect(
			(
				await h.call("/send", {
					operationId: send.operationId,
					response: h.native.authentication(send.publicKey.challenge, { counter: 2 }),
				})
			).status,
		).toBe(200);
		h.offline();
		const calls = h.calls();
		const before = (
			await pool.query('SELECT * FROM "vegakey_account_wallet" WHERE "account_id" = $1', [
				h.accountId,
			])
		).rows[0];
		const transferBefore = (
			await pool.query('SELECT * FROM "vegakey_account_wallet_send" WHERE "operation_id" = $1', [
				send.operationId,
			])
		).rows[0];
		expect((await h.history()).approvals).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ id: send.operationId, status: "pending" }),
			]),
		);
		expect(h.calls()).toEqual(calls);
		expect(
			(
				await pool.query('SELECT * FROM "vegakey_account_wallet" WHERE "account_id" = $1', [
					h.accountId,
				])
			).rows[0],
		).toEqual(before);
		expect(
			(
				await pool.query('SELECT * FROM "vegakey_account_wallet_send" WHERE "operation_id" = $1', [
					send.operationId,
				])
			).rows[0],
		).toEqual(transferBefore);
		expect((await h.call("")).status).toBe(503);
	});

	it("backfills legacy transfer timestamps only with a retained successful native proof", async () => {
		const h = await account();
		h.setReady();
		await h.connect();
		const approved = await h.sendOptions();
		h.outcome("confirmed");
		expect(
			(
				await h.call("/send", {
					operationId: approved.operationId,
					response: h.native.authentication(approved.publicKey.challenge, { counter: 2 }),
				})
			).status,
		).toBe(200);
		await pool.query(
			'UPDATE "vegakey_account_wallet_send" SET "approved_at" = NULL WHERE "operation_id" = $1',
			[approved.operationId],
		);
		const rejected = await h.sendOptions();
		expect(
			(
				await h.call("/send", {
					operationId: rejected.operationId,
					response: h.native.authentication(rejected.publicKey.challenge, { counter: 3, flags: 1 }),
				})
			).status,
		).toBe(401);
		await h.sendOptions(); // Failed consumed options have no approval proof.
		await ensureAccountWalletSchema(pool);
		const retained = (
			await pool.query(
				'SELECT "consumed_at" FROM "vegakey_account_wallet_send" WHERE "operation_id" = $1',
				[approved.operationId],
			)
		).rows[0];
		const transfers = (await h.history()).approvals.filter(
			(approval) => approval.kind === "sol-transfer",
		);
		expect(transfers).toEqual([
			expect.objectContaining({
				id: approved.operationId,
				approvedAt: retained.consumed_at.getTime(),
				status: "confirmed",
			}),
		]);
	});

	it("denies another cookie account, hosted bearer identity, wrong origin and revoked sessions", async () => {
		const h = await account(),
			other = await account();
		await h.connect();
		expect((await other.history()).approvals).toEqual([]);
		expect((await h.call("/approvals", undefined, { expected: other.accountId })).status).toBe(401);
		expect((await h.call("/approvals", undefined, { cookie: other.sessionId })).status).toBe(401);
		expect(
			(
				await h.call("/approvals", undefined, {
					cookie: "",
					authorization: "Bearer hosted-identity",
				})
			).status,
		).toBe(401);
		expect(
			(await h.call("/approvals", undefined, { origin: "https://untrusted.example.test" })).status,
		).toBe(403);
		await pool.query(
			'UPDATE "session" SET "expiresAt" = now() - interval \'1 second\' WHERE "id" = $1',
			[h.sessionId],
		);
		expect((await h.call("/approvals")).status).toBe(401);
	});

	it("rolls back the authenticator counter and binding when durable history cannot commit", async () => {
		const h = await account();
		const options = await h.connectOptions();
		await pool.query(
			`CREATE FUNCTION wallet_approval_failure_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.account_id = '${h.accountId}' THEN RAISE EXCEPTION 'injected history failure'; END IF; RETURN NEW; END $$`,
		);
		await pool.query(
			'CREATE TRIGGER wallet_approval_failure_test BEFORE INSERT ON "vegakey_account_wallet_approval" FOR EACH ROW EXECUTE FUNCTION wallet_approval_failure_test()',
		);
		try {
			expect(
				(
					await h.call("/connect", {
						operationId: options.operationId,
						response: h.native.authentication(options.publicKey.challenge),
					})
				).status,
			).toBe(503);
			expect(
				(await pool.query('SELECT "counter" FROM "passkey" WHERE "id" = $1', [h.passkeyId])).rows[0]
					.counter,
			).toBe(0);
			expect(
				(
					await pool.query('SELECT * FROM "vegakey_account_wallet" WHERE "account_id" = $1', [
						h.accountId,
					])
				).rows,
			).toEqual([]);
			expect((await h.history()).approvals).toEqual([]);
		} finally {
			await pool.query(
				'DROP TRIGGER wallet_approval_failure_test ON "vegakey_account_wallet_approval"',
			);
			await pool.query("DROP FUNCTION wallet_approval_failure_test()");
		}
	});
});
