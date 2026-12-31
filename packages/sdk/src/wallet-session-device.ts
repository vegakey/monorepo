import type { AgentWalletBinding, AgentWalletRequest } from "./agent-wallet";
import { validatePasskeyWalletEndpoint } from "./passkey-wallet/endpoint";

export interface WalletSessionDeviceChallenge {
	challengeId: string;
	deviceCode: string;
	userCode: string;
	verificationUri: string;
	verificationUriComplete: string;
	expiresAt: number;
	interval: number;
}
export type WalletSessionDevicePoll =
	| { status: "pending"; expiresAt: number; interval: number }
	| {
			status: "confirmed";
			deliveryId: string;
			result: AgentWalletBinding & {
				wallet: AgentWalletBinding["wallet"] & { accountId: string };
			};
	  };
export interface WalletSessionDeviceTransport {
	start(input: {
		request: AgentWalletRequest;
		policyBase64?: string;
		signal: AbortSignal;
	}): Promise<WalletSessionDeviceChallenge>;
	poll(
		challenge: WalletSessionDeviceChallenge,
		signal: AbortSignal,
	): Promise<WalletSessionDevicePoll>;
	cancel?(challenge: WalletSessionDeviceChallenge, signal: AbortSignal): Promise<void>;
	acknowledge(
		challenge: WalletSessionDeviceChallenge,
		deliveryId: string,
		signal: AbortSignal,
	): Promise<void>;
}

export class WalletSessionDeviceError extends Error {
	constructor(
		readonly code: string,
		readonly retryAfter?: number,
		readonly stage?: "awaiting" | "committed" | "terminal",
	) {
		super(code);
		this.name = "WalletSessionDeviceError";
	}
}
/** Bounds local waiting even when an injected transport ignores AbortSignal. */
export function waitForWalletSessionDevice<T>(
	run: (signal: AbortSignal) => Promise<T>,
	signal: AbortSignal,
	timeoutMs = 15_000,
): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const owner = new AbortController();
		const finish = (callback: () => void) => {
			clearTimeout(timer);
			signal.removeEventListener("abort", abort);
			callback();
		};
		const abort = () => {
			owner.abort(signal.reason);
			finish(() => reject(signal.reason));
		};
		const timer = setTimeout(
			() => {
				const error = new WalletSessionDeviceError("device_outcome_unknown");
				owner.abort(error);
				finish(() => reject(error));
			},
			Math.max(1, timeoutMs),
		);
		signal.addEventListener("abort", abort, { once: true });
		if (signal.aborted) {
			abort();
			return;
		}
		Promise.resolve()
			.then(() => {
				owner.signal.throwIfAborted();
				return run(owner.signal);
			})
			.then(
				(value) => finish(() => resolve(value)),
				(error) => finish(() => reject(error)),
			);
	});
}
async function readResponse(
	response: Response,
	signal: AbortSignal,
): Promise<Record<string, unknown>> {
	const limit = 64 * 1024;
	const length = response.headers.get("Content-Length");
	if (length && Number(length) > limit) {
		void response.body?.cancel().catch(() => {});
		throw new WalletSessionDeviceError("invalid_device_response");
	}
	if (!response.body) throw new WalletSessionDeviceError("invalid_device_response");
	const reader = response.body.getReader();
	const abort = () => {
		void reader.cancel(signal.reason).catch(() => {});
	};
	signal.addEventListener("abort", abort, { once: true });
	if (signal.aborted) abort();
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		while (true) {
			const part = await reader.read();
			if (part.done) break;
			size += part.value.byteLength;
			if (size > limit) throw new WalletSessionDeviceError("invalid_device_response");
			chunks.push(part.value);
		}
		const bytes = new Uint8Array(size);
		let offset = 0;
		for (const chunk of chunks) {
			bytes.set(chunk, offset);
			offset += chunk.byteLength;
		}
		try {
			return object(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
		} catch {
			throw new WalletSessionDeviceError("invalid_device_response");
		}
	} finally {
		signal.removeEventListener("abort", abort);
		void reader.cancel().catch(() => {});
		reader.releaseLock();
	}
}
function object(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new WalletSessionDeviceError("invalid_device_response");
	return value as Record<string, unknown>;
}
function proof(challenge: WalletSessionDeviceChallenge) {
	return { challengeId: challenge.challengeId, deviceCode: challenge.deviceCode };
}
export function validateWalletSessionDeviceChallenge(
	value: unknown,
	accountOrigin: string,
): WalletSessionDeviceChallenge {
	const data = object(value);
	if (
		typeof data.challengeId !== "string" ||
		!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
			data.challengeId,
		) ||
		typeof data.deviceCode !== "string" ||
		!/^[A-Za-z0-9_-]{43}$/.test(data.deviceCode) ||
		typeof data.userCode !== "string" ||
		!/^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}$/.test(
			data.userCode,
		) ||
		!Number.isSafeInteger(data.expiresAt) ||
		Number(data.expiresAt) <= 0 ||
		!Number.isSafeInteger(data.interval) ||
		Number(data.interval) < 1 ||
		Number(data.interval) > 60 ||
		data.verificationUri !== `${accountOrigin}/agents` ||
		data.verificationUriComplete !== `${accountOrigin}/agents#device=${data.userCode}`
	)
		throw new WalletSessionDeviceError("invalid_device_response");
	return {
		challengeId: data.challengeId,
		deviceCode: data.deviceCode,
		userCode: data.userCode,
		verificationUri: String(data.verificationUri),
		verificationUriComplete: String(data.verificationUriComplete),
		expiresAt: Number(data.expiresAt),
		interval: Number(data.interval),
	};
}

