/** Runtime Solana signers are scoped grant authorities, never root crypto algorithms. */
import {
	encodePasskeyWalletCpiAction,
	encodePasskeyWalletBatchAction,
	validatePasskeyWalletOrigin,
	type PasskeyWalletState,
	type PasskeyWalletInstruction,
	type PasskeyWalletCpiAction,
	type PasskeyWalletBatchAction,
	type PasskeyWalletAccountMeta,
} from "../passkey-wallet";
import {
	assertPasskeyWalletPermissionPolicyV3,
	encodePasskeyWalletPermissionPolicy,
	type PasskeyWalletPermissionPolicyV3,
} from "./permissions";
import {
	createExecuteDescriptor,
	createBatchExecuteDescriptor,
	inlineAuthorizationInstruction,
} from "./descriptors";
import { createScopedEnrollmentDescriptor } from "./scoped-descriptors";
import { bytes, concat, equal, u16, u64 } from "./bytes";

export const PASSKEY_WALLET_NATIVE_AUTHORITY_SIZE = 416;
export const PASSKEY_WALLET_NATIVE_AUTHORITY_MARKER = 4;
export interface PasskeyWalletNativeAuthorityState {
	readonly authority: "solana";
	readonly authorityAddress: Uint8Array;
	readonly status: "active" | "revoked";
	readonly parentWalletAddress: Uint8Array;
	readonly vaultBump: number;
	readonly domain: Uint8Array;
	readonly rpIdHash: Uint8Array;
	readonly origin: string;
	readonly origins: readonly string[];
	readonly originMode: 1;
	readonly policyAddress: Uint8Array;
}
function address(value: Uint8Array): Uint8Array {
	return bytes(value, 32, "address");
}
function nonzero(value: Uint8Array): Uint8Array {
	const copy = address(value);
	if (!copy.some(Boolean))
		throw new TypeError("Native authority and record addresses must be nonzero");
	return copy;
}
/** A native record has no WebAuthn credential or cryptographic signer adapter. */
export function decodePasskeyWalletNativeAuthorityState(
	data: Uint8Array,
	expected?: { walletAddress: Uint8Array; walletState: PasskeyWalletState },
): PasskeyWalletNativeAuthorityState {
	const copy = bytes(data, PASSKEY_WALLET_NATIVE_AUTHORITY_SIZE, "native authority record");
	if (
		new TextDecoder().decode(copy.slice(0, 8)) !== "VGSIG001" ||
		copy[8] !== 0 ||
		(copy[10] !== 1 && copy[10] !== 2) ||
		copy[11] !== 1 ||
		copy[12] !== 4 ||
		copy[13] !== 0
	)
		throw new TypeError("Invalid native authority state header");
	for (const [start, end] of [
		[14, 24],
		[282, 288],
		[352, 384],
	] as const)
		if (copy.slice(start, end).some(Boolean))
			throw new TypeError("Nonzero reserved native authority bytes");
	const length = new DataView(copy.buffer).getUint16(88, true);
	if (length < 1 || length > 192 || copy.slice(90 + length, 282).some(Boolean))
		throw new TypeError("Invalid native authority origin storage");
	const origins = new TextDecoder("utf-8", { fatal: true })
		.decode(copy.slice(90, 90 + length))
		.split("\n");
	if (origins.length > 8 || new Set(origins).size !== origins.length)
		throw new TypeError("Invalid native authority origin list");
	for (const origin of origins) validatePasskeyWalletOrigin(origin);
	const domain = nonzero(copy.slice(24, 56)),
		rpIdHash = nonzero(copy.slice(56, 88));
	const state: PasskeyWalletNativeAuthorityState = {
		authority: "solana",
		authorityAddress: nonzero(copy.slice(384, 416)),
		status: copy[10] === 1 ? "active" : "revoked",
		parentWalletAddress: nonzero(copy.slice(288, 320)),
		policyAddress: nonzero(copy.slice(320, 352)),
		vaultBump: copy[9]!,
		domain,
		rpIdHash,
		origin: origins[0]!,
		origins,
		originMode: 1,
	};
	if (
		equal(state.authorityAddress, state.parentWalletAddress) ||
		equal(state.authorityAddress, state.policyAddress)
	)
		throw new TypeError("Native authority aliases a protected account");
	if (expected) {
		const wallet = expected.walletState;
		if (
			!equal(state.parentWalletAddress, address(expected.walletAddress)) ||
			state.vaultBump !== wallet.vaultBump ||
			!equal(domain, wallet.domain) ||
			!equal(rpIdHash, wallet.rpIdHash) ||
			origins.length !== wallet.origins.length ||
			origins.some((origin, index) => origin !== wallet.origins[index])
		)
			throw new TypeError("Native authority does not match its parent wallet policy");
	}
	return state;
}
export interface PasskeyWalletNativeAuthorityEnrollment {
	signerAddress: Uint8Array;
	grantId: bigint;
	authorityAddress: Uint8Array;
	policy: PasskeyWalletPermissionPolicyV3;
}
export function encodePasskeyWalletEnrollNativeAuthorityAction(
	input: PasskeyWalletNativeAuthorityEnrollment,
): Uint8Array {
	assertPasskeyWalletPermissionPolicyV3(input.policy);
	const record = nonzero(input.signerAddress),
		authority = nonzero(input.authorityAddress);
	if (equal(record, authority)) throw new TypeError("Native authority must differ from its record");
	const policy = encodePasskeyWalletPermissionPolicy(input.policy);
	return concat(
		record,
		u64(input.grantId, "grant id"),
		Uint8Array.of(4),
		authority,
		u16(policy.length, "policy length"),
		policy,
	);
}
type EnrollmentInput = Parameters<typeof createScopedEnrollmentDescriptor>[0];
export function createPasskeyWalletInlineEnrollNativeAuthorityInstruction(
	input: Omit<EnrollmentInput, "payloadAddress"> &
		PasskeyWalletNativeAuthorityEnrollment & { authorizationPayload: Uint8Array },
): PasskeyWalletInstruction {
	const action = encodePasskeyWalletEnrollNativeAuthorityAction(input);
	if (
		[
			input.programAddress,
			input.walletAddress,
			input.signerAddress,
			input.policyAddress,
			input.controlAddress,
			input.vaultAddress,
		].some((key) => equal(address(key), input.authorityAddress))
	)
		throw new TypeError("Native authority aliases a protected account");
	const payload = bytes(input.authorizationPayload, undefined, "authorization payload");
	if (payload.length < 18) throw new TypeError("Truncated authorization");
	const view = new DataView(payload.buffer);
	const length = view.getUint16(16, true);
	if (!equal(payload.slice(18, 18 + length), action))
		throw new TypeError("Authorization action does not match native authority enrollment");
	if (view.getBigUint64(0, true) !== input.grantId)
		throw new TypeError("Grant id must equal root authorization nonce");
	return inlineAuthorizationInstruction(
		createScopedEnrollmentDescriptor({
			...input,
			payloadAddress: input.programAddress,
		}),
		payload,
	);
}
export interface PasskeyWalletNativeExecutionInput {
	programAddress: Uint8Array;
	walletAddress: Uint8Array;
	signerAddress: Uint8Array;
	policyAddress: Uint8Array;
	controlAddress: Uint8Array;
	vaultAddress: Uint8Array;
	authorityAddress: Uint8Array;
	sequence: bigint;
	/** Unix deadline: now must be before both this deadline and the policy's own expiry. */
	expiry: bigint;
}
function snapshot(input: PasskeyWalletNativeExecutionInput): PasskeyWalletNativeExecutionInput {
	const result = {
		...input,
		programAddress: address(input.programAddress),
		walletAddress: address(input.walletAddress),
		signerAddress: nonzero(input.signerAddress),
		policyAddress: nonzero(input.policyAddress),
		controlAddress: nonzero(input.controlAddress),
		vaultAddress: address(input.vaultAddress),
		authorityAddress: nonzero(input.authorityAddress),
	};
	const protectedKeys = [
		result.walletAddress,
		result.authorityAddress,
		result.signerAddress,
		result.policyAddress,
		result.controlAddress,
		result.vaultAddress,
		result.programAddress,
	];
	for (let i = 0; i < protectedKeys.length; i++)
		for (let j = 0; j < i; j++)
			if (equal(protectedKeys[i]!, protectedKeys[j]!))
				throw new TypeError("Protected native grant accounts must differ");
	u64(result.sequence, "policy sequence");
	if (result.sequence === (1n << 64n) - 1n) throw new RangeError("Policy sequence is exhausted");
	if (typeof result.expiry !== "bigint" || result.expiry <= 0n || result.expiry > (1n << 63n) - 1n)
		throw new RangeError("Native execution expiry must be a positive i64");
	return result;
}
function snapshotCall(call: PasskeyWalletCpiAction): PasskeyWalletCpiAction {
	return {
		targetProgram: address(call.targetProgram),
		accounts: call.accounts.map((meta) => ({ ...meta, address: address(meta.address) })),
		data: bytes(call.data, undefined, "CPI data"),
	};
}
function checkCalls(
	input: PasskeyWalletNativeExecutionInput,
	calls: readonly PasskeyWalletCpiAction[],
) {
	if (calls.length < 1 || calls.length > 255)
		throw new RangeError("Provide 1..255 CPI instructions");
	const protectedKeys = [
		input.walletAddress,
		input.authorityAddress,
		input.signerAddress,
		input.policyAddress,
		input.controlAddress,
		input.programAddress,
	];
	const table: Uint8Array[] = [];
	for (const call of calls) {
		if (call.accounts.length > 64 || call.data.length > 1024)
			throw new RangeError("Invalid scoped CPI bounds");
		for (let i = 0; i < call.accounts.length; i++) {
			const meta = call.accounts[i]!;
			if (typeof meta.isSigner !== "boolean" || typeof meta.isWritable !== "boolean")
				throw new TypeError("CPI privileges must be booleans");
			if (call.accounts.slice(0, i).some((previous) => equal(previous.address, meta.address)))
				throw new TypeError("CPI account keys must be unique");
		}
		for (const key of [call.targetProgram, ...call.accounts.map((meta) => meta.address)]) {
			if (protectedKeys.some((protectedKey) => equal(protectedKey, key)))
				throw new TypeError("CPI receives protected native permission account");
			if (!table.some((item) => equal(item, key))) table.push(key);
		}
		if (equal(call.targetProgram, input.vaultAddress))
			throw new TypeError("Vault cannot be a target program");
		for (const meta of call.accounts)
			if (meta.isSigner && !equal(meta.address, input.vaultAddress))
				throw new TypeError("Only the vault may sign a scoped CPI");
	}
	if (table.length > 32) throw new RangeError("Scoped batch exceeds 32 table keys");
}
const meta = (key: Uint8Array, isWritable = false, isSigner = false): PasskeyWalletAccountMeta => ({
	address: key,
	isWritable,
	isSigner,
});
function execution(
	input: PasskeyWalletNativeExecutionInput,
	value: PasskeyWalletInstruction,
	action: Uint8Array,
	tag: 23 | 24,
): PasskeyWalletInstruction {
	if (action.length > 1587) throw new RangeError("Native action exceeds 1587 bytes");

	return {
		programAddress: input.programAddress,
		accounts: [
			meta(input.walletAddress, true),
			meta(input.authorityAddress, false, true),
			meta(input.signerAddress),
			meta(input.policyAddress, true),
			meta(input.controlAddress),
			meta(input.vaultAddress, true),
			...value.accounts.slice(3),
		],
		data: concat(
			Uint8Array.of(tag),
			u64(input.sequence, "policy sequence"),
			u64(input.expiry, "execution expiry"),
			u16(action.length, "action length"),
			action,
		),
	};
}
/** The transaction or invoking program must make authorityAddress a runtime signer. */
export function createPasskeyWalletNativeExecuteInstruction(
	input: PasskeyWalletNativeExecutionInput & { action: PasskeyWalletCpiAction },
): PasskeyWalletInstruction {
	const base = snapshot(input),
		action = snapshotCall(input.action);
	checkCalls(base, [action]);
	return execution(
		base,
		createExecuteDescriptor({ ...base, payloadAddress: base.programAddress, action }),
		encodePasskeyWalletCpiAction(action),
		23,
	);
}
/** External programs pass their PDA with invoke_signed. No synthetic proof is accepted. */
export async function createPasskeyWalletNativeBatchExecuteInstruction(
	input: PasskeyWalletNativeExecutionInput & { action: PasskeyWalletBatchAction },
): Promise<PasskeyWalletInstruction> {
	const base = snapshot(input),
		action = { instructions: input.action.instructions.map(snapshotCall) };
	checkCalls(base, action.instructions);
	const [value, encoded] = await Promise.all([
		createBatchExecuteDescriptor({
			...base,
			payloadAddress: base.programAddress,
			action,
		}),
		encodePasskeyWalletBatchAction(action),
	]);
	return execution(base, value, encoded, 24);
}
