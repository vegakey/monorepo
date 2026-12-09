import { createAuthPool, preRegisterBrowserOAuthClient } from "../src/api/auth";
import { authPoolConfig } from "./environment";
import { isLoopbackOrigin, originOnly } from "../src/shared/runtime";

const clientId = "vegakey_browser_account";
const clientName = "Vegakey Account";

export async function bootstrapBrowserClient(): Promise<void> {
	const production = process.env.NODE_ENV === "production";
	function browserOrigin(name: string, fallback: string): string {
		const configured = process.env[name]?.trim();
		if (production && !configured) throw new TypeError(`${name} is required in production.`);
		const origin = originOnly(configured || fallback, name);
		if (production && isLoopbackOrigin(origin))
			throw new TypeError(`${name} must use a public HTTPS origin in production.`);
		return origin;
	}
	const clientUri = browserOrigin("VEGAKEY_PLAYGROUND_ORIGIN", "http://127.0.0.1:5173");
	const redirectUri = new URL(
		"/oauth/callback",
		browserOrigin("VEGAKEY_ACCOUNT_ORIGIN", "http://127.0.0.1:4191"),
	).toString();
	const pool = createAuthPool(authPoolConfig("vegakey-browser-oauth-client-bootstrap"));
	try {
		const existingClient = await pool.query<{
			client_id: string;
			uri: string | null;
			redirect_uris: unknown;
		}>(
			'SELECT "clientId" AS client_id, "uri", "redirectUris" AS redirect_uris FROM "oauthClient" WHERE "clientId" = $1 LIMIT 1',
			[clientId],
		);
		const existing = existingClient.rows[0];
		if (existing) {
			if (
				existing.uri !== new URL(clientUri).toString() ||
				!Array.isArray(existing.redirect_uris) ||
				existing.redirect_uris.length !== 1 ||
				existing.redirect_uris[0] !== redirectUri
			) {
				throw new Error(
					`Browser OAuth client ${clientId} origins do not match VEGAKEY_PLAYGROUND_ORIGIN and VEGAKEY_ACCOUNT_ORIGIN. Review and update its registered URI and redirectUris before retrying.`,
				);
			}
			return;
		}

		const conflictingClients = await pool.query<{ client_id: string }>(
			'SELECT "clientId" AS client_id FROM "oauthClient" WHERE "name" = $1 ORDER BY "createdAt"',
			[clientName],
		);
		if ((conflictingClients.rowCount ?? 0) > 0) {
			throw new Error(
				`Browser OAuth client ${clientName} already exists as ${conflictingClients.rows
					.map(({ client_id }) => client_id)
					.join(", ")}, but the required fixed client ${clientId} is missing.`,
			);
		}

		await preRegisterBrowserOAuthClient(pool, {
			clientId,
			clientUri,
			name: clientName,
			redirectUri,
		});
	} finally {
		await pool.end();
	}
}

if (import.meta.main) {
	bootstrapBrowserClient().catch((error: unknown) => {
		console.error(error instanceof Error ? error.message : error);
		process.exitCode = 1;
	});
}
