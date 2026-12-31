import {
	KORA_METHODS,
	MAX_SPONSORED_TRANSACTION_BYTES,
	SPONSORSHIP_PATH,
	validateSponsoredTransaction,
	sponsoredTransactionBlockhash,
	validProgramAddress,
	type SponsorPolicy,
} from "./kora-policy";
import { timingSafeEqual } from "node:crypto";
export const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
export type SponsorNetwork = "localnet" | "devnet";
export type SponsorBackend = {
	url: string;
	apiKey: string;
	policy: SponsorPolicy;
	rpcUrl: string;
	genesisHash: string;
};
export const RPC_PATH = "/__vegakey/localnet/rpc";
export const MAX_BODY_BYTES = 128 * 1024;
export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
export const REQUEST_TIMEOUT_MS = 10_000;

// This is the HTTP transport used by the local wallet client. Admin RPC and
// subscriptions deliberately stay on the container's loopback interface.
const METHODS = new Set([
	"getHealth",
	"getVersion",
	"getGenesisHash",
	"getAccountInfo",
	"getMultipleAccounts",
	"getBalance",
	"getLatestBlockhash",
	"getMinimumBalanceForRentExemption",
	"getSignatureStatuses",
	"getBlockHeight",
	"getSlot",
	"getBlockTime",
	"getTransaction",
	"getFeeForMessage",
	"isBlockhashValid",
	"simulateTransaction",
	"sendTransaction",
	"requestAirdrop",
]);

// Permit the account service's wallet-scoped discovery, never an unrestricted scan.
function validatePermissionDiscovery(params: unknown): void {
	const reject = () => {
		throw new HttpError(403, "Only finalized wallet permission discovery is available");
	};
	if (!Array.isArray(params) || params.length !== 2) reject();
	const [program, options] = params as [unknown, Record<string, unknown>];
	try {
		if (typeof program !== "string" || !validProgramAddress(program)) reject();
	} catch {
		reject();
	}
	if (
		!options ||
		typeof options !== "object" ||
		Array.isArray(options) ||
		Object.keys(options).some(
			(key) =>
				!["encoding", "commitment", "withContext", "filters", "minContextSlot"].includes(key),
		) ||
		options.encoding !== "base64" ||
		options.commitment !== "finalized" ||
		options.withContext !== true ||
		(options.minContextSlot !== undefined &&
			(!Number.isSafeInteger(options.minContextSlot) || (options.minContextSlot as number) < 0))
	)
		reject();
	const filters = options.filters;
	if (!Array.isArray(filters) || filters.length !== 3) reject();
	const [size, magic, wallet] = filters as Record<string, unknown>[];
	const magicMatch = magic?.memcmp as Record<string, unknown> | undefined;
	const walletMatch = wallet?.memcmp as Record<string, unknown> | undefined;
	if (
		!size ||
		Object.keys(size).length !== 1 ||
		size.dataSize !== 1536 ||
		!magic ||
		Object.keys(magic).length !== 1 ||
		!magicMatch ||
		Object.keys(magicMatch).length !== 3 ||
		magicMatch.offset !== 0 ||
		magicMatch.encoding !== "base64" ||
		magicMatch.bytes !== "VkdHUlQwMDE=" ||
		!wallet ||
		Object.keys(wallet).length !== 1 ||
		!walletMatch ||
		Object.keys(walletMatch).some((key) => !["offset", "bytes", "encoding"].includes(key)) ||
		(walletMatch.encoding !== undefined && walletMatch.encoding !== "base58") ||
		walletMatch.offset !== 16
	)
		reject();
	try {
		if (typeof walletMatch!.bytes !== "string" || !validProgramAddress(walletMatch!.bytes))
			reject();
	} catch {
		reject();
	}
}

