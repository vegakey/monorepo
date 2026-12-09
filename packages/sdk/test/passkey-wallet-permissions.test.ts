import { PasskeyWalletAlgorithm } from "../src/passkey-wallet";
import { PublicKey as Web3PublicKey } from "@solana/web3.js";
// @vitest-environment node
import { createHash } from "node:crypto";
import { describe, expect, expectTypeOf, it } from "vitest";
import * as p from "../src/passkey-wallet/permissions";
import * as wallet from "../src/passkey-wallet";
import { concat, u64, u16 } from "../src/passkey-wallet/bytes";
import { getPermissionPolicyBytesEncoder } from "../../../programs/vega/clients/typescript/src/generated/types/permissionPolicyBytes";
import { getScopedSignerEnrollmentMlDsaActionEncoder } from "../../../programs/vega/clients/typescript/src/generated/types/scopedSignerEnrollmentMlDsaAction";
import { getScopedSignerEnrollmentEs256ActionEncoder } from "../../../programs/vega/clients/typescript/src/generated/types/scopedSignerEnrollmentEs256Action";
import { getScopedSignerEnrollmentFalcon512ActionEncoder } from "../../../programs/vega/clients/typescript/src/generated/types/scopedSignerEnrollmentFalcon512Action";
import { getRevokeScopedSignersActionEncoder } from "../../../programs/vega/clients/typescript/src/generated/types/revokeScopedSignersAction";
import { getCloseInactivePoliciesActionEncoder } from "../../../programs/vega/clients/typescript/src/generated/types/closeInactivePoliciesAction";
import { getRevokeAllScopedActionEncoder } from "../../../programs/vega/clients/typescript/src/generated/types/revokeAllScopedAction";
const key = (n: number, length = 32) => new Uint8Array(length).fill(n);
const until = 2_000_000_000n;
const native = () =>
	p.permissions.transfers({
		nativeSol: { total: p.sol("1") },
		validUntil: until,
		maxTransactions: 10,
	});
const common = {
	programAddress: key(1),
	walletAddress: key(2),
	signerAddress: key(3),
	policyAddress: key(4),
	controlAddress: key(5),
	vaultAddress: key(6),
	algorithm: PasskeyWalletAlgorithm.MlDsa44,
};
const call: wallet.PasskeyWalletCpiAction = {
	targetProgram: key(7),
	accounts: [
		{ address: common.vaultAddress, isSigner: true, isWritable: true },
		{ address: key(8), isSigner: false, isWritable: true },
	],
	data: Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0),
};
function publicKey(algorithm: wallet.PasskeyWalletAlgorithm) {
	const value = key(7, wallet.getPasskeyWalletAlgorithmAdapter(algorithm).publicKeySize);
	if (algorithm === PasskeyWalletAlgorithm.Es256) value[0] = 2;
	if (algorithm === PasskeyWalletAlgorithm.Falcon512) value[0] = 9;
	return value;
}
/** Independent fixed wire fixture, not built by the SDK policy encoder. */
function nativeWire() {
	return concat(
		Uint8Array.of(3, 0),
		u64(0n, "from"),
		u64(until, "until"),
		u64(10n, "tx"),
		Uint8Array.of(2),
		u64(1_000_000_000n, "native"),
		Uint8Array.of(0, 0, 0, 0, 0, 0),
	);
}
function envelope(action: Uint8Array, nonce = 7n) {
	return concat(
		u64(nonce, "nonce"),
		u64(until, "expiry"),
		u16(action.length, "action"),
		action,
		u16(37, "auth"),
		key(0, 37),
		u16(2, "client"),
		new TextEncoder().encode("{}"),
		key(1, 2420),
	);
}

