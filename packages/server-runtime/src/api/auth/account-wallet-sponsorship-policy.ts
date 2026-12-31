import { createHash } from "node:crypto";
import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import {
	PasskeyWalletAlgorithm,
	createPasskeyWalletInlinePrepareSignerInstruction,
	getPasskeyWalletAlgorithmAdapter,
	validatePasskeyWalletAction,
	validatePasskeyWalletWireSignature,
} from "@vegakey/sdk/passkey-wallet";
import {
	COMPUTE_PROGRAM,
	INSTRUCTIONS_SYSVAR,
	MAX_SPONSOR_LAMPORTS,
	SECP256R1_PROGRAM,
	SYSTEM_PROGRAM,
	validateSponsoredTransaction,
	type SponsorPolicy,
} from "../../../../../infra/development/surfpool/kora-policy";

/** All addresses and rents must come from the authenticated wallet and trusted ledger. */
export type AccountWalletSponsorshipPolicy = SponsorPolicy & { walletAddress: string };
export interface ValidatedAccountWalletSponsorship {
	transaction: VersionedTransaction;
	/** SHA-256 of the exact unsigned-payer wire, including the verified record signature. */
	digest: string;
	/** Upper bound: all creations, both enrollment PDA rents, signature fees and priority cap. */
	lamports: number;
}
export const ACCOUNT_WALLET_SPONSORSHIP_PRIORITY_CAP = 1400;
const reject = (): never => {
	throw new Error("Transaction violates account wallet grant sponsorship policy");
};
const equal = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));
const algorithms = [
	PasskeyWalletAlgorithm.MlDsa44,
	PasskeyWalletAlgorithm.Es256,
	PasskeyWalletAlgorithm.Falcon512,
	PasskeyWalletAlgorithm.Winternitz,
] as const;

/**
 * Pure authorization boundary. This verifies transaction signatures, not root proofs or
 * current wallet state: the caller must simulate the fully signed wire before returning it.
 * Only the SDK's separate prepare, enroll and activate transactions are sponsored.
 */
