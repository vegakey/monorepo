import type { ResourceServerMetadata } from "@better-auth/oauth-provider";
import {
	oauthProviderResourceClient,
	type VerifyAccessTokenRemote,
} from "@better-auth/oauth-provider/resource-client";
import type { JWTPayload } from "better-auth";
import type { Pool } from "pg";

import { normalizeResourceIdentifier } from "./config";

export interface ResourceTokenVerifierConfig {
	issuer: string;
	audience: string;
	jwksUrl: string;
	resourceMetadataUrl?: string;
	remoteVerify?: VerifyAccessTokenRemote;
	assertActive?: ((payload: JWTPayload) => Promise<void>) | undefined;
}

export interface VerifiedResourceToken {
	payload: JWTPayload;
	scopes: string[];
	subject?: string;
	clientId?: string;
}

export interface ResourceTokenVerifier {
	readonly audience: string;
	verify(
		token: string | undefined,
		requiredScopes?: readonly string[],
	): Promise<VerifiedResourceToken>;
}

function stringClaim(payload: JWTPayload, key: string): string | undefined {
	const value = payload[key];
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function tokenScopes(payload: JWTPayload): string[] {
	const scope = stringClaim(payload, "scope");
	if (scope) return [...new Set(scope.split(/\s+/).filter(Boolean))];

	const scopes = payload.scopes;
	return Array.isArray(scopes)
		? [...new Set(scopes.filter((value): value is string => typeof value === "string"))]
		: [];
}

/**
 * Creates a verifier for one stable resource audience. Better Auth performs
 * JOSE verification and enforces issuer, audience, expiry, and every requested
 * scope. Optional introspection can additionally enforce immediate revocation.
 */
export function createResourceTokenVerifier(
	config: ResourceTokenVerifierConfig,
): ResourceTokenVerifier {
	const issuer = normalizeResourceIdentifier(config.issuer, "issuer");
	const audience = normalizeResourceIdentifier(config.audience, "audience");
	const jwksUrl = normalizeResourceIdentifier(config.jwksUrl, "jwksUrl");
	const resourceMetadataUrl = config.resourceMetadataUrl
		? normalizeResourceIdentifier(config.resourceMetadataUrl, "resourceMetadataUrl")
		: undefined;
	const verifyAccessToken = oauthProviderResourceClient().getActions().verifyAccessToken;

	return {
		audience,
		async verify(token, requiredScopes = []) {
			const payload = await verifyAccessToken(token, {
				verifyOptions: { audience, issuer },
				jwksUrl,
				scopes: [...requiredScopes],
				...(config.remoteVerify ? { remoteVerify: config.remoteVerify } : {}),
				...(resourceMetadataUrl
					? { resourceMetadataMappings: { [audience]: resourceMetadataUrl } }
					: {}),
			});
			await config.assertActive?.(payload);

			const subject = stringClaim(payload, "sub");
			const clientId = stringClaim(payload, "client_id") ?? stringClaim(payload, "azp");
			const verified: VerifiedResourceToken = {
				payload,
				scopes: tokenScopes(payload),
			};

			if (subject) verified.subject = subject;
			if (clientId) verified.clientId = clientId;
			return verified;
		},
	};
}

/** Rejects untracked, expired, or revoked resource JWTs using Vegakey's auth-side registry. */
export function createTrackedJwtAssertion(
	pool: Pick<Pool, "query">,
	resource: string,
): (payload: JWTPayload) => Promise<void> {
	return async (payload) => {
		const jti = stringClaim(payload, "jti");
		const clientId = stringClaim(payload, "client_id") ?? stringClaim(payload, "azp");
		const sessionId = stringClaim(payload, "sid") ?? null;
		if (!jti || !clientId) throw new Error("The access token is not tracked by Vegakey.");
		const active = await pool.query(
			`
        SELECT 1
        FROM "auth"."vegakey_jwt_access_tokens" token
        INNER JOIN "auth"."oauthClient" client
          ON client."clientId" = token."client_id"
        WHERE token."jti" = $1
          AND token."client_id" = $2
          AND token."resource" = $3
          AND token."revoked_at" IS NULL
          AND token."expires_at" > now()
          AND COALESCE(client."disabled", false) = false
          AND (
            $4::text IS NULL OR EXISTS (
              SELECT 1 FROM "auth"."session" session
              WHERE session."id" = $4 AND session."expiresAt" > now()
            )
          )
        LIMIT 1
      `,
			[jti, clientId, resource, sessionId],
		);
		if (!active.rowCount) throw new Error("The access token is revoked or inactive.");
	};
}

export function bearerTokenFromHeaders(headers: Headers): string | undefined {
	const authorization = headers.get("authorization");
	if (!authorization) return undefined;

	const match = /^Bearer[ \t]+([^\s,]+)$/i.exec(authorization);
	return match?.[1];
}

export interface ProtectedResourceMetadataConfig {
	resource: string;
	authorizationServer: string;
	scopes: readonly string[];
	resourceName?: string;
	resourceDocumentation?: string;
}

/** Creates RFC 9728 metadata through Better Auth's resource-client helper. */
export async function createProtectedResourceMetadata(
	config: ProtectedResourceMetadataConfig,
): Promise<ResourceServerMetadata> {
	const resource = normalizeResourceIdentifier(config.resource, "resource");
	const authorizationServer = normalizeResourceIdentifier(
		config.authorizationServer,
		"authorizationServer",
	);

	const overrides: ResourceServerMetadata = {
		resource,
		authorization_servers: [authorizationServer],
		scopes_supported: [...config.scopes],
		bearer_methods_supported: ["header"],
	};

	if (config.resourceName) overrides.resource_name = config.resourceName;
	if (config.resourceDocumentation) {
		overrides.resource_documentation = normalizeResourceIdentifier(
			config.resourceDocumentation,
			"resourceDocumentation",
		);
	}

	return oauthProviderResourceClient()
		.getActions()
		.getProtectedResourceMetadata(overrides, {
			externalScopes: [...config.scopes],
		});
}

export function protectedResourceMetadataResponse(metadata: ResourceServerMetadata): Response {
	return Response.json(metadata, {
		headers: {
			"cache-control": "public, max-age=300",
			"content-type": "application/json; charset=utf-8",
		},
	});
}
