/** Additional immutable CPI authorizers. The wallet root retains all administration. */
import {
	getPasskeyWalletAlgorithmAdapter,
	validatePasskeyWalletOrigin,
	PasskeyWalletAlgorithm,
	type PasskeyWalletInstruction,
	type PasskeyWalletState,
} from "../passkey-wallet";
import { bytes, concat, equal } from "./bytes";
import { inlineAuthorizationInstruction } from "./descriptors";

export interface PasskeyWalletSignerState {
	readonly status: "pending" | "active" | "revoked" | "prepared";
	readonly parentWalletAddress: Uint8Array;
	readonly vaultBump: number;
	readonly algorithm: PasskeyWalletAlgorithm;
	readonly publicKey: Uint8Array | null;
	/** Rotating Winternitz verification key. Null for stateless algorithms. */
	readonly currentPublicKey: Uint8Array | null;
	readonly keyIdentity: Uint8Array;
	/** Algorithm identity using the same field name as the wallet decoder. */
	readonly rootIdentity: Uint8Array;
	readonly publicKeyHash: Uint8Array | null;
	readonly domain: Uint8Array;
	readonly rpIdHash: Uint8Array;
	readonly origin: string;
	readonly origins: readonly string[];
	readonly originMode: 1;
	readonly preparedVerifyingKey: Uint8Array;
	/** Immutable scoped policy pointer. Null only while ML-DSA key preparation awaits enrollment. */
	readonly policyAddress: Uint8Array | null;
}

function signerAddress(value: Uint8Array): Uint8Array {
	const address = bytes(value, 32, "signer address");
	if (!address.some(Boolean)) throw new TypeError("Signer address must be nonzero");
	return address;
}

/** Decodes only VGSIG001 records. Optional wallet binding checks every copied policy field. */
export function decodePasskeyWalletSignerState(
	data: Uint8Array,
	expected?: { walletAddress: Uint8Array; walletState: PasskeyWalletState },
): PasskeyWalletSignerState {
	const copy = bytes(data, undefined, "signer data");
	if (copy.length < 384) throw new RangeError("Invalid signer data size");
	const algorithm =
		copy[12] === 0
			? PasskeyWalletAlgorithm.MlDsa44
			: copy[12] === 1
				? PasskeyWalletAlgorithm.Es256
				: copy[12] === 2
					? PasskeyWalletAlgorithm.Falcon512
					: copy[12] === 3
						? PasskeyWalletAlgorithm.Winternitz
						: undefined;
	if (algorithm === undefined) throw new TypeError("Invalid signer algorithm");
	const adapter = getPasskeyWalletAlgorithmAdapter(algorithm);
	if (copy.length !== adapter.accountSize)
		throw new RangeError("Signer data size does not match its algorithm");
	if (
		new TextDecoder().decode(copy.slice(0, 8)) !== "VGSIG001" ||
		copy[8] !== 0 ||
		copy[10]! > 3 ||
		(copy[10] === 3 && algorithm !== PasskeyWalletAlgorithm.MlDsa44) ||
		copy[11] !== 1 ||
		copy[13] !== 0
	)
		throw new TypeError("Invalid signer state header");
	for (const [start, end] of [
		[14, 24],
		[282, 288],
		[352, 384],
	] as const)
		if (copy.slice(start, end).some(Boolean)) throw new TypeError("Nonzero reserved signer bytes");
	const view = new DataView(copy.buffer);
	const length = view.getUint16(88, true);
	if (length < 1 || length > 192 || copy.slice(90 + length, 282).some(Boolean))
		throw new TypeError("Invalid signer origin storage");
	const origins = new TextDecoder("utf-8", { fatal: true })
		.decode(copy.slice(90, 90 + length))
		.split("\n");
	if (origins.length > 8 || new Set(origins).size !== origins.length)
		throw new TypeError("Invalid signer origin list");
	for (const origin of origins) validatePasskeyWalletOrigin(origin);
	const domain = copy.slice(24, 56);
	const rpIdHash = copy.slice(56, 88);
	if (!domain.some(Boolean) || !rpIdHash.some(Boolean))
		throw new TypeError("Invalid signer policy");
	const parentWalletAddress = signerAddress(copy.slice(288, 320));
	const pointer = copy.slice(320, 352);
	const policyAddress = pointer.some(Boolean) ? pointer : null;
	if (copy[10] === 3 && policyAddress)
		throw new TypeError("Prepared signer cannot have a policy binding");
	if (copy[10] !== 3 && !policyAddress)
		throw new TypeError("Enrolled signer requires a scoped policy binding");
	const publicKey = adapter.storesPublicKey
		? adapter.validatePublicKey(copy.slice(384, 384 + adapter.publicKeySize))
		: null;
	const currentPublicKey =
		algorithm === PasskeyWalletAlgorithm.Winternitz
			? adapter.validatePublicKey(copy.slice(425, 466))
			: null;
	if (
		adapter.storesPublicKey &&
		!adapter.delegateOnly &&
		copy.slice(384 + adapter.publicKeySize).some(Boolean)
	)
		throw new TypeError("Nonzero reserved ES256 signer key storage");
	const keyIdentity = adapter.validateRootIdentity(adapter.rootIdentityFromState(copy));
	const status =
		copy[10] === 0
			? "pending"
			: copy[10] === 1
				? "active"
				: copy[10] === 2
					? "revoked"
					: "prepared";
	const state: PasskeyWalletSignerState = {
		status,
		parentWalletAddress,
		vaultBump: copy[9]!,
		algorithm,
		publicKey,
		currentPublicKey,
		keyIdentity,
		rootIdentity: keyIdentity.slice(),
		publicKeyHash: adapter.storesPublicKey ? null : keyIdentity.slice(),
		domain,
		rpIdHash,
		origin: origins[0]!,
		origins,
		originMode: 1,
		preparedVerifyingKey: copy.slice(384, adapter.preparedKeyEnd),
		policyAddress,
	};
	if (expected) {
		const wallet = expected.walletState;
		if (
			!equal(parentWalletAddress, bytes(expected.walletAddress, 32, "wallet address")) ||
			state.vaultBump !== wallet.vaultBump ||
			!equal(domain, wallet.domain) ||
			!equal(rpIdHash, wallet.rpIdHash) ||
			origins.length !== wallet.origins.length ||
			origins.some((origin, index) => origin !== wallet.origins[index])
		)
			throw new TypeError("Signer does not match its parent wallet policy");
	}
	return state;
}

