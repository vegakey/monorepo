import { randomBytes } from "node:crypto";
import type { OAuthClient } from "@better-auth/oauth-provider";
import type { Pool } from "pg";
import { VEGAKEY_IDENTITY_SCOPES } from "./config";

export interface PublicBrowserClientConfig {
	name: string;
	redirectUri: string;
	clientUri: string;
	clientId?: string;
	contacts?: readonly string[];
}

export type RegisteredVegakeyOAuthClient = OAuthClient;

interface StoredClientInput {
	readonly clientId?: string | undefined;
	readonly clientUri?: string | undefined;
	readonly contacts?: readonly string[] | undefined;
	readonly grantTypes: readonly ("authorization_code" | "refresh_token")[];
	readonly name: string;
	readonly public: boolean;
	readonly redirectUris: readonly string[];
	readonly requirePkce: boolean;
	readonly responseTypes: readonly "code"[];
	readonly scopes: readonly string[];
	readonly skipConsent: boolean;
	readonly type: "native" | "web";
}

function validateClientUri(value: string, label: string, allowLoopbackHttp = false): string {
	const url = new URL(value);
	const isLoopback =
		url.hostname === "127.0.0.1" || url.hostname === "[::1]" || url.hostname === "localhost";

	if (
		url.hash ||
		url.username ||
		url.password ||
		url.hostname.includes("*") ||
		(url.protocol !== "https:" && !(allowLoopbackHttp && isLoopback && url.protocol === "http:"))
	) {
		throw new TypeError(
			`${label} must use HTTPS (HTTP is allowed only for loopback redirects) and have no fragment`,
		);
	}

	return url.toString();
}

export async function preRegisterBrowserOAuthClient(
	pool: Pick<Pool, "query">,
	config: PublicBrowserClientConfig,
): Promise<RegisteredVegakeyOAuthClient> {
	return insertClient(pool, {
		...(config.clientId ? { clientId: config.clientId } : {}),
		clientUri: validateClientUri(config.clientUri, "browser.clientUri", true),
		...(config.contacts ? { contacts: config.contacts } : {}),
		grantTypes: ["authorization_code", "refresh_token"],
		name: config.name,
		public: true,
		redirectUris: [validateClientUri(config.redirectUri, "browser.redirectUri", true)],
		requirePkce: true,
		responseTypes: ["code"],
		scopes: [...VEGAKEY_IDENTITY_SCOPES],
		skipConsent: false,
		type: "web",
	});
}

async function insertClient(
	pool: Pick<Pool, "query">,
	input: StoredClientInput,
): Promise<RegisteredVegakeyOAuthClient> {
	const createdAt = new Date(Math.floor(Date.now() / 1_000) * 1_000);
	const clientId = input.clientId ?? `vegakey_browser_${randomToken(18)}`;
	const id = `oauth_client_${randomToken(18)}`;
	const tokenEndpointAuthMethod = "none";

	await pool.query(
		`
      INSERT INTO "oauthClient" (
        "id", "clientId", "clientSecret", "disabled", "skipConsent",
        "scopes", "createdAt", "updatedAt", "name", "uri", "contacts",
        "redirectUris", "tokenEndpointAuthMethod", "grantTypes", "responseTypes",
        "public", "type", "requirePKCE", "metadata"
      ) VALUES (
        $1, $2, $3, false, $4,
        $5::jsonb, $6, $6, $7, $8, $9::jsonb,
        $10::jsonb, $11, $12::jsonb, $13::jsonb,
        $14, $15, $16, $17::jsonb
      )
    `,
		[
			id,
			clientId,
			null,
			input.skipConsent,
			JSON.stringify(input.scopes),
			createdAt,
			input.name,
			input.clientUri ?? null,
			input.contacts ? JSON.stringify(input.contacts) : null,
			JSON.stringify(input.redirectUris),
			tokenEndpointAuthMethod,
			JSON.stringify(input.grantTypes),
			JSON.stringify(input.responseTypes),
			input.public,
			input.type,
			input.requirePkce,
			JSON.stringify({ vegakey_client_id: clientId }),
		],
	);

	return {
		client_id: clientId,
		client_id_issued_at: Math.floor(createdAt.getTime() / 1_000),
		client_name: input.name,
		...(input.clientUri ? { client_uri: input.clientUri } : {}),
		...(input.contacts ? { contacts: [...input.contacts] } : {}),
		disabled: false,
		grant_types: [...input.grantTypes],
		metadata: { vegakey_client_id: clientId },
		public: input.public,
		redirect_uris: [...input.redirectUris],
		require_pkce: input.requirePkce,
		response_types: [...input.responseTypes],
		scope: input.scopes.join(" "),
		skip_consent: input.skipConsent,
		token_endpoint_auth_method: tokenEndpointAuthMethod,
		type: input.type,
	} as RegisteredVegakeyOAuthClient;
}

function randomToken(bytes: number): string {
	return randomBytes(bytes).toString("base64url");
}