// Bounded finalized history supports grant creation dates without exposing scans.
function validateAddressHistory(params: unknown): void {
	const reject = () => {
		throw new HttpError(403, "Only bounded finalized address history is available");
	};
	if (!Array.isArray(params) || params.length !== 2) reject();
	const [account, options] = params as [unknown, Record<string, unknown>];
	try {
		if (typeof account !== "string" || !validProgramAddress(account)) reject();
	} catch {
		reject();
	}
	if (
		!options ||
		typeof options !== "object" ||
		Array.isArray(options) ||
		Object.keys(options).some(
			(key) => !["commitment", "limit", "before", "minContextSlot"].includes(key),
		) ||
		options.commitment !== "finalized" ||
		!Number.isInteger(options.limit) ||
		(options.limit as number) < 1 ||
		(options.limit as number) > 64 ||
		(options.before !== undefined &&
			(typeof options.before !== "string" ||
				!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(options.before))) ||
		(options.minContextSlot !== undefined &&
			(!Number.isSafeInteger(options.minContextSlot) || (options.minContextSlot as number) < 0))
	)
		reject();
}

export class HttpError extends Error {
	constructor(
		public status: number,
		message: string,
	) {
		super(message);
	}
}

export async function boundedBody(
	body: ReadableStream<Uint8Array> | null,
	limit: number,
	signal: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
	if (!body) return new Uint8Array();
	const reader = body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	const abort = () => {
		void reader.cancel().catch(() => {});
	};
	signal.addEventListener("abort", abort, { once: true });
	try {
		while (true) {
			signal.throwIfAborted();
			const { value, done } = await reader.read();
			signal.throwIfAborted();
			if (done) break;
			size += value.length;
			if (size > limit) throw new HttpError(413, "Body too large");
			chunks.push(value);
		}
		const result = new Uint8Array(size);
		let offset = 0;
		for (const chunk of chunks) {
			result.set(chunk, offset);
			offset += chunk.length;
		}
		return result;
	} finally {
		signal.removeEventListener("abort", abort);
		void reader.cancel().catch(() => {});
		reader.releaseLock();
	}
}

function validateV1RpcPayload(encoded: unknown, messageOnly: boolean): void {
	const reject = () => {
		throw new HttpError(400, "Only base64 Solana v1 transactions up to 4096 bytes are supported");
	};
	if (
		typeof encoded !== "string" ||
		encoded.length > Math.ceil(MAX_SPONSORED_TRANSACTION_BYTES / 3) * 4 ||
		!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)
	)
		reject();
	const bytes = Buffer.from(encoded as string, "base64");
	if (
		bytes.length > MAX_SPONSORED_TRANSACTION_BYTES ||
		bytes.toString("base64") !== encoded ||
		bytes[0] !== 0x81 ||
		bytes.length < 42 ||
		bytes[1]! < 1 ||
		bytes[1]! > 12 ||
		(!messageOnly && bytes.length < 42 + bytes[1]! * 64)
	)
		reject();
	// The validator owns structural and signature checks. This boundary prevents
	// public transaction submission/simulation from selecting another wire version.
}

export function validateRpc(value: unknown): void {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new HttpError(400, "Expected one JSON-RPC request");
	const rpc = value as Record<string, unknown>;
	if (
		rpc.jsonrpc !== "2.0" ||
		(typeof rpc.id !== "string" && typeof rpc.id !== "number") ||
		typeof rpc.method !== "string" ||
		(rpc.params !== undefined && !Array.isArray(rpc.params))
	)
		throw new HttpError(400, "Invalid JSON-RPC request");
	if (rpc.method === "getProgramAccounts") validatePermissionDiscovery(rpc.params);
	else if (rpc.method === "getSignaturesForAddress") validateAddressHistory(rpc.params);
	else if (!METHODS.has(rpc.method)) throw new HttpError(403, "RPC method is unavailable");
	if (["sendTransaction", "simulateTransaction", "getFeeForMessage"].includes(rpc.method)) {
		const params = rpc.params as unknown[] | undefined;
		const messageOnly = rpc.method === "getFeeForMessage";
		const options = params?.[1] as Record<string, unknown> | undefined;
		if (
			!params ||
			params.length < 1 ||
			params.length > 2 ||
			(options !== undefined &&
				(!options || typeof options !== "object" || Array.isArray(options))) ||
			(!messageOnly && options?.encoding !== "base64")
		)
			throw new HttpError(400, "Transaction RPC requires base64 encoding");
		validateV1RpcPayload(params[0], messageOnly);
	}
	if (rpc.method === "requestAirdrop") {
		const params = rpc.params as unknown[] | undefined;
		if (
			!params ||
			typeof params[0] !== "string" ||
			!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(params[0]) ||
			!Number.isSafeInteger(params[1]) ||
			(params[1] as number) <= 0 ||
			(params[1] as number) > 10_000_000_000
		)
			throw new HttpError(400, "Airdrops require a public address and at most 10 SOL");
	}
}

