/** Indexed CPI bundles. The signed table digest avoids repeating every address in the proof. */
import type {
	PasskeyWalletAccountMeta,
	PasskeyWalletCpiAction,
	PasskeyWalletInstruction,
} from "../passkey-wallet";
import { validatePasskeyWalletWireSignature } from "../passkey-wallet";
import { boundedBytes, bytes, concat, equal, sha256, u16 } from "./bytes";

export const PASSKEY_WALLET_MAX_BATCH_ACCOUNTS = 64;
export const PASSKEY_WALLET_MAX_BATCH_ACTION_SIZE = 1587;
const TABLE_DOMAIN = new TextEncoder().encode("vegakey-passkey-wallet-accounts-v1");

export interface PasskeyWalletBatchAction {
	readonly instructions: readonly PasskeyWalletCpiAction[];
}

/** Validate indexes, flags and complete consumption without trusting an account table. */
export function validatePasskeyWalletBatchAction(action: Uint8Array): void {
	if (action.length < 38 || action.length > PASSKEY_WALLET_MAX_BATCH_ACTION_SIZE)
		throw new RangeError("Invalid batch action length");
	const count = action[0]!;
	const calls = action[33]!;
	if (count < 1 || count > 64 || calls < 1)
		throw new RangeError("Invalid batch account or instruction count");
	let offset = 34;
	const used = new Set<number>();
	for (let i = 0; i < calls; i++) {
		if (offset + 2 > action.length) throw new RangeError("Truncated batch instruction");
		const program = action[offset++]!;
		const metas = action[offset++]!;
		if (program >= count || metas > 64 || offset + metas * 2 + 2 > action.length)
			throw new RangeError("Invalid batch instruction accounts");
		used.add(program);
		for (let j = 0; j < metas; j++) {
			const index = action[offset++]!;
			const flags = action[offset++]!;
			if (index >= count || flags > 3) throw new RangeError("Invalid batch account index or flags");
			used.add(index);
		}
		const size = action[offset]! | (action[offset + 1]! << 8);
		offset += 2;
		if (size > 1024 || offset + size > action.length)
			throw new RangeError("Invalid batch instruction data length");
		offset += size;
	}
	if (offset !== action.length || used.size !== count)
		throw new RangeError("Trailing batch bytes or unused account table entries");
}

