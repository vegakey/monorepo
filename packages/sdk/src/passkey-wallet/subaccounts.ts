/** Root-approved subaccounts isolate assets in a separate program-derived vault. */
import {
	encodePasskeyWalletCpiAction,
	type PasskeyWalletCpiAction,
	type PasskeyWalletInstruction,
} from "../passkey-wallet";
import { inlineAuthorizationInstruction } from "./descriptors";
import { createSubaccountExecuteDescriptor } from "./scoped-descriptors";
import { bytes, concat, equal, integer } from "./bytes";

export interface PasskeyWalletSubaccountState {
	readonly vaultBump: number;
	readonly enabled: boolean;
	readonly parentWalletAddress: Uint8Array;
	readonly createdNonce: bigint;
}
export interface PasskeyWalletSubaccountCreateAction {
	readonly subaccountAddress: Uint8Array;
	readonly vaultBump: number;
}
export interface PasskeyWalletSubaccountToggleAction {
	readonly subaccountAddress: Uint8Array;
	readonly enabled: boolean;
}
export interface PasskeyWalletSubaccountExecuteAction {
	readonly subaccountAddress: Uint8Array;
	readonly action: PasskeyWalletCpiAction;
}
export interface PasskeyWalletSubaccountInstructionInput {
	readonly programAddress: Uint8Array;
	readonly walletAddress: Uint8Array;
	readonly subaccountAddress: Uint8Array;
}
export interface PasskeyWalletSubaccountExecuteInput
	extends PasskeyWalletSubaccountInstructionInput, PasskeyWalletSubaccountExecuteAction {
	readonly vaultAddress: Uint8Array;
}

function address(value: Uint8Array, name = "subaccount address"): Uint8Array {
	const result = bytes(value, 32, name);
	if (!result.some(Boolean)) throw new TypeError(`${name} must be nonzero`);
	return result;
}

/** Validate the account owner separately against the trusted program address. */
export function decodePasskeyWalletSubaccountState(
	data: Uint8Array,
	expected?: { walletAddress: Uint8Array },
): PasskeyWalletSubaccountState {
	const copy = bytes(data, undefined, "subaccount data");
	if (copy.length !== 128) throw new RangeError("Invalid subaccount data size");
	if (new TextDecoder().decode(copy.slice(0, 8)) !== "VGSUB001" || copy[9]! > 1)
		throw new TypeError("Invalid subaccount state header");
	if (copy.slice(10, 16).some(Boolean) || copy.slice(56).some(Boolean))
		throw new TypeError("Nonzero reserved subaccount bytes");
	const parentWalletAddress = address(copy.slice(16, 48), "parent wallet address");
	if (expected && !equal(parentWalletAddress, bytes(expected.walletAddress, 32, "wallet address")))
		throw new TypeError("Subaccount does not match its parent wallet");
	return {
		vaultBump: copy[8]!,
		enabled: copy[9] === 1,
		parentWalletAddress,
		createdNonce: new DataView(copy.buffer).getBigUint64(48, true),
	};
}

export function encodePasskeyWalletSubaccountCreateAction(
	input: PasskeyWalletSubaccountCreateAction,
): Uint8Array {
	return concat(
		address(input.subaccountAddress),
		Uint8Array.of(integer(input.vaultBump, 255, "vault bump")),
	);
}
export function encodePasskeyWalletSubaccountToggleAction(
	input: PasskeyWalletSubaccountToggleAction,
): Uint8Array {
	if (typeof input.enabled !== "boolean") throw new TypeError("enabled must be boolean");
	return concat(address(input.subaccountAddress), Uint8Array.of(input.enabled ? 1 : 0));
}
export function encodePasskeyWalletSubaccountExecuteAction(
	input: PasskeyWalletSubaccountExecuteAction,
): Uint8Array {
	return concat(address(input.subaccountAddress), encodePasskeyWalletCpiAction(input.action));
}

type InlineInput = PasskeyWalletSubaccountInstructionInput & {
	readonly authorizationPayload: Uint8Array;
};

function base(input: PasskeyWalletSubaccountInstructionInput) {
	const program = bytes(input.programAddress, 32, "program address");
	const wallet = bytes(input.walletAddress, 32, "wallet address");
	const record = address(input.subaccountAddress);
	const protectedAccounts = [wallet, record];
	if (
		protectedAccounts.some((key, index) =>
			protectedAccounts.slice(index + 1).some((other) => equal(key, other)),
		)
	)
		throw new TypeError("Wallet and subaccount accounts must differ");
	return { program, wallet, record, protectedAccounts };
}
function inline(value: PasskeyWalletInstruction, payload: Uint8Array, action: Uint8Array) {
	const result = inlineAuthorizationInstruction(value, payload);
	const length = new DataView(result.data.buffer).getUint16(17, true);
	if (!equal(result.data.slice(19, 19 + length), action))
		throw new TypeError("Authorization action does not match the subaccount action");
	return result;
}
function inlineManagement(input: InlineInput, tag: 40 | 41, action: Uint8Array) {
	const { program, wallet, record } = base(input);
	return inline(
		{
			programAddress: program,
			accounts: [
				{ address: wallet, isWritable: true, isSigner: false },
				{ address: new Uint8Array(32), isWritable: false, isSigner: false },
				{ address: record, isWritable: true, isSigner: tag === 40 },
			],
			data: Uint8Array.of(tag),
		},
		input.authorizationPayload,
		action,
	);
}
export function createPasskeyWalletInlineSubaccountCreateInstruction(
	input: InlineInput & PasskeyWalletSubaccountCreateAction,
): PasskeyWalletInstruction {
	return inlineManagement(input, 40, encodePasskeyWalletSubaccountCreateAction(input));
}
export function createPasskeyWalletInlineSubaccountToggleInstruction(
	input: InlineInput & PasskeyWalletSubaccountToggleAction,
): PasskeyWalletInstruction {
	return inlineManagement(input, 41, encodePasskeyWalletSubaccountToggleAction(input));
}

export function createPasskeyWalletInlineSubaccountExecuteInstruction(
	input: PasskeyWalletSubaccountExecuteInput & { readonly authorizationPayload: Uint8Array },
): PasskeyWalletInstruction {
	return inline(
		createSubaccountExecuteDescriptor(input),
		input.authorizationPayload,
		encodePasskeyWalletSubaccountExecuteAction(input),
	);
}
