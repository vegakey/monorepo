/** Portable wire builders for the local passkey wallet v1 program.
 * Addresses are raw 32-byte public keys. Callers derive PDAs and create rent-exempt
 * wallet accounts with their Solana transport. No signing keys are held here.
 */
import { shake256 } from "@noble/hashes/sha3.js";
import { sha256 as sha256Digest } from "@noble/hashes/sha2.js";
import { validatePasskeyWalletBatchAction } from "./passkey-wallet/batch";
import { validatePasskeyWalletPermissionAction } from "./passkey-wallet/permission-policy";
export {
	PASSKEY_WALLET_MAX_BATCH_ACCOUNTS,
	PASSKEY_WALLET_MAX_BATCH_ACTION_SIZE,
	encodePasskeyWalletBatchAction,
	validatePasskeyWalletBatchAction,
	createPasskeyWalletInlineBatchExecuteInstruction,
	type PasskeyWalletBatchAction,
} from "./passkey-wallet/batch";
import {
	createExecuteDescriptor,
	inlineAuthorizationInstruction,
} from "./passkey-wallet/descriptors";
export * from "./passkey-wallet/signers";
export * from "./passkey-wallet/native-grants";
export * from "./passkey-wallet/subaccounts";
export * from "./passkey-wallet/permissions";
export * from "./passkey-wallet/permission-request";
export * from "./passkey-wallet/winternitz";
import {
	base64url,
	boundedBytes,
	bytes,
	concat,
	equal,
	integer,
	sha256,
	u16,
	u64,
} from "./passkey-wallet/bytes";

export const PASSKEY_WALLET_ACCOUNT_SIZE = 20928;
export const PASSKEY_WALLET_PUBLIC_KEY_SIZE = 1312;
export const PASSKEY_WALLET_SIGNATURE_SIZE = 2420;
export const PASSKEY_WALLET_ES256_PUBLIC_KEY_SIZE = 33;
export const PASSKEY_WALLET_ES256_SIGNATURE_SIZE = 64;
export const PASSKEY_WALLET_FALCON_PUBLIC_KEY_SIZE = 897;
export const PASSKEY_WALLET_FALCON_SIGNATURE_SIZE = 666;
export const PASSKEY_WALLET_FALCON_ACCOUNT_SIZE = 1440;
export const PASSKEY_WALLET_FALCON_PREPARED_KEY_SIZE = 1024;
export const PASSKEY_WALLET_WINTERNITZ_PUBLIC_KEY_SIZE = 41;
export const PASSKEY_WALLET_WINTERNITZ_OTS_SIGNATURE_SIZE = 849;
export const PASSKEY_WALLET_WINTERNITZ_SIGNATURE_SIZE = 890;
export const PASSKEY_WALLET_WINTERNITZ_ACCOUNT_SIZE = 466;
export enum PasskeyWalletAlgorithm {
	MlDsa44 = "ml-dsa-44",
	Es256 = "es256",
	Falcon512 = "falcon-512",
	Winternitz = "winternitz",
}
const INSTRUCTIONS_SYSVAR = Object.freeze([
	6, 167, 213, 23, 24, 123, 209, 102, 53, 218, 212, 4, 85, 253, 194, 192, 193, 36, 198, 143, 33, 86,
	117, 165, 219, 186, 203, 95, 8, 0, 0, 0,
]);
const SECP256R1_PROGRAM = Object.freeze([
	6, 146, 13, 236, 47, 234, 113, 181, 183, 35, 129, 77, 116, 45, 169, 3, 28, 131, 231, 95, 219, 121,
	93, 86, 142, 117, 71, 128, 32, 0, 0, 0,
]);
export const PASSKEY_WALLET_INSTRUCTIONS_SYSVAR = new Uint8Array(INSTRUCTIONS_SYSVAR);
export const PASSKEY_WALLET_SECP256R1_PROGRAM = new Uint8Array(SECP256R1_PROGRAM);
// SEC 2 secp256r1 order. Solana's precompile requires 0 < s <= n/2.
const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
export interface PasskeyWalletAccountMeta {
	readonly address: Uint8Array;
	readonly isSigner: boolean;
	readonly isWritable: boolean;
}
export interface PasskeyWalletInstruction {
	readonly programAddress: Uint8Array;
	readonly accounts: readonly PasskeyWalletAccountMeta[];
	readonly data: Uint8Array;
}
export interface PasskeyWalletCpiAction {
	readonly targetProgram: Uint8Array;
	readonly accounts: readonly PasskeyWalletAccountMeta[];
	readonly data: Uint8Array;
}
export interface PasskeyWalletAuthorization {
	readonly programAddress: Uint8Array;
	readonly walletAddress: Uint8Array;
	readonly domain: Uint8Array;
	/** Root revocations use wallet.ownerSequence; scoped execution uses its policy sequence;
	 * other actions use wallet.nonce. The challenge encoder selects the domain from kind. */
	readonly nonce: bigint;
	readonly expiry: bigint;
	readonly kind: 2 | 9 | 10 | 13 | 14 | 16 | 17 | 18 | 19 | 20 | 21 | 40 | 41 | 42 | 43;
	/** Exact encoded action. Selected-signer execution includes the signer address prefix. */
	readonly action: Uint8Array;
}
export interface PasskeyWalletAssertion {
	readonly authenticatorData: Uint8Array;
	readonly clientDataJSON: Uint8Array;
	readonly signature: Uint8Array;
}
export interface PasskeyWalletAssertionPolicy {
	readonly rpIdHash: Uint8Array;
	readonly origin: string;
}
export interface PasskeyWalletState {
	/** Root activation was verified by the program. */
	readonly activated: boolean;
	readonly algorithm: PasskeyWalletAlgorithm;
	/** Compressed SEC1 P-256 root key, or null for a prepared root. */
	readonly publicKey: Uint8Array | null;
	/** Program-retained identity used by the activation policy commitment. */
	readonly rootIdentity: Uint8Array;
	/** SHA256(raw Falcon public key), ML-DSA's 64-byte SHAKE digest or null for ES256. */
	readonly publicKeyHash: Uint8Array | null;
	readonly busy: boolean;
	readonly vaultBump: number;
	readonly nonce: bigint;
	/** Root-only sequence used by revocations; every successful root action advances it. */
	readonly ownerSequence: bigint;
	readonly domain: Uint8Array;
	readonly rpIdHash: Uint8Array;
	readonly origin: string;
	/** Immutable exact origin list. */
	readonly origins: readonly string[];
	/** Stored exact origin-list encoding. */
	readonly originMode: 1;
	/** Opaque upstream prepared key bytes. Falcon excludes its separate 32-byte digest. */
	readonly preparedVerifyingKey: Uint8Array;
}