function keyId(key: Uint8Array): string {
	return Array.from(key, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function compile(input: PasskeyWalletBatchAction) {
	if (
		!Array.isArray(input.instructions) ||
		input.instructions.length < 1 ||
		input.instructions.length > 255
	)
		throw new RangeError("Provide 1..255 CPI instructions");
	const accounts: { address: Uint8Array; isSigner: boolean; isWritable: boolean }[] = [];
	const indexes = new Map<string, number>();
	const index = (address: Uint8Array, writable: boolean, signer: boolean): number => {
		const key = bytes(address, 32, "batch account address");
		const id = keyId(key);
		let value = indexes.get(id);
		if (value === undefined) {
			if (accounts.length === 64) throw new RangeError("Batch exceeds 64 unique accounts");
			value = accounts.length;
			indexes.set(id, value);
			accounts.push({ address: key, isWritable: false, isSigner: false });
		}
		accounts[value]!.isWritable ||= writable;
		accounts[value]!.isSigner ||= signer;
		return value;
	};
	// Snapshot all caller-owned values before hashing asynchronously.
	const calls = input.instructions.map((call) => {
		const target = index(call.targetProgram, false, false);
		if (!Array.isArray(call.accounts) || call.accounts.length > 64)
			throw new RangeError("A CPI instruction supports at most 64 accounts");
		const metas = call.accounts.map((meta: PasskeyWalletAccountMeta) => {
			if (typeof meta.isSigner !== "boolean" || typeof meta.isWritable !== "boolean")
				throw new TypeError("Batch account privileges must be booleans");
			return Uint8Array.of(
				index(meta.address, meta.isWritable, meta.isSigner),
				(meta.isSigner ? 1 : 0) | (meta.isWritable ? 2 : 0),
			);
		});
		const data = boundedBytes(call.data, 0, 1024, "CPI data");
		return concat(
			Uint8Array.of(target, metas.length),
			...metas,
			u16(data.length, "CPI data length"),
			data,
		);
	});
	const count = Uint8Array.of(accounts.length);
	const digest = await sha256(concat(TABLE_DOMAIN, count, ...accounts.map((meta) => meta.address)));
	const action = concat(count, digest, Uint8Array.of(calls.length), ...calls);
	validatePasskeyWalletBatchAction(action);
	return { action, accounts };
}

/** The root approval commits every table key, instruction, privilege and byte in order. */
export async function encodePasskeyWalletBatchAction(
	input: PasskeyWalletBatchAction,
): Promise<Uint8Array> {
	return (await compile(input)).action;
}

interface BatchInstructionInput {
	programAddress: Uint8Array;
	walletAddress: Uint8Array;
	vaultAddress: Uint8Array;
	action: PasskeyWalletBatchAction;
}

async function build(input: BatchInstructionInput) {
	const program = bytes(input.programAddress, 32, "program address");
	const wallet = bytes(input.walletAddress, 32, "wallet address");
	const vault = bytes(input.vaultAddress, 32, "vault address");
	const compiled = await compile(input.action);
	if (compiled.accounts.some((meta) => equal(meta.address, wallet) || equal(meta.address, program)))
		throw new TypeError("Batch cannot receive wallet state or invoke the wallet program");
	const table = compiled.accounts.map((meta) => ({
		...meta,
		isSigner: meta.isSigner && !equal(meta.address, vault),
	}));
	const vaultWritable = table.some((meta) => equal(meta.address, vault) && meta.isWritable);
	const accounts: PasskeyWalletAccountMeta[] = [
		{ address: wallet, isWritable: true, isSigner: false },
		{ address: vault, isWritable: vaultWritable, isSigner: false },
		...table,
	];
	return { programAddress: program, accounts, action: compiled.action };
}

/** Internal preapproval validation; no proof or account transport is required. */
export async function validateRootBatchExecution(input: BatchInstructionInput): Promise<void> {
	await build(input);
}

export async function createBatchExecuteDescriptor(
	input: BatchInstructionInput & { payloadAddress: Uint8Array },
): Promise<PasskeyWalletInstruction> {
	const payload = bytes(input.payloadAddress, 32, "payload address");
	const value = await build(input);
	if (value.accounts.some((meta) => equal(meta.address, payload)))
		throw new TypeError("Batch cannot receive its authorization payload");
	return {
		programAddress: value.programAddress,
		accounts: [
			value.accounts[0]!,
			{ address: payload, isWritable: false, isSigner: false },
			...value.accounts.slice(1),
		],
		data: Uint8Array.of(10),
	};
}

/** Carry the original root authorization envelope directly in tag 138. */
export async function createPasskeyWalletInlineBatchExecuteInstruction(
	input: BatchInstructionInput & { authorizationPayload: Uint8Array },
): Promise<PasskeyWalletInstruction> {
	const payload = boundedBytes(input.authorizationPayload, 124, 8192, "authorization payload");
	const value = await build(input);
	const view = new DataView(payload.buffer);
	const actionLength = view.getUint16(16, true);
	let offset = 18 + actionLength;
	if (offset + 2 > payload.length || !equal(payload.slice(18, offset), value.action))
		throw new TypeError("Authorization action does not match the CPI bundle");
	const authLength = view.getUint16(offset, true);
	offset += 2 + authLength;
	if (authLength !== 37 || offset + 2 > payload.length)
		throw new TypeError("Invalid authorization authenticator length");
	const clientLength = view.getUint16(offset, true);
	offset += 2 + clientLength;
	if (clientLength < 1 || clientLength > 1024)
		throw new TypeError("Invalid authorization client or signature length");
	validatePasskeyWalletWireSignature(payload.slice(offset));
	return {
		programAddress: value.programAddress,
		accounts: value.accounts,
		data: concat(Uint8Array.of(138), payload),
	};
}
