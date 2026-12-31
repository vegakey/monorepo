// @vitest-environment node
import { PublicKey } from "@solana/web3.js";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
	encodePasskeyWalletPermissionPolicy,
	exactMints,
	hashPasskeyWalletPermissionPolicy,
	nativeWalletPermissions,
	normalizePermissionAddress,
	normalizePermissionMintRule,
	normalizePermissionProgramRule,
	normalizePermissionRecipients,
	owners,
	permissions,
	validateNativeWalletRequestPolicy,
	type NativeWalletRequestPolicy,
	type NativeWalletTransferRequestInput,
	type PasskeyWalletPermissionPolicy,
	type PermissionAddressInput,
	type PermissionIntegerInput,
} from "../src/passkey-wallet";

const key = (value: number) => new Uint8Array(32).fill(value);
const common = { validUntil: 2_000_000_000n, maxTransactions: 10 };
const transfer = () => permissions.transfers({ ...common, nativeSol: { total: 100n } });

describe("native request permission contract", () => {
	it("requires an explicit count in request builder types and keeps modes narrow", () => {
		expectTypeOf<NativeWalletTransferRequestInput>().toExtend<{
			readonly maxTransactions: PermissionIntegerInput;
		}>();
		const policy = nativeWalletPermissions.transfers({ ...common, nativeSol: { total: 1 } });
		expectTypeOf(policy).toExtend<NativeWalletRequestPolicy>();
		expectTypeOf(policy.mode).toEqualTypeOf<"direct-transfers">();
		const programs = nativeWalletPermissions.trustedPrograms({
			...common,
			rules: [{ program: key(1), instructionPrefix: Uint8Array.of(2) }],
		});
		expectTypeOf(programs.mode).toEqualTypeOf<"trusted-programs">();
		expect(Object.keys(nativeWalletPermissions)).toEqual(["transfers", "trustedPrograms"]);
	});

	it("retains unlimited generic builders while native requests reject them", () => {
		const unlimited = permissions.transfers({
			validUntil: common.validUntil,
			nativeSol: { total: 1 },
		});
		expect(unlimited.maxTransactions).toBe(0n);
		expect(() => validateNativeWalletRequestPolicy(unlimited)).toThrow(/positive finite/);
		expect(permissions.fullExecution({ validUntil: common.validUntil }).maxTransactions).toBe(0n);
	});

	it("rejects invalid native authority and retained versions without reinterpreting them", () => {
		for (const invalid of [
			{ ...transfer(), version: 1, maxInstructions: 2n, maxInstructionsPerTransaction: 1 },
			{ ...transfer(), version: 2, maxInstructions: 2n },
			{ ...transfer(), version: 4 },
			permissions.fullExecution(common),
			{ ...transfer(), maxTransactions: 0n },
			{ ...transfer(), maxTransactions: undefined },
			{ ...transfer(), maxTransactions: Infinity },
			{ ...transfer(), maxTransactions: -1n },
			{ ...transfer(), maxTransactions: (1n << 64n) - 1n },
			{ ...transfer(), maxTransactions: "10" },
			{ ...transfer(), validUntil: 0n },
			{ ...transfer(), extraAuthority: true },
		])
			expect(() =>
				validateNativeWalletRequestPolicy(invalid as PasskeyWalletPermissionPolicy),
			).toThrow(TypeError);
	});

	it("fails during request construction for missing, zero or invalid counts", () => {
		for (const maxTransactions of [
			undefined,
			null,
			0,
			"0",
			0n,
			-1,
			1.5,
			Infinity,
			NaN,
			(1n << 64n) - 1n,
		]) {
			expect(() =>
				nativeWalletPermissions.transfers({
					...common,
					nativeSol: { total: 1 },
					maxTransactions: maxTransactions as PermissionIntegerInput,
				}),
			).toThrow(TypeError);
			expect(() =>
				nativeWalletPermissions.trustedPrograms({
					...common,
					rules: [{ program: key(1), instructionPrefix: new Uint8Array() }],
					maxTransactions: maxTransactions as PermissionIntegerInput,
				}),
			).toThrow(TypeError);
		}
		const largest = (1n << 64n) - 2n;
		expect(
			nativeWalletPermissions.transfers({
				...common,
				nativeSol: { total: 1 },
				maxTransactions: largest,
			}).maxTransactions,
		).toBe(largest);
	});

	it("checks the returned canonical snapshot when input property reads change", () => {
		let reads = 0;
		const policy = {
			...transfer(),
			get maxTransactions() {
				return reads++ < 2 ? 10n : 0n;
			},
		};
		expect(validateNativeWalletRequestPolicy(policy).maxTransactions).toBe(10n);
		reads = 0;
		const unlimitedWire = {
			...transfer(),
			get maxTransactions() {
				return reads++ === 0 ? 10n : 0n;
			},
		};
		expect(() => validateNativeWalletRequestPolicy(unlimitedWire)).toThrow(/positive finite/);
	});

	it("keeps canonical bytes and hashes despite input and output mutations", async () => {
		const mint = key(1),
			recipient = key(2);
		const source = permissions.transfers({
			...common,
			tokens: exactMints([{ program: "spl-token", mint, totalRawAmount: 5n }]),
			recipients: owners([recipient]),
		});
		const expected = encodePasskeyWalletPermissionPolicy(source);
		const expectedHash = await hashPasskeyWalletPermissionPolicy(source);
		const snapshot = validateNativeWalletRequestPolicy(source);
		expect(snapshot.mode).toBe("direct-transfers");
		if (snapshot.mode !== "direct-transfers" || source.mode !== "direct-transfers")
			throw new Error("mode");
		if (snapshot.tokens.kind !== "exact" || source.tokens.kind !== "exact")
			throw new Error("tokens");
		if (snapshot.recipients.kind !== "owners" || source.recipients.kind !== "owners")
			throw new Error("recipients");
		mint.fill(9);
		recipient.fill(9);
		source.tokens.rules[0]!.mint.fill(9);
		source.recipients.addresses[0]!.fill(9);
		snapshot.tokens.rules[0]!.mint.fill(9);
		snapshot.recipients.addresses[0]!.fill(9);
		expect(Object.isFrozen(snapshot)).toBe(true);
		expect(Object.isFrozen(snapshot.tokens.rules)).toBe(true);
		expect(Object.isFrozen(snapshot.tokens.rules[0])).toBe(true);
		expect(Object.isFrozen(snapshot.recipients.addresses)).toBe(true);
		expect(() => Object.assign(snapshot, { maxTransactions: 0n })).toThrow(TypeError);
		expect(encodePasskeyWalletPermissionPolicy(snapshot)).toEqual(expected);
		expect(await hashPasskeyWalletPermissionPolicy(snapshot)).toEqual(expectedHash);
	});

	it("snapshots program IDs and prefixes with defensive byte reads", () => {
		const program = key(3),
			instructionPrefix = Uint8Array.of(1, 2);
		const policy = nativeWalletPermissions.trustedPrograms({
			...common,
			rules: [{ program, instructionPrefix }],
		});
		const encoded = encodePasskeyWalletPermissionPolicy(policy);
		program.fill(9);
		instructionPrefix.fill(9);
		policy.rules[0]!.program.fill(9);
		policy.rules[0]!.instructionPrefix.fill(9);
		expect(Object.isFrozen(policy.rules)).toBe(true);
		expect(encodePasskeyWalletPermissionPolicy(policy)).toEqual(encoded);
	});
});

