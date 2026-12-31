import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Keypair, Connection, PublicKey } from "@solana/web3.js";
import { decodePasskeyWalletState } from "@vegakey/sdk/passkey-wallet";
import { accountWalletRuntimeFromEnvironment } from "../../src/api/auth/account-wallet-runtime";
import {
	AccountWalletFreshApprovalRequired,
	type createAccountWalletSend,
} from "../../src/api/auth/account-wallet-send";
import { createAuthPool, createVegakeyAuth } from "../../src/api/auth/auth";
import { createAccountWalletHandler } from "../../src/api/auth/account-wallet";
import type {
	AccountWalletChain,
	AccountWalletChainState,
} from "../../src/api/auth/account-wallet-chain";
import { accountPasskeyConfig } from "../../src/api/auth/passkeys";
import { migrateTestAuthDatabase } from "./auth-database";
import { createNativePasskeyFixture, NATIVE_ORIGIN, NATIVE_RP } from "./native-passkey-fixture";

const database = process.env.TEST_DATABASE_URL?.trim();
const secondOrigin = "https://playground.example.test";
describe.skipIf(!database)("durable account wallet binding", () => {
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
				secret: "wallet-test-secret-with-at-least-thirty-two-bytes",
				trustedOrigins: [NATIVE_ORIGIN],
				passkeyRPID: NATIVE_RP,
				passkeyOrigins: [NATIVE_ORIGIN],
			},
			pool,
		);
		await migrateTestAuthDatabase(pool, auth);
	});
	afterAll(async () => {
		await pool.query('DELETE FROM "user" WHERE "id" = ANY($1::text[])', [accounts]);
		await pool.end();
	});
	async function account(
		withKey = true,
		algorithm: "es256" | "ml-dsa-44" = "ml-dsa-44",
		chainClockOffsetSeconds = 0,
	) {
		const chainTime = () => Math.floor(Date.now() / 1000) + chainClockOffsetSeconds;
		const accountId = randomUUID(),
			sessionId = randomUUID(),
			passkeyId = randomUUID();
		accounts.push(accountId);
		const native = createNativePasskeyFixture(algorithm);
		await pool.query(
			'INSERT INTO "user" ("id","name","email","emailVerified","createdAt","updatedAt") VALUES ($1,\'Wallet test\',NULL,false,now(),now())',
			[accountId],
		);
		await pool.query(
			'INSERT INTO "session" ("id","userId","token","expiresAt","createdAt","updatedAt") VALUES ($1,$2,$3,now() + interval \'1 hour\',now(),now())',
			[sessionId, accountId, randomUUID()],
		);
		if (withKey)
			await pool.query(
				'INSERT INTO "passkey" ("id","userId","name","publicKey","credentialID","counter","deviceType","backedUp","createdAt") VALUES ($1,$2,\'Native wallet\',$3,$4,0,\'multiDevice\',true,now())',
				[
					passkeyId,
					accountId,
					Buffer.from(native.credentialPublicKey).toString("base64"),
					native.id,
				],
			);
		const session = {
			session: { id: sessionId, userId: accountId, expiresAt: new Date(Date.now() + 604_800_000) },
			user: { id: accountId, email: null, emailVerified: false, name: "Wallet test" },
		};
		let prepared = 0,
			broadcasts = 0,
			ready = false;
		let onReconcile: (() => Promise<void>) | undefined;
		const chain: AccountWalletChain = {
			async prepare(input) {
				prepared++;
				const wallet = await Keypair.generate();
				return {
					version: 1,
					proofTransport: "inline",
					programAddress: "program",
					genesisHash: "genesis",
					domain: Buffer.alloc(32, 1).toString("base64"),
					payerAddress: "payer",
					walletAddress: wallet.publicKey.toBase58(),
					vaultAddress: `vault:${wallet.publicKey.toBase58()}`,
					walletSecretBase64: Buffer.from(wallet.secretKey).toString("base64"),
					rpcUrl: "http://127.0.0.1:8899",
					...input,
					origins: [...input.origins],
					transactions: [],
					activation: {
						generation: 1,
						ceremonyContextBase64: input.ceremonyContextBase64!,
						challenge: randomBytes(32).toString("base64url"),
						expiry: String(chainTime() + 300),
						nonce: "0",
					},
				};
			},
			async prepareApproval(state, save, approvalOptions) {
				const next = {
					...structuredClone(state),
					activation: {
						generation: (state.activation?.generation ?? 0) + 1,
						ceremonyContextBase64: approvalOptions!.ceremonyContextBase64!,
						challenge: randomBytes(32).toString("base64url"),
						expiry: String(chainTime() + 300),
						nonce: "0",
					},
				};
				await save(next);
				return next;
			},
			async reconcile(state, save) {
				if (!state.activation?.assertion || BigInt(state.activation.expiry) <= BigInt(chainTime()))
					return { status: "approval_required" };
				if (!state.transactions.length) {
					await save({
						...state,
						transactions: [
							{
								step: "initialize",
								signature: "signed-init",
								wireBase64: "wire",
								lastValidBlockHeight: "1",
								status: "signed",
							},
						],
					});
					broadcasts++;
				}
				await onReconcile?.();
				return ready
					? {
							status: "finalized",
							receipt: {
								walletAddress: state.walletAddress,
								vaultAddress: state.vaultAddress,
								signature: "signed-init",
								slot: "1",
							},
						}
					: { status: "pending" };
			},
			async getBalance() {
				return 123n;
			},
		};
		let activeChain = chain;
		let activeSend: ReturnType<typeof createAccountWalletSend> | undefined;
		const handler = () =>
			createAccountWalletHandler({
				pool,
				passkeys,
				getSession: async ({ headers }) => (headers.get("cookie") === sessionId ? session : null),
				chain: async () => activeChain,
				send: async () => {
					if (!activeSend) throw new Error("No send driver");
					return activeSend;
				},
			});
		async function call(path: string, body?: unknown, origin = NATIVE_ORIGIN, cookie = sessionId) {
			return handler()(
				new Request(
					`${NATIVE_ORIGIN}/api/auth/wallet${path}${body ? "" : `?expectedAccountId=${accountId}`}`,
					{
						headers: { origin, cookie, "content-type": "application/json" },
						method: body ? "POST" : "GET",
						...(body
							? { body: JSON.stringify({ expectedAccountId: accountId, ...(body as object) }) }
							: {}),
					},
				),
			);
		}
		async function options() {
			const response = await call("/connect-options", { passkeyId });
			expect(response.status).toBe(200);
			return (await response.json()) as { operationId: string; publicKey: { challenge: string } };
		}
		return {
			accountId,
			sessionId,
			passkeyId,
			native,
			options,
			call,
			useSend: (nextSend: ReturnType<typeof createAccountWalletSend>) => {
				activeSend = nextSend;
			},
			useDrivers: (
				nextChain: AccountWalletChain,
				nextSend: ReturnType<typeof createAccountWalletSend>,
			) => {
				activeChain = nextChain;
				activeSend = nextSend;
			},
			prepared: () => prepared,
			broadcasts: () => broadcasts,
			advanceChainClock: (seconds: number) => {
				chainClockOffsetSeconds += seconds;
			},
			setReady: () => {
				ready = true;
			},
			onReconcile: (callback: () => Promise<void>) => {
				onReconcile = callback;
			},
		};
	}
	async function sendingAccount(algorithm: "es256" | "ml-dsa-44" = "ml-dsa-44") {
		const h = await account(true, algorithm);
		h.setReady();
		const connected = await h.options();
		expect(
			(
				await h.call("/connect", {
					operationId: connected.operationId,
					response: h.native.authentication(connected.publicKey.challenge),
				})
			).status,
		).toBe(200);
		let broadcasts = 0,
			executions = 0,
			reads = 0;
		let onExecute: (() => Promise<void>) | undefined;
		let failedRead = false;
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
			async executeSend(_state, intent, _response, save) {
				executions++;
				await onExecute?.();
				await save({
					...intent,
					journal: [
						{
							step: "execute",
							transaction: {
								signature: "exact-send",
								wireBase64: "wire",
								lastValidBlockHeight: "1",
							},
						},
					],
				});
				broadcasts++;
				return { status: "confirmed", signature: "exact-send" };
			},
			async reconcileSend() {
				reads++;
				if (failedRead) throw new AccountWalletFreshApprovalRequired();
				return { status: "confirmed", signature: "exact-send" };
			},
		};
		h.useSend(driver);
		async function options() {
			const response = await h.call("/send-options", {
				recipient: "recipient",
				amount: "0.000000001",
			});
			expect(response.status).toBe(200);
			return (await response.json()) as { operationId: string; publicKey: { challenge: string } };
		}
		return {
			...h,
			sendOptions: options,
			sent: () => broadcasts,
			executions: () => executions,
			reads: () => reads,
			failRead: () => {
				failedRead = true;
			},
			onExecute: (callback: () => Promise<void>) => {
				onExecute = callback;
			},
		};
	}
	it("returns a terminal failed send from read-only recovery and permits a fresh approval", async () => {
		const h = await sendingAccount();
		const prepared = await h.sendOptions();
		await pool.query(
			`UPDATE "vegakey_account_wallet_send" SET "status" = 'pending', "approval" = '{}'::jsonb, "consumed_at" = now() WHERE "operation_id" = $1`,
			[prepared.operationId],
		);
		h.failRead();
		const response = await h.call("/send");
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			status: "failed",
			operationId: prepared.operationId,
			code: "wallet_fresh_approval_required",
		});
		expect(h.executions()).toBe(0);
		expect(h.sent()).toBe(0);
		expect((await h.call("/send-options", { recipient: "other", amount: "1" })).status).toBe(200);
	});
	it("recovers a finalized send after a receipt write failure without another execution", async () => {
		const h = await sendingAccount();
		const prepared = await h.sendOptions();
		await pool.query(
			`CREATE OR REPLACE FUNCTION wallet_send_receipt_failure_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.account_id = '${h.accountId}' AND NEW.status = 'confirmed' THEN RAISE EXCEPTION 'test receipt failure'; END IF; RETURN NEW; END $$`,
		);
		await pool.query(
			'CREATE TRIGGER wallet_send_receipt_failure_test BEFORE UPDATE ON "vegakey_account_wallet_send" FOR EACH ROW EXECUTE FUNCTION wallet_send_receipt_failure_test()',
		);
		try {
			expect(
				(
					await h.call("/send", {
						operationId: prepared.operationId,
						response: h.native.authentication(prepared.publicKey.challenge, { counter: 2 }),
					})
				).status,
			).toBe(503);
			expect(h.sent()).toBe(1);
			expect((await h.call("/send-options", { recipient: "other", amount: "1" })).status).toBe(409);
		} finally {
			await pool.query(
				'DROP TRIGGER wallet_send_receipt_failure_test ON "vegakey_account_wallet_send"',
			);
			await pool.query("DROP FUNCTION wallet_send_receipt_failure_test()");
		}
		const recovered = await (await h.call("/send")).json();
		expect(recovered).toEqual({
			status: "confirmed",
			signature: "exact-send",
			operationId: prepared.operationId,
		});
		expect(h.reads()).toBe(1);
		expect(h.executions()).toBe(1);
		expect(h.sent()).toBe(1);
	});
	it("rejects changed-origin send approval and consumes it without spending", async () => {
		const h = await sendingAccount();
		const prepared = await h.sendOptions();
		const body = {
			operationId: prepared.operationId,
			response: h.native.authentication(prepared.publicKey.challenge, { counter: 2 }),
		};
		expect((await h.call("/send", body, secondOrigin)).status).toBe(401);
		expect((await h.call("/send", body)).status).toBe(401);
		expect(h.sent()).toBe(0);
	});
	it("never broadcasts a send when its journal update saves no row", async () => {
		const h = await sendingAccount();
		const prepared = await h.sendOptions();
		await pool.query(
			`CREATE OR REPLACE FUNCTION wallet_send_ignore_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.account_id = '${h.accountId}' AND NEW.intent <> OLD.intent THEN RETURN NULL; END IF; RETURN NEW; END $$`,
		);
		await pool.query(
			'CREATE TRIGGER wallet_send_ignore_test BEFORE UPDATE ON "vegakey_account_wallet_send" FOR EACH ROW EXECUTE FUNCTION wallet_send_ignore_test()',
		);
		try {
			expect(
				(
					await h.call("/send", {
						operationId: prepared.operationId,
						response: h.native.authentication(prepared.publicKey.challenge, { counter: 2 }),
					})
				).status,
			).toBe(401);
			expect(h.sent()).toBe(0);
			const row = (
				await pool.query(
					'SELECT "status","intent" FROM "vegakey_account_wallet_send" WHERE "operation_id" = $1',
					[prepared.operationId],
				)
			).rows[0];
			expect(row.status).toBe("pending");
			expect(row.intent.journal).toEqual([]);
		} finally {
			await pool.query('DROP TRIGGER wallet_send_ignore_test ON "vegakey_account_wallet_send"');
			await pool.query("DROP FUNCTION wallet_send_ignore_test()");
		}
	});
	it("retains approved pending send when its live session is revoked before broadcast", async () => {
		const h = await sendingAccount();
		const prepared = await h.sendOptions();
		h.onExecute(async () => {
			await pool.query('DELETE FROM "session" WHERE "id" = $1', [h.sessionId]);
		});
		expect(
			(
				await h.call("/send", {
					operationId: prepared.operationId,
					response: h.native.authentication(prepared.publicKey.challenge, { counter: 2 }),
				})
			).status,
		).toBe(401);
		expect(h.sent()).toBe(0);
		expect(
			(
				await pool.query(
					'SELECT "status" FROM "vegakey_account_wallet_send" WHERE "operation_id" = $1',
					[prepared.operationId],
				)
			).rows[0].status,
		).toBe("pending");
		expect((await h.call("/send-options", { recipient: "other", amount: "1" })).status).toBe(401);
	});
	it.each(["es256", "ml-dsa-44"] as const)(
		"binds the same enrolled %s credential and verifies a fresh transfer approval",
		async (algorithm) => {
			const h = await sendingAccount(algorithm);
			const bound = await (await h.call("")).json();
			expect(bound.wallet.algorithm).toBe(algorithm);
			expect(bound.wallet.publicKey).toBe(Buffer.from(h.native.publicKey).toString("base64"));
			const prepared = await h.sendOptions();
			const response = await h.call("/send", {
				operationId: prepared.operationId,
				response: h.native.authentication(prepared.publicKey.challenge, { counter: 2 }),
			});
			expect(response.status).toBe(200);
			expect((await response.json()).status).toBe("confirmed");
			expect(h.sent()).toBe(1);
		},
	);
	it.skipIf(!process.env.TEST_ACCOUNT_WALLET_LOCALNET).each(["es256", "ml-dsa-44"] as const)(
		"binds the native %s root and confirms one real root-approved SOL send on current Surfpool",
		async (algorithm) => {
			const h = await account(true, algorithm);
			const runtime = accountWalletRuntimeFromEnvironment({}, true);
			h.useDrivers(await runtime.chain(), await runtime.send());
			const option = await h.options();
			let result = await (
				await h.call("/connect", {
					operationId: option.operationId,
					response: h.native.authentication(option.publicKey.challenge),
				})
			).json();
			for (let attempt = 0; result.status === "pending" && attempt < 1800; attempt++) {
				await new Promise((resolve) => setTimeout(resolve, 100));
				result = await (await h.call("")).json();
			}

			expect(result.error).toBeUndefined();
			expect(result.status).toBe("ready");
			expect(result.wallet.algorithm).toBe(algorithm);
			const originalAddress = result.wallet.address;
			const recovered = await (await h.call("", undefined, secondOrigin)).json();
			expect(recovered.wallet.address).toBe(originalAddress);
			const rpc = new Connection("http://127.0.0.1:8899", "finalized");
			const walletState = await rpc.getAccountInfo(
				new PublicKey(result.wallet.walletAddress),
				"finalized",
			);
			expect(walletState).not.toBeNull();
			const activated = decodePasskeyWalletState(walletState!.data);
			expect(activated.activated).toBe(true);
			expect(activated.nonce).toBe(1n);
			const retained = (
				await pool.query(
					'SELECT "chain_state", "receipt" FROM "vegakey_account_wallet" WHERE "account_id" = $1',
					[h.accountId],
				)
			).rows[0];
			expect(
				retained.chain_state.transactions.some(
					(tx: { step: string; status: string; signature: string }) =>
						tx.step.endsWith(":activate") &&
						tx.status === "finalized" &&
						tx.signature === retained.receipt.signature,
				),
			).toBe(true);
			await expect
				.poll(() => rpc.getBalance(new PublicKey(originalAddress), "finalized"), {
					timeout: 30_000,
				})
				.toBe(1_000_000_000n);
			const recipient = (await Keypair.generate()).publicKey;
			const optionsResponse = await h.call(
				"/send-options",
				{ recipient: recipient.toBase58(), amount: "0.001" },
				secondOrigin,
			);
			const prepared = await optionsResponse.json();
			expect(prepared.error).toBeUndefined();
			const native = h.native.authentication(prepared.publicKey.challenge, {
				counter: 2,
				origin: secondOrigin,
			});
			let send = await (
				await h.call("/send", { operationId: prepared.operationId, response: native }, secondOrigin)
			).json();
			for (let attempt = 0; send.status === "pending" && attempt < 1800; attempt++) {
				await new Promise((resolve) => setTimeout(resolve, 100));
				send = await (
					await h.call("/send/reconcile", { operationId: prepared.operationId }, secondOrigin)
				).json();
			}
			expect(send.error).toBeUndefined();
			expect(send.status).toBe("confirmed");
			expect(await rpc.getBalance(recipient, "finalized")).toBe(1_000_000n);
			const retried = await (
				await h.call("/send", { operationId: prepared.operationId, response: native }, secondOrigin)
			).json();
			expect(retried.signature).toBe(send.signature);
			expect(await rpc.getBalance(recipient, "finalized")).toBe(1_000_000n);
			expect((await (await h.call("/balance")).json()).lamports).toBe("999000000");
			expect(
				decodePasskeyWalletState(
					(await rpc.getAccountInfo(new PublicKey(result.wallet.walletAddress), "finalized"))!.data,
				).nonce,
			).toBe(2n);
		},
		240_000,
	);
	it.skipIf(!process.env.TEST_ACCOUNT_WALLET_LOCALNET)(
		"renews an existing expired ES256 wallet after lost initialization finality on current Surfpool",
		async () => {
			const h = await account(true, "es256");
			const runtime = accountWalletRuntimeFromEnvironment({}, true);
			const chain = await runtime.chain();
			const send = await runtime.send();
			h.useDrivers(
				{
					...chain,
					reconcile: (state, save) =>
						chain.reconcile(state, async (next) => {
							if (
								next.transactions.some(
									(tx) => tx.step === "initialize" && tx.status === "finalized",
								)
							)
								throw new Error("Test lost initialization finality commit");
							await save(next);
						}),
				},
				send,
			);
			const initial = await h.options();
			const oldProof = {
				operationId: initial.operationId,
				response: h.native.authentication(initial.publicKey.challenge),
			};
			// A bounded invocation may stop before reaching the injected persistence failure.
			for (let attempt = 0; attempt < 1800; attempt++) {
				const response = await h.call("/connect", oldProof);
				if (response.status === 503) break;
				expect(response.status).toBe(200);
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
			const retained = (
				await pool.query(
					'SELECT "chain_state", "status", "receipt" FROM "vegakey_account_wallet" WHERE "account_id" = $1',
					[h.accountId],
				)
			).rows[0];
			expect(retained.status).toBe("pending");
			expect(retained.receipt).toBeNull();
			expect(retained.chain_state.transactions.at(-1)).toMatchObject({
				step: "initialize",
				status: "signed",
			});
			const original = retained.chain_state as AccountWalletChainState;
			const rpc = new Connection("http://127.0.0.1:8899", "finalized");
			expect(
				(await rpc.getSignatureStatuses([original.transactions.at(-1)!.signature])).value[0]
					?.confirmationStatus,
			).toBe("finalized");
			expect(
				decodePasskeyWalletState(
					(await rpc.getAccountInfo(new PublicKey(original.walletAddress), "finalized"))!.data,
				).activated,
			).toBe(false);
			await pool.query(
				`UPDATE "vegakey_account_wallet" SET "chain_state" = jsonb_set("chain_state", '{activation,expiry}', '"1"') WHERE "account_id" = $1`,
				[h.accountId],
			);
			h.useDrivers(chain, send);
			const expired = await (await h.call("", undefined, secondOrigin)).json();
			expect(expired.status).toBe("approval_required");
			expect(expired.wallet.walletAddress).toBe(original.walletAddress);
			expect(expired.wallet.passkeyId).toBe(h.passkeyId);
			expect((await h.call("/balance")).status).toBe(409);
			expect((await (await h.call("/connect", oldProof)).json()).status).toBe("approval_required");
			const renewal = await (await h.call("/connect-options", {}, secondOrigin)).json();
			expect(renewal.publicKey.allowCredentials).toEqual([{ id: h.native.id, type: "public-key" }]);
			expect(renewal.publicKey.challenge).not.toBe(initial.publicKey.challenge);
			const proof = {
				operationId: renewal.operationId,
				response: h.native.authentication(renewal.publicKey.challenge, {
					counter: 2,
					origin: secondOrigin,
				}),
			};
			let result = await (await h.call("/connect", proof, secondOrigin)).json();
			for (let attempt = 0; result.status === "pending" && attempt < 1800; attempt++) {
				await new Promise((resolve) => setTimeout(resolve, 100));
				result = await (await h.call("", undefined, secondOrigin)).json();
			}
			expect(result.error).toBeUndefined();
			expect(result.status).toBe("ready");
			expect(result.wallet).toEqual(expired.wallet);
			expect((await (await h.call("/connect", proof, secondOrigin)).json()).status).toBe("ready");
			const final = (
				await pool.query(
					'SELECT "chain_state" FROM "vegakey_account_wallet" WHERE "account_id" = $1',
					[h.accountId],
				)
			).rows[0].chain_state as AccountWalletChainState;
			expect(final.activation!.generation).toBe(2);
			expect(final.rawPublicKeyBase64).toBe(original.rawPublicKeyBase64);
			expect(final.transactions.filter((tx) => tx.step === "initialize")).toHaveLength(1);
			expect(final.transactions.find((tx) => tx.step === "initialize")!.status).toBe("finalized");
			expect(final.transactions.some((tx) => tx.step === "activation:1:activate")).toBe(false);
		},
		240_000,
	);
	it("retains approved binding and journal across API instances and another configured host", async () => {
		const h = await account();
		const option = await h.options();
		const body = {
			operationId: option.operationId,
			response: h.native.authentication(option.publicKey.challenge),
		};
		const first = await (await h.call("/connect", body)).json();
		expect(first.status).toBe("pending");
		expect(JSON.stringify(first)).not.toMatch(/Secret|wireBase64|approval|sessionId/);
		h.setReady();
		const recovered = await (await h.call("", undefined, secondOrigin)).json();
		expect(recovered.status).toBe("ready");
		expect(recovered.wallet.address).toBe(first.wallet.address);
		expect(h.broadcasts()).toBe(1);
		expect((await (await h.call("/balance")).json()).lamports).toBe("123");
		expect((await (await h.call("/connect", body)).json()).wallet.address).toBe(
			first.wallet.address,
		);
	});
	it("consumes changed-origin and changed-session ceremonies without provisioning", async () => {
		const h = await account();
		const option = await h.options();
		const body = {
			operationId: option.operationId,
			response: h.native.authentication(option.publicKey.challenge),
		};
		expect((await h.call("/connect", body, secondOrigin)).status).toBe(401);
		expect((await h.call("/connect", body)).status).toBe(401);
		expect(h.broadcasts()).toBe(0);
	});
	it("requires native proof, expected account and an enrolled passkey", async () => {
		const h = await account();
		const option = await h.options();
		expect(
			(
				await h.call("/connect", {
					operationId: option.operationId,
					response: h.native.authentication(option.publicKey.challenge, { flags: 1 }),
				})
			).status,
		).toBe(401);
		expect(
			(
				await h.call("/connect-options", {
					passkeyId: h.passkeyId,
					expectedAccountId: "another-account",
				})
			).status,
		).toBe(401);
		const empty = await account(false);
		expect((await (await empty.call("/connect-options", {})).json()).error.code).toBe(
			"passkey_required",
		);
		expect(h.broadcasts()).toBe(0);
	});
	it("serializes parallel successful proofs to one immutable account binding", async () => {
		const h = await account();
		const option = await h.options();
		const body = {
			operationId: option.operationId,
			response: h.native.authentication(option.publicKey.challenge),
		};
		const results = await Promise.all([h.call("/connect", body), h.call("/connect", body)]);
		expect(results.every((response) => response.ok)).toBe(true);
		expect(h.broadcasts()).toBe(1);
		expect(
			(
				await pool.query('SELECT * FROM "vegakey_account_wallet" WHERE "account_id" = $1', [
					h.accountId,
				])
			).rows,
		).toHaveLength(1);
	});
	it("does not let an unapproved candidate claim the account root or replace an approved root", async () => {
		const h = await account(true, "es256");
		await h.options();
		const other = createNativePasskeyFixture("ml-dsa-44");
		const otherId = randomUUID();
		await pool.query(
			'INSERT INTO "passkey" ("id","userId","name","publicKey","credentialID","counter","deviceType","backedUp","createdAt") VALUES ($1,$2,\'Second enrolled key\',$3,$4,0,\'multiDevice\',true,now())',
			[otherId, h.accountId, Buffer.from(other.credentialPublicKey).toString("base64"), other.id],
		);
		const prepared = await (await h.call("/connect-options", { passkeyId: otherId })).json();
		expect(prepared.publicKey.allowCredentials).toEqual([{ id: other.id, type: "public-key" }]);
		const connected = await (
			await h.call("/connect", {
				operationId: prepared.operationId,
				response: other.authentication(prepared.publicKey.challenge),
			})
		).json();
		expect(connected.wallet.passkeyId).toBe(otherId);
		expect(connected.wallet.algorithm).toBe("ml-dsa-44");
		const attemptedReplacement = await h.call("/connect-options", { passkeyId: h.passkeyId });
		expect(attemptedReplacement.status).toBe(409);
		expect((await attemptedReplacement.json()).error.code).toBe("wallet_root_mismatch");
		expect(h.broadcasts()).toBe(1);
	});
	it.each([-17 * 60, 17 * 60])(
		"connects with a chain clock offset of %i seconds",
		async (offset) => {
			const h = await account(true, "es256", offset);
			const started = Date.now();
			const option = await h.options();
			const ceremony = (
				await pool.query(
					'SELECT "expires_at", "chain_state" FROM "vegakey_account_wallet_ceremony" WHERE "id" = $1',
					[option.operationId],
				)
			).rows[0];
			expect(ceremony.expires_at.getTime()).toBeGreaterThanOrEqual(started + 300_000);
			expect(ceremony.expires_at.getTime()).toBeLessThanOrEqual(Date.now() + 300_000);
			if (offset < 0)
				expect(Number(ceremony.chain_state.activation.expiry) * 1000).toBeLessThan(started);
			h.setReady();
			const connected = await h.call("/connect", {
				operationId: option.operationId,
				response: h.native.authentication(option.publicKey.challenge),
			});
			expect(connected.status).toBe(200);
			expect((await connected.json()).status).toBe("ready");
			expect(h.broadcasts()).toBe(1);
		},
	);
	it("rejects an expired server ceremony while its chain approval is still valid", async () => {
		const h = await account(true, "es256", -17 * 60);
		const option = await h.options();
		await pool.query(
			'UPDATE "vegakey_account_wallet_ceremony" SET "expires_at" = now() - interval \'1 second\' WHERE "id" = $1',
			[option.operationId],
		);
		const connected = await h.call("/connect", {
			operationId: option.operationId,
			response: h.native.authentication(option.publicKey.challenge),
		});
		expect(connected.status).toBe(401);
		expect(h.broadcasts()).toBe(0);
	});
	it("requires renewed chain approval when chain time expires before the server ceremony", async () => {
		const h = await account(true, "es256", -17 * 60);
		const option = await h.options();
		h.advanceChainClock(301);
		const connected = await h.call("/connect", {
			operationId: option.operationId,
			response: h.native.authentication(option.publicKey.challenge),
		});
		expect(connected.status).toBe(200);
		const expired = await connected.json();
		expect(expired.status).toBe("approval_required");
		expect(h.broadcasts()).toBe(0);
		const renewal = await h.options();
		h.setReady();
		const resumed = await h.call("/connect", {
			operationId: renewal.operationId,
			response: h.native.authentication(renewal.publicKey.challenge, { counter: 2 }),
		});
		expect(resumed.status).toBe(200);
		expect((await resumed.json()).wallet.walletAddress).toBe(expired.wallet.walletAddress);
		expect(h.broadcasts()).toBe(1);
	});
	it("renews expired activation on the same wallet and rejects an earlier same-second assertion", async () => {
		const h = await account();
		const initial = await h.options();
		const oldAssertion = h.native.authentication(initial.publicKey.challenge);
		const first = await (
			await h.call("/connect", { operationId: initial.operationId, response: oldAssertion })
		).json();
		await pool.query(
			`UPDATE "vegakey_account_wallet" SET "chain_state" = jsonb_set("chain_state", '{activation,expiry}', '"1"') WHERE "account_id" = $1`,
			[h.accountId],
		);
		const expired = await (await h.call("")).json();
		expect(expired.status).toBe("approval_required");
		expect(expired.wallet.walletAddress).toBe(first.wallet.walletAddress);
		const renewal = await h.options();
		expect(renewal.publicKey.challenge).not.toBe(initial.publicKey.challenge);
		const otherCeremony = await h.options();
		expect(otherCeremony.publicKey.challenge).not.toBe(renewal.publicKey.challenge);
		const stale = await h.call("/connect", {
			operationId: renewal.operationId,
			response: h.native.authentication(renewal.publicKey.challenge, { counter: 2 }),
		});
		expect(stale.status).toBe(401);
		const replay = await h.call("/connect", {
			operationId: otherCeremony.operationId,
			response: oldAssertion,
		});
		expect(replay.status).toBe(401);
		const final = await h.options();
		h.setReady();
		const resumed = await (
			await h.call("/connect", {
				operationId: final.operationId,
				response: h.native.authentication(final.publicKey.challenge, { counter: 2 }),
			})
		).json();
		expect(resumed.status).toBe("ready");
		expect(resumed.wallet.walletAddress).toBe(first.wallet.walletAddress);
		expect(h.prepared()).toBe(1);
		const row = (
			await pool.query(
				'SELECT "chain_state" FROM "vegakey_account_wallet" WHERE "account_id" = $1',
				[h.accountId],
			)
		).rows[0];
		expect(row.chain_state.activation.ceremonyContextBase64).toHaveLength(44);
		expect(row.chain_state.activation.assertion).toBeDefined();
	});
	it("rejects a changed enrolled algorithm before claiming the wallet root", async () => {
		const h = await account(true, "es256");
		const prepared = await h.options();
		const replacement = createNativePasskeyFixture("ml-dsa-44");
		await pool.query('UPDATE "passkey" SET "publicKey" = $2 WHERE "id" = $1', [
			h.passkeyId,
			Buffer.from(replacement.credentialPublicKey).toString("base64"),
		]);
		const rejected = await h.call("/connect", {
			operationId: prepared.operationId,
			response: h.native.authentication(prepared.publicKey.challenge),
		});
		expect(rejected.status).toBe(401);
		expect(h.broadcasts()).toBe(0);
		expect(
			(
				await pool.query('SELECT 1 FROM "vegakey_account_wallet" WHERE "account_id" = $1', [
					h.accountId,
				])
			).rowCount,
		).toBe(0);
	});
	it("never broadcasts when a journal update affects no durable wallet row", async () => {
		const h = await account();
		const option = await h.options();
		await pool.query(
			`CREATE OR REPLACE FUNCTION wallet_journal_ignore_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.account_id = '${h.accountId}' THEN RETURN NULL; END IF; RETURN NEW; END $$`,
		);
		await pool.query(
			'CREATE TRIGGER wallet_journal_ignore_test BEFORE UPDATE ON "vegakey_account_wallet" FOR EACH ROW EXECUTE FUNCTION wallet_journal_ignore_test()',
		);
		try {
			expect(
				(
					await h.call("/connect", {
						operationId: option.operationId,
						response: h.native.authentication(option.publicKey.challenge),
					})
				).status,
			).toBe(401);
			expect(h.broadcasts()).toBe(0);
			const row = (
				await pool.query(
					'SELECT "chain_state" FROM "vegakey_account_wallet" WHERE "account_id" = $1',
					[h.accountId],
				)
			).rows[0];
			expect(row.chain_state.transactions).toHaveLength(0);
		} finally {
			await pool.query('DROP TRIGGER wallet_journal_ignore_test ON "vegakey_account_wallet"');
			await pool.query("DROP FUNCTION wallet_journal_ignore_test()");
		}
		h.setReady();
		expect((await (await h.call("")).json()).status).toBe("ready");
		expect(h.broadcasts()).toBe(1);
	});
	it("keeps a durable pending binding when the session expires during external work", async () => {
		const h = await account();
		const option = await h.options();
		h.onReconcile(async () => {
			await pool.query('DELETE FROM "session" WHERE "id" = $1', [h.sessionId]);
		});
		h.setReady();
		expect(
			(
				await h.call("/connect", {
					operationId: option.operationId,
					response: h.native.authentication(option.publicKey.challenge),
				})
			).status,
		).toBe(401);
		const row = (
			await pool.query<{ status: string; chain_state: AccountWalletChainState }>(
				'SELECT * FROM "vegakey_account_wallet" WHERE "account_id" = $1',
				[h.accountId],
			)
		).rows[0]!;
		expect(row.status).toBe("pending");
		expect(row.chain_state.transactions).toHaveLength(1);
	});
	it.each([
		[
			Object.assign(new Error("sensitive database statement, key or connection URL"), {
				code: "42P01",
			}),
			"42P01",
		],
		[
			new TypeError("Unsupported or duplicate client JSON property"),
			"wallet_assertion_profile_unsupported",
		],
	] as const)(
		"logs safe failure %s without database messages or native proof material",
		async (failure, code) => {
			const h = await account(true, "es256");
			const option = await h.options();
			h.onReconcile(async () => {
				throw failure;
			});
			const logged = vi.spyOn(console, "error").mockImplementation(() => {});
			try {
				const response = await h.call("/connect", {
					operationId: option.operationId,
					response: h.native.authentication(option.publicKey.challenge),
				});
				expect(response.status).toBe(503);
				expect(logged).toHaveBeenCalledWith({
					event: "account_wallet_failure",
					operation: "POST /connect",
					phase: "operation",
					code,
				});
				expect(JSON.stringify(logged.mock.calls)).not.toMatch(
					/sensitive|signature|challenge|credential/,
				);
			} finally {
				logged.mockRestore();
			}
		},
	);
});