function algorithmValue(value: PasskeyWalletAlgorithm | undefined): PasskeyWalletAlgorithm {
	if (value !== undefined && !Object.hasOwn(ALGORITHM_ADAPTERS, value))
		throw new TypeError("Unsupported wallet algorithm");
	return value ?? PasskeyWalletAlgorithm.MlDsa44;
}
/** Required wallet state allocation for the selected algorithm. */
export function getPasskeyWalletAccountSize(algorithm?: PasskeyWalletAlgorithm): number {
	return getPasskeyWalletAlgorithmAdapter(algorithm).accountSize;
}
export function getPasskeyWalletPublicKeySize(algorithm?: PasskeyWalletAlgorithm): number {
	return getPasskeyWalletAlgorithmAdapter(algorithm).publicKeySize;
}
function winternitzPublicKey(value: Uint8Array): Uint8Array {
	const key = bytes(value, PASSKEY_WALLET_WINTERNITZ_PUBLIC_KEY_SIZE, "Winternitz public key");
	if (!key.some(Boolean)) throw new TypeError("Winternitz public key must be nonzero");
	return key;
}
/** Bind the next key to the exact common assertion message before one-time signing. */
export function createPasskeyWalletWinternitzDigest(
	message: Uint8Array,
	nextPublicKey: Uint8Array,
): Uint8Array {
	return sha256Digest(
		concat(
			new TextEncoder().encode("vegakey-winternitz-delegate-v1"),
			bytes(message, 69, "assertion message"),
			winternitzPublicKey(nextPublicKey),
		),
	);
}
/** The caller must durably reserve each one-time key before producing this proof. */
export function encodePasskeyWalletWinternitzSignature(input: {
	nextPublicKey: Uint8Array;
	signature: Uint8Array;
}): Uint8Array {
	return concat(
		winternitzPublicKey(input.nextPublicKey),
		bytes(
			input.signature,
			PASSKEY_WALLET_WINTERNITZ_OTS_SIGNATURE_SIZE,
			"Winternitz OTS signature",
		),
	);
}
export function normalizePasskeyWalletWinternitzSignature(value: Uint8Array): Uint8Array {
	const proof = bytes(value, PASSKEY_WALLET_WINTERNITZ_SIGNATURE_SIZE, "Winternitz proof");
	winternitzPublicKey(proof.slice(0, PASSKEY_WALLET_WINTERNITZ_PUBLIC_KEY_SIZE));
	return proof;
}
function rejectWinternitzRoot(): never {
	throw new TypeError("Winternitz is delegate-only and cannot initialize a wallet root");
}
function falconPublicKey(value: Uint8Array): Uint8Array {
	const key = bytes(value, PASSKEY_WALLET_FALCON_PUBLIC_KEY_SIZE, "Falcon-512 public key");
	if (key[0] !== 0x09) throw new TypeError("Falcon-512 public key must use header 0x09");
	return key;
}
/** Standard SHAKE Falcon compressed signatures are padded, never truncated.
 * Only the program establishes cryptographic validity.
 */
export function normalizePasskeyWalletFalconSignature(signature: Uint8Array): Uint8Array {
	const compressed = boundedBytes(signature, 41, 666, "Falcon-512 compressed signature");
	if (compressed[0] !== 0x39)
		throw new TypeError("Falcon-512 compressed signature must use header 0x39");
	const padded = new Uint8Array(PASSKEY_WALLET_FALCON_SIGNATURE_SIZE);
	padded.set(compressed);
	return padded;
}
function es256PublicKey(value: Uint8Array): Uint8Array {
	const key = bytes(value, 33, "ES256 compressed public key");
	if (key[0] !== 2 && key[0] !== 3)
		throw new TypeError("ES256 public key must use compressed SEC1 encoding");
	return key;
}
function bigEndian(value: Uint8Array): bigint {
	let result = 0n;
	for (const byte of value) result = (result << 8n) | BigInt(byte);
	return result;
}
function scalarBytes(value: bigint): Uint8Array {
	const out = new Uint8Array(32);
	for (let i = 31; i >= 0; i--) {
		out[i] = Number(value & 255n);
		value >>= 8n;
	}
	return out;
}
/** Strict WebAuthn DER ECDSA signature to compact r||s, normalized to low S.
 * Original authenticator data and client JSON must never be reserialized.
 */
export function normalizePasskeyWalletEs256Signature(signature: Uint8Array): Uint8Array {
	const der = boundedBytes(signature, 8, 72, "ES256 DER signature");
	if (der[0] !== 0x30 || der[1] !== der.length - 2)
		throw new TypeError("Invalid ES256 DER sequence");
	let offset = 2;
	const scalar = (): bigint => {
		if (der[offset++] !== 2) throw new TypeError("Invalid ES256 DER integer");
		const length = der[offset++]!;
		if (length < 1 || length > 33 || offset + length > der.length)
			throw new TypeError("Invalid ES256 DER integer length");
		const value = der.slice(offset, offset + length);
		offset += length;
		if ((value[0]! & 128) !== 0 || (value.length > 1 && value[0] === 0 && (value[1]! & 128) === 0))
			throw new TypeError("ES256 DER integers must be positive and minimally encoded");
		const number = bigEndian(value);
		if (number === 0n || number >= P256_ORDER)
			throw new RangeError("ES256 signature scalar is outside the curve order");
		return number;
	};
	const r = scalar();
	const s = scalar();
	if (offset !== der.length) throw new TypeError("Trailing ES256 DER signature bytes");
	return concat(scalarBytes(r), scalarBytes(s > P256_ORDER / 2n ? P256_ORDER - s : s));
}

