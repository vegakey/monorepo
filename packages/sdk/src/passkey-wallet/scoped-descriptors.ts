/** Internal low-tag account descriptors. These are never submitted directly. */
import {
	PasskeyWalletAlgorithm,
	encodePasskeyWalletCpiAction,
	type PasskeyWalletCpiAction,
	type PasskeyWalletBatchAction,
	type PasskeyWalletInstruction,
	type PasskeyWalletAccountMeta,
} from "../passkey-wallet";
import { bytes, equal } from "./bytes";
import type {
	PasskeyWalletSubaccountInstructionInput,
	PasskeyWalletSubaccountExecuteInput,
} from "./subaccounts";
import { createExecuteDescriptor, createBatchExecuteDescriptor } from "./descriptors";
const address = (value: Uint8Array) => bytes(value, 32, "address");
const fail = (message: string): never => {
	throw new TypeError(message);
};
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
export function createScopedEnrollmentDescriptor(
	input: ManagementInput & {
		signerAddress: Uint8Array;
		policyAddress: Uint8Array;
		controlAddress: Uint8Array;
		payerAddress: Uint8Array;
		vaultAddress: Uint8Array;
	},
): PasskeyWalletInstruction {
	if (equal(address(input.payerAddress), address(input.vaultAddress)))
		fail("Rent payer cannot be vault");
	if (!address(input.signerAddress).some(Boolean)) fail("Signer address must be nonzero");
	return management(input, 18, [
		meta(input.signerAddress, true, true),
		meta(input.policyAddress, true),
		meta(input.controlAddress, true),
		meta(input.payerAddress, true, true),
		meta(new Uint8Array(32)),
	]);
}

function base(input: PasskeyWalletSubaccountInstructionInput) {
	const program = bytes(input.programAddress, 32, "program address");
	const wallet = bytes(input.walletAddress, 32, "wallet address");
	const record = address(input.subaccountAddress);
	if (!record.some(Boolean)) fail("Subaccount address must be nonzero");
	const protectedAccounts = [wallet, record];
	if (
		protectedAccounts.some((key, index) =>
			protectedAccounts.slice(index + 1).some((other) => equal(key, other)),
		)
	)
		throw new TypeError("Wallet and subaccount accounts must differ");
	return { program, wallet, record, protectedAccounts };
}
export function createSubaccountExecuteDescriptor(
	input: PasskeyWalletSubaccountExecuteInput,
): PasskeyWalletInstruction {
	const { program, wallet, record, protectedAccounts } = base(input);
	// Encoding validates duplicate keys, booleans and wire bounds before privileges are read.
	encodePasskeyWalletCpiAction(input.action);
	const vault = bytes(input.vaultAddress, 32, "subaccount vault address");
	const target = bytes(input.action.targetProgram, 32, "target program");
	if (equal(target, program)) throw new TypeError("Program cannot be its own CPI target");
	if (
		protectedAccounts.some((key) => equal(key, vault) || equal(key, target)) ||
		equal(vault, target)
	)
		throw new TypeError("Subaccount vault and target must differ from protected accounts");
	for (const account of input.action.accounts) {
		if (
			equal(program, account.address) ||
			protectedAccounts.some((key) => equal(key, account.address))
		)
			throw new TypeError("CPI cannot include protected wallet or subaccount accounts");
		if (account.isSigner && !equal(account.address, vault))
			throw new TypeError("Only the subaccount vault can be a CPI signer");
		if (equal(account.address, target) && account.isWritable)
			throw new TypeError("CPI target cannot be writable");
	}
	return {
		programAddress: program,
		accounts: [
			{ address: wallet, isWritable: true, isSigner: false },
			{
				address: new Uint8Array(32),
				isWritable: false,
				isSigner: false,
			},
			{ address: record, isWritable: false, isSigner: false },
			{
				address: vault,
				isWritable: input.action.accounts.some(
					(account) => equal(account.address, vault) && account.isWritable,
				),
				isSigner: false,
			},
			{ address: target, isWritable: false, isSigner: false },
			...input.action.accounts.map((account) => ({
				address: bytes(account.address, 32, "CPI account"),
				isWritable: account.isWritable,
				isSigner: false,
			})),
		],
		data: Uint8Array.of(42),
	};
}

