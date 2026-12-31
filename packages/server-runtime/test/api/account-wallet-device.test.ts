import { createECDH, createHash } from "node:crypto";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import {
	assertDevicePolicy,
	createAccountWalletDeviceService,
	finishAccountDevice,
	type DeviceRow,
	type DeviceRequest,
} from "../../src/api/auth/account-wallet-device";
import { encodePasskeyWalletPermissionPolicy, permissions } from "../../../sdk/src/passkey-wallet";

vi.mock("@vegakey/sdk/passkey-wallet", async () => import("../../../sdk/src/passkey-wallet"));

// Deliberately never opens a real database, even when TEST_DATABASE_URL is set.
// This strict SQL fake models the service's database clock, durable rows, transaction
// rollback and advisory/row lock queues. It does not validate PostgreSQL syntax,
// indexes, constraint enforcement, isolation levels or migration compatibility.
const sqlResult = (rows: unknown[] = [], rowCount = rows.length) => ({ rows, rowCount });

class DevicePool {
	now = Date.parse("2026-01-01T00:00:00Z");
	rows = new Map<string, DeviceRow>();
	limits = new Map<string, { count: number; reset: number }>();
	queries: { sql: string; values: unknown[] }[] = [];
	private locks = new Map<string, Promise<void>>();
	advance(ms: number) {
		this.now += ms;
	}
	async lock(key: string) {
		const previous = this.locks.get(key) ?? Promise.resolve();
		let release!: () => void;
		const tail = new Promise<void>((resolve) => {
			release = resolve;
		});
		this.locks.set(key, tail);
		await previous;
		return release;
	}
	async connect() {
		const releases: (() => void)[] = [];
		const before = new Map<string, DeviceRow | undefined>();
		const unlock = () => {
			releases.splice(0).forEach((release) => release());
		};
		return {
			query: async (sql: string, values: unknown[] = []) => {
				if (sql === "BEGIN") return { rows: [], rowCount: 0 };
				if (sql === "COMMIT" || sql === "ROLLBACK") {
					if (sql === "ROLLBACK")
						for (const [id, row] of before) {
							if (row) this.rows.set(id, row);
							else this.rows.delete(id);
						}
					before.clear();
					unlock();
					return { rows: [], rowCount: 0 };
				}
				if (sql.includes("pg_advisory_xact_lock")) {
					releases.push(await this.lock("admission"));
					this.queries.push({ sql, values });
					return { rows: [], rowCount: 1 };
				}
				if (sql.includes("FOR UPDATE")) releases.push(await this.lock(`row:${values[0]}`));
				if (
					sql.startsWith('UPDATE "vegakey_account_wallet_device"') &&
					!before.has(String(values[0]))
				) {
					before.set(String(values[0]), structuredClone(this.rows.get(String(values[0]))));
				}
				const result = await this.query(sql, values);
				if (sql.startsWith('INSERT INTO "vegakey_account_wallet_device"') && result.rowCount)
					before.set(String(values[0]), undefined);
				return result;
			},
			release: unlock,
		};
	}
	async query(sql: string, values: unknown[] = []): Promise<{ rows: unknown[]; rowCount: number }> {
		this.queries.push({ sql, values });
		if (sql.startsWith('INSERT INTO "vegakey_account_wallet_device_limit"')) {
			const key = String(values[0]);
			const old = this.limits.get(key);
			const bucket =
				old && old.reset > this.now
					? { ...old, count: old.count + 1 }
					: { count: 1, reset: this.now + 60_000 };
			this.limits.set(key, bucket);
			return sqlResult([{ count: bucket.count }]);
		}
		if (sql.startsWith("DELETE FROM")) {
			// Fixtures stay inside retention windows; refuse unexpected cleanup needs.
			if ([...this.rows.values()].some((row) => row.expires_at.getTime() < this.now - 86_400_000))
				throw new Error("Fake cleanup window exceeded");
			return sqlResult();
		}
		if (sql.startsWith("SELECT count(*)"))
			return sqlResult([
				{
					total: this.rows.size,
					keys: [...this.rows.values()].filter(
						(row) =>
							row.request.publicKey === values[0] &&
							["awaiting", "approved", "confirmed"].includes(row.state) &&
							(row.expires_at.getTime() > this.now || row.approved_at !== null),
					).length,
				},
			]);
		if (sql.startsWith('INSERT INTO "vegakey_account_wallet_device"')) {
			if ([...this.rows.values()].some((row) => row.user_code === values[2])) return sqlResult();
			const row: DeviceRow = {
				id: String(values[0]),
				device_hash: String(values[1]),
				user_code: String(values[2]),
				request: JSON.parse(String(values[3])),
				source_origin: values[4] as string | null,
				state: "awaiting",
				account_id: null,
				session_id: null,
				operation_id: null,
				expires_at: new Date(this.now + 600_000),
				approved_at: null,
				next_poll_at: new Date(this.now),
				poll_interval: 5,
				result: null,
				delivery_id: null,
				result_expires_at: null,
				checked_at: new Date(this.now),
			};
			this.rows.set(row.id, row);
			return sqlResult([structuredClone(row)]);
		}
		if (sql.startsWith("SELECT *, clock_timestamp()")) {
			const field = sql.includes('WHERE "operation_id"')
				? "operation_id"
				: sql.includes('WHERE "user_code"')
					? "user_code"
					: "id";
			const row = [...this.rows.values()].find((candidate) => candidate[field] === values[0]);
			return sqlResult(row ? [{ ...structuredClone(row), checked_at: new Date(this.now) }] : []);
		}
		if (sql.startsWith('UPDATE "vegakey_account_wallet_device"')) {
			const row = this.rows.get(String(values[0]));
			if (!row) return sqlResult();
			if (sql.includes("SET \"state\" = 'confirmed'")) {
				if (row.state !== "approved" || row.result !== null) return sqlResult();
				Object.assign(row, {
					state: "confirmed",
					result: JSON.parse(String(values[1])),
					delivery_id: values[2],
					result_expires_at: new Date(this.now + 86_400_000),
				});
			} else if (sql.includes("SET \"state\" = 'acknowledged'")) {
				if (row.state !== "confirmed") return sqlResult();
				row.state = "acknowledged";
				row.result = null;
			} else if (sql.includes("SET \"state\" = 'canceled'")) {
				if (row.state !== "awaiting") return sqlResult();
				row.state = "canceled";
			} else if (sql.includes("SET \"state\" = 'failed'")) {
				if (row.state !== "approved") return sqlResult();
				row.state = "failed";
			} else if (sql.includes('"poll_interval" = $2')) {
				row.poll_interval = Number(values[1]);
				row.next_poll_at = new Date(this.now + row.poll_interval * 1000);
			} else if (sql.includes('SET "next_poll_at"'))
				row.next_poll_at = new Date(this.now + row.poll_interval * 1000);
			else throw new Error(`Unmodeled update: ${sql}`);
			return sqlResult([], 1);
		}
		throw new Error(`Unmodeled SQL: ${sql}`);
	}
}