function i64(value: bigint, name: string): Uint8Array {
	if (typeof value !== "bigint" || value < -(1n << 63n) || value >= 1n << 63n)
		throw new RangeError(`${name} must fit i64`);
	const out = new Uint8Array(8);
	new DataView(out.buffer).setBigInt64(0, value, true);
	return out;
}
function nonzero(value: Uint8Array, name: string): Uint8Array {
	const out = bytes(value, 32, name);
	if (!out.some(Boolean)) throw new RangeError(`${name} must be nonzero`);
	return out;
}
export function validatePasskeyWalletOrigin(origin: string): Uint8Array {
	if (typeof origin !== "string" || !/^[\x21-\x7e]{1,192}$/.test(origin))
		throw new TypeError("origin must be 1..192 ASCII bytes");
	let parsed: URL;
	try {
		parsed = new URL(origin);
	} catch {
		throw new TypeError("Invalid origin");
	}
	const host = parsed.hostname;
	if (
		!/^[a-zA-Z0-9.-]+$/.test(host) ||
		host.startsWith(".") ||
		host.endsWith(".") ||
		host.startsWith("-") ||
		host.endsWith("-") ||
		host.includes("..")
	)
		throw new TypeError("Origin host is outside the v1 profile");
	if (
		parsed.origin !== origin ||
		parsed.username ||
		parsed.password ||
		(parsed.protocol !== "https:" &&
			!(parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname)))
	)
		throw new TypeError("Origin must be an exact HTTPS or local HTTP origin");
	return new TextEncoder().encode(origin);
}
function meta(address: Uint8Array, isWritable = false, isSigner = false): PasskeyWalletAccountMeta {
	return { address: bytes(address, 32, "account address"), isSigner, isWritable };
}
function instruction(
	program: Uint8Array,
	accounts: PasskeyWalletAccountMeta[],
	data: Uint8Array,
): PasskeyWalletInstruction {
	return { programAddress: bytes(program, 32, "program address"), accounts, data };
}
function flag(value: boolean, name: string): boolean {
	if (typeof value !== "boolean") throw new TypeError(`${name} must be boolean`);
	return value;
}
function keyId(key: Uint8Array): string {
	return Array.from(key).join(",");
}

/** Seeds only. Derive the PDA under the actual runtime program address using your transport. */
export function getPasskeyWalletVaultSeeds(walletAddress: Uint8Array): readonly Uint8Array[] {
	return [new TextEncoder().encode("vegakey-vault-v1"), bytes(walletAddress, 32, "wallet address")];
}
/** Native ML-DSA wallet policy for multiple first-party hosts sharing an RP ID.
 * Origins are exact and immutable. The complete LF-separated list fits 192 bytes.
 */
export function encodePasskeyWalletMultiOriginInitialization(input: {
	domain: Uint8Array;
	rpIdHash: Uint8Array;
	origins: readonly string[];
	publicKey: Uint8Array;
}): Uint8Array {
	if (!Array.isArray(input.origins) || input.origins.length < 1 || input.origins.length > 8)
		throw new RangeError("Provide 1..8 exact origins");
	if (new Set(input.origins).size !== input.origins.length)
		throw new TypeError("Origins must be unique");
	for (const origin of input.origins) validatePasskeyWalletOrigin(origin);
	const origins = boundedBytes(
		new TextEncoder().encode(input.origins.join("\n")),
		1,
		192,
		"origins",
	);
	return concat(
		nonzero(input.domain, "domain"),
		nonzero(input.rpIdHash, "RP ID hash"),
		u16(origins.length, "origins length"),
		origins,
		bytes(input.publicKey, 1312, "ML-DSA public key"),
	);
}
/** Tag 8 policy: an immutable exact origin list and compressed native P-256 root. */
export function encodePasskeyWalletEs256Initialization(input: {
	domain: Uint8Array;
	rpIdHash: Uint8Array;
	origins: readonly string[];
	publicKey: Uint8Array;
}): Uint8Array {
	// Reuse the exact origin-list validation with the ES256 key-size bound.
	if (!Array.isArray(input.origins) || input.origins.length < 1 || input.origins.length > 8)
		throw new RangeError("Provide 1..8 exact origins");
	if (new Set(input.origins).size !== input.origins.length)
		throw new TypeError("Origins must be unique");
	for (const origin of input.origins) validatePasskeyWalletOrigin(origin);
	const origins = boundedBytes(
		new TextEncoder().encode(input.origins.join("\n")),
		1,
		192,
		"origins",
	);
	return concat(
		nonzero(input.domain, "domain"),
		nonzero(input.rpIdHash, "RP ID hash"),
		u16(origins.length, "origins length"),
		origins,
		es256PublicKey(input.publicKey),
	);
}
/** Tag 11 policy: an exact origin list and raw standard SHAKE Falcon-512 key.
 * This custom signer format does not define browser enrollment or a COSE key.
 */
export function encodePasskeyWalletFalconInitialization(
	input: Parameters<typeof encodePasskeyWalletEs256Initialization>[0],
): Uint8Array {
	const key = falconPublicKey(input.publicKey);
	// Share the established origin-list encoder with the same policy encoding.
	const policy = encodePasskeyWalletMultiOriginInitialization({
		...input,
		publicKey: new Uint8Array(PASSKEY_WALLET_PUBLIC_KEY_SIZE),
	});
	return concat(policy.slice(0, -PASSKEY_WALLET_PUBLIC_KEY_SIZE), key);
}
interface InlineInitializationInput {
	programAddress: Uint8Array;
	walletAddress: Uint8Array;
	initializationPayload: Uint8Array;
}
/** Initialize an immutable origin-list wallet directly from the exact policy bytes. */
export function createPasskeyWalletInlineMultiOriginInitializeInstruction(
	input: InlineInitializationInput,
): PasskeyWalletInstruction {
	return inlineInitialization(input, 7, 1312);
}
export function createPasskeyWalletInlineEs256InitializeInstruction(
	input: InlineInitializationInput,
): PasskeyWalletInstruction {
	return inlineInitialization(input, 8, 33);
}
export function createPasskeyWalletInlineFalconInitializeInstruction(
	input: InlineInitializationInput,
): PasskeyWalletInstruction {
	return inlineInitialization(input, 11, PASSKEY_WALLET_FALCON_PUBLIC_KEY_SIZE);
}
function inlineInitialization(
	input: InlineInitializationInput,
	tag: 7 | 8 | 11,
	keyLength: number,
): PasskeyWalletInstruction {
	const payload = boundedBytes(
		input.initializationPayload,
		67 + keyLength,
		258 + keyLength,
		"initialization payload",
	);
	const length = new DataView(payload.buffer).getUint16(64, true);
	if (length < 1 || length > 192 || payload.length !== 66 + length + keyLength)
		throw new TypeError("Invalid initialization payload length");
	const origin = new TextDecoder("utf-8", { fatal: true }).decode(payload.slice(66, 66 + length));
	const policy = {
		domain: payload.slice(0, 32),
		rpIdHash: payload.slice(32, 64),
		publicKey: payload.slice(66 + length),
	};
	const adapter = Object.values(ALGORITHM_ADAPTERS).find(
		(value) => value.initializationTag === tag,
	);
	if (!adapter) throw new TypeError("Unsupported initialization tag");
	const canonical = adapter.encodeInitialization({
		...policy,
		origins: origin.split("\n"),
	});
	return instruction(
		input.programAddress,
		[meta(input.walletAddress, true, true)],
		concat(Uint8Array.of(0x80 | tag), canonical),
	);
}

