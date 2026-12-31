/** Signing-only Devnet grant sponsorship. No transaction submission capability lives here. */
import { Connection, PublicKey, VersionedTransaction } from "@solana/web3.js";
import type { AccountWalletChainConfig, AccountWalletChainState } from "./account-wallet-chain";
import { equalWalletBytes, validateAccountWalletTransaction } from "./account-wallet-transaction";
import { validateAccountWalletSponsorshipTransaction } from "./account-wallet-sponsorship-policy";

export const ACCOUNT_WALLET_SPONSORSHIP_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
export const ACCOUNT_WALLET_SPONSORSHIP_MAX_BODY = 8192;
const RENT_SIZES = [64, 128, 416, 466, 1440, 1536, 8208, 20928] as const;
type RentSize = (typeof RENT_SIZES)[number];

/** Preflight only selects bounded RPC reads; the full tenant policy still authorizes the wire. */
function requiredRentSizes(encoded: unknown, programAddress: string): Set<RentSize> {
	if (typeof encoded !== "string" || encoded.length > 5464)
		throw new AccountWalletSponsorshipError();
	const wire = Buffer.from(encoded, "base64");
	if (wire.length > 4096 || wire.toString("base64") !== encoded)
		throw new AccountWalletSponsorshipError();
	const transaction = VersionedTransaction.deserialize(wire);
	if (transaction.version !== 1 || !equalWalletBytes(transaction.serialize(), wire))
		throw new AccountWalletSponsorshipError();
	const { message } = transaction;
	const program = new PublicKey(programAddress);
	const grants = message.compiledInstructions.filter((ix) =>
		message.staticAccountKeys[ix.programIdIndex]?.equals(program),
	);
	if (grants.length !== 1 || ![143, 146, 142].includes(grants[0]!.data[0]!))
		throw new AccountWalletSponsorshipError();
	const needed = new Set<RentSize>();
	if (grants[0]!.data[0] === 146) {
		needed.add(64);
		needed.add(1536);
	}
	let creates = 0;
	for (const ix of message.compiledInstructions) {
		if (
			message.staticAccountKeys[ix.programIdIndex]?.toBase58() !==
			"11111111111111111111111111111111"
		)
			continue;
		const data = Buffer.from(ix.data);
		if (++creates > 1 || data.length !== 52 || data.readUInt32LE() !== 0)
			throw new AccountWalletSponsorshipError();
		const size = Number(data.readBigUInt64LE(12));
		if (!RENT_SIZES.includes(size as RentSize)) throw new AccountWalletSponsorshipError();
		needed.add(size as RentSize);
	}
	return needed;
}
export class AccountWalletSponsorshipError extends Error {
	constructor(
		message = "The transaction is not eligible for grant sponsorship.",
		readonly status = 400,
	) {
		super(message);
	}
}
export interface AccountWalletSponsorshipRequest {
	method: "getPayerSigner" | "signTransaction";
	params: unknown;
}
export interface AccountWalletSponsorshipHooks {
	/** Must durably reserve the bounded account rent budget before payer use. */
	charge(input: { digest: string; lamports: number }): Promise<void>;
	/** Revalidate the session and exact retained root after all asynchronous work. */
	recheck(): Promise<void>;
}
export type AccountWalletSponsorship = (
	state: AccountWalletChainState,
	input: AccountWalletSponsorshipRequest,
	hooks: AccountWalletSponsorshipHooks,
) => Promise<Record<string, unknown>>;

export function parseAccountWalletSponsorshipRequest(body: Record<string, unknown>) {
	if (
		Object.keys(body).some(
			(key) =>
				!["jsonrpc", "id", "method", "params", "expectedAccountId", "walletAddress"].includes(key),
		) ||
		body.jsonrpc !== "2.0" ||
		!(
			(typeof body.id === "string" && body.id.length > 0 && body.id.length <= 80) ||
			(typeof body.id === "number" && Number.isSafeInteger(body.id))
		) ||
		!["getPayerSigner", "signTransaction"].includes(String(body.method))
	)
		throw new AccountWalletSponsorshipError();
	if (body.method === "getPayerSigner" && (!Array.isArray(body.params) || body.params.length !== 0))
		throw new AccountWalletSponsorshipError();
	return { method: body.method, params: body.params } as AccountWalletSponsorshipRequest;
}

