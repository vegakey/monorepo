import { createHash, ECDH, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { decodePasskeyWalletPermissionPolicy } from "@vegakey/sdk/passkey-wallet";

const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
type Query = Pick<PoolClient, "query">;
export interface DeviceRequest {
	version: 1;
	name: string;
	publicKey: string;
	policyBase64?: string;
	/** Selected by the server from the validated route, never a client endpoint. */
	network?: "localnet" | "devnet";
}
export interface DeviceRow {
	id: string;
	device_hash: string;
	user_code: string;
	request: DeviceRequest;
	source_origin: string | null;
	state: "awaiting" | "approved" | "confirmed" | "denied" | "canceled" | "failed" | "acknowledged";
	account_id: string | null;
	session_id: string | null;
	operation_id: string | null;
	expires_at: Date;
	approved_at: Date | null;
	next_poll_at: Date;
	poll_interval: number;
	result: Record<string, unknown> | null;
	delivery_id: string | null;
	result_expires_at: Date | null;
	checked_at: Date;
}
export class AccountWalletDeviceError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly status = 400,
		readonly retryAfter?: number,
		readonly stage?: "awaiting" | "committed" | "terminal",
	) {
		super(message);
	}
}
const invalid = () =>
	new AccountWalletDeviceError("invalid_device_request", "The device request is invalid.");