export function encodePasskeyWalletCpiAction(input: PasskeyWalletCpiAction): Uint8Array {
	if (!Array.isArray(input.accounts) || input.accounts.length > 16)
		throw new RangeError("At most 16 CPI accounts are supported");
	const seen = new Set<string>();
	const accounts = input.accounts.map((account) => {
		const key = bytes(account.address, 32, "CPI account");
		const id = keyId(key);
		if (seen.has(id)) throw new TypeError("CPI account keys must be unique");
		seen.add(id);
		return concat(
			key,
			Uint8Array.of(
				(flag(account.isSigner, "isSigner") ? 1 : 0) |
					(flag(account.isWritable, "isWritable") ? 2 : 0),
			),
		);
	});
	const data = boundedBytes(input.data, 0, 1024, "CPI data");
	return concat(
		bytes(input.targetProgram, 32, "target program"),
		Uint8Array.of(accounts.length),
		...accounts,
		u16(data.length, "data length"),
		data,
	);
}
/** Exact activation action. The host pins the full genesis hash to its RPC deployment. */
export async function encodePasskeyWalletActivationAction(input: {
	genesisHash: Uint8Array;
	ceremonyContext: Uint8Array;
	domain: Uint8Array;
	rpIdHash: Uint8Array;
	origins: readonly string[];
	originMode?: 1;
	algorithm?: PasskeyWalletAlgorithm;
	publicKey: Uint8Array;
}): Promise<Uint8Array> {
	const genesis = nonzero(input.genesisHash, "genesis hash");
	const context = nonzero(input.ceremonyContext, "ceremony context");
	const adapter = getPasskeyWalletAlgorithmAdapter(input.algorithm);
	const publicKey = adapter.validatePublicKey(input.publicKey);
	const commitment = await createPasskeyWalletActivationPolicyCommitment({
		domain: input.domain,
		rpIdHash: input.rpIdHash,
		origins: input.origins,
		...(input.originMode === undefined ? {} : { originMode: input.originMode }),
		algorithm: adapter.algorithm,
		rootIdentity: adapter.rootIdentityFromPublicKey(publicKey),
	});
	return concat(genesis, commitment, context);
}
/** Program-computable commitment to the initialized root and immutable WebAuthn policy.
 * ML-DSA uses its final 64-byte SHAKE digest; Falcon uses SHA256(raw public key).
 */
export async function createPasskeyWalletActivationPolicyCommitment(input: {
	domain: Uint8Array;
	rpIdHash: Uint8Array;
	origins: readonly string[];
	originMode?: 1;
	algorithm: PasskeyWalletAlgorithm;
	rootIdentity: Uint8Array;
}): Promise<Uint8Array> {
	const adapter = getPasskeyWalletAlgorithmAdapter(input.algorithm);
	if (adapter.delegateOnly) rejectWinternitzRoot();
	if (!Array.isArray(input.origins) || input.origins.length < 1 || input.origins.length > 8)
		throw new RangeError("Provide 1..8 exact origins");
	if (new Set(input.origins).size !== input.origins.length)
		throw new TypeError("Origins must be unique");
	const originMode = input.originMode ?? 1;
	if (originMode !== 1) throw new TypeError("Invalid activation origin mode");
	for (const origin of input.origins) validatePasskeyWalletOrigin(origin);
	const origins = boundedBytes(
		new TextEncoder().encode(input.origins.join("\n")),
		1,
		192,
		"origins",
	);
	return sha256(
		concat(
			new TextEncoder().encode("vegakey-passkey-wallet-activation-v1"),
			nonzero(input.domain, "domain"),
			nonzero(input.rpIdHash, "RP ID hash"),
			Uint8Array.of(originMode),
			u16(origins.length, "origins length"),
			origins,
			Uint8Array.of(adapter.id),
			adapter.validateRootIdentity(input.rootIdentity),
		),
	);
}
/** Strict action shape validation shared by root and selected-signer transports. */
export function validatePasskeyWalletAction(kind: number, action: Uint8Array): void {
	if (kind >= 18 && kind <= 21) {
		validatePasskeyWalletPermissionAction(kind, action);
		return;
	}
	boundedBytes(action, 0, kind === 16 || kind === 17 || kind === 42 ? 1619 : 1587, "action");
	if (kind === 40 || kind === 41) {
		if (action.length !== 33) throw new RangeError("Subaccount management action must be 33 bytes");
		nonzero(action.slice(0, 32), "subaccount address");
		if (kind === 41 && action[32]! > 1) throw new RangeError("Invalid subaccount enabled flag");
		return;
	}
	if (kind === 42) {
		nonzero(action.slice(0, 32), "subaccount address");
		validatePasskeyWalletAction(2, action.slice(32));
		return;
	}
	if (kind === 13 || kind === 14 || kind === 43) {
		nonzero(action, "signer address");
		return;
	}
	if (kind === 16 || kind === 17) {
		nonzero(action.slice(0, 32), "signer address");
		validatePasskeyWalletAction(kind === 16 ? 2 : 10, action.slice(32));
		return;
	}
	if (kind === 10) {
		validatePasskeyWalletBatchAction(action);
		return;
	}
	if (kind === 9) {
		if (action.length !== 96) throw new RangeError("Activation action must be 96 bytes");
		nonzero(action.slice(0, 32), "genesis hash");
		nonzero(action.slice(64), "ceremony context");
		return;
	}
	if (kind !== 2) throw new RangeError("Unsupported wallet authorization kind");
	if (action.length < 35) throw new RangeError("CPI action is truncated");
	const count = action[32]!;
	if (count > 16 || action.length < 35 + count * 33)
		throw new RangeError("Invalid CPI account count");
	const seen = new Set<string>();
	for (let n = 0; n < count; n++) {
		const start = 33 + n * 33;
		const id = keyId(action.slice(start, start + 32));
		if (seen.has(id) || action[start + 32]! > 3)
			throw new TypeError("Invalid CPI account flags or duplicate key");
		seen.add(id);
	}
	const offset = 33 + count * 33;
	const length = new DataView(action.buffer, action.byteOffset, action.byteLength).getUint16(
		offset,
		true,
	);
	if (length > 1024 || action.length !== offset + 2 + length)
		throw new RangeError("Invalid CPI data length");
}
/** Exact bytes hashed by the Rust program. All inputs are copied synchronously. */
export function encodePasskeyWalletChallenge(input: PasskeyWalletAuthorization): Uint8Array {
	const action = boundedBytes(
		input.action,
		0,
		input.kind === 18
			? 4096
			: input.kind === 16 || input.kind === 17 || input.kind === 42
				? 1619
				: 1587,
		"action",
	);
	validatePasskeyWalletAction(input.kind, action);
	const wallet = bytes(input.walletAddress, 32, "wallet address");
	const program = bytes(input.programAddress, 32, "program address");
	if (input.kind === 2 || input.kind === 16 || input.kind === 42) {
		const cpi = input.kind === 16 || input.kind === 42 ? action.slice(32) : action;
		if (equal(cpi.slice(0, 32), program))
			throw new TypeError("Wallet program cannot be its own CPI target");
		for (let n = 0; n < cpi[32]!; n++)
			if (equal(cpi.slice(33 + n * 33, 65 + n * 33), wallet))
				throw new TypeError("CPI cannot receive wallet state");
	}
	return concat(
		new TextEncoder().encode(
			isPasskeyWalletRevocation(input.kind)
				? "vegakey-passkey-wallet-revocation-v1"
				: "vegakey-passkey-wallet-v1",
		),
		program,
		wallet,
		nonzero(input.domain, "domain"),
		u64(input.nonce, "nonce"),
		i64(input.expiry, "expiry"),
		Uint8Array.of(input.kind),
		u16(action.length, "action length"),
		action,
	);
}
/** Revocations use the root-only owner sequence and a distinct signing domain. */
export function isPasskeyWalletRevocation(kind: number): boolean {
	return kind === 13 || kind === 19 || kind === 21;
}

