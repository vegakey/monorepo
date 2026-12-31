import { createECDH, randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	createAccountWalletHandler,
	type AccountWalletNetwork,
	type AccountWalletRuntime,
} from "../../src/api/auth/account-wallet";
import type { AccountWalletChain } from "../../src/api/auth/account-wallet-chain";
import type { createAccountWalletSend } from "../../src/api/auth/account-wallet-send";
import { ensureAccountWalletSchema } from "../../src/api/auth/account-wallet-store";
import { createNativePasskeyFixture, NATIVE_ORIGIN, NATIVE_RP } from "./native-passkey-fixture";

const database = process.env.TEST_DATABASE_URL?.trim();
const GENESIS = {
	localnet: "retained-local-ledger",
	devnet: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
};

describe.skipIf(!database)("account wallet network isolation in PostgreSQL", () => {
	const schema = `wallet_network_${randomUUID().replaceAll("-", "")}`;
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
		await pool.query(`INSERT INTO "session" VALUES ($1,$2,clock_timestamp()+interval '1 hour')`, [
			sessionId,
			accountId,
		]);
		await pool.query('INSERT INTO "passkey" VALUES ($1,$2,$3,$4,0)', [
			passkeyId,
			accountId,
			native.id,
			Buffer.from(native.credentialPublicKey).toString("base64"),
		]);
		const session = {
			session: { id: sessionId, userId: accountId, expiresAt: new Date(Date.now() + 60_000) },
			user: { id: accountId, email: null, emailVerified: false, name: "Network test" },
		};
		let counter = 0;
		const executions: AccountWalletNetwork[] = [];
		const reconciliations: AccountWalletNetwork[] = [];
		function runtime(selected: AccountWalletNetwork): AccountWalletRuntime {
			const chain: AccountWalletChain = {
				getDeployment: () => ({ genesisHash: GENESIS[selected] }),
				async prepare(input) {
					const wallet = randomUUID();
					return {
						version: 1,
						proofTransport: "inline",
						algorithm: "es256",
						programAddress: "shared-program",
						genesisHash: GENESIS[selected],
						rpcUrl: `https://${selected}.example.test`,
						domain: "deployment-domain",
						payerAddress: `${selected}-payer`,
						walletAddress: wallet,
						vaultAddress: `vault:${wallet}`,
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
				async reconcile(state, save) {
					expect(state.genesisHash).toBe(GENESIS[selected]);
					await save(structuredClone(state));
					return {
						status: "finalized",
						receipt: {
							walletAddress: state.walletAddress,
							vaultAddress: state.vaultAddress,
							signature: `${selected}-activation`,
							slot: "1",
						},
					};
				},
				async getBalance(state) {
					expect(state.genesisHash).toBe(GENESIS[selected]);
					return selected === "localnet" ? 123n : 456n;
				},
				async getGrants(state) {
					expect(state.genesisHash).toBe(GENESIS[selected]);
					return { observedSlot: "1", chainTime: "1", grants: [] };
				},
			};
			const driver: ReturnType<typeof createAccountWalletSend> = {
				async prepareSend(state, input) {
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
				async executeSend(state, intent, _approval, save) {
					expect(state.genesisHash).toBe(GENESIS[selected]);
					expect(intent.binding).toBe(state.walletAddress);
					await save({
						...intent,
						journal: [
							{
								step: "execute",
								transaction: {
									signature: `${selected}-send`,
									wireBase64: "retained-wire",
									lastValidBlockHeight: "1",
								},
							},
						],
					});
					executions.push(selected);
					return { status: "confirmed", signature: `${selected}-send` };
				},
				async reconcileSend(state, intent) {
					expect(state.genesisHash).toBe(GENESIS[selected]);
					expect(intent.binding).toBe(state.walletAddress);
					reconciliations.push(selected);
					return { status: "confirmed", signature: `${selected}-send` };
				},
			};
			driver.prepareRevoke = async (state, input) => {
				const prepared = await driver.prepareSend(state, {
					recipient: "",
					amount: "0",
					origin: input.origin,
				});
				return { ...prepared, intent: { ...prepared.intent, action: "revoke", revoke: input } };
			};
			driver.prepareCreate = async (state, input) => {
				const prepared = await driver.prepareSend(state, {
					recipient: "",
					amount: "0",
					origin: input.origin,
				});
				return {
					...prepared,
					intent: {
						...prepared.intent,
						action: "create",
						create: {
							...input,
							signerAddress: "signer",
							policyAddress: "policy",
							policyHash: "policy-hash",
							controlAddress: "control",
							recordSecretBase64: "initialization-key",
							recordRentLamports: "1",
						},
					},
				};
			};
			driver.executeRevoke = driver.executeSend;
			driver.reconcileRevoke = driver.reconcileSend;
			driver.executeCreate = async (...args) => ({
				...(await driver.executeSend(...args)),
				finalizedSlot: "1",
			});
			driver.reconcileCreate = driver.reconcileSend;
			return { chain: async () => chain, send: async () => driver };
		}
		const runtimes = { localnet: runtime("localnet"), devnet: runtime("devnet") };
		const handler = createAccountWalletHandler({
			pool,
			passkeys: { rpID: NATIVE_RP, origins: [NATIVE_ORIGIN] },
			getSession: async () => session,
			...runtimes.localnet,
			forNetwork: (selected) => runtimes[selected],
		});
		async function call(path: string, selected?: string, body?: Record<string, unknown>) {
			const url = new URL(`${NATIVE_ORIGIN}/api/v1/account/wallet${path}`);
			if (selected !== undefined) url.searchParams.set("network", selected);
			if (!body) url.searchParams.set("expectedAccountId", accountId);
			const publicDevice = [
				"/device/start",
				"/device/poll",
				"/device/cancel",
				"/device/ack",
			].includes(path);
			return handler(
				new Request(url, {
					method: body ? "POST" : "GET",
					headers: { origin: NATIVE_ORIGIN, "content-type": "application/json" },
					...(body
						? {
								body: JSON.stringify(
									publicDevice ? body : { expectedAccountId: accountId, ...body },
								),
							}
						: {}),
				}),
			);
		}
		async function options(selected: AccountWalletNetwork, key = passkeyId) {
			const response = await call("/connect-options", selected, { passkeyId: key });
			expect(response.status).toBe(200);
			return (await response.json()) as { operationId: string; publicKey: { challenge: string } };
		}
		function assertion(challenge: string) {
			return native.authentication(challenge, { counter: ++counter });
		}
		async function connect(selected: AccountWalletNetwork) {
			const prepared = await options(selected);
			const response = await call("/connect", selected, {
				operationId: prepared.operationId,
				response: assertion(prepared.publicKey.challenge),
			});
			expect(response.status).toBe(200);
			return (await response.json()) as {
				status: string;
				wallet: { network: string; address: string };
			};
		}
		async function sendOptions(selected: AccountWalletNetwork) {
			const response = await call("/send-options", selected, {
				recipient: "recipient",
				amount: "0.000000001",
			});
			expect(response.status).toBe(200);
			return (await response.json()) as { operationId: string; publicKey: { challenge: string } };
		}
		return {
			accountId,
			passkeyId,
			call,
			options,
			connect,
			sendOptions,
			assertion,
			executions,
			reconciliations,
		};
	}

	it("binds one account root to both networks and keeps default reads on the legacy deployment", async () => {
		const h = await fixture();
		const local = await h.connect("localnet");
		expect(await (await h.call("", "devnet")).json()).toEqual({ status: "unbound" });
		const dev = await h.connect("devnet");
		expect(dev.wallet.network).toBe("devnet");
		expect(dev.wallet.address).not.toBe(local.wallet.address);
		expect((await (await h.call("")).json()).wallet.address).toBe(local.wallet.address);
		expect((await (await h.call("/balance", "localnet")).json()).lamports).toBe("123");
		expect((await (await h.call("/balance", "devnet")).json()).lamports).toBe("456");
		expect((await (await h.call("/grants", "devnet")).json()).wallet.genesisHash).toBe(
			GENESIS.devnet,
		);
		const rows = await pool.query(
			'SELECT "passkey_id", "genesis_hash" FROM "vegakey_account_wallet" WHERE "account_id" = $1',
			[h.accountId],
		);
		expect(rows.rows).toHaveLength(2);
		expect(rows.rows.every((row) => row.passkey_id === h.passkeyId)).toBe(true);
	});

	it("rejects wrong-network connection replay without consuming its source ceremony", async () => {
		const h = await fixture();
		const prepared = await h.options("localnet");
		const body = {
			operationId: prepared.operationId,
			response: h.assertion(prepared.publicKey.challenge),
		};
		expect((await h.call("/connect", "devnet", body)).status).toBe(401);
		expect(
			(
				await pool.query(
					'SELECT "consumed_at" FROM "vegakey_account_wallet_ceremony" WHERE "id" = $1',
					[prepared.operationId],
				)
			).rows[0].consumed_at,
		).toBeNull();
		expect((await h.call("/connect", "localnet", body)).status).toBe(200);
		await h.connect("devnet");
		expect((await h.call("/connect", "devnet", body)).status).toBe(401);
	});

	it("isolates options, approvals, replay, acknowledgement and latest-send recovery", async () => {
		const h = await fixture();
		await h.connect("localnet");
		await h.connect("devnet");
		const local = await h.sendOptions("localnet");
		const dev = await h.sendOptions("devnet");
		const body = {
			operationId: local.operationId,
			response: h.assertion(local.publicKey.challenge),
		};
		expect((await h.call("/send", "devnet", body)).status).toBe(401);
		expect(
			(
				await pool.query(
					'SELECT "status", "consumed_at" FROM "vegakey_account_wallet_send" WHERE "operation_id" = $1',
					[local.operationId],
				)
			).rows[0],
		).toEqual({ status: "awaiting", consumed_at: null });
		expect((await h.call("/send", "localnet", body)).status).toBe(200);
		expect(
			(
				await h.call("/send", "devnet", {
					operationId: dev.operationId,
					response: h.assertion(dev.publicKey.challenge),
				})
			).status,
		).toBe(200);
		expect(h.executions).toEqual(["localnet", "devnet"]);
		expect((await (await h.call("/send", "localnet")).json()).operationId).toBe(local.operationId);
		expect((await (await h.call("/send", "devnet")).json()).operationId).toBe(dev.operationId);
		expect(
			(await h.call("/send/acknowledge", "devnet", { operationId: local.operationId })).status,
		).toBe(409);
		expect(
			(await h.call("/send/acknowledge", undefined, { operationId: dev.operationId })).status,
		).toBe(409);
		expect(
			(await h.call("/send/acknowledge", "localnet", { operationId: local.operationId })).status,
		).toBe(200);
		expect(await (await h.call("/send", "localnet")).json()).toEqual({ status: "none" });
		expect((await (await h.call("/send", "devnet")).json()).operationId).toBe(dev.operationId);
		for (const selected of ["localnet", "devnet"] as const) {
			const history = await (await h.call("/approvals", selected)).json();
			expect(history.approvals).toHaveLength(2);
			expect(
				history.approvals.every((entry: { network: string }) => entry.network === selected),
			).toBe(true);
		}
		const defaultHistory = await (await h.call("/approvals")).json();
		expect(defaultHistory.approvals).toHaveLength(2);
		expect(
			defaultHistory.approvals.every((entry: { network: string }) => entry.network === "localnet"),
		).toBe(true);
	});

	it.each(["create", "revoke"] as const)(
		"rejects a wrong-network %s proof without consuming it and executes it on its original network",
		async (action) => {
			const h = await fixture();
			await h.connect("localnet");
			await h.connect("devnet");
			const input =
				action === "create"
					? { publicKey: "agent-key", policyBase64: "canonical-policy" }
					: { signerAddress: "signer", policyAddress: "policy", grantId: "1", policyHash: "hash" };
			const response = await h.call(`/grants/${action}-options`, "localnet", input);
			expect(response.status).toBe(200);
			const prepared = await response.json();
			const body = {
				operationId: prepared.operationId,
				response: h.assertion(prepared.publicKey.challenge),
			};
			expect((await h.call(`/grants/${action}`, "devnet", body)).status).toBe(401);
			const table =
				action === "create" ? "vegakey_account_wallet_create" : "vegakey_account_wallet_revoke";
			expect(
				(
					await pool.query(
						`SELECT "consumed_at", "approval", "status" FROM "${table}" WHERE "operation_id" = $1`,
						[prepared.operationId],
					)
				).rows[0],
			).toEqual({ consumed_at: null, approval: null, status: "awaiting" });
			expect((await h.call(`/grants/${action}`, "localnet", body)).status).toBe(200);
			expect(h.executions).toEqual(["localnet"]);
		},
	);

	it("pins device links and approval to the selected network, and resumes from the retained deployment", async () => {
		const h = await fixture();
		await h.connect("localnet");
		await h.connect("devnet");
		const publicKey = createECDH("prime256v1").generateKeys("base64", "compressed");
		const started = await h.call("/device/start", "devnet", {
			request: { version: 1, name: "Devnet agent", publicKey },
		});
		expect(started.status).toBe(201);
		const start = await started.json();
		expect(new URL(start.verificationUri).searchParams.get("network")).toBe("devnet");
		expect(new URL(start.verificationUriComplete).searchParams.get("network")).toBe("devnet");
		const input = { userCode: start.userCode, publicKey, policyBase64: "canonical-policy" };
		expect((await h.call("/grants/create-options", undefined, input)).status).toBe(409);
		expect((await h.call("/grants/create-options", "localnet", input)).status).toBe(409);
		const preparedResponse = await h.call("/grants/create-options", "devnet", input);
		expect(preparedResponse.status).toBe(200);
		const prepared = await preparedResponse.json();
		// Model a committed native proof whose original request lost its response.
		// Device polling must recover that exact operation on Devnet.
		await pool.query(
			`UPDATE "vegakey_account_wallet_create" SET "status" = 'pending', "approval" = '{}'::jsonb WHERE "operation_id" = $1`,
			[prepared.operationId],
		);
		await pool.query(
			`UPDATE "vegakey_account_wallet_device" SET "state" = 'approved', "approved_at" = clock_timestamp(), "next_poll_at" = clock_timestamp() - interval '1 second' WHERE "id" = $1`,
			[start.challengeId],
		);
		const credential = { challengeId: start.challengeId, deviceCode: start.deviceCode };
		expect((await h.call("/device/poll", undefined, credential)).status).toBe(409);
		const polled = await h.call("/device/poll", "devnet", credential);
		expect(polled.status).toBe(200);
		expect((await polled.json()).result.wallet.genesisHash).toBe(GENESIS.devnet);
		expect(h.executions).toEqual(["devnet"]);
	});

	it("keeps pending root-nonce actions independent between networks", async () => {
		const h = await fixture();
		await h.connect("localnet");
		await h.connect("devnet");
		const local = await h.sendOptions("localnet");
		await pool.query(
			`UPDATE "vegakey_account_wallet_send" SET "status" = 'pending', "approval" = '{}'::jsonb WHERE "operation_id" = $1`,
			[local.operationId],
		);
		expect(
			(await h.call("/send-options", "localnet", { recipient: "r", amount: "1" })).status,
		).toBe(409);
		const dev = await h.sendOptions("devnet");
		expect(
			(
				await h.call("/send", "devnet", {
					operationId: dev.operationId,
					response: h.assertion(dev.publicKey.challenge),
				})
			).status,
		).toBe(200);
		expect((await (await h.call("/send", "localnet")).json()).operationId).toBe(local.operationId);
		expect(h.reconciliations).toEqual(["localnet"]);
	});

	it("serializes competing first proofs across networks to one global native root", async () => {
		const h = await fixture();
		const other = createNativePasskeyFixture("es256"),
			otherId = randomUUID();
		await pool.query('INSERT INTO "passkey" VALUES ($1,$2,$3,$4,0)', [
			otherId,
			h.accountId,
			other.id,
			Buffer.from(other.credentialPublicKey).toString("base64"),
		]);
		const local = await h.options("localnet");
		const dev = await h.options("devnet", otherId);
		const results = await Promise.all([
			h.call("/connect", "localnet", {
				operationId: local.operationId,
				response: h.assertion(local.publicKey.challenge),
			}),
			h.call("/connect", "devnet", {
				operationId: dev.operationId,
				response: other.authentication(dev.publicKey.challenge),
			}),
		]);
		expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
		expect(
			(
				await pool.query('SELECT * FROM "vegakey_account_wallet" WHERE "account_id" = $1', [
					h.accountId,
				])
			).rows,
		).toHaveLength(1);
	});

	it("rejects unknown, duplicate and disabled selectors before wallet work", async () => {
		const h = await fixture();
		expect((await h.call("", "mainnet-beta")).status).toBe(400);
		expect((await h.call("?network=localnet&network=devnet")).status).toBe(400);
		const handler = createAccountWalletHandler({
			pool,
			passkeys: { rpID: NATIVE_RP, origins: [NATIVE_ORIGIN] },
			getSession: async () => {
				throw new Error("must not read session");
			},
			chain: async () => {
				throw new Error("must not initialize");
			},
		});
		expect((await handler(new Request(`${NATIVE_ORIGIN}/wallet?network=devnet`))).status).toBe(503);
	});
});