export type PublicConfig = {
	programAddress: string;
	genesisHash: string;
	rpcPath: typeof RPC_PATH;
	sponsorshipPath?: typeof SPONSORSHIP_PATH;
};

export function createGateway(options: {
	rpcUrl: string;
	kora?: { url: string; apiKey: string; policy: SponsorPolicy } | undefined;
	/** The stable service credential selects the trusted lane on both networks. */
	sponsorshipApiKey?: string | undefined;
	trustedKora?: Partial<Record<SponsorNetwork, SponsorBackend>>;
	ready: () => Promise<PublicConfig>;
	requestTimeoutMs?: number;
	fetch?: (input: string, init: RequestInit) => Promise<Response>;
}) {
	let active = 0;
	return async (request: Request): Promise<Response> => {
		const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
		const json = (value: unknown, status = 200) => Response.json(value, { status, headers });
		if (active >= 32) return json({ error: "Runtime is busy" }, 503);
		active++;
		const signal = AbortSignal.any([
			request.signal,
			AbortSignal.timeout(options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS),
		]);
		const ready = () =>
			new Promise<PublicConfig>((resolve, reject) => {
				const abort = () => reject(signal.reason);
				if (signal.aborted) {
					reject(signal.reason);
					return;
				}
				signal.addEventListener("abort", abort, { once: true });
				options
					.ready()
					.then(resolve, reject)
					.finally(() => signal.removeEventListener("abort", abort));
			});
		try {
			const url = new URL(request.url);
			if (url.search) throw new HttpError(404, "Unknown route");
			if (request.method === "GET" && ["/config", "/health", "/healthz"].includes(url.pathname)) {
				const config = await ready();
				return json(url.pathname === "/config" ? config : { status: "ok" });
			}
			const isKora = url.pathname === "/sponsorship";
			if (url.pathname !== "/rpc" && !isKora) throw new HttpError(404, "Unknown route");
			if (request.method !== "POST") throw new HttpError(405, "Use POST for RPC");
			let network: SponsorNetwork = "localnet";
			let backend: (typeof options.kora & Partial<SponsorBackend>) | undefined;
			if (isKora) {
				const selected = request.headers.get("x-vegakey-network");
				if (selected !== "localnet" && selected !== "devnet")
					throw new HttpError(400, "An explicit sponsorship network is required");
				network = selected;
				const suppliedKey = request.headers.get("x-api-key");
				if (suppliedKey !== null) {
					const expected = Buffer.from(options.sponsorshipApiKey ?? "");
					const supplied = Buffer.from(suppliedKey);
					if (
						!expected.length ||
						expected.length !== supplied.length ||
						!timingSafeEqual(expected, supplied)
					)
						throw new HttpError(401, "Invalid sponsorship credentials");
					backend = options.trustedKora?.[network];
				} else {
					if (network === "devnet")
						throw new HttpError(401, "Sponsorship authentication is required");
					backend = options.kora;
				}
				if (!backend) throw new HttpError(503, "Selected sponsor is unavailable");
			}
			if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? ""))
				throw new HttpError(415, "Use application/json");
			const length = Number(request.headers.get("content-length") ?? 0);
			if (!Number.isFinite(length) || length < 0 || length > MAX_BODY_BYTES)
				throw new HttpError(413, "Body too large");
			const body = await boundedBody(request.body, MAX_BODY_BYTES, signal);
			let value: unknown;
			try {
				value = JSON.parse(new TextDecoder().decode(body));
			} catch {
				throw new HttpError(400, "Invalid JSON");
			}
			if (isKora) {
				if (!value || typeof value !== "object" || Array.isArray(value))
					throw new HttpError(400, "Expected one JSON-RPC request");
				const call = value as Record<string, unknown>;
				if (
					call.jsonrpc !== "2.0" ||
					(typeof call.id !== "string" && typeof call.id !== "number") ||
					typeof call.method !== "string"
				)
					throw new HttpError(400, "Invalid JSON-RPC request");
				if (!KORA_METHODS.has(call.method))
					throw new HttpError(403, "Sponsorship method is unavailable");
				if (call.method === "signTransaction") {
					const params = call.params as Record<string, unknown> | undefined;
					if (
						!params ||
						typeof params !== "object" ||
						Array.isArray(params) ||
						Object.keys(params).some(
							(key) => !["transaction", "signer_key", "sig_verify"].includes(key),
						)
					)
						throw new HttpError(400, "Invalid signing request");
					if (
						params.signer_key !== undefined &&
						params.signer_key !== backend!.policy.signerAddress
					)
						throw new HttpError(403, "Signer is unavailable");
					try {
						validateSponsoredTransaction(params.transaction, backend!.policy);
					} catch {
						throw new HttpError(403, "Transaction violates development sponsorship policy");
					}
					call.params = {
						transaction: params.transaction,
						signer_key: backend!.policy.signerAddress,
						sig_verify: false,
					};
				} else if (
					call.params !== undefined &&
					(!call.params || typeof call.params !== "object" || Object.keys(call.params).length)
				)
					throw new HttpError(400, "This method takes no parameters");
			} else validateRpc(value);
			if (isKora) {
				// Localnet's route owns its retained deployment context. Devnet readiness
				// never depends on or falls back to the local validator.
				const local = network === "localnet" ? await ready() : undefined;
				const rpcUrl = backend!.rpcUrl ?? options.rpcUrl;
				const expectedGenesis = backend!.genesisHash ?? local?.genesisHash;
				if (
					!expectedGenesis ||
					(network === "devnet") !== (expectedGenesis === DEVNET_GENESIS_HASH) ||
					[
						"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
						"4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
					].includes(expectedGenesis)
				)
					throw new HttpError(503, "Invalid selected sponsor deployment");
				const readRpc = async (method: string, params: unknown[] = []) => {
					const response = await (options.fetch ?? fetch)(rpcUrl, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
						signal,
						redirect: "error",
					});
					if (!response.ok) throw new HttpError(503, "Selected sponsor RPC is unavailable");
					const bytes = await boundedBody(response.body, MAX_RESPONSE_BYTES, signal);
					const result = JSON.parse(new TextDecoder().decode(bytes));
					if (
						!result ||
						result.jsonrpc !== "2.0" ||
						result.id !== 1 ||
						result.error ||
						!Object.hasOwn(result, "result")
					)
						throw new HttpError(503, "Selected sponsor RPC is unavailable");
					return result.result;
				};
				if ((await readRpc("getGenesisHash")) !== expectedGenesis)
					throw new HttpError(503, "Selected sponsor deployment changed");
				const call = value as { method: string; params?: { transaction: string } };
				if (call.method === "signTransaction") {
					const blockhash = sponsoredTransactionBlockhash(call.params!.transaction);
					const result = await readRpc("isBlockhashValid", [
						blockhash,
						{ commitment: "confirmed" },
					]);
					if (result?.value !== true)
						throw new HttpError(
							403,
							"Transaction blockhash does not belong to the selected ledger",
						);
				}
			} else await ready();
			const envelope = value as {
				jsonrpc: string;
				id: string | number;
				method: string;
				params?: unknown[];
			};
			const response = await (options.fetch ?? fetch)(isKora ? backend!.url : options.rpcUrl, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					...(isKora ? { "x-api-key": backend!.apiKey } : {}),
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: envelope.id,
					method: envelope.method,
					params: envelope.params,
				}),
				signal,
				redirect: "error",
			});
			if (!response.ok) throw new HttpError(502, "RPC unavailable");
			const result = await boundedBody(response.body, MAX_RESPONSE_BYTES, signal);
			return new Response(result, { headers: { ...headers, "content-type": "application/json" } });
		} catch (error) {
			if (error instanceof HttpError) return json({ error: error.message }, error.status);
			return json(
				{ error: signal.aborted ? "Request timed out" : "Localnet is unavailable" },
				signal.aborted ? 504 : 503,
			);
		} finally {
			active--;
		}
	};
}
