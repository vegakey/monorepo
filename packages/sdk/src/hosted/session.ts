import { createHostedSessionTransport } from "./transport";
import { safeHostedError, VegakeyHostedError } from "./errors";
import { immutable } from "./immutable";
import type {
	VegakeyApprovalSession,
	VegakeyHostedActions,
	VegakeyHostedOperation,
	VegakeyHostedOptions,
	VegakeyHostedResult,
	VegakeyHostedState,
} from "./types";

/** Shared hosted lifecycle without message, approval or grant action modules. */
export function createVegakeyHostedSession(options: VegakeyHostedOptions) {
	if (
		!options.appId ||
		!options.accountOrigin ||
		!options.backendUrl ||
		!["popup", "redirect"].includes(options.presentation) ||
		(options.timeoutMs !== undefined &&
			(!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0))
	)
		throw new VegakeyHostedError("INVALID_CONFIGURATION");
	const transport = options.transport ?? createHostedSessionTransport(options);
	let state: VegakeyHostedState = Object.freeze({ session: null, operation: null, closed: false });
	let generation = 0;
	let pending: AbortController | undefined;
	let restoring: Promise<Readonly<VegakeyApprovalSession> | null> | undefined;
	let expiryTimer: ReturnType<typeof setTimeout> | undefined;
	const listeners = new Set<(state: VegakeyHostedState) => void>();
	const publish = (patch: Partial<VegakeyHostedState>) => {
		const next = { ...state, ...patch };
		if (!next.isRestoring) delete next.isRestoring;
		state = immutable(next);
		if ("session" in patch || patch.closed) {
			clearTimeout(expiryTimer);
			expiryTimer = undefined;
			if (state.session && !state.closed) scheduleExpiry();
		}
		for (const listener of listeners) {
			try {
				listener(state);
			} catch {
				/* Observers do not own the operation. */
			}
		}
	};
	const scheduleExpiry = () => {
		if (!state.session || state.closed) return;
		expiryTimer = setTimeout(
			() => {
				expiryTimer = undefined;
				if (!state.session || state.closed) return;
				if (state.session.expiresAt > Date.now()) {
					scheduleExpiry();
					return;
				}
				invalidate();
			},
			Math.min(Math.max(0, state.session.expiresAt - Date.now()), 2_147_483_647),
		);
	};
	const invalidate = (closed = false) => {
		++generation;
		const controller = pending;
		pending = undefined;
		restoring = undefined;
		publish({ session: null, operation: null, isRestoring: false, ...(closed ? { closed } : {}) });
		controller?.abort();
	};
	const open = () => {
		if (state.closed) throw new VegakeyHostedError("CLIENT_CLOSED");
	};
	const read = async <T>(action: () => Promise<T>): Promise<T> => {
		open();
		try {
			return immutable(await action());
		} catch (error) {
			throw safeHostedError(error);
		}
	};
	const sessionView = (session: VegakeyApprovalSession | null): VegakeyApprovalSession | null => {
		if (!session) return null;
		if (
			!session.id ||
			!session.subject ||
			session.audience !== options.appId ||
			!Number.isSafeInteger(session.expiresAt) ||
			!Number.isSafeInteger(session.createdAt)
		)
			throw new VegakeyHostedError("INVALID_RESPONSE");
		if (session.expiresAt <= Date.now()) return null;
		// Explicit projection prevents accidentally exposing server bearer fields.
		return {
			id: session.id,
			subject: session.subject,
			audience: session.audience,
			expiresAt: session.expiresAt,
			createdAt: session.createdAt,
		};
	};
	const actions: VegakeyHostedActions = {
		async perform(kind, input = {}) {
			open();
			if (pending) throw new VegakeyHostedError("OPERATION_IN_PROGRESS", state.operation?.id);
			if (input.signal?.aborted) throw new VegakeyHostedError("USER_CANCELED");
			if (
				(["signMessage", "approveAction", "createGrant"].includes(kind) && !input.requestId) ||
				(kind === "revokeGrant" && !input.grantId)
			)
				throw new VegakeyHostedError("INVALID_CONFIGURATION");
			const operation: VegakeyHostedOperation = {
				id: globalThis.crypto.randomUUID(),
				kind,
				...(input.requestId ? { requestId: input.requestId } : {}),
				...(input.grantId ? { grantId: input.grantId } : {}),
			};
			const controller = new AbortController();
			pending = controller;
			const epoch = ++generation;
			publish({ operation });
			const abort = () => controller.abort();
			input.signal?.addEventListener("abort", abort, { once: true });
			let timer: ReturnType<typeof setTimeout> | undefined;
			let cancelListener: (() => void) | undefined;
			const canceled = new Promise<never>((_, reject) => {
				cancelListener = () => reject(new VegakeyHostedError("USER_CANCELED", operation.id));
				controller.signal.addEventListener("abort", cancelListener, { once: true });
				timer = setTimeout(() => {
					reject(new VegakeyHostedError("OUTCOME_UNKNOWN", operation.id));
					controller.abort();
				}, options.timeoutMs ?? 120_000);
			});
			try {
				const result = await Promise.race([
					transport.interactive({ ...operation, signal: controller.signal }),
					canceled,
				]);
				if (epoch !== generation || state.closed || controller.signal.aborted)
					throw new VegakeyHostedError("USER_CANCELED", operation.id);
				if ("status" in result) return immutable(result);
				if (result.error) {
					const codes = [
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
					throw new VegakeyHostedError(
						codes.find((code) => code === result.error?.code) ?? "OUTCOME_UNKNOWN",
						operation.id,
					);
				}
				if (result.session !== undefined) {
					const session = sessionView(result.session);
					if (!session && result.session)
						throw new VegakeyHostedError("SESSION_EXPIRED", operation.id);
					publish({ session });
				}
				if (
					result.receipt &&
					(result.receipt.requestId !== input.requestId ||
						result.receipt.audience !== options.appId)
				)
					throw new VegakeyHostedError("INVALID_RESPONSE", operation.id);
				return immutable({
					...result,
					...(result.session !== undefined ? { session: sessionView(result.session) } : {}),
				});
			} catch (error) {
				throw safeHostedError(error, operation.id);
			} finally {
				clearTimeout(timer);
				input.signal?.removeEventListener("abort", abort);
				if (cancelListener) controller.signal.removeEventListener("abort", cancelListener);
				if (pending === controller) {
					pending = undefined;
					publish({ operation: null });
				}
			}
		},
	};
	const authenticate = async (
		kind: "signIn" | "createAccount",
		input?: { signal?: AbortSignal },
	): Promise<VegakeyHostedResult<VegakeyApprovalSession>> => {
		const result = await actions.perform(kind, input);
		if ("status" in result) return result;
		if (!result.session) throw new VegakeyHostedError("INVALID_RESPONSE");
		return immutable(sessionView(result.session)!);
	};
	return {
		perform: actions.perform,
		signIn: (input?: { signal?: AbortSignal }) => authenticate("signIn", input),
		createAccount: (input?: { signal?: AbortSignal }) => authenticate("createAccount", input),
		requests: {
			get: ({ requestId }: { requestId: string }) => read(() => transport.getRequest(requestId)),
		},
		getCapabilities: () => read(() => transport.getCapabilities()),
		restore(): Promise<Readonly<VegakeyApprovalSession> | null> {
			try {
				open();
				if (restoring) return restoring;
				if (pending) throw new VegakeyHostedError("OPERATION_IN_PROGRESS", state.operation?.id);
			} catch (error) {
				return Promise.reject(safeHostedError(error));
			}
			const controller = new AbortController();
			pending = controller;
			const epoch = ++generation;
			const assertCurrent = () => {
				if (epoch !== generation || state.closed || controller.signal.aborted)
					throw new VegakeyHostedError("USER_CANCELED");
			};
			let cancelListener: (() => void) | undefined;
			let timer: ReturnType<typeof setTimeout> | undefined;
			let timedOut = false;
			// Install the owner before notifying observers or invoking the transport.
			const promise = Promise.resolve()
				.then(async () => {
					assertCurrent();
					const canceled = new Promise<never>((_, reject) => {
						cancelListener = () => reject(new VegakeyHostedError("USER_CANCELED"));
						controller.signal.addEventListener("abort", cancelListener, { once: true });
						timer = setTimeout(() => {
							timedOut = true;
							reject(new VegakeyHostedError("OUTCOME_UNKNOWN"));
							controller.abort();
						}, options.timeoutMs ?? 120_000);
					});
					const result = await Promise.race([
						Promise.resolve().then(() => {
							assertCurrent();
							return transport.restore(controller.signal);
						}),
						canceled,
					]);
					assertCurrent();
					const session = sessionView(result);
					publish({ session });
					assertCurrent();
					return immutable(session);
				})
				.catch((error) => {
					if (epoch !== generation || state.closed || (controller.signal.aborted && !timedOut))
						throw new VegakeyHostedError("USER_CANCELED");
					const safe = safeHostedError(error);
					if (safe.code === "SESSION_EXPIRED") publish({ session: null });
					throw safe;
				})
				.finally(() => {
					clearTimeout(timer);
					if (cancelListener) controller.signal.removeEventListener("abort", cancelListener);
					if (pending === controller) {
						pending = undefined;
						restoring = undefined;
						publish({ isRestoring: false });
					}
				});
			restoring = promise;
			publish({ isRestoring: true });
			return promise;
		},
		async signOut() {
			open();
			invalidate();
			try {
				await transport.signOut();
			} catch (error) {
				throw safeHostedError(error);
			}
		},
		getState() {
			return state;
		},
		subscribe(listener: (state: VegakeyHostedState) => void) {
			open();
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		close() {
			if (state.closed) return;
			invalidate(true);
			listeners.clear();
		},
	};
}
export type VegakeyHostedSession = ReturnType<typeof createVegakeyHostedSession>;
