import type { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAccountWalletHandler } from "../../src/api/auth/account-wallet";
import type { DeviceRow } from "../../src/api/auth/account-wallet-device";
import type {
	AccountWalletChain,
	AccountWalletChainState,
} from "../../src/api/auth/account-wallet-chain";
import {
	type AccountWalletSendIntent,
	type createAccountWalletSend,
} from "../../src/api/auth/account-wallet-send";
import { accountPasskeyConfig } from "../../src/api/auth/passkeys";
import { createNativePasskeyFixture, NATIVE_ORIGIN, NATIVE_RP } from "./native-passkey-fixture";

function result(value: unknown[] = [], rowCount = value.length) {
	return { rows: value, rowCount };
}

function fixture(algorithm: "es256" | "ml-dsa-44" = "es256", origins = [NATIVE_ORIGIN]) {
	const native = createNativePasskeyFixture(algorithm);
	const key = {
		id: "root",
		credentialID: native.id,
		publicKey: Buffer.from(native.credentialPublicKey).toString("base64"),
		counter: 0,
	};
	const state = {
		version: 1,
		algorithm,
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
		origins: [...origins],
		transactions: [],
	} satisfies AccountWalletChainState;
	const wallet = {
		account_id: "account",
		genesis_hash: state.genesisHash,
		operation_id: "binding",
		passkey_id: key.id,
		credential_id: key.credentialID,
		cose_public_key: key.publicKey,
		chain_state: state,
		status: "ready",
		receipt: {},
	};
	const target = {
		publicKey: "agent-key",
		signerAddress: "signer",
		policyAddress: "policy",
		policyBase64: "canonical-policy",
		policyHash: "ab".repeat(32),
	};
	const challenge = Buffer.alloc(32, 9).toString("base64url");
	const intent = {
		version: 1,
		binding: "binding",
		recipient: "",
		lamports: "0",
		nonce: "4",
		expiry: "2000",
		challenge,
		origin: NATIVE_ORIGIN,
		journal: [],
		action: "create",
		create: {
			...target,
			publicKey: "agent-key",
			controlAddress: "control",
			recordSecretBase64: "server-only-record-secret",
			recordRentLamports: "99",
		},
	} as AccountWalletSendIntent;
	type Row = {
		operation_id: string;
		account_id: string;
		genesis_hash: string;
		session_id: string;
		origin: string;
		intent: AccountWalletSendIntent;
		approval: unknown;
		status: string;
		expires_at: Date;
		consumed_at: Date | null;
		signature: string | null;
	};
	const rows = {
		send: new Map<string, Row>(),
		revoke: new Map<string, Row>(),
		create: new Map<string, Row>(),
	};
	let live = true;
	let sessionId = "session";
	let transaction = false;
	let failApproval = false;
	const devices = new Map<string, DeviceRow>();
	const query = vi.fn(async (sql: string, values: unknown[] = []) => {
		if (sql === "BEGIN") {
			transaction = true;
			return result();
		}
		if (sql === "COMMIT" || sql === "ROLLBACK") {
			transaction = false;
			return result();
		}
		if (sql.includes("pg_advisory_")) return result();
		if (sql.includes('"vegakey_account_wallet_device_limit"')) return result([{ count: 1 }]);
		if (sql.includes('"vegakey_account_wallet_device"')) {
			const device = [...devices.values()].find((row) =>
				sql.includes('WHERE "user_code"')
					? row.user_code === values[0]
					: sql.includes('WHERE "operation_id"')
						? row.operation_id === values[0]
						: row.id === values[0],
			);
			if (sql.startsWith("SELECT"))
				return result(device ? [{ ...device, checked_at: new Date() }] : []);
			if (!device) return result();
			if (sql.includes('SET "account_id"')) {
				expect(transaction).toBe(true);
				device.account_id = values[1] as string;
				device.session_id = values[2] as string;
				device.operation_id = values[3] as string;
			} else if (sql.includes(`SET "state" = 'approved'`)) {
				expect(transaction).toBe(true);
				if (
					device.state !== "awaiting" ||
					device.account_id !== values[1] ||
					device.session_id !== values[2] ||
					device.operation_id !== values[3] ||
					device.expires_at.getTime() <= Date.now()
				)
					return result();
				device.state = "approved";
				device.approved_at = new Date();
			} else if (sql.includes(`SET "state" = 'confirmed'`)) {
				device.state = "confirmed";
				device.result = JSON.parse(values[1] as string);
				device.delivery_id = values[2] as string;
			} else if (sql.includes(`SET "state" = 'failed'`)) device.state = "failed";
			return result([], 1);
		}
		if (sql.includes('FROM "session"'))
			return result(live ? [{ checked_at: new Date(), id: sessionId }] : []);
		if (sql.includes('FROM "passkey"')) return result([key]);
		if (sql.includes('UPDATE "passkey"')) {
			key.counter = values[4] as number;
			return result([], 1);
		}
		if (sql.includes('FROM "vegakey_account_wallet"')) return result([wallet]);
		if (sql.includes('UPDATE "vegakey_account_wallet"')) return result([], 1);
		if (sql.includes("UNION ALL"))
			return result(
				[...rows.send.values(), ...rows.revoke.values(), ...rows.create.values()]
					.filter((row) => row.status === "pending")
					.slice(0, 1),
			);
		const table = sql.includes('"vegakey_account_wallet_create"')
			? rows.create
			: sql.includes('"vegakey_account_wallet_revoke"')
				? rows.revoke
				: rows.send;
		if (sql.startsWith("INSERT")) {
			const row: Row = {
				operation_id: values[0] as string,
				account_id: values[1] as string,
				genesis_hash: values[6] as string,
				session_id: values[2] as string,
				origin: values[3] as string,
				intent: JSON.parse(values[4] as string),
				expires_at: values[5] as Date,
				status: "awaiting",
				approval: null,
				consumed_at: null,
				signature: null,
			};
			table.set(row.operation_id, row);
			return result([], 1);
		}
		if (sql.startsWith("SELECT") && sql.includes("->'revoke'"))
			return result(
				[...table.values()]
					.filter(
						(row) =>
							row.account_id === values[0] &&
							row.genesis_hash === values[1] &&
							(row.status === "pending" || row.intent.revoke?.signerAddress === values[2]),
					)
					.toSorted((a, b) => Number(b.status === "pending") - Number(a.status === "pending"))
					.slice(0, 1),
			);
		if (sql.startsWith("SELECT")) {
			if (sql.includes('WHERE "operation_id" = $1'))
				return result([table.get(values[0] as string)].filter(Boolean));
			const ordered = [...table.values()]
				.filter((row) => row.account_id === values[0] && row.genesis_hash === values[1])
				.toReversed();
			if (sql.includes(`CASE WHEN "status" = 'pending'`))
				ordered.sort((a, b) => Number(b.status === "pending") - Number(a.status === "pending"));
			return result(
				sql.includes('"operation_id" = $3')
					? ordered.filter((row) => row.operation_id === values[2]).slice(0, 1)
					: ordered.slice(0, 1),
			);
		}
		if (sql.startsWith("UPDATE")) {
			if (sql.includes("AND \"status\" = 'awaiting'")) {
				for (const row of table.values()) if (row.status === "awaiting") row.status = "failed";
				return result([], 1);
			}
			const row = table.get(values[0] as string);
			if (!row) return result();
			if (sql.includes('SET "consumed_at"')) {
				if (row.consumed_at) return result();
				row.consumed_at = new Date();
			} else if (sql.includes('SET "intent"')) row.intent = JSON.parse(values[1] as string);
			else if (sql.includes('"approval" = $2')) {
				if (failApproval) throw new Error("proof commit failed");
				expect(transaction).toBe(true);
				row.approval = JSON.parse(values[1] as string);
				row.status = "pending";
			} else if (sql.includes("'confirmed'")) {
				row.status = "confirmed";
				row.signature = values[1] as string;
			} else if (sql.includes("'failed'")) row.status = "failed";
			return result([], 1);
		}
		throw new Error(`Unexpected query ${sql}`);
	});
	const chain = {
		reconcile: vi.fn(async () => ({ status: "finalized", receipt: {} })),
	} as unknown as AccountWalletChain;
	const prepareCreate = vi.fn(async (_state, input) => {
		expect(input).toEqual({
			publicKey: "agent-key",
			policyBase64: target.policyBase64,
			origin: NATIVE_ORIGIN,
		});
		return { challenge, intent: structuredClone(intent) };
	});
	const prepareSend = vi.fn(async () => ({ challenge, intent: structuredClone(intent) }));
	const executeCreate = vi.fn(async (_state, approved, proof, save) => {
		expect(transaction).toBe(false);
		const retained = [...rows.create.values()].at(-1)!;
		expect(retained.status).toBe("pending");
		expect(retained.approval).toEqual(proof);
		expect(key.counter).toBe(1);
		await save({
			...approved,
			journal: [
				{
					step: "execute",
					transaction: {
						wireBase64: "exact-wire",
						signature: "signature",
						lastValidBlockHeight: "100",
					},
				},
			],
		});
		expect(retained.intent.journal[0]?.transaction.wireBase64).toBe("exact-wire");
		return { status: "pending", signature: "signature" };
	});
	const reconcileCreate = vi.fn(async () => ({ status: "pending", signature: "signature" }));
	const driver = {
		prepareCreate,
		executeCreate,
		reconcileCreate,
		prepareSend,
	} as unknown as ReturnType<typeof createAccountWalletSend>;
	const handler = createAccountWalletHandler({
		pool: { query, connect: async () => ({ query, release() {} }) } as unknown as Pool,
		passkeys: accountPasskeyConfig(NATIVE_RP, origins),
		chain: async () => chain,
		send: async () => driver,
		getSession: async () => ({
			session: { id: sessionId, userId: "account", expiresAt: new Date(Date.now() + 604_800_000) },
			user: { id: "account", email: null, emailVerified: false, name: "Account" },
		}),
	});
	async function call(
		path: string,
		body?: Record<string, unknown>,
		headers: HeadersInit = { origin: NATIVE_ORIGIN },
	) {
		const url = `${NATIVE_ORIGIN}/api/v1/account/wallet${path}${body ? "" : `${path.includes("?") ? "&" : "?"}expectedAccountId=account`}`;
		return handler(
			new Request(url, {
				method: body ? "POST" : "GET",
				headers,
				...(body ? { body: JSON.stringify({ expectedAccountId: "account", ...body }) } : {}),
			}),
		);
	}
	async function options() {
		const response = await call("/grants/create-options", {
			publicKey: "agent-key",
			policyBase64: target.policyBase64,
		});
		expect(response.status).toBe(200);
		return (await response.json()) as {
			operationId: string;
			publicKey: { challenge: string; allowCredentials: { id: string }[] };
			grant: typeof target;
		};
	}
	function pending(kind: "send" | "revoke" | "create") {
		rows[kind].set("pending", {
			operation_id: "pending",
			account_id: "account",
			genesis_hash: state.genesisHash,
			session_id: "session",
			origin: NATIVE_ORIGIN,
			intent: structuredClone(intent),
			status: "pending",
			approval: {},
			expires_at: new Date(Date.now() + 300000),
			consumed_at: new Date(),
			signature: null,
		});
	}
	return {
		native,
		target,
		intent,
		key,
		wallet,
		rows,
		devices,
		device() {
			const row: DeviceRow = {
				id: "device",
				device_hash: "",
				user_code: "ABCD-EFGH",
				request: { version: 1, name: " Agent ", publicKey: target.publicKey },
				source_origin: null,
				state: "awaiting",
				account_id: null,
				session_id: null,
				operation_id: null,
				expires_at: new Date(Date.now() + 600000),
				approved_at: null,
				next_poll_at: new Date(),
				poll_interval: 5,
				result: null,
				delivery_id: null,
				result_expires_at: null,
				checked_at: new Date(),
			};
			devices.set(row.id, row);
			return row;
		},
		query,
		call,
		options,
		pending,
		prepareCreate,
		prepareSend,
		executeCreate,
		reconcileCreate,
		revokeSession: () => {
			live = false;
		},
		changeSession: () => {
			sessionId = "another";
		},
		failApproval: () => {
			failApproval = true;
		},
	};
}
afterEach(() => vi.restoreAllMocks());

