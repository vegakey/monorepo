import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { createAccountWalletHandler } from "../../src/api/auth/account-wallet";
import type {
	AccountWalletChain,
	AccountWalletChainState,
} from "../../src/api/auth/account-wallet-chain";
import { accountPasskeyConfig } from "../../src/api/auth/passkeys";
import { createNativePasskeyFixture, NATIVE_ORIGIN, NATIVE_RP } from "./native-passkey-fixture";

function fixture(transports?: string | null) {
	const native = createNativePasskeyFixture("es256");
	const root = {
		id: "root",
		userId: "account",
		credentialID: native.id,
		publicKey: Buffer.from(native.credentialPublicKey).toString("base64"),
		counter: 0,
		transports,
	};
	const secondary = {
		...root,
		id: "secondary",
		credentialID: "secondary-id",
		transports: "hybrid",
	};
	const current = {
		passkey_id: secondary.id,
		credential_id: secondary.credentialID,
		cose_public_key: secondary.publicKey,
	};
	const state = {
		version: 1,
		algorithm: "es256",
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
		origins: [NATIVE_ORIGIN],
		transactions: [],
	} satisfies AccountWalletChainState;
	const wallet = {
		account_id: "account",
		operation_id: "binding",
		passkey_id: root.id,
		credential_id: root.credentialID,
		cose_public_key: root.publicKey,
		chain_state: state,
		status: "ready",
		receipt: {},
	};
	function result(rows: unknown[] = [], rowCount = rows.length) {
		return { rows, rowCount };
	}
	const keys = [secondary, root];
	const query = vi.fn(async (sql: string, values: unknown[] = []) => {
		if (sql.includes("pg_advisory_")) return result();
		if (sql.includes('FROM "vegakey_account_passkey_session"')) return result([current]);
		if (sql.includes('FROM "session"')) return result([{ checked_at: new Date(), id: "session" }]);
		if (sql.includes('FROM "passkey"'))
			return result(keys.filter((key) => key.userId === values[0] && key.id === values[1]));
		if (sql.includes('FROM "vegakey_account_wallet"')) return result([wallet]);
		if (sql.includes('UPDATE "vegakey_account_wallet"')) return result([], 1);
		throw new Error(`Unexpected query ${sql}`);
	});
	const chain = {
		reconcile: vi.fn(async () => ({ status: "finalized", receipt: {} })),
	} as unknown as AccountWalletChain;
	const handler = createAccountWalletHandler({
		pool: { query, connect: async () => ({ query, release() {} }) } as unknown as Pool,
		passkeys: accountPasskeyConfig(NATIVE_RP, [NATIVE_ORIGIN]),
		chain: async () => chain,
		getSession: async () => ({
			session: { id: "session", userId: "account", expiresAt: new Date(Date.now() + 604_800_000) },
			user: { id: "account", email: null, emailVerified: false, name: "Account" },
		}),
	});
	const read = () =>
		handler(
			new Request(`${NATIVE_ORIGIN}/api/v1/account/wallet?expectedAccountId=account`, {
				headers: { origin: NATIVE_ORIGIN },
			}),
		);
	return { read, root, wallet, query };
}

describe("wallet root credential transport metadata", () => {
	it("returns only the bound root transports when the Current secondary has different transports", async () => {
		const f = fixture(" internal, usb,internal,future-transport, ");
		const response = await f.read();
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.status).toBe("ready");
		expect(body.wallet).toMatchObject({
			passkeyId: f.root.id,
			credentialId: f.root.credentialID,
			credentialTransports: ["internal", "usb"],
		});
		const lookups = f.query.mock.calls.filter(([sql]) => sql.includes('FROM "passkey"'));
		expect(lookups.length).toBeGreaterThan(0);
		for (const [, values] of lookups) expect(values).toEqual(["account", "root"]);
	});

	it("retains all known WebAuthn transport values", async () => {
		const transports = ["ble", "hybrid", "internal", "nfc", "usb"];
		const response = await fixture(transports.join(",")).read();
		expect(response.status).toBe(200);
		expect((await response.json()).wallet.credentialTransports).toEqual(transports);
	});

	it.each([undefined, null, "", " , ", "future-transport", "smart-card"])(
		"omits unavailable or unknown-only transports (%s) without borrowing secondary metadata",
		async (transports) => {
			const response = await fixture(transports).read();
			expect(response.status).toBe(200);
			expect((await response.json()).wallet).not.toHaveProperty("credentialTransports");
		},
	);

	it.each(["id", "credentialID", "publicKey"] as const)(
		"rejects a mismatched root %s before returning metadata",
		async (field) => {
			const f = fixture("internal");
			f.root[field] = "changed";
			const response = await f.read();
			expect(response.status).toBe(field === "id" ? 401 : 503);
			expect((await response.json()).error.code).toBe(
				field === "id" ? "wallet_not_accepted" : "wallet_state_mismatch",
			);
		},
	);
});
