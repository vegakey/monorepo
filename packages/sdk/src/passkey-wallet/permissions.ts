/** Scoped v3 policies. Amounts are gross raw base units, per grant. */
import {
	getPasskeyWalletAlgorithmAdapter,
	encodePasskeyWalletCpiAction,
	encodePasskeyWalletBatchAction,
	PasskeyWalletAlgorithm,
	type PasskeyWalletInstruction,
	type PasskeyWalletCpiAction,
	type PasskeyWalletBatchAction,
	type PasskeyWalletAccountMeta,
} from "../passkey-wallet";
import { decodePasskeyWalletSignerState } from "./signers";
import { inlineAuthorizationInstruction } from "./descriptors";
import {
	createScopedEnrollmentDescriptor,
	createScopedExecuteDescriptor,
	createScopedBatchExecuteDescriptor,
	snapshotScopedInput,
	snapshotScopedCall,
	type ScopedInput,
} from "./scoped-descriptors";
import { bytes, concat, equal, u16, u64 } from "./bytes";
import { decodePasskeyWalletNativeAuthorityState } from "./native-grants";

import {
	type PasskeyWalletPermissionPolicy,
	type PasskeyWalletPermissionPolicyV3,
	assertPasskeyWalletPermissionPolicyV3,
	encodePasskeyWalletPermissionPolicy,
	decodePasskeyWalletPermissionPolicy,
	hashPasskeyWalletPermissionPolicy,
} from "./permission-policy";
export * from "./permission-policy";
const U64_MAX = (1n << 64n) - 1n;
const text = (value: string) => new TextEncoder().encode(value);
function fail(message: string): never {
	throw new TypeError(message);
}
function address(value: Uint8Array): Uint8Array {
	return bytes(value, 32, "address");
}
function range(value: number, min: number, max: number): number {
	if (!Number.isInteger(value) || value < min || value > max) fail("Value outside allowed range");
	return value;
}
function compare(a: Uint8Array, b: Uint8Array): number {
	for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
	return a.length - b.length;
}
function sortedUnique(values: readonly Uint8Array[]): void {
	for (let i = 1; i < values.length; i++)
		if (compare(values[i - 1]!, values[i]!) >= 0) fail("Rules must be sorted and unique");
}
export function getPasskeyWalletPermissionControlSeeds(
	walletAddress: Uint8Array,
): readonly Uint8Array[] {
	return [text("vegakey-grants-v1"), address(walletAddress)];
}
export function getPasskeyWalletPermissionSeeds(
	walletAddress: Uint8Array,
	signerAddress: Uint8Array,
): readonly Uint8Array[] {
	return [text("vegakey-grant-v1"), address(walletAddress), address(signerAddress)];
}
export async function derivePasskeyWalletPermissionAddresses(input: {
	programAddress: Uint8Array;
	walletAddress: Uint8Array;
	signerAddress: Uint8Array;
}) {
	const programBytes = address(input.programAddress),
		wallet = address(input.walletAddress),
		signer = address(input.signerAddress);
	// Keep transport imports out of portable challenge/upload bundles. Snapshot first.
	const { PublicKey } = await import("@solana/web3.js");
	const program = new PublicKey(programBytes);
	const [[control, controlBump], [policy, policyBump]] = await Promise.all([
		PublicKey.findProgramAddress([...getPasskeyWalletPermissionControlSeeds(wallet)], program),
		PublicKey.findProgramAddress([...getPasskeyWalletPermissionSeeds(wallet, signer)], program),
	]);
	return {
		controlAddress: control.toBytes(),
		controlBump,
		policyAddress: policy.toBytes(),
		policyBump,
	};
}
function zero(data: Uint8Array, start: number, end: number): void {
	if (data.slice(start, end).some(Boolean)) fail("Nonzero reserved state bytes");
}
export interface PasskeyWalletPermissionControl {
	readonly walletAddress: Uint8Array;
	readonly bump: number;
	readonly epoch: bigint;
}
export function decodePasskeyWalletPermissionControl(
	data: Uint8Array,
	expected?: { walletAddress: Uint8Array; bump: number },
): PasskeyWalletPermissionControl {
	const copy = bytes(data, 64, "permission control");
	if (!equal(copy.slice(0, 8), text("VGGC0001")) || copy[8] !== 1)
		fail("Invalid permission control header");
	zero(copy, 10, 16);
	zero(copy, 56, 64);
	const state = {
		walletAddress: copy.slice(16, 48),
		bump: copy[9]!,
		epoch: new DataView(copy.buffer).getBigUint64(48, true),
	};
	if (
		expected &&
		(!equal(state.walletAddress, address(expected.walletAddress)) || state.bump !== expected.bump)
	)
		fail("Control parent or bump mismatch");
	return state;
}
export interface PasskeyWalletPermissionState {
	readonly status: "active" | "revoked";
	readonly bump: number;
	readonly algorithm: PasskeyWalletAlgorithm;
	readonly walletAddress: Uint8Array;
	readonly signerAddress: Uint8Array;
	readonly grantId: bigint;
	readonly sequence: bigint;
	readonly remainingTransactions: bigint | null;
	/** Reserved wire counter. Current policies have no instruction limit. */
	readonly remainingInstructions: null;
	readonly remainingNative: bigint;
	readonly remainingTokens: readonly bigint[];
	readonly policyHash: Uint8Array;
	readonly enrollmentEpoch: bigint;
	readonly policy: PasskeyWalletPermissionPolicy;
}
export interface PermissionStateBinding {
	programAddress: Uint8Array;
	walletAddress: Uint8Array;
	signerAddress: Uint8Array;
	policyAddress: Uint8Array;
	controlAddress: Uint8Array;
	/** Entire authoritative signer record, including its immutable pointer. */
	signerData: Uint8Array;
	controlData: Uint8Array;
}
export type PasskeyWalletNativePermissionState = Omit<PasskeyWalletPermissionState, "algorithm"> & {
	readonly authority: "solana";
	readonly authorityAddress: Uint8Array;
};
/** Native grants retain the same immutable policy binding and independent sequence. */
export async function decodePasskeyWalletNativePermissionState(
	data: Uint8Array,
	expected: PermissionStateBinding,
): Promise<PasskeyWalletNativePermissionState> {
	return decodePermissionState(data, expected, true) as Promise<PasskeyWalletNativePermissionState>;
}
/** Requires the signer and control records so a detached grant cannot be mistaken for authority. */
export async function decodePasskeyWalletPermissionState(
	data: Uint8Array,
	expected: PermissionStateBinding,
): Promise<PasskeyWalletPermissionState> {
	return decodePermissionState(data, expected, false) as Promise<PasskeyWalletPermissionState>;
}
async function decodePermissionState(
	data: Uint8Array,
	expected: PermissionStateBinding,
	isNative: boolean,
): Promise<PasskeyWalletPermissionState | PasskeyWalletNativePermissionState> {
	const copy = bytes(data, 1536, "permission state");
	const binding = {
		programAddress: address(expected.programAddress),
		walletAddress: address(expected.walletAddress),
		signerAddress: address(expected.signerAddress),
		policyAddress: address(expected.policyAddress),
		controlAddress: address(expected.controlAddress),
		signerData: bytes(expected.signerData, undefined, "signer record"),
		controlData: bytes(expected.controlData, 64, "control record"),
	};
	if (
		!equal(copy.slice(0, 8), text("VGGRT001")) ||
		copy[8] !== 1 ||
		(copy[9] !== 1 && copy[9] !== 2) ||
		(isNative ? copy[11] !== 4 : copy[11]! > 3) ||
		copy[14]! > 3 ||
		copy[15] !== 0
	)
		fail("Invalid permission state header");
	zero(copy, 240, 256);
	const view = new DataView(copy.buffer),
		length = view.getUint16(12, true);
	if (length < 26 || length > 1280) fail("Invalid policy length");
	zero(copy, 256 + length, 1536);
	const policyBytes = copy.slice(256, 256 + length),
		policy = decodePasskeyWalletPermissionPolicy(policyBytes);
	const algorithm: PasskeyWalletAlgorithm =
		copy[11] === 0
			? PasskeyWalletAlgorithm.MlDsa44
			: copy[11] === 1
				? PasskeyWalletAlgorithm.Es256
				: copy[11] === 2
					? PasskeyWalletAlgorithm.Falcon512
					: PasskeyWalletAlgorithm.Winternitz;
	const signer = binding.signerData;
	const adapter = isNative ? undefined : getPasskeyWalletAlgorithmAdapter(algorithm);
	if (
		signer.length !== (isNative ? 416 : adapter!.accountSize) ||
		!equal(signer.slice(0, 8), text("VGSIG001")) ||
		signer[8] !== 0 ||
		signer[10]! > 3 ||
		signer[11] !== 1 ||
		signer[12] !== copy[11] ||
		!equal(signer.slice(288, 320), binding.walletAddress) ||
		!equal(signer.slice(320, 352), binding.policyAddress)
	)
		fail("Signer algorithm, parent or immutable policy pointer mismatch");
	zero(signer, 352, 384);
	const nativeSigner = isNative ? decodePasskeyWalletNativeAuthorityState(signer) : undefined;
	if (isNative) assertPasskeyWalletPermissionPolicyV3(policy);
	else decodePasskeyWalletSignerState(signer);
	if (
		!equal(copy.slice(16, 48), binding.walletAddress) ||
		!equal(copy.slice(56, 88), binding.signerAddress) ||
		view.getBigInt64(88, true) !== policy.validFrom ||
		view.getBigInt64(96, true) !== policy.validUntil
	)
		fail("Grant immutable fields mismatch");
	const flags = policy.maxTransactions === 0n ? 0 : 1;
	if (copy[14] !== flags) fail("Invalid finite counter flags");
	const transactions = view.getBigUint64(112, true),
		instructions = view.getBigUint64(120, true),
		native = view.getBigUint64(128, true),
		remainingTokens = Array.from({ length: 8 }, (_, i) => view.getBigUint64(136 + i * 8, true));
	if (
		(policy.maxTransactions === 0n ? transactions !== 0n : transactions > policy.maxTransactions) ||
		instructions !== 0n
	)
		fail("Counter exceeds policy limit");
	if (policy.mode === "direct-transfers") {
		if (policy.nativeSol.kind === "capped" ? native > policy.nativeSol.total : native !== 0n)
			fail("Invalid native counter");
		const rules = policy.tokens.kind === "exact" ? policy.tokens.rules : [];
		remainingTokens.forEach((value, i) => {
			const rule = rules[i];
			if (rule?.totalRawAmount !== undefined ? value > rule.totalRawAmount : value !== 0n)
				fail("Invalid token counter");
		});
	} else if (native !== 0n || remainingTokens.some((value) => value !== 0n))
		fail("Unused financial counters must be zero");
	const pdas = await derivePasskeyWalletPermissionAddresses(binding);
	if (
		!equal(pdas.policyAddress, binding.policyAddress) ||
		!equal(pdas.controlAddress, binding.controlAddress) ||
		pdas.policyBump !== copy[10]
	)
		fail("Noncanonical permission PDA");
	if (nativeSigner) {
		const { PublicKey } = await import("@solana/web3.js");
		const [vault] = await PublicKey.findProgramAddress(
			[text("vegakey-vault-v1"), binding.walletAddress],
			new PublicKey(binding.programAddress),
		);
		if (
			[
				binding.walletAddress,
				binding.signerAddress,
				binding.policyAddress,
				binding.controlAddress,
				binding.programAddress,
				vault.toBytes(),
			].some((key) => equal(key, nativeSigner.authorityAddress))
		)
			fail("Native authority aliases a protected account");
	}
	const control = decodePasskeyWalletPermissionControl(binding.controlData, {
		walletAddress: binding.walletAddress,
		bump: pdas.controlBump,
	});
	if (view.getBigUint64(232, true) > control.epoch) fail("Grant epoch is ahead of control");
	const hash = await hashPasskeyWalletPermissionPolicy(policyBytes);
	if (!equal(copy.slice(200, 232), hash)) fail("Policy hash mismatch");
	return {
		status: copy[9] === 1 ? "active" : "revoked",
		bump: copy[10]!,
		...(nativeSigner
			? { authority: "solana" as const, authorityAddress: nativeSigner.authorityAddress }
			: { algorithm }),
		walletAddress: binding.walletAddress,
		signerAddress: binding.signerAddress,
		grantId: view.getBigUint64(48, true),
		sequence: view.getBigUint64(104, true),
		remainingTransactions: flags & 1 ? transactions : null,
		remainingInstructions: null,
		remainingNative: native,
		remainingTokens,
		policyHash: hash,
		enrollmentEpoch: view.getBigUint64(232, true),
		policy,
	};
}
/** Checks remaining authority, not balances or a particular call. Read state does not prove key possession. */
export function isPasskeyWalletPermissionExecutable(
	state: Omit<PasskeyWalletPermissionState, "algorithm">,
	input: {
		signerStatus: "pending" | "active" | "revoked" | "prepared";
		controlEpoch: bigint;
		unixTime: bigint;
	},
): boolean {
	const policy = state.policy;
	const hasBudget =
		policy.mode !== "direct-transfers" ||
		policy.nativeSol.kind === "unlimited" ||
		(policy.nativeSol.kind === "capped" && state.remainingNative > 0n) ||
		policy.tokens.kind === "all-supported" ||
		(policy.tokens.kind === "exact" &&
			policy.tokens.rules.some(
				(rule, index) =>
					rule.totalRawAmount === undefined || (state.remainingTokens[index] ?? 0n) > 0n,
			));
	return (
		hasBudget &&
		state.status === "active" &&
		input.signerStatus === "active" &&
		state.enrollmentEpoch === input.controlEpoch &&
		state.policy.validFrom <= input.unixTime &&
		input.unixTime < state.policy.validUntil &&
		state.sequence < U64_MAX &&
		state.remainingTransactions !== 0n
	);
}

