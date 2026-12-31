import { createHash } from "node:crypto";

export const SPONSORSHIP_PATH = "/__vegakey/localnet/sponsorship";
export const KORA_VERSION = "3.0.0";
export const KORA_IMAGE =
	"ghcr.io/solana-foundation/kora:v3.0.0@sha256:bc512bc0f01a0b6ebdd427980462b45db4900ef986f638c1f484ac7fd8cb0736";
export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
export const COMPUTE_PROGRAM = "ComputeBudget111111111111111111111111111111";
export const SECP256R1_PROGRAM = "Secp256r1SigVerify1111111111111111111111111";
export const INSTRUCTIONS_SYSVAR = "Sysvar1nstructions1111111111111111111111111";
const ES256_HEADER = Buffer.from([1, 0, 49, 0, 255, 255, 16, 0, 255, 255, 113, 0, 69, 0, 255, 255]);
// Current inline routes and unsigned expiry cleanup only. Runtime-native
// execution remains outside the sponsorship policy.
const WALLET_TAGS = new Set([
	22, 130, 135, 136, 137, 138, 139, 141, 142, 143, 144, 145, 146, 147, 148, 149, 168, 169, 170,
]);
export const MAX_SPONSOR_LAMPORTS = 210_000_000;
export const MAX_SPONSORED_TRANSACTION_BYTES = 4096;
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function encode58(bytes: Uint8Array): string {
	let n = BigInt(`0x${Buffer.from(bytes).toString("hex") || "0"}`);
	let value = "";
	while (n) {
		value = ALPHABET[Number(n % 58n)] + value;
		n /= 58n;
	}
	for (const byte of bytes) {
		if (byte) break;
		value = `1${value}`;
	}
	return value;
}
// Wallet state owns the canonical bumps. Verify the seed family here without
// a curve/PDA dependency; the program also verifies canonical bumps and state.
function matchesDerivedAddress(
	value: Uint8Array,
	seeds: readonly Uint8Array[],
	program: Uint8Array,
) {
	for (let bump = 255; bump >= 0; bump--) {
		const hash = createHash("sha256");
		for (const seed of seeds) hash.update(seed);
		if (
			hash
				.update(Uint8Array.of(bump))
				.update(program)
				.update("ProgramDerivedAddress")
				.digest()
				.equals(value)
		)
			return true;
	}
	return false;
}
export type SponsorPolicy = {
	programAddress: string;
	signerAddress: string;
	// Read from this ledger, never from the caller.
	rent: Readonly<Record<64 | 128 | 416 | 466 | 1440 | 1536 | 8208 | 20928, number>>;
};

export function validProgramAddress(address: string) {
	if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) return false;
	let value = 0n;
	for (const char of address) value = value * 58n + BigInt(ALPHABET.indexOf(char));
	const leadingZeros = address.match(/^1*/)?.[0].length ?? 0;
	const bytes = value === 0n ? 0 : Math.ceil(value.toString(16).length / 2);
	return leadingZeros + bytes === 32;
}

/** Read only after validateSponsoredTransaction has accepted the canonical v1 wire. */
export function sponsoredTransactionBlockhash(encoded: string): string {
	return encode58(Buffer.from(encoded, "base64").subarray(8, 40));
}

function validateProgramAddress(programAddress: string) {
	if (
		!validProgramAddress(programAddress) ||
		[SYSTEM_PROGRAM, COMPUTE_PROGRAM, SECP256R1_PROGRAM, INSTRUCTIONS_SYSVAR].includes(
			programAddress,
		)
	)
		throw new Error("Invalid sponsor program address");
}

