import { describe, expect, test } from "bun:test";
import { deploymentSecrets, developmentConfig } from "./config";

const deployment = {
	VEGAKEY_DEVELOPMENT_DOMAIN: "dev.example.org",
	VEGAKEY_DEVELOPMENT_REGION: "test-region",
	VEGAKEY_DEPLOY_SERVICE_PREFIX: "example",
};

describe("developer deployment boundary", () => {
	test("requires private hosting settings instead of targeting an existing deployment", () => {
		expect(() => developmentConfig({})).toThrow("VEGAKEY_DEVELOPMENT_DOMAIN");
		expect(() =>
			developmentConfig({ VEGAKEY_DEVELOPMENT_DOMAIN: deployment.VEGAKEY_DEVELOPMENT_DOMAIN }),
		).toThrow("VEGAKEY_DEVELOPMENT_REGION");
		const config = developmentConfig(deployment);
		expect(config.servicePrefix).toBe("example");
		expect(config.origins.account).toBe("https://account.example.org");
		expect(config.origins.api).toBe("https://api.dev.example.org");
		expect(config.origins.playground).toBe("https://playground.example.org");
		expect(config.origins.docs).toBe("https://docs.example.org");
		expect(config.passkeyRPID).toBe("example.org");
	});
	test("requires a private service prefix that produces valid internal hostnames", () => {
		for (const prefix of [undefined, "", "bad.name", "-bad", "bad-", "a".repeat(41)]) {
			expect(() =>
				developmentConfig({ ...deployment, VEGAKEY_DEPLOY_SERVICE_PREFIX: prefix }),
			).toThrow("VEGAKEY_DEPLOY_SERVICE_PREFIX");
		}
	});
	test("derives all default origins and the passkey RP from a custom development domain", () => {
		const config = developmentConfig(deployment);
		expect(config.passkeyRPID).toBe("example.org");
		expect(config.origins).toEqual({
			installer: "https://example.org",
			api: "https://api.dev.example.org",
			account: "https://account.example.org",
			playground: "https://playground.example.org",
			docs: "https://docs.example.org",
			surfpool: "https://surfpool.dev.example.org",
		});
		expect(
			developmentConfig({
				...deployment,
				VEGAKEY_DEVELOPMENT_DOMAIN: "dev.example.org",
				VEGAKEY_PLAYGROUND_ORIGIN: "https://demo.example.org",
			}).origins.playground,
		).toBe("https://demo.example.org");
		expect(() =>
			developmentConfig({
				...deployment,
				VEGAKEY_DEVELOPMENT_DOMAIN: "dev.example.org",
				VEGAKEY_PLAYGROUND_ORIGIN: "https://playground.other.org",
			}),
		).toThrow(/parent passkey RP/);
	});
	test("requires a trusted HTTPS playground under the same passkey RP", () => {
		for (const origin of [
			"http://playground.example.org",
			"https://attacker.test",
			"https://playground.example.org/path",
		]) {
			expect(() =>
				developmentConfig({ ...deployment, VEGAKEY_PLAYGROUND_ORIGIN: origin }),
			).toThrow();
		}
	});
	test("keeps a local playground origin separate from its deployment override", () => {
		const env = {
			...deployment,
			VEGAKEY_PLAYGROUND_ORIGIN: "https://playground.vegakey.localhost",
			VEGAKEY_DEPLOY_PLAYGROUND_ORIGIN: "https://playground.example.org",
		};
		expect(developmentConfig(env).origins.playground).toBe("https://playground.example.org");
		for (const origin of ["http://playground.example.org", "https://attacker.test"]) {
			expect(() =>
				developmentConfig({ ...env, VEGAKEY_DEPLOY_PLAYGROUND_ORIGIN: origin }),
			).toThrow();
		}
	});
	test("rejects production stages and non-development domains", () => {
		expect(() => developmentConfig({ ...deployment, ALCHEMY_STAGE: "prod" })).toThrow();
		for (const domain of [
			"example.org",
			"dev.example.org/path",
			"dev..example.org",
			"https://dev.example.org",
		]) {
			expect(() =>
				developmentConfig({ ...deployment, VEGAKEY_DEVELOPMENT_DOMAIN: domain }),
			).toThrow();
		}
	});
	test("fails closed before provisioning with incomplete email or auth settings", () => {
		expect(() => deploymentSecrets({})).toThrow("BETTER_AUTH_SECRET");
		expect(() => deploymentSecrets({ BETTER_AUTH_SECRET: "short" })).toThrow("32 bytes");
		expect(() =>
			deploymentSecrets({ BETTER_AUTH_SECRET: "a".repeat(64), RESEND_API_KEY: "test" }),
		).toThrow("RESEND_FROM_EMAIL");
		expect(() =>
			deploymentSecrets({
				BETTER_AUTH_SECRET: "a".repeat(64),
				RESEND_API_KEY: "test",
				RESEND_FROM_EMAIL: "accounts@example.com",
			}),
		).toThrow("verified");
	});
});