const origin = "https://agent.example";
function requestInput() {
	const key = createECDH("prime256v1");
	key.generateKeys();
	return {
		version: 1 as const,
		name: "  Local agent  ",
		publicKey: key.getPublicKey("base64", "compressed"),
	};
}
function policy() {
	return Buffer.from(
		encodePasskeyWalletPermissionPolicy(
			permissions.transfers({
				validFrom: 1000n,
				validUntil: 2000n,
				maxTransactions: 5,
				nativeSol: { total: 99n },
			}),
		),
	).toString("base64");
}
function fixture(
	pool = new DevicePool(),
	resume = vi.fn(async (_account: string, _operation: string) => {}),
) {
	const service = createAccountWalletDeviceService({
		pool: pool as unknown as Pool,
		verificationOrigin: "https://account.example/ignored",
		resume,
	});
	const call = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
		const response = await service.handle(
			new Request(`https://api.example/device${path}`, {
				method: "POST",
				headers: { "content-type": "application/json", ...headers },
				body: JSON.stringify(body),
				credentials: "omit",
			}),
			`/device${path}`,
		);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(response.headers.has("set-cookie")).toBe(false);
		return { response, data: await response.json() };
	};
	const start = async (
		input: DeviceRequest = requestInput(),
		headers: Record<string, string> = {},
	) => {
		const result = await call("/start", { request: input }, headers);
		expect(result.response.status).toBe(201);
		return result.data;
	};
	return { pool, service, resume, call, start };
}
function credential(challenge: { challengeId: string; deviceCode: string }) {
	return { challengeId: challenge.challengeId, deviceCode: challenge.deviceCode };
}
function approve(
	pool: DevicePool,
	challenge: { challengeId: string; deviceCode: string },
	operation = "exact-operation",
) {
	const row = pool.rows.get(challenge.challengeId)!;
	Object.assign(row, {
		state: "approved",
		approved_at: new Date(pool.now),
		account_id: "exact-account",
		session_id: "exact-session",
		operation_id: operation,
	});
	return row;
}
function confirmation(row: DeviceRow) {
	return {
		status: "confirmed",
		operationId: row.operation_id,
		signature: "finalized-signature",
		finalizedSlot: "120",
		grant: {
			publicKey: row.request.publicKey,
			signerAddress: "signer",
			policyAddress: "policy",
			policyBase64: row.request.policyBase64 ?? policy(),
			policyHash: "hash",
			allocationSecret: "NEVER-RETURN",
		},
		wallet: {
			accountId: row.account_id,
			algorithm: "es256",
			publicKey: "root-key",
			programAddress: "program",
			walletAddress: "wallet",
			address: "vault",
			genesisHash: "genesis",
			domain: "domain",
			rpId: "account.example",
			origins: ["https://account.example"],
			network: "devnet",
			payerSeed: "NEVER-RETURN",
		},
		proof: "NEVER-RETURN",
		wireBase64: "NEVER-RETURN",
	};
}
async function error(
	result: Awaited<ReturnType<ReturnType<typeof fixture>["call"]>>,
	status: number,
	code: string,
	stage?: "awaiting" | "committed",
) {
	expect(result.response.status).toBe(status);
	expect(result.data).toEqual({
		error: { code, message: expect.any(String), ...(stage ? { stage } : {}) },
	});
}

