import { describe, expect, it, vi } from "vitest";

import {
	createAuthPool,
	createVegakeyAuth,
	registerTrackedDynamicOAuthClient,
} from "../../src/api/auth/auth";
import { VEGAKEY_IDENTITY_SCOPES } from "../../src/api/auth/config";

const VEGAKEY_API_ORIGIN = "http://127.0.0.1:8788";

describe("dynamic OAuth client registration tracking", () => {
	it("disables raw password signup before any database access", async () => {
		const pool = createAuthPool({
			connectionString: "postgres://vegakey:vegakey@127.0.0.1:1/vegakey",
			connectionTimeoutMillis: 50,
		});
		const query = vi.spyOn(pool, "query");
		try {
			const auth = createVegakeyAuth(
				{
					baseUrl: VEGAKEY_API_ORIGIN,
					apiAudience: `${VEGAKEY_API_ORIGIN}/api`,
					secret: "signup-test-secret-that-is-at-least-32-bytes",
				},
				pool,
			);
			const response = await auth.handler(
				new Request(`${VEGAKEY_API_ORIGIN}/api/auth/sign-up/email`, {
					method: "POST",
					headers: { "content-type": "application/json", origin: VEGAKEY_API_ORIGIN },
					body: JSON.stringify({
						email: "unverified@example.test",
						name: "Unverified",
						password: "long-enough-password",
					}),
				}),
			);
			expect(response.status).toBe(404);
			expect(query).not.toHaveBeenCalled();
		} finally {
			await pool.end();
		}
	});

	it("uses secure Lax cookies for an account UI on a sibling subdomain", async () => {
		const pool = createAuthPool({
			connectionString: "postgres://vegakey:vegakey@127.0.0.1:1/vegakey",
			connectionTimeoutMillis: 50,
		});
		try {
			const auth = createVegakeyAuth(
				{
					apiAudience: "https://api.dev.example.org/api",
					baseUrl: "https://api.dev.example.org",
					trustedOrigins: ["https://account.example.org"],
					secret: "cookie-test-secret-that-is-at-least-32-bytes",
				},
				pool,
			);
			const context = (await auth.$context) as {
				authCookies: {
					sessionToken: {
						attributes: { sameSite?: string; secure?: boolean; httpOnly?: boolean; path?: string };
					};
				};
			};

			expect(context.authCookies.sessionToken.attributes).toMatchObject({
				sameSite: "lax",
				secure: true,
				httpOnly: true,
				path: "/",
			});
		} finally {
			await pool.end();
		}
	});

	it("advertises public PKCE token auth while keeping DCR disabled", async () => {
		const pool = createAuthPool({
			connectionString: "postgres://vegakey:vegakey@127.0.0.1:1/vegakey",
			connectionTimeoutMillis: 50,
		});
		try {
			const auth = createVegakeyAuth(
				{
					apiAudience: `${VEGAKEY_API_ORIGIN}/api`,
					baseUrl: VEGAKEY_API_ORIGIN,
					secret: "metadata-test-secret-that-is-at-least-32-bytes",
				},
				pool,
			);
			const response = await auth.handler(
				new Request(`${VEGAKEY_API_ORIGIN}/api/auth/.well-known/oauth-authorization-server`),
			);
			const metadata = (await response.json()) as {
				authorization_response_iss_parameter_supported?: boolean;
				registration_endpoint?: string;
				token_endpoint_auth_methods_supported?: string[];
			};

			expect(response.status).toBe(200);
			expect(metadata.authorization_response_iss_parameter_supported).toBeUndefined();
			expect(metadata.registration_endpoint).toBeUndefined();
			expect(metadata.token_endpoint_auth_methods_supported).toContain("none");
			expect((await auth.registerDynamicOAuthClient(registrationRequest())).status).toBe(403);
		} finally {
			await pool.end();
		}
	});

	it("advertises the DCR endpoint with identity scopes when enabled", async () => {
		const pool = createAuthPool({
			connectionString: "postgres://vegakey:vegakey@127.0.0.1:1/vegakey",
			connectionTimeoutMillis: 50,
		});
		try {
			const auth = createVegakeyAuth(
				{
					allowDynamicClientRegistration: true,
					apiAudience: `${VEGAKEY_API_ORIGIN}/api`,
					baseUrl: VEGAKEY_API_ORIGIN,
					secret: "metadata-test-secret-that-is-at-least-32-bytes",
				},
				pool,
			);
			const response = await auth.handler(
				new Request(`${VEGAKEY_API_ORIGIN}/api/auth/.well-known/oauth-authorization-server`),
			);
			const metadata = (await response.json()) as {
				authorization_response_iss_parameter_supported?: boolean;
				registration_endpoint?: string;
				scopes_supported?: string[];
				token_endpoint_auth_methods_supported?: string[];
			};

			expect(response.status).toBe(200);
			expect(metadata.authorization_response_iss_parameter_supported).toBeUndefined();
			expect(metadata.registration_endpoint).toBe(`${VEGAKEY_API_ORIGIN}/api/auth/oauth2/register`);
			expect(metadata.scopes_supported).toEqual([...VEGAKEY_IDENTITY_SCOPES]);
			expect(metadata.token_endpoint_auth_methods_supported).toContain("none");
		} finally {
			await pool.end();
		}
	});

	it("rejects registration without invoking Better Auth when the feature is off", async () => {
		const handler = vi.fn();
		const query = vi.fn();
		const response = await registerTrackedDynamicOAuthClient(
			handler,
			{ query } as never,
			registrationRequest(),
			false,
		);

		expect(response.status).toBe(403);
		await expect(response.json()).resolves.toMatchObject({ error: "access_denied" });
		expect(handler).not.toHaveBeenCalled();
		expect(query).not.toHaveBeenCalled();
	});

	it("tracks and normalizes a successful public registration before returning its client id", async () => {
		const handler = vi.fn().mockResolvedValue(Response.json({ client_id: "dynamic_client_1" }));
		const query = vi.fn().mockResolvedValue({ rowCount: 1, rows: [] });
		const response = await registerTrackedDynamicOAuthClient(
			handler,
			{ query } as never,
			registrationRequest(),
			true,
		);

		expect(response.status).toBe(201);
		await expect(response.json()).resolves.toEqual({ client_id: "dynamic_client_1" });
		expect(String(query.mock.calls[0]?.[0])).toContain(
			"jsonb_build_object('vegakey_client_id', \"clientId\")",
		);
		expect(query.mock.calls[0]?.[1]).toEqual(["dynamic_client_1"]);
	});

	it("passes Better Auth validation errors through without touching the database", async () => {
		const handler = vi
			.fn()
			.mockResolvedValue(Response.json({ error: "invalid_scope" }, { status: 400 }));
		const query = vi.fn();
		const response = await registerTrackedDynamicOAuthClient(
			handler,
			{ query } as never,
			registrationRequest(),
			true,
		);

		expect(response.status).toBe(400);
		await expect(response.json()).resolves.toEqual({ error: "invalid_scope" });
		expect(query).not.toHaveBeenCalled();
	});

	it("deletes the new client when tracking cannot be completed", async () => {
		const handler = vi
			.fn()
			.mockResolvedValue(Response.json({ client_id: "dynamic_client_orphan" }, { status: 201 }));
		const query = vi
			.fn()
			.mockResolvedValueOnce({ rowCount: 0, rows: [] })
			.mockResolvedValueOnce({ rowCount: 1, rows: [] });
		const response = await registerTrackedDynamicOAuthClient(
			handler,
			{ query } as never,
			registrationRequest(),
			true,
		);

		expect(response.status).toBe(500);
		await expect(response.json()).resolves.toMatchObject({ error: "server_error" });
		expect(String(query.mock.calls[1]?.[0])).toContain('DELETE FROM "oauthClient"');
		expect(query.mock.calls[1]?.[1]).toEqual(["dynamic_client_orphan"]);
	});
});

function registrationRequest(): Request {
	return new Request(`${VEGAKEY_API_ORIGIN}/api/auth/oauth2/register`, {
		body: JSON.stringify({ redirect_uris: ["https://client.example/oauth/callback"] }),
		headers: { "content-type": "application/json" },
		method: "POST",
	});
}