/** Validates the raw key against the immutable prepared-key identity retained on chain. */
export function validatePasskeyWalletSignerPublicKey(
	state: PasskeyWalletSignerState,
	publicKey: Uint8Array,
): Uint8Array {
	const adapter = getPasskeyWalletAlgorithmAdapter(state.algorithm);
	const key = adapter.validatePublicKey(publicKey);
	if (
		!equal(adapter.rootIdentityFromPublicKey(key), adapter.validateRootIdentity(state.keyIdentity))
	)
		throw new TypeError("Signer public key does not match its immutable identity");
	return key;
}

export interface PasskeyWalletSignerPreparation {
	readonly signerAddress: Uint8Array;
	readonly algorithm: PasskeyWalletAlgorithm;
	readonly publicKey: Uint8Array;
}
/** ML-DSA key preparation is a separate transaction and grants no signer authority. */
export function encodePasskeyWalletPrepareSignerAction(
	input: PasskeyWalletSignerPreparation,
): Uint8Array {
	if (input.algorithm !== PasskeyWalletAlgorithm.MlDsa44)
		throw new TypeError("Signer preparation requires ML-DSA-44");
	const adapter = getPasskeyWalletAlgorithmAdapter(input.algorithm);
	return concat(
		signerAddress(input.signerAddress),
		Uint8Array.of(adapter.id),
		adapter.validatePublicKey(input.publicKey),
	);
}
export function encodePasskeyWalletRevokeSignerAction(input: {
	signerAddress: Uint8Array;
}): Uint8Array {
	return signerAddress(input.signerAddress);
}
export const encodePasskeyWalletActivateSignerAction = encodePasskeyWalletRevokeSignerAction;
export const encodePasskeyWalletCloseSignerAction = encodePasskeyWalletRevokeSignerAction;
interface SignerInstructionInput {
	programAddress: Uint8Array;
	walletAddress: Uint8Array;
	signerAddress: Uint8Array;
}
type InlineSignerInput = SignerInstructionInput & { authorizationPayload: Uint8Array };