/** Public proof-bound delivery. Cookies and hosted approval sessions are never sent. */
export function createWalletSessionDeviceTransport(options: {
	accountOrigin: string;
	fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}): WalletSessionDeviceTransport {
	validatePasskeyWalletEndpoint(options.accountOrigin);
	if (new URL(options.accountOrigin).origin !== options.accountOrigin)
		throw new WalletSessionDeviceError("invalid_device_configuration");
	async function request(path: string, body: unknown, signal: AbortSignal) {
		return waitForWalletSessionDevice(async (boundedSignal) => {
			const response = await (options.fetch ?? fetch)(
				`${options.accountOrigin}/api/v1/account/wallet/device/${path}`,
				{
					method: "POST",
					credentials: "omit",
					redirect: "error",
					cache: "no-store",
					referrerPolicy: "no-referrer",
					headers: { "Content-Type": "application/json", Accept: "application/json" },
					body: JSON.stringify(body),
					signal: boundedSignal,
				},
			);
			const data = await readResponse(response, boundedSignal);
			if (!response.ok) {
				const code =
					data.error && typeof data.error === "object"
						? (data.error as Record<string, unknown>).code
						: undefined;
				const known = [
					"invalid_device_request",
					"invalid_device_code",
					"device_expired",
					"device_canceled",
					"device_consumed",
					"device_denied",
					"device_delivery_mismatch",
					"device_request_conflict",
					"device_approval_committed",
					"wallet_fresh_approval_required",
					"device_slow_down",
					"wallet_unavailable",
				];
				const retry = Number(response.headers.get("Retry-After"));
				throw new WalletSessionDeviceError(
					typeof code === "string" && known.includes(code) ? code : "device_outcome_unknown",
					response.status === 429 && Number.isFinite(retry)
						? Math.max(1, Math.min(60, retry))
						: undefined,
					data.error &&
						typeof data.error === "object" &&
						["awaiting", "committed", "terminal"].includes(
							String((data.error as Record<string, unknown>).stage),
						)
						? (data.error as { stage: "awaiting" | "committed" | "terminal" }).stage
						: undefined,
				);
			}
			return data;
		}, signal);
	}
	return {
		async start(input) {
			const data = await request(
				"start",
				{
					request: {
						...input.request,
						...(input.policyBase64 ? { policyBase64: input.policyBase64 } : {}),
					},
				},
				input.signal,
			);
			return validateWalletSessionDeviceChallenge(data, options.accountOrigin);
		},
		async poll(challenge, signal) {
			const data = await request("poll", proof(challenge), signal);
			if (
				data.status === "pending" &&
				Number.isSafeInteger(data.expiresAt) &&
				Number.isSafeInteger(data.interval) &&
				Number(data.interval) >= 1 &&
				Number(data.interval) <= 60
			)
				return data as unknown as WalletSessionDevicePoll;
			if (
				data.status === "confirmed" &&
				typeof data.deliveryId === "string" &&
				data.deliveryId &&
				data.deliveryId.length <= 256
			) {
				object(data.result);
				return data as unknown as WalletSessionDevicePoll;
			}
			throw new WalletSessionDeviceError("invalid_device_response");
		},
		async cancel(challenge, signal) {
			const data = await request("cancel", proof(challenge), signal);
			if (data.status !== "canceled") throw new WalletSessionDeviceError("invalid_device_response");
		},
		async acknowledge(challenge, deliveryId, signal) {
			const data = await request("ack", { ...proof(challenge), deliveryId }, signal);
			if (data.status !== "acknowledged")
				throw new WalletSessionDeviceError("invalid_device_response");
		},
	};
}
