import { createHostedBridge } from "./bridge";
import { safeHostedError, VegakeyHostedError } from "./errors";
import type {
	VegakeyHostedExchange,
	VegakeyHostedInteraction,
	VegakeyHostedOptions,
	VegakeyHostedTransport,
} from "./types";

export interface VegakeyHostedTransportOptions extends Omit<VegakeyHostedOptions, "transport"> {
	window?: Window;
	fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}
type Flow = { flowId: string; operationId: string; state: string; url: string };
function record(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}
function nonempty(value: unknown): value is string {
	return typeof value === "string" && value.length > 0;
}
/** Uses only the first-party application bridge. No bearer credentials enter this client. */
export function createHostedSessionTransport(
	options: VegakeyHostedTransportOptions,
): Omit<VegakeyHostedTransport, "listGrants"> {
	if (
		!["popup", "redirect"].includes(options.presentation) ||
		(options.timeoutMs !== undefined &&
			(!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0))
	)
		throw new VegakeyHostedError("INVALID_CONFIGURATION");
	const { browser, host, returnUri, http } = createHostedBridge(options);
	let active: { id: string; owner: symbol } | undefined;
	function validateFlow(value: unknown, operationId: string): Flow {
		if (
			!record(value) ||
			!nonempty(value.flowId) ||
			!nonempty(value.operationId) ||
			!nonempty(value.state) ||
			!nonempty(value.url) ||
			value.operationId !== operationId
		)
			throw new VegakeyHostedError("INVALID_RESPONSE", operationId);
		let url: URL;
		try {
			url = new URL(value.url);
		} catch {
			throw new VegakeyHostedError("INVALID_RESPONSE", operationId);
		}
		if (url.origin !== host.origin || url.username || url.password)
			throw new VegakeyHostedError("ORIGIN_MISMATCH", operationId);
		return value as Flow;
	}
	async function exchange(flowId: string, code: string, state: string, signal?: AbortSignal) {
		try {
			return await http<VegakeyHostedExchange>(
				`/flows/${encodeURIComponent(flowId)}/exchange`,
				"POST",
				{ code, state },
				signal,
			);
		} catch (error) {
			if (
				signal?.aborted ||
				(error instanceof VegakeyHostedError &&
					!["OUTCOME_UNKNOWN", "INVALID_PROOF"].includes(error.code))
			)
				throw error;
			// A lost response or callback reload may follow commit. Recover the saved
			// result with the same state, without making code redemption idempotent.
			return http<VegakeyHostedExchange>(
				`/flows/${encodeURIComponent(flowId)}?state=${encodeURIComponent(state)}`,
				"GET",
				undefined,
				signal,
			);
		}
	}
	function interactive(input: VegakeyHostedInteraction) {
		if (active) return Promise.reject(new VegakeyHostedError("OPERATION_IN_PROGRESS", active.id));
		if (input.signal.aborted)
			return Promise.reject(new VegakeyHostedError("USER_CANCELED", input.id));
		// This call occurs before any await, while the user activation is still live.
		let popup: Window | null = null;
		try {
			if (options.presentation === "popup") {
				popup = browser.open("about:blank", "_blank", "popup,width=480,height=720");
				if (!popup || popup.closed) throw new Error("Popup unavailable");
			}
		} catch {
			return Promise.reject(new VegakeyHostedError("POPUP_BLOCKED", input.id));
		}
		const owner = Symbol();
		active = { id: input.id, owner };
		return new Promise<VegakeyHostedExchange | { status: "redirecting"; operationId: string }>(
			(resolve, reject) => {
				let settled = false;
				let flow: Flow | undefined;
				let exchanging = false;
				let canceled = false;
				let cancelSent = false;
				const controller = new AbortController();
				const finish = (
					error?: unknown,
					value?: VegakeyHostedExchange | { status: "redirecting"; operationId: string },
				) => {
					if (settled) return;
					settled = true;
					if (active?.owner === owner) active = undefined;
					controller.abort();
					browser.removeEventListener("message", receive);
					input.signal.removeEventListener("abort", abort);
					clearInterval(poll);
					clearTimeout(timer);
					try {
						if (popup && !popup.closed) popup.close();
					} catch {
						// A detached window must not prevent local cleanup and settlement.
					}
					if (error) reject(safeHostedError(error, input.id));
					else resolve(value!);
				};
				const cancelFlow = () => {
					if (flow && !cancelSent) {
						cancelSent = true;
						void http(`/flows/${encodeURIComponent(flow.flowId)}/cancel`, "POST", {}).catch(
							() => undefined,
						);
					}
				};
				const cancel = (code: "USER_CANCELED" | "OUTCOME_UNKNOWN") => {
					if (settled) return;
					canceled = true;
					cancelFlow();
					finish(new VegakeyHostedError(code, input.id));
				};
				const abort = () => cancel("USER_CANCELED");
				const receive = (event: MessageEvent) => {
					if (
						settled ||
						!popup ||
						!flow ||
						exchanging ||
						event.origin !== host.origin ||
						event.source !== popup ||
						!record(event.data)
					)
						return;
					const data = event.data;
					if (
						data.type !== "vegakey:accounts:result" ||
						data.flowId !== flow.flowId ||
						data.state !== flow.state ||
						!nonempty(data.code)
					)
						return;
					exchanging = true;
					void exchange(flow.flowId, data.code, data.state, controller.signal).then((result) => {
						if (
							!record(result) ||
							(result.receipt !== undefined &&
								(!record(result.receipt) ||
									result.receipt.requestId !== input.requestId ||
									result.receipt.audience !== options.appId)) ||
							(result.grant !== undefined &&
								(!record(result.grant) ||
									result.grant.audience !== options.appId ||
									(input.kind === "createGrant" && result.grant.requestId !== input.requestId) ||
									(input.kind === "revokeGrant" && result.grant.id !== input.grantId)))
						) {
							finish(new VegakeyHostedError("INVALID_RESPONSE", input.id));
							return;
						}
						finish(undefined, result);
					}, finish);
				};
				browser.addEventListener("message", receive);
				input.signal.addEventListener("abort", abort, { once: true });
				const poll = setInterval(() => {
					if (popup?.closed && !exchanging) cancel("USER_CANCELED");
				}, 200);
				const timer = setTimeout(() => cancel("OUTCOME_UNKNOWN"), options.timeoutMs ?? 120_000);
				if (input.signal.aborted) {
					abort();
					return;
				}
				const body = {
					appId: options.appId,
					presentation: options.presentation,
					kind: input.kind,
					operationId: input.id,
					returnUri: returnUri.href,
					...(input.requestId ? { requestId: input.requestId } : {}),
					...(input.grantId ? { grantId: input.grantId } : {}),
				};
				const path =
					input.kind === "revokeGrant"
						? `/grants/${encodeURIComponent(input.grantId!)}/revoke`
						: "/flows";
				void http<unknown>(path, "POST", body, controller.signal)
					.then((value) => {
						flow = validateFlow(value, input.id);
						// Fetch adapters can return a committed flow after local cancellation.
						// Cancel that exact flow rather than navigating or creating another one.
						if (settled) {
							if (canceled) cancelFlow();
							return;
						}
						if (input.signal.aborted || popup?.closed) {
							cancel("USER_CANCELED");
							return;
						}
						if (popup) popup.location.href = flow.url;
						else {
							// The caller receives a discriminated result before navigation starts.
							finish(undefined, { status: "redirecting", operationId: flow.operationId });
							browser.setTimeout(() => browser.location.assign(flow!.url), 0);
						}
					})
					.catch((error) => {
						cancelFlow();
						finish(error);
					});
			},
		);
	}
	return {
		interactive,
		async restore(signal) {
			const callback = new URL(browser.location.href);
			const code = callback.searchParams.get("code");
			const state = callback.searchParams.get("state");
			const flowId = callback.searchParams.get("flowId");
			if (code || state || flowId) {
				if (!code || !state || !flowId) throw new VegakeyHostedError("INVALID_RESPONSE");
				await exchange(flowId, code, state, signal);
				for (const key of ["code", "state", "flowId"]) callback.searchParams.delete(key);
				browser.history.replaceState(browser.history.state, "", callback.href);
			}
			return http("/session", "GET", undefined, signal);
		},
		async signOut() {
			await http("/sign-out", "POST", {});
		},
		getCapabilities: () => http("/capabilities"),
		getRequest: (id) => http(`/requests/${encodeURIComponent(id)}`),
	};
}

/** Full transport adds grant listing only when selected by an integration. */
export function createHostedTransport(
	options: VegakeyHostedTransportOptions,
): VegakeyHostedTransport {
	const transport = createHostedSessionTransport(options);
	const { http } = createHostedBridge(options);
	return { ...transport, listGrants: () => http("/grants") };
}
