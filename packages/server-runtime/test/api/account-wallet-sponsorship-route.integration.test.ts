import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAccountWalletHandler } from "../../src/api/auth/account-wallet";
import type {
	AccountWalletChain,
	AccountWalletChainState,
} from "../../src/api/auth/account-wallet-chain";
import type { AccountWalletSponsorshipHooks } from "../../src/api/auth/account-wallet-sponsorship";
import { createAccountWalletSponsorshipBudget } from "../../src/api/auth/account-wallet-sponsorship-budget";
import { ensureAccountWalletSchema } from "../../src/api/auth/account-wallet-store";
import { createNativePasskeyFixture, NATIVE_ORIGIN, NATIVE_RP } from "./native-passkey-fixture";

const database = process.env.TEST_DATABASE_URL?.trim();
// Independent of the implementation constant: a truncated Devnet hash must fail.
const fullDevnetGenesis = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const localGenesis = "isolated-sponsorship-local-ledger";
const payerResult = { signer_address: "devnet-payer", payment_address: "devnet-payer" };
const digest = (value: number) => value.toString(16).padStart(64, "0");

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

describe.skipIf(!database)(
	"account wallet sponsorship route and durable budget in isolated PostgreSQL",
	() => {
		const schema = `wallet_sponsorship_${randomUUID().replaceAll("-", "")}`;
		let pool: Pool;
		beforeAll(async () => {
			// search_path excludes public and auth, including for schema migrations.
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
			try {
				await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
			} finally {
				await pool.end();
			}
		});

		async function fixture() {
			const accountId = randomUUID(),
				sessionId = randomUUID(),
				passkeyId = randomUUID();
			const native = createNativePasskeyFixture("es256");
			const cose = Buffer.from(native.credentialPublicKey).toString("base64");
			await pool.query('INSERT INTO "user" VALUES ($1,NULL,false)', [accountId]);
			await pool.query(
				"INSERT INTO \"session\" VALUES ($1,$2,clock_timestamp()+interval '1 hour')",
				[sessionId, accountId],
			);
			await pool.query('INSERT INTO "passkey" VALUES ($1,$2,$3,$4,0)', [
				passkeyId,
				accountId,
				native.id,
				cose,
			]);
			const session = {
				session: { id: sessionId, userId: accountId, expiresAt: new Date(Date.now() + 3_600_000) },
				user: { id: accountId, email: null, emailVerified: false, name: "Sponsorship test" },
			};
			const state: AccountWalletChainState = {
				version: 1,
				proofTransport: "inline",
				algorithm: "es256",
				programAddress: "test-program",
				genesisHash: fullDevnetGenesis,
				rpcUrl: "https://devnet.example.test",
				domain: "test-domain",
				payerAddress: "devnet-payer",
				walletAddress: randomUUID(),
				vaultAddress: randomUUID(),
				walletSecretBase64: "unused-fixture",
				rawPublicKeyBase64: Buffer.from(native.publicKey).toString("base64"),
				rpId: NATIVE_RP,
				origins: [NATIVE_ORIGIN],
				transactions: [],
			};
			async function insertWallet(
				genesisHash = fullDevnetGenesis,
				root: { passkeyId: string; credentialId: string; cose: string } = {
					passkeyId,
					credentialId: native.id,
					cose,
				},
			) {
				await pool.query(
					`INSERT INTO "vegakey_account_wallet"
				("account_id","genesis_hash","operation_id","passkey_id","credential_id","cose_public_key","chain_state","approval","status","receipt")
				VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,'{}'::jsonb,'ready','{}'::jsonb)`,
					[
						accountId,
						genesisHash,
						randomUUID(),
						root.passkeyId,
						root.credentialId,
						root.cose,
						JSON.stringify({ ...state, genesisHash }),
					],
				);
			}
			await insertWallet();
			const invocations: AccountWalletChainState[] = [];
			const sessionHeaders: Headers[] = [];
			let selectedGenesis = fullDevnetGenesis;
			let work: (hooks: AccountWalletSponsorshipHooks) => Promise<Record<string, unknown>> = async (
				hooks,
			) => {
				await hooks.recheck();
				return payerResult;
			};
			const chain: AccountWalletChain = {
				getDeployment: () => ({ genesisHash: selectedGenesis }),
				async prepare() {
					throw new Error("Sponsorship must not initialize a wallet");
				},
				async prepareApproval() {
					throw new Error("Sponsorship must not prepare approval");
				},
				async reconcile() {
					throw new Error("Sponsorship must not activate a wallet");
				},
				async getBalance() {
					throw new Error("Sponsorship must not read balances");
				},
				async sponsorGrant(retained, _input, hooks) {
					invocations.push(retained);
					return work(hooks);
				},
			};
			function makeHandler() {
				return createAccountWalletHandler({
					pool,
					passkeys: { rpID: NATIVE_RP, origins: [NATIVE_ORIGIN] },
					// A cookie locates the mock session; persistent identity is checked in PG.
					getSession: async ({ headers }) => {
						sessionHeaders.push(headers);
						return headers.get("cookie") === `test-session=${sessionId}` ? session : null;
					},
					chain: async () => chain,
					forNetwork: (network) => ({
						chain: async () =>
							network === "devnet"
								? chain
								: { ...chain, getDeployment: () => ({ genesisHash: localGenesis }) },
					}),
				});
			}
			let handler = makeHandler();
			async function call(
				options: {
					network?: string | null;
					origin?: string | null;
					cookie?: string | null;
					body?: Record<string, unknown>;
					raw?: string;
				} = {},
			) {
				const url = new URL(`${NATIVE_ORIGIN}/api/v1/account/wallet/sponsorship`);
				if (options.network !== null) url.searchParams.set("network", options.network ?? "devnet");
				const headers = new Headers({
					"content-type": "application/json",
					authorization: "Bearer ignored-api-token",
				});
				if (options.origin !== null) headers.set("origin", options.origin ?? NATIVE_ORIGIN);
				if (options.cookie !== null)
					headers.set("cookie", options.cookie ?? `test-session=${sessionId}`);
				return handler(
					new Request(url, {
						method: "POST",
						headers,
						body:
							options.raw ??
							JSON.stringify({
								jsonrpc: "2.0",
								id: "request-1",
								method: "getPayerSigner",
								params: [],
								expectedAccountId: accountId,
								walletAddress: state.walletAddress,
								...options.body,
							}),
					}),
				);
			}
			async function updateState(patch: Partial<AccountWalletChainState>) {
				await pool.query(
					'UPDATE "vegakey_account_wallet" SET "chain_state" = "chain_state" || $2::jsonb WHERE "account_id" = $1 AND "genesis_hash" = $3',
					[accountId, JSON.stringify(patch), fullDevnetGenesis],
				);
			}
			return {
				accountId,
				sessionId,
				passkeyId,
				native,
				cose,
				session,
				state,
				call,
				insertWallet,
				updateState,
				invocations,
				sessionHeaders,
				sponsor: (next: typeof work) => {
					work = next;
				},
				deployment: (genesisHash: string) => {
					selectedGenesis = genesisHash;
				},
				restart: () => {
					handler = makeHandler();
				},
			};
		}

		it("returns the JSON-RPC payer result for the exact ready Devnet root using the cookie session", async () => {
			const h = await fixture();
			await h.insertWallet(localGenesis);
			const response = await h.call();
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({
				jsonrpc: "2.0",
				id: "request-1",
				result: payerResult,
			});
			expect(h.invocations).toHaveLength(1);
			expect(h.invocations[0]).toEqual(h.state);
			expect(h.sessionHeaders[0]!.get("authorization")).toBeNull();
			expect(h.sessionHeaders[0]!.get("cookie")).toBe(`test-session=${h.sessionId}`);
		});

		it.each([
			["missing network", { network: null }, 409],
			["localnet", { network: "localnet" }, 409],
			["unknown network", { network: "mainnet" }, 400],
			["missing origin", { origin: null }, 403],
			["foreign origin", { origin: "https://attacker.example.test" }, 403],
			["missing cookie", { cookie: null }, 401],
			["foreign cookie", { cookie: "test-session=other-account" }, 401],
			["missing account selector", { body: { expectedAccountId: undefined } }, 401],
			["different account selector", { body: { expectedAccountId: "other-account" } }, 401],
			["missing wallet selector", { body: { walletAddress: undefined } }, 409],
			["different wallet selector", { body: { walletAddress: "other-wallet" } }, 409],
		] as const)("rejects %s before invoking sponsorship", async (_label, options, status) => {
			const h = await fixture();
			expect((await h.call(options)).status).toBe(status);
			expect(h.invocations).toHaveLength(0);
			// The same retained root remains usable after the invalid request.
			expect((await h.call()).status).toBe(200);
		});

		it("rejects a deployment whose Devnet genesis was truncated", async () => {
			const h = await fixture();
			h.deployment(fullDevnetGenesis.slice(0, -1));
			expect((await h.call()).status).toBe(503);
			expect(h.invocations).toHaveLength(0);
			h.deployment(fullDevnetGenesis);
			expect((await h.call()).status).toBe(200);
		});

		it("requires a retained ready row and never reconciles a pending wallet", async () => {
			const h = await fixture();
			await pool.query(
				'UPDATE "vegakey_account_wallet" SET "status" = \'pending\', "receipt" = NULL WHERE "account_id" = $1',
				[h.accountId],
			);
			expect((await h.call()).status).toBe(409);
			expect(h.invocations).toHaveLength(0);
			await pool.query('DELETE FROM "vegakey_account_wallet" WHERE "account_id" = $1', [
				h.accountId,
			]);
			expect((await h.call()).status).toBe(409);
			await h.insertWallet();
			expect((await h.call()).status).toBe(200);
		});

		it.each(["credential", "native root", "rpId", "origins", "deleted passkey"] as const)(
			"rejects a retained %s mismatch before using the payer",
			async (change) => {
				const h = await fixture();
				if (change === "credential")
					await pool.query(
						'UPDATE "passkey" SET "credentialID" = \'replacement\' WHERE "id" = $1',
						[h.passkeyId],
					);
				if (change === "native root")
					await h.updateState({ rawPublicKeyBase64: Buffer.alloc(33, 1).toString("base64") });
				if (change === "rpId") await h.updateState({ rpId: "other.example.test" });
				if (change === "origins") await h.updateState({ origins: ["https://other.example.test"] });
				if (change === "deleted passkey")
					await pool.query('DELETE FROM "passkey" WHERE "id" = $1', [h.passkeyId]);
				expect((await h.call()).status).toBe(401);
				expect(h.invocations).toHaveLength(0);
			},
		);

		it("rejects a conflicting global root even when the Devnet row matches", async () => {
			const h = await fixture();
			await h.insertWallet(localGenesis, {
				passkeyId: "conflicting-passkey",
				credentialId: h.native.id,
				cose: h.cose,
			});
			const rejected = await h.call();
			expect(rejected.status).toBe(409);
			expect((await rejected.json()).error.code).toBe("wallet_root_mismatch");
			expect(h.invocations).toHaveLength(0);
			await pool.query(
				'DELETE FROM "vegakey_account_wallet" WHERE "account_id" = $1 AND "genesis_hash" = $2',
				[h.accountId, localGenesis],
			);
			expect((await h.call()).status).toBe(200);
		});

		it.each([
			"revoked session",
			"expired session",
			"changed session account",
			"changed wallet",
			"changed operation",
			"pending wallet",
			"changed root",
			"global root conflict",
		] as const)("withholds an asynchronous result after %s", async (change) => {
			const h = await fixture();
			const entered = deferred(),
				resume = deferred();
			h.sponsor(async () => {
				entered.resolve();
				await resume.promise;
				// Deliberately omit hook recheck: the route itself must check after return.
				return payerResult;
			});
			const pending = h.call();
			await entered.promise;
			try {
				if (change === "revoked session")
					await pool.query('DELETE FROM "session" WHERE "id" = $1', [h.sessionId]);
				if (change === "expired session")
					await pool.query(
						'UPDATE "session" SET "expiresAt" = clock_timestamp() - interval \'1 second\' WHERE "id" = $1',
						[h.sessionId],
					);
				if (change === "changed session account")
					await pool.query('UPDATE "session" SET "userId" = \'another-account\' WHERE "id" = $1', [
						h.sessionId,
					]);
				if (change === "changed wallet")
					await h.updateState({ walletAddress: "replacement-wallet" });
				if (change === "changed operation")
					await pool.query(
						'UPDATE "vegakey_account_wallet" SET "operation_id" = $2 WHERE "account_id" = $1',
						[h.accountId, randomUUID()],
					);
				if (change === "pending wallet")
					await pool.query(
						'UPDATE "vegakey_account_wallet" SET "status" = \'pending\', "receipt" = NULL WHERE "account_id" = $1',
						[h.accountId],
					);
				if (change === "changed root")
					await pool.query(
						'UPDATE "passkey" SET "credentialID" = \'replacement\' WHERE "id" = $1',
						[h.passkeyId],
					);
				if (change === "global root conflict")
					await h.insertWallet(localGenesis, {
						passkeyId: "conflict",
						credentialId: h.native.id,
						cose: h.cose,
					});
			} finally {
				resume.resolve();
			}
			const response = await pending;
			expect(response.status).toBe(change === "global root conflict" ? 409 : 401);
			expect(await response.json()).not.toHaveProperty("result");
			expect(h.invocations).toHaveLength(1);
		});

		it("exposes a live recheck hook before the fake payer releases its result", async () => {
			const h = await fixture();
			let released = false;
			h.sponsor(async (hooks) => {
				await pool.query('DELETE FROM "session" WHERE "id" = $1', [h.sessionId]);
				await hooks.recheck();
				released = true;
				return payerResult;
			});
			expect((await h.call()).status).toBe(401);
			expect(released).toBe(false);
		});

		it("rejects oversized envelopes before sponsorship and accepts a normal request afterward", async () => {
			const h = await fixture();
			const response = await h.call({ raw: JSON.stringify({ padding: "x".repeat(8192) }) });
			expect(response.status).toBe(413);
			expect(h.invocations).toHaveLength(0);
			expect((await h.call()).status).toBe(200);
		});

		it("allows exactly 16 requests per minute across concurrent requests and handler restarts", async () => {
			const h = await fixture();
			const responses = await Promise.all(Array.from({ length: 17 }, () => h.call()));
			expect(responses.filter((response) => response.status === 200)).toHaveLength(16);
			expect(responses.filter((response) => response.status === 429)).toHaveLength(1);
			expect(h.invocations).toHaveLength(16);
			h.restart();
			expect((await h.call()).status).toBe(429);
			// Advance the durable deadline using PG, without sleeping or mocking time.
			await pool.query(
				'UPDATE "vegakey_account_wallet_device_limit" SET "reset_at" = clock_timestamp() - interval \'1 second\' WHERE "bucket" LIKE \'%:requests\'',
			);
			expect((await h.call()).status).toBe(200);
			const independent = await fixture();
			expect((await independent.call()).status).toBe(200);
		});

		it("deduplicates identical wire digests and rolls back the marker when the 210m rent allowance overflows", async () => {
			const h = await fixture();
			let charge = { digest: digest(1), lamports: 100_000_000 };
			let releases = 0;
			h.sponsor(async (hooks) => {
				await hooks.charge(charge);
				await hooks.recheck();
				releases++;
				return { signer_pubkey: "devnet-payer", signed_transaction: "fake-signed-wire" };
			});
			const sign = () =>
				h.call({ body: { method: "signTransaction", params: { transaction: "fake-wire" } } });
			expect((await sign()).status).toBe(200);
			h.restart();
			expect((await sign()).status).toBe(200); // retry must not consume rent twice
			charge = { digest: digest(2), lamports: 100_000_000 };
			expect((await sign()).status).toBe(200);
			charge = { digest: digest(3), lamports: 10_000_000 };
			expect((await sign()).status).toBe(200); // exact limit is allowed
			charge = { digest: digest(4), lamports: 1 };
			const overflow = await sign();
			expect(overflow.status).toBe(429);
			expect(releases).toBe(4);
			const rows = await pool.query<{ bucket: string; count: number }>(
				'SELECT "bucket", "count" FROM "vegakey_account_wallet_device_limit" WHERE "bucket" NOT LIKE \'%:requests\'',
			);
			expect(rows.rows.filter((row) => row.bucket.includes(":rent:"))).toEqual([
				expect.objectContaining({ count: 210_000_000 }),
			]);
			expect(rows.rows.filter((row) => row.bucket.includes(":wire:"))).toHaveLength(3);
			expect(rows.rows.some((row) => row.bucket.endsWith(`:${digest(4)}`))).toBe(false);
			// The rejected digest must still charge on retry. A leaked marker would
			// incorrectly allow this second overflow through without reserving rent.
			expect((await sign()).status).toBe(429);
			expect(releases).toBe(4);
			charge = { digest: digest(1), lamports: 100_000_000 };
			expect((await sign()).status).toBe(200);
		});

		it("keeps durable rent and request namespaces independent for each account and genesis", async () => {
			const client = await pool.connect();
			try {
				const account = randomUUID();
				const first = createAccountWalletSponsorshipBudget(client, account, fullDevnetGenesis);
				await first.charge({ digest: digest(99), lamports: 210_000_000 });
				await expect(first.charge({ digest: digest(100), lamports: 1 })).rejects.toMatchObject({
					status: 429,
				});
				const otherNetwork = createAccountWalletSponsorshipBudget(client, account, localGenesis);
				const otherAccount = createAccountWalletSponsorshipBudget(
					client,
					randomUUID(),
					fullDevnetGenesis,
				);
				await expect(
					otherNetwork.charge({ digest: digest(100), lamports: 210_000_000 }),
				).resolves.toBeUndefined();
				await expect(
					otherAccount.charge({ digest: digest(100), lamports: 210_000_000 }),
				).resolves.toBeUndefined();
				for (let index = 0; index < 16; index++) await first.request();
				await expect(first.request()).rejects.toMatchObject({ status: 429 });
				await expect(otherNetwork.request()).resolves.toBeUndefined();
				await expect(otherAccount.request()).resolves.toBeUndefined();
			} finally {
				client.release();
			}
		});
	},
);