describe("permission public address normalization", () => {
	it("decodes leading zeros and full-width base58 keys without runtime dependencies", () => {
		for (const value of [
			new Uint8Array(32),
			Uint8Array.from({ length: 32 }, (_, index) => (index === 31 ? 1 : 0)),
			new Uint8Array(32).fill(255),
			...Array.from({ length: 32 }, (_value, leadingZeros) =>
				Uint8Array.from({ length: 32 }, (_entry, index) => (index < leadingZeros ? 0 : index + 1)),
			),
		])
			expect(normalizePermissionAddress(new PublicKey(value).toBase58())).toEqual(value);
		for (const value of ["1".repeat(31), "1".repeat(33), "2".repeat(32), "z".repeat(44)])
			expect(() => normalizePermissionAddress(value)).toThrow(TypeError);
	});

	it("normalizes bytes, public keys and base58 strings at every builder boundary", async () => {
		const bytes = key(1),
			publicKey = new PublicKey(bytes);
		for (const input of [bytes, publicKey, publicKey.toBase58()]) {
			expect(normalizePermissionAddress(input)).toEqual(bytes);
			expect(
				normalizePermissionMintRule({ program: "spl-token", mint: input, totalRawAmount: "5" }),
			).toEqual({ program: "spl-token", mint: bytes, totalRawAmount: 5n });
			expect(normalizePermissionRecipients({ kind: "owners", addresses: [input] })).toEqual({
				kind: "owners",
				addresses: [bytes],
			});
			expect(
				normalizePermissionProgramRule({ program: input, instructionPrefix: Uint8Array.of(1) }),
			).toEqual({ program: bytes, instructionPrefix: Uint8Array.of(1) });
			const normalized = nativeWalletPermissions.transfers({
				...common,
				tokens: {
					kind: "exact",
					rules: [{ program: "spl-token", mint: input, totalRawAmount: 5 }],
					token2022Profile: 0,
				},
				recipients: { kind: "owners", addresses: [input] },
			});
			const canonical = permissions.transfers({
				...common,
				tokens: exactMints([{ program: "spl-token", mint: bytes, totalRawAmount: 5n }]),
				recipients: owners([bytes]),
			});
			expect(encodePasskeyWalletPermissionPolicy(normalized)).toEqual(
				encodePasskeyWalletPermissionPolicy(canonical),
			);
			expect(await hashPasskeyWalletPermissionPolicy(normalized)).toEqual(
				await hashPasskeyWalletPermissionPolicy(canonical),
			);
			const program = nativeWalletPermissions.trustedPrograms({
				...common,
				rules: [{ program: input, instructionPrefix: Uint8Array.of(1) }],
			});
			expect(program.rules[0]!.program).toEqual(bytes);
		}
	});

	it("copies address and prefix buffers and retains canonical sort and duplicate checks", () => {
		const value = key(1),
			prefix = Uint8Array.of(1),
			expected = value.slice();
		const normalized = normalizePermissionAddress(value);
		const rule = normalizePermissionProgramRule({ program: value, instructionPrefix: prefix });
		const mint = normalizePermissionMintRule({ program: "spl-token", mint: value });
		const recipients = normalizePermissionRecipients({
			kind: "owners",
			addresses: [key(2), value],
		});
		value.fill(9);
		prefix.fill(9);
		expect(normalized).toEqual(expected);
		expect(rule).toEqual({ program: expected, instructionPrefix: Uint8Array.of(1) });
		expect(mint.mint).toEqual(expected);
		expect(recipients).toEqual({ kind: "owners", addresses: [expected, key(2)] });
		expect(() => owners([expected, new PublicKey(expected).toBase58()])).toThrow(/unique/);
	});

	it("rejects malformed addresses and keeps canonical codecs byte-only", () => {
		for (const value of [
			null,
			undefined,
			{},
			[],
			key(1).slice(1),
			new Uint8Array(33),
			"",
			"111",
			"0".repeat(32),
			"1".repeat(33),
			` ${new PublicKey(key(1)).toBase58()}`,
		])
			expect(() => normalizePermissionAddress(value as PermissionAddressInput)).toThrow(TypeError);
		const policy = transfer();
		if (policy.mode !== "direct-transfers") throw new Error("mode");
		expect(() =>
			encodePasskeyWalletPermissionPolicy({
				...policy,
				recipients: {
					kind: "owners",
					addresses: [new PublicKey(key(1)).toBase58() as unknown as Uint8Array],
				},
			}),
		).toThrow(TypeError);
		expect(() =>
			normalizePermissionMintRule({ program: "spl-token", mint: key(1), totalRawAmount: 0n }),
		).toThrow(TypeError);
		expect(() =>
			normalizePermissionProgramRule({ program: key(1), instructionPrefix: new Uint8Array(9) }),
		).toThrow(TypeError);
	});
});
