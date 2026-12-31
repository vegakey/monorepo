// @vitest-environment node
import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { encodePasskeyWalletPermissionPolicy, permissions } from "@vegakey/sdk/passkey-wallet";
import type { PasskeyWalletNativePermissionSnapshot } from "@vegakey/sdk/passkey-wallet/client";
import type { LocalnetSessionSnapshot } from "./localnet-session-policy";
import {
	LOCALNET_SESSION_BUDGET,
	localnetApprovalRequest,
	localnetNativePolicy,
	localnetNativeSession,
	localnetDelegateStorageKey,
	matchesLocalnetSession,
	validateLocalnetApprovalRequest,
	type LocalnetSessionBinding,
} from "./localnet-session-policy";

const binding: LocalnetSessionBinding = {
	genesisHash: "local-genesis",
	programAddress: "program",
	walletAddress: "wallet",
	sessionKey: "retained-delegate",
	recipient: "persisted-sponsor",
};

const active = {
	genesisHash: binding.genesisHash,
	programAddress: binding.programAddress,
	walletAddress: binding.walletAddress,
	observedSlot: 42n,
	nonce: 3n,
	chainTime: 1_800_000_000n,
	status: "active",
	key: binding.sessionKey,
	recipient: binding.recipient,
	remainingLamports: LOCALNET_SESSION_BUDGET,
	deadline: 1_800_003_600n,
} satisfies LocalnetSessionSnapshot;

describe("Localnet retained delegate policy", () => {
	it("restores a partially spent retained grant without replenishing or renewing it", () => {
		const spent = { ...active, remainingLamports: 123n, deadline: active.chainTime + 20n };
		expect(matchesLocalnetSession(spent, binding)).toBe(true);
		const request = localnetApprovalRequest(spent, binding);
		expect(request).toEqual({
			sessionKey: binding.sessionKey,
			programAddress: binding.programAddress,
			walletAddress: binding.walletAddress,
			genesisHash: binding.genesisHash,
			recipient: binding.recipient,
			totalBudget: LOCALNET_SESSION_BUDGET,
			deadline: spent.deadline,
		});
		expect(matchesLocalnetSession(spent, binding, request)).toBe(true);
		expect(spent.remainingLamports).toBe(123n);
	});

	it.each([
		["missing grant", { status: "none" }],
		["expired grant", { status: "expired" }],
		["exhausted grant", { status: "exhausted" }],
		["public grant without its private key", { key: "another-delegate" }],
		["another recipient", { recipient: "another-sponsor" }],
		["another genesis", { genesisHash: "restarted-localnet" }],
		["another program", { programAddress: "another-program" }],
		["another wallet", { walletAddress: "another-wallet" }],
		["oversized budget", { remainingLamports: LOCALNET_SESSION_BUDGET + 1n }],
		["zero budget marked active", { remainingLamports: 0n }],
		["negative budget marked active", { remainingLamports: -1n }],
		["deadline at chain time", { deadline: active.chainTime }],
		["deadline beyond one hour", { deadline: active.deadline + 1n }],
	] as const)("rejects %s", (_, changes) => {
		expect(matchesLocalnetSession({ ...active, ...changes }, binding)).toBe(false);
	});

	it("uses the observed chain clock for a fresh request", () => {
		const request = localnetApprovalRequest({ ...active, status: "none" }, binding);
		expect(request.deadline).toBe(active.chainTime + 3600n);
		expect(request.recipient).toBe(binding.recipient);
		expect(request.totalBudget).toBe(1_000_000_000n);
	});

	it("does not silently reuse another reviewed deadline", () => {
		const request = localnetApprovalRequest(active, binding);
		expect(
			matchesLocalnetSession({ ...active, deadline: active.deadline - 1n }, binding, request),
		).toBe(false);
	});

	it("validates the reviewed recipient, full budget and deadline against a fresh clock", () => {
		const request = localnetApprovalRequest(active, binding);
		expect(() => validateLocalnetApprovalRequest(request, active, binding)).not.toThrow();
		for (const changes of [
			{ recipient: "substituted" },
			{ totalBudget: 1n },
			{ totalBudget: LOCALNET_SESSION_BUDGET + 1n },
			{ deadline: active.chainTime },
			{ deadline: active.deadline + 1n },
		]) {
			expect(() =>
				validateLocalnetApprovalRequest({ ...request, ...changes }, active, binding),
			).toThrow();
		}
		expect(() =>
			validateLocalnetApprovalRequest(request, { ...active, chainTime: request.deadline }, binding),
		).toThrow("expired");
	});

	it("rejects a substituted deployment before preparing or accepting review", () => {
		const swapped = { ...active, genesisHash: "another-genesis" };
		expect(() => localnetApprovalRequest(swapped, binding)).toThrow("another wallet deployment");
		expect(() =>
			validateLocalnetApprovalRequest(localnetApprovalRequest(active, binding), swapped, binding),
		).toThrow("another wallet deployment");
	});

	it.each(["sessionKey", "programAddress", "walletAddress", "genesisHash"] as const)(
		"rejects substituted %s in the assertion-bound review",
		(field) => {
			const request = { ...localnetApprovalRequest(active, binding), [field]: "substituted" };
			expect(() => validateLocalnetApprovalRequest(request, active, binding)).toThrow(
				"signer or deployment changed",
			);
			expect(matchesLocalnetSession(active, binding, request)).toBe(false);
		},
	);

	it("keeps delegate records separate for origin, genesis, program and wallet", () => {
		const origin = "https://playground.vegakey.localhost";
		const key = localnetDelegateStorageKey(origin, binding);
		const alternatives = [
			localnetDelegateStorageKey("https://another-origin.localhost", binding),
			localnetDelegateStorageKey(origin, { ...binding, genesisHash: "restarted" }),
			localnetDelegateStorageKey(origin, { ...binding, programAddress: "another" }),
			localnetDelegateStorageKey(origin, { ...binding, walletAddress: "another" }),
		];
		for (const alternative of alternatives) expect(alternative).not.toBe(key);
	});
});