const conflict = () =>
	new AccountWalletDeviceError(
		"device_request_conflict",
		"This code belongs to another approval request.",
		409,
	);
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export function deviceCode(value: unknown): string {
	if (typeof value !== "string") throw invalid();
	const normalized = value.toUpperCase().replaceAll("-", "");
	if (!/^[0-9A-HJKMNP-TV-Z]{8}$/.test(normalized)) throw invalid();
	return `${normalized.slice(0, 4)}-${normalized.slice(4)}`;
}
function object(value: unknown, fields: string[]): Record<string, unknown> {
	if (
		!value ||
		typeof value !== "object" ||
		Array.isArray(value) ||
		Object.keys(value).some((key) => !fields.includes(key))
	)
		throw invalid();
	return value as Record<string, unknown>;
}
function publicRequest(value: unknown): DeviceRequest {
	const row = object(value, ["version", "name", "publicKey", "policyBase64"]);
	if (
		row.version !== 1 ||
		typeof row.name !== "string" ||
		!row.name.trim() ||
		row.name.length > 80 ||
		[...row.name].some(
			(character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
		) ||
		typeof row.publicKey !== "string"
	)
		throw invalid();
	const bytes = Buffer.from(row.publicKey, "base64");
	if (
		bytes.length !== 33 ||
		bytes.toString("base64") !== row.publicKey ||
		![2, 3].includes(bytes[0]!)
	)
		throw invalid();
	try {
		ECDH.convertKey(bytes, "prime256v1", undefined, undefined, "compressed");
	} catch {
		throw invalid();
	}
	if (row.policyBase64 !== undefined) {
		if (typeof row.policyBase64 !== "string" || row.policyBase64.length > 3072) throw invalid();
		const policy = Buffer.from(row.policyBase64, "base64");
		if (policy.toString("base64") !== row.policyBase64) throw invalid();
		try {
			const decoded = decodePasskeyWalletPermissionPolicy(policy);
			if (
				decoded.version !== 3 ||
				decoded.mode === "full-execution" ||
				decoded.maxTransactions === 0n
			)
				throw invalid();
		} catch {
			throw invalid();
		}
	}
	return {
		version: 1,
		name: row.name,
		publicKey: row.publicKey,
		...(row.policyBase64 === undefined ? {} : { policyBase64: row.policyBase64 as string }),
	};
}
async function body(request: Request) {
	if (request.headers.get("content-type")?.split(";", 1)[0]?.trim() !== "application/json")
		throw invalid();
	const reader = request.body?.getReader();
	if (!reader) throw invalid();
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		for (;;) {
			const chunk = await reader.read();
			if (chunk.done) break;
			size += chunk.value.byteLength;
			if (size > 4096) {
				await reader.cancel();
				throw invalid();
			}
			chunks.push(chunk.value);
		}
		return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
	} catch (error) {
		if (error instanceof AccountWalletDeviceError) throw error;
		throw invalid();
	}
}
function response(value: unknown, status = 200, retryAfter?: number) {
	return Response.json(value, {
		status,
		headers: {
			"cache-control": "no-store",
			...(retryAfter === undefined ? {} : { "retry-after": String(retryAfter) }),
		},
	});
}
export function deviceErrorResponse(error: AccountWalletDeviceError) {
	return response(
		{
			error: {
				code: error.code,
				message: error.message,
				...(error.stage ? { stage: error.stage } : {}),
			},
		},
		error.status,
		error.retryAfter,
	);
}
export function isPublicDevicePath(path: string) {
	return ["/device/start", "/device/poll", "/device/ack", "/device/cancel"].includes(path);
}
/** Public delivery uses no cookie authority and has a separate CORS policy from WebAuthn. */
export function validPublicDeviceOrigin(value: string): boolean {
	try {
		const url = new URL(value);
		return (
			url.origin === value &&
			!url.username &&
			!url.password &&
			(url.protocol === "https:" ||
				(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
		);
	} catch {
		return false;
	}
}
export function assertDeviceAwaiting(row: DeviceRow) {
	if (row.state === "denied")
		throw new AccountWalletDeviceError("device_denied", "The device request was denied.", 403);
	if (row.state === "canceled")
		throw new AccountWalletDeviceError("device_canceled", "The device request was canceled.", 410);
	if (row.state !== "awaiting") throw conflict();
	if (row.expires_at.getTime() <= row.checked_at.getTime())
		throw new AccountWalletDeviceError(
			"device_expired",
			"The device code expired.",
			410,
			undefined,
			"awaiting",
		);
}
/** All browser calls hold the account advisory lock before locking a device row. */
export async function readAccountDevice(
	client: Query,
	userCode: unknown,
	accountId: string,
	lock = false,
): Promise<DeviceRow> {
	const row = (
		await client.query<DeviceRow>(
			`SELECT *, clock_timestamp() AS checked_at FROM "vegakey_account_wallet_device" WHERE "user_code" = $1${lock ? " FOR UPDATE" : ""}`,
			[deviceCode(userCode)],
		)
	).rows[0];
	if (!row || (row.account_id && row.account_id !== accountId)) throw conflict();
	return row;
}
export function assertDevicePolicy(row: DeviceRow, publicKey: unknown, policyBase64: unknown) {
	assertDeviceAwaiting(row);
	if (
		publicKey !== row.request.publicKey ||
		(row.request.policyBase64 !== undefined && policyBase64 !== row.request.policyBase64)
	)
		throw conflict();
}
export async function approveAccountDevice(
	client: Query,
	userCode: unknown,
	accountId: string,
	sessionId: string,
	operationId: string,
) {
	const row = await readAccountDevice(client, userCode, accountId, true);
	assertDeviceAwaiting(row);
	const result = await client.query(
		`UPDATE "vegakey_account_wallet_device" SET "state" = 'approved', "approved_at" = clock_timestamp() WHERE "id" = $1 AND "account_id" = $2 AND "session_id" = $3 AND "operation_id" = $4 AND "state" = 'awaiting' AND "expires_at" > clock_timestamp()`,
		[row.id, accountId, sessionId, operationId],
	);
	if (result.rowCount !== 1) throw conflict();
}
export async function finishAccountDevice(
	client: Query,
	operationId: string,
	value: Record<string, unknown>,
) {
	const row = (
		await client.query<DeviceRow>(
			'SELECT *, clock_timestamp() AS checked_at FROM "vegakey_account_wallet_device" WHERE "operation_id" = $1',
			[operationId],
		)
	).rows[0];
	if (!row || row.state !== "approved") return;
	if (value.status === "failed") {
		await client.query(
			`UPDATE "vegakey_account_wallet_device" SET "state" = 'failed', "result_expires_at" = clock_timestamp() + interval '24 hours' WHERE "id" = $1 AND "state" = 'approved'`,
			[row.id],
		);
		return;
	}
	if (value.status !== "confirmed") return;
	const grant = value.grant as Record<string, unknown> | undefined;
	const wallet = value.wallet as Record<string, unknown> | undefined;
	if (
		!grant ||
		!wallet ||
		grant.publicKey !== row.request.publicKey ||
		(row.request.policyBase64 !== undefined && grant.policyBase64 !== row.request.policyBase64) ||
		wallet.accountId !== row.account_id ||
		(row.request.network !== undefined && wallet.network !== row.request.network) ||
		value.operationId !== row.operation_id ||
		typeof value.signature !== "string" ||
		typeof value.finalizedSlot !== "string"
	)
		throw conflict();
	const publicWallet = Object.fromEntries(
		[
			"accountId",
			"algorithm",
			"publicKey",
			"programAddress",
			"walletAddress",
			"address",
			"genesisHash",
			"domain",
			"rpId",
			"origins",
			"network",
		].map((key) => [key, wallet[key]]),
	);
	const result = {
		version: 1,
		name: row.request.name,
		publicKey: grant.publicKey,
		signerAddress: grant.signerAddress,
		policyAddress: grant.policyAddress,
		policyBase64: grant.policyBase64,
		policyHash: grant.policyHash,
		wallet: publicWallet,
	};
	await client.query(
		`UPDATE "vegakey_account_wallet_device" SET "state" = 'confirmed', "result" = $2::jsonb, "delivery_id" = $3, "result_expires_at" = clock_timestamp() + interval '24 hours' WHERE "id" = $1 AND "state" = 'approved' AND "result" IS NULL`,
		[row.id, JSON.stringify(result), randomUUID()],
	);
}
async function limit(client: Query, bucket: string, max: number) {
	const row = (
		await client.query<{ count: number }>(
			`INSERT INTO "vegakey_account_wallet_device_limit" ("bucket", "count", "reset_at") VALUES ($1,1,clock_timestamp()+interval '1 minute') ON CONFLICT ("bucket") DO UPDATE SET "count" = CASE WHEN "vegakey_account_wallet_device_limit"."reset_at" <= clock_timestamp() THEN 1 ELSE "vegakey_account_wallet_device_limit"."count" + 1 END, "reset_at" = CASE WHEN "vegakey_account_wallet_device_limit"."reset_at" <= clock_timestamp() THEN clock_timestamp()+interval '1 minute' ELSE "vegakey_account_wallet_device_limit"."reset_at" END RETURNING "count"`,
			[bucket],
		)
	).rows[0];
	if (!row || row.count > max)
		throw new AccountWalletDeviceError(
			"device_slow_down",
			"Wait before trying this device request again.",
			429,
			60,
		);
}
export function createAccountWalletDeviceService(options: {
	pool: Pool;
	network?: "localnet" | "devnet";
	getNetwork?(): Promise<"localnet" | "devnet" | undefined>;
	verificationOrigin: string;
	resume(accountId: string, operationId: string): Promise<void>;
}) {
	const verificationUri = new URL("/agents", options.verificationOrigin).toString();
	async function assertNetwork(row: DeviceRow) {
		const selected = (await options.getNetwork?.()) ?? options.network;
		if (selected && row.request.network && selected !== row.request.network) throw conflict();
	}
	return {
		assertNetwork,
		async view(client: Query, accountId: string, userCode: unknown) {
			await limit(client, `view:${accountId}`, 60);
			let row: DeviceRow;
			try {
				row = await readAccountDevice(client, userCode, accountId);
				await assertNetwork(row);
			} catch (error) {
				await limit(client, `view-failed:${accountId}`, 5);
				throw error;
			}
			if (row.state === "awaiting") assertDeviceAwaiting(row);
			return {
				request: row.request,
				userCode: row.user_code,
				sourceOrigin: row.source_origin,
				expiresAt: row.expires_at.getTime(),
				...(row.operation_id ? { operationId: row.operation_id } : {}),
				status: row.state,
			};
		},
		async deny(client: Query, accountId: string, userCode: unknown) {
			const row = await readAccountDevice(client, userCode, accountId, true);
			await assertNetwork(row);
			if (row.state === "denied") return { status: "denied" };
			if (row.approved_at)
				throw new AccountWalletDeviceError(
					"device_approval_committed",
					"This approval already committed. Revoke its grant separately.",
					409,
				);
			assertDeviceAwaiting(row);
			await client.query(
				`UPDATE "vegakey_account_wallet_device" SET "state" = 'denied', "account_id" = $2 WHERE "id" = $1 AND "state" = 'awaiting'`,
				[row.id, accountId],
			);
			return { status: "denied" };
		},
		async handle(request: Request, path: string): Promise<Response> {
			try {
				if (request.method !== "POST")
					return response(
						{ error: { code: "not_found", message: "Device route not found." } },
						404,
					);
				const origin = request.headers.get("origin");
				if (origin && !validPublicDeviceOrigin(origin))
					throw new AccountWalletDeviceError(
						"origin_not_allowed",
						"The request Origin is not allowed.",
						403,
					);
				const input = object(
					await body(request),
					path === "/device/start"
						? ["request"]
						: path === "/device/ack"
							? ["challengeId", "deviceCode", "deliveryId"]
							: ["challengeId", "deviceCode"],
				);
				if (path === "/device/start") {
					const retained = publicRequest(input.request);
					const selected = (await options.getNetwork?.()) ?? options.network;
					if (selected) retained.network = selected;
					const selectedVerificationUri = new URL(verificationUri);
					if (selected) selectedVerificationUri.searchParams.set("network", selected);
					await limit(options.pool, "start:global", 120);
					await limit(options.pool, `start:key:${digest(retained.publicKey)}`, 5);
					const client = await options.pool.connect();
					try {
						await client.query("BEGIN");
						await client.query(
							"SELECT pg_advisory_xact_lock(hashtextextended('vegakey-device-admission-v1',0))",
						);
						await client.query(
							`DELETE FROM "vegakey_account_wallet_device_limit" WHERE "reset_at" < clock_timestamp() - interval '1 hour'`,
						);
						await client.query(
							`DELETE FROM "vegakey_account_wallet_device" WHERE ("approved_at" IS NULL AND "expires_at" < clock_timestamp() - interval '24 hours') OR ("state" IN ('acknowledged','confirmed','failed') AND "result_expires_at" < clock_timestamp() - interval '24 hours')`,
						);
						const capacity = (
							await client.query<{ total: number; keys: number }>(
								`SELECT count(*)::int AS total, count(*) FILTER (WHERE "request"->>'publicKey' = $1 AND "state" IN ('awaiting','approved','confirmed') AND ("expires_at" > clock_timestamp() OR "approved_at" IS NOT NULL))::int AS keys FROM "vegakey_account_wallet_device"`,
								[retained.publicKey],
							)
						).rows[0];
						if (capacity && capacity.keys >= 1) throw conflict();
						if (!capacity || capacity.total >= 10000)
							throw new AccountWalletDeviceError(
								"device_slow_down",
								"Too many device requests are active. Try again later.",
								429,
								60,
							);
						const challengeId = randomUUID();
						const secret = randomBytes(32).toString("base64url");
						let saved: DeviceRow | undefined;
						for (let attempt = 0; attempt < 8 && !saved; attempt++) {
							const code = deviceCode(
								[...randomBytes(8)].map((byte) => CODE_ALPHABET[byte & 31]).join(""),
							);
							saved = (
								await client.query<DeviceRow>(
									`INSERT INTO "vegakey_account_wallet_device" ("id","device_hash","user_code","request","source_origin","state","expires_at") VALUES ($1,$2,$3,$4::jsonb,$5,'awaiting',clock_timestamp()+interval '10 minutes') ON CONFLICT ("user_code") DO NOTHING RETURNING *`,
									[challengeId, digest(secret), code, JSON.stringify(retained), origin],
								)
							).rows[0];
						}
						if (!saved) throw new Error("Device code allocation unavailable");
						await client.query("COMMIT");
						return response(
							{
								challengeId,
								deviceCode: secret,
								userCode: saved.user_code,
								verificationUri: selectedVerificationUri.toString(),
								verificationUriComplete: `${selectedVerificationUri}#device=${saved.user_code}`,
								expiresAt: saved.expires_at.getTime(),
								interval: 5,
							},
							201,
						);
					} catch (error) {
						await client.query("ROLLBACK");
						throw error;
					} finally {
						client.release();
					}
				}
				if (
					typeof input.challengeId !== "string" ||
					!/^[0-9a-f-]{36}$/.test(input.challengeId) ||
					typeof input.deviceCode !== "string" ||
					!/^[A-Za-z0-9_-]{43}$/.test(input.deviceCode)
				)
					throw new AccountWalletDeviceError(
						"invalid_device_code",
						"The device credential was not accepted.",
						401,
					);
				const client = await options.pool.connect();
				let selected: DeviceRow;
				try {
					await client.query("BEGIN");
					const row = (
						await client.query<DeviceRow>(
							'SELECT *, clock_timestamp() AS checked_at FROM "vegakey_account_wallet_device" WHERE "id" = $1 FOR UPDATE',
							[input.challengeId],
						)
					).rows[0];
					const expected = Buffer.from(row?.device_hash ?? "0".repeat(64), "hex");
					if (!timingSafeEqual(expected, Buffer.from(digest(input.deviceCode), "hex")) || !row)
						throw new AccountWalletDeviceError(
							"invalid_device_code",
							"The device credential was not accepted.",
							401,
						);
					selected = row;
					await assertNetwork(row);
					if (
						path === "/device/ack" &&
						row.state === "acknowledged" &&
						input.deliveryId === row.delivery_id
					) {
						await client.query("COMMIT");
						return response({ status: "acknowledged" });
					}
					if (path === "/device/cancel" && row.state === "canceled") {
						await client.query("COMMIT");
						return response({ status: "canceled" });
					}
					if (row.state === "awaiting") assertDeviceAwaiting(row);
					if (row.state === "denied")
						throw new AccountWalletDeviceError(
							"device_denied",
							"The device request was denied.",
							403,
						);
					if (row.state === "canceled")
						throw new AccountWalletDeviceError(
							"device_canceled",
							"The device request was canceled.",
							410,
						);
					if (row.state === "failed")
						throw new AccountWalletDeviceError(
							"wallet_fresh_approval_required",
							"The approved enrollment failed. Review a new request.",
							409,
						);
					if (row.state === "acknowledged")
						throw new AccountWalletDeviceError(
							"device_consumed",
							"The device result was acknowledged.",
							410,
						);
					if (row.result_expires_at && row.result_expires_at <= row.checked_at)
						throw new AccountWalletDeviceError(
							"device_expired",
							"The device delivery expired.",
							410,
							undefined,
							"committed",
						);
					if (path === "/device/cancel") {
						if (row.approved_at)
							throw new AccountWalletDeviceError(
								"device_approval_committed",
								"This approval already committed. Revoke its grant separately.",
								409,
							);
						await client.query(
							`UPDATE "vegakey_account_wallet_device" SET "state" = 'canceled' WHERE "id" = $1 AND "state" = 'awaiting'`,
							[row.id],
						);
						await client.query("COMMIT");
						return response({ status: "canceled" });
					}
					if (path === "/device/ack") {
						if (row.state !== "confirmed" || input.deliveryId !== row.delivery_id)
							throw new AccountWalletDeviceError(
								"device_delivery_mismatch",
								"The delivery receipt did not match.",
								409,
							);
						await client.query(
							`UPDATE "vegakey_account_wallet_device" SET "state" = 'acknowledged', "acknowledged_at" = clock_timestamp(), "result" = NULL WHERE "id" = $1 AND "state" = 'confirmed'`,
							[row.id],
						);
						await client.query("COMMIT");
						return response({ status: "acknowledged" });
					}
					if (row.next_poll_at > row.checked_at) {
						const interval = Math.min(60, row.poll_interval + 5);
						await client.query(
							`UPDATE "vegakey_account_wallet_device" SET "poll_interval" = $2::integer, "next_poll_at" = clock_timestamp() + $2::integer * interval '1 second' WHERE "id" = $1`,
							[row.id, interval],
						);
						await client.query("COMMIT");
						return deviceErrorResponse(
							new AccountWalletDeviceError(
								"device_slow_down",
								"Wait before polling again.",
								429,
								interval,
							),
						);
					}
					await client.query(
						`UPDATE "vegakey_account_wallet_device" SET "next_poll_at" = clock_timestamp() + "poll_interval" * interval '1 second' WHERE "id" = $1`,
						[row.id],
					);
					await client.query("COMMIT");
				} catch (error) {
					await client.query("ROLLBACK");
					throw error;
				} finally {
					client.release();
				}
				if (selected.state === "approved" && selected.account_id && selected.operation_id)
					await options.resume(selected.account_id, selected.operation_id);
				const current = (
					await options.pool.query<DeviceRow>(
						'SELECT *, clock_timestamp() AS checked_at FROM "vegakey_account_wallet_device" WHERE "id" = $1',
						[selected.id],
					)
				).rows[0];
				if (current?.state === "confirmed" && current.result)
					return response({
						status: "confirmed",
						deliveryId: current.delivery_id,
						result: current.result,
					});
				if (current?.state === "failed")
					throw new AccountWalletDeviceError(
						"wallet_fresh_approval_required",
						"The approved enrollment failed. Review a new request.",
						409,
					);
				if (current?.state === "denied")
					throw new AccountWalletDeviceError(
						"device_denied",
						"The device request was denied.",
						403,
					);
				if (current?.state === "canceled")
					throw new AccountWalletDeviceError(
						"device_canceled",
						"The device request was canceled.",
						410,
					);
				if (current?.state === "acknowledged")
					throw new AccountWalletDeviceError(
						"device_consumed",
						"The device result was acknowledged.",
						410,
					);
				return response({
					status: "pending",
					interval: selected.poll_interval,
					expiresAt: selected.expires_at.getTime(),
				});
			} catch (error) {
				if (error instanceof AccountWalletDeviceError) return deviceErrorResponse(error);
				return response(
					{
						error: {
							code: "wallet_unavailable",
							message: "The device request could not be completed. Try again.",
						},
					},
					503,
				);
			}
		},
	};
}
