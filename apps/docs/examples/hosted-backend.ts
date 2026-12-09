import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
	createVegakeyApprovalServer,
	VegakeyApprovalTransportError,
	type VegakeyApprovalBridgeState,
	type VegakeyApprovalBridgeStore,
	type VegakeyApprovalExpected,
	type VegakeyApprovalReceipt,
	type VegakeyApprovalRequest,
	type VegakeyApprovalSession,
} from "@vegakey/sdk/server";

export function backendSchema(): string {
	return `
CREATE TABLE hosted_bridge (
  id integer PRIMARY KEY CHECK (id = 1), state jsonb NOT NULL
);
INSERT INTO hosted_bridge VALUES (1, '{"browsers":{},"flows":{}}');
CREATE TABLE browser_sessions (
  id text PRIMARY KEY, csrf text NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE app_users (
  id uuid PRIMARY KEY, provider text NOT NULL, audience text NOT NULL,
  subject text NOT NULL, UNIQUE(provider, audience, subject)
);
CREATE TABLE terms_intents (
  user_id uuid PRIMARY KEY REFERENCES app_users(id),
  create_key text NOT NULL UNIQUE, consume_key text NOT NULL UNIQUE,
  expected jsonb NOT NULL, request jsonb, receipt jsonb, permit jsonb
);
CREATE TABLE terms_acceptances (
  user_id uuid PRIMARY KEY REFERENCES app_users(id),
  version integer NOT NULL, operation_id text NOT NULL UNIQUE
);
CREATE TABLE business_outbox (
  operation_id text PRIMARY KEY, kind text NOT NULL, payload jsonb NOT NULL,
  delivered_at timestamptz
);
`;
}

export async function inTransaction<T>(
	pool: Pool,
	run: (client: PoolClient) => Promise<T>,
): Promise<T> {
	const client = await pool.connect();
	try {
		await client.query("BEGIN");
		const result = await run(client);
		await client.query("COMMIT");
		return result;
	} catch (error) {
		await client.query("ROLLBACK");
		throw error;
	} finally {
		client.release();
	}
}

export function createBridgeStore(pool: Pool): VegakeyApprovalBridgeStore {
	return {
		transaction: (run) =>
			inTransaction(pool, async (client) => {
				const { rows } = await client.query<{ state: VegakeyApprovalBridgeState }>(
					"SELECT state FROM hosted_bridge WHERE id = 1 FOR UPDATE",
				);
				if (!rows[0]) throw new Error("Run the backend migration first");
				const state = rows[0].state;
				// Keep the lock and connection until the asynchronous callback finishes.
				const result = structuredClone(await run(state));
				await client.query("UPDATE hosted_bridge SET state = $1::jsonb WHERE id = 1", [
					JSON.stringify(state),
				]);
				return result;
			}),
	};
}

export interface BackendOptions {
	pool: Pool;
	appId: string;
	appOrigin: string;
	providerOrigin: string;
	credential: string;
}

function publicSession(value: unknown, audience: string): VegakeyApprovalSession {
	const s = value as Partial<VegakeyApprovalSession> | null;
	if (
		!s ||
		typeof s.id !== "string" ||
		!s.id ||
		typeof s.subject !== "string" ||
		!s.subject ||
		s.audience !== audience ||
		!Number.isSafeInteger(s.createdAt) ||
		!Number.isSafeInteger(s.expiresAt) ||
		s.createdAt! > Date.now() ||
		s.expiresAt! <= Date.now() ||
		s.expiresAt! <= s.createdAt!
	) {
		throw new VegakeyApprovalTransportError("SESSION_EXPIRED", 401);
	}
	return {
		id: s.id,
		subject: s.subject,
		audience,
		createdAt: s.createdAt!,
		expiresAt: s.expiresAt!,
	};
}