export async function createPasskeyWalletChallenge(
	input: PasskeyWalletAuthorization,
): Promise<Uint8Array> {
	return sha256(encodePasskeyWalletChallenge(input));
}

/** Exact signed message: authenticator data followed by SHA-256 of the original client JSON. */
export async function encodePasskeyWalletAssertionMessage(
	assertion: Pick<PasskeyWalletAssertion, "authenticatorData" | "clientDataJSON">,
): Promise<Uint8Array> {
	const auth = authenticatorBytes(assertion.authenticatorData);
	const client = boundedBytes(assertion.clientDataJSON, 1, 1024, "client JSON");
	return concat(auth, await sha256(client));
}

function authenticatorBytes(value: Uint8Array): Uint8Array {
	const auth = bytes(value, 37, "authenticator data");
	const flags = auth[32]!;
	if ((flags & 5) !== 5 || (flags & ~0x1d) !== 0 || ((flags & 0x10) !== 0 && (flags & 8) === 0))
		throw new TypeError(
			"Unsupported authenticator flags: UP and UV are required, BS requires BE and extensions are unsupported",
		);
	return auth;
}

/** Validate the program's bounded WebAuthn JSON profile, without reserializing signed JSON. */
function validateClientData(data: Uint8Array, challenge: Uint8Array, origin: string): void {
	const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
	// The on-chain profile keeps strings unescaped and rejects duplicate known keys.
	if (text.includes("\\")) throw new TypeError("Escaped client JSON is unsupported");
	const value: unknown = JSON.parse(text);
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new TypeError("Client JSON must be an object");
	// Inspect only top-level property names. Additional browser fields are signed
	// data and may contain nested objects with names that also occur at the root.
	const names: string[] = [];
	let depth = 0;
	for (let offset = 0; offset < text.length; offset++) {
		const character = text[offset];
		if (character === '"') {
			const end = text.indexOf('"', offset + 1);
			if (depth === 1 && /^\s*:/.test(text.slice(end + 1))) names.push(text.slice(offset + 1, end));
			offset = end;
		} else if (character === "{" || character === "[") {
			depth++;
			if (depth > 8) throw new RangeError("Client JSON nesting exceeds eight containers");
		} else if (character === "}" || character === "]") depth--;
	}
	const knownNames = names.filter((name) =>
		["type", "challenge", "origin", "crossOrigin"].includes(name),
	);
	if (knownNames.length !== new Set(knownNames).size || names.includes("topOrigin"))
		throw new TypeError("Unsupported top origin or duplicate client JSON property");
	const json = value as Record<string, unknown>;
	if (
		json.type !== "webauthn.get" ||
		json.challenge !== base64url(challenge) ||
		json.origin !== origin ||
		("crossOrigin" in json && json.crossOrigin !== false)
	)
		throw new TypeError("Assertion does not match the challenge or policy");
}
/** Encodes a verified-shape assertion into the inline authorization envelope. Signature verification remains on chain. */
export async function encodePasskeyWalletAuthorization(
	input: PasskeyWalletAuthorization,
	assertion: PasskeyWalletAssertion,
	policy: PasskeyWalletAssertionPolicy,
): Promise<Uint8Array> {
	return encodeAuthorization(
		input,
		assertion,
		policy,
		bytes(assertion.signature, 2420, "ML-DSA signature"),
	);
}
/** Native ES256 wire uses compact low-S scalars from the original browser DER signature. */
export async function encodePasskeyWalletEs256Authorization(
	input: PasskeyWalletAuthorization,
	assertion: PasskeyWalletAssertion,
	policy: PasskeyWalletAssertionPolicy,
): Promise<Uint8Array> {
	return encodeAuthorization(
		input,
		assertion,
		policy,
		normalizePasskeyWalletEs256Signature(assertion.signature),
	);
}
/** Custom Falcon signer envelope. Original authenticator and JSON bytes are preserved. */
export async function encodePasskeyWalletFalconAuthorization(
	input: PasskeyWalletAuthorization,
	assertion: PasskeyWalletAssertion,
	policy: PasskeyWalletAssertionPolicy,
): Promise<Uint8Array> {
	return encodeAuthorization(
		input,
		assertion,
		policy,
		normalizePasskeyWalletFalconSignature(assertion.signature),
	);
}
/** Delegate proof envelope using the common software assertion fields. */
export async function encodePasskeyWalletWinternitzAuthorization(
	input: PasskeyWalletAuthorization,
	assertion: PasskeyWalletAssertion,
	policy: PasskeyWalletAssertionPolicy,
): Promise<Uint8Array> {
	if (input.kind !== 14 && input.kind !== 16 && input.kind !== 17)
		throw new TypeError("Winternitz proofs authorize delegate activation and execution only");
	return encodeAuthorization(
		input,
		assertion,
		policy,
		normalizePasskeyWalletWinternitzSignature(assertion.signature),
	);
}
async function encodeAuthorization(
	input: PasskeyWalletAuthorization,
	assertion: PasskeyWalletAssertion,
	policy: PasskeyWalletAssertionPolicy,
	signature: Uint8Array,
): Promise<Uint8Array> {
	// Capture every input before the first await, including assertion data and policy.
	const preimage = encodePasskeyWalletChallenge(input);
	const nonce = u64(input.nonce, "nonce");
	const expiry = i64(input.expiry, "expiry");
	const action = bytes(input.action, undefined, "action");
	const auth = authenticatorBytes(assertion.authenticatorData);
	const client = boundedBytes(assertion.clientDataJSON, 1, 1024, "client JSON");
	const rp = nonzero(policy.rpIdHash, "RP ID hash");
	const origin = policy.origin;
	validatePasskeyWalletOrigin(origin);
	const challenge = await sha256(preimage);
	if (!equal(auth.slice(0, 32), rp) || (auth[32]! & 5) !== 5)
		throw new TypeError("Assertion requires matching RP hash, user presence and user verification");
	validateClientData(client, challenge, origin);
	return concat(
		nonce,
		expiry,
		u16(action.length, "action length"),
		action,
		u16(auth.length, "authenticator length"),
		auth,
		u16(client.length, "client length"),
		client,
		signature,
	);
}
/** Canonical 182-byte Solana secp256r1 precompile. Place immediately before the authorized instruction.
 * Layout follows https://solana.com/developers/docs/core/programs/precompiles.
 */