const range = (value: number, min: number, max: number) => {
	if (!Number.isInteger(value) || value < min || value > max) fail("Value out of range");
	return value;
};
export interface ScopedInput {
	programAddress: Uint8Array;
	walletAddress: Uint8Array;
	signerAddress: Uint8Array;
	policyAddress: Uint8Array;
	controlAddress: Uint8Array;
	vaultAddress: Uint8Array;
	algorithm: PasskeyWalletAlgorithm;
}
export function snapshotScopedInput(input: ScopedInput): ScopedInput {
	return {
		programAddress: address(input.programAddress),
		walletAddress: address(input.walletAddress),
		signerAddress: address(input.signerAddress),
		policyAddress: address(input.policyAddress),
		controlAddress: address(input.controlAddress),
		vaultAddress: address(input.vaultAddress),
		algorithm: input.algorithm,
	};
}
export function snapshotScopedCall(call: PasskeyWalletCpiAction): PasskeyWalletCpiAction {
	return {
		targetProgram: address(call.targetProgram),
		accounts: call.accounts.map((account) => ({ ...account, address: address(account.address) })),
		data: bytes(call.data, undefined, "CPI data"),
	};
}
function checkCalls(
	input: ScopedInput,
	calls: readonly PasskeyWalletCpiAction[],
	payload?: Uint8Array,
): void {
	range(calls.length, 1, 255);
	distinct([
		input.walletAddress,
		input.signerAddress,
		input.policyAddress,
		input.controlAddress,
		input.vaultAddress,
		...(payload ? [payload] : []),
	]);
	const protectedKeys = [
		input.walletAddress,
		input.signerAddress,
		input.policyAddress,
		input.controlAddress,
		input.programAddress,
		...(payload ? [payload] : []),
	];
	const table: Uint8Array[] = [];
	const add = (key: Uint8Array) => {
		if (!table.some((item) => equal(item, key))) table.push(key);
	};
	for (const call of calls) {
		range(call.data.length, 0, 1024);
		distinct(call.accounts.map((account) => account.address));
		for (const key of [call.targetProgram, ...call.accounts.map((account) => account.address)]) {
			if (protectedKeys.some((item) => equal(key, item)))
				fail("CPI receives protected permission account");
			add(key);
		}
		if (equal(call.targetProgram, input.vaultAddress)) fail("Vault cannot be a target program");
		for (const account of call.accounts)
			if (account.isSigner && !equal(account.address, input.vaultAddress))
				fail("Only the vault may sign a scoped CPI");
	}
	if (table.length > 32) fail("Scoped batch exceeds 32 table keys");
}
function selected(value: PasskeyWalletInstruction, input: ScopedInput): PasskeyWalletInstruction {
	const signer = address(input.signerAddress);
	if (!signer.some(Boolean)) fail("Signer address must be nonzero");
	if (value.accounts.some((account) => equal(account.address, signer)))
		fail("Signer record must differ from execution accounts");
	return {
		...value,
		accounts: [
			...value.accounts.slice(0, 2),
			meta(signer, input.algorithm === PasskeyWalletAlgorithm.Winternitz),
			...value.accounts.slice(2),
		],
		data: Uint8Array.of(value.data[0] === 2 ? 16 : 17),
	};
}
function scoped(value: PasskeyWalletInstruction, input: ScopedInput): PasskeyWalletInstruction {
	const result = {
		...value,
		accounts: [
			...value.accounts.slice(0, 3),
			meta(input.policyAddress, true),
			meta(input.controlAddress),
			...value.accounts.slice(3),
		],
	};
	// The vault remains writable even when the particular call uses it read-only.
	result.accounts[5] = { ...result.accounts[5]!, isWritable: true };
	if (input.algorithm === PasskeyWalletAlgorithm.Es256) {
		if (result.accounts.some((account) => equal(account.address, instructionsSysvar())))
			fail("Instructions sysvar aliases execution account");
		result.accounts.push(meta(instructionsSysvar()));
	}
	return result;
}
export function createScopedExecuteDescriptor(
	input: ScopedInput & { payloadAddress: Uint8Array; action: PasskeyWalletCpiAction },
): PasskeyWalletInstruction {
	const base = snapshotScopedInput(input),
		payload = address(input.payloadAddress),
		action = snapshotScopedCall(input.action);
	checkCalls(base, [action], payload);
	if (32 + encodePasskeyWalletCpiAction(action).length > 1619)
		fail("Scoped action exceeds 1619 bytes");
	return scoped(
		selected(createExecuteDescriptor({ ...base, payloadAddress: payload, action }), base),
		base,
	);
}
export async function createScopedBatchExecuteDescriptor(
	input: ScopedInput & { payloadAddress: Uint8Array; action: PasskeyWalletBatchAction },
): Promise<PasskeyWalletInstruction> {
	const base = snapshotScopedInput(input),
		payload = address(input.payloadAddress),
		action = { instructions: input.action.instructions.map(snapshotScopedCall) };
	checkCalls(base, action.instructions, payload);
	return scoped(
		selected(
			await createBatchExecuteDescriptor({ ...base, payloadAddress: payload, action }),
			base,
		),
		base,
	);
}

/** Validate a scoped call before requesting approval. */
export function validateScopedExecution(
	input: ScopedInput & { action: PasskeyWalletCpiAction },
): void {
	createScopedExecuteDescriptor({ ...input, payloadAddress: input.programAddress });
}
/** Snapshot and validate scoped batch privileges before requesting approval. */
export async function validateScopedBatchExecution(
	input: ScopedInput & { action: PasskeyWalletBatchAction },
): Promise<void> {
	await createScopedBatchExecuteDescriptor({ ...input, payloadAddress: input.programAddress });
}
