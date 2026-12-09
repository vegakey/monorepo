/** Canonical v3 permission policies. */
import { bytes, concat, equal, sha256, u64 } from "./bytes";
import {
	normalizePermissionAddress,
	rawAmount,
	unixTime,
	type PermissionAddressInput,
	type PermissionIntegerInput,
} from "./permission-values";
export * from "./permission-values";
const U64_MAX = (1n << 64n) - 1n;
const I64_MAX = (1n << 63n) - 1n;
const text = (value: string) => new TextEncoder().encode(value);
const POLICY_DOMAIN = text("vegakey-grant-policy-v1");
export const PASSKEY_WALLET_PERMISSION_POLICY_DOMAIN = POLICY_DOMAIN.slice();
export const PASSKEY_WALLET_PERMISSION_POLICY_SIZE = 1536;
export const PASSKEY_WALLET_PERMISSION_CONTROL_SIZE = 64;
export type PermissionTokenProgram = "spl-token" | "token-2022";
export type PermissionLimit =
	| { readonly kind: "unlimited" }
	| { readonly kind: "capped"; readonly total: bigint };
export type PermissionNative = PermissionLimit | { readonly kind: "deny" };
export type PermissionTokens =
	| { readonly kind: "none"; readonly token2022Profile?: 0 | 1 | 2 }
	| {
			readonly kind: "exact";
			readonly rules: readonly PermissionMintRule[];
			readonly token2022Profile: 0 | 1 | 2;
	  }
	| {
			readonly kind: "all-supported";
			readonly programs: readonly PermissionTokenProgram[];
			readonly token2022Profile: 0 | 1 | 2;
	  };
export interface PermissionMintRule {
	readonly program: PermissionTokenProgram;
	readonly mint: Uint8Array;
	readonly totalRawAmount?: bigint;
}
/** Builder inputs normalize public keys and raw units into canonical bytes and bigints. */
export type PermissionMintRuleInput = Omit<PermissionMintRule, "mint" | "totalRawAmount"> & {
	readonly mint: PermissionAddressInput;
	readonly totalRawAmount?: PermissionIntegerInput;
};
export type PermissionTokensInput =
	| Exclude<PermissionTokens, { kind: "exact" }>
	| {
			readonly kind: "exact";
			readonly rules: readonly PermissionMintRuleInput[];
			readonly token2022Profile: 0 | 1 | 2;
	  };
export type PermissionRecipients =
	| { readonly kind: "any" }
	| { readonly kind: "owners"; readonly addresses: readonly Uint8Array[] };
export type PermissionRecipientsInput =
	| { readonly kind: "any" }
	| { readonly kind: "owners"; readonly addresses: readonly PermissionAddressInput[] };
export interface PermissionCommon {
	readonly validFrom: bigint;
	readonly validUntil: bigint;
	/** Zero means unlimited. Finite limits are at most u64::MAX - 1. */
	readonly maxTransactions: bigint;
}
type PermissionMode =
	| {
			readonly mode: "direct-transfers";
			readonly nativeSol: PermissionNative;
			readonly tokens: PermissionTokens;
			readonly recipients: PermissionRecipients;
	  }
	| { readonly mode: "trusted-programs"; readonly rules: readonly PermissionProgramRule[] }
	| { readonly mode: "full-execution" };
/** Current enrollment contract. Builders always return v3. */
export type PasskeyWalletPermissionPolicyV3 = PermissionCommon &
	PermissionMode & { readonly version: 3 };
export type PasskeyWalletPermissionPolicy = PasskeyWalletPermissionPolicyV3;
/** Native requests require a positive finite transaction count and scoped v3 authority. */
export type NativeWalletRequestPolicy = Exclude<
	PasskeyWalletPermissionPolicyV3,
	{ readonly mode: "full-execution" }