export function koraConfig(programAddress: string): string {
	validateProgramAddress(programAddress);
	return `[kora]
rate_limit = 32
max_request_body_size = 131072
[kora.auth]
[kora.enabled_methods]
liveness = true
estimate_transaction_fee = false
get_supported_tokens = false
sign_transaction = true
sign_and_send_transaction = false
transfer_transaction = false
get_blockhash = true
get_config = true
get_payer_signer = true
get_version = false
estimate_bundle_fee = false
sign_bundle = false
sign_and_send_bundle = false
[validation]
max_allowed_lamports = ${MAX_SPONSOR_LAMPORTS}
max_priority_fee_lamports = 1400
allowed_transaction_versions = [1]
max_signatures = 3
price_source = "Mock"
allow_durable_transactions = false
allowed_programs = ["${SYSTEM_PROGRAM}", "${COMPUTE_PROGRAM}", "${SECP256R1_PROGRAM}", ${JSON.stringify(programAddress)}]
allowed_tokens = ["So11111111111111111111111111111111111111112"]
allowed_spl_paid_tokens = []
disallowed_accounts = []
[validation.price]
type = "free"
[validation.fee_payer_policy.system]
# Inner enrollment transfers only; the gateway rejects all top-level transfers.
allow_transfer = true
allow_assign = false
allow_create_account = true
allow_allocate = false
[validation.fee_payer_policy.system.nonce]
allow_initialize = false
allow_advance = false
allow_authorize = false
allow_withdraw = false
`;
}

export const KORA_METHODS = new Set([
	"liveness",
	"getConfig",
	"getPayerSigner",
	"getBlockhash",
	"signTransaction",
]);