export async function validateAccountWalletSponsorshipTransaction(
	encoded: unknown,
	policy: AccountWalletSponsorshipPolicy,
): Promise<ValidatedAccountWalletSponsorship> {
	for (const rent of Object.values(policy.rent))
		if (!Number.isSafeInteger(rent) || rent < 0) reject();
	const digest = validateSponsoredTransaction(encoded, policy);
	const wire = Buffer.from(encoded as string, "base64");
	const transaction = VersionedTransaction.deserialize(wire);
	if (transaction.version !== 1 || !equal(transaction.serialize(), wire)) reject();
	const message = transaction.message;
	const keys = message.staticAccountKeys;
	const payer = new PublicKey(policy.signerAddress);
	const wallet = new PublicKey(policy.walletAddress);
	const program = new PublicKey(policy.programAddress);
	const required = message.header.numRequiredSignatures;
	if (
		!keys[0]?.equals(payer) ||
		!message.isAccountSigner(0) ||
		!message.isAccountWritable(0) ||
		transaction.signatures.length !== required ||
		transaction.signatures[0]?.length !== 64 ||
		transaction.signatures[0].some(Boolean) ||
		wallet.equals(payer) ||
		wallet.equals(program)
	)
		reject();

	const instructions = message.compiledInstructions.map((ix) => ({
		...ix,
		program: keys[ix.programIdIndex]!.toBase58(),
		accounts: ix.accountKeyIndexes.map((i) => keys[i]!),
		data: Buffer.from(ix.data),
	}));
	const grantInstructions = instructions.filter((ix) => ix.program === policy.programAddress);
	if (grantInstructions.length !== 1) reject();
	const grant = grantInstructions[0]!;
	const tag = grant.data[0];
	const record = grant.accounts[1];
	if (
		![143, 146, 142].includes(tag!) ||
		!grant.accounts[0]?.equals(wallet) ||
		!record ||
		[
			policy.walletAddress,
			policy.signerAddress,
			policy.programAddress,
			SYSTEM_PROGRAM,
			COMPUTE_PROGRAM,
			SECP256R1_PROGRAM,
			INSTRUCTIONS_SYSVAR,
		].includes(record.toBase58()) ||
		new Set(grant.accountKeyIndexes).size !== grant.accounts.length
	)
		reject();

	// Exact global privileges reject unused keys and account promotions, including extra signers.
	const expected = new Map<string, { signer: boolean; writable: boolean }>();
	const allow = (key: PublicKey | string, signer = false, writable = false) => {
		const address = typeof key === "string" ? key : key.toBase58();
		if (expected.has(address)) reject();
		expected.set(address, { signer, writable });
	};
	allow(payer, true, true);
	allow(wallet, false, true);
	allow(program);
	allow(record!, tag !== 142, true);
	let size: number | undefined;
	let enrollmentRent = 0;
	let proof: { signature: Buffer; authenticator: Buffer; client: Buffer } | undefined;
	if (tag === 143) {
		if (grant.accounts.length !== 2 || grant.data.length !== 1346 || grant.data[33] !== 0) reject();
		const expectedData = createPasskeyWalletInlinePrepareSignerInstruction({
			programAddress: program.toBytes(),
			walletAddress: wallet.toBytes(),
			signerAddress: record!.toBytes(),
			algorithm: PasskeyWalletAlgorithm.MlDsa44,
			publicKey: grant.data.subarray(34),
		}).data;
		if (!equal(grant.data, expectedData)) reject();
		size = getPasskeyWalletAlgorithmAdapter(PasskeyWalletAlgorithm.MlDsa44).accountSize;
	} else {
		const actionLength = grant.data.readUInt16LE(17);
		const action = grant.data.subarray(19, 19 + actionLength);
		validatePasskeyWalletAction(tag! & 127, action);
		if (!equal(action.subarray(0, 32), record!.toBytes())) reject();
		let end = 19 + actionLength;
		if (grant.data.readUInt16LE(end) !== 37) reject();
		const authenticator = grant.data.subarray(end + 2, end + 39);
		end += 39;
		const clientLength = grant.data.readUInt16LE(end);
		const client = grant.data.subarray(end + 2, end + 2 + clientLength);
		const signature = grant.data.subarray(end + 2 + clientLength);
		validatePasskeyWalletWireSignature(signature);
		if (signature.length === 64) proof = { signature, authenticator, client };
		const accountCount = (tag === 146 ? 6 : 2) + (proof ? 1 : 0);
		if (grant.accounts.length !== accountCount) reject();
		if (proof) {
			if (grant.accounts.at(-1)!.toBase58() !== INSTRUCTIONS_SYSVAR) reject();
			allow(INSTRUCTIONS_SYSVAR);
		}
		if (tag === 146) {
			const algorithm = algorithms[action[40]!];
			if (!algorithm || !equal(action.subarray(32, 40), grant.data.subarray(1, 9))) reject();
			// V3 is the only policy the current SDK can enroll.
			const keyLength = [64, 33, 897, 41][action[40]!]!;
			if (action[43 + keyLength] !== 3) reject();
			const [[policyAddress], [controlAddress]] = await Promise.all([
				PublicKey.findProgramAddress(
					[Buffer.from("vegakey-grant-v1"), wallet.toBytes(), record!.toBytes()],
					program,
				),
				PublicKey.findProgramAddress([Buffer.from("vegakey-grants-v1"), wallet.toBytes()], program),
			]);
			if (
				!grant.accounts[2]!.equals(policyAddress) ||
				!grant.accounts[3]!.equals(controlAddress) ||
				!grant.accounts[4]!.equals(payer) ||
				grant.accounts[5]!.toBase58() !== SYSTEM_PROGRAM
			)
				reject();
			allow(policyAddress, false, true);
			allow(controlAddress, false, true);
			allow(SYSTEM_PROGRAM);
			// ML-DSA records must have been prepared in the preceding separate transaction.
			if (algorithm !== PasskeyWalletAlgorithm.MlDsa44)
				size = getPasskeyWalletAlgorithmAdapter(algorithm!).accountSize;
			enrollmentRent = policy.rent[64] + policy.rent[1536];
		}
	}
	const creates = instructions.filter((ix) => ix.program === SYSTEM_PROGRAM);
	if (creates.length !== (size === undefined ? 0 : 1)) reject();
	let createdRent = 0;
	if (size !== undefined) {
		const create = creates[0]!;
		const data = create.data;
		if (
			create.accountKeyIndexes.length !== 2 ||
			!create.accounts[0]!.equals(payer) ||
			!create.accounts[1]!.equals(record!) ||
			data.length !== 52 ||
			data.readUInt32LE() !== 0 ||
			data.readBigUInt64LE(12) !== BigInt(size) ||
			!equal(data.subarray(20), program.toBytes()) ||
			instructions.indexOf(create) >= instructions.indexOf(grant)
		)
			reject();
		createdRent = policy.rent[size as keyof SponsorPolicy["rent"]];
		if (!Number.isSafeInteger(createdRent) || data.readBigUInt64LE(4) !== BigInt(createdRent))
			reject();
		if (tag === 143) allow(SYSTEM_PROGRAM);
	}
	const precompiles = instructions.filter((ix) => ix.program === SECP256R1_PROGRAM);
	if (precompiles.length !== (proof ? 1 : 0)) reject();
	if (proof) {
		const precompile = precompiles[0]!;
		if (
			instructions.indexOf(precompile) + 1 !== instructions.indexOf(grant) ||
			!equal(precompile.data.subarray(49, 113), proof.signature) ||
			!equal(precompile.data.subarray(113, 150), proof.authenticator) ||
			!equal(precompile.data.subarray(150), createHash("sha256").update(proof.client).digest())
		)
			reject();
		allow(SECP256R1_PROGRAM);
	}
	const computes = instructions.filter((ix) => ix.program === COMPUTE_PROGRAM);
	if (
		computes.length > 2 ||
		new Set(computes.map((ix) => ix.data[0])).size !== computes.length ||
		computes.some((ix) => instructions.indexOf(ix) > instructions.indexOf(grant))
	)
		reject();
	if (computes.length) allow(COMPUTE_PROGRAM);
	if (instructions.length !== 1 + creates.length + precompiles.length + computes.length) reject();
	if (keys.length !== expected.size) reject();
	for (const [index, key] of keys.entries()) {
		const role = expected.get(key.toBase58());
		if (
			!role ||
			message.isAccountSigner(index) !== role.signer ||
			message.isAccountWritable(index) !== role.writable
		)
			reject();
	}
	const signedMessage = message.serialize();
	const verified = await Promise.all(
		transaction.signatures
			.slice(1)
			.map((signature, index) => keys[index + 1]!.verifySignature(signature, signedMessage)),
	);
	if (verified.some((valid) => !valid)) reject();
	const lamports =
		createdRent +
		enrollmentRent +
		(required + precompiles.length) * 5000 +
		ACCOUNT_WALLET_SPONSORSHIP_PRIORITY_CAP;
	if (!Number.isSafeInteger(lamports) || lamports > MAX_SPONSOR_LAMPORTS) reject();
	return { transaction, digest, lamports };
}

export const validateAccountWalletSponsorshipPolicy = validateAccountWalletSponsorshipTransaction;
