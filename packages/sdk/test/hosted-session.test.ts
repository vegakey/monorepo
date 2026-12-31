import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createHostedTransport,
	createVegakeyHostedSession,
	type VegakeyApprovalSession,
	type VegakeyHostedExchange,
	type VegakeyHostedState,
	type VegakeyHostedTransport,
} from "../src/hosted";

const options = {
	appId: "app",
	accountOrigin: "https://account.example",
	backendUrl: "/api/vegakey",
	presentation: "popup" as const,
};
function session(id = "session", expiresAt = Date.now() + 60_000): VegakeyApprovalSession {
	return { id, subject: "person", audience: "app", createdAt: Date.now(), expiresAt };
}
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}
function setup(overrides: Partial<VegakeyHostedTransport> = {}, timeoutMs?: number) {
	const transport: VegakeyHostedTransport = {
		interactive: vi.fn(async () => ({ session: session() })),
		restore: vi.fn(async () => session()),
		signOut: vi.fn(async () => {}),
		getCapabilities: vi.fn(async () => ({
			messages: true,
			grants: true,
			wallet: false,
			actionSchemas: [],
		})),
		getRequest: vi.fn(async () => ({})),
		listGrants: vi.fn(async () => []),
		...overrides,
	};
	return {
		transport,
		client: createVegakeyHostedSession({
			...options,
			transport,
			...(timeoutMs === undefined ? {} : { timeoutMs }),
		}),
	};
}
const tick = async () => {
	for (let i = 0; i < 12; i++) await Promise.resolve();
};
afterEach(() => vi.useRealTimers());

