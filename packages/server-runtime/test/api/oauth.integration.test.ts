import { createHash, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateTestAuthDatabase } from "./auth-database";
import { registration } from "./passkey-fixture";
import {
	VEGAKEY_IDENTITY_SCOPES,
	type VegakeyAuth,
	createAuthPool,
	createVegakeyAuth,
	createTrackedJwtAssertion,
} from "../../src/api/auth";

const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim() ?? "";
const VEGAKEY_API_ORIGIN = "http://127.0.0.1:8788";
const apiAudience = `${VEGAKEY_API_ORIGIN}/api`;

describe.skipIf(!testDatabaseUrl)("Better Auth OAuth integration", () => {
	let pool: ReturnType<typeof createAuthPool>;
	let auth: VegakeyAuth;
	const clientIds: string[] = [];
	const verificationCodes = new Map<string, string>();

	beforeAll(async () => {
		pool = createAuthPool({
			applicationName: "vegakey-oauth-integration-test",
			connectionString: testDatabaseUrl,
		});
		auth = createVegakeyAuth(
			{
				allowDynamicClientRegistration: true,
				apiAudience: apiAudience,
				baseUrl: VEGAKEY_API_ORIGIN,
				secret: "integration-test-better-auth-secret-32-bytes",
				sendVerificationOTP: async ({ email, otp }) => {
					verificationCodes.set(email, otp);
				},
			},
			pool,
		);
		await pool.query('CREATE SCHEMA IF NOT EXISTS "auth"');
		await migrateTestAuthDatabase(pool, auth);
	});

	afterAll(async () => {
		if (clientIds.length > 0) {
			await pool.query('DELETE FROM "oauthClient" WHERE "clientId" = ANY($1::text[])', [clientIds]);
		}
		await pool.query('DELETE FROM "oauthClient" WHERE "name" LIKE $1', [
			"Vegakey DCR Integration %",
		]);
		await pool.end();
	});

	it("dynamically registers a tracked PKCE identity client and rotates its refresh tokens", async () => {
		const metadata = await auth.handler(
			new Request(`${VEGAKEY_API_ORIGIN}/api/auth/.well-known/oauth-authorization-server`),
		);
		expect(metadata.status).toBe(200);
		const metadataBody = (await metadata.json()) as Record<string, unknown>;
		expect(metadataBody).toMatchObject({
			registration_endpoint: `${VEGAKEY_API_ORIGIN}/api/auth/oauth2/register`,
			scopes_supported: [...VEGAKEY_IDENTITY_SCOPES],
		});
		expect(metadataBody.authorization_response_iss_parameter_supported).toBeUndefined();

		const rejectedScope = await auth.registerDynamicOAuthClient(
			dynamicRegistrationRequest({
				client_name: `Rejected Scope ${randomUUID()}`,
				scope: "unknown:scope",
			}),
		);
		expect(rejectedScope.status).toBe(400);
		await expect(rejectedScope.json()).resolves.toMatchObject({ error: "invalid_scope" });

		const registered = await auth.registerDynamicOAuthClient(
			dynamicRegistrationRequest({ client_name: `Vegakey DCR Integration ${randomUUID()}` }),
		);
		expect(registered.status).toBe(201);
		const client = (await registered.json()) as {
			client_id: string;
			client_secret?: string;
			public: boolean;
			scope: string;
			token_endpoint_auth_method: string;
		};
		if (!client.client_id) throw new Error("Dynamic registration did not return a client ID.");
		clientIds.push(client.client_id);
		expect(client).toMatchObject({
			public: true,
			scope: VEGAKEY_IDENTITY_SCOPES.join(" "),
			token_endpoint_auth_method: "none",
		});
		expect(client.client_secret).toBeUndefined();
		const storedClient = await pool.query<{
			clientSecret: string | null;
			metadata: Record<string, unknown>;
			public: boolean;
			scopes: string[];
		}>(
			'SELECT "clientSecret", "metadata", "public", "scopes" FROM "oauthClient" WHERE "clientId" = $1',
			[client.client_id],
		);
		expect(storedClient.rows[0]).toMatchObject({
			clientSecret: null,
			metadata: { vegakey_client_id: client.client_id },
			public: true,
			scopes: [...VEGAKEY_IDENTITY_SCOPES],
		});

		const invalidScopeQuery = new URLSearchParams({
			client_id: client.client_id,
			code_challenge: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
			code_challenge_method: "S256",
			redirect_uri: "http://127.0.0.1:6274/oauth/callback",
			response_type: "code",
			scope: "unknown:scope",
			state: "invalid-scope-state",
		});
		const invalidScope = await auth.handler(
			new Request(`${VEGAKEY_API_ORIGIN}/api/auth/oauth2/authorize?${invalidScopeQuery}`),
		);
		expect(invalidScope.status).toBe(302);
		const invalidScopeLocation = invalidScope.headers.get("location");
		if (!invalidScopeLocation) throw new Error("Invalid-scope redirect was not returned.");
		expect(Object.fromEntries(new URL(invalidScopeLocation).searchParams)).toMatchObject({
			error: "invalid_scope",
			iss: `${VEGAKEY_API_ORIGIN}/api/auth`,
			state: "invalid-scope-state",
		});
		const email = `pkce-${randomUUID()}@example.test`;

		try {
			const sent = await auth.handler(
				new Request(`${VEGAKEY_API_ORIGIN}/api/auth/email-otp/send-verification-otp`, {
					body: JSON.stringify({ email, type: "sign-in" }),
					headers: { "content-type": "application/json", origin: VEGAKEY_API_ORIGIN },
					method: "POST",
				}),
			);
			expect(sent.status).toBe(200);
			const otp = verificationCodes.get(email);
			expect(otp).toMatch(/^\d{6}$/);
			const verified = await auth.handler(
				new Request(`${VEGAKEY_API_ORIGIN}/api/auth/sign-in/email-otp`, {
					body: JSON.stringify({ email, name: "Vegakey PKCE Test", otp }),
					headers: { "content-type": "application/json", origin: VEGAKEY_API_ORIGIN },
					method: "POST",
				}),
			);
			expect(verified.status).toBe(200);
			const cookie = sessionCookie(verified);
			expect(cookie).not.toBe("");
			const identity = await auth.api.getSession({ headers: new Headers({ cookie }) });
			expect(identity?.user).toMatchObject({ email, emailVerified: true });

			// The production auth instance includes the pinned passkey plugin and
			// persists the credential on this exact email-authenticated identity.
			const passkeyOptions = await auth.handler(
				new Request(`${VEGAKEY_API_ORIGIN}/api/auth/passkey/generate-register-options`, {
					headers: { cookie, origin: VEGAKEY_API_ORIGIN },
				}),
			);
			expect(passkeyOptions.status).toBe(200);
			const creationOptions = (await passkeyOptions.json()) as { challenge: string };
			const challengeCookie = sessionCookie(passkeyOptions);
			const passkeyBody = {
				response: registration(creationOptions.challenge, {
					origin: VEGAKEY_API_ORIGIN,
					rp: new URL(VEGAKEY_API_ORIGIN).hostname,
				}),
				name: "Integration passkey",
			};
			const verifyPasskey = () =>
				auth.handler(
					new Request(`${VEGAKEY_API_ORIGIN}/api/auth/passkey/verify-registration`, {
						method: "POST",
						body: JSON.stringify(passkeyBody),
						headers: {
							cookie: `${cookie}; ${challengeCookie}`,
							origin: VEGAKEY_API_ORIGIN,
							"content-type": "application/json",
						},
					}),
				);
			const attempts = await Promise.all([verifyPasskey(), verifyPasskey()]);
			expect(attempts.filter((response) => response.ok)).toHaveLength(1);
			const storedPasskey = await pool.query(
				'SELECT "userId", "name" FROM "passkey" WHERE "userId" = $1',
				[identity!.user.id],
			);
			expect(storedPasskey.rows).toEqual([
				{ userId: identity!.user.id, name: "Integration passkey" },
			]);

			const verifier =
				"pkce-verifier-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
			const challenge = createHash("sha256").update(verifier).digest("base64url");
			const scope = VEGAKEY_IDENTITY_SCOPES.join(" ");
			const authorizeQuery = new URLSearchParams({
				client_id: client.client_id,
				code_challenge: challenge,
				code_challenge_method: "S256",
				redirect_uri: "http://127.0.0.1:6274/oauth/callback",
				resource: apiAudience,
				response_type: "code",
				scope,
				state: "pkce-integration-state",
			});
			const authorize = await auth.handler(
				new Request(`${VEGAKEY_API_ORIGIN}/api/auth/oauth2/authorize?${authorizeQuery}`, {
					headers: { cookie },
				}),
			);
			expect(authorize.status).toBe(302);
			const consentLocation = authorize.headers.get("location");
			if (!consentLocation) throw new Error("Consent redirect was not returned.");
			const oauthQuery = new URL(consentLocation, VEGAKEY_API_ORIGIN).searchParams.toString();

			const consent = await auth.handler(
				new Request(`${VEGAKEY_API_ORIGIN}/api/auth/oauth2/consent`, {
					body: JSON.stringify({ accept: true, oauth_query: oauthQuery }),
					headers: { cookie, "content-type": "application/json", origin: VEGAKEY_API_ORIGIN },
					method: "POST",
				}),
			);
			expect(consent.status).toBe(200);
			const consentBody = (await consent.json()) as { url: string };
			const consentRedirect = new URL(consentBody.url);
			expect(consentRedirect.searchParams.get("iss")).toBe(`${VEGAKEY_API_ORIGIN}/api/auth`);
			expect(consentRedirect.searchParams.get("state")).toBe("pkce-integration-state");
			const code = consentRedirect.searchParams.get("code");
			if (!code) throw new Error("Authorization code was not returned.");

			const token = await auth.handler(
				formRequest("/oauth2/token", {
					client_id: client.client_id,
					code,
					code_verifier: verifier,
					grant_type: "authorization_code",
					redirect_uri: "http://127.0.0.1:6274/oauth/callback",
					resource: apiAudience,
				}),
			);
			expect(token.status).toBe(200);
			const tokenBody = (await token.json()) as {
				access_token: string;
				refresh_token: string;
			};
			expect(tokenBody.refresh_token).toMatch(/^vegakey_rt_/);
			const accessTokenPayload = decodeJwtPayload(tokenBody.access_token);
			const issuedAt = numberClaim(accessTokenPayload, "iat");
			const expiresAt = numberClaim(accessTokenPayload, "exp");
			expect(expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1_000));
			expect(expiresAt - issuedAt).toBeGreaterThan(0);
			expect(expiresAt - issuedAt).toBeLessThanOrEqual(15 * 60);
			await expect(
				createTrackedJwtAssertion(pool, apiAudience)(accessTokenPayload),
			).resolves.toBeUndefined();

			const refreshed = await auth.handler(
				formRequest("/oauth2/token", {
					client_id: client.client_id,
					grant_type: "refresh_token",
					refresh_token: tokenBody.refresh_token,
					resource: apiAudience,
				}),
			);
			expect(refreshed.status).toBe(200);
			const refreshedBody = (await refreshed.json()) as { refresh_token: string };
			expect(refreshedBody.refresh_token).toMatch(/^vegakey_rt_/);
			expect(refreshedBody.refresh_token).not.toBe(tokenBody.refresh_token);

			const replay = await auth.handler(
				formRequest("/oauth2/token", {
					client_id: client.client_id,
					grant_type: "refresh_token",
					refresh_token: tokenBody.refresh_token,
					resource: apiAudience,
				}),
			);
			expect(replay.status).toBe(400);
		} finally {
			await pool.query('DELETE FROM "user" WHERE "email" = $1', [email]);
			verificationCodes.delete(email);
		}
	}, 30_000);
});

