import { PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";
import type { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAccountWalletHandler } from "../../src/api/auth/account-wallet";
import type { VegakeyAuthSession } from "../../src/api/auth/auth";
import type {
	AccountWalletChain,
	AccountWalletChainState,
} from "../../src/api/auth/account-wallet-chain";
import {
	AccountWalletPermissionLimitError,
	type AccountWalletPermissionSnapshot,
} from "../../src/api/auth/account-wallet-permissions";
import { accountPasskeyConfig } from "../../src/api/auth/passkeys";
import { createNativePasskeyFixture, NATIVE_ORIGIN, NATIVE_RP } from "./native-passkey-fixture";

const checkedAt = new Date("2026-12-04T12:00:00Z");
const snapshot: AccountWalletPermissionSnapshot = {
	observedSlot: "9007199254740993",
	chainTime: "1796385600",
	grants: [
		{
			signerAddress: "signer",
			policyAddress: "policy",
			controlAddress: "control",
			algorithm: PasskeyWalletAlgorithm.Es256,
			signerStatus: "active",
			grantStatus: "active",
			status: "active",
			grantId: "18446744073709551615",
			sequence: "2",
			enrollmentEpoch: "3",
			controlEpoch: "3",
			walletNonce: "4",
			remainingTransactions: null,
			remainingInstructions: "5",
			remainingNative: "9007199254740993",
			remainingTokens: ["7", "0", "0", "0", "0", "0", "0", "0"],
			policyBase64: "cG9saWN5",
			policyHash: "ab".repeat(32),
		},
	],
};

const forbidden = () =>
	vi.fn(async () => {
		throw new Error("Read-only grants must not mutate wallets");
	});

function fixture(status: "ready" | "pending" | "unbound" = "ready") {
	const native = createNativePasskeyFixture("es256");
	const key = {
		id: "passkey",
		userId: "account",
		credentialID: native.id,
		publicKey: Buffer.from(native.credentialPublicKey).toString("base64"),
		counter: 0,
	};
	const state: AccountWalletChainState = {
		version: 1,
		algorithm: native.algorithm,
		programAddress: "program",
		genesisHash: "local-genesis",
		rpcUrl: "http://127.0.0.1:8899",
		domain: "domain",
		payerAddress: "payer",
		walletAddress: "wallet",
		vaultAddress: "vault",
		walletSecretBase64: "private-wallet-key",
		localnetFundingSecretBase64: "private-funding-key",
		rawPublicKeyBase64: Buffer.from(native.publicKey).toString("base64"),
		rpId: NATIVE_RP,
		origins: [NATIVE_ORIGIN],
		transactions: [],
	};
	const row = {
		account_id: "account",
		operation_id: "operation",
		passkey_id: key.id,
		credential_id: key.credentialID,
		cose_public_key: key.publicKey,
		chain_state: state,
		status,
		receipt: null,
	};
	let live = true;
	const enrollments: {
		public_key: string;
		signer_address: string;
		policy_address: string;
		policy_base64: string;
		policy_hash: string;
		grant_id: string;
	}[] = [];
	const query = vi.fn(async (sql: string, values?: unknown[]) => {
		if (sql.includes('FROM "session"')) {
			expect(sql).toContain("clock_timestamp()");
			expect(values).toEqual(["session", "account"]);
			return {
				rows: live ? [{ id: "session", checked_at: checkedAt }] : [],
				rowCount: live ? 1 : 0,
			};
		}
		if (sql.includes('FROM "vegakey_account_wallet"')) {
			expect(values).toEqual(["account"]);
			return { rows: status === "unbound" ? [] : [row], rowCount: status === "unbound" ? 0 : 1 };
		}
		if (sql.includes('FROM "passkey"')) {
			expect(values).toEqual(["account", "passkey"]);
			return { rows: [key], rowCount: 1 };
		}
		if (sql.includes('FROM "vegakey_account_wallet_create"')) {
			expect(sql).toContain('"account_id" = $1');
			expect(sql).toContain("\"status\" = 'confirmed'");
			expect(sql).toContain('"approval" IS NOT NULL');
			expect(sql).toContain('"signature" IS NOT NULL');
			expect(sql).toContain("\"intent\"->>'action' = 'create'");
			expect(sql).not.toContain("SELECT *");
			expect(values).toEqual(["account", ["signer"], state.genesisHash]);
			return { rows: enrollments, rowCount: enrollments.length };
		}
		throw new Error(`Unexpected database operation: ${sql}`);
	});

	const prepare = forbidden(),
		prepareApproval = forbidden(),
		reconcile = forbidden();
	const fundLocalnet = forbidden(),
		getBalance = forbidden(),
		send = forbidden(),
		connect = forbidden();
	const getGrants = vi.fn(async (_state: AccountWalletChainState) => structuredClone(snapshot));
	const driver: AccountWalletChain = {
		prepare,
		prepareApproval,
		reconcile,
		fundLocalnet,
		getBalance,
		getGrants,
	};
	const chain = vi.fn(async () => driver);
	const getSession = vi.fn(
		async (_input: { headers: Headers }): Promise<VegakeyAuthSession | null> => ({
			session: { id: "session", userId: "account", expiresAt: new Date(Date.now() + 604_800_000) },
			user: { id: "account", email: null, emailVerified: false, name: "Account" },
		}),
	);
	const handler = createAccountWalletHandler({
		pool: { query, connect } as unknown as Pool,
		passkeys: accountPasskeyConfig(NATIVE_RP, [NATIVE_ORIGIN]),
		getSession,
		chain,
		send,
	});
	function request(
		expected: string | null = "account",
		headers: HeadersInit = { origin: NATIVE_ORIGIN },
		displayMetadata: string[] = [],
		path = "grants",
	) {
		const url = new URL(`${NATIVE_ORIGIN}/api/v1/account/wallet/${path}`);
		if (expected !== null) url.searchParams.set("expectedAccountId", expected);
		for (const value of displayMetadata) url.searchParams.append("displayMetadata", value);
		return handler(new Request(url, { headers }));
	}
	function assertReadOnly() {
		for (const callback of [
			prepare,
			prepareApproval,
			reconcile,
			fundLocalnet,
			getBalance,
			send,
			connect,
		])
			expect(callback).not.toHaveBeenCalled();
	}
	return {
		request,
		query,
		chain,
		driver,
		getGrants,
		getSession,
		state,
		key,
		enrollments,
		assertReadOnly,
		revoke: () => {
			live = false;
		},
	};
}

afterEach(() => vi.restoreAllMocks());

describe("GET /api/v1/account/wallet/grants", () => {
	it("returns the exact available wire snapshot without wallet side effects", async () => {
		const f = fixture();
		const response = await f.request();
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.json()).toEqual({
			accountId: "account",
			checkedAt: checkedAt.getTime(),
			state: "available",
			capabilities: { permissionVersion: 0, policyEnrollment: false },
			wallet: {
				walletAddress: "wallet",
				vaultAddress: "vault",
				programAddress: "program",
				genesisHash: "local-genesis",
				network: "localnet",
			},
			...snapshot,
		});
		expect(f.chain).toHaveBeenCalledTimes(1);
		expect(f.getGrants).toHaveBeenCalledExactlyOnceWith(f.state);
		expect(f.query).toHaveBeenCalledTimes(5);
		f.assertReadOnly();
	});

	it.each(["none", "full"] as const)(
		"forwards explicit %s display metadata mode",
		async (displayMetadata) => {
			const f = fixture();
			const response = await f.request("account", { origin: NATIVE_ORIGIN }, [displayMetadata]);
			expect(response.status).toBe(200);
			expect(f.getGrants).toHaveBeenCalledExactlyOnceWith(f.state, { displayMetadata });
			f.assertReadOnly();
		},
	);

	it.each([[""], ["false"], ["NONE"], ["none", "none"], ["full", "none"]])(
		"rejects invalid display metadata query %j before reading grants",
		async (...displayMetadata) => {
			const f = fixture();
			const response = await f.request("account", { origin: NATIVE_ORIGIN }, displayMetadata);
			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({ error: { code: "invalid_display_metadata" } });
			expect(f.getGrants).not.toHaveBeenCalled();
			f.assertReadOnly();
		},
	);

	it.each(["unbound", "pending"] as const)(
		"returns %s without constructing a chain driver",
		async (state) => {
			const f = fixture(state);
			const response = await f.request();
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({
				accountId: "account",
				checkedAt: checkedAt.getTime(),
				state,
			});
			expect(f.chain).not.toHaveBeenCalled();
			expect(f.getGrants).not.toHaveBeenCalled();
			f.assertReadOnly();
		},
	);

	it.each([null, "other-account"])(
		"rejects missing or wrong expected identity (%s)",
		async (expected) => {
			const f = fixture();
			const response = await f.request(expected);
			expect(response.status).toBe(401);
			expect(await response.json()).toMatchObject({ error: { code: "wallet_not_accepted" } });
			expect(f.query).not.toHaveBeenCalled();
			expect(f.chain).not.toHaveBeenCalled();
			f.assertReadOnly();
		},
	);

	it.each([{}, { origin: "https://evil.example.test" }])(
		"rejects absent or untrusted Origin",
		async (headers) => {
			const f = fixture();
			const response = await f.request("account", headers);
			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({ error: { code: "origin_not_allowed" } });
			expect(f.getSession).not.toHaveBeenCalled();
			expect(f.chain).not.toHaveBeenCalled();
			f.assertReadOnly();
		},
	);

	it("accepts a trusted GET Referer when Origin is absent", async () => {
		const f = fixture("unbound");
		expect((await f.request("account", { referer: `${NATIVE_ORIGIN}/account` })).status).toBe(200);
		f.assertReadOnly();
	});

	it("strips bearer authorization before cookie session lookup", async () => {
		const f = fixture();
		const response = await f.request("account", {
			origin: NATIVE_ORIGIN,
			authorization: "Bearer ignored",
			cookie: "session=cookie",
		});
		expect(response.status).toBe(200);
		const headers = f.getSession.mock.calls[0]![0].headers;
		expect(headers.has("authorization")).toBe(false);
		expect(headers.get("cookie")).toBe("session=cookie");
		f.assertReadOnly();
	});

	it("does not authenticate a bearer-only request", async () => {
		const f = fixture();
		f.getSession.mockImplementationOnce(async ({ headers }) => {
			expect(headers.has("authorization")).toBe(false);
			return null;
		});
		const response = await f.request("account", {
			origin: NATIVE_ORIGIN,
			authorization: "Bearer ignored",
		});
		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({ error: { code: "wallet_not_accepted" } });
		expect(f.query).not.toHaveBeenCalled();
		expect(f.chain).not.toHaveBeenCalled();
		f.assertReadOnly();
	});

	it.each(["root", "credential", "rpId", "origins"] as const)(
		"rejects a ready binding with a changed %s",
		async (binding) => {
			const f = fixture();
			if (binding === "root") f.state.rawPublicKeyBase64 = Buffer.alloc(33, 1).toString("base64");
			if (binding === "credential") f.key.credentialID = "different-credential";
			if (binding === "rpId") f.state.rpId = "other.example.test";
			if (binding === "origins") f.state.origins = ["https://other.example.test"];
			const response = await f.request();
			expect(response.status).toBe(503);
			expect(await response.json()).toMatchObject({ error: { code: "wallet_unavailable" } });
			expect(f.chain).not.toHaveBeenCalled();
			f.assertReadOnly();
		},
	);

	it("rejects a session revoked while the bounded grants read is in flight", async () => {
		const f = fixture();
		let complete!: (value: AccountWalletPermissionSnapshot) => void;
		let started!: () => void;
		const reading = new Promise<void>((resolve) => {
			started = resolve;
		});
		f.getGrants.mockImplementationOnce(() => {
			started();
			return new Promise((resolve) => {
				complete = resolve;
			});
		});
		const response = f.request();
		await reading;
		f.revoke();
		complete(structuredClone(snapshot));
		const result = await response;
		expect(result.status).toBe(401);
		expect(await result.json()).toMatchObject({ error: { code: "wallet_not_accepted" } });
		expect(f.getGrants).toHaveBeenCalledTimes(1);
		f.assertReadOnly();
	});

	it("rejects a grants read that finishes at the exact identity deadline", async () => {
		const f = fixture();
		const deadline = Date.now() + 60_000;
		const clock = vi.spyOn(Date, "now").mockReturnValue(deadline - 1);
		f.getSession.mockResolvedValue({
			session: { id: "session", userId: "account", expiresAt: new Date(deadline) },
			user: { id: "account", email: null, emailVerified: false, name: "Account" },
		});
		const query = f.query.getMockImplementation()!;
		f.query.mockImplementation(async (sql, values) => {
			if (sql.includes('FROM "session"')) {
				expect(sql).toContain('s."expiresAt" > clock_timestamp()');
				if (Date.now() >= deadline) return { rows: [], rowCount: 0 };
			}
			return query(sql, values);
		});
		let complete!: (value: AccountWalletPermissionSnapshot) => void;
		let started!: () => void;
		const reading = new Promise<void>((resolve) => {
			started = resolve;
		});
		f.getGrants.mockImplementationOnce(() => {
			started();
			return new Promise((resolve) => {
				complete = resolve;
			});
		});
		const response = f.request();
		await reading;
		clock.mockReturnValue(deadline);
		complete(structuredClone(snapshot));
		const result = await response;
		expect(result.status).toBe(401);
		expect(await result.json()).toMatchObject({ error: { code: "wallet_not_accepted" } });
		expect(f.query.mock.calls.filter(([sql]) => sql.includes('FROM "session"'))).toHaveLength(2);
		f.assertReadOnly();
	});

	it.each(["chain", "getGrants"] as const)(
		"returns unavailable for missing %s configuration",
		async (missing) => {
			const f = fixture();
			vi.spyOn(console, "error").mockImplementation(() => {});
			if (missing === "chain")
				f.chain.mockRejectedValueOnce(new Error("VEGAKEY_ACCOUNT_WALLET_RPC_URL is required"));
			else delete f.driver.getGrants;
			const response = await f.request();
			expect(response.status).toBe(503);
			const body = await response.json();
			expect(body).toMatchObject({
				error: {
					code: missing === "chain" ? "wallet_configuration_missing" : "wallet_unavailable",
				},
			});
			expect(body).not.toHaveProperty("grants");
			expect(f.getGrants).not.toHaveBeenCalled();
			f.assertReadOnly();
		},
	);

	it("returns an explicit policy limit failure without a partial grants list", async () => {
		const f = fixture();
		f.getGrants.mockRejectedValueOnce(new AccountWalletPermissionLimitError());
		const response = await f.request();
		expect(response.status).toBe(503);
		expect(response.headers.get("cache-control")).toBe("no-store");
		const body = await response.json();
		expect(body).toMatchObject({ error: { code: "wallet_grants_limit_exceeded" } });
		expect(body).not.toHaveProperty("grants");
		expect(body).not.toHaveProperty("state");
		expect(f.getGrants).toHaveBeenCalledExactlyOnceWith(f.state);
		f.assertReadOnly();
	});
});

