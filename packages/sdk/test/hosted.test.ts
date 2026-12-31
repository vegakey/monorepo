import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createVegakeyAccounts,
	createVegakeyHostedSession,
	signVegakeyMessage,
	createHostedTransport,
	type VegakeyHostedTransport,
	type VegakeyHostedExchange,
} from "../src/hosted";
const session = {
	id: "s1",
	subject: "user1",
	audience: "app",
	createdAt: Date.now(),
	expiresAt: Date.now() + 60_000,
};
const options = {
	appId: "app",
	accountOrigin: "https://account.example",
	backendUrl: "/api/vegakey",
	presentation: "popup" as const,
};
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}
function custom(overrides: Partial<VegakeyHostedTransport> = {}): VegakeyHostedTransport {
	return {
		interactive: vi.fn(async () => ({ session })),
		restore: vi.fn(async () => session),
		signOut: vi.fn(async () => {}),
		getCapabilities: vi.fn(async () => ({
			messages: true,
			actionSchemas: [],
			grants: true,
			wallet: false,
		})),
		listGrants: vi.fn(async () => []),
		getRequest: vi.fn(async () => ({ status: "approved" })),
		...overrides,
	};
}
function browserFixture(fetcher?: typeof fetch, presentation: "popup" | "redirect" = "popup") {
	const events = new EventTarget();
	const popup = {
		closed: false,
		location: { href: "about:blank" },
		close: vi.fn(function () {
			popup.closed = true;
		}),
	};
	const browser = {
		location: {
			origin: "https://app.example",
			href: "https://app.example/return",
			assign: vi.fn(),
		},
		history: { state: null, replaceState: vi.fn() },
		open: vi.fn(() => popup),
		addEventListener: events.addEventListener.bind(events),
		removeEventListener: events.removeEventListener.bind(events),
		setTimeout,
	};
	const fetch =
		fetcher ??
		(vi.fn(async (url: string | URL | Request) => {
			if (String(url).endsWith("/flows"))
				return Response.json({
					flowId: "f1",
					operationId: "op1",
					state: "nonce",
					url: "https://account.example/approve",
				});
			return Response.json({ session });
		}) as unknown as typeof globalThis.fetch);
	const transport = createHostedTransport({
		...options,
		presentation,
		window: browser as unknown as Window,
		fetch,
	});
	const emit = (data: unknown, origin = options.accountOrigin, source: unknown = popup) => {
		const event = new Event("message");
		Object.assign(event, { data, origin, source });
		events.dispatchEvent(event);
	};
	return { transport, browser, popup, fetch, emit };
}
const tick = async () => {
	for (let i = 0; i < 12; i++) await Promise.resolve();
};
afterEach(() => {
	vi.useRealTimers();
});
describe("hosted accounts", () => {
	it("supports headless transport without touching the browser and projects credential-free immutable sessions", async () => {
		const client = createVegakeyAccounts({
			...options,
			transport: custom({ restore: async () => ({ ...session, token: "secret" }) }),
		});
		await client.restore();
		expect(client.getState().session).toEqual(session);
		expect(Object.isFrozen(client.getState().session)).toBe(true);
		client.close();
	});
	it("composes a message-only client with the shared single-flight lifecycle", async () => {
		const result = deferred<VegakeyHostedExchange>();
		const receipt = {
			version: 1,
			requestId: "request1",
			audience: "app",
			proof: { type: "webauthn" },
			attestation: "provider-result",
		};
		const transport = custom({
			interactive: vi
				.fn()
				.mockImplementationOnce(() => result.promise)
				.mockResolvedValue({ receipt }),
		});
		const core = createVegakeyHostedSession({ ...options, transport });
		const client = {
			...core,
			messages: { sign: (requestId: string) => signVegakeyMessage(core, { requestId }) },
		};
		expect("messages" in core).toBe(false);
		expect("grants" in core).toBe(false);
		expect("approvals" in core).toBe(false);
		const signingIn = client.signIn();
		await expect(client.messages.sign("request1")).rejects.toMatchObject({
			code: "OPERATION_IN_PROGRESS",
		});
		result.resolve({ session });
		await signingIn;
		expect(await client.messages.sign("request1")).toEqual(receipt);
		expect(client.getState().session).toEqual(session);
		client.close();
	});
	it("notifies expiry from a timer while getState remains a pure stable snapshot", async () => {
		vi.useFakeTimers();
		const restored = { ...session, createdAt: Date.now(), expiresAt: Date.now() + 100 };
		const client = createVegakeyHostedSession({
			...options,
			transport: custom({ restore: async () => restored }),
		});
		const listener = vi.fn();
		client.subscribe(listener);
		await client.restore();
		listener.mockClear();
		const snapshot = client.getState();
		vi.setSystemTime(restored.expiresAt + 1);
		expect(client.getState()).toBe(snapshot);
		expect(listener).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(100);
		expect(client.getState().session).toBeNull();
		expect(listener).toHaveBeenCalledTimes(1);
		expect(client.getState()).toBe(client.getState());
		client.close();
		expect(vi.getTimerCount()).toBe(0);
	});
	it("clears session expiry timers on sign-out and close", async () => {
		vi.useFakeTimers();
		const client = createVegakeyHostedSession({ ...options, transport: custom() });
		await client.restore();
		expect(vi.getTimerCount()).toBe(1);
		await client.signOut();
		expect(vi.getTimerCount()).toBe(0);
		await client.restore();
		expect(vi.getTimerCount()).toBe(1);
		client.close();
		expect(vi.getTimerCount()).toBe(0);
	});
	it("returns safe typed denial errors from exchanged outcomes", async () => {
		const client = createVegakeyAccounts({
			...options,
			transport: custom({ interactive: async () => ({ session, error: { code: "USER_DENIED" } }) }),
		});
		await expect(client.approvals.request({ requestId: "request1" })).rejects.toMatchObject({
			code: "USER_DENIED",
		});
		expect(client.getState().session).toBeNull();
		client.close();
	});
	it("rejects concurrent interactive work and ignores completion after close", async () => {
		const result = deferred<VegakeyHostedExchange>();
		const client = createVegakeyAccounts({
			...options,
			transport: custom({ interactive: () => result.promise }),
		});
		const pending = client.signIn();
		const rejected = expect(pending).rejects.toMatchObject({ code: "USER_CANCELED" });
		await expect(client.createAccount()).rejects.toMatchObject({ code: "OPERATION_IN_PROGRESS" });
		expect(client.getState().operation?.id).toBeTruthy();
		client.close();
		result.resolve({ session });
		await rejected;
		expect(client.getState()).toMatchObject({ session: null, operation: null, closed: true });
	});
	it("aborts a transport that ignores cancellation and permits subsequent work", async () => {
		const result = deferred<VegakeyHostedExchange>();
		const transport = custom({
			interactive: vi
				.fn()
				.mockImplementationOnce(() => result.promise)
				.mockResolvedValue({ session }),
		});
		const client = createVegakeyAccounts({ ...options, transport });
		const signal = new AbortController();
		const pending = client.signIn({ signal: signal.signal });
		const rejected = expect(pending).rejects.toMatchObject({ code: "USER_CANCELED" });
		signal.abort();
		await rejected;
		await client.signIn();
		result.resolve({ session: { ...session, subject: "stale" } });
		await tick();
		expect(client.getState().session?.subject).toBe("user1");
		client.close();
	});
	it("expires restored sessions and sign-out clears immediately despite failure", async () => {
		const transport = custom({
			restore: async () => ({ ...session, expiresAt: 1 }),
			signOut: async () => {
				throw Error("secret");
			},
		});
		const client = createVegakeyAccounts({ ...options, transport });
		expect(await client.restore()).toBeNull();
		await client.signIn();
		const pending = client.signOut();
		expect(client.getState().session).toBeNull();
		await expect(pending).rejects.toMatchObject({
			code: "OUTCOME_UNKNOWN",
			message: "outcome unknown",
		});
		client.close();
	});
	it("times out custom transports without accepting stale sessions", async () => {
		vi.useFakeTimers();
		const result = deferred<VegakeyHostedExchange>();
		const client = createVegakeyAccounts({
			...options,
			timeoutMs: 10,
			transport: custom({ interactive: () => result.promise }),
		});
		const pending = client.signIn();
		const rejected = expect(pending).rejects.toMatchObject({ code: "OUTCOME_UNKNOWN" });
		await vi.advanceTimersByTimeAsync(10);
		await rejected;
		result.resolve({ session });
		await tick();
		expect(client.getState().session).toBeNull();
		client.close();
	});
});
describe("hosted HTTP transport", () => {
	it("opens synchronously and rejects spoofed origins, sources, flow IDs and states", async () => {
		const f = browserFixture();
		const controller = new AbortController();
		const pending = f.transport.interactive({
			id: "op1",
			kind: "signIn",
			signal: controller.signal,
		});
		expect(f.fetch).toHaveBeenCalledWith(
			"https://app.example/api/vegakey/flows",
			expect.objectContaining({ body: expect.stringContaining('"presentation":"popup"') }),
		);
		expect(f.browser.open).toHaveBeenCalledTimes(1);
		expect(f.popup.location.href).toBe("about:blank");
		await tick();
		const data = { type: "vegakey:accounts:result", code: "code", flowId: "f1", state: "nonce" };
		f.emit(data, "https://evil.example");
		f.emit(data, options.accountOrigin, {});
		f.emit({ ...data, flowId: "other" });
		f.emit({ ...data, state: "other" });
		await tick();
		expect(f.fetch).toHaveBeenCalledTimes(1);
		f.emit({ ...data, session: { subject: "spoof" } });
		expect(await pending).toEqual({ session });
		expect(f.popup.close).toHaveBeenCalled();
	});
	it("recovers a lost exchange response using flow GET instead of replaying the code", async () => {
		const calls: string[] = [];
		const fetcher = vi.fn(async (url: string | URL | Request) => {
			calls.push(String(url));
			if (String(url).endsWith("/flows"))
				return Response.json({
					flowId: "f1",
					operationId: "op1",
					state: "nonce",
					url: "https://account.example/approve",
				});
			if (String(url).endsWith("/exchange")) throw Error("connection lost");
			return Response.json({ session });
		}) as unknown as typeof fetch;
		const f = browserFixture(fetcher);
		const pending = f.transport.interactive({
			id: "op1",
			kind: "signIn",
			signal: new AbortController().signal,
		});
		await tick();
		f.emit({ type: "vegakey:accounts:result", flowId: "f1", state: "nonce", code: "code" });
		expect(await pending).toEqual({ session });
		expect(calls).toEqual([
			"https://app.example/api/vegakey/flows",
			"https://app.example/api/vegakey/flows/f1/exchange",
			"https://app.example/api/vegakey/flows/f1?state=nonce",
		]);
	});
	it("recovers after committed exchange and callback reload before URL cleanup", async () => {
		const state = "nonce+/?:value";
		let committed = false;
		let redemptions = 0;
		const calls: string[] = [];
		const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			const url = new URL(String(input));
			calls.push(url.href);
			if (url.pathname.endsWith("/exchange")) {
				const body = JSON.parse(String(init?.body)) as { code: string; state: string };
				if (committed || body.code !== "code" || body.state !== state)
					return Response.json({ code: "INVALID_PROOF" }, { status: 403 });
				committed = true;
				redemptions++;
				return Response.json({ session });
			}
			if (url.pathname.endsWith("/flows/f1")) {
				if (!committed || url.searchParams.get("state") !== state)
					return Response.json({ code: "INVALID_PROOF" }, { status: 403 });
				return Response.json({ session });
			}
			if (url.pathname.endsWith("/session")) return Response.json(session);
			throw Error("Unexpected route");
		}) as unknown as typeof fetch;
		const f = browserFixture(fetcher, "redirect");
		const callbackUrl = `https://app.example/return?${new URLSearchParams({ flowId: "f1", state, code: "code" })}`;
		f.browser.location.href = callbackUrl;
		f.browser.history.replaceState.mockImplementationOnce(() => {
			throw Error("Document unloaded before URL cleanup");
		});
		await expect(f.transport.restore()).rejects.toThrow("Document unloaded");
		expect(redemptions).toBe(1);
		// A fresh transport at the unchanged callback URL must recover without redeeming again.
		const reloaded = createHostedTransport({
			...options,
			presentation: "redirect",
			window: f.browser as unknown as Window,
			fetch: fetcher,
		});
		expect(await reloaded.restore()).toEqual(session);
		expect(redemptions).toBe(1);
		expect(calls).toEqual([
			"https://app.example/api/vegakey/flows/f1/exchange",
			"https://app.example/api/vegakey/flows/f1/exchange",
			`https://app.example/api/vegakey/flows/f1?state=${encodeURIComponent(state)}`,
			"https://app.example/api/vegakey/session",
		]);
		expect(f.browser.history.replaceState).toHaveBeenLastCalledWith(
			null,
			"",
			"https://app.example/return",
		);
	});
	it("preserves the callback when state-bound recovery is rejected", async () => {
		const fetcher = vi.fn(async () =>
			Response.json({ code: "INVALID_PROOF" }, { status: 403 }),
		) as unknown as typeof fetch;
		const f = browserFixture(fetcher, "redirect");
		f.browser.location.href = "https://app.example/return?flowId=f1&state=wrong&code=used";
		await expect(f.transport.restore()).rejects.toMatchObject({ code: "INVALID_PROOF" });
		expect(fetcher).toHaveBeenLastCalledWith(
			"https://app.example/api/vegakey/flows/f1?state=wrong",
			expect.objectContaining({ method: "GET" }),
		);
		expect(f.browser.history.replaceState).not.toHaveBeenCalled();
		expect(fetcher).toHaveBeenCalledTimes(2);
	});
	it("rejects cross-origin backends before making requests", () => {
		const f = browserFixture();
		for (const backendUrl of [
			"https://evil.example/api",
			"//evil.example/api",
			"https://user:pass@app.example/api",
		]) {
			expect(() =>
				createHostedTransport({
					...options,
					backendUrl,
					window: f.browser as unknown as Window,
					fetch: f.fetch,
				}),
			).toThrow();
		}
		expect(f.fetch).not.toHaveBeenCalled();
	});
	it("rejects untrusted navigation and closes a blocked or aborted popup safely", async () => {
		const f = browserFixture(
			vi.fn(async () =>
				Response.json({
					flowId: "f1",
					operationId: "op1",
					state: "nonce",
					url: "https://evil.example/",
				}),
			) as unknown as typeof fetch,
		);
		await expect(
			f.transport.interactive({ id: "op1", kind: "signIn", signal: new AbortController().signal }),
		).rejects.toMatchObject({ code: "ORIGIN_MISMATCH" });
		expect(f.popup.closed).toBe(true);
		const g = browserFixture();
		const controller = new AbortController();
		const pending = g.transport.interactive({
			id: "op1",
			kind: "signIn",
			signal: controller.signal,
		});
		const rejected = expect(pending).rejects.toMatchObject({ code: "USER_CANCELED" });
		controller.abort();
		await rejected;
		expect(g.popup.closed).toBe(true);
	});
	it("reports blocked popups before calling the bridge", async () => {
		const f = browserFixture();
		f.browser.open.mockReturnValueOnce(null as unknown as typeof f.popup);
		await expect(
			f.transport.interactive({ id: "op1", kind: "signIn", signal: new AbortController().signal }),
		).rejects.toMatchObject({ code: "POPUP_BLOCKED" });
		expect(f.fetch).not.toHaveBeenCalled();
	});
	it("returns explicit redirect result and processes callback on restore after reload", async () => {
		vi.useFakeTimers();
		const f = browserFixture(undefined, "redirect");
		expect(
			await f.transport.interactive({
				id: "op1",
				kind: "signIn",
				signal: new AbortController().signal,
			}),
		).toEqual({ status: "redirecting", operationId: "op1" });
		expect(f.fetch).toHaveBeenCalledWith(
			"https://app.example/api/vegakey/flows",
			expect.objectContaining({ body: expect.stringContaining('"presentation":"redirect"') }),
		);
		expect(f.browser.location.assign).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(0);
		expect(f.browser.location.assign).toHaveBeenCalledWith("https://account.example/approve");
		f.browser.location.href = "https://app.example/return?flowId=f1&state=nonce&code=code";
		await f.transport.restore();
		expect(f.browser.history.replaceState).toHaveBeenCalledWith(
			null,
			"",
			"https://app.example/return",
		);
		expect(f.fetch).toHaveBeenCalledWith(
			"https://app.example/api/vegakey/flows/f1/exchange",
			expect.objectContaining({ credentials: "same-origin", redirect: "error" }),
		);
	});
});