export async function createPasskeyWalletEs256VerifyInstruction(input: {
	publicKey: Uint8Array;
	assertion: PasskeyWalletAssertion;
}): Promise<PasskeyWalletInstruction> {
	const publicKey = es256PublicKey(input.publicKey);
	const signature = normalizePasskeyWalletEs256Signature(input.assertion.signature);
	const message = await encodePasskeyWalletAssertionMessage(input.assertion);
	return instruction(
		new Uint8Array(SECP256R1_PROGRAM),
		[],
		concat(
			Uint8Array.of(1, 0),
			u16(49, "signature offset"),
			u16(65535, "signature instruction"),
			u16(16, "public key offset"),
			u16(65535, "public key instruction"),
			u16(113, "message offset"),
			u16(69, "message size"),
			u16(65535, "message instruction"),
			publicKey,
			signature,
			message,
		),
	);
}
/** Append the readonly Instructions sysvar LAST for the selected ES256 authorizer. */
export function withPasskeyWalletEs256InstructionsSysvar(
	value: PasskeyWalletInstruction,
): PasskeyWalletInstruction {
	const data = boundedBytes(value.data, 1, 8193, "root instruction data");
	const tag = data[0]! & 0x7f;
	if (
		![2, 9, 10, 13, 14, 16, 17, 18, 19, 20, 21, 40, 41, 42, 43].includes(tag) ||
		!(data[0]! & 0x80)
	)
		throw new TypeError("ES256 Instructions sysvar requires a root instruction");
	return instruction(
		value.programAddress,
		[
			...value.accounts.map((account) =>
				meta(account.address, account.isWritable, account.isSigner),
			),
			meta(new Uint8Array(INSTRUCTIONS_SYSVAR)),
		],
		data,
	);
}
/** Root inline builders carry the exact authorization.
 * The signed challenge still uses the low tag. ES256 callers append the Instructions
 * sysvar with withPasskeyWalletEs256InstructionsSysvar and prepend its verifier.
 */
export function createPasskeyWalletInlineExecuteInstruction(input: {
	programAddress: Uint8Array;
	walletAddress: Uint8Array;
	vaultAddress: Uint8Array;
	action: PasskeyWalletCpiAction;
	authorizationPayload: Uint8Array;
}): PasskeyWalletInstruction {
	const descriptor = createExecuteDescriptor({
		...input,
		payloadAddress: input.walletAddress,
	});
	const value = inlineAuthorizationInstruction(descriptor, input.authorizationPayload);
	const length = new DataView(value.data.buffer).getUint16(17, true);
	if (!equal(value.data.slice(19, 19 + length), encodePasskeyWalletCpiAction(input.action)))
		throw new TypeError("Authorization action does not match the CPI action");
	return value;
}
type InlineRootInput = {
	programAddress: Uint8Array;
	walletAddress: Uint8Array;
	authorizationPayload: Uint8Array;
};
export function createPasskeyWalletInlineActivateInstruction(
	input: InlineRootInput,
): PasskeyWalletInstruction {
	return inlineAuthorizationInstruction(
		instruction(
			input.programAddress,
			[meta(input.walletAddress, true), meta(input.walletAddress)],
			Uint8Array.of(9),
		),
		input.authorizationPayload,
	);
}
export function decodePasskeyWalletState(data: Uint8Array): PasskeyWalletState {
	const copy = bytes(data, undefined, "wallet data");
	if (copy.length < 384) throw new RangeError("Invalid wallet data size");
	const view = new DataView(copy.buffer);
	const adapter = Object.values(ALGORITHM_ADAPTERS).find((value) => value.id === copy[12]);
	if (!adapter) throw new TypeError("Invalid wallet state algorithm");
	if (adapter.delegateOnly) rejectWinternitzRoot();
	if (
		new TextDecoder().decode(copy.slice(0, 8)) !== "VGWAL001" ||
		copy[8]! > 1 ||
		copy[10] !== 0 ||
		copy[11] !== 1 ||
		copy[13]! > 1 ||
		(copy[13] === 1 && view.getBigUint64(16, true) === 0n)
	)
		throw new TypeError("Invalid wallet state header");
	if (copy.length !== adapter.accountSize)
		throw new RangeError("Wallet data size does not match its algorithm");
	for (const [start, end] of [
		[14, 16],
		[282, 368],
		[376, 384],
	] as const)
		if (copy.slice(start, end).some(Boolean)) throw new TypeError("Nonzero reserved wallet bytes");
	const length = view.getUint16(88, true);
	if (length < 1 || length > 192 || copy.slice(90 + length, 282).some(Boolean))
		throw new TypeError("Invalid wallet origin storage");
	const originStorage = new TextDecoder("utf-8", { fatal: true }).decode(
		copy.slice(90, 90 + length),
	);
	const origins = originStorage.split("\n");
	if (origins.length > 8 || new Set(origins).size !== origins.length)
		throw new TypeError("Invalid wallet origin list");
	for (const allowedOrigin of origins) validatePasskeyWalletOrigin(allowedOrigin);
	const origin = origins[0]!;
	const domain = nonzero(copy.slice(24, 56), "domain");
	const rpIdHash = nonzero(copy.slice(56, 88), "RP ID hash");
	const publicKey = adapter.storesPublicKey
		? adapter.validatePublicKey(copy.slice(384, 384 + adapter.publicKeySize))
		: null;
	if (adapter.storesPublicKey && copy.slice(384 + adapter.publicKeySize).some(Boolean))
		throw new TypeError("Nonzero reserved ES256 key storage");
	const rootIdentity = adapter.rootIdentityFromState(copy);
	return {
		activated: copy[13] === 1,
		algorithm: adapter.algorithm,
		publicKey,
		rootIdentity,
		publicKeyHash: adapter.storesPublicKey ? null : rootIdentity.slice(),
		busy: copy[8] === 1,
		vaultBump: copy[9]!,
		nonce: view.getBigUint64(16, true),
		ownerSequence: view.getBigUint64(368, true),
		domain,
		rpIdHash,
		origin,
		origins,
		originMode: 1,
		preparedVerifyingKey: copy.slice(384, adapter.preparedKeyEnd),
	};
}
/** Requests original signed fields from a compatible native authenticator. */
export async function requestPasskeyWalletAssertion(input: {
	algorithm?: PasskeyWalletAlgorithm;
	challenge: Uint8Array;
	rpId: string;
	credentialId?: Uint8Array;
	timeout?: number;
	signal?: AbortSignal;
}): Promise<PasskeyWalletAssertion> {
	const adapter = getPasskeyWalletAlgorithmAdapter(input.algorithm);
	if (!adapter.supportsBrowserAssertion)
		throw new TypeError(
			`${adapter.algorithm} browser assertions are unsupported; use a verified custom signer callback`,
		);
	const challenge = bytes(input.challenge, 32, "challenge");
	const credentialId =
		input.credentialId === undefined
			? undefined
			: boundedBytes(input.credentialId, 1, 1024, "credential ID");
	const publicKey: PublicKeyCredentialRequestOptions = {
		challenge: new Uint8Array(challenge),
		rpId: input.rpId,
		userVerification: "required",
	};
	if (credentialId !== undefined)
		publicKey.allowCredentials = [
			{
				id: new Uint8Array(credentialId),
				type: "public-key",
			},
		];
	if (input.timeout !== undefined)
		publicKey.timeout = integer(input.timeout, 0xffffffff, "timeout");
	const options: CredentialRequestOptions = { publicKey };
	if (input.signal !== undefined) options.signal = input.signal;
	const credential = (await navigator.credentials.get(options)) as PublicKeyCredential | null;
	if (!credential || credential.type !== "public-key")
		throw new TypeError("No public-key credential returned");
	if (credentialId !== undefined && !equal(new Uint8Array(credential.rawId), credentialId))
		throw new TypeError("Returned credential ID does not match the requested credential");
	const response = credential.response as AuthenticatorAssertionResponse;
	const signature = bytes(
		new Uint8Array(response.signature),
		adapter.browserSignatureSize,
		adapter.signatureLabel,
	);
	adapter.normalizeSignature(signature);
	return {
		authenticatorData: authenticatorBytes(new Uint8Array(response.authenticatorData)),
		clientDataJSON: new Uint8Array(response.clientDataJSON),
		signature,
	};
}