describe("permission policy v3", () => {
	it.each([1, 2])(
		"rejects policy version %i in every mode and authority entrypoint",
		async (version) => {
			for (const current of [
				native(),
				p.permissions.trustedPrograms({
					validUntil: until,
					rules: [{ program: key(4), instructionPrefix: Uint8Array.of(2) }],
				}),
				p.permissions.fullExecution({ validUntil: until }),
			]) {
				const encoded = p.encodePasskeyWalletPermissionPolicy(current);
				const old = concat(
					Uint8Array.of(version),
					encoded.slice(1, 26),
					u64(20n, "instructions"),
					...(version === 1 ? [Uint8Array.of(2)] : []),
					encoded.slice(26),
				);
				expect(() => p.decodePasskeyWalletPermissionPolicy(old)).toThrow(/version/);
				const relabeled = old.slice();
				relabeled[0] = 3;
				expect(() => p.decodePasskeyWalletPermissionPolicy(relabeled)).toThrow();
				await expect(p.hashPasskeyWalletPermissionPolicy(old)).rejects.toThrow(/version/);
				expect(() =>
					p.encodePasskeyWalletPermissionPolicy({ ...current, version } as never),
				).toThrow(/version/);
				await expect(
					p.compilePasskeyWalletPermissionPolicy({ ...current, version } as never),
				).rejects.toThrow(/version/);
				const action = concat(
					common.signerAddress,
					u64(7n, "grant"),
					Uint8Array.of(1),
					publicKey(PasskeyWalletAlgorithm.Es256),
					u16(old.length, "policy"),
					old,
				);
				expect(() => p.validatePasskeyWalletPermissionAction(18, action)).toThrow(/version/);
				await expect(
					wallet.createPasskeyWalletChallenge({
						programAddress: common.programAddress,
						walletAddress: common.walletAddress,
						domain: key(9),
						nonce: 7n,
						expiry: until,
						kind: 18,
						action,
					}),
				).rejects.toThrow(/version/);
			}
		},
	);

	it("encodes an independent 1 SOL / 10 transaction fixture without a total instruction limit", () => {
		const policy = native();
		expect(p.encodePasskeyWalletPermissionPolicy(policy)).toEqual(nativeWire());
		expect(policy).not.toHaveProperty("maxInstructions");
		const decoded = p.decodePasskeyWalletPermissionPolicy(nativeWire());
		p.assertPasskeyWalletCurrentPermissionPolicy(decoded);
		expectTypeOf(decoded).toEqualTypeOf<p.PasskeyWalletPermissionPolicyV3>();
		expect(decoded).toEqual(policy);
	});
	it("omits total instruction bytes and rejects removed fields", async () => {
		const policy = p.permissions.fullExecution({ validUntil: until });
		const encoded = p.encodePasskeyWalletPermissionPolicy(policy);
		expect(encoded).toEqual(
			concat(Uint8Array.of(3, 2), u64(0n, "from"), u64(until, "until"), new Uint8Array(8)),
		);
		expect(encoded).toHaveLength(26);
		expect(p.decodePasskeyWalletPermissionPolicy(encoded)).toEqual(policy);
		expect(policy.maxTransactions).toBe(0n);
		expect(policy).not.toHaveProperty("maxInstructions");
		expect((await p.compilePasskeyWalletPermissionPolicy(policy)).review).not.toHaveProperty(
			"maxInstructionsPerTransaction",
		);
		const legacy = concat(Uint8Array.of(1), encoded.slice(1), u64(20n, "ix"), Uint8Array.of(1));
		expect(() => p.decodePasskeyWalletPermissionPolicy(legacy)).toThrow(/version/);
		expect(() => p.encodePasskeyWalletPermissionPolicy({ ...policy, version: 1 } as never)).toThrow(
			/version/,
		);
		expect(() =>
			p.permissions.fullExecution({ validUntil: until, maxInstructionsPerTransaction: 1 } as never),
		).toThrow(/Unexpected permission field/);
		expect(() =>
			p.encodePasskeyWalletPermissionPolicy({
				...policy,
				maxInstructionsPerTransaction: 1,
			} as never),
		).toThrow(/Unexpected permission field/);
	});
	it("normalizes ordinary integers and exact integer strings while retaining bigint canonical values", () => {
		const policy = p.permissions.transfers({
			validFrom: 1,
			validUntil: "9223372036854775807",
			maxTransactions: "18446744073709551614",
			nativeSol: { total: "18446744073709551615" },
			tokens: {
				kind: "exact",
				token2022Profile: 0,
				rules: [{ program: "spl-token", mint: key(1), totalRawAmount: 42 }],
			},
		});
		expect(policy).toMatchObject({
			version: 3,
			validFrom: 1n,
			validUntil: (1n << 63n) - 1n,
			maxTransactions: (1n << 64n) - 2n,
			nativeSol: { total: (1n << 64n) - 1n },
			tokens: { rules: [{ totalRawAmount: 42n }] },
		});
		expect(
			p.permissions.transfers({
				validUntil: 2_000_000_000,
				maxTransactions: 10,
				nativeSol: { total: 1 },
			}),
		).toMatchObject({ maxTransactions: 10n, nativeSol: { total: 1n } });
		for (const value of [
			null,
			-1,
			1.5,
			Number.MAX_SAFE_INTEGER + 1,
			"1.5",
			"1e3",
			"18446744073709551616",
		]) {
			expect(() => p.permissions.fullExecution({ validUntil: value } as never)).toThrow();
			expect(() =>
				p.permissions.fullExecution({ validUntil: until, validFrom: value } as never),
			).toThrow();
			expect(() =>
				p.permissions.fullExecution({ validUntil: until, maxTransactions: value } as never),
			).toThrow();
			expect(() =>
				p.permissions.transfers({ validUntil: until, nativeSol: { total: value } } as never),
			).toThrow();
			expect(() =>
				p.exactMints([{ program: "spl-token", mint: key(1), totalRawAmount: value }] as never),
			).toThrow();
		}
	});
	it("normalizes PublicKey mint inputs to the same canonical policy bytes", async () => {
		const mint = new Web3PublicKey("So11111111111111111111111111111111111111112");
		const rule = { program: "spl-token" as const, mint, totalRawAmount: 42n };
		const fromHelper = p.permissions.transfers({
			validUntil: until,
			tokens: p.exactMints([rule]),
		});
		const fromNestedInput = p.permissions.transfers({
			validUntil: until,
			tokens: { kind: "exact", rules: [rule], token2022Profile: 0 },
		});
		const fromBytes = p.permissions.transfers({
			validUntil: until,
			tokens: p.exactMints([{ ...rule, mint: mint.toBytes() }]),
		});
		expect(fromHelper).toEqual(fromBytes);
		expect(fromNestedInput).toEqual(fromBytes);
		expect(p.encodePasskeyWalletPermissionPolicy(fromHelper)).toEqual(
			p.encodePasskeyWalletPermissionPolicy(fromBytes),
		);
		expect(await p.hashPasskeyWalletPermissionPolicy(fromHelper)).toEqual(
			await p.hashPasskeyWalletPermissionPolicy(fromBytes),
		);
		if (fromHelper.mode !== "direct-transfers" || fromHelper.tokens.kind !== "exact")
			throw new Error("Expected an exact mint policy");
		expect(fromHelper.tokens.rules[0]!.mint).toBeInstanceOf(Uint8Array);
		expect(fromHelper.tokens.rules[0]!.mint).toEqual(mint.toBytes());
		expectTypeOf<string>().toMatchTypeOf<p.PermissionMintRuleInput["mint"]>();
	});

	it("snapshots PublicKey mint bytes and preserves canonical duplicate detection", () => {
		const shared = key(8);
		class SharedBytesPublicKey extends Web3PublicKey {
			override toBytes() {
				return shared;
			}
		}
		const mint = new SharedBytesPublicKey(shared);
		const expected = shared.slice();
		const tokens = p.exactMints([{ program: "spl-token", mint, totalRawAmount: 1n }]);
		expect(() =>
			p.permissions.transfers({
				validUntil: until,
				tokens: p.exactMints([
					{ program: "spl-token", mint, totalRawAmount: 1n },
					{ program: "spl-token", mint: expected, totalRawAmount: 2n },
				]),
			}),
		).toThrow(/sorted and unique/);
		shared.fill(9);
		expect(tokens).toMatchObject({ rules: [{ mint: expected }] });
	});

	it.each([
		"not a base58 public key",
		null,
		{},
		new Uint8Array(31),
		{ toBytes: () => new Uint8Array(33) },
		{ toBytes: () => "not bytes" },
	])("rejects malformed mint input %#", (mint) => {
		expect(() => p.exactMints([{ program: "spl-token", mint } as never])).toThrow(TypeError);
	});
	it("rejects removed limits, null defaults and malformed native selectors", () => {
		for (const builder of [
			p.permissions.fullExecution,
			p.permissions.trustedPrograms,
			p.permissions.transfers,
		]) {
			expect(() => builder({ validUntil: until, maxInstructions: 10 } as never)).toThrow(
				/Unexpected permission field/,
			);
		}
		for (const patch of [
			{ nativeSol: null },
			{ tokens: null },
			{ recipients: null },
			{ nativeSol: { kind: "deny", total: 1 } },
			{ nativeSol: { kind: "capped", total: 1, extra: true } },
		]) {
			expect(() => p.permissions.transfers({ validUntil: until, ...patch } as never)).toThrow();
		}
		expect(() =>
			p.exactMints([{ program: "spl-token", mint: key(1), totalRawAmount: 1 }], {
				token2022Profile: null,
			} as never),
		).toThrow();
		expectTypeOf<Parameters<typeof p.permissions.fullExecution>[0]>().not.toHaveProperty(
			"maxInstructions",
		);
		expectTypeOf<Parameters<typeof wallet.getPasskeyWalletAlgorithmAdapter>[0]>().toEqualTypeOf<
			PasskeyWalletAlgorithm | undefined
		>();
		expectTypeOf<"es256">().not.toMatchTypeOf<PasskeyWalletAlgorithm>();
	});
	it("parses SOL exactly and rejects malformed strings, sub-lamport precision and overflow", () => {
		expect(p.sol("0.000000001")).toBe(1n);
		expect(p.sol("123.456")).toBe(123456000000n);
		for (const value of ["1e3", "-1", "0.0000000001", "1.", "18446744074"])
			expect(() => p.sol(value)).toThrow();
		expect(p.sol(1)).toBe(1_000_000_000n);
	});
	it("compiles a domain-separated digest with a detached review snapshot", async () => {
		const policy = native();
		const expected = createHash("sha256")
			.update("vegakey-grant-policy-v1")
			.update(nativeWire())
			.digest();
		const result = await p.compilePasskeyWalletPermissionPolicy(policy);
		expect(result.hash).toEqual(new Uint8Array(expected));
		expect(result.review.authority).toContain("Wrapped SOL");
		const rule = key(2);
		const selected = p.permissions.transfers({
			validUntil: until,
			tokens: p.exactMints([{ program: "spl-token", mint: rule, totalRawAmount: 10n }]),
		});
		const pending = p.compilePasskeyWalletPermissionPolicy(selected);
		if (selected.mode === "direct-transfers" && selected.tokens.kind === "exact")
			selected.tokens.rules[0]!.mint.fill(9);
		const frozen = await pending;
		expect(frozen.review.policy.mode).toBe("direct-transfers");
		expect(frozen.bytes.includes(9)).toBe(false);
	});
	it("supports sorted mint sets, amount-one raw transfers and explicit supported wildcard profiles", () => {
		const policy = p.permissions.transfers({
			validUntil: until,
			maxTransactions: 10,
			tokens: p.exactMints([
				{ program: "spl-token", mint: key(9), totalRawAmount: 1n },
				{ program: "spl-token", mint: key(8), totalRawAmount: 10n },
			]),
			recipients: p.owners([key(5), key(4)]),
		});
		expect(
			p.decodePasskeyWalletPermissionPolicy(p.encodePasskeyWalletPermissionPolicy(policy)),
		).toEqual(policy);
		const wildcard = p.permissions.transfers({
			validUntil: until,
			tokens: p.allSupportedMints({ programs: ["token-2022", "spl-token"], token2022Profile: 2 }),
		});
		expect(wildcard.mode).toBe("direct-transfers");
		expect(() =>
			p.permissions.transfers({
				validUntil: until,
				tokens: p.allSupportedMints({ programs: ["token-2022"], token2022Profile: 0 }),
			}),
		).toThrow();
	});
	it("rejects unknown profiles, selectors, trailing bytes and noncanonical sorting", () => {
		const encoded = nativeWire();
		for (const offset of [0, 1, encoded.length - 1]) {
			const bad = encoded.slice();
			bad[offset] = 4;
			expect(() => p.decodePasskeyWalletPermissionPolicy(bad)).toThrow();
		}
		expect(() =>
			p.decodePasskeyWalletPermissionPolicy(concat(encoded, Uint8Array.of(0))),
		).toThrow();
		expect(() =>
			p.permissions.transfers({
				validUntil: until,
				tokens: p.exactMints([
					{ program: "spl-token", mint: key(1) },
					{ program: "spl-token", mint: key(1) },
				]),
			}),
		).toThrow();
		const policy = p.permissions.transfers({
			validUntil: until,
			tokens: p.exactMints([
				{ program: "spl-token", mint: key(1) },
				{ program: "spl-token", mint: key(2) },
			]),
		});
		if (policy.mode === "direct-transfers" && policy.tokens.kind === "exact") {
			const tokens = policy.tokens;
			expect(() =>
				p.encodePasskeyWalletPermissionPolicy({
					...policy,
					tokens: { ...tokens, rules: tokens.rules.toReversed() },
				}),
			).toThrow();
		}
	});
	it("rejects overflow, zero amount caps and inverted times", () => {
		for (const patch of [
			{ maxTransactions: (1n << 64n) - 1n },
			{ validFrom: until },
			{ validUntil: 1n << 63n },
		])
			expect(() =>
				p.permissions.transfers({ validUntil: until, nativeSol: { total: 1n }, ...patch }),
			).toThrow();
		expect(() =>
			p.permissions.transfers({ validUntil: until, nativeSol: { total: 0n } }),
		).toThrow();
		expect(() => p.permissions.transfers({ validUntil: until })).toThrow();
	});
	it("never accepts financial fields in trusted or full modes and explains lasting CPI authority", async () => {
		expect(() =>
			p.permissions.fullExecution({ validUntil: until, nativeSol: { total: 1n } } as never),
		).toThrow();
		expect(() =>
			p.permissions.trustedPrograms({
				validUntil: until,
				rules: [{ program: key(3), instructionPrefix: new Uint8Array() }],
				recipients: p.any(),
			} as never),
		).toThrow();
		const trusted = p.permissions.trustedPrograms({
			validUntil: until,
			maxTransactions: 10,
			rules: [{ program: key(3), instructionPrefix: Uint8Array.of(1, 2) }],
		});
		expect((await p.compilePasskeyWalletPermissionPolicy(trusted)).review.authority).toContain(
			"not financially bounded",
		);
		const full = p.permissions.fullExecution({ validUntil: until });
		expect(() =>
			p.encodePasskeyWalletPermissionPolicy({ ...full, tokens: p.none() } as never),
		).toThrow();
		expect((await p.compilePasskeyWalletPermissionPolicy(full)).review.authority).toContain(
			"survive expiry",
		);
	});
	it("rejects duplicate, overlapping and nonzero-padded trusted prefixes", () => {
		const rules = [
			{ program: key(3), instructionPrefix: Uint8Array.of(1) },
			{ program: key(3), instructionPrefix: Uint8Array.of(1, 2) },
		];
		expect(() => p.permissions.trustedPrograms({ validUntil: until, rules })).toThrow();
		const policy = p.permissions.trustedPrograms({ validUntil: until, rules: [rules[0]!] });
		const bytes = p.encodePasskeyWalletPermissionPolicy(policy);
		bytes[bytes.length - 1] = 1;
		expect(() => p.decodePasskeyWalletPermissionPolicy(bytes)).toThrow();
	});
});

