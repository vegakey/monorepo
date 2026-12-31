import { setTimeout as delay } from "node:timers/promises";

const READ_METHODS = new Set([
	"getAccountInfo",
	"getBalance",
	"getBlockHeight",
	"getGenesisHash",
	"getLatestBlockhash",
	"getMinimumBalanceForRentExemption",
	"getMultipleAccounts",
	"getProgramAccounts",
	"getSignatureStatuses",
	"getSignaturesForAddress",
	"getSlot",
	"getTransaction",
]);

/** Retry only known read RPCs, within one timeout shared by every attempt. */
export async function fetchAccountWalletRpc(
	url: Parameters<typeof fetch>[0],
	init: Parameters<typeof fetch>[1],
	timeout: number,
): Promise<Response> {
	let readOnly = false;
	if (typeof init?.body === "string") {
		try {
			const request = JSON.parse(init.body);
			readOnly = !Array.isArray(request) && READ_METHODS.has(request?.method);
		} catch {
			// Unknown requests retain a single attempt.
		}
	}
	const signal = AbortSignal.any([
		AbortSignal.timeout(timeout),
		...(init?.signal ? [init.signal] : []),
	]);
	const deadline = Date.now() + timeout;
	for (let attempt = 0; ; attempt++) {
		signal.throwIfAborted();
		const response = await fetch(url, { ...init, signal });
		if (!readOnly || attempt === 2 || ![429, 502, 503, 504].includes(response.status))
			return response;
		const retryAfter = response.headers.get("retry-after");
		const retryMs = retryAfter === null ? NaN : Number(retryAfter) * 1000;
		const backoff = Math.max(250 * (attempt + 1), Number.isFinite(retryMs) ? retryMs : 0);
		if (backoff >= deadline - Date.now()) return response;
		await response.body?.cancel();
		await delay(backoff, undefined, { signal });
	}
}
