import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAccountWalletHandler } from "../../src/api/auth/account-wallet";
import type { AccountWalletChainState } from "../../src/api/auth/account-wallet-chain";
import { ensureAccountWalletSchema } from "../../src/api/auth/account-wallet-store";
import { createNativePasskeyFixture, NATIVE_ORIGIN, NATIVE_RP } from "./native-passkey-fixture";

const database = process.env.TEST_DATABASE_URL?.trim();
const genesis = {
	localnet: "retained-offline-ledger",
	devnet: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
};

describe.skipIf(!database)("saved receiving wallet metadata in PostgreSQL", () => {
	const schema = `wallet_receive_${randomUUID().replaceAll("-", "")}`;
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
				"publicKey" text NOT NULL, "counter" integer NOT NULL, "transports" text)`);
		await ensureAccountWalletSchema(pool);
	});
	afterAll(async () => {
		if (!pool) return;
		await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
		await pool.end();
	});

	async function fixture() {
		const accountId = randomUUID();
		const otherAccountId = randomUUID();
		const sessionId = randomUUID();
		const passkeyId = randomUUID();
		const native = createNativePasskeyFixture("es256");
		await pool.query('INSERT INTO "user" VALUES ($1,NULL,false),($2,NULL,false)', [
			accountId,
			otherAccountId,
		]);
		await pool.query(`INSERT INTO "session" VALUES ($1,$2,now()+interval '1 hour')`, [
			sessionId,
			accountId,
		]);
		await pool.query("INSERT INTO \"passkey\" VALUES ($1,$2,$3,$4,0,'internal')", [
			passkeyId,
			accountId,
			native.id,
			Buffer.from(native.credentialPublicKey).toString("base64"),
		]);
		const session = {
			session: { id: sessionId, userId: accountId, expiresAt: new Date(Date.now() + 60_000) },
			user: { id: accountId, email: null, emailVerified: false, name: "Receive test" },
		};
		const chain = vi.fn(async () => {
			throw new Error("A receiving metadata read must not initialize the chain");
		});
		const send = vi.fn(async () => {
			throw new Error("A receiving metadata read must not initialize the send driver");
		});
		const statements: string[] = [];
		let afterWalletRead: (() => Promise<void>) | undefined;
		let afterKeyRead: (() => Promise<void>) | undefined;
		const handler = createAccountWalletHandler({
			pool: {
				query: pool.query.bind(pool),
				async connect() {
					const client = await pool.connect();
					return {
						async query(sql: string, values?: unknown[]) {
							statements.push(sql);
							const result = await client.query(sql, values);
							if (sql.includes('FROM "vegakey_account_wallet"') && afterWalletRead) {
								const hook = afterWalletRead;
								afterWalletRead = undefined;
								await hook();
							}
							if (sql.includes('FROM "passkey"') && afterKeyRead) {
								const hook = afterKeyRead;
								afterKeyRead = undefined;
								await hook();
							}
							return result;
						},
						release: client.release.bind(client),
					};
				},
			} as unknown as Pool,
			passkeys: { rpID: NATIVE_RP, origins: [NATIVE_ORIGIN] },
			getSession: async () => session,
			chain,
			send,
			forNetwork: () => ({ chain, send }),
		});
		async function save(
			network: keyof typeof genesis,
			status: "ready" | "pending" = "ready",
			patch: Partial<AccountWalletChainState> = {},
		) {
			const operation = randomUUID();
			const state: AccountWalletChainState = {
				version: 1,
				proofTransport: "inline",
				algorithm: "es256",
				programAddress: "saved-program",
				genesisHash: genesis[network],
				rpcUrl: `https://${network}.example.test`,
				domain: "saved-domain",
				payerAddress: "saved-payer",
				walletAddress: `wallet:${operation}`,
				vaultAddress: `vault:${operation}`,
				walletSecretBase64: "must-not-be-returned",
				rawPublicKeyBase64: Buffer.from(native.publicKey).toString("base64"),
				rpId: NATIVE_RP,
				origins: [NATIVE_ORIGIN],
				transactions: [],
				...patch,
			};
			await pool.query(
				`INSERT INTO "vegakey_account_wallet"
					(account_id,operation_id,passkey_id,credential_id,cose_public_key,chain_state,approval,status,receipt)
					VALUES ($1,$2,$3,$4,$5,$6,'{}',$7,$8)`,
				[
					accountId,
					operation,
					passkeyId,
					native.id,
					Buffer.from(native.credentialPublicKey).toString("base64"),
					JSON.stringify(state),
					status,
					status === "ready" ? "{}" : null,
				],
			);
			return state;
		}
		async function call(network?: keyof typeof genesis, expectedAccountId = accountId) {
			const url = new URL(`${NATIVE_ORIGIN}/api/v1/account/wallet/receive`);
			url.searchParams.set("expectedAccountId", expectedAccountId);
			if (network) url.searchParams.set("network", network);
			return handler(new Request(url, { headers: { origin: NATIVE_ORIGIN } }));
		}
		function expectReadOnly() {
			expect(chain).not.toHaveBeenCalled();
			expect(send).not.toHaveBeenCalled();
			for (const sql of statements) expect(sql.trim()).toMatch(/^SELECT\b/);
		}
		return {
			accountId,
			otherAccountId,
			sessionId,
			passkeyId,
			call,
			save,
			expectReadOnly,
			afterWalletRead(hook: () => Promise<void>) {
				afterWalletRead = hook;
			},
			afterKeyRead(hook: () => Promise<void>) {
				afterKeyRead = hook;
			},
		};
	}

	it.each(["ready", "pending"] as const)(
		"returns the saved %s Devnet address without chain initialization or writes",
		async (status) => {
			const f = await fixture();
			const state = await f.save("devnet", status);
			const before = (
				await pool.query('SELECT * FROM "vegakey_account_wallet" WHERE account_id=$1', [
					f.accountId,
				])
			).rows;
			const response = await f.call("devnet");
			expect(response.status).toBe(200);
			expect(response.headers.get("cache-control")).toBe("no-store");
			const body = await response.json();
			expect(body).toMatchObject({
				status,
				wallet: {
					address: state.vaultAddress,
					network: "devnet",
					credentialTransports: ["internal"],
				},
			});
			expect(JSON.stringify(body)).not.toContain("must-not-be-returned");
			expect(
				(
					await pool.query('SELECT * FROM "vegakey_account_wallet" WHERE account_id=$1', [
						f.accountId,
					])
				).rows,
			).toEqual(before);
			f.expectReadOnly();
		},
	);

	it("returns a pending binding whose expired activation requires approval without requesting approval", async () => {
		const f = await fixture();
		const state = await f.save("devnet", "pending", {
			activation: {
				generation: 1,
				ceremonyContextBase64: "retained-context",
				challenge: "saved-challenge",
				expiry: "1",
				nonce: "0",
			},
		});
		const response = await f.call("devnet");
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			status: "pending",
			wallet: { address: state.vaultAddress },
		});
		f.expectReadOnly();
	});

	it("isolates Localnet and Devnet bindings and returns unbound for the missing selection", async () => {
		const f = await fixture();
		const local = await f.save("localnet");
		expect(await (await f.call("devnet")).json()).toEqual({ status: "unbound" });
		const dev = await f.save("devnet", "pending");
		expect((await (await f.call("localnet")).json()).wallet.address).toBe(local.vaultAddress);
		expect((await (await f.call("devnet")).json()).wallet.address).toBe(dev.vaultAddress);
		f.expectReadOnly();
	});

	it("rejects an ambiguous unselected deployment rather than choosing a saved address", async () => {
		const f = await fixture();
		await f.save("localnet");
		await f.save("devnet");
		expect((await f.call()).status).toBe(503);
		f.expectReadOnly();
	});

	it("rejects a different expected identity before returning a binding", async () => {
		const f = await fixture();
		await f.save("devnet");
		expect((await f.call("devnet", f.otherAccountId)).status).toBe(401);
		f.expectReadOnly();
	});

	it.each([false, true])(
		"rechecks identity after the wallet lookup (binding present: %s)",
		async (bound) => {
			const f = await fixture();
			if (bound) await f.save("devnet");
			f.afterWalletRead(async () => {
				await pool.query('UPDATE "session" SET "userId"=$2 WHERE id=$1', [
					f.sessionId,
					f.otherAccountId,
				]);
			});
			expect((await f.call("devnet")).status).toBe(401);
			f.expectReadOnly();
		},
	);

	it.each(["native root", "rpId", "origins"] as const)(
		"rejects a changed retained %s",
		async (field) => {
			const f = await fixture();
			await f.save(
				"devnet",
				"ready",
				field === "native root"
					? { rawPublicKeyBase64: "different-root" }
					: field === "rpId"
						? { rpId: "different.test" }
						: { origins: ["https://different.test"] },
			);
			const response = await f.call("devnet");
			expect(response.status).toBe(503);
			expect((await response.json()).error.code).toBe("wallet_state_mismatch");
			f.expectReadOnly();
		},
	);

	it("rejects root replacement during the read", async () => {
		const f = await fixture();
		await f.save("devnet");
		f.afterKeyRead(async () => {
			await pool.query('UPDATE "passkey" SET "credentialID"=$2 WHERE id=$1', [
				f.passkeyId,
				"changed-root",
			]);
		});
		expect((await f.call("devnet")).status).toBe(401);
		f.expectReadOnly();
	});

	it("rechecks identity after the final root lookup", async () => {
		const f = await fixture();
		await f.save("devnet");
		f.afterKeyRead(async () => {
			f.afterKeyRead(async () => {
				await pool.query('UPDATE "session" SET "userId"=$2 WHERE id=$1', [
					f.sessionId,
					f.otherAccountId,
				]);
			});
		});
		expect((await f.call("devnet")).status).toBe(401);
		f.expectReadOnly();
	});
});