describe("GET /api/v1/account/wallet/agents", () => {
	function enrolled(f: ReturnType<typeof fixture>) {
		const grant = snapshot.grants[0]!;
		const row = {
			public_key: f.state.rawPublicKeyBase64,
			signer_address: grant.signerAddress,
			policy_address: grant.policyAddress,
			policy_base64: grant.policyBase64,
			policy_hash: grant.policyHash,
			grant_id: grant.grantId,
		};
		f.enrollments.push(row);
		return row;
	}
	const read = (
		f: ReturnType<typeof fixture>,
		expected: string | null = "account",
		headers: HeadersInit = { origin: NATIVE_ORIGIN },
	) => f.request(expected, headers, [], "agents");
	it("joins confirmed agent enrollment to current authority and returns only public fields", async () => {
		const f = fixture();
		const enrollment = enrolled(f);
		const response = await read(f);
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.json()).toMatchObject({
			accountId: "account",
			state: "available",
			...snapshot,
			agents: [
				{
					name: null,
					publicKey: enrollment.public_key,
					signerAddress: "signer",
					policyAddress: "policy",
				},
			],
		});
		f.assertReadOnly();
	});
	it("does not infer an agent from a generic ES256 grant", async () => {
		const f = fixture();
		expect(await (await read(f)).json()).toMatchObject({
			state: "available",
			grants: [],
			agents: [],
		});
		f.assertReadOnly();
	});
	it.each([
		"signer_address",
		"policy_address",
		"policy_base64",
		"policy_hash",
		"grant_id",
	] as const)("excludes enrollment whose %s differs from current authority", async (field) => {
		const f = fixture();
		enrolled(f)[field] = "different";
		expect(await (await read(f)).json()).toMatchObject({ grants: [], agents: [] });
		f.assertReadOnly();
	});
	it("preserves fresh revoked status instead of treating enrollment as active authority", async () => {
		const f = fixture();
		enrolled(f);
		f.getGrants.mockResolvedValueOnce({
			...snapshot,
			grants: [{ ...snapshot.grants[0]!, status: "revoked", signerStatus: "revoked" }],
		});
		expect(await (await read(f)).json()).toMatchObject({
			grants: [{ status: "revoked" }],
			agents: [{ name: null }],
		});
		f.assertReadOnly();
	});
	it.each(["pending", "unbound"] as const)(
		"keeps %s distinct from an empty list",
		async (state) => {
			const f = fixture(state);
			expect(await (await read(f)).json()).toEqual({
				accountId: "account",
				checkedAt: checkedAt.getTime(),
				state,
			});
			expect(f.chain).not.toHaveBeenCalled();
			f.assertReadOnly();
		},
	);
	it.each([null, "other-account"])(
		"rejects account selector %s before any data read",
		async (expected) => {
			const f = fixture();
			expect((await read(f, expected)).status).toBe(401);
			expect(f.query).not.toHaveBeenCalled();
			f.assertReadOnly();
		},
	);
	it("rejects an untrusted Origin before session lookup", async () => {
		const f = fixture();
		expect((await read(f, "account", { origin: "https://evil.test" })).status).toBe(403);
		expect(f.getSession).not.toHaveBeenCalled();
	});
	it("rejects a session revoked during the journal read", async () => {
		const f = fixture();
		enrolled(f);
		const query = f.query.getMockImplementation()!;
		f.query.mockImplementation(async (sql, values) => {
			const result = await query(sql, values);
			if (sql.includes('FROM "vegakey_account_wallet_create"')) f.revoke();
			return result;
		});
		expect((await read(f)).status).toBe(401);
		f.assertReadOnly();
	});
	it("fails conflicting retained identities instead of returning partial data", async () => {
		const f = fixture();
		const row = enrolled(f);
		f.enrollments.push({ ...row, public_key: "conflicting" });
		expect((await read(f)).status).toBe(503);
		f.assertReadOnly();
	});
});