describe("scoped wire and account builders", () => {
	it.each([17, 255])("accepts %i calls through the inline scoped transport", async (count) => {
		const action = {
			instructions: Array.from({ length: count }, () => ({
				targetProgram: call.targetProgram,
				accounts: [],
				data: new Uint8Array(),
			})),
		};
		const encoded = await p.encodePasskeyWalletScopedBatchExecuteAction({ ...common, action });
		expect(encoded[65]).toBe(count);
		const result = await p.createPasskeyWalletInlineScopedBatchExecuteInstruction({
			...common,
			action,
			authorizationPayload: envelope(encoded),
		});
		expect(result.data[0]).toBe(145);
		expect(result.data.slice(1)).toEqual(envelope(encoded));
	});
	it.each([
		PasskeyWalletAlgorithm.MlDsa44,
		PasskeyWalletAlgorithm.Falcon512,
		PasskeyWalletAlgorithm.Es256,
	] as const)("binds tag18 %s to existing authority identities and grant nonce", (algorithm) => {
		const publicKeyBytes = publicKey(algorithm),
			adapter = wallet.getPasskeyWalletAlgorithmAdapter(algorithm),
			policy = native();
		const action = p.encodePasskeyWalletEnrollScopedSignerAction({
			signerAddress: key(3),
			grantId: 7n,
			algorithm,
			publicKey: publicKeyBytes,
			policy,
		});
		const keyBytes =
			algorithm === PasskeyWalletAlgorithm.MlDsa44
				? adapter.rootIdentityFromPublicKey(publicKeyBytes)
				: publicKeyBytes;
		expect(action).toEqual(
			concat(
				key(3),
				u64(7n, "grant"),
				Uint8Array.of(adapter.id),
				keyBytes,
				u16(nativeWire().length, "policy"),
				nativeWire(),
			),
		);
		expect(() => p.validatePasskeyWalletPermissionAction(18, action)).not.toThrow();
		expect(() =>
			p.validatePasskeyWalletPermissionAction(18, concat(action, Uint8Array.of(0))),
		).toThrow();
	});
	it("uses root18 inline transport with exact nonce/action binding and rejects oversized actions", async () => {
		const rules = Array.from({ length: 8 }, (_, i) => ({
			program: "spl-token" as const,
			mint: key(10 + i),
			totalRawAmount: 1n,
		}));
		const policy = p.permissions.transfers({
			validUntil: until,
			tokens: p.exactMints(rules),
			recipients: p.owners(Array.from({ length: 8 }, (_, i) => key(30 + i))),
		});
		const input = {
			...common,
			rootAlgorithm: PasskeyWalletAlgorithm.MlDsa44,
			payerAddress: key(9),
			grantId: 7n,
			algorithm: PasskeyWalletAlgorithm.Falcon512,
			publicKey: publicKey(PasskeyWalletAlgorithm.Falcon512),
			policy,
		};
		const action = p.encodePasskeyWalletEnrollScopedSignerAction(input);
		expect(action.length).toBe(1573);
		expect(() =>
			wallet.validatePasskeyWalletAction(18, concat(action, new Uint8Array(4097 - action.length))),
		).toThrow();
		const authorization = {
			programAddress: key(1),
			walletAddress: key(2),
			domain: key(9),
			nonce: 7n,
			expiry: until,
			kind: 18 as const,
			action,
		};
		expect(await wallet.createPasskeyWalletChallenge(authorization)).toHaveLength(32);
		expect(() => wallet.validatePasskeyWalletAction(2, action)).toThrow();
		const result = p.createPasskeyWalletInlineEnrollScopedSignerInstruction({
			...input,
			authorizationPayload: envelope(action),
		});
		expect(result.data[0]).toBe(146);
		expect(result.accounts.map((account) => account.address)).toEqual([
			key(2),
			key(3),
			key(4),
			key(5),
			key(9),
			key(0),
		]);
		expect(() =>
			p.createPasskeyWalletInlineEnrollScopedSignerInstruction({
				...input,
				authorizationPayload: envelope(action, 8n),
			}),
		).toThrow(/nonce/);
		const wrong = action.slice();
		wrong[0] = wrong[0]! ^ 1;
		expect(() =>
			p.createPasskeyWalletInlineEnrollScopedSignerInstruction({
				...input,
				authorizationPayload: envelope(wrong),
			}),
		).toThrow(/match/);
	});
	it("binds root19/20/21 inline proofs to sorted pairs, refund and epoch", () => {
		const base = { ...common, rootAlgorithm: PasskeyWalletAlgorithm.Es256 };
		const grants = [{ signerAddress: key(3), policyAddress: key(4) }];
		const revoke = p.encodePasskeyWalletRevokeScopedSignersAction({ signerAddresses: [key(3)] });
		const revoked = p.createPasskeyWalletInlineRevokeScopedSignersInstruction({
			...base,
			grants,
			authorizationPayload: envelope(revoke),
		});
		expect(revoked.data[0]).toBe(147);
		expect(revoked.accounts.at(-1)!.isWritable).toBe(false);
		const close = p.encodePasskeyWalletCloseInactivePoliciesAction({
			signerAddresses: [key(3)],
			refundAddress: key(9),
		});
		expect(
			p.createPasskeyWalletInlineCloseInactivePoliciesInstruction({
				...base,
				grants,
				refundAddress: key(9),
				authorizationPayload: envelope(close),
			}).data[0],
		).toBe(148);
		const epoch = p.encodePasskeyWalletRevokeAllScopedAction({ newEpoch: 1n });
		expect(
			p.createPasskeyWalletInlineRevokeAllScopedInstruction({
				...base,
				newEpoch: 1n,
				authorizationPayload: envelope(epoch),
			}).data[0],
		).toBe(149);
		expect(() =>
			p.createPasskeyWalletInlineRevokeAllScopedInstruction({
				...base,
				newEpoch: 2n,
				authorizationPayload: envelope(epoch),
			}),
		).toThrow(/match/);
	});

	it("has exact sorted revoke, close and epoch actions", () => {
		const action = p.encodePasskeyWalletRevokeScopedSignersAction({
			signerAddresses: [key(3), key(4)],
		});
		expect(action).toEqual(concat(Uint8Array.of(2), key(3), key(4)));
		const close = p.encodePasskeyWalletCloseInactivePoliciesAction({
			signerAddresses: [key(3)],
			refundAddress: key(8),
		});
		expect(close).toEqual(concat(Uint8Array.of(1), key(3), key(8)));
		expect(p.encodePasskeyWalletRevokeAllScopedAction({ newEpoch: 2n })).toEqual(u64(2n, "epoch"));
		for (const list of [[], [key(3), key(3)], [key(4), key(3)]])
			expect(() =>
				p.encodePasskeyWalletRevokeScopedSignersAction({ signerAddresses: list }),
			).toThrow();
		for (const [kind, value] of [
			[19, action],
			[20, close],
			[21, u64(2n, "epoch")],
		] as const)
			expect(() => p.validatePasskeyWalletPermissionAction(kind, value)).not.toThrow();
	});
	it("inserts policy and control after signer for inline single and batch execution", async () => {
		const action = p.encodePasskeyWalletScopedExecuteAction({
			signerAddress: key(3),
			action: call,
		});
		const value = p.createPasskeyWalletInlineScopedExecuteInstruction({
			...common,
			authorizationPayload: envelope(action),
			action: call,
		});
		expect(value.data).toEqual(concat(Uint8Array.of(144), envelope(action)));
		expect(value.accounts.slice(0, 5).map((a) => a.address)).toEqual([
			key(2),
			key(3),
			key(4),
			key(5),
			key(6),
		]);
		const batchAction = { instructions: [call] };
		const encodedBatch = await p.encodePasskeyWalletScopedBatchExecuteAction({
			signerAddress: key(3),
			action: batchAction,
		});
		const batch = await p.createPasskeyWalletInlineScopedBatchExecuteInstruction({
			...common,
			authorizationPayload: envelope(encodedBatch),
			action: batchAction,
		});
		expect(batch.data[0]).toBe(145);
		expect(batch.accounts.slice(0, 5)).toEqual(value.accounts.slice(0, 5));
		const es = p.createPasskeyWalletInlineScopedExecuteInstruction({
			...common,
			algorithm: PasskeyWalletAlgorithm.Es256,
			authorizationPayload: envelope(action),
			action: call,
		});
		expect(es.accounts).toHaveLength(value.accounts.length + 1);
	});
	it("binds inline16/17 to signer-prefixed exact action and snapshots async inputs", async () => {
		const action = p.encodePasskeyWalletScopedExecuteAction({
			signerAddress: key(3),
			action: call,
		});
		const value = p.createPasskeyWalletInlineScopedExecuteInstruction({
			...common,
			action: call,
			authorizationPayload: envelope(action),
		});
		expect(value.data[0]).toBe(144);
		expect(value.accounts.slice(0, 5).map((a) => a.address)).toEqual([
			key(2),
			key(3),
			key(4),
			key(5),
			key(6),
		]);
		const wrong = action.slice();
		wrong[0] = 4;
		expect(() =>
			p.createPasskeyWalletInlineScopedExecuteInstruction({
				...common,
				action: call,
				authorizationPayload: envelope(wrong),
			}),
		).toThrow(/match/);
		const source = {
			...common,
			policyAddress: key(4),
			action: { instructions: [{ ...call, data: call.data.slice() }] },
		};
		const encoded = await p.encodePasskeyWalletScopedBatchExecuteAction({
			signerAddress: key(3),
			action: source.action,
		});
		const pending = p.createPasskeyWalletInlineScopedBatchExecuteInstruction({
			...source,
			authorizationPayload: envelope(encoded),
		});
		source.policyAddress.fill(42);
		source.action.instructions[0]!.data.fill(42);
		const result = await pending;
		expect(result.data[0]).toBe(145);
		expect(result.accounts[2]!.address).toEqual(key(4));
	});
	it("rejects protected aliases, duplicate keys, extra signers and oversized batches", async () => {
		const action = p.encodePasskeyWalletScopedExecuteAction({
			signerAddress: key(3),
			action: call,
		});
		expect(() =>
			p.createPasskeyWalletInlineScopedExecuteInstruction({
				...common,
				policyAddress: key(3),
				authorizationPayload: envelope(action),
				action: call,
			}),
		).toThrow();
		for (const accounts of [
			[...call.accounts, call.accounts[0]!],
			[{ address: key(8), isSigner: true, isWritable: true }],
			[{ address: key(4), isSigner: false, isWritable: true }],
		])
			expect(() =>
				p.createPasskeyWalletInlineScopedExecuteInstruction({
					...common,
					authorizationPayload: envelope(action),
					action: { ...call, accounts },
				}),
			).toThrow();
		await expect(
			p.createPasskeyWalletInlineScopedBatchExecuteInstruction({
				...common,
				authorizationPayload: envelope(action),
				action: { instructions: Array.from({ length: 256 }, () => ({ ...call })) },
			}),
		).rejects.toThrow();
	});
	it("orders inline root management accounts and rejects refund/payer aliases", () => {
		const base = {
			...common,
			rootAlgorithm: PasskeyWalletAlgorithm.MlDsa44,
			grantId: 7n,
			publicKey: publicKey(PasskeyWalletAlgorithm.MlDsa44),
			policy: native(),
		};
		const action = p.encodePasskeyWalletEnrollScopedSignerAction(base);
		const value = p.createPasskeyWalletInlineEnrollScopedSignerInstruction({
			...base,
			payerAddress: key(10),
			authorizationPayload: envelope(action),
		});
		expect(value.accounts.map((a) => a.address)).toEqual([
			key(2),
			key(3),
			key(4),
			key(5),
			key(10),
			key(0),
		]);
		expect(value.accounts[1]!.isSigner).toBe(true);
		expect(() =>
			p.createPasskeyWalletInlineEnrollScopedSignerInstruction({
				...base,
				payerAddress: key(3),
				authorizationPayload: envelope(action),
			}),
		).toThrow();
		const close = p.encodePasskeyWalletCloseInactivePoliciesAction({
			signerAddresses: [key(3)],
			refundAddress: key(4),
		});
		expect(() =>
			p.createPasskeyWalletInlineCloseInactivePoliciesInstruction({
				...base,
				grants: [{ signerAddress: key(3), policyAddress: key(4) }],
				refundAddress: key(4),
				authorizationPayload: envelope(close),
			}),
		).toThrow();
	});
});

