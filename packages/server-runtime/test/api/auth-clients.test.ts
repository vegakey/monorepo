import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";

import { VEGAKEY_IDENTITY_SCOPES, preRegisterBrowserOAuthClient } from "../../src/api/auth";

describe("browser OAuth client bootstrap", () => {
	it("stores a public identity client with PKCE and no secret", async () => {
		const query = vi.fn().mockResolvedValue({ rowCount: 1, rows: [] });
		const client = await preRegisterBrowserOAuthClient(
			{ query } as unknown as Pick<Pool, "query">,
			{
				clientId: "vegakey_browser_account",
				clientUri: "https://account.example",
				name: "Account",
				redirectUri: "https://account.example/oauth/callback",
			},
		);

		expect(client).toMatchObject({
			client_id: "vegakey_browser_account",
			grant_types: ["authorization_code", "refresh_token"],
			metadata: { vegakey_client_id: "vegakey_browser_account" },
			public: true,
			require_pkce: true,
			scope: VEGAKEY_IDENTITY_SCOPES.join(" "),
			skip_consent: false,
			token_endpoint_auth_method: "none",
			type: "web",
		});
		expect(client.client_secret).toBeUndefined();
		const parameters = query.mock.calls[0]?.[1] as unknown[];
		expect(parameters[2]).toBeNull();
		expect(JSON.parse(String(parameters[4]))).toEqual([...VEGAKEY_IDENTITY_SCOPES]);
	});

	it.each(["http://attacker.example/callback", "https://account.example/callback#fragment"])(
		"rejects an unsafe redirect before persisting it: %s",
		async (redirectUri) => {
			const query = vi.fn();
			await expect(
				preRegisterBrowserOAuthClient({ query } as unknown as Pick<Pool, "query">, {
					clientUri: "https://account.example",
					name: "Account",
					redirectUri,
				}),
			).rejects.toThrow(/HTTPS/);
			expect(query).not.toHaveBeenCalled();
		},
	);
});