>;
export interface PermissionProgramRule {
	readonly program: Uint8Array;
	readonly instructionPrefix: Uint8Array;
}
export type PermissionProgramRuleInput = Omit<PermissionProgramRule, "program"> & {
	readonly program: PermissionAddressInput;
};
export interface PermissionCommonInput {
	validFrom?: PermissionIntegerInput;
	validUntil: PermissionIntegerInput;
	maxTransactions?: PermissionIntegerInput;
}
function fail(message: string): never {
	throw new TypeError(message);
}
function keys(value: object, allowed: readonly string[]): void {
	for (const key of Object.keys(value))
		if (!allowed.includes(key)) fail(`Unexpected permission field: ${key}`);
}
function common(input: PermissionCommonInput): PermissionCommon {
	return {
		validFrom: input.validFrom === undefined ? 0n : unixTime(input.validFrom),
		validUntil: unixTime(input.validUntil),
		maxTransactions: input.maxTransactions === undefined ? 0n : rawAmount(input.maxTransactions),
	};
}
const commonKeys = ["validFrom", "validUntil", "maxTransactions"];
function address(value: Uint8Array): Uint8Array {
	return bytes(value, 32, "address");
}
function compare(a: Uint8Array, b: Uint8Array): number {
	for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
	return a.length - b.length;
}
function sortedUnique(values: readonly Uint8Array[]): void {
	for (let i = 1; i < values.length; i++)
		if (compare(values[i - 1]!, values[i]!) >= 0) fail("Rules must be sorted and unique");
}
function programId(program: PermissionTokenProgram): number {
	return program === "spl-token" ? 0 : program === "token-2022" ? 1 : fail("Unknown token program");
}
function range<T extends number>(value: T, min: number, max: number): T {
	if (!Number.isInteger(value) || value < min || value > max) fail("Value outside allowed range");
	return value;
}
function bounded(value: bigint, max = U64_MAX): bigint {
	if (typeof value !== "bigint" || value < 0n || value > max) fail("Integer outside allowed range");
	return value;
}
function positive(value: bigint): bigint {
	bounded(value);
	if (value === 0n) fail("Capped amounts must be positive");
	return value;
}
export function denied(): PermissionNative {
	return { kind: "deny" };
}
export function unlimited(): PermissionLimit {
	return { kind: "unlimited" };
}
export function none(): PermissionTokens {
	return { kind: "none" };
}
export function any(): PermissionRecipients {
	return { kind: "any" };
}
export function owners(addresses: readonly PermissionAddressInput[]): PermissionRecipients {
	return normalizePermissionRecipients({ kind: "owners", addresses });
}

export function normalizePermissionRecipients(
	input: PermissionRecipientsInput,
): PermissionRecipients {
	if (input.kind === "any") {
		keys(input, ["kind"]);
		return any();
	}
	if (input.kind !== "owners") fail("Unknown recipient selector");
	keys(input, ["kind", "addresses"]);
	range(input.addresses.length, 1, 8);
	const addresses = input.addresses.map(normalizePermissionAddress).toSorted(compare);
	sortedUnique(addresses);
	return { kind: "owners", addresses };
}

export function normalizePermissionMintRule(rule: PermissionMintRuleInput): PermissionMintRule {
	keys(rule, ["program", "mint", "totalRawAmount"]);
	programId(rule.program);
	return {
		program: rule.program,
		mint: normalizePermissionAddress(rule.mint),
		...(rule.totalRawAmount === undefined
			? {}
			: { totalRawAmount: positive(rawAmount(rule.totalRawAmount)) }),
	};
}

export function normalizePermissionProgramRule(
	rule: PermissionProgramRuleInput,
): PermissionProgramRule {
	keys(rule, ["program", "instructionPrefix"]);
	const instructionPrefix = bytes(rule.instructionPrefix, undefined, "prefix");
	range(instructionPrefix.length, 0, 8);
	return { program: normalizePermissionAddress(rule.program), instructionPrefix };
}

