// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadEnv, type UserConfigFn } from "vite";
import playgroundConfig from "../vite.config";

vi.mock("vite", async (original) => ({
	...(await original<typeof import("vite")>()),
	loadEnv: vi.fn(),
}));

const evaluate = playgroundConfig as UserConfigFn;
let repository: Record<string, string>;
let playground: Record<string, string>;

beforeEach(() => {
	repository = {};
	playground = {};
	for (const name of [
		"VEGAKEY_PLAYGROUND_NETWORK",
		"VEGAKEY_PLAYGROUND_HOSTED_LOCALNET",
		"VEGAKEY_API_ORIGIN",
		"VEGAKEY_SURFPOOL_ORIGIN",
	])
		vi.stubEnv(name, undefined);
	vi.mocked(loadEnv).mockImplementation((_mode, directory) =>
		typeof directory === "string" && directory.endsWith("/apps/playground/")
			? playground
			: repository,
	);
});
afterEach(() => vi.unstubAllEnvs());

describe("hosted playground build configuration", () => {
	it("lets playground files override repository files while keeping the public profile explicit", async () => {
		repository = { VEGAKEY_PLAYGROUND_NETWORK: "testnet" };
		playground = { VEGAKEY_PLAYGROUND_NETWORK: "devnet" };
		const config = await evaluate({ command: "build", mode: "production" });
		expect(config.define?.["import.meta.env.VITE_VEGAKEY_NETWORK"]).toBe('"devnet"');
	});

	it("lets deployment values override both files and exports only public profile values", async () => {
		repository = {
			VEGAKEY_PLAYGROUND_NETWORK: "testnet",
			VEGAKEY_PLAYGROUND_HOSTED_LOCALNET: "false",
		};
		playground = {
			VEGAKEY_PLAYGROUND_NETWORK: "mainnet",
			VEGAKEY_PLAYGROUND_HOSTED_LOCALNET: "false",
			VEGAKEY_API_ORIGIN: "http://wrong.internal:8080",
		};
		vi.stubEnv("VEGAKEY_PLAYGROUND_NETWORK", "localnet");
		vi.stubEnv("VEGAKEY_PLAYGROUND_HOSTED_LOCALNET", "true");
		vi.stubEnv("VEGAKEY_API_ORIGIN", "http://development-api.internal:8080");
		vi.stubEnv("VEGAKEY_SURFPOOL_ORIGIN", "http://surfpool.private.invalid:8080");
		const config = await evaluate({ command: "build", mode: "production" });
		expect(config.define).toEqual({
			"import.meta.env.VITE_VEGAKEY_NETWORK": '"localnet"',
			"import.meta.env.VITE_VEGAKEY_LOCALNET": "true",
		});
		expect(config.envPrefix).toEqual([]);
		expect(config.server?.proxy?.["/api/v1/account"]).toBe("http://development-api.internal:8080");
	});

	it("does not let a file opt-in override a deployment rejection", () => {
		playground = {
			VEGAKEY_PLAYGROUND_NETWORK: "localnet",
			VEGAKEY_PLAYGROUND_HOSTED_LOCALNET: "true",
		};
		vi.stubEnv("VEGAKEY_PLAYGROUND_HOSTED_LOCALNET", "false");
		expect(() => evaluate({ command: "build", mode: "production" })).toThrow(
			"VEGAKEY_PLAYGROUND_HOSTED_LOCALNET=true",
		);
	});
});