async function stateFixture(
	policy: p.PasskeyWalletPermissionPolicy = p.permissions.fullExecution({
		validUntil: until,
		maxTransactions: 1,
	}),
	algorithm: wallet.PasskeyWalletAlgorithm = PasskeyWalletAlgorithm.Es256,
) {
	const pdas = await p.derivePasskeyWalletPermissionAddresses(common);
	const adapter = wallet.getPasskeyWalletAlgorithmAdapter(algorithm);
	const signerData = new Uint8Array(adapter.accountSize);
	signerData.set(new TextEncoder().encode("VGSIG001"));
	signerData[10] = 1;
	signerData[11] = 1;
	signerData[12] = adapter.id;
	signerData.set(key(10), 24);
	signerData.set(key(11), 56);
	const origin = new TextEncoder().encode("https://wallet.example");
	new DataView(signerData.buffer).setUint16(88, origin.length, true);
	signerData.set(origin, 90);
	signerData.set(common.walletAddress, 288);
	signerData.set(pdas.policyAddress, 320);
	if (adapter.storesPublicKey) signerData.set(publicKey(algorithm), 384);
	else {
		signerData.fill(11, 384, adapter.preparedKeyEnd);
		const identity = adapter.rootIdentityFromPublicKey(publicKey(algorithm));
		signerData.set(identity, signerData.length - identity.length);
	}
	if (algorithm === PasskeyWalletAlgorithm.Winternitz) signerData.set(key(9, 41), 425);
	const controlData = new Uint8Array(64);
	controlData.set(new TextEncoder().encode("VGGC0001"));
	controlData[8] = 1;
	controlData[9] = pdas.controlBump;
	controlData.set(common.walletAddress, 16);
	const data = new Uint8Array(1536);
	data.set(new TextEncoder().encode("VGGRT001"));
	data[8] = 1;
	data[9] = 1;
	data[10] = pdas.policyBump;
	data[11] = adapter.id;
	const view = new DataView(data.buffer);
	const encoded = p.encodePasskeyWalletPermissionPolicy(policy);
	view.setUint16(12, encoded.length, true);
	data[14] = policy.maxTransactions ? 1 : 0;
	data.set(common.walletAddress, 16);
	view.setBigUint64(48, 7n, true);
	data.set(common.signerAddress, 56);
	view.setBigInt64(88, policy.validFrom, true);
	view.setBigInt64(96, policy.validUntil, true);
	view.setBigUint64(112, policy.maxTransactions, true);
	view.setBigUint64(120, 0n, true);
	data.set(await p.hashPasskeyWalletPermissionPolicy(encoded), 200);
	data.set(encoded, 256);
	return { data, binding: { ...common, ...pdas, signerData, controlData } };
}
describe("permission state binding", () => {
	it.each([1, 2])("rejects stored policy version %i without changing state", async (version) => {
		const fixture = await stateFixture();
		fixture.data[256] = version;
		const before = fixture.data.slice();
		await expect(
			p.decodePasskeyWalletPermissionState(fixture.data, fixture.binding),
		).rejects.toThrow(/version/);
		expect(fixture.data).toEqual(before);
	});
	it("marks a direct grant unavailable only after every permitted asset budget is exhausted", async () => {
		const fixture = await stateFixture(
			p.permissions.transfers({
				nativeSol: { total: 3n },
				tokens: p.exactMints([
					{ program: "spl-token", mint: key(10), totalRawAmount: 5n },
					{ program: "spl-token", mint: key(11), totalRawAmount: 6n },
				]),
				validUntil: until,
			}),
		);
		const executable = async () =>
			p.isPasskeyWalletPermissionExecutable(
				await p.decodePasskeyWalletPermissionState(fixture.data, fixture.binding),
				{ signerStatus: "active", controlEpoch: 0n, unixTime: 1n },
			);
		expect(await executable()).toBe(false);
		const view = new DataView(fixture.data.buffer);
		view.setBigUint64(144, 1n, true);
		expect(await executable()).toBe(true);
		view.setBigUint64(144, 0n, true);
		view.setBigUint64(128, 1n, true);
		expect(await executable()).toBe(true);
		view.setBigUint64(128, 0n, true);
		expect(await executable()).toBe(false);
		for (const policy of [
			p.permissions.transfers({ nativeSol: p.unlimited(), validUntil: until }),
			p.permissions.transfers({
				tokens: p.exactMints([{ program: "spl-token", mint: key(10) }]),
				validUntil: until,
			}),
			p.permissions.transfers({
				tokens: p.allSupportedMints({ programs: ["spl-token"] }),
				validUntil: until,
			}),
		]) {
			const unlimited = await stateFixture(policy);
			expect(
				p.isPasskeyWalletPermissionExecutable(
					await p.decodePasskeyWalletPermissionState(unlimited.data, unlimited.binding),
					{ signerStatus: "active", controlEpoch: 0n, unixTime: 1n },
				),
			).toBe(true);
		}
	});

	it.each([
		PasskeyWalletAlgorithm.MlDsa44,
		PasskeyWalletAlgorithm.Es256,
		PasskeyWalletAlgorithm.Falcon512,
	] as const)("binds %s grant state to its existing signer adapter", async (algorithm) => {
		const fixture = await stateFixture(
			p.permissions.fullExecution({ validUntil: until }),
			algorithm,
		);
		expect(
			(await p.decodePasskeyWalletPermissionState(fixture.data, fixture.binding)).algorithm,
		).toBe(algorithm);
	});
	it("binds rotated Winternitz grant state without changing the grant hash or counters", async () => {
		const fixture = await stateFixture(
			p.permissions.fullExecution({ validUntil: until, maxTransactions: 5 }),
			PasskeyWalletAlgorithm.Winternitz,
		);
		const before = await p.decodePasskeyWalletPermissionState(fixture.data, fixture.binding);
		fixture.binding.signerData.set(key(10, 41), 425);
		const after = await p.decodePasskeyWalletPermissionState(fixture.data, fixture.binding);
		expect(after).toEqual(before);
		expect(after.algorithm).toBe(PasskeyWalletAlgorithm.Winternitz);
		fixture.data[11] = 2;
		await expect(
			p.decodePasskeyWalletPermissionState(fixture.data, fixture.binding),
		).rejects.toThrow("mismatch");
	});

	it("decodes fixed state, validates canonical PDAs and distinguishes exhausted zero from unlimited", async () => {
		const fixture = await stateFixture();
		const active = await p.decodePasskeyWalletPermissionState(fixture.data, fixture.binding);
		expect(active.remainingTransactions).toBe(1n);
		expect(
			p.isPasskeyWalletPermissionExecutable(active, {
				signerStatus: "active",
				controlEpoch: 0n,
				unixTime: 1n,
			}),
		).toBe(true);
		fixture.data.fill(0, 112, 128);
		const exhausted = await p.decodePasskeyWalletPermissionState(fixture.data, fixture.binding);
		expect(exhausted.remainingTransactions).toBe(0n);
		expect(
			p.isPasskeyWalletPermissionExecutable(exhausted, {
				signerStatus: "active",
				controlEpoch: 0n,
				unixTime: 1n,
			}),
		).toBe(false);
		const unlimited = await stateFixture(p.permissions.fullExecution({ validUntil: until }));
		const state = await p.decodePasskeyWalletPermissionState(unlimited.data, unlimited.binding);
		expect(state.remainingTransactions).toBeNull();
		expect(state.remainingInstructions).toBeNull();
		expect(
			p.isPasskeyWalletPermissionExecutable(state, {
				signerStatus: "active",
				controlEpoch: 0n,
				unixTime: 1n,
			}),
		).toBe(true);
		expect(
			p.isPasskeyWalletPermissionExecutable(state, {
				signerStatus: "active",
				controlEpoch: 1n,
				unixTime: 1n,
			}),
		).toBe(false);
		expect(
			p.isPasskeyWalletPermissionExecutable(state, {
				signerStatus: "pending",
				controlEpoch: 0n,
				unixTime: 1n,
			}),
		).toBe(false);
		expect(
			p.isPasskeyWalletPermissionExecutable(state, {
				signerStatus: "active",
				controlEpoch: 0n,
				unixTime: until,
			}),
		).toBe(false);
	});
	it("rejects pointer, parent, algorithm, hash, flags, duplicated fields and reserved bytes", async () => {
		const fixture = await stateFixture();
		for (const offset of [11, 14, 15, 16, 56, 88, 120, 128, 136, 200, 240, 1535]) {
			const bad = fixture.data.slice();
			bad[offset] = bad[offset]! ^ 1;
			await expect(p.decodePasskeyWalletPermissionState(bad, fixture.binding)).rejects.toThrow();
		}
		for (const offset of [288, 320, 352]) {
			const signerData = fixture.binding.signerData.slice();
			signerData[offset] = signerData[offset]! ^ 1;
			await expect(
				p.decodePasskeyWalletPermissionState(fixture.data, { ...fixture.binding, signerData }),
			).rejects.toThrow();
		}
		const controlData = fixture.binding.controlData.slice();
		controlData[63] = 1;
		await expect(
			p.decodePasskeyWalletPermissionState(fixture.data, { ...fixture.binding, controlData }),
		).rejects.toThrow();
	});
	it("snapshots state buffers before asynchronous PDA and hash work", async () => {
		const fixture = await stateFixture();
		const pending = p.decodePasskeyWalletPermissionState(fixture.data, fixture.binding);
		fixture.data.fill(42);
		fixture.binding.signerData.fill(42);
		fixture.binding.controlData.fill(42);
		expect((await pending).grantId).toBe(7n);
	});
});

