/** Private account descriptors shared by inline and native instruction builders. */
import {
	encodePasskeyWalletCpiAction,
	validatePasskeyWalletAction,
	validatePasskeyWalletWireSignature,
	type PasskeyWalletInstruction,
	type PasskeyWalletCpiAction,
	type PasskeyWalletAccountMeta,
} from "../passkey-wallet";
import { boundedBytes, bytes, concat, equal } from "./bytes";
export { createBatchExecuteDescriptor, validateRootBatchExecution } from "./batch";
function meta(address: Uint8Array, isWritable = false, isSigner = false): PasskeyWalletAccountMeta {
	return { address: bytes(address, 32, "account address"), isWritable, isSigner };
}
function instruction(
	programAddress: Uint8Array,
	accounts: readonly PasskeyWalletAccountMeta[],
	data: Uint8Array,
): PasskeyWalletInstruction {
	return { programAddress: bytes(programAddress, 32, "program address"), accounts, data };
}
export function createExecuteDescriptor(input: {
	programAddress: Uint8Array;
	walletAddress: Uint8Array;
	payloadAddress: Uint8Array;
	vaultAddress: Uint8Array;
	action: PasskeyWalletCpiAction;
}): PasskeyWalletInstruction {
	const action = encodePasskeyWalletCpiAction(input.action);
	if (
		input.action.accounts.some(
			(account) => account.isSigner && !equal(account.address, input.vaultAddress),
		)
	)
		throw new TypeError("Only the vault can be a CPI signer");
	const program = bytes(input.programAddress, 32, "program address");
	const wallet = bytes(input.walletAddress, 32, "wallet address");
	if (
		equal(action.slice(0, 32), program) ||
		input.action.accounts.some((account) => equal(account.address, wallet))
	)
		throw new TypeError("Invalid CPI target or wallet state account");
	const accounts = input.action.accounts.map((account) =>
		meta(
			account.address,
			account.isWritable,
			account.isSigner && !equal(account.address, input.vaultAddress),
		),
	);
	const vaultWritable = input.action.accounts.some(
		(account) => equal(account.address, input.vaultAddress) && account.isWritable,
	);
	return instruction(
		program,
		[
			meta(wallet, true),
			meta(input.payloadAddress),
			meta(input.vaultAddress, vaultWritable),
			meta(input.action.targetProgram),
			...accounts,
		],
		Uint8Array.of(2),
	);
}
export function inlineAuthorizationInstruction(
	descriptor: PasskeyWalletInstruction,
	authorizationPayload: Uint8Array,
): PasskeyWalletInstruction {
	if (![2, 9, 10, 13, 14, 16, 17, 18, 19, 20, 21, 40, 41, 42, 43].includes(descriptor.data[0]!))
		throw new TypeError("Unsupported inline authorization kind");
	const payload = boundedBytes(authorizationPayload, 124, 8192, "authorization payload");
	const view = new DataView(payload.buffer);
	const actionLength = view.getUint16(16, true);
	let offset = 18 + actionLength;
	if (offset + 2 > payload.length) throw new TypeError("Invalid authorization action length");
	validatePasskeyWalletAction(descriptor.data[0]!, payload.slice(18, offset));
	const authenticatorLength = view.getUint16(offset, true);
	offset += 2 + authenticatorLength;
	if (authenticatorLength !== 37 || offset + 2 > payload.length)
		throw new TypeError("Invalid authorization authenticator length");
	const clientLength = view.getUint16(offset, true);
	offset += 2 + clientLength;
	if (clientLength < 1 || clientLength > 1024)
		throw new TypeError("Invalid authorization client or signature length");
	validatePasskeyWalletWireSignature(payload.slice(offset));
	return instruction(
		descriptor.programAddress,
		descriptor.accounts.filter((_, index) => index !== 1),
		concat(Uint8Array.of(0x80 | descriptor.data[0]!), payload),
	);
}