function dynamicRegistrationRequest(
	overrides: { readonly client_name?: string; readonly scope?: string } = {},
): Request {
	return new Request(`${VEGAKEY_API_ORIGIN}/api/auth/oauth2/register`, {
		body: JSON.stringify({
			client_name: "Vegakey Dynamic Identity Client",
			grant_types: ["authorization_code", "refresh_token"],
			redirect_uris: ["http://127.0.0.1:6274/oauth/callback"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
			type: "native",
			...overrides,
		}),
		headers: { "content-type": "application/json" },
		method: "POST",
	});
}

function formRequest(path: string, body: Readonly<Record<string, string>>): Request {
	return new Request(`${VEGAKEY_API_ORIGIN}/api/auth${path}`, {
		body: new URLSearchParams(body),
		headers: { "content-type": "application/x-www-form-urlencoded" },
		method: "POST",
	});
}

function sessionCookie(response: Response): string {
	const values = response.headers.getSetCookie?.() ?? [response.headers.get("set-cookie") ?? ""];
	return values
		.map((value) => value.split(";", 1)[0] ?? "")
		.filter(Boolean)
		.join("; ");
}

function decodeJwtPayload(token: string): Record<string, unknown> {
	const payload = token.split(".")[1];
	if (!payload) throw new Error("Access token is not a JWT.");
	return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
}

function numberClaim(payload: Record<string, unknown>, claim: string): number {
	const value = payload[claim];
	if (typeof value !== "number") throw new Error(`Access token has no numeric ${claim} claim.`);
	return value;
}