export function exactMints(
	rules: readonly PermissionMintRuleInput[],
	options: { token2022Profile?: 0 | 1 | 2 } = {},
): PermissionTokens {
	return {
		kind: "exact",
		rules: rules
			.map(normalizePermissionMintRule)
			.toSorted((a, b) => programId(a.program) - programId(b.program) || compare(a.mint, b.mint)),
		token2022Profile:
			options.token2022Profile === undefined ? 0 : range(options.token2022Profile, 0, 2),
	};
}
export function allSupportedMints(input: {
	programs: readonly PermissionTokenProgram[];
	token2022Profile?: 0 | 1 | 2;
}): PermissionTokens {
	keys(input, ["programs", "token2022Profile"]);
	return {
		kind: "all-supported",
		programs: input.programs.toSorted((a, b) => programId(a) - programId(b)),
		token2022Profile:
			input.token2022Profile === undefined ? 0 : range(input.token2022Profile, 0, 2),
	};
}
function canonical(policy: PasskeyWalletPermissionPolicyV3): PasskeyWalletPermissionPolicyV3 {
	const snapshot = decodePasskeyWalletPermissionPolicy(encodePasskeyWalletPermissionPolicy(policy));
	assertPasskeyWalletPermissionPolicyV3(snapshot);
	return snapshot;
}
export const permissions = {
	transfers(
		input: PermissionCommonInput & {
			nativeSol?:
				| Exclude<PermissionNative, { kind: "capped" }>
				| { kind?: "capped"; total: PermissionIntegerInput };
			tokens?: PermissionTokensInput;
			recipients?: PermissionRecipientsInput;
		},
	): PasskeyWalletPermissionPolicyV3 {
		keys(input, [...commonKeys, "nativeSol", "tokens", "recipients"]);
		const native = input.nativeSol === undefined ? denied() : input.nativeSol;
		if ("total" in native) {
			keys(native, ["kind", "total"]);
			if ("kind" in native && native.kind !== "capped") fail("Invalid native limit");
		} else keys(native, ["kind"]);
		let tokens: PermissionTokens;
		if (input.tokens === undefined) tokens = none();
		else if (input.tokens.kind === "exact") {
			keys(input.tokens, ["kind", "rules", "token2022Profile"]);
			tokens = exactMints(input.tokens.rules, { token2022Profile: input.tokens.token2022Profile });
		} else tokens = input.tokens;
		return canonical({
			version: 3,
			mode: "direct-transfers",
			...common(input),
			nativeSol: "total" in native ? { kind: "capped", total: rawAmount(native.total) } : native,
			tokens,
			recipients:
				input.recipients === undefined ? any() : normalizePermissionRecipients(input.recipients),
		});
	},
	trustedPrograms(
		input: PermissionCommonInput & { rules: readonly PermissionProgramRuleInput[] },
	): PasskeyWalletPermissionPolicyV3 {
		keys(input, [...commonKeys, "rules"]);
		const rules = input.rules
			.map(normalizePermissionProgramRule)
			.toSorted(
				(a, b) =>
					compare(a.program, b.program) ||
					a.instructionPrefix.length - b.instructionPrefix.length ||
					compare(a.instructionPrefix, b.instructionPrefix),
			);
		return canonical({ version: 3, mode: "trusted-programs", ...common(input), rules });
	},
	fullExecution(input: PermissionCommonInput): PasskeyWalletPermissionPolicyV3 {
		keys(input, commonKeys);
		return canonical({ version: 3, mode: "full-execution", ...common(input) });
	},
};

/** Freeze structure while keeping byte reads defensive: typed arrays cannot be frozen. */
function immutablePolicy<T extends object>(value: T): T {
	const copy = (Array.isArray(value) ? [] : {}) as T;
	for (const [key, entry] of Object.entries(value)) {
		if (entry instanceof Uint8Array) {
			const snapshot = new Uint8Array(entry);
			Object.defineProperty(copy, key, { enumerable: true, get: () => snapshot.slice() });
		} else {
			Object.defineProperty(copy, key, {
				enumerable: true,
				value: entry && typeof entry === "object" ? immutablePolicy(entry) : entry,
			});
		}
	}
	return Object.freeze(copy);
}

/** Validate a native approval request without services, transport or changes to retained authority. */
export function validateNativeWalletRequestPolicy(
	policy: PasskeyWalletPermissionPolicy,
): NativeWalletRequestPolicy {
	const snapshot = decodePasskeyWalletPermissionPolicy(encodePasskeyWalletPermissionPolicy(policy));
	assertPasskeyWalletPermissionPolicyV3(snapshot);
	if (snapshot.mode !== "direct-transfers" && snapshot.mode !== "trusted-programs")
		fail("Native wallet requests require transfers or trusted programs");
	bounded(snapshot.maxTransactions, U64_MAX - 1n);
	if (snapshot.maxTransactions === 0n)
		fail("Native wallet requests require a positive finite maxTransactions limit");
	return immutablePolicy(snapshot);
}

