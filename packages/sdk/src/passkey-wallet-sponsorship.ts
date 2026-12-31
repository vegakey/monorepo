/** Optional Kora JSON-RPC transport. Signing never broadcasts a transaction. */
import type { PasskeyWalletSponsor } from "./passkey-wallet-client";
import { validatePasskeyWalletEndpoint } from "./passkey-wallet/endpoint";

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const MAX_TRANSACTION_BYTES = 4096;

interface SponsorshipTransportOptions {
	url: string;
	/** Explicit ledger selected for every discovery and signing request. */
	network: "localnet" | "devnet";
	/** Pin a known Kora signer. Otherwise getPayerSigner selects one at creation. */
	signerKey?: string;
	/** Per-request deadline, including response reads. Defaults to 15 seconds; at most 60 seconds. */
	timeoutMs?: number;
	/** Maximum response bytes. Defaults to 64 KiB; at most 1 MiB. */
	maxResponseBytes?: number;
	/** Cancels signer discovery. Signing accepts its own signal. */
	signal?: AbortSignal;
	/** Fetch-compatible callable. Runtime-specific static helpers are not required. */
	fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

/** Configure an authenticated sponsorship service on a trusted server. */
export interface PasskeyWalletSponsorshipOptions extends SponsorshipTransportOptions {
	/** Required server secret sent as x-api-key. Never expose this key in browser code. */
	authenticationKey: string;
}

/** Connect to an application server proxy without embedding service credentials. */
export interface PasskeyWalletSponsorshipProxyOptions extends SponsorshipTransportOptions {}

/** Creates a server-only authenticated sponsorship signer. Signing never broadcasts. */
export async function createPasskeyWalletSponsorship(
	options: PasskeyWalletSponsorshipOptions,
): Promise<PasskeyWalletSponsor> {
	if (typeof window !== "undefined")
		throw new Error("Sponsorship authentication keys are server-only");
	if (typeof options.authenticationKey !== "string" || !options.authenticationKey.trim())
		throw new Error("A nonempty sponsorship authenticationKey is required");
	return createSponsorshipTransport(options, { "x-api-key": options.authenticationKey });
}

/** Connects through a host-controlled proxy. The host must authorize signing requests.
 * No service authentication key is sent. Browser cookies follow the same-origin policy.
 */
export async function createPasskeyWalletSponsorshipProxy(
	options: PasskeyWalletSponsorshipProxyOptions,
): Promise<PasskeyWalletSponsor> {
	return createSponsorshipTransport(options);
}

/** Uses Kora's getPayerSigner and signTransaction schemas. No submission API is exposed.
 * https://solana.com/developers/docs/tools/kora/json-rpc-api/get-payer-signer
 * https://solana.com/developers/docs/tools/kora/json-rpc-api/sign-transaction
 * The wallet client verifies the returned transaction's message and signatures.
 */
async function createSponsorshipTransport(
	options: SponsorshipTransportOptions,
	authenticationHeaders?: Record<string, string>,
): Promise<PasskeyWalletSponsor> {
	if (options.network !== "localnet" && options.network !== "devnet")
		throw new Error("Sponsorship network must be localnet or devnet");
	const network = options.network;
	const endpoint = validatePasskeyWalletEndpoint(options.url);
	const timeoutMs = boundedInteger(options.timeoutMs ?? 15_000, 60_000, "timeoutMs");
	const maxResponseBytes = boundedInteger(
		options.maxResponseBytes ?? 65_536,
		1_048_576,
		"maxResponseBytes",
	);
	const headers = new Headers(authenticationHeaders);
	headers.set("content-type", "application/json");
	headers.set("x-vegakey-network", network);
	const fetcher = options.fetch ?? globalThis.fetch;
	let nextId = 0;

	async function request(
		method: string,
		params: unknown,
		signal?: AbortSignal,
	): Promise<Record<string, unknown>> {
		signal?.throwIfAborted();
		const controller = new AbortController();
		const abort = () => controller.abort(signal?.reason);
		signal?.addEventListener("abort", abort, { once: true });
		const timeout = setTimeout(
			() => controller.abort(new DOMException("Sponsorship request timed out", "TimeoutError")),
			timeoutMs,
		);
		let rejectAbort: (() => void) | undefined;
		const cancelled = new Promise<never>((_, reject) => {
			rejectAbort = () => reject(controller.signal.reason);
			if (controller.signal.aborted) rejectAbort();
			else controller.signal.addEventListener("abort", rejectAbort, { once: true });
		});
		const id = ++nextId;
		try {
			controller.signal.throwIfAborted();
			return await Promise.race([
				cancelled,
				(async () => {
					const response = await fetcher(endpoint, {
						method: "POST",
						headers: new Headers(headers),
						body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
						signal: controller.signal,
						credentials: authenticationHeaders ? "omit" : "same-origin",
						redirect: "error",
					});
					if (!response.ok) {
						void response.body?.cancel().catch(() => {});
						throw new Error(`Sponsorship HTTP request failed (${response.status})`);
					}
					const value: unknown = JSON.parse(
						await readBody(response, maxResponseBytes, controller.signal),
					);
					if (
						!record(value) ||
						value.jsonrpc !== "2.0" ||
						value.id !== id ||
						Object.hasOwn(value, "error") === Object.hasOwn(value, "result")
					)
						throw new Error("Invalid sponsorship JSON-RPC response");
					if (Object.hasOwn(value, "error")) {
						const error = value.error;
						if (
							!record(error) ||
							!Number.isInteger(error.code) ||
							typeof error.message !== "string"
						)
							throw new Error("Invalid sponsorship JSON-RPC error");
						throw new Error(`Sponsorship RPC error ${error.code}: ${error.message}`);
					}
					if (!record(value.result)) throw new Error("Invalid sponsorship result");
					return value.result;
				})(),
			]);
		} finally {
			clearTimeout(timeout);
			signal?.removeEventListener("abort", abort);
			if (rejectAbort) controller.signal.removeEventListener("abort", rejectAbort);
		}
	}

	let address: string;
	if (options.signerKey !== undefined) address = publicKey(options.signerKey);
	else {
		const result = await request("getPayerSigner", [], options.signal);
		address = publicKey(result.signer_address);
		publicKey(result.payment_address);
	}
	return Object.freeze({
		address,
		async signTransaction(transaction: Uint8Array, signal?: AbortSignal): Promise<Uint8Array> {
			if (
				!(transaction instanceof Uint8Array) ||
				!transaction.length ||
				transaction.length > MAX_TRANSACTION_BYTES
			)
				throw new Error("Sponsorship transaction must contain 1 to 4096 bytes");
			// Retain the exact caller bytes across deferred parser loading and transport.
			const wire = transaction.slice();
			await validateTransaction(wire);
			const result = await request(
				"signTransaction",
				{
					transaction: encodeBase64(wire),
					signer_key: address,
					// The payer's signature is deliberately absent until this call returns.
					sig_verify: false,
				},
				signal,
			);
			if (publicKey(result.signer_pubkey) !== address)
				throw new Error("Sponsorship returned a different signer");
			if (
				result.lighthouse_assertion_added !== undefined &&
				typeof result.lighthouse_assertion_added !== "boolean"
			)
				throw new Error("Invalid sponsorship lighthouse_assertion_added");
			const signed = decodeBase64(result.signed_transaction);
			await validateTransaction(signed);
			return signed;
		},
	});
}

async function validateTransaction(bytes: Uint8Array): Promise<void> {
	try {
		// Discovery and proxy construction stay portable; load the canonical parser only for signing.
		const { VersionedTransaction } = await import("@solana/web3.js");
		const transaction = VersionedTransaction.deserialize(bytes);
		if (transaction.version !== 1) throw new Error("Unsupported transaction version");
		const canonical = transaction.serialize();
		if (
			canonical.length !== bytes.length ||
			canonical.some((value, index) => value !== bytes[index])
		)
			throw new Error("Noncanonical transaction");
	} catch (cause) {
		throw new Error("Sponsorship requires a canonical transaction version 1", { cause });
	}
}

function boundedInteger(value: number, max: number, name: string): number {
	if (!Number.isSafeInteger(value) || value < 1 || value > max)
		throw new Error(`Sponsorship ${name} must be an integer from 1 to ${max}`);
	return value;
}
function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function publicKey(value: unknown): string {
	if (typeof value !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value))
		throw new Error("Invalid sponsorship public key");
	let number = 0n;
	for (const char of value) number = number * 58n + BigInt(BASE58.indexOf(char));
	let length = 0;
	for (const char of value) {
		if (char !== "1") break;
		length++;
	}
	while (number) {
		length++;
		number >>= 8n;
	}
	if (length !== 32) throw new Error("Invalid sponsorship public key");
	return value;
}
function encodeBase64(value: Uint8Array): string {
	return btoa(String.fromCharCode(...value));
}
function decodeBase64(value: unknown): Uint8Array {
	if (
		typeof value !== "string" ||
		!value.length ||
		value.length > 4 * Math.ceil(MAX_TRANSACTION_BYTES / 3) ||
		!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
	)
		throw new Error("Invalid sponsorship signed_transaction");
	const bytes = Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
	if (bytes.length > MAX_TRANSACTION_BYTES || encodeBase64(bytes) !== value)
		throw new Error("Invalid sponsorship signed_transaction");
	return bytes;
}
async function readBody(response: Response, limit: number, signal: AbortSignal): Promise<string> {
	const declared = response.headers.get("content-length");
	if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > limit)) {
		void response.body?.cancel().catch(() => {});
		throw new Error("Sponsorship response exceeds byte limit");
	}
	if (!response.body) throw new Error("Missing sponsorship response body");
	if (signal.aborted) {
		void response.body.cancel().catch(() => {});
		signal.throwIfAborted();
	}
	const reader = response.body.getReader();
	const cancel = () => {
		void reader.cancel().catch(() => {});
	};
	signal.addEventListener("abort", cancel, { once: true });
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		while (true) {
			signal.throwIfAborted();
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > limit) {
				cancel();
				throw new Error("Sponsorship response exceeds byte limit");
			}
			chunks.push(value);
		}
		const body = new Uint8Array(size);
		let offset = 0;
		for (const chunk of chunks) {
			body.set(chunk, offset);
			offset += chunk.byteLength;
		}
		return new TextDecoder("utf-8", { fatal: true }).decode(body);
	} finally {
		signal.removeEventListener("abort", cancel);
		reader.releaseLock();
	}
}