export interface PasskeyWalletScopedSignerEnrollment {
	signerAddress: Uint8Array;
	grantId: bigint;
	algorithm: PasskeyWalletAlgorithm;
	publicKey: Uint8Array;
	policy: PasskeyWalletPermissionPolicyV3;
}
export function encodePasskeyWalletEnrollScopedSignerAction(
	input: PasskeyWalletScopedSignerEnrollment,
): Uint8Array {
	assertPasskeyWalletPermissionPolicyV3(input.policy);
	if (!address(input.signerAddress).some(Boolean)) fail("Signer address must be nonzero");
	const adapter = getPasskeyWalletAlgorithmAdapter(input.algorithm),
		policy = encodePasskeyWalletPermissionPolicy(input.policy);
	const result = concat(
		address(input.signerAddress),
		u64(input.grantId, "grant id"),
		Uint8Array.of(adapter.id),
		adapter.algorithm === PasskeyWalletAlgorithm.MlDsa44
			? adapter.rootIdentityFromPublicKey(adapter.validatePublicKey(input.publicKey))
			: adapter.validatePublicKey(input.publicKey),
		u16(policy.length, "policy length"),
		policy,
	);
	if (result.length > 4096) fail("Scoped enrollment action exceeds 4096 bytes");
	return result;
}
function signerList(values: readonly Uint8Array[]): Uint8Array[] {
	range(values.length, 1, 8);
	const list = values.map(address);
	if (list.some((value) => !value.some(Boolean))) fail("Signer address must be nonzero");
	sortedUnique(list);
	return list;
}
export function encodePasskeyWalletRevokeScopedSignersAction(input: {
	signerAddresses: readonly Uint8Array[];
}): Uint8Array {
	const list = signerList(input.signerAddresses);
	return concat(Uint8Array.of(list.length), ...list);
}
export function encodePasskeyWalletCloseInactivePoliciesAction(input: {
	signerAddresses: readonly Uint8Array[];
	refundAddress: Uint8Array;
}): Uint8Array {
	return concat(encodePasskeyWalletRevokeScopedSignersAction(input), address(input.refundAddress));
}
export function encodePasskeyWalletRevokeAllScopedAction(input: { newEpoch: bigint }): Uint8Array {
	if (input.newEpoch === 0n) fail("New epoch must be positive");
	return u64(input.newEpoch, "new epoch");
}
const meta = (
	value: Uint8Array,
	isWritable = false,
	isSigner = false,
): PasskeyWalletAccountMeta => ({ address: address(value), isWritable, isSigner });
function instructionsSysvar(): Uint8Array {
	// Canonical Sysvar1nstructions1111111111111111111111111 bytes.
	return Uint8Array.of(
		6,
		167,
		213,
		23,
		24,
		123,
		209,
		102,
		53,
		218,
		212,
		4,
		85,
		253,
		194,
		192,
		193,
		36,
		198,
		143,
		33,
		86,
		117,
		165,
		219,
		186,
		203,
		95,
		8,
		0,
		0,
		0,
	);
}
interface ManagementInput {
	programAddress: Uint8Array;
	walletAddress: Uint8Array;
	payloadAddress: Uint8Array;
	rootAlgorithm: PasskeyWalletAlgorithm;
}
interface InlineManagementInput {
	programAddress: Uint8Array;
	walletAddress: Uint8Array;
	authorizationPayload: Uint8Array;
	rootAlgorithm: PasskeyWalletAlgorithm;
}
function distinct(values: readonly Uint8Array[]): void {
	for (let i = 0; i < values.length; i++)
		for (let j = 0; j < i; j++)
			if (equal(values[i]!, values[j]!)) fail("Protected accounts must differ");
}
function management(
	input: ManagementInput,
	kind: 18 | 19 | 20 | 21,
	accounts: PasskeyWalletAccountMeta[],
): PasskeyWalletInstruction {
	const all = [meta(input.walletAddress, true), meta(input.payloadAddress), ...accounts];
	distinct(all.map((account) => account.address));
	if (input.rootAlgorithm === PasskeyWalletAlgorithm.Es256) {
		if (all.some((account) => equal(account.address, instructionsSysvar())))
			fail("Instructions sysvar aliases protected account");
		all.push(meta(instructionsSysvar()));
	}
	return {
		programAddress: address(input.programAddress),
		accounts: all,
		data: Uint8Array.of(kind),
	};
}
function inline(
	value: PasskeyWalletInstruction,
	payload: Uint8Array,
	action: Uint8Array,
): PasskeyWalletInstruction {
	const copy = bytes(payload, undefined, "authorization payload");
	if (copy.length < 18) fail("Truncated authorization");
	const len = new DataView(copy.buffer).getUint16(16, true);
	if (!equal(copy.slice(18, 18 + len), action))
		fail("Authorization action does not match permission action");
	if (value.data[0] === 18) {
		const grantId = new DataView(action.buffer, action.byteOffset, action.byteLength).getBigUint64(
			32,
			true,
		);
		if (new DataView(copy.buffer).getBigUint64(0, true) !== grantId)
			fail("Grant id must equal root authorization nonce");
	}
	return inlineAuthorizationInstruction(value, copy);
}
function createRevokeScopedSignersDescriptor(
	input: ManagementInput & {
		grants: readonly { signerAddress: Uint8Array; policyAddress: Uint8Array }[];
	},
): PasskeyWalletInstruction {
	signerList(input.grants.map((grant) => grant.signerAddress));
	return management(
		input,
		19,
		input.grants.flatMap((grant) => [
			meta(grant.signerAddress, true),
			meta(grant.policyAddress, true),
		]),
	);
}
function createCloseInactivePoliciesDescriptor(
	input: ManagementInput & {
		controlAddress: Uint8Array;
		grants: readonly { signerAddress: Uint8Array; policyAddress: Uint8Array }[];
		refundAddress: Uint8Array;
	},
): PasskeyWalletInstruction {
	signerList(input.grants.map((grant) => grant.signerAddress));
	return management(input, 20, [
		meta(input.controlAddress),
		...input.grants.flatMap((grant) => [
			meta(grant.signerAddress),
			meta(grant.policyAddress, true),
		]),
		meta(input.refundAddress, true),
	]);
}
function createRevokeAllScopedDescriptor(
	input: ManagementInput & { controlAddress: Uint8Array },
): PasskeyWalletInstruction {
	return management(input, 21, [meta(input.controlAddress, true)]);
}
/** Anyone can submit expired-policy cleanup. All policy lamports return to the wallet vault. */
export function createPasskeyWalletCloseExpiredPolicyInstruction(input: {
	programAddress: Uint8Array;
	walletAddress: Uint8Array;
	signerAddress: Uint8Array;
	policyAddress: Uint8Array;
	vaultAddress: Uint8Array;
}): PasskeyWalletInstruction {
	const accounts = [
		meta(input.walletAddress, true),
		meta(input.signerAddress),
		meta(input.policyAddress, true),
		meta(input.vaultAddress, true),
	];
	distinct(accounts.map((account) => account.address));
	return {
		programAddress: address(input.programAddress),
		accounts,
		data: Uint8Array.of(22),
	};
}
// A temporary payload account is removed by the common inline transport encoder.
function temporaryPayload(input: { programAddress: Uint8Array }): Uint8Array {
	return address(input.programAddress);
}
export function createPasskeyWalletInlineEnrollScopedSignerInstruction(
	input: InlineManagementInput &
		PasskeyWalletScopedSignerEnrollment & {
			policyAddress: Uint8Array;
			controlAddress: Uint8Array;
			payerAddress: Uint8Array;
			vaultAddress: Uint8Array;
		},
): PasskeyWalletInstruction {
	return inline(
		createScopedEnrollmentDescriptor({
			...input,
			payloadAddress: temporaryPayload(input),
		}),
		input.authorizationPayload,
		encodePasskeyWalletEnrollScopedSignerAction(input),
	);
}
export function createPasskeyWalletInlineRevokeScopedSignersInstruction(
	input: InlineManagementInput & {
		grants: readonly { signerAddress: Uint8Array; policyAddress: Uint8Array }[];
	},
): PasskeyWalletInstruction {
	return inline(
		createRevokeScopedSignersDescriptor({
			...input,
			payloadAddress: temporaryPayload(input),
		}),
		input.authorizationPayload,
		encodePasskeyWalletRevokeScopedSignersAction({
			signerAddresses: input.grants.map((grant) => grant.signerAddress),
		}),
	);
}
export function createPasskeyWalletInlineCloseInactivePoliciesInstruction(
	input: InlineManagementInput & {
		controlAddress: Uint8Array;
		grants: readonly { signerAddress: Uint8Array; policyAddress: Uint8Array }[];
		refundAddress: Uint8Array;
	},
): PasskeyWalletInstruction {
	return inline(
		createCloseInactivePoliciesDescriptor({
			...input,
			payloadAddress: temporaryPayload(input),
		}),
		input.authorizationPayload,
		encodePasskeyWalletCloseInactivePoliciesAction({
			signerAddresses: input.grants.map((grant) => grant.signerAddress),
			refundAddress: input.refundAddress,
		}),
	);
}
export function createPasskeyWalletInlineRevokeAllScopedInstruction(
	input: InlineManagementInput & { controlAddress: Uint8Array; newEpoch: bigint },
): PasskeyWalletInstruction {
	return inline(
		createRevokeAllScopedDescriptor({
			...input,
			payloadAddress: temporaryPayload(input),
		}),
		input.authorizationPayload,
		encodePasskeyWalletRevokeAllScopedAction(input),
	);
}

