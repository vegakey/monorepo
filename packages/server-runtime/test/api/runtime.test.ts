import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";

import { resolveApiRuntimeConfig } from "../../src/api/runtime";

const production = {
	NODE_ENV: "production",
	RESEND_API_KEY: "re_runtime_test",
	RESEND_FROM_EMAIL: "Vegakey <vegakey@example.test>",
	VEGAKEY_API_ORIGIN: "https://api.vegakey.example",
	VEGAKEY_ACCOUNT_ORIGIN: "https://account.vegakey.example",
	VEGAKEY_PLAYGROUND_ORIGIN: "https://playground.vegakey.example",
	BETTER_AUTH_SECRET: "a-production-secret-that-is-at-least-thirty-two-bytes",
	DATABASE_URL: "postgres://vegakey:vegakey@db.example:5432/vegakey",
};

describe("account runtime configuration", () => {
	it("defaults to a fixed seven-day identity lifetime and accepts a configured deadline", () => {
		expect(resolveApiRuntimeConfig(production).sessionExpiresIn).toBe(604_800);
		expect(
			resolveApiRuntimeConfig({ ...production, VEGAKEY_ACCOUNT_SESSION_TTL_SECONDS: "3600" })
				.sessionExpiresIn,
		).toBe(3600);
		expect(
			resolveApiRuntimeConfig({ ...production, VEGAKEY_ACCOUNT_SESSION_TTL_SECONDS: "31536000" })
				.sessionExpiresIn,
		).toBe(31_536_000);
	});

	it.each(["0", "-1", "1.5", "NaN", "Infinity", "31536001", "9007199254740992", "invalid"])(
		"rejects an invalid identity session lifetime: %s",
		(value) => {
			expect(() =>
				resolveApiRuntimeConfig({ ...production, VEGAKEY_ACCOUNT_SESSION_TTL_SECONDS: value }),
			).toThrow(/VEGAKEY_ACCOUNT_SESSION_TTL_SECONDS/);
		},
	);
	it("shares the Portless local RP between configured account and playground origins", () => {
		const config = resolveApiRuntimeConfig({
			...production,
			NODE_ENV: "development",
			VEGAKEY_API_ORIGIN: "http://127.0.0.1:8788",
			VEGAKEY_ACCOUNT_ORIGIN: "https://account.vegakey.localhost",
			VEGAKEY_PLAYGROUND_ORIGIN: "https://playground.vegakey.localhost",
		});
		expect(config.accountPasskeyRPID).toBe("vegakey.localhost");
		expect(config.accountPasskeyOrigins).toHaveLength(2);
	});

	it("requires an explicit shared RP for public sibling hosts and rejects invalid RP configuration", () => {
		expect(resolveApiRuntimeConfig(production).accountPasskeyOrigins).toEqual([
			production.VEGAKEY_ACCOUNT_ORIGIN,
		]);
		expect(
			resolveApiRuntimeConfig({ ...production, VEGAKEY_ACCOUNT_PASSKEY_RP_ID: "vegakey.example" })
				.accountPasskeyOrigins,
		).toHaveLength(2);
		expect(() =>
			resolveApiRuntimeConfig({ ...production, VEGAKEY_ACCOUNT_PASSKEY_RP_ID: "unrelated.test" }),
		).toThrow();
	});
	it("derives explicit account browser origins without legacy service configuration", () => {
		const config = resolveApiRuntimeConfig(production);
		expect(config).toMatchObject({
			apiOrigin: production.VEGAKEY_API_ORIGIN,
			accountOrigin: production.VEGAKEY_ACCOUNT_ORIGIN,
			debug: false,
			allowDynamicClientRegistration: false,
		});
		expect(config.allowedOrigins).toEqual(
			expect.arrayContaining([
				production.VEGAKEY_API_ORIGIN,
				production.VEGAKEY_ACCOUNT_ORIGIN,
				production.VEGAKEY_PLAYGROUND_ORIGIN,
			]),
		);
		expect(config.allowedOrigins).not.toContain("*");
		expect(config.allowedHosts).toContain("api.vegakey.example");
		expect(config).not.toHaveProperty("approvalSecret");
		expect(config).not.toHaveProperty("mcpOrigin");
	});

	it.each([
		{ VEGAKEY_API_DEBUG: "true" },
		{ VEGAKEY_API_ORIGIN: "http://api.vegakey.example" },
		{ VEGAKEY_ACCOUNT_ORIGIN: "http://account.vegakey.example" },
		{ VEGAKEY_PLAYGROUND_ORIGIN: "https://playground.vegakey.example/unsafe-path" },
		{ VEGAKEY_ACCOUNT_ORIGIN: "https://user:secret@account.vegakey.example" },
		{ VEGAKEY_API_ALLOWED_HOSTS: "*" },
		{ VEGAKEY_API_ALLOWED_ORIGINS: "https://*.vegakey.example" },
	])("rejects insecure production configuration %j", (override) => {
		expect(() => resolveApiRuntimeConfig({ ...production, ...override })).toThrow();
	});

	it.each([
		{ RESEND_API_KEY: undefined, RESEND_FROM_EMAIL: undefined },
		{ RESEND_API_KEY: "", RESEND_FROM_EMAIL: "" },
		{ RESEND_API_KEY: "", RESEND_FROM_EMAIL: production.RESEND_FROM_EMAIL },
		{ RESEND_API_KEY: production.RESEND_API_KEY, RESEND_FROM_EMAIL: "" },
	])("requires complete public email delivery configuration: %j", (override) => {
		expect(() => resolveApiRuntimeConfig({ ...production, ...override })).toThrow(/RESEND/);
	});

	it("requires a database and a strong auth secret", () => {
		expect(() => resolveApiRuntimeConfig({ ...production, DATABASE_URL: "" })).toThrow();
		expect(() => resolveApiRuntimeConfig({ ...production, BETTER_AUTH_SECRET: "short" })).toThrow();
	});
	it("rejects empty and published placeholder secrets for production and public APIs", () => {
		for (const NODE_ENV of ["production", "development", undefined]) {
			for (const BETTER_AUTH_SECRET of ["", "replace-with-at-least-32-random-characters"]) {
				expect(() =>
					resolveApiRuntimeConfig({ ...production, NODE_ENV, BETTER_AUTH_SECRET }),
				).toThrow(/BETTER_AUTH_SECRET/);
			}
		}
		const generated = randomBytes(32).toString("hex");
		expect(
			resolveApiRuntimeConfig({ ...production, BETTER_AUTH_SECRET: generated }).authSecret,
		).toBe(generated);
	});

	it("allows debug only on local development origins", () => {
		const config = resolveApiRuntimeConfig({
			DATABASE_URL: "postgres://vegakey:vegakey@127.0.0.1:5432/vegakey",
			BETTER_AUTH_SECRET: production.BETTER_AUTH_SECRET,
			VEGAKEY_API_ORIGIN: "http://127.0.0.1:8788",
			VEGAKEY_ACCOUNT_ORIGIN: "http://127.0.0.1:4174",
			VEGAKEY_API_DEBUG: "true",
		});
		expect(config.debug).toBe(true);
		expect(config.allowedOrigins).toContain("http://127.0.0.1:4174");
		expect(() =>
			resolveApiRuntimeConfig({
				...production,
				NODE_ENV: "development",
				VEGAKEY_API_DEBUG: "true",
			}),
		).toThrow();
	});
});
