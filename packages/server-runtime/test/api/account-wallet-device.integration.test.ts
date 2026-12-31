import { createECDH, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAccountWalletHandler } from "../../src/api/auth/account-wallet";
import { ensureAccountWalletSchema } from "../../src/api/auth/account-wallet-store";
import type {
	AccountWalletChain,
	AccountWalletChainState,
} from "../../src/api/auth/account-wallet-chain";
import type {
	AccountWalletSendIntent,
	createAccountWalletSend,
} from "../../src/api/auth/account-wallet-send";
import { accountPasskeyConfig } from "../../src/api/auth/passkeys";
import type { VegakeyAuth } from "../../src/api/auth/auth";
import { createApiServer } from "../../src/api/server";
import { createNativePasskeyFixture, NATIVE_ORIGIN, NATIVE_RP } from "./native-passkey-fixture";

const database = process.env.TEST_DATABASE_URL?.trim();
describe.skipIf(!database)("device enrollment PostgreSQL ownership and recovery", () => {
	const schema = `device_test_${randomUUID().replaceAll("-", "")}`;
	let pool: Pool;
	beforeAll(async () => {
		pool = new Pool({ connectionString: database!, options: `-c search_path=${schema}`, max: 8 });
		await pool.query(`CREATE SCHEMA "${schema}"`);
		await pool.query(
			'CREATE TABLE "user" ("id" text PRIMARY KEY, "email" text, "emailVerified" boolean NOT NULL)',
		);
		await pool.query(
			'CREATE TABLE "session" ("id" text PRIMARY KEY, "userId" text NOT NULL, "expiresAt" timestamptz NOT NULL)',
		);
		await pool.query(
			'CREATE TABLE "passkey" ("id" text PRIMARY KEY, "userId" text NOT NULL, "credentialID" text NOT NULL, "publicKey" text NOT NULL, "counter" integer NOT NULL)',
		);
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
		await pool.query("INSERT INTO \"session\" VALUES ($1,$2,clock_timestamp()+interval '1 hour')", [
			sessionId,
			accountId,
		]);
		await pool.query('INSERT INTO "passkey" VALUES ($1,$2,$3,$4,0)', [
			passkeyId,
			accountId,
			native.id,
			Buffer.from(native.credentialPublicKey).toString("base64"),
		]);
		const state: AccountWalletChainState = {
			version: 1,
			algorithm: "es256",
			programAddress: "program",
			genesisHash: "offline",
			domain: "domain",
			payerAddress: "payer",
			walletAddress: `wallet-${accountId}`,
			vaultAddress: "vault",
			walletSecretBase64: "private-wallet",
			rawPublicKeyBase64: Buffer.from(native.publicKey).toString("base64"),
			rpId: NATIVE_RP,
			origins: [NATIVE_ORIGIN],
			transactions: [],
			rpcUrl: "http://127.0.0.1:8899",
		};
		await pool.query(
			`INSERT INTO "vegakey_account_wallet" ("account_id","operation_id","passkey_id","credential_id","cose_public_key","chain_state","approval","status","receipt") VALUES ($1,$2,$3,$4,$5,$6::jsonb,'{}','ready','{}')`,
			[
				accountId,
				randomUUID(),
				passkeyId,
				native.id,
				Buffer.from(native.credentialPublicKey).toString("base64"),
				JSON.stringify(state),
			],
		);
		const publicKey = createECDH("prime256v1").generateKeys("base64", "compressed");
		const request = { version: 1, name: " Device agent ", publicKey };
		const policy = "canonical-policy";
		let confirmed = false;
		const prepareCreate = vi.fn(async (_state, input) => {
			const challenge = Buffer.alloc(32, 7).toString("base64url");
			return {
				challenge,
				intent: {
					version: 1,
					binding: "binding",
					algorithm: "es256",
					origin: NATIVE_ORIGIN,
					nonce: "4",
					expiry: "2000",
					challenge,
					journal: [],
					action: "create",
					recipient: "",
					lamports: "0",
					create: {
						signerAddress: randomUUID(),
						policyAddress: "policy",
						controlAddress: "control",
						publicKey: input.publicKey,
						policyBase64: input.policyBase64,
						policyHash: "ab".repeat(32),
						recordSecretBase64: "private-record",
						recordRentLamports: "99",
					},
				} as AccountWalletSendIntent,
			};
		});
		const executeCreate = vi.fn(async (_state, intent, proof, save) => {
			const saved = (
				await pool.query(
					'SELECT * FROM "vegakey_account_wallet_create" WHERE "account_id" = $1 AND "status" IN (\'pending\',\'confirmed\')',
					[accountId],
				)
			).rows[0];
			expect(saved.approval).toEqual(proof);
			expect(intent.create.publicKey).toBe(publicKey);
			expect(
				(
					await pool.query(
						'SELECT "state" FROM "vegakey_account_wallet_device" WHERE "operation_id" = $1',
						[saved.operation_id],
					)
				).rows[0].state,
			).toBe("approved");
			if (!intent.journal.length)
				await save({
					...intent,
					journal: [
						{
							step: "execute",
							transaction: {
								wireBase64: "exact-private-wire",
								signature: "signature",
								lastValidBlockHeight: "99",
							},
						},
					],
				});
			else expect(intent.journal[0].transaction.wireBase64).toBe("exact-private-wire");
			return confirmed
				? { status: "confirmed", signature: "signature", finalizedSlot: "20" }
				: { status: "pending", signature: "signature" };
		});
		const reconcileCreate = vi.fn(async () => ({ status: "pending", signature: "signature" }));
		const dependencies = {
			pool,
			passkeys: accountPasskeyConfig(NATIVE_RP, [NATIVE_ORIGIN]),
			getSession: async () => ({
				session: {
					id: sessionId,
					userId: accountId,
					expiresAt: new Date(Date.now() + 604_800_000),
				},
				user: { id: accountId, email: null, emailVerified: false, name: "Account" },
			}),
			chain: async () =>
				({
					reconcile: async () => ({ status: "finalized", receipt: {} }),
				}) as unknown as AccountWalletChain,
			send: async () =>
				({ prepareCreate, executeCreate, reconcileCreate }) as unknown as ReturnType<
					typeof createAccountWalletSend
				>,
		};
		let handler = createAccountWalletHandler(dependencies);
		async function call(path: string, body?: Record<string, unknown>, anonymous = false) {
			return handler(
				new Request(
					`${NATIVE_ORIGIN}/api/v1/account/wallet${path}${body || anonymous ? "" : `${path.includes("?") ? "&" : "?"}expectedAccountId=${accountId}`}`,
					{
						method: body ? "POST" : "GET",
						headers: {
							"content-type": "application/json",
							...(anonymous ? {} : { origin: NATIVE_ORIGIN }),
						},
						...(body
							? {
									body: JSON.stringify(
										anonymous ? body : { expectedAccountId: accountId, ...body },
									),
								}
							: {}),
					},
				),
			);
		}
		const startResponse = await call("/device/start", { request }, true);
		expect(startResponse.status).toBe(201);
		const start = await startResponse.json();
		const credential = { challengeId: start.challengeId, deviceCode: start.deviceCode };
		async function options() {
			return call("/grants/create-options", {
				userCode: start.userCode,
				publicKey,
				policyBase64: policy,
			});
		}
		async function approve() {
			const response = await options();
			expect(response.status).toBe(200);
			const value = await response.json();
			return call("/grants/create", {
				userCode: start.userCode,
				operationId: value.operationId,
				response: native.authentication(value.publicKey.challenge),
			});
		}
		return {
			accountId,
			sessionId,
			start,
			credential,
			request,
			call,
			options,
			approve,
			prepareCreate,
			executeCreate,
			reconcileCreate,
			app: createApiServer({
				apiOrigin: NATIVE_ORIGIN,
				accountOrigin: NATIVE_ORIGIN,
				allowedOrigins: [NATIVE_ORIGIN],
				auth: { handler: (incoming: Request) => handler(incoming) } as VegakeyAuth,
			}),
			confirm() {
				confirmed = true;
			},
			restart() {
				handler = createAccountWalletHandler(dependencies);
			},
		};
	}
	it("starts a credential-free third-party app request through the complete API without widening RP origins", async () => {
		const f = await fixture();
		const origin = "https://merchant.example.net";
		const result = await f.app.handle(
			new Request(`${NATIVE_ORIGIN}/api/v1/account/wallet/device/start`, {
				method: "POST",
				headers: {
					origin,
					"content-type": "application/json",
					cookie: "ignored=1",
					authorization: "Bearer ignored",
				},
				body: JSON.stringify({
					request: {
						version: 1,
						name: "App",
						publicKey: createECDH("prime256v1").generateKeys("base64", "compressed"),
					},
				}),
			}),
		);
		expect(result.status).toBe(201);
		expect(result.headers.get("access-control-allow-origin")).toBe(origin);
		expect(result.headers.get("access-control-allow-credentials")).toBeNull();
		const started = await result.json();
		expect(
			(
				await pool.query(
					'SELECT "source_origin" FROM "vegakey_account_wallet_device" WHERE "id"=$1',
					[started.challengeId],
				)
			).rows[0].source_origin,
		).toBe(origin);
		expect(
			(
				await f.app.handle(
					new Request(`${NATIVE_ORIGIN}/api/v1/account/wallet/grants/create-options`, {
						method: "POST",
						headers: { origin, "content-type": "application/json" },
						body: "{}",
					}),
				)
			).status,
		).toBe(403);
	});
	it("serializes public polls and repeated acknowledgements without creating a second native operation", async () => {
		const f = await fixture();
		expect((await f.approve()).status).toBe(200);
		f.confirm();
		const polls = await Promise.all([
			f.call("/device/poll", f.credential, true),
			f.call("/device/poll", f.credential, true),
		]);
		expect(polls.map((value) => value.status).toSorted()).toEqual([200, 429]);
		const delivered = await polls.find((value) => value.status === 200)!.json();
		expect(delivered.status).toBe("confirmed");
		const acks = await Promise.all([
			f.call("/device/ack", { ...f.credential, deliveryId: delivered.deliveryId }, true),
			f.call("/device/ack", { ...f.credential, deliveryId: delivered.deliveryId }, true),
		]);
		expect(acks.map((value) => value.status)).toEqual([200, 200]);
		expect(f.prepareCreate).toHaveBeenCalledTimes(1);
		expect(f.executeCreate).toHaveBeenCalledTimes(2);
	});
	it("excludes competing root mutations while a device native journal has an unknown outcome", async () => {
		const f = await fixture();
		expect((await f.approve()).status).toBe(200);
		await pool.query(
			'UPDATE "vegakey_account_wallet_device" SET "expires_at"=clock_timestamp()-interval \'1 hour\' WHERE "id"=$1',
			[f.start.challengeId],
		);
		expect((await f.call("/device/start", { request: f.request }, true)).status).toBe(409);
		expect((await f.call("/send-options", { recipient: "recipient", amount: "1" })).status).toBe(
			409,
		);
		expect((await f.call("/grants/revoke-options", { signerAddress: "other-signer" })).status).toBe(
			409,
		);
		expect(f.prepareCreate).toHaveBeenCalledTimes(1);
	});
	it("concurrent options reuse one atomically associated native operation", async () => {
		const f = await fixture();
		const responses = await Promise.all([f.options(), f.options()]);
		expect(responses.map((value) => value.status)).toEqual([200, 200]);
		const values = await Promise.all(responses.map((value) => value.json()));
		expect(values[0].operationId).toBe(values[1].operationId);
		expect(f.prepareCreate).toHaveBeenCalledTimes(1);
		expect(
			(
				await pool.query(
					'SELECT count(*)::int AS count FROM "vegakey_account_wallet_create" WHERE "account_id" = $1',
					[f.accountId],
				)
			).rows[0].count,
		).toBe(1);
	});
	it("shares durable failed-code bounds with native create selectors", async () => {
		const f = await fixture();
		for (let attempt = 0; attempt < 5; attempt++)
			expect((await f.call("/grants/create?userCode=ZZZZ-ZZZZ")).status).toBe(409);
		expect((await f.call("/grants/create?userCode=ZZZZ-ZZZZ")).status).toBe(429);
		expect(f.prepareCreate).not.toHaveBeenCalled();
	});
	it("recovers committed approval and exact journal after code and cookie expiry", async () => {
		const f = await fixture();
		expect((await f.approve()).status).toBe(200);
		const operation = (
			await pool.query(
				'SELECT "operation_id","intent","approval" FROM "vegakey_account_wallet_create" WHERE "account_id" = $1',
				[f.accountId],
			)
		).rows[0];
		await pool.query('DELETE FROM "session" WHERE "id" = $1', [f.sessionId]);
		await pool.query(
			'UPDATE "vegakey_account_wallet_device" SET "expires_at" = clock_timestamp()-interval \'1 hour\' WHERE "id" = $1',
			[f.start.challengeId],
		);
		f.confirm();
		f.restart();
		const response = await f.call("/device/poll", f.credential, true);
		expect(response.status).toBe(200);
		const delivered = await response.json();
		expect(delivered).toMatchObject({
			status: "confirmed",
			result: { name: " Device agent ", wallet: { accountId: f.accountId } },
		});
		expect(JSON.stringify(delivered)).not.toMatch(
			/private|authenticatorData|clientDataJSON|credentialId/,
		);
		expect(f.prepareCreate).toHaveBeenCalledTimes(1);
		expect(f.executeCreate).toHaveBeenCalledTimes(2);
		const retained = (
			await pool.query(
				'SELECT "operation_id","intent","approval" FROM "vegakey_account_wallet_create" WHERE "account_id" = $1',
				[f.accountId],
			)
		).rows[0];
		expect(retained).toEqual(operation);
		await pool.query(
			'UPDATE "vegakey_account_wallet_device" SET "next_poll_at" = clock_timestamp() WHERE "id" = $1',
			[f.start.challengeId],
		);
		expect(await (await f.call("/device/poll", f.credential, true)).json()).toEqual(delivered);
		const ack = { ...f.credential, deliveryId: delivered.deliveryId };
		expect(await (await f.call("/device/ack", ack, true)).json()).toEqual({
			status: "acknowledged",
		});
		expect(await (await f.call("/device/ack", ack, true)).json()).toEqual({
			status: "acknowledged",
		});
		expect((await f.call("/device/poll", f.credential, true)).status).toBe(410);
	});
	it("rolls back counter and device approval when native proof persistence fails", async () => {
		const f = await fixture();
		await pool.query(
			`CREATE FUNCTION fail_device_proof() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.account_id = '${f.accountId}' AND NEW.status = 'pending' THEN RAISE EXCEPTION 'injected'; END IF; RETURN NEW; END $$`,
		);
		await pool.query(
			'CREATE TRIGGER fail_device_proof BEFORE UPDATE ON "vegakey_account_wallet_create" FOR EACH ROW EXECUTE FUNCTION fail_device_proof()',
		);
		try {
			vi.spyOn(console, "error").mockImplementation(() => {});
			expect((await f.approve()).status).toBe(503);
			expect(
				(await pool.query('SELECT "counter" FROM "passkey" WHERE "userId" = $1', [f.accountId]))
					.rows[0].counter,
			).toBe(0);
			expect(
				(
					await pool.query(
						'SELECT "state","approved_at" FROM "vegakey_account_wallet_device" WHERE "id" = $1',
						[f.start.challengeId],
					)
				).rows[0],
			).toEqual({ state: "awaiting", approved_at: null });
			expect(f.executeCreate).not.toHaveBeenCalled();
		} finally {
			vi.restoreAllMocks();
			await pool.query('DROP TRIGGER fail_device_proof ON "vegakey_account_wallet_create"');
			await pool.query("DROP FUNCTION fail_device_proof()");
		}
	});
	it("rolls back native operation insertion when device association fails", async () => {
		const f = await fixture();
		await pool.query(
			`CREATE FUNCTION fail_device_link() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id = '${f.start.challengeId}' AND NEW.operation_id IS NOT NULL THEN RAISE EXCEPTION 'injected'; END IF; RETURN NEW; END $$`,
		);
		await pool.query(
			'CREATE TRIGGER fail_device_link BEFORE UPDATE ON "vegakey_account_wallet_device" FOR EACH ROW EXECUTE FUNCTION fail_device_link()',
		);
		try {
			vi.spyOn(console, "error").mockImplementation(() => {});
			expect((await f.options()).status).toBe(503);
			expect(
				(
					await pool.query(
						'SELECT count(*)::int AS count FROM "vegakey_account_wallet_create" WHERE "account_id" = $1',
						[f.accountId],
					)
				).rows[0].count,
			).toBe(0);
			expect(
				(
					await pool.query(
						'SELECT "operation_id" FROM "vegakey_account_wallet_device" WHERE "id" = $1',
						[f.start.challengeId],
					)
				).rows[0].operation_id,
			).toBeNull();
		} finally {
			vi.restoreAllMocks();
			await pool.query('DROP TRIGGER fail_device_link ON "vegakey_account_wallet_device"');
			await pool.query("DROP FUNCTION fail_device_link()");
		}
	});
});
