import { describe, expect, it } from "vitest";
import { resolveVegakeyAuthConfig } from "../../src/api/auth/config";

const config = {
	baseUrl: "https://api.example.test",
	apiAudience: "https://api.example.test/api",
	secret: "fixed-identity-test-secret-at-least-32-bytes",
};

describe("fixed identity session configuration", () => {
	it("uses seven days by default while preserving independent OAuth token lifetimes", () => {
		expect(resolveVegakeyAuthConfig(config)).toMatchObject({
			sessionExpiresIn: 604_800,
			accessTokenExpiresIn: 900,
		});
		expect(
			resolveVegakeyAuthConfig({ ...config, sessionExpiresIn: 60, accessTokenExpiresIn: 120 }),
		).toMatchObject({ sessionExpiresIn: 60, accessTokenExpiresIn: 120 });
		expect(
			resolveVegakeyAuthConfig({ ...config, sessionExpiresIn: 31_536_000 }).sessionExpiresIn,
		).toBe(31_536_000);
	});

	it.each([0, -1, 0.5, NaN, Infinity, 31_536_001, Number.MAX_SAFE_INTEGER + 1])(
		"rejects invalid programmatic lifetimes: %s",
		(sessionExpiresIn) => {
			expect(() => resolveVegakeyAuthConfig({ ...config, sessionExpiresIn })).toThrow(
				/sessionExpiresIn/,
			);
		},
	);
});