export const encodePasskeyWalletFalcon512Initialization = encodePasskeyWalletFalconInitialization;
export const encodePasskeyWalletFalcon512Authorization = encodePasskeyWalletFalconAuthorization;
export const createPasskeyWalletInlineFalcon512InitializeInstruction =
	createPasskeyWalletInlineFalconInitializeInstruction;
export const normalizePasskeyWalletFalcon512Signature = normalizePasskeyWalletFalconSignature;

type AlgorithmInitialization = Parameters<typeof encodePasskeyWalletEs256Initialization>[0];
/** One immutable adapter owns each algorithm's wire and state integration.
 * Named builders remain available for callers selecting an algorithm explicitly.
 */
export interface PasskeyWalletAlgorithmAdapter {
	readonly algorithm: PasskeyWalletAlgorithm;
	readonly id: number;
	readonly accountSize: number;
	readonly publicKeySize: number;
	readonly signatureSize: number;
	readonly initializationTag: number | null;
	/** Algorithms with this flag cannot serve as the immutable wallet root. */
	readonly delegateOnly: boolean;
	readonly requiresOriginList: boolean;
	readonly storesPublicKey: boolean;
	readonly preparedKeyEnd: number;
	readonly supportsBrowserAssertion: boolean;
	readonly browserSignatureSize: number | undefined;
	readonly signatureLabel: string;
	readonly softwareSignerError: string | null;
	readonly validatePublicKey: (value: Uint8Array) => Uint8Array;
	readonly validateRootIdentity: (value: Uint8Array) => Uint8Array;
	readonly rootIdentityFromPublicKey: (value: Uint8Array) => Uint8Array;
	readonly rootIdentityFromState: (state: Uint8Array) => Uint8Array;
	readonly normalizeSignature: (value: Uint8Array) => Uint8Array;
	readonly validateWireSignature: (value: Uint8Array) => void;
	readonly encodeInitialization: (input: AlgorithmInitialization) => Uint8Array;
	readonly createInlineInitializeInstruction: (
		input: InlineInitializationInput,
	) => PasskeyWalletInstruction;
	readonly encodeAuthorization: typeof encodePasskeyWalletAuthorization;
	readonly createVerifyInstruction: typeof createPasskeyWalletEs256VerifyInstruction | null;
	readonly withVerificationAccounts: (
		instruction: PasskeyWalletInstruction,
	) => PasskeyWalletInstruction;
}

