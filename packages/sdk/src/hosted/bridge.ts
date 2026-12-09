import { safeHostedError, VegakeyHostedError } from "./errors";
import type { VegakeyHostedTransportOptions } from "./transport";
function record(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}
export function createHostedBridge(options: VegakeyHostedTransportOptions) {
	const candidate = options.window ?? (typeof window === "undefined" ? undefined : window);
	if (!candidate) throw new VegakeyHostedError("INVALID_CONFIGURATION");
	const browser: Window = candidate;
	const fetcher = options.fetch ?? globalThis.fetch;
	const origin = browser.location.origin;
	const backend = new URL(options.backendUrl, origin);
	const host = new URL(options.accountOrigin);
	const returnUri = new URL(options.returnUri ?? browser.location.href);
	if (
		!options.appId ||
		backend.origin !== origin ||
		backend.username ||
		backend.password ||
		backend.search ||
		backend.hash ||
		host.origin !== options.accountOrigin ||
		host.protocol !== "https:" ||
		returnUri.origin !== origin ||
		returnUri.username ||
		returnUri.password
	) {
		throw new VegakeyHostedError("INVALID_CONFIGURATION");
	}
	const base = backend.href.replace(/\/$/, "");
	async function http<T>(
		path: string,
		method = "GET",
		body?: unknown,
		signal?: AbortSignal,
	): Promise<T> {
		let response: Response;
		try {
			response = await fetcher(`${base}${path}`, {
				method,
				credentials: "same-origin",
				redirect: "error",
				headers: { "Content-Type": "application/json", "X-Vegakey-Requested-With": "vegakey-sdk" },
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
				...(signal ? { signal } : {}),
			});
		} catch (error) {
			throw safeHostedError(error);
		}
		if (!response.ok) {
			// Never reflect backend text, which can contain proofs or application secrets.
			const data: unknown = await response.json().catch(() => null);
			const allowed = [
				"USER_DENIED",
				"USER_CANCELED",
				"PASSKEY_UNAVAILABLE",
				"REQUEST_EXPIRED",
				"SESSION_EXPIRED",
				"ORIGIN_MISMATCH",
				"INVALID_PROOF",
				"POLICY_DENIED",
				"UNSUPPORTED_CAPABILITY",
			] as const;
			const code = record(data) ? data.code : undefined;
			throw new VegakeyHostedError(allowed.find((item) => item === code) ?? "OUTCOME_UNKNOWN");
		}
		if (response.status === 204) return undefined as T;
		try {
			return (await response.json()) as T;
		} catch {
			throw new VegakeyHostedError("INVALID_RESPONSE");
		}
	}
	return { browser, host, returnUri, http };
}