// The source-only Surfpool image has no SDK dependencies. Keep this bounded v1
// parser aligned with @solana/kit's codecs (cross-checked by kora.test.ts).
// v1 has static accounts only and appends signatures after the entire message.
export function validateSponsoredTransaction(encoded: unknown, policy: SponsorPolicy): string {
	validateProgramAddress(policy.programAddress);
	const reject = (): never => {
		throw new Error("Transaction violates development sponsorship policy");
	};
	if (
		typeof encoded !== "string" ||
		encoded.length > Math.ceil(MAX_SPONSORED_TRANSACTION_BYTES / 3) * 4 ||
		!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)
	)
		reject();
	const wire = Buffer.from(encoded as string, "base64");
	if (wire.length > MAX_SPONSORED_TRANSACTION_BYTES || wire.toString("base64") !== encoded)
		reject();
	let cursor = 0;
	const take = (n: number) => {
		if (cursor + n > wire.length) reject();
		const result = wire.subarray(cursor, cursor + n);
		cursor += n;
		return result;
	};
	const byte = () => take(1)[0]!;
	if (byte() !== 0x81) reject();
	const required = byte();
	const readonlySigned = byte();
	const readonlyUnsigned = byte();
	const configMask = take(4).readUInt32LE();
	// Unknown config bits must never bypass the resource or fee caps. Priority
	// fees use both low bits together, rather than two independent flags.
	if (configMask & ~0x1f || (configMask & 3) === 1 || (configMask & 3) === 2) reject();
	take(32); // The gateway checks this exact blockhash against the selected ledger before signing.
	const instructionCount = byte();
	const count = byte();
	if (
		required < 1 ||
		required > 3 ||
		count > 64 ||
		required > count ||
		readonlySigned >= required ||
		readonlyUnsigned > count - required
	)
		reject();
	const keyBytes = Array.from({ length: count }, () => take(32));
	const keys = keyBytes.map(encode58);
	if (new Set(keys).size !== keys.length || keys[0] !== policy.signerAddress) reject();
	const priorityFee = configMask & 3 ? take(8).readBigUInt64LE() : 0n;
	const computeLimit = configMask & 4 ? take(4).readUInt32LE() : 0;
	const loadedDataLimit = configMask & 8 ? take(4).readUInt32LE() : 0;
	const heapSize = configMask & 16 ? take(4).readUInt32LE() : 32768;
	// v1 defaults omitted CU/data limits to zero. Keep the previous maximum
	// price of 1000 micro-lamports/CU as a bound on the v1 total priority fee.
	if (
		computeLimit < 1 ||
		computeLimit > 1_400_000 ||
		loadedDataLimit < 1 ||
		loadedDataLimit > 64 * 1024 * 1024 ||
		heapSize !== 32768 ||
		priorityFee > (BigInt(computeLimit) * 1000n + 999_999n) / 1_000_000n
	)
		reject();
	if (instructionCount < 1) reject();
	// All fixed-size instruction headers precede all variable-size payloads.
	const headers = Array.from({ length: instructionCount }, () => ({
		program: byte(),
		accounts: byte(),
		data: take(2).readUInt16LE(),
	}));
	const instructions = headers.map((header) => {
		if (header.program >= count) reject();
		const program = keys[header.program];
		const indices = [...take(header.accounts)];
		if (indices.some((index) => index >= count)) reject();
		const accounts = indices.map((index) => keys[index]);
		const data = take(header.data);
		return { program, indices, accounts, data };
	});
	let rent = 0;
	let creates = 0;
	let enrollments = 0;
	const created = new Map<string, { size: number; owner: string }>();
	const nativeCreates = new Set<string>();
	let nativeEnrollment = false;
	const writable = (index: number) =>
		index < required ? index < required - readonlySigned : index < count - readonlyUnsigned;
	for (const [instructionIndex, instruction] of instructions.entries()) {
		const { program, indices, accounts, data } = instruction;
		if (program === SYSTEM_PROGRAM) {
			if (
				data.length !== 52 ||
				data.readUInt32LE() !== 0 ||
				indices.length !== 2 ||
				indices[0] !== 0 ||
				indices[1] === 0 ||
				indices[1]! >= required ||
				indices[1]! >= required - readonlySigned
			)
				reject();
			const size = Number(data.readBigUInt64LE(12));
			if (
				size !== 128 &&
				size !== 416 &&
				size !== 466 &&
				size !== 1440 &&
				size !== 8208 &&
				size !== 20928
			)
				reject();
			const lamports = data.readBigUInt64LE(4);
			if (
				lamports !== BigInt(policy.rent[size as keyof SponsorPolicy["rent"]]) ||
				encode58(data.subarray(20)) !== policy.programAddress
			)
				reject();
			rent += Number(lamports);
			created.set(accounts[1]!, { size, owner: encode58(data.subarray(20)) });
			if (size === 416) nativeCreates.add(accounts[1]!);
			creates++;
			if (creates > 2) reject();
		} else if (program === COMPUTE_PROGRAM) {
			if (indices.length) reject();
			if (
				data[0] === 2 &&
				data.length === 5 &&
				data.readUInt32LE(1) <= 1_400_000 &&
				data.readUInt32LE(1) > 0
			)
				continue;
			if (data[0] === 3 && data.length === 9 && data.readBigUInt64LE(1) <= 1000n) continue;
			reject();
		} else if (program === SECP256R1_PROGRAM) {
			const next = instructions[instructionIndex + 1];
			// One self-contained signature with exactly the offsets used by the
			// wallet verifier. No account access or cross-instruction references.
			if (
				indices.length ||
				data.length !== 182 ||
				!data.subarray(0, 16).equals(ES256_HEADER) ||
				!next ||
				next.program !== policy.programAddress ||
				!next.data.length ||
				!WALLET_TAGS.has(next.data[0]!) ||
				![2, 9, 10, 13, 14, 16, 17, 18, 19, 20, 21, 40, 41, 42].includes(next.data[0]! & 127) ||
				next.accounts.at(-1) !== INSTRUCTIONS_SYSVAR ||
				next.indices.at(-1)! < count - readonlyUnsigned
			)
				reject();
		} else if (program === policy.programAddress) {
			if (!data.length || !WALLET_TAGS.has(data[0]!)) reject();
			// Only inline scoped enrollment may use the sponsor as a rent payer.
			// This relies on the immutable deployment's permissions::enroll/create
			// contract: exact accounts, canonical policy/control PDA seeds, fixed
			// 1536/64-byte allocations and at most rent.minimum_balance per PDA.
			// No caller-selected CPI or transfer amount is executed by this opcode.
			if (data[0] === 146 && accounts.includes(policy.signerAddress)) {
				if (
					++enrollments > 1 ||
					(indices.length !== 6 && indices.length !== 7) ||
					new Set(indices).size !== indices.length ||
					indices[4] !== 0 ||
					accounts[5] !== SYSTEM_PROGRAM ||
					indices.slice(0, 4).some((index) => !writable(index)) ||
					indices[0]! < required ||
					indices[1]! >= required ||
					indices[2]! < required ||
					indices[3]! < required ||
					indices[5]! < required ||
					writable(indices[5]!) ||
					(indices.length === 7 &&
						(accounts[6] !== INSTRUCTIONS_SYSVAR ||
							indices[6]! < count - readonlyUnsigned ||
							instructions[instructionIndex - 1]?.program !== SECP256R1_PROGRAM))
				)
					reject();
				// Authorization = nonce, expiry, u16 action, authenticator, client,
				// signature. The action binds the record and repeats the root nonce.
				if (data.length < 19) reject();
				const actionLength = data.readUInt16LE(17);
				const action = data.subarray(19, 19 + actionLength);
				if (
					action.length !== actionLength ||
					action.length < 43 ||
					encode58(action.subarray(0, 32)) !== accounts[1] ||
					!action.subarray(32, 40).equals(data.subarray(1, 9))
				)
					reject();
				const keyLength = [64, 33, 897, 41, 32][action[40]!] ?? reject();
				const policyOffset = 41 + keyLength;
				if (action[40] === 4) {
					const authority = action.subarray(41, policyOffset);
					const storage = created.get(accounts[1]!);
					if (
						program !== policy.programAddress ||
						!authority.some(Boolean) ||
						keys.includes(encode58(authority)) ||
						!storage ||
						storage.size !== 416 ||
						storage.owner !== program
					)
						reject();
					// The vault bump lives in wallet state, not this action. Reject every
					// possible vault derivation without trusting a caller-supplied bump.
					for (let bump = 0; bump < 256; bump++) {
						const vault = createHash("sha256")
							.update("vegakey-vault-v1")
							.update(keyBytes[indices[0]!]!)
							.update(new Uint8Array([bump]))
							.update(keyBytes[headers[instructionIndex]!.program]!)
							.update("ProgramDerivedAddress")
							.digest();
						if (authority.equals(vault)) reject();
					}
					nativeCreates.delete(accounts[1]!);
					nativeEnrollment = true;
				}
				if (action[40] === 3) {
					const storage = created.get(accounts[1]!);
					if (
						!action.subarray(41, policyOffset).some(Boolean) ||
						(storage && (storage.size !== 466 || storage.owner !== program))
					)
						reject();
				}
				if (action.length < policyOffset + 2) reject();
				const policyLength = action.readUInt16LE(policyOffset);
				if (
					policyLength < 1 ||
					policyLength > 1280 ||
					action.length !== policyOffset + 2 + policyLength ||
					(action[40] === 4 && action[policyOffset + 2] !== 3)
				)
					reject();
				let end = 19 + actionLength;
				if (data.length < end + 2 || data.readUInt16LE(end) !== 37) reject();
				end += 39;
				if (data.length < end + 2) reject();
				const clientLength = data.readUInt16LE(end);
				if (clientLength < 1 || clientLength > 1024) reject();
				end += 2 + clientLength;
				const signatureLength = data.length - end;
				if (indices.length === 7 ? signatureLength !== 64 : ![2420, 666].includes(signatureLength))
					reject();
				// Reserve both full rents even if the control already exists or a
				// PDA has lamports. Combine with all top-level signer/payload rent.
				rent += policy.rent[64] + policy.rent[1536];
			} else if (accounts.includes(policy.signerAddress)) reject();
			// Permissionless expiry cleanup has no payer, proof or caller-selected
			// refund. The immutable program checks expiry and the canonical vault.
			if (data[0] === 22) {
				if (
					data.length !== 1 ||
					indices.length !== 4 ||
					new Set(indices).size !== 4 ||
					indices.some((index) => index < required) ||
					!writable(indices[0]!) ||
					writable(indices[1]!) ||
					!writable(indices[2]!) ||
					!writable(indices[3]!)
				)
					reject();
			}
			// Inline delegate proofs share one bounded envelope. State selects the
			// algorithm on chain; only the 890-byte form rotates a writable record.
			if ([142, 144, 145].includes(data[0]!)) {
				if (data.length < 19 || indices.length < 2) reject();
				const actionLength = data.readUInt16LE(17);
				let end = 19 + actionLength;
				if (
					actionLength < 32 ||
					actionLength > 1619 ||
					(data[0] === 142 && actionLength !== 32) ||
					encode58(data.subarray(19, 51)) !== accounts[1] ||
					data.length < end + 2 ||
					data.readUInt16LE(end) !== 37
				)
					reject();
				end += 39;
				if (data.length < end + 2) reject();
				const clientLength = data.readUInt16LE(end);
				if (clientLength < 1 || clientLength > 1024) reject();
				end += 2 + clientLength;
				const signatureLength = data.length - end;
				if (![64, 666, 890, 2420].includes(signatureLength)) reject();
				if (
					signatureLength === 890 &&
					(!data.subarray(end, end + 41).some(Boolean) || !writable(indices[1]!))
				)
					reject();
				if (
					signatureLength === 64 &&
					(accounts.at(-1) !== INSTRUCTIONS_SYSVAR ||
						indices.at(-1)! < count - readonlyUnsigned ||
						instructions[instructionIndex - 1]?.program !== SECP256R1_PROGRAM)
				)
					reject();
				if (data[0] === 144 || data[0] === 145) {
					// Inline execution prefix: wallet, signer, policy, control, vault.
					// Privileges are transaction-global: creation/enrollment may make
					// the wallet/record signers or promote the control to writable.
					// The three PDA positions can never be transaction signers.
					const prefix = indices.slice(0, 5);
					const programKey = keyBytes[headers[instructionIndex]!.program]!;
					if (
						indices.length < (signatureLength === 64 ? 7 : 6) ||
						new Set(prefix).size !== 5 ||
						prefix.some(
							(index) => keys[index] === program || keys[index] === INSTRUCTIONS_SYSVAR,
						) ||
						!writable(indices[0]!) ||
						!writable(indices[2]!) ||
						!writable(indices[4]!) ||
						indices.slice(2, 5).some((index) => index < required) ||
						indices
							.slice(5)
							.some((index) => prefix.slice(0, 4).includes(index) || keys[index] === program) ||
						!matchesDerivedAddress(
							keyBytes[indices[2]!]!,
							[Buffer.from("vegakey-grant-v1"), keyBytes[indices[0]!]!, keyBytes[indices[1]!]!],
							programKey,
						) ||
						!matchesDerivedAddress(
							keyBytes[indices[3]!]!,
							[Buffer.from("vegakey-grants-v1"), keyBytes[indices[0]!]!],
							programKey,
						) ||
						!matchesDerivedAddress(
							keyBytes[indices[4]!]!,
							[Buffer.from("vegakey-vault-v1"), keyBytes[indices[0]!]!],
							programKey,
						)
					)
						reject();
				}
			}
		} else reject();
	}
	// Native record funding is only paired with this transaction's one canonical
	// enrollment. It cannot fund a standalone record or another account alongside it.
	if (nativeCreates.size || (nativeEnrollment && creates !== 1)) reject();
	// Include signature fees (including the precompile) and requested priority
	// fees so enrollment rent cannot bypass the total sponsor outflow cap.
	const signatures =
		required + instructions.filter((ix) => ix.program === SECP256R1_PROGRAM).length;
	if (BigInt(rent) + BigInt(signatures * 5000) + priorityFee > BigInt(MAX_SPONSOR_LAMPORTS))
		reject();
	take(required * 64);
	if (cursor !== wire.length) reject();
	return createHash("sha256").update(wire).digest("hex");
}