describe("native root-approved agent enrollment routes", () => {
	it("associates device options atomically and retries the same signer allocation", async () => {
		const f = fixture();
		const device = f.device();
		const body = {
			userCode: device.user_code,
			publicKey: f.target.publicKey,
			policyBase64: f.target.policyBase64,
		};
		const first = await (await f.call("/grants/create-options", body)).json();
		const second = await (await f.call("/grants/create-options", body)).json();
		expect(second).toMatchObject({
			operationId: first.operationId,
			grant: first.grant,
			publicKey: { challenge: first.publicKey.challenge },
		});
		expect(device.operation_id).toBe(first.operationId);
		expect(f.prepareCreate).toHaveBeenCalledTimes(1);
		expect(f.rows.create.size).toBe(1);
	});
	it("an unassociated device selector never falls back to the latest account grant", async () => {
		const f = fixture();
		await f.options();
		const device = f.device();
		const response = await f.call(`/grants/create?userCode=${device.user_code}`);
		expect(await response.json()).toEqual({ status: "none" });
		expect(f.reconcileCreate).not.toHaveBeenCalled();
	});
	it("device selectors reject a different operation and a different policy", async () => {
		const f = fixture();
		const device = f.device();
		device.request.policyBase64 = f.target.policyBase64;
		expect(
			(
				await f.call("/grants/create-options", {
					userCode: device.user_code,
					publicKey: f.target.publicKey,
					policyBase64: "another",
				})
			).status,
		).toBe(409);
		expect(f.prepareCreate).not.toHaveBeenCalled();
		const prepared = await (
			await f.call("/grants/create-options", {
				userCode: device.user_code,
				publicKey: f.target.publicKey,
				policyBase64: f.target.policyBase64,
			})
		).json();
		expect(
			(await f.call(`/grants/create?userCode=${device.user_code}&operationId=another`)).status,
		).toBe(409);
		expect(
			(
				await f.call("/grants/create/reconcile", {
					userCode: device.user_code,
					operationId: "another",
				})
			).status,
		).toBe(409);
		expect(device.operation_id).toBe(prepared.operationId);
	});
	it("derives device association when approval omits the user-code selector", async () => {
		const f = fixture();
		const device = f.device();
		const prepared = await (
			await f.call("/grants/create-options", {
				userCode: device.user_code,
				publicKey: f.target.publicKey,
				policyBase64: f.target.policyBase64,
			})
		).json();
		const response = await f.call("/grants/create", {
			operationId: prepared.operationId,
			response: f.native.authentication(prepared.publicKey.challenge),
		});
		expect(response.status).toBe(200);
		expect(device.state).toBe("approved");
		expect(device.approved_at).toBeInstanceOf(Date);
		expect(f.executeCreate).toHaveBeenCalledTimes(1);
	});
	it("cancellation wins before proof commit even when the selector is omitted", async () => {
		const f = fixture();
		const device = f.device();
		const prepared = await (
			await f.call("/grants/create-options", {
				userCode: device.user_code,
				publicKey: f.target.publicKey,
				policyBase64: f.target.policyBase64,
			})
		).json();
		device.state = "canceled";
		const response = await f.call("/grants/create", {
			operationId: prepared.operationId,
			response: f.native.authentication(prepared.publicKey.challenge),
		});
		expect(response.status).toBe(410);
		expect(f.key.counter).toBe(0);
		expect(f.executeCreate).not.toHaveBeenCalled();
	});
	it.each(["es256", "ml-dsa-44"] as const)(
		"commits %s root proof and counter before chain work",
		async (algorithm) => {
			const f = fixture(algorithm);
			const prepared = await f.options();
			expect(prepared.grant).toEqual(f.target);
			expect(prepared.publicKey.allowCredentials).toEqual([
				{ id: f.native.id, type: "public-key" },
			]);
			expect(JSON.stringify(prepared)).not.toContain("server-only-record-secret");
			const response = await f.call("/grants/create", {
				operationId: prepared.operationId,
				response: f.native.authentication(prepared.publicKey.challenge),
			});
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({
				status: "pending",
				signature: "signature",
				operationId: prepared.operationId,
				grant: f.target,
			});
			expect(f.executeCreate).toHaveBeenCalledTimes(1);
		},
	);
	it("returns the public CLI wallet binding with the confirmed grant", async () => {
		const f = fixture();
		const prepared = await f.options();
		f.executeCreate.mockResolvedValueOnce({
			status: "confirmed",
			signature: "signature",
			finalizedSlot: "20",
		} as never);
		const response = await f.call("/grants/create", {
			operationId: prepared.operationId,
			response: f.native.authentication(prepared.publicKey.challenge),
		});
		expect(response.status).toBe(200);
		const value = await response.json();
		expect(value).toMatchObject({
			status: "confirmed",
			grant: f.target,
			wallet: {
				walletAddress: "wallet",
				address: "vault",
				programAddress: "program",
				genesisHash: "offline",
				domain: "domain",
				publicKey: f.wallet.chain_state.rawPublicKeyBase64,
				algorithm: "es256",
				rpId: NATIVE_RP,
				origins: [NATIVE_ORIGIN],
				network: "localnet",
			},
		});
		expect(value.wallet.walletSecretBase64).toBeUndefined();
		expect(JSON.stringify(value)).not.toContain("server-only-record-secret");
	});
	it.each(["send", "revoke", "create"] as const)(
		"a pending %s excludes new enrollment",
		async (kind) => {
			const f = fixture();
			f.pending(kind);
			expect(
				(
					await f.call("/grants/create-options", {
						publicKey: "agent-key",
						policyBase64: "canonical-policy",
					})
				).status,
			).toBe(409);
			expect(f.prepareCreate).not.toHaveBeenCalled();
		},
	);
	it.each(["send", "revoke"] as const)(
		"pending enrollment excludes %s approval options",
		async (kind) => {
			const f = fixture();
			f.pending("create");
			expect(
				(
					await f.call(
						kind === "send" ? "/send-options" : "/grants/revoke-options",
						kind === "send" ? { recipient: "recipient", amount: "1" } : f.target,
					)
				).status,
			).toBe(409);
		},
	);
	it("crossed options cannot commit a second shared-nonce action", async () => {
		const f = fixture();
		const prepared = await f.options();
		f.pending("revoke");
		expect(
			(
				await f.call("/grants/create", {
					operationId: prepared.operationId,
					response: f.native.authentication(prepared.publicKey.challenge),
				})
			).status,
		).toBe(409);
		expect(f.key.counter).toBe(0);
		expect(f.executeCreate).not.toHaveBeenCalled();
	});
	it.each(["credential", "challenge", "uv", "session", "expiry", "identity", "origin"])(
		"rejects mismatched %s before chain work",
		async (bad) => {
			const f = fixture();
			const prepared = await f.options();
			let response = f.native.authentication(prepared.publicKey.challenge);
			if (bad === "credential")
				response = createNativePasskeyFixture("es256").authentication(prepared.publicKey.challenge);
			if (bad === "challenge") response = f.native.authentication("other");
			if (bad === "uv")
				response = f.native.authentication(prepared.publicKey.challenge, { flags: 1 });
			if (bad === "session") f.changeSession();
			if (bad === "expiry") f.rows.create.get(prepared.operationId)!.expires_at = new Date(0);
			const rejectedResponse = await f.call(
				"/grants/create",
				{
					operationId: prepared.operationId,
					response,
					...(bad === "identity" ? { expectedAccountId: "other" } : {}),
				},
				{ origin: bad === "origin" ? "https://evil.test" : NATIVE_ORIGIN },
			);
			expect(rejectedResponse.status).toBe(bad === "origin" ? 403 : 401);
			expect(f.executeCreate).not.toHaveBeenCalled();
		},
	);
	it("does not enter the driver after native proof commit failure", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const f = fixture();
		const prepared = await f.options();
		f.failApproval();
		expect(
			(
				await f.call("/grants/create", {
					operationId: prepared.operationId,
					response: f.native.authentication(prepared.publicKey.challenge),
				})
			).status,
		).toBe(503);
		expect(f.executeCreate).not.toHaveBeenCalled();
	});
	it("GET only reconciles and explicit recovery uses the original private approval", async () => {
		const f = fixture();
		const prepared = await f.options();
		const response = f.native.authentication(prepared.publicKey.challenge);
		await f.call("/grants/create", { operationId: prepared.operationId, response });
		f.executeCreate.mockClear();
		expect((await f.call(`/grants/create?operationId=${prepared.operationId}`)).status).toBe(200);
		expect(f.reconcileCreate).toHaveBeenCalledTimes(1);
		expect(f.executeCreate).not.toHaveBeenCalled();
		await f.call("/grants/create/reconcile", {
			operationId: prepared.operationId,
			response: { altered: true },
			publicKey: "different",
			policyBase64: "different",
		});
		expect(f.executeCreate.mock.calls[0]![2]).toEqual(response);
	});
	it("recovers a lost create response by the latest retained key and policy without an operation ID", async () => {
		const f = fixture();
		const prepared = await f.options();
		await f.call("/grants/create", {
			operationId: prepared.operationId,
			response: f.native.authentication(prepared.publicKey.challenge),
		});
		f.executeCreate.mockClear();
		const recovered = await f.call("/grants/create");
		expect(recovered.status).toBe(200);
		expect(await recovered.json()).toMatchObject({
			status: "pending",
			operationId: prepared.operationId,
			grant: f.target,
		});
		expect(f.executeCreate).not.toHaveBeenCalled();
		expect(f.prepareCreate).toHaveBeenCalledTimes(1);
	});
	it("returns a pending enrollment before newer terminal history when no ID is supplied", async () => {
		const f = fixture();
		const prepared = await f.options();
		await f.call("/grants/create", {
			operationId: prepared.operationId,
			response: f.native.authentication(prepared.publicKey.challenge),
		});
		f.rows.create.set("newer-terminal", {
			...f.rows.create.get(prepared.operationId)!,
			operation_id: "newer-terminal",
			status: "failed",
		});
		const recovered = await f.call("/grants/create");
		expect(await recovered.json()).toMatchObject({
			status: "pending",
			operationId: prepared.operationId,
			grant: f.target,
		});
		const selected = await f.call("/grants/create?operationId=newer-terminal");
		expect(await selected.json()).toMatchObject({
			status: "failed",
			operationId: "newer-terminal",
			grant: f.target,
		});
	});
});