export function createHostedBackend(options: BackendOptions) {
	const { pool, appId, appOrigin, providerOrigin } = options;
	if (new URL(appOrigin).origin !== appOrigin || !appOrigin.startsWith("https://")) {
		throw new TypeError("Use an exact HTTPS application origin");
	}
	const store = createBridgeStore(pool);
	const bridge = createVegakeyApprovalServer({ ...options, store });
	const cookieName = "__Host-app_browser";
	const json = (value: unknown, status = 200) =>
		Response.json(value, {
			status,
			headers: { "Cache-Control": "no-store" },
		});
	const deny = (code: string, status: number): never => {
		throw new VegakeyApprovalTransportError(code, status);
	};
	function cookie(request: Request): string | undefined {
		const matches = (request.headers.get("Cookie") ?? "")
			.split(";")
			.map((part) => part.trim())
			.filter((part) => part.startsWith(`${cookieName}=`));
		if (matches.length !== 1) return undefined;
		const id = matches[0]!.slice(cookieName.length + 1);
		return /^[A-Za-z0-9_-]{43}$/.test(id) ? id : undefined;
	}
	async function browser(request: Request) {
		const id = cookie(request);
		if (!id) return deny("SESSION_EXPIRED", 401);
		const { rows } = await pool.query<{ id: string; csrf: string }>(
			"SELECT id, csrf FROM browser_sessions WHERE id = $1 AND expires_at > now()",
			[id],
		);
		return rows[0] ?? deny("SESSION_EXPIRED", 401);
	}
	function sameOrigin(request: Request) {
		if (request.headers.get("Origin") !== appOrigin) deny("ORIGIN_MISMATCH", 403);
	}
	function csrf(request: Request, expected: string) {
		sameOrigin(request);
		const actual = Buffer.from(request.headers.get("X-CSRF-Token") ?? "");
		const wanted = Buffer.from(expected);
		if (actual.length !== wanted.length || !timingSafeEqual(actual, wanted)) {
			deny("ORIGIN_MISMATCH", 403);
		}
	}
	async function identity(context: { session: { id: string }; csrf: boolean }) {
		// Online provider check through the authenticated server-held bridge token.
		const response = await bridge.handle(
			new Request(`${appOrigin}/api/vegakey/session`, {
				headers: { "X-Vegakey-Requested-With": "vegakey-sdk" },
			}),
			context,
		);
		if (!response.ok) deny("SESSION_EXPIRED", 401);
		const session = publicSession(await response.json(), appId);
		await store.transaction((state) => {
			const current = state.browsers[context.session.id];
			// A delayed online response must not restore an identity cleared by logout.
			const saved = publicSession(current?.session, appId);
			if (!current?.token || saved.id !== session.id || saved.subject !== session.subject) {
				deny("SESSION_EXPIRED", 401);
			}
		});
		const { rows } = await pool.query<{ id: string }>(
			`
      INSERT INTO app_users(id, provider, audience, subject) VALUES ($1, $2, $3, $4)
      ON CONFLICT(provider, audience, subject) DO UPDATE SET subject = EXCLUDED.subject
      RETURNING id`,
			[randomUUID(), providerOrigin, appId, session.subject],
		);
		return { userId: rows[0]!.id, subject: session.subject };
	}
	type Intent = {
		expected: VegakeyApprovalExpected;
		create_key: string;
		consume_key: string;
		request: VegakeyApprovalRequest | null;
		receipt: VegakeyApprovalReceipt | null;
	};
	async function createTerms(userId: string, subject: string) {
		// Commit exact content and stable keys BEFORE contacting the remote authority.
		const expected: VegakeyApprovalExpected = {
			subject,
			message: "Accept terms version 3",
			purpose: "Accept terms",
		};
		await pool.query(
			`INSERT INTO terms_intents(user_id, create_key, consume_key, expected)
      VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT(user_id) DO NOTHING`,
			[userId, randomUUID(), randomUUID(), JSON.stringify(expected)],
		);
		await inTransaction(pool, async (client) => {
			const { rows } = await client.query<Intent>(
				"SELECT * FROM terms_intents WHERE user_id = $1 FOR UPDATE",
				[userId],
			);
			const intent = rows[0]!;
			if (!intent.request) return;
			const view = await bridge.requests.get({ requestId: intent.request.id, subject });
			// Only authoritative terminal failures permit a new immutable attempt.
			// A consumed request retains its old keys even after the request's deadline.
			if (["expired", "denied", "canceled"].includes(view.status)) {
				await client.query(
					`UPDATE terms_intents SET create_key = $2, consume_key = $3,
          request = NULL, receipt = NULL, permit = NULL WHERE user_id = $1`,
					[userId, randomUUID(), randomUUID()],
				);
			}
		});
		return inTransaction(pool, async (client) => {
			const { rows } = await client.query<Intent>(
				"SELECT * FROM terms_intents WHERE user_id = $1 FOR UPDATE",
				[userId],
			);
			const intent = rows[0]!;
			if (!intent.request) {
				const request = await bridge.requests.createMessage({
					subject: intent.expected.subject,
					message: intent.expected.message!,
					purpose: intent.expected.purpose!,
					idempotencyKey: intent.create_key,
				});
				await client.query("UPDATE terms_intents SET request = $2::jsonb WHERE user_id = $1", [
					userId,
					JSON.stringify(request),
				]);
				return request;
			}
			return intent.request;
		});
	}
	async function consumeTerms(userId: string, subject: string) {
		// Save the exact authority receipt before consume, to recover an unknown outcome.
		await inTransaction(pool, async (client) => {
			const { rows } = await client.query<Intent>(
				"SELECT * FROM terms_intents WHERE user_id = $1 FOR UPDATE",
				[userId],
			);
			const intent = rows[0];
			if (!intent?.request || intent.expected.subject !== subject) return deny("NOT_FOUND", 404);
			if (!intent.receipt) {
				const view = await bridge.requests.get({ requestId: intent.request.id, subject });
				if (!view.receipt) deny("APPROVAL_REQUIRED", 409);
				await client.query("UPDATE terms_intents SET receipt = $2::jsonb WHERE user_id = $1", [
					userId,
					JSON.stringify(view.receipt),
				]);
			}
		});
		return inTransaction(pool, async (client) => {
			const { rows } = await client.query<Intent>(
				"SELECT * FROM terms_intents WHERE user_id = $1 FOR UPDATE",
				[userId],
			);
			const intent = rows[0]!;
			const permit = await bridge.approvals.consume({
				requestId: intent.request!.id,
				receipt: intent.receipt!,
				expected: intent.expected,
				idempotencyKey: intent.consume_key,
			});
			await client.query(
				`INSERT INTO business_outbox(operation_id, kind, payload)
        VALUES ($1, 'terms.accepted', $2::jsonb) ON CONFLICT(operation_id) DO NOTHING`,
				[permit.operationId, JSON.stringify({ userId, version: 3 })],
			);
			await client.query(
				`INSERT INTO terms_acceptances(user_id, version, operation_id)
        VALUES ($1, 3, $2) ON CONFLICT(user_id) DO NOTHING`,
				[userId, permit.operationId],
			);
			await client.query("UPDATE terms_intents SET permit = $2::jsonb WHERE user_id = $1", [
				userId,
				JSON.stringify(permit),
			]);
			return permit;
		});
	}
	return async function handle(request: Request): Promise<Response> {
		try {
			const url = new URL(request.url);
			if (url.origin !== appOrigin) return json({ code: "ORIGIN_MISMATCH" }, 403);
			if (url.pathname === "/api/bootstrap" && request.method === "POST") {
				sameOrigin(request);
				if (request.headers.get("X-App-Requested-With") !== "app") deny("ORIGIN_MISMATCH", 403);
				// Do not enable cross-origin CORS for this endpoint or the bridge.
				const existing = await browser(request).catch((error: unknown) => {
					if (error instanceof VegakeyApprovalTransportError && error.status === 401) return null;
					throw error;
				});
				if (existing) return json({ csrfToken: existing.csrf });
				const id = randomBytes(32).toString("base64url");
				const csrfToken = randomBytes(32).toString("base64url");
				await pool.query(
					`INSERT INTO browser_sessions VALUES ($1, $2, now() + interval '8 hours')`,
					[id, csrfToken],
				);
				const response = json({ csrfToken });
				response.headers.set(
					"Set-Cookie",
					`${cookieName}=${id}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=28800`,
				);
				return response;
			}
			const session = await browser(request);
			const unsafe = !["GET", "HEAD", "OPTIONS"].includes(request.method);
			if (unsafe) csrf(request, session.csrf);
			const context = { session: { id: session.id }, csrf: unsafe };
			if (url.pathname.startsWith("/api/vegakey/")) return bridge.handle(request, context);
			if (url.pathname === "/api/logout" && request.method === "POST") {
				// Local ownership is cleared even when the remote sign-out response is lost.
				const result = await bridge.handle(
					new Request(`${appOrigin}/api/vegakey/sign-out`, {
						method: "POST",
						headers: { Origin: appOrigin, "X-Vegakey-Requested-With": "vegakey-sdk" },
						body: "{}",
					}),
					context,
				);
				await pool.query("DELETE FROM browser_sessions WHERE id = $1", [session.id]);
				const response = json({ remoteRevoked: result.ok });
				response.headers.set(
					"Set-Cookie",
					`${cookieName}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`,
				);
				return response;
			}
			if (url.pathname === "/api/me" && request.method === "GET")
				return json(await identity(context));
			if (url.pathname === "/api/terms/request" && request.method === "POST") {
				const user = await identity(context);
				return json(await createTerms(user.userId, user.subject));
			}
			if (url.pathname === "/api/terms/consume" && request.method === "POST") {
				const user = await identity(context);
				return json(await consumeTerms(user.userId, user.subject));
			}
			return json({ code: "NOT_FOUND" }, 404);
		} catch (error) {
			return json(
				{ code: error instanceof VegakeyApprovalTransportError ? error.code : "OUTCOME_UNKNOWN" },
				error instanceof VegakeyApprovalTransportError ? error.status : 503,
			);
		}
	};
}
