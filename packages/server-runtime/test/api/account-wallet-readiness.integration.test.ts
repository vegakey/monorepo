import { randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAccountWalletHandler } from "../../src/api/auth/account-wallet";
import type { AccountWalletChain } from "../../src/api/auth/account-wallet-chain";
import type { createAccountWalletSend } from "../../src/api/auth/account-wallet-send";
import { ensureAccountWalletSchema } from "../../src/api/auth/account-wallet-store";
import { createNativePasskeyFixture, NATIVE_ORIGIN, NATIVE_RP } from "./native-passkey-fixture";

const database = process.env.TEST_DATABASE_URL?.trim();
const genesisHash = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

describe.skipIf(!database)("account wallet readiness recovery in PostgreSQL", () => {
	const schema = `wallet_readiness_${randomUUID().replaceAll("-", "")}`;
	let pool: Pool;
	beforeAll(async () => {
		pool = new Pool({ connectionString: database!, options: `-c search_path=${schema}` });
		await pool.query(`CREATE SCHEMA "${schema}"`);
		await pool.query(`CREATE TABLE "user" (
			"id" text PRIMARY KEY, "email" text, "emailVerified" boolean NOT NULL);
			CREATE TABLE "session" (
				"id" text PRIMARY KEY, "userId" text NOT NULL, "expiresAt" timestamptz NOT NULL);
			CREATE TABLE "passkey" (
				"id" text PRIMARY KEY, "userId" text NOT NULL, "credentialID" text NOT NULL,
				"publicKey" text NOT NULL, "counter" integer NOT NULL)`);
		await ensureAccountWalletSchema(pool);
	});
	afterAll(async () => {
		if (!pool) return;
		await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
		await pool.end();
	});

	async function fixture() {
		const accountId = randomUUID(),
			sessionId = randomUUID(),
			passkeyId = randomUUID();
		const native = createNativePasskeyFixture("es256");
		await pool.query('INSERT INTO "user" VALUES ($1,NULL,false)', [accountId]);
		await pool.query(`INSERT INTO "session" VALUES ($1,$2,now()+interval '1 hour')`, [
			sessionId,
			accountId,
		]);
		await pool.query('INSERT INTO "passkey" VALUES ($1,$2,$3,$4,0)', [
			passkeyId,
			accountId,
			native.id,
			Buffer.from(native.credentialPublicKey).toString("base64"),
		]);
		let outcome: "finalized" | "pending" | "approval_required" = "finalized";
		let counter = 0;
		let sendPending = false;
		const reconcile = vi.fn<AccountWalletChain["reconcile"]>(async (state) => {
			if (!state.activation?.assertion) return { status: "approval_required" };
			if (outcome !== "finalized") return { status: outcome };
			return {
				status: "finalized",
				receipt: {
					walletAddress: state.walletAddress,
					vaultAddress: state.vaultAddress,
					signature: "activation",
					slot: "1",
				},
			};
		});
		const getBalance = vi.fn(async () => 123n);
		const chain: AccountWalletChain = {
			getDeployment: () => ({ genesisHash }),
			async prepare(input) {
				return {
					version: 1,
					proofTransport: "inline",
					programAddress: "program",
					genesisHash,
					rpcUrl: "https://devnet.example.test",
					domain: "domain",
					payerAddress: "payer",
					walletAddress: "wallet",
					vaultAddress: "vault",
					walletSecretBase64: "initialization-only",
					...input,
					origins: [...input.origins],
					transactions: [],
					activation: {
						generation: 1,
						ceremonyContextBase64: input.ceremonyContextBase64!,
						challenge: randomBytes(32).toString("base64url"),
						expiry: "9999999999",
						nonce: "0",
					},
				};
			},
			async prepareApproval(state) {
				return state;
			},
			reconcile,
			getBalance,
		};
		const prepareSend = vi.fn<ReturnType<typeof createAccountWalletSend>["prepareSend"]>(
			async (state, input) => {
				const challenge = randomBytes(32).toString("base64url");
				return {
					challenge,
					intent: {
						version: 1,
						binding: state.walletAddress,
						recipient: input.recipient,
						lamports: "1",
						origin: input.origin,
						nonce: "0",
						expiry: "9999999999",
						challenge,
						proofTransport: "inline",
						journal: [],
					},
				};
			},
		);
		const executeSend = vi.fn<ReturnType<typeof createAccountWalletSend>["executeSend"]>(async () =>
			sendPending ? { status: "pending" } : { status: "confirmed", signature: "send" },
		);
		const reconcileSend = vi.fn<ReturnType<typeof createAccountWalletSend>["reconcileSend"]>(
			async () => ({ status: "pending" }),
		);
		const runtime = {
			chain: async () => chain,
			send: async () => ({ prepareSend, executeSend, reconcileSend }),
		};
		const handler = createAccountWalletHandler({
			pool,
			passkeys: { rpID: NATIVE_RP, origins: [NATIVE_ORIGIN] },
			getSession: async () => ({
				session: { id: sessionId, userId: accountId, expiresAt: new Date(Date.now() + 60_000) },
				user: { id: accountId, email: null, emailVerified: false, name: "Readiness test" },
			}),
			...runtime,
			forNetwork: () => runtime,
		});
		async function call(
			path: string,
			body?: Record<string, unknown>,
			expectedAccountId = accountId,
		) {
			const url = new URL(`${NATIVE_ORIGIN}/api/v1/account/wallet${path}`);
			url.searchParams.set("network", "devnet");
			if (!body) url.searchParams.set("expectedAccountId", expectedAccountId);
			return handler(
				new Request(url, {
					method: body ? "POST" : "GET",
					headers: { origin: NATIVE_ORIGIN, "content-type": "application/json" },
					...(body ? { body: JSON.stringify({ expectedAccountId, ...body }) } : {}),
				}),
			);
		}
		async function connect() {
			const options = await (await call("/connect-options", { passkeyId })).json();
			const response = await call("/connect", {
				operationId: options.operationId,
				response: native.authentication(options.publicKey.challenge, { counter: ++counter }),
			});
			expect(response.status).toBe(200);
			expect((await response.json()).status).toBe("ready");
		}
		const sendOptions = () =>
			call("/send-options", { recipient: "recipient", amount: "0.000000001" });
		async function wallet() {
			return (
				await pool.query('SELECT * FROM "vegakey_account_wallet" WHERE account_id=$1', [accountId])
			).rows[0];
		}
		return {
			accountId,
			passkeyId,
			call,
			connect,
			sendOptions,
			wallet,
			reconcile,
			getBalance,
			prepareSend,
			executeSend,
			reconcileSend,
			setOutcome(value: typeof outcome) {
				outcome = value;
			},
			setSendPending() {
				sendPending = true;
			},
			assertion: (challenge: string) => native.authentication(challenge, { counter: ++counter }),
		};
	}

	it("recovers a transiently demoted wallet on send-options retry and still requires native approval", async () => {
		const f = await fixture();
		await f.connect();
		f.setOutcome("pending");
		expect((await (await f.call("")).json()).status).toBe("pending");
		expect((await f.wallet()).status).toBe("pending");
		f.setOutcome("finalized");
		const retried = await f.sendOptions();
		expect(retried.status).toBe(200);
		expect((await f.wallet()).status).toBe("ready");
		const options = await retried.json();
		expect((await f.call("/send", { operationId: options.operationId })).status).toBe(401);
		expect(f.executeSend).not.toHaveBeenCalled();
		const approved = await (await f.sendOptions()).json();
		expect(
			(
				await f.call("/send", {
					operationId: approved.operationId,
					response: f.assertion(approved.publicKey.challenge),
				})
			).status,
		).toBe(200);
		expect(f.executeSend).toHaveBeenCalledOnce();
	});

	it("recovers a demoted wallet before reading its balance", async () => {
		const f = await fixture();
		await f.connect();
		f.setOutcome("pending");
		await f.call("");
		f.setOutcome("finalized");
		const response = await f.call("/balance");
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ lamports: "123", network: "devnet" });
		expect((await f.wallet()).status).toBe("ready");
		expect(f.getBalance).toHaveBeenCalledOnce();
	});

	it.each(["pending", "approval_required"] as const)(
		"rejects %s without balance reads, preparation, or consuming retained approval",
		async (outcome) => {
			const f = await fixture();
			await f.connect();
			const options = await (await f.sendOptions()).json();
			f.prepareSend.mockClear();
			f.setOutcome(outcome);
			for (const response of [
				await f.call("/balance"),
				await f.sendOptions(),
				await f.call("/send", {
					operationId: options.operationId,
					response: f.assertion(options.publicKey.challenge),
				}),
			]) {
				expect(response.status).toBe(409);
				expect(await response.json()).toMatchObject({ error: { code: "wallet_not_ready" } });
			}
			expect((await f.wallet()).status).toBe("pending");
			expect(f.getBalance).not.toHaveBeenCalled();
			expect(f.prepareSend).not.toHaveBeenCalled();
			expect(f.executeSend).not.toHaveBeenCalled();
			expect(
				(
					await pool.query(
						'SELECT status, consumed_at, approval FROM "vegakey_account_wallet_send" WHERE operation_id=$1',
						[options.operationId],
					)
				).rows[0],
			).toEqual({ status: "awaiting", consumed_at: null, approval: null });
		},
	);

	it("recovers empty activity discovery while retaining readiness checks for pending wallets and transfers", async () => {
		const f = await fixture();
		await f.connect();
		f.setOutcome("pending");
		await f.call("");
		f.reconcile.mockClear();
		expect((await f.call("/send")).status).toBe(409);
		expect(f.reconcile).toHaveBeenCalledOnce();
		expect((await f.wallet()).status).toBe("pending");
		f.setOutcome("finalized");
		expect(await (await f.call("/send")).json()).toEqual({ status: "none" });
		expect((await f.wallet()).status).toBe("ready");
		await f.sendOptions();
		f.setOutcome("pending");
		f.reconcile.mockClear();
		expect((await f.call("/send")).status).toBe(409);
		expect(f.reconcile).toHaveBeenCalledOnce();
		expect(f.executeSend).not.toHaveBeenCalled();
		expect(f.reconcileSend).not.toHaveBeenCalled();
	});

	it("keeps missing-wallet and account guards", async () => {
		const f = await fixture();
		expect((await f.sendOptions()).status).toBe(409);
		expect((await f.call("/balance")).status).toBe(409);
		expect((await f.call("/send")).status).toBe(409);
		await f.connect();
		expect((await f.call("/send", undefined, randomUUID())).status).toBe(401);
		expect(f.executeSend).not.toHaveBeenCalled();
	});

	it("keeps the pending mutation guard after recovering wallet readiness", async () => {
		const f = await fixture();
		await f.connect();
		const options = await (await f.sendOptions()).json();
		f.setSendPending();
		expect(
			(
				await f.call("/send", {
					operationId: options.operationId,
					response: f.assertion(options.publicKey.challenge),
				})
			).status,
		).toBe(200);
		f.setOutcome("pending");
		await f.call("");
		f.setOutcome("finalized");
		const response = await f.sendOptions();
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({ error: { code: "wallet_action_pending" } });
		expect((await f.wallet()).status).toBe("ready");
		expect(f.executeSend).toHaveBeenCalledOnce();
		expect(f.prepareSend).toHaveBeenCalledOnce();
	});
});