export function createAccountWalletSponsorship(
	config: AccountWalletChainConfig,
	validateRoot: (connection: Connection, state: AccountWalletChainState) => Promise<void>,
	/** Narrow test seam: production always constructs a bounded trusted-URL connection. */
	connectionForRequest?: (signal: AbortSignal) => Connection,
): AccountWalletSponsorship {
	const payer = config.payer;
	const sponsor = config.sponsor;
	const address = payer?.publicKey ?? new PublicKey(sponsor!.address);
	return async (state, input, hooks) => {
		if (
			config.genesisHash !== ACCOUNT_WALLET_SPONSORSHIP_GENESIS ||
			config.permissionVersion !== 3 ||
			state.genesisHash !== config.genesisHash ||
			state.programAddress !== config.programAddress ||
			state.rpcUrl !== config.rpcUrl ||
			state.payerAddress !== address.toBase58()
		)
			throw new AccountWalletSponsorshipError("Devnet grant sponsorship is unavailable.", 503);
		const controller = new AbortController();
		const signal = AbortSignal.any([
			controller.signal,
			AbortSignal.timeout(config.maxDurationMs ?? 15_000),
		]);
		const connection =
			connectionForRequest?.(signal) ??
			new Connection(config.rpcUrl, {
				commitment: "finalized",
				disableRetryOnRateLimit: true,
				fetch: ((url, init) =>
					fetch(url, {
						...init,
						signal: AbortSignal.any([signal, AbortSignal.timeout(config.rpcTimeoutMs ?? 5_000)]),
					})) as typeof fetch,
			});
		async function pin() {
			if ((await connection.getGenesisHash()) !== ACCOUNT_WALLET_SPONSORSHIP_GENESIS)
				throw new AccountWalletSponsorshipError("Devnet deployment changed.", 503);
			await validateRoot(connection, state);
		}
		try {
			await pin();
			if (input.method === "getPayerSigner") {
				await pin();
				await hooks.recheck();
				return { signer_address: address.toBase58(), payment_address: address.toBase58() };
			}
			const params = input.params;
			if (!params || typeof params !== "object" || Array.isArray(params))
				throw new AccountWalletSponsorshipError();
			const value = params as Record<string, unknown>;
			if (
				Object.keys(value).some(
					(key) => !["transaction", "signer_key", "sig_verify"].includes(key),
				) ||
				value.signer_key !== address.toBase58() ||
				value.sig_verify !== false
			)
				throw new AccountWalletSponsorshipError();
			let needed: Set<RentSize>;
			try {
				needed = requiredRentSizes(value.transaction, config.programAddress);
			} catch {
				throw new AccountWalletSponsorshipError();
			}
			const rent = Object.fromEntries(RENT_SIZES.map((size) => [size, 0])) as Record<
				RentSize,
				number
			>;
			await Promise.all(
				[...needed].map(async (size) => {
					const amount = Number(
						await connection.getMinimumBalanceForRentExemption(size, "finalized"),
					);
					if (!Number.isSafeInteger(amount) || amount <= 0)
						throw new AccountWalletSponsorshipError("Invalid deployment rent.", 503);
					rent[size] = amount;
				}),
			);
			let validated;
			try {
				validated = await validateAccountWalletSponsorshipTransaction(value.transaction, {
					programAddress: config.programAddress,
					signerAddress: address.toBase58(),
					walletAddress: state.walletAddress,
					rent,
				});
			} catch {
				throw new AccountWalletSponsorshipError();
			}
			await hooks.charge({ digest: validated.digest, lamports: validated.lamports });
			await hooks.recheck();
			const transaction = validated.transaction;
			const message = transaction.message.serialize();
			const signatures = transaction.signatures.map((signature) => signature.slice());
			if (payer) await transaction.sign([payer]);
			else {
				if (!sponsor)
					throw new AccountWalletSponsorshipError("Grant sponsorship is unavailable.", 503);
				const signed = await sponsor.signTransaction(transaction.serialize());
				const returned = VersionedTransaction.deserialize(signed);
				if (!equalWalletBytes(returned.serialize(), signed))
					throw new AccountWalletSponsorshipError();
				transaction.signatures = returned.signatures;
				if (!equalWalletBytes(returned.message.serialize(), message))
					throw new AccountWalletSponsorshipError();
			}
			if (
				!equalWalletBytes(transaction.message.serialize(), message) ||
				transaction.signatures.length !== signatures.length ||
				signatures.some(
					(signature, index) =>
						index !== 0 && !equalWalletBytes(signature, transaction.signatures[index]!),
				)
			)
				throw new AccountWalletSponsorshipError();
			const signedWire = transaction.serialize();
			await validateAccountWalletTransaction(transaction, signedWire, address);
			const simulation = await connection.simulateTransaction(transaction, {
				sigVerify: true,
				replaceRecentBlockhash: false,
				commitment: "confirmed",
			});
			if (simulation.value.err !== null)
				throw new AccountWalletSponsorshipError("The grant transaction failed simulation.", 422);
			await pin();
			await hooks.recheck();
			return {
				signer_pubkey: address.toBase58(),
				signed_transaction: Buffer.from(signedWire).toString("base64"),
			};
		} finally {
			controller.abort();
		}
	};
}

/** Read at most one small envelope even for chunked requests. */
export async function readAccountWalletSponsorshipBody(
	request: Request,
): Promise<Record<string, unknown>> {
	const reader = request.body?.getReader();
	if (!reader) throw new AccountWalletSponsorshipError();
	const chunks: Uint8Array[] = [];
	let length = 0;
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			length += value.length;
			if (length > ACCOUNT_WALLET_SPONSORSHIP_MAX_BODY)
				throw new AccountWalletSponsorshipError("Sponsorship request is too large.", 413);
			chunks.push(value);
		}
	} finally {
		await reader.cancel();
	}
	try {
		const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
		return body;
	} catch {
		throw new AccountWalletSponsorshipError();
	}
}