describe("account wallet device public delivery", () => {
	it("retains exact printable metadata, a real compressed P256 key and actual start Origin without cookies", async () => {
		const f = fixture();
		const input = requestInput();
		const challenge = await f.start(input, { origin });
		expect(challenge).toEqual({
			challengeId: expect.stringMatching(/^[0-9a-f-]{36}$/),
			deviceCode: expect.stringMatching(/^[\w-]{43}$/),
			userCode: expect.stringMatching(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/),
			verificationUri: "https://account.example/agents",
			verificationUriComplete: expect.any(String),
			expiresAt: f.pool.now + 600_000,
			interval: 5,
		});
		expect(challenge.verificationUriComplete).toBe(
			`https://account.example/agents#device=${challenge.userCode}`,
		);
		expect(challenge.verificationUriComplete).not.toContain(challenge.deviceCode);
		const row = f.pool.rows.get(challenge.challengeId)!;
		expect(row.request).toEqual(input);
		expect(row.source_origin).toBe(origin);
		expect(row.device_hash).toBe(createHash("sha256").update(challenge.deviceCode).digest("hex"));
		expect(JSON.stringify(row)).not.toContain(challenge.deviceCode);
		expect(
			(await f.service.view(f.pool as unknown as Pool, "account", challenge.userCode)).sourceOrigin,
		).toBe(origin);
		const absent = await f.start();
		expect(f.pool.rows.get(absent.challengeId)!.source_origin).toBeNull();
	});

	it("rejects caller-supplied provenance and invalid Origins while retaining canonical public Origins", async () => {
		const f = fixture();
		await error(
			await f.call("/start", { request: requestInput(), sourceOrigin: origin }),
			400,
			"invalid_device_request",
		);
		await error(
			await f.call("/start", { request: { ...requestInput(), sourceOrigin: origin } }),
			400,
			"invalid_device_request",
		);
		for (const invalidOrigin of [
			"null",
			"not-an-origin",
			"https://agent.example/",
			"http://agent.example",
			"https://agent.example:443",
		]) {
			await error(
				await f.call("/start", { request: requestInput() }, { origin: invalidOrigin }),
				403,
				"origin_not_allowed",
			);
		}
		expect(f.pool.rows.size).toBe(0);
		for (const publicOrigin of [
			"https://independent.example",
			"http://localhost:3000",
			"http://127.0.0.1:3000",
		]) {
			const challenge = await f.start(requestInput(), { origin: publicOrigin });
			expect(f.pool.rows.get(challenge.challengeId)!.source_origin).toBe(publicOrigin);
		}
	});

	it.each([
		{ version: 2 },
		{ name: "  " },
		{ name: "bad\nname" },
		{ name: "x".repeat(81) },
		{ publicKey: Buffer.alloc(33).toString("base64") },
		{ publicKey: Buffer.concat([Buffer.from([2]), Buffer.alloc(32, 255)]).toString("base64") },
		{ policyBase64: "not-base64" },
		{ extra: true },
	])("rejects malformed public request %j", async (patch) => {
		const f = fixture();
		await error(
			await f.call("/start", { request: { ...requestInput(), ...patch } }),
			400,
			"invalid_device_request",
		);
		expect(f.pool.rows.size).toBe(0);
	});

	it.each([1, 2] as const)(
		"rejects retained V%s bytes as a new connection request",
		async (version) => {
			const current = Buffer.from(policy(), "base64");
			const caps = Buffer.alloc(version === 1 ? 9 : 8);
			caps.writeBigUInt64LE(9n);
			if (version === 1) caps[8] = 2;
			const previous = Buffer.concat([current.subarray(0, 26), caps, current.subarray(26)]);
			previous[0] = version;
			const policyBase64 = previous.toString("base64");
			const f = fixture();
			await error(
				await f.call("/start", { request: { ...requestInput(), policyBase64 } }),
				400,
				"invalid_device_request",
			);
			expect(f.pool.rows.size).toBe(0);
		},
	);

	it("pins an optional canonical policy while allowing browser policy selection when omitted", async () => {
		const f = fixture();
		const pinned = { ...requestInput(), policyBase64: policy() };
		const challenge = await f.start(pinned);
		const row = f.pool.rows.get(challenge.challengeId)!;
		expect(row.request).toEqual(pinned);
		expect(() => assertDevicePolicy(row, pinned.publicKey, pinned.policyBase64)).not.toThrow();
		expect(() => assertDevicePolicy(row, pinned.publicKey, "replacement")).toThrow();
		expect(() => assertDevicePolicy(row, requestInput().publicKey, pinned.policyBase64)).toThrow();
		const unpinned = await f.start();
		const other = f.pool.rows.get(unpinned.challengeId)!;
		expect(() => assertDevicePolicy(other, other.request.publicKey, policy())).not.toThrow();
	});

	it("accepts only the secret credential and strict poll/ack bodies", async () => {
		const f = fixture();
		const c = await f.start();
		await error(
			await f.call("/poll", { challengeId: c.challengeId, deviceCode: c.userCode }),
			401,
			"invalid_device_code",
		);
		await error(
			await f.call("/poll", { ...credential(c), deviceCode: "a".repeat(43) }),
			401,
			"invalid_device_code",
		);
		await error(
			await f.call("/poll", { ...credential(c), expectedAccountId: "other" }),
			400,
			"invalid_device_request",
		);
		await error(
			await f.call("/ack", { ...credential(c), deliveryId: "wrong", result: {} }),
			400,
			"invalid_device_request",
		);
		expect((await f.call("/poll", credential(c))).data.status).toBe("pending");
	});

	it("expires awaiting codes at ten minutes without resuming any operation", async () => {
		const f = fixture();
		const c = await f.start();
		f.pool.advance(600_000);
		const expired = await f.call("/poll", credential(c));
		await error(expired, 410, "device_expired", "awaiting");
		expect(expired.data.error).toMatchObject({ stage: "awaiting" });
		expect(f.resume).not.toHaveBeenCalled();
	});

	it("resumes only the retained account and operation beyond code expiry then delivers a sanitized immutable result until exact ack", async () => {
		const pool = new DevicePool();
		const resume = vi.fn(async (account: string, operation: string) => {
			expect(account).toBe("exact-account");
			expect(operation).toBe("exact-operation");
			await finishAccountDevice(
				pool as unknown as Pool,
				operation,
				confirmation(pool.rows.get(c.challengeId)!),
			);
		});
		const f = fixture(pool, resume);
		const c = await f.start();
		const row = approve(pool, c);
		// An unrelated later operation must never be selected by account recency.
		const unrelated = await f.start();
		approve(pool, unrelated, "latest-unrelated-operation");
		pool.advance(601_000);
		const first = await f.call("/poll", credential(c));
		expect(first.response.status).toBe(200);
		expect(first.data.status).toBe("confirmed");
		expect(resume).toHaveBeenCalledExactlyOnceWith("exact-account", "exact-operation");
		expect(first.data.result).toEqual({
			version: 1,
			name: row.request.name,
			publicKey: row.request.publicKey,
			signerAddress: "signer",
			policyAddress: "policy",
			policyBase64: expect.any(String),
			policyHash: "hash",
			wallet: {
				accountId: "exact-account",
				algorithm: "es256",
				publicKey: "root-key",
				programAddress: "program",
				walletAddress: "wallet",
				address: "vault",
				genesisHash: "genesis",
				domain: "domain",
				rpId: "account.example",
				origins: ["https://account.example"],
				network: "devnet",
			},
		});
		expect(JSON.stringify(first.data)).not.toContain("NEVER-RETURN");
		await error(
			await f.call("/ack", { ...credential(c), deliveryId: "wrong" }),
			409,
			"device_delivery_mismatch",
		);
		expect(pool.rows.get(c.challengeId)!.result).toEqual(first.data.result);
		pool.advance(5000);
		expect((await f.call("/poll", credential(c))).data).toEqual(first.data);
		await finishAccountDevice(pool as unknown as Pool, row.operation_id!, {
			...confirmation(row),
			grant: { ...confirmation(row).grant, signerAddress: "replacement" },
		});
		pool.advance(5000);
		expect((await f.call("/poll", credential(c))).data).toEqual(first.data);
		const receipt = { ...credential(c), deliveryId: first.data.deliveryId };
		expect((await f.call("/ack", receipt)).data).toEqual({ status: "acknowledged" });
		// The first response may be lost: retrying the identical receipt remains safe.
		expect((await f.call("/ack", receipt)).data).toEqual({ status: "acknowledged" });
		expect(pool.rows.get(c.challengeId)!.result).toBeNull();
		await error(await f.call("/poll", credential(c)), 410, "device_consumed");
		await error(await f.call("/ack", { ...receipt, deliveryId: "wrong" }), 410, "device_consumed");
		expect(pool.queries.every((q) => !/latest|ORDER BY/i.test(q.sql))).toBe(true);
		expect(pool.rows.get(unrelated.challengeId)!.state).toBe("approved");
	});

	it.each(["account", "operation", "key", "policy", "finality"])(
		"rejects a mismatched %s confirmation without widening the retained result",
		async (mismatch) => {
			const f = fixture();
			const c = await f.start({ ...requestInput(), policyBase64: policy() });
			const row = approve(f.pool, c);
			const value = confirmation(row);
			if (mismatch === "account") value.wallet.accountId = "other";
			if (mismatch === "operation") value.operationId = "other";
			if (mismatch === "key") value.grant.publicKey = requestInput().publicKey;
			if (mismatch === "policy") value.grant.policyBase64 = "other";
			if (mismatch === "finality") (value as Record<string, unknown>).finalizedSlot = undefined;
			await expect(
				finishAccountDevice(f.pool as unknown as Pool, row.operation_id!, value),
			).rejects.toMatchObject({ code: "device_request_conflict" });
			expect(row.result).toBeNull();
			expect(row.state).toBe("approved");
		},
	);

	it("cancels idempotently before approval and refuses cancellation after approval commits", async () => {
		const f = fixture();
		const c = await f.start();
		expect((await f.call("/cancel", credential(c))).data).toEqual({ status: "canceled" });
		expect((await f.call("/cancel", credential(c))).data).toEqual({ status: "canceled" });
		await error(await f.call("/poll", credential(c)), 410, "device_canceled");
		const committed = await f.start();
		approve(f.pool, committed);
		f.pool.advance(601_000);
		await error(await f.call("/cancel", credential(committed)), 409, "device_approval_committed");
		expect(f.pool.rows.get(committed.challengeId)!.state).toBe("approved");
		expect(f.resume).not.toHaveBeenCalled();
	});

	it("persists increasing early-poll throttles through recreated services and concurrent row locks", async () => {
		const f = fixture();
		const c = await f.start();
		expect((await f.call("/poll", credential(c))).data.status).toBe("pending");
		const restarted = fixture(f.pool);
		const replies = await Promise.all([
			f.call("/poll", credential(c)),
			restarted.call("/poll", credential(c)),
		]);
		expect(replies.map((r) => r.response.headers.get("retry-after")).toSorted()).toEqual([
			"10",
			"15",
		]);
		for (const reply of replies) await error(reply, 429, "device_slow_down");
		expect(f.pool.rows.get(c.challengeId)!.poll_interval).toBe(15);
		f.pool.advance(15_000);
		expect((await restarted.call("/poll", credential(c))).data).toMatchObject({
			status: "pending",
			interval: 15,
		});
		for (let i = 0; i < 12; i++) await restarted.call("/poll", credential(c));
		expect(f.pool.rows.get(c.challengeId)!.poll_interval).toBe(60);
	});

	it("serializes concurrent admission so one active public key wins across workers", async () => {
		const f = fixture();
		const restarted = fixture(f.pool);
		const input = requestInput();
		const results = await Promise.all([
			f.call("/start", { request: input }),
			restarted.call("/start", { request: input }),
		]);
		expect(results.map((r) => r.response.status).toSorted()).toEqual([201, 409]);
		await error(results.find((r) => r.response.status === 409)!, 409, "device_request_conflict");
		expect(f.pool.rows.size).toBe(1);
		expect(f.pool.queries.filter((q) => q.sql.includes("pg_advisory_xact_lock"))).toHaveLength(2);
	});

	it("expires confirmed delivery after its independent 24-hour window", async () => {
		const f = fixture();
		const c = await f.start();
		const row = approve(f.pool, c);
		await finishAccountDevice(f.pool as unknown as Pool, row.operation_id!, confirmation(row));
		f.pool.advance(86_400_000);
		const expired = await f.call("/poll", credential(c));
		await error(expired, 410, "device_expired", "committed");
		expect(expired.data.error).toMatchObject({ stage: "committed" });
	});
});