describe("hosted session restoration", () => {
	it("times out a stalled restore, aborts its transport and releases ownership for a successor", async () => {
		vi.useFakeTimers();
		const old = deferred<VegakeyApprovalSession | null>();
		const next = deferred<VegakeyApprovalSession | null>();
		const restore = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
		const { client } = setup({ restore }, 50);
		const first = client.restore();
		const rejected = expect(first).rejects.toMatchObject({ code: "OUTCOME_UNKNOWN" });
		await tick();
		const signal = restore.mock.calls[0]![0] as AbortSignal;
		await vi.advanceTimersByTimeAsync(49);
		expect(signal.aborted).toBe(false);
		expect(client.restore()).toBe(first);
		await vi.advanceTimersByTimeAsync(1);
		await rejected;
		expect(signal.aborted).toBe(true);
		expect(client.getState()).not.toHaveProperty("isRestoring");
		const successor = client.restore();
		await tick();
		old.resolve(session("late"));
		await tick();
		expect(client.restore()).toBe(successor);
		expect(client.getState()).toMatchObject({ session: null, isRestoring: true });
		next.resolve(session("successor"));
		await successor;
		await vi.advanceTimersByTimeAsync(50);
		expect(client.getState().session?.id).toBe("successor");
		expect((restore.mock.calls[1]![0] as AbortSignal).aborted).toBe(false);
		client.close();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("allows an interactive successor after the default restore timeout", async () => {
		vi.useFakeTimers();
		const { client } = setup({ restore: vi.fn(() => new Promise<null>(() => {})) });
		const rejected = expect(client.restore()).rejects.toMatchObject({ code: "OUTCOME_UNKNOWN" });
		await tick();
		await vi.advanceTimersByTimeAsync(120_000);
		await rejected;
		expect(await client.signIn()).toMatchObject({ id: "session" });
		client.close();
		expect(vi.getTimerCount()).toBe(0);
	});
	it("coalesces calls and observer reentry before invoking one abortable transport read", async () => {
		const result = deferred<VegakeyApprovalSession | null>();
		const { client, transport } = setup({ restore: vi.fn(() => result.promise) });
		const states: VegakeyHostedState[] = [];
		let observerRestore: ReturnType<typeof client.restore> | undefined;
		client.subscribe((state) => {
			states.push(state);
			if (state.isRestoring && !observerRestore) observerRestore = client.restore();
		});
		expect(client.getState()).not.toHaveProperty("isRestoring");
		const first = client.restore();
		expect(client.restore()).toBe(first);
		expect(observerRestore).toBe(first);
		expect(client.getState()).toMatchObject({ session: null, operation: null, isRestoring: true });
		await tick();
		expect(transport.restore).toHaveBeenCalledTimes(1);
		expect(transport.restore).toHaveBeenCalledWith(expect.any(AbortSignal));
		const restored = session();
		result.resolve(restored);
		expect(await first).toEqual(restored);
		expect(Object.isFrozen(await first)).toBe(true);
		expect(client.getState()).not.toHaveProperty("isRestoring");
		expect(states.at(-1)?.session).toEqual(restored);
		expect(Object.isFrozen(client.getState())).toBe(true);
		client.close();
	});

	it.each(["signOut", "close"] as const)(
		"cancels restore immediately on %s even when transport ignores abort",
		async (cancel) => {
			const result = deferred<VegakeyApprovalSession | null>();
			const { client, transport } = setup({ restore: vi.fn(() => result.promise) });
			const restoring = client.restore();
			const rejected = expect(restoring).rejects.toMatchObject({ code: "USER_CANCELED" });
			await tick();
			const signal = vi.mocked(transport.restore).mock.calls[0]![0]!;
			await client[cancel]();
			expect(signal.aborted).toBe(true);
			expect(client.getState()).not.toHaveProperty("isRestoring");
			await rejected;
			const final = client.getState();
			result.resolve(session("stale"));
			await tick();
			expect(client.getState()).toBe(final);
			expect(final.session).toBeNull();
			client.close();
		},
	);

	it("does not let canceled restore cleanup clear a successor restore", async () => {
		const old = deferred<VegakeyApprovalSession | null>();
		const next = deferred<VegakeyApprovalSession | null>();
		const restore = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
		const { client } = setup({ restore });
		const first = client.restore();
		const rejected = expect(first).rejects.toMatchObject({ code: "USER_CANCELED" });
		await tick();
		const signedOut = client.signOut();
		const successor = client.restore();
		await signedOut;
		await rejected;
		old.resolve(session("stale"));
		await tick();
		expect(client.getState().isRestoring).toBe(true);
		expect(client.restore()).toBe(successor);
		next.resolve(session("successor"));
		expect((await successor)?.id).toBe("successor");
		expect(client.getState().session?.id).toBe("successor");
		client.close();
	});

	it("interlocks restoration with exact interactive approval in both directions", async () => {
		const restored = deferred<VegakeyApprovalSession | null>();
		const approved = deferred<VegakeyHostedExchange>();
		const { client, transport } = setup({
			restore: vi.fn(() => restored.promise),
			interactive: vi.fn(() => approved.promise),
		});
		const restoring = client.restore();
		const canceled = expect(restoring).rejects.toMatchObject({ code: "USER_CANCELED" });
		await tick();
		await expect(
			client.perform("approveAction", { requestId: "exact-request" }),
		).rejects.toMatchObject({ code: "OPERATION_IN_PROGRESS" });
		expect(transport.interactive).not.toHaveBeenCalled();
		const signedOut = client.signOut();
		const approving = client.perform("approveAction", { requestId: "exact-request" });
		await signedOut;
		await canceled;
		await expect(client.restore()).rejects.toMatchObject({ code: "OPERATION_IN_PROGRESS" });
		restored.resolve(session("stale"));
		await tick();
		expect(client.getState().operation).toMatchObject({
			kind: "approveAction",
			requestId: "exact-request",
		});
		approved.resolve({ session: session("approved") });
		await approving;
		expect(client.getState().session?.id).toBe("approved");
		client.close();
	});

	it("invalidates a background restore when the current session expires", async () => {
		vi.useFakeTimers();
		const result = deferred<VegakeyApprovalSession | null>();
		const restore = vi
			.fn()
			.mockResolvedValueOnce(session("expiring", Date.now() + 100))
			.mockReturnValueOnce(result.promise);
		const { client } = setup({ restore });
		await client.restore();
		const restoring = client.restore();
		const rejected = expect(restoring).rejects.toMatchObject({ code: "USER_CANCELED" });
		await tick();
		await vi.advanceTimersByTimeAsync(100);
		await rejected;
		result.resolve(session("late"));
		await tick();
		expect(client.getState()).toEqual({ session: null, operation: null, closed: false });
		client.close();
	});

	it("keeps a successor restore owned when a canceled interactive operation settles", async () => {
		const approved = deferred<VegakeyHostedExchange>();
		const restored = deferred<VegakeyApprovalSession | null>();
		const { client } = setup({
			interactive: vi.fn(() => approved.promise),
			restore: vi.fn(() => restored.promise),
		});
		const approving = client.perform("approveAction", { requestId: "exact-request" });
		const rejected = expect(approving).rejects.toMatchObject({ code: "USER_CANCELED" });
		const signedOut = client.signOut();
		const successor = client.restore();
		await signedOut;
		await rejected;
		approved.resolve({ session: session("stale") });
		await tick();
		expect(client.getState()).toMatchObject({ session: null, operation: null, isRestoring: true });
		expect(client.restore()).toBe(successor);
		restored.resolve(session("successor"));
		await successor;
		expect(client.getState().session?.id).toBe("successor");
		client.close();
	});

	it("allows retry after failure and skips transport if an observer closes during start", async () => {
		const restore = vi
			.fn()
			.mockRejectedValueOnce(Error("offline"))
			.mockResolvedValueOnce(session());
		const { client } = setup({ restore });
		await expect(client.restore()).rejects.toMatchObject({ code: "OUTCOME_UNKNOWN" });
		expect(client.getState()).not.toHaveProperty("isRestoring");
		await client.restore();
		client.close();
		const second = setup();
		second.client.subscribe((state) => {
			if (state.isRestoring) second.client.close();
		});
		await expect(second.client.restore()).rejects.toMatchObject({ code: "USER_CANCELED" });
		expect(second.transport.restore).not.toHaveBeenCalled();
	});

	it("rejects a result invalidated by a session observer without republishing it", async () => {
		const { client } = setup();
		client.subscribe((state) => {
			if (state.session) void client.signOut();
		});
		await expect(client.restore()).rejects.toMatchObject({ code: "USER_CANCELED" });
		expect(client.getState()).toEqual({ session: null, operation: null, closed: false });
		client.close();
	});

	it("coalesces redirect callback redemption and preserves URL cleanup through the real transport", async () => {
		const exchange = deferred<Response>();
		const restored = session();
		const browser = {
			location: {
				origin: "https://app.example",
				href: "https://app.example/return?keep=yes&flowId=f1&state=nonce&code=secret#section",
			},
			history: { state: { app: true }, replaceState: vi.fn() },
		};
		const fetcher = vi.fn(async (url: string | URL | Request) => {
			if (String(url).endsWith("/exchange")) return exchange.promise;
			if (String(url).endsWith("/session")) return Response.json(restored);
			throw Error("Unexpected request");
		}) as unknown as typeof fetch;
		const transport = createHostedTransport({
			...options,
			presentation: "redirect",
			window: browser as unknown as Window,
			fetch: fetcher,
		});
		const client = createVegakeyHostedSession({ ...options, presentation: "redirect", transport });
		const first = client.restore();
		expect(client.restore()).toBe(first);
		await tick();
		expect(fetcher).toHaveBeenCalledTimes(1);
		exchange.resolve(Response.json({ session: restored }));
		expect(await first).toEqual(restored);
		expect(fetcher).toHaveBeenCalledTimes(2);
		expect(browser.history.replaceState).toHaveBeenCalledWith(
			{ app: true },
			"",
			"https://app.example/return?keep=yes#section",
		);
		expect(client.getState().session).toEqual(restored);
		client.close();
	});
});
