import { describe, expect, it } from "vitest";
import { decodePasskeyWalletPermissionPolicy } from "@vegakey/sdk/passkey-wallet";
import {
	agentGrantAddress,
	agentPolicyBase64,
	createAgentGrantPolicy,
	type AgentGrantSettings,
} from "./agent-grant-policy";

const settings: AgentGrantSettings = {
	mode: "transfers",
	amount: "1.000000001",
	recipient: "11111111111111111111111111111111",
	program: "11111111111111111111111111111111",
	prefix: "01ff",
	duration: "3600",
	transactions: "7",
};
describe("agent grant permission construction", () => {
	it("preserves exact decimal SOL, one recipient, chain expiry and finite counters through encoding", () => {
		const policy = decodePasskeyWalletPermissionPolicy(
			Uint8Array.from(
				atob(agentPolicyBase64(createAgentGrantPolicy(settings, 1_800_000_000n))),
				(c) => c.charCodeAt(0),
			),
		);
		expect(policy).toMatchObject({
			version: 3,
			mode: "direct-transfers",
			validFrom: 1_800_000_000n,
			validUntil: 1_800_003_600n,
			maxTransactions: 7n,
			nativeSol: { kind: "capped", total: 1_000_000_001n },
			recipients: { kind: "owners", addresses: [new Uint8Array(32)] },
		});
		expect(policy).not.toHaveProperty("maxInstructions");
	});
	it.each(["", " ", "0", "f", "0x01", "000102030405060708"])(
		"rejects unbounded or invalid program prefixes: %j",
		(prefix) => {
			expect(() => createAgentGrantPolicy({ ...settings, mode: "programs", prefix }, 1n)).toThrow(
				"1 to 8 bytes",
			);
		},
	);
	it("permits only the reviewed program and exact instruction prefix", () => {
		expect(createAgentGrantPolicy({ ...settings, mode: "programs" }, 1n)).toMatchObject({
			mode: "trusted-programs",
			rules: [{ program: new Uint8Array(32), instructionPrefix: Uint8Array.of(1, 255) }],
		});
	});
	it.each([
		{ amount: "0" },
		{ amount: "0.0000000001" },
		{ duration: "0" },
		{ transactions: "0" },
		{ transactions: "1001" },
		{ recipient: "111111111111111111111111111111111" },
	])("rejects invalid limits or recipient: %j", (change) => {
		expect(() => createAgentGrantPolicy({ ...settings, ...change }, 1n)).toThrow();
	});
	it("rejects addresses that are not canonical 32-byte keys", () => {
		expect(() => agentGrantAddress("1".repeat(33))).toThrow("canonical");
	});
});