export function createPasskeyWalletInlinePrepareSignerInstruction(
	input: SignerInstructionInput & PasskeyWalletSignerPreparation,
): PasskeyWalletInstruction {
	const action = encodePasskeyWalletPrepareSignerAction(input);
	const wallet = bytes(input.walletAddress, 32, "wallet address");
	const signer = signerAddress(input.signerAddress);
	if (equal(wallet, signer)) throw new TypeError("Wallet and signer accounts must differ");
	return {
		programAddress: bytes(input.programAddress, 32, "program address"),
		accounts: [
			{ address: wallet, isWritable: true, isSigner: false },
			{ address: signer, isWritable: true, isSigner: true },
		],
		data: concat(Uint8Array.of(143), action),
	};
}
function inline(
	value: PasskeyWalletInstruction,
	payload: Uint8Array,
	action: Uint8Array,
): PasskeyWalletInstruction {
	const result = inlineAuthorizationInstruction(value, payload);
	const length = new DataView(result.data.buffer).getUint16(17, true);
	if (!equal(result.data.slice(19, 19 + length), action))
		throw new TypeError("Authorization action does not match the signer action");
	return result;
}
// The shared envelope encoder removes this temporary payload position before returning.
function inlineManagement(
	input: InlineSignerInput,
	tag: 13 | 14,
	action: Uint8Array,
): PasskeyWalletInstruction {
	const wallet = bytes(input.walletAddress, 32, "wallet address");
	const signer = signerAddress(input.signerAddress);
	if (equal(wallet, signer)) throw new TypeError("Wallet and signer accounts must differ");
	return inline(
		{
			programAddress: bytes(input.programAddress, 32, "program address"),
			accounts: [
				{ address: wallet, isWritable: true, isSigner: false },
				{ address: new Uint8Array(32), isWritable: false, isSigner: false },
				{ address: signer, isWritable: true, isSigner: false },
			],
			data: Uint8Array.of(tag),
		},
		input.authorizationPayload,
		action,
	);
}
export function createPasskeyWalletInlineRevokeSignerInstruction(
	input: InlineSignerInput,
): PasskeyWalletInstruction {
	return inlineManagement(input, 13, encodePasskeyWalletRevokeSignerAction(input));
}
export function createPasskeyWalletInlineActivateSignerInstruction(
	input: InlineSignerInput,
): PasskeyWalletInstruction {
	return inlineManagement(input, 14, encodePasskeyWalletActivateSignerAction(input));
}

type CloseSignerInput = SignerInstructionInput & {
	policyAddress?: Uint8Array;
	vaultAddress: Uint8Array;
};
function closeSignerAccounts(input: CloseSignerInput) {
	const wallet = bytes(input.walletAddress, 32, "wallet address");
	const signer = signerAddress(input.signerAddress);
	const policy =
		input.policyAddress === undefined
			? new Uint8Array(32)
			: bytes(input.policyAddress, 32, "policy address");
	const vault = bytes(input.vaultAddress, 32, "vault address");
	const addresses = [wallet, signer, policy, vault];
	for (let index = 0; index < addresses.length; index++)
		for (let prior = 0; prior < index; prior++)
			if (equal(addresses[index]!, addresses[prior]!))
				throw new TypeError("Wallet, signer, policy and vault accounts must differ");
	return { wallet, signer, policy, vault };
}
export function createPasskeyWalletInlineCloseSignerInstruction(
	input: CloseSignerInput & { authorizationPayload: Uint8Array },
): PasskeyWalletInstruction {
	const { wallet, signer, policy, vault } = closeSignerAccounts(input);
	return inline(
		{
			programAddress: bytes(input.programAddress, 32, "program address"),
			accounts: [
				{ address: wallet, isWritable: true, isSigner: false },
				{ address: new Uint8Array(32), isWritable: false, isSigner: false },
				{ address: signer, isWritable: true, isSigner: false },
				{ address: policy, isWritable: false, isSigner: false },
				{ address: vault, isWritable: true, isSigner: false },
			],
			data: Uint8Array.of(43),
		},
		input.authorizationPayload,
		encodePasskeyWalletCloseSignerAction(input),
	);
}