function nativeBytes(native: PermissionNative): Uint8Array {
	keys(native, native.kind === "capped" ? ["kind", "total"] : ["kind"]);
	const kind =
		native.kind === "deny"
			? 0
			: native.kind === "unlimited"
				? 1
				: native.kind === "capped"
					? 2
					: fail("Invalid native limit");
	return concat(
		Uint8Array.of(kind),
		u64(kind === 2 ? positive((native as { total: bigint }).total) : 0n, "native limit"),
	);
}
/** Strict codec: callers wanting sorting and defaults should use the typed builders. */
export function encodePasskeyWalletPermissionPolicy(
	policy: PasskeyWalletPermissionPolicy,
): Uint8Array {
	const mode =
		policy.mode === "direct-transfers"
			? 0
			: policy.mode === "trusted-programs"
				? 1
				: policy.mode === "full-execution"
					? 2
					: fail("Unknown policy mode");
	keys(policy, [
		"version",
		"mode",
		...commonKeys,
		...(mode === 0 ? ["nativeSol", "tokens", "recipients"] : mode === 1 ? ["rules"] : []),
	]);
	if (policy.version !== 3) fail("Unknown permission policy version");
	bounded(policy.validFrom, I64_MAX);
	bounded(policy.validUntil, I64_MAX);
	if (policy.validFrom >= policy.validUntil) fail("Invalid validity interval");
	bounded(policy.maxTransactions, U64_MAX - 1n);
	const header = concat(
		Uint8Array.of(policy.version, mode),
		u64(policy.validFrom, "valid from"),
		u64(policy.validUntil, "valid until"),
		u64(policy.maxTransactions, "transactions"),
	);
	let body: Uint8Array = new Uint8Array(0);
	if (policy.mode === "direct-transfers") {
		const tokens = policy.tokens;
		let selector = 0,
			mask = 0;
		let rules: Uint8Array[] = [];
		let profile = 0;
		if (tokens.kind === "none") {
			keys(tokens, ["kind", "token2022Profile"]);
			profile = range(
				tokens.token2022Profile === undefined ? 0 : range(tokens.token2022Profile, 0, 2),
				0,
				2,
			);
		} else if (tokens.kind === "exact") {
			keys(tokens, ["kind", "rules", "token2022Profile"]);
			selector = 1;
			range(tokens.rules.length, 1, 8);
			profile = range(tokens.token2022Profile, 0, 2);
			rules = tokens.rules.map((rule) => {
				keys(rule, ["program", "mint", "totalRawAmount"]);
				const program = programId(rule.program);
				mask |= 1 << program;
				return concat(
					Uint8Array.of(program),
					address(rule.mint),
					Uint8Array.of(rule.totalRawAmount === undefined ? 1 : 2),
					u64(
						rule.totalRawAmount === undefined ? 0n : positive(rule.totalRawAmount),
						"token limit",
					),
				);
			});
			sortedUnique(rules.map((rule) => rule.slice(0, 33)));
		} else if (tokens.kind === "all-supported") {
			keys(tokens, ["kind", "programs", "token2022Profile"]);
			selector = 2;
			range(tokens.programs.length, 1, 2);
			profile = range(tokens.token2022Profile, 0, 2);
			const ids = tokens.programs.map(programId);
			for (let i = 0; i < ids.length; i++) {
				if (i > 0 && ids[i]! <= ids[i - 1]!) fail("Token programs must be sorted and unique");
				mask |= 1 << ids[i]!;
			}
		} else fail("Unknown token selector");
		if ((mask & 2) !== 0 && profile === 0)
			fail("Token2022 profile does not match selected programs");
		const recipients = policy.recipients;
		let recipientKeys: Uint8Array[] = [];
		if (recipients.kind === "owners") {
			keys(recipients, ["kind", "addresses"]);
			range(recipients.addresses.length, 1, 8);
			recipientKeys = recipients.addresses.map(address);
			sortedUnique(recipientKeys);
		} else if (recipients.kind === "any") keys(recipients, ["kind"]);
		else fail("Unknown recipient selector");
		if (policy.nativeSol.kind === "deny" && selector === 0) fail("Empty direct permission");
		body = concat(
			nativeBytes(policy.nativeSol),
			Uint8Array.of(selector, mask, rules.length),
			...rules,
			Uint8Array.of(recipients.kind === "any" ? 0 : 1, recipientKeys.length),
			...recipientKeys,
			Uint8Array.of(profile),
		);
	} else if (policy.mode === "trusted-programs") {
		range(policy.rules.length, 1, 8);
		const encoded = policy.rules.map((rule) => {
			keys(rule, ["program", "instructionPrefix"]);
			const prefix = bytes(rule.instructionPrefix, undefined, "instruction prefix");
			range(prefix.length, 0, 8);
			const padding = new Uint8Array(8);
			padding.set(prefix);
			return concat(address(rule.program), Uint8Array.of(prefix.length), padding);
		});
		sortedUnique(encoded);
		for (let i = 0; i < policy.rules.length; i++)
			for (let j = 0; j < i; j++) {
				const a = policy.rules[j]!,
					b = policy.rules[i]!;
				if (
					equal(a.program, b.program) &&
					equal(a.instructionPrefix, b.instructionPrefix.slice(0, a.instructionPrefix.length))
				)
					fail("Overlapping program prefixes");
			}
		body = concat(Uint8Array.of(encoded.length), ...encoded);
	}
	const result = concat(header, body);
	if (result.length > 1280) fail("Policy exceeds 1280 bytes");
	return result;
}
class Reader {
	offset = 0;
	constructor(readonly data: Uint8Array) {}
	take(length: number): Uint8Array {
		if (this.offset + length > this.data.length) fail("Truncated policy");
		const out = this.data.slice(this.offset, this.offset + length);
		this.offset += length;
		return out;
	}
	byte(): number {
		return this.take(1)[0]!;
	}
	integer(): bigint {
		return new DataView(this.take(8).buffer).getBigUint64(0, true);
	}
}
export function decodePasskeyWalletPermissionPolicy(
	input: Uint8Array,
): PasskeyWalletPermissionPolicy {
	const data = bytes(input, undefined, "policy");
	if (data.length > 1280) fail("Policy exceeds 1280 bytes");
	const r = new Reader(data);
	const version = r.byte(),
		mode = r.byte();
	if (version !== 3 || mode > 2) fail("Unknown policy version or mode");
	const base = {
		validFrom: r.integer(),
		validUntil: r.integer(),
		maxTransactions: r.integer(),
	};
	const decodedCommon = { ...base, version: 3 as const };
	let policy: PasskeyWalletPermissionPolicy;
	if (mode === 0) {
		const nativeKind = r.byte(),
			nativeLimit = r.integer();
		if (nativeKind > 2 || (nativeKind !== 2 && nativeLimit !== 0n)) fail("Invalid native limit");
		const nativeSol: PermissionNative =
			nativeKind === 0
				? denied()
				: nativeKind === 1
					? unlimited()
					: { kind: "capped", total: nativeLimit };
		const selector = r.byte(),
			mask = r.byte(),
			ruleCount = r.byte();
		if (selector > 2 || mask > 3 || ruleCount > 8) fail("Invalid token selector");
		const rules: PermissionMintRule[] = [];
		for (let i = 0; i < ruleCount; i++) {
			const program = r.byte(),
				mint = r.take(32),
				kind = r.byte(),
				limit = r.integer();
			if (program > 1 || (kind !== 1 && kind !== 2) || (kind === 1 && limit !== 0n))
				fail("Invalid mint rule");
			rules.push({
				program: program === 0 ? "spl-token" : "token-2022",
				mint,
				...(kind === 2 ? { totalRawAmount: limit } : {}),
			});
		}
		const recipientKind = r.byte(),
			recipientCount = r.byte();
		if (recipientKind > 1 || recipientCount > 8 || (recipientKind === 0 && recipientCount !== 0))
			fail("Invalid recipient selector");
		const addresses = Array.from({ length: recipientCount }, () => r.take(32));
		const profile = r.byte();
		if (profile > 2) fail("Unknown Token2022 profile");
		const token2022Profile = profile as 0 | 1 | 2;
		const tokens: PermissionTokens =
			selector === 0
				? profile === 0
					? none()
					: { kind: "none", token2022Profile }
				: selector === 1
					? { kind: "exact", rules, token2022Profile }
					: {
							kind: "all-supported",
							programs: [
								...(mask & 1 ? ["spl-token" as const] : []),
								...(mask & 2 ? ["token-2022" as const] : []),
							],
							token2022Profile,
						};
		policy = {
			...decodedCommon,
			mode: "direct-transfers",
			nativeSol,
			tokens,
			recipients: recipientKind === 0 ? any() : { kind: "owners", addresses },
		};
	} else if (mode === 1) {
		const length = r.byte();
		range(length, 1, 8);
		const rules = Array.from({ length }, () => {
			const program = r.take(32),
				prefixLength = r.byte(),
				prefix = r.take(8);
			range(prefixLength, 0, 8);
			if (prefix.slice(prefixLength).some(Boolean)) fail("Nonzero prefix padding");
			return { program, instructionPrefix: prefix.slice(0, prefixLength) };
		});
		policy = { ...decodedCommon, mode: "trusted-programs", rules };
	} else policy = { ...decodedCommon, mode: "full-execution" };
	if (r.offset !== data.length || !equal(encodePasskeyWalletPermissionPolicy(policy), data))
		fail("Noncanonical policy bytes");
	return policy;
}
/** Require the current policy format without reinterpreting other versions. */
export function assertPasskeyWalletPermissionPolicyV3(
	policy: PasskeyWalletPermissionPolicy,
): asserts policy is PasskeyWalletPermissionPolicyV3 {
	if (policy.version !== 3) fail("A v3 permission policy is required for new enrollment");
}
/** Current enrollment assertion shared by consumers. */
export const assertPasskeyWalletCurrentPermissionPolicy: typeof assertPasskeyWalletPermissionPolicyV3 =
	assertPasskeyWalletPermissionPolicyV3;