export function createPasskeyWalletInlineScopedExecuteInstruction(
	input: ScopedInput & { authorizationPayload: Uint8Array; action: PasskeyWalletCpiAction },
): PasskeyWalletInstruction {
	const base = snapshotScopedInput(input),
		action = snapshotScopedCall(input.action),
		payload = bytes(input.authorizationPayload, undefined, "authorization payload");
	return inline(
		createScopedExecuteDescriptor({
			...base,
			payloadAddress: temporaryPayload(base),
			action,
		}),
		payload,
		encodePasskeyWalletScopedExecuteAction({ signerAddress: base.signerAddress, action }),
	);
}
export async function createPasskeyWalletInlineScopedBatchExecuteInstruction(
	input: ScopedInput & { authorizationPayload: Uint8Array; action: PasskeyWalletBatchAction },
): Promise<PasskeyWalletInstruction> {
	const base = snapshotScopedInput(input),
		action = { instructions: input.action.instructions.map(snapshotScopedCall) },
		payload = bytes(input.authorizationPayload, undefined, "authorization payload");
	const [value, encoded] = await Promise.all([
		createScopedBatchExecuteDescriptor({
			...base,
			payloadAddress: temporaryPayload(base),
			action,
		}),
		encodePasskeyWalletScopedBatchExecuteAction({ signerAddress: base.signerAddress, action }),
	]);
	return inline(value, payload, encoded);
}
export function encodePasskeyWalletScopedExecuteAction(input: {
	signerAddress: Uint8Array;
	action: PasskeyWalletCpiAction;
}): Uint8Array {
	const signer = address(input.signerAddress);
	if (!signer.some(Boolean)) fail("Signer address must be nonzero");
	return concat(signer, encodePasskeyWalletCpiAction(input.action));
}
export async function encodePasskeyWalletScopedBatchExecuteAction(input: {
	signerAddress: Uint8Array;
	action: PasskeyWalletBatchAction;
}): Promise<Uint8Array> {
	const signer = address(input.signerAddress);
	if (!signer.some(Boolean)) fail("Signer address must be nonzero");
	return concat(signer, await encodePasskeyWalletBatchAction(input.action));
}