describe("Localnet native immutable policy binding", () => {
	const nativeBinding = {
		...binding,
		walletAddress: "11111111111111111111111111111111",
		sessionKey: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
		recipient: "11111111111111111111111111111111",
	};
	const signerAddress = "Vote111111111111111111111111111111111111111";
	const policy = localnetNativePolicy(nativeBinding.recipient, active.deadline);
	const retained = {
		signerAddress,
		deadline: active.deadline,
		policy: encodePasskeyWalletPermissionPolicy(policy),
	};
	const base = { ...active, status: "none", walletAddress: nativeBinding.walletAddress } as const;
	const native = {
		signer: {
			signerAddress,
			authorityAddress: new PublicKey(nativeBinding.sessionKey).toBytes(),
			status: "active",
		},
		permission: {
			authorityAddress: new PublicKey(nativeBinding.sessionKey).toBytes(),
			walletAddress: new PublicKey(nativeBinding.walletAddress).toBytes(),
			policy,
			remainingNative: 123n,
			enrollmentEpoch: 0n,
			status: "active",
		},
		chainTime: active.chainTime,
		observedSlot: 50n,
		walletNonce: 8n,
		controlEpoch: 0n,
		executable: true,
	} as unknown as PasskeyWalletNativePermissionSnapshot;

	it("projects remaining gross budget while retaining the original policy deadline and total", () => {
		const snapshot = localnetNativeSession(base, native, nativeBinding, retained);
		expect(snapshot).toMatchObject({
			status: "active",
			remainingLamports: 123n,
			deadline: active.deadline,
			nonce: 8n,
		});
		expect(localnetApprovalRequest(snapshot, nativeBinding)).toMatchObject({
			totalBudget: LOCALNET_SESSION_BUDGET,
			deadline: active.deadline,
		});
	});

	it("rejects an enlarged immutable budget even when the remaining counter fits the demo limit", () => {
		const enlarged = permissions.transfers({
			validUntil: active.deadline,
			nativeSol: { total: 2_000_000_000n },
			recipients: { kind: "owners", addresses: [nativeBinding.recipient] },
		});
		expect(() =>
			localnetNativeSession(
				base,
				{ ...native, permission: { ...native.permission, policy: enlarged } },
				nativeBinding,
				retained,
			),
		).toThrow("approved local policy");
	});

	it("rejects changes to the retained canonical policy bytes and runtime authority", () => {
		const changed = retained.policy.slice();
		changed[0] = changed[0]! ^ 1;
		expect(() =>
			localnetNativeSession(base, native, nativeBinding, { ...retained, policy: changed }),
		).toThrow("approved local policy");
		expect(() =>
			localnetNativeSession(
				base,
				{
					...native,
					signer: {
						...native.signer,
						authorityAddress: new PublicKey(nativeBinding.walletAddress).toBytes(),
					},
				},
				nativeBinding,
				retained,
			),
		).toThrow("approved local policy");
	});

	it("classifies native expiry and revocation without treating them as usable authority", () => {
		expect(
			localnetNativeSession(
				base,
				{ ...native, chainTime: retained.deadline, executable: false },
				nativeBinding,
				retained,
			).status,
		).toBe("expired");
		expect(
			localnetNativeSession(
				base,
				{ ...native, signer: { ...native.signer, status: "revoked" }, executable: false },
				nativeBinding,
				retained,
			).status,
		).toBe("none");
	});
});