export async function hashPasskeyWalletPermissionPolicy(
	policy: PasskeyWalletPermissionPolicy | Uint8Array,
): Promise<Uint8Array> {
	const encoded =
		policy instanceof Uint8Array
			? encodePasskeyWalletPermissionPolicy(decodePasskeyWalletPermissionPolicy(policy))
			: encodePasskeyWalletPermissionPolicy(policy);
	return sha256(concat(POLICY_DOMAIN, encoded));
}
export async function compilePasskeyWalletPermissionPolicy(policy: PasskeyWalletPermissionPolicy) {
	const encoded = encodePasskeyWalletPermissionPolicy(policy),
		snapshot = decodePasskeyWalletPermissionPolicy(encoded);
	const review = {
		version: snapshot.version,
		mode: snapshot.mode,
		validFrom: snapshot.validFrom,
		validUntil: snapshot.validUntil,
		maxTransactions: snapshot.maxTransactions,
		authority:
			snapshot.mode === "direct-transfers"
				? snapshot.tokens.kind === "all-supported"
					? "Unlimited raw amounts of supported token mints, excluding wrapped SOL. Wrapped SOL requires an explicit mint rule. Native SOL has its own separate permission."
					: "Gross native SOL and raw token transfer budgets per grant. Wrapped SOL is a separate token mint and requires an explicit mint rule."
				: snapshot.mode === "trusted-programs"
					? "Vault signing authority for matching immediate programs and byte prefixes. Nested CPI and lasting approvals are not financially bounded."
					: "Full spending execution with vault signing authority. Lasting approvals can survive expiry or revocation.",
		policy: snapshot,
	};
	return { bytes: encoded, hash: await hashPasskeyWalletPermissionPolicy(encoded), review };
}