describe("SDK / generated canonical wire parity", () => {
	it("matches current v3 generated wire for each mode", () => {
		for (const policy of [
			native(),
			p.permissions.trustedPrograms({
				validUntil: until,
				rules: [{ program: key(4), instructionPrefix: Uint8Array.of(1, 2) }],
			}),
			p.permissions.fullExecution({ validUntil: until }),
		]) {
			const encoded = p.encodePasskeyWalletPermissionPolicy(policy);
			expect(
				new Uint8Array(
					getPermissionPolicyBytesEncoder().encode({
						version: 3,
						mode:
							policy.mode === "direct-transfers" ? 0 : policy.mode === "trusted-programs" ? 1 : 2,
						validFrom: policy.validFrom,
						validUntil: policy.validUntil,
						maxTransactions: policy.maxTransactions,

						modeBody: encoded.slice(26),
					}),
				),
			).toEqual(encoded);
		}
	});
	it.each([
		PasskeyWalletAlgorithm.MlDsa44,
		PasskeyWalletAlgorithm.Es256,
		PasskeyWalletAlgorithm.Falcon512,
	] as const)("matches %s tag18 authority wire", (algorithm) => {
		const adapter = wallet.getPasskeyWalletAlgorithmAdapter(algorithm),
			raw = publicKey(algorithm),
			policy = native(),
			input = {
				signer: key(3),
				grantId: 7n,
				algorithm: adapter.id,
				publicKey:
					algorithm === PasskeyWalletAlgorithm.MlDsa44
						? adapter.rootIdentityFromPublicKey(raw)
						: raw,
				policy: p.encodePasskeyWalletPermissionPolicy(policy),
			};
		const encoder =
			algorithm === PasskeyWalletAlgorithm.MlDsa44
				? getScopedSignerEnrollmentMlDsaActionEncoder()
				: algorithm === PasskeyWalletAlgorithm.Es256
					? getScopedSignerEnrollmentEs256ActionEncoder()
					: getScopedSignerEnrollmentFalcon512ActionEncoder();
		expect(new Uint8Array(encoder.encode(input))).toEqual(
			p.encodePasskeyWalletEnrollScopedSignerAction({
				signerAddress: key(3),
				grantId: 7n,
				algorithm,
				publicKey: raw,
				policy,
			}),
		);
	});
	it("matches revoke, close and epoch actions", () => {
		const signers = [key(3), key(4)];
		expect(new Uint8Array(getRevokeScopedSignersActionEncoder().encode({ signers }))).toEqual(
			p.encodePasskeyWalletRevokeScopedSignersAction({ signerAddresses: signers }),
		);
		expect(
			new Uint8Array(getCloseInactivePoliciesActionEncoder().encode({ signers, refund: key(8) })),
		).toEqual(
			p.encodePasskeyWalletCloseInactivePoliciesAction({
				signerAddresses: signers,
				refundAddress: key(8),
			}),
		);
		expect(new Uint8Array(getRevokeAllScopedActionEncoder().encode({ newEpoch: 3n }))).toEqual(
			p.encodePasskeyWalletRevokeAllScopedAction({ newEpoch: 3n }),
		);
	});
});