const ALGORITHM_ADAPTERS: Readonly<Record<PasskeyWalletAlgorithm, PasskeyWalletAlgorithmAdapter>> =
	/* @__PURE__ */ Object.freeze({
		[PasskeyWalletAlgorithm.MlDsa44]: /* @__PURE__ */ Object.freeze({
			algorithm: PasskeyWalletAlgorithm.MlDsa44,
			id: 0,
			accountSize: PASSKEY_WALLET_ACCOUNT_SIZE,
			publicKeySize: PASSKEY_WALLET_PUBLIC_KEY_SIZE,
			signatureSize: PASSKEY_WALLET_SIGNATURE_SIZE,
			initializationTag: 7,
			delegateOnly: false,
			requiresOriginList: true,
			storesPublicKey: false,
			preparedKeyEnd: PASSKEY_WALLET_ACCOUNT_SIZE,
			supportsBrowserAssertion: true,
			browserSignatureSize: PASSKEY_WALLET_SIGNATURE_SIZE,
			signatureLabel: "ML-DSA signature",
			softwareSignerError: null,
			validatePublicKey: (value: Uint8Array) => bytes(value, 1312, "ML-DSA public key"),
			validateRootIdentity: (value: Uint8Array) => bytes(value, 64, "ML-DSA root identity"),
			rootIdentityFromPublicKey: (value: Uint8Array) =>
				shake256(bytes(value, 1312, "ML-DSA public key"), { dkLen: 64 }),
			rootIdentityFromState: (state: Uint8Array) => state.slice(-64),
			normalizeSignature: (value: Uint8Array) => bytes(value, 2420, "ML-DSA signature"),
			validateWireSignature: (value: Uint8Array) => {
				bytes(value, 2420, "ML-DSA signature");
			},
			encodeInitialization: encodePasskeyWalletMultiOriginInitialization,
			createInlineInitializeInstruction: createPasskeyWalletInlineMultiOriginInitializeInstruction,
			encodeAuthorization: encodePasskeyWalletAuthorization,
			createVerifyInstruction: null,
			withVerificationAccounts: (value: PasskeyWalletInstruction) => value,
		}),
		es256: /* @__PURE__ */ Object.freeze({
			algorithm: PasskeyWalletAlgorithm.Es256,
			id: 1,
			accountSize: PASSKEY_WALLET_ACCOUNT_SIZE,
			publicKeySize: PASSKEY_WALLET_ES256_PUBLIC_KEY_SIZE,
			signatureSize: PASSKEY_WALLET_ES256_SIGNATURE_SIZE,
			initializationTag: 8,
			delegateOnly: false,
			requiresOriginList: true,
			storesPublicKey: true,
			preparedKeyEnd: PASSKEY_WALLET_ACCOUNT_SIZE,
			supportsBrowserAssertion: true,
			browserSignatureSize: undefined,
			signatureLabel: "ES256 DER signature",
			softwareSignerError: "ES256 requires a native requestAssertion callback",
			validatePublicKey: es256PublicKey,
			validateRootIdentity: es256PublicKey,
			rootIdentityFromPublicKey: es256PublicKey,
			rootIdentityFromState: (state: Uint8Array) => es256PublicKey(state.slice(384, 417)),
			normalizeSignature: normalizePasskeyWalletEs256Signature,
			validateWireSignature: (value: Uint8Array) => {
				bytes(value, 64, "ES256 compact signature");
			},
			encodeInitialization: encodePasskeyWalletEs256Initialization,

			createInlineInitializeInstruction: createPasskeyWalletInlineEs256InitializeInstruction,
			encodeAuthorization: encodePasskeyWalletEs256Authorization,
			createVerifyInstruction: createPasskeyWalletEs256VerifyInstruction,
			withVerificationAccounts: withPasskeyWalletEs256InstructionsSysvar,
		}),
		[PasskeyWalletAlgorithm.Falcon512]: /* @__PURE__ */ Object.freeze({
			algorithm: PasskeyWalletAlgorithm.Falcon512,
			id: 2,
			accountSize: PASSKEY_WALLET_FALCON_ACCOUNT_SIZE,
			publicKeySize: PASSKEY_WALLET_FALCON_PUBLIC_KEY_SIZE,
			signatureSize: PASSKEY_WALLET_FALCON_SIGNATURE_SIZE,
			initializationTag: 11,
			delegateOnly: false,
			requiresOriginList: true,
			storesPublicKey: false,
			preparedKeyEnd: 1408,
			supportsBrowserAssertion: false,
			browserSignatureSize: undefined,
			signatureLabel: "Falcon-512 compressed signature",
			softwareSignerError: null,
			validatePublicKey: falconPublicKey,
			validateRootIdentity: (value: Uint8Array) => bytes(value, 32, "Falcon-512 root identity"),
			rootIdentityFromPublicKey: (value: Uint8Array) => sha256Digest(falconPublicKey(value)),
			rootIdentityFromState: (state: Uint8Array) => state.slice(1408, 1440),
			normalizeSignature: normalizePasskeyWalletFalconSignature,
			validateWireSignature: (value: Uint8Array) => {
				bytes(value, 666, "Falcon-512 wire signature");
				normalizePasskeyWalletFalconSignature(value);
			},
			encodeInitialization: encodePasskeyWalletFalconInitialization,

			createInlineInitializeInstruction: createPasskeyWalletInlineFalconInitializeInstruction,
			encodeAuthorization: encodePasskeyWalletFalconAuthorization,
			createVerifyInstruction: null,
			withVerificationAccounts: (value: PasskeyWalletInstruction) => value,
		}),
		[PasskeyWalletAlgorithm.Winternitz]: /* @__PURE__ */ Object.freeze({
			algorithm: PasskeyWalletAlgorithm.Winternitz,
			id: 3,
			accountSize: PASSKEY_WALLET_WINTERNITZ_ACCOUNT_SIZE,
			publicKeySize: PASSKEY_WALLET_WINTERNITZ_PUBLIC_KEY_SIZE,
			signatureSize: PASSKEY_WALLET_WINTERNITZ_SIGNATURE_SIZE,
			initializationTag: null,
			delegateOnly: true,
			requiresOriginList: true,
			storesPublicKey: true,
			preparedKeyEnd: 425,
			supportsBrowserAssertion: false,
			browserSignatureSize: undefined,
			signatureLabel: "Winternitz proof",
			softwareSignerError: null,
			validatePublicKey: winternitzPublicKey,
			validateRootIdentity: winternitzPublicKey,
			rootIdentityFromPublicKey: winternitzPublicKey,
			rootIdentityFromState: (state: Uint8Array) => winternitzPublicKey(state.slice(384, 425)),
			normalizeSignature: normalizePasskeyWalletWinternitzSignature,
			validateWireSignature: (value: Uint8Array) => {
				normalizePasskeyWalletWinternitzSignature(value);
			},
			encodeInitialization: rejectWinternitzRoot,

			createInlineInitializeInstruction: rejectWinternitzRoot,
			encodeAuthorization: encodePasskeyWalletWinternitzAuthorization,
			createVerifyInstruction: null,
			withVerificationAccounts: (value: PasskeyWalletInstruction) => value,
		}),
	});

export function getPasskeyWalletAlgorithmAdapter(
	algorithm?: PasskeyWalletAlgorithm,
): PasskeyWalletAlgorithmAdapter {
	return ALGORITHM_ADAPTERS[algorithmValue(algorithm)];
}

/** Shape validation for algorithm-neutral inline builders; state selects the verifier on chain. */
export function validatePasskeyWalletWireSignature(signature: Uint8Array): void {
	const adapter = Object.values(ALGORITHM_ADAPTERS).find(
		(value) => value.signatureSize === signature.length,
	);
	if (!adapter) throw new TypeError("Invalid authorization client or signature length");
	adapter.validateWireSignature(signature);
}