/** Pure wire-shape validation. No adapter registry, key preparation or transport imports. */
export function validatePasskeyWalletPermissionAction(kind: number, input: Uint8Array): void {
	const action = bytes(input, undefined, "permission action");
	const r = new Reader(action);
	if (kind === 18) {
		const signer = r.take(32);
		if (!signer.some(Boolean)) fail("Signer address must be nonzero");
		r.integer();
		const id = r.byte();
		const length =
			id === 0
				? 64
				: id === 1
					? 33
					: id === 2
						? 897
						: id === 3
							? 41
							: id === 4
								? 32
								: fail("Invalid signer algorithm");
		const key = r.take(length);
		if (id === 1 && key[0] !== 2 && key[0] !== 3) fail("Invalid ES256 key header");
		if (id === 2 && key[0] !== 9) fail("Invalid Falcon key header");
		if (id === 3 && !key.some(Boolean)) fail("Winternitz public key must be nonzero");
		if (id === 4 && !key.some(Boolean)) fail("Native authority address must be nonzero");
		const len = r.take(2);
		decodePasskeyWalletPermissionPolicy(r.take(len[0]! | (len[1]! << 8)));
		if (action.length > 4096) fail("Enrollment action exceeds 4096 bytes");
	} else if (kind === 19 || kind === 20) {
		const signerCount = range(r.byte(), 1, 8);
		const signers = Array.from({ length: signerCount }, () => r.take(32));
		if (signers.some((signer) => !signer.some(Boolean))) fail("Signer address must be nonzero");
		sortedUnique(signers);
		if (kind === 20) r.take(32);
	} else if (kind === 21) {
		if (r.integer() === 0n) fail("New epoch must be positive");
	} else fail("Unknown permission action");
	if (r.offset !== action.length) fail("Trailing action bytes");
}
