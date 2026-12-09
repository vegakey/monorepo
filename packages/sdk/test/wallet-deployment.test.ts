import { describe, expect, it } from "vitest";
import {
	assertWalletDeploymentSupports,
	defineWalletDeployment,
	resolveWalletDeployment,
	WalletDeploymentError,
	type WalletDeployment,
} from "../src/wallet-deployment";

function configuration(): WalletDeployment {
	return {
		rpcUrl: "http://127.0.0.1:8899",
		genesisHash: "11111111111111111111111111111111",
		programAddress: "11111111111111111111111111111111",
		capabilities: {
			policyVersions: [3],
			algorithms: ["es256"],
			proofTransports: ["inline"],
			transactionVersions: [1],
			networks: ["localnet"],
		},
	};
}

describe("trusted wallet deployment configuration", () => {
	it("declares Winternitz delegate support explicitly", () => {
		const input = configuration();
		const deployment = defineWalletDeployment({
			...input,
			capabilities: { ...input.capabilities, algorithms: ["es256", "winternitz"] },
		});
		expect(() =>
			assertWalletDeploymentSupports(deployment, { algorithm: "winternitz" }),
		).not.toThrow();
		expect(() =>
			assertWalletDeploymentSupports(defineWalletDeployment(input), { algorithm: "winternitz" }),
		).toThrow(WalletDeploymentError);
	});
	it("retains an immutable copy rather than a mutable capability declaration", () => {
		const input = configuration();
		const deployment = defineWalletDeployment(input);
		(input.capabilities.policyVersions as number[]).push(2);
		expect(deployment.capabilities.policyVersions).toEqual([3]);
		expect(Object.isFrozen(deployment.capabilities.algorithms)).toBe(true);
		expect(deployment.rpcUrl).toBe("http://127.0.0.1:8899/");
	});
	it("rejects unsupported requirements before an integration begins", () => {
		const deployment = defineWalletDeployment(configuration());
		expect(() =>
			assertWalletDeploymentSupports(deployment, { policyVersion: 3, network: "localnet" }),
		).not.toThrow();
		expect(() => assertWalletDeploymentSupports(deployment, { policyVersion: 2 })).toThrow(
			WalletDeploymentError,
		);
		expect(() => assertWalletDeploymentSupports(deployment, { network: "mainnet" })).toThrow(
			WalletDeploymentError,
		);
		expect(() => assertWalletDeploymentSupports(deployment, { algorithm: "falcon-512" })).toThrow(
			WalletDeploymentError,
		);
	});
	it("rejects mixed profiles and explicit endpoints instead of changing a retained binding", () => {
		expect(() =>
			resolveWalletDeployment({
				deployment: configuration(),
				rpcUrl: "https://rpc.example.test",
			} as unknown as Parameters<typeof resolveWalletDeployment>[0]),
		).toThrow("profile or explicit");
		const resolved = resolveWalletDeployment({ deployment: configuration() });
		expect(resolved.programAddress).toBe(configuration().programAddress);
		expect(resolved.deployment?.capabilities.policyVersions).toEqual([3]);
	});
	it("validates exact addresses, capability values and credential-free endpoints", () => {
		for (const changed of [
			{ programAddress: "1" },
			{ genesisHash: "0".repeat(32) },
			{ rpcUrl: "https://user:secret@rpc.example.test" },
			{ rpcUrl: "http://rpc.example.test" },
			{ capabilities: { ...configuration().capabilities, policyVersions: [] } },
			{ capabilities: { ...configuration().capabilities, proofTransports: ["account"] } },
			{ capabilities: { ...configuration().capabilities, algorithms: ["es256", "es256"] } },
		])
			expect(() =>
				defineWalletDeployment({ ...configuration(), ...changed } as WalletDeployment),
			).toThrow();
	});
});
