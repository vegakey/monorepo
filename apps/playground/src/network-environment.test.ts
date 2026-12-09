// @vitest-environment node
import { describe, expect, it } from "vitest";
import { PLAYGROUND_NETWORKS, resolvePlaygroundEnvironment } from "../network-environment";

describe("playground network profiles", () => {
	it("defaults the development server to Localnet and builds to Mainnet", () => {
		expect(resolvePlaygroundEnvironment({ command: "serve", mode: "development" })).toBe(
			PLAYGROUND_NETWORKS.localnet,
		);
		expect(resolvePlaygroundEnvironment({ command: "build", mode: "production" })).toBe(
			PLAYGROUND_NETWORKS.mainnet,
		);
	});

	it.each(["localnet", "devnet", "testnet", "mainnet"] as const)(
		"selects %s explicitly by environment or mode",
		(network) => {
			expect(resolvePlaygroundEnvironment({ command: "serve", mode: "development", network })).toBe(
				PLAYGROUND_NETWORKS[network],
			);
			expect(resolvePlaygroundEnvironment({ command: "serve", mode: network })).toBe(
				PLAYGROUND_NETWORKS[network],
			);
		},
	);

	it("gives the environment selector precedence over mode", () => {
		expect(
			resolvePlaygroundEnvironment({ command: "serve", mode: "devnet", network: "testnet" }),
		).toBe(PLAYGROUND_NETWORKS.testnet);
	});

	it.each(["", "staging", "mainnet-beta", "DEVNET", " devnet ", "toString", "__proto__"])(
		"rejects unknown explicit selection %j without a fallback",
		(network) => {
			expect(() =>
				resolvePlaygroundEnvironment({ command: "serve", mode: "development", network }),
			).toThrow("Unknown playground network");
			expect(() => resolvePlaygroundEnvironment({ command: "serve", mode: network })).toThrow(
				"Unknown playground network",
			);
		},
	);

	it.each(["devnet", "testnet", "mainnet"] as const)("allows a public %s build", (network) => {
		expect(resolvePlaygroundEnvironment({ command: "build", mode: network }).network).toBe(network);
		expect(
			resolvePlaygroundEnvironment({ command: "build", mode: "production", network }).network,
		).toBe(network);
	});

	it("rejects Localnet builds selected by environment or mode", () => {
		expect(() =>
			resolvePlaygroundEnvironment({ command: "build", mode: "production", network: "localnet" }),
		).toThrow("development RPC proxy");
		expect(() => resolvePlaygroundEnvironment({ command: "build", mode: "localnet" })).toThrow(
			"development RPC proxy",
		);
	});

	it.each([undefined, "", "false", "1", "TRUE", " true "])(
		"requires the exact hosted opt-in for a static Localnet build (%j)",
		(hostedLocalnet) => {
			expect(() =>
				resolvePlaygroundEnvironment({
					command: "build",
					mode: "localnet",
					hostedLocalnet,
				}),
			).toThrow("VEGAKEY_PLAYGROUND_HOSTED_LOCALNET=true");
		},
	);

	it("allows explicitly hosted Localnet builds without changing build defaults", () => {
		expect(
			resolvePlaygroundEnvironment({
				command: "build",
				mode: "production",
				network: "localnet",
				hostedLocalnet: "true",
			}),
		).toBe(PLAYGROUND_NETWORKS.localnet);
		expect(
			resolvePlaygroundEnvironment({
				command: "build",
				mode: "localnet",
				hostedLocalnet: "true",
			}),
		).toBe(PLAYGROUND_NETWORKS.localnet);
		expect(
			resolvePlaygroundEnvironment({
				command: "build",
				mode: "production",
				hostedLocalnet: "true",
			}),
		).toBe(PLAYGROUND_NETWORKS.mainnet);
	});

	it("keeps each public network on its official RPC and Localnet on the proxy", () => {
		expect(PLAYGROUND_NETWORKS).toEqual({
			localnet: {
				network: "localnet",
				label: "Solana Localnet",
				rpcUrl: "/__vegakey/localnet/rpc",
			},
			devnet: {
				network: "devnet",
				label: "Solana Devnet",
				rpcUrl: "https://api.devnet.solana.com",
			},
			testnet: {
				network: "testnet",
				label: "Solana Testnet",
				rpcUrl: "https://api.testnet.solana.com",
			},
			mainnet: {
				network: "mainnet",
				label: "Solana Mainnet",
				rpcUrl: "https://api.mainnet-beta.solana.com",
			},
		});
	});
});
