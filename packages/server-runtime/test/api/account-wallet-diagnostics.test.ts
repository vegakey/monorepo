import type { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountWalletError, createAccountWalletHandler } from "../../src/api/auth/account-wallet";
import type { AccountWalletChain } from "../../src/api/auth/account-wallet-chain";
import type { VegakeyAuthSession } from "../../src/api/auth/auth";
import { InvalidAuthSessionExpiryError } from "../../src/api/auth/session";

afterEach(() => vi.restoreAllMocks());

const phases = [
	"session_read",
	"live_session",
	"runtime_initialize",
	"wallet_lock",
	"wallet_read",
	"unbound_live_session",
	"wallet_reconcile",
] as const;
type Phase = (typeof phases)[number];
const privateText =
	"SELECT secret FROM private_table; https://user:password@rpc.invalid/key private-key native-assertion";

function fixture(failAt?: Phase, failure: unknown = new Error(privateText)) {
	const session: VegakeyAuthSession = {
		session: {
			id: "private-session",
			userId: "private-account",
			expiresAt: new Date(Date.now() + 60_000),
		},
		user: {
			id: "private-account",
			email: "private@example.test",
			emailVerified: true,
			name: "Private",
		},
	};
	let liveReads = 0;
	const fail = (phase: Phase) => {
		if (phase === failAt) throw failure;
	};
	const query = vi.fn(async (sql: string) => {
		if (sql.includes('JOIN "user"')) {
			liveReads++;
			fail(
				liveReads === 1
					? "live_session"
					: failAt === "wallet_reconcile"
						? "wallet_reconcile"
						: "unbound_live_session",
			);
			return { rowCount: 1, rows: [{ id: session.session.id, checked_at: new Date() }] };
		}
		if (sql.includes('FROM "vegakey_account_wallet"')) {
			fail("wallet_read");
			// Reconciliation starts with another live-session check before reading the root key.
			return {
				rowCount: failAt === "wallet_reconcile" ? 1 : 0,
				rows: failAt === "wallet_reconcile" ? [{}] : [],
			};
		}
		if (sql.includes("pg_advisory_")) return { rowCount: 1, rows: [] };
		throw new Error("Unexpected diagnostic fixture query");
	});
	const release = vi.fn();
	const handler = createAccountWalletHandler({
		pool: {
			query,
			connect: async () => {
				fail("wallet_lock");
				return { query, release };
			},
		} as unknown as Pool,
		passkeys: { rpID: "example.test", origins: ["https://account.example.test"] },
		getSession: async () => {
			fail("session_read");
			return session;
		},
		chain: async () => {
			fail("runtime_initialize");
			return {} as AccountWalletChain;
		},
	});
	const call = () =>
		handler(
			new Request(
				"https://api.example.test/api/v1/account/wallet?expectedAccountId=private-account",
				{ headers: { origin: "https://account.example.test" } },
			),
		);
	return { call, session, release, query };
}

describe("safe account wallet failure diagnostics", () => {
	it.each(phases)("identifies %s without exposing request or exception material", async (phase) => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const failure = Object.assign(new Error(privateText), {
			code: "https://untrusted.invalid/code",
			cause: { sql: privateText, key: privateText, assertion: privateText },
		});
		const response = await fixture(phase, failure).call();
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({
			error: {
				code: "wallet_unavailable",
				message: "The account wallet is unavailable. Try again.",
			},
		});
		expect(logged.mock.calls).toEqual([
			[
				{
					event: "account_wallet_failure",
					operation: "GET /",
					phase,
					code: "wallet_internal_error",
				},
			],
		]);
	});

	it.each([
		[new InvalidAuthSessionExpiryError(), "wallet_session_expiry_invalid"],
		[new Error(`Wallet deployment binding mismatch ${privateText}`), "wallet_internal_error"],
		[Object.assign(new Error(privateText), { code: "42P01" }), "42P01"],
	] as const)("classifies known failures using safe fixed codes (%#)", async (failure, code) => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const response = await fixture("runtime_initialize", failure).call();
		expect(response.status).toBe(503);
		expect(logged.mock.calls).toEqual([
			[
				{
					event: "account_wallet_failure",
					operation: "GET /",
					phase: "runtime_initialize",
					code,
				},
			],
		]);
	});

	it("reports a retained deployment conflict without changing the wallet or dropping diagnostics", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const h = fixture("wallet_reconcile", new Error("Wallet deployment binding mismatch"));
		const response = await h.call();
		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({
			error: {
				code: "wallet_deployment_binding_mismatch",
				message:
					"This account's wallet was set up on a different deployment and cannot be used here.",
			},
		});
		expect(logged.mock.calls).toEqual([
			[
				{
					event: "account_wallet_failure",
					operation: "GET /",
					phase: "wallet_reconcile",
					code: "wallet_deployment_binding_mismatch",
				},
			],
		]);
		expect(h.query.mock.calls.every(([sql]) => sql.startsWith("SELECT"))).toBe(true);
		expect(h.release).toHaveBeenCalledOnce();
	});

	it("classifies unreadable session expiry without accepting a serialized date", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const h = fixture();
		h.session.session.expiresAt = "2099-01-01T00:00:00Z" as unknown as Date;
		expect((await h.call()).status).toBe(503);
		expect(logged.mock.calls).toEqual([
			[
				{
					event: "account_wallet_failure",
					operation: "GET /",
					phase: "session_read",
					code: "wallet_session_expiry_invalid",
				},
			],
		]);
	});

	it("preserves explicit client errors without logging them", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const response = await fixture(
			"runtime_initialize",
			new AccountWalletError("wallet_not_ready", "Connect your wallet before continuing.", 409),
		).call();
		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({
			error: { code: "wallet_not_ready", message: "Connect your wallet before continuing." },
		});
		expect(logged).not.toHaveBeenCalled();
	});

	it("keeps an unbound read successful without logging", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const h = fixture();
		const response = await h.call();
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ status: "unbound" });
		expect(h.release).toHaveBeenCalledOnce();
		expect(logged).not.toHaveBeenCalled();
	});
});
