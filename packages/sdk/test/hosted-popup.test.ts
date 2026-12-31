import { afterEach, describe, expect, it, vi } from "vitest";
import { createHostedTransport, createVegakeyAccounts } from "../src/hosted";

const options = {
	appId: "app",
	accountOrigin: "https://account.example",
	backendUrl: "/api/vegakey",
	presentation: "popup" as const,
	timeoutMs: 1_000,
};
const session = {
	id: "session",
	subject: "person",
	audience: "app",
	createdAt: Date.now(),
	expiresAt: Date.now() + 60_000,
};
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}
async function tick() {
	for (let i = 0; i < 20; i++) await Promise.resolve();
}
function fixture(
	overrides: { begin?: Promise<Response>; exchange?: Promise<Response>; result?: unknown } = {},
) {
	const events = new EventTarget();
	const popups: { closed: boolean; location: { href: string }; close: ReturnType<typeof vi.fn> }[] =
		[];
	const order: string[] = [];
	const browser = {
		location: {
			origin: "https://app.example",
			href: "https://app.example/callback",
			assign: vi.fn(),
		},
		history: { state: null, replaceState: vi.fn() },
		open: vi.fn(() => {
			order.push("open");
			const popup = { closed: false, location: { href: "about:blank" }, close: vi.fn() };
			popup.close.mockImplementation(() => {
				popup.closed = true;
			});
			popups.push(popup);
			return popup;
		}),
		addEventListener: vi.fn(events.addEventListener.bind(events)),
		removeEventListener: vi.fn(events.removeEventListener.bind(events)),
		setTimeout,
	};
	let flows = 0;
	const fetcher = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
		async (url, init) => {
			order.push(String(url));
			if (String(url).endsWith("/flows")) {
				flows++;
				return (
					overrides.begin ??
					Response.json({
						flowId: `f${flows}`,
						operationId: JSON.parse(String(init?.body)).operationId,
						state: `state${flows}`,
						url: "https://account.example/approve",
					})
				);
			}
			if (String(url).endsWith("/exchange"))
				return overrides.exchange ?? Response.json(overrides.result ?? { session });
			return Response.json({ status: "canceled" });
		},
	);
	const transport = createHostedTransport({
		...options,
		window: browser as unknown as Window,
		fetch: fetcher,
	});
	const emit = (data: unknown, source: unknown = popups[0], origin = options.accountOrigin) => {
		const event = new Event("message");
		Object.assign(event, { data, source, origin });
		events.dispatchEvent(event);
	};
	const complete = (flowId = "f1", state = "state1") =>
		emit({ type: "vegakey:accounts:result", flowId, state, code: "code" });
	const start = (controller = new AbortController(), id = "op1") =>
		transport.interactive({ id, kind: "signIn", signal: controller.signal });
	const paths = () => fetcher.mock.calls.map(([url]) => new URL(String(url)).pathname);
	return { browser, popups, transport, fetcher, emit, complete, start, paths, order };
}
afterEach(() => {
	vi.useRealTimers();
});

describe("hosted popup lifecycle", () => {
	it("opens from the public action synchronously before any network wait", async () => {
		const f = fixture();
		const client = createVegakeyAccounts({ ...options, transport: f.transport });
		const pending = client.signIn();
		expect(f.order[0]).toBe("open");
		expect(f.browser.open).toHaveBeenCalledTimes(1);
		await tick();
		f.complete();
		expect(await pending).toEqual(session);
		client.close();
	});
	it.each(["throw", "closed", "null"])(
		"types a %s popup launch failure without starting a flow",
		async (mode) => {
			const f = fixture();
			f.browser.open.mockImplementationOnce(() => {
				if (mode === "throw") throw new Error("browser details");
				return mode === "null" ? null! : ({ closed: true } as never);
			});
			await expect(f.start()).rejects.toMatchObject({ code: "POPUP_BLOCKED", operationId: "op1" });
			expect(f.fetcher).not.toHaveBeenCalled();
		},
	);
	it("excludes a second direct interaction and releases the owner after cancellation", async () => {
		const f = fixture();
		const controller = new AbortController();
		const first = f.start(controller);
		const canceled = expect(first).rejects.toMatchObject({ code: "USER_CANCELED" });
		await expect(f.start(new AbortController(), "op2")).rejects.toMatchObject({
			code: "OPERATION_IN_PROGRESS",
			operationId: "op1",
		});
		expect(f.browser.open).toHaveBeenCalledTimes(1);
		await tick();
		controller.abort();
		await canceled;
		const secondController = new AbortController();
		const second = f.start(secondController, "op2");
		const secondCanceled = expect(second).rejects.toMatchObject({ code: "USER_CANCELED" });
		secondController.abort();
		await secondCanceled;
		expect(f.browser.open).toHaveBeenCalledTimes(2);
	});
	it("handles cancellation during popup launch before creating a flow", async () => {
		const f = fixture();
		const controller = new AbortController();
		const open = f.browser.open.getMockImplementation()!;
		f.browser.open.mockImplementationOnce(() => {
			const popup = open();
			controller.abort();
			return popup;
		});
		await expect(f.start(controller)).rejects.toMatchObject({ code: "USER_CANCELED" });
		expect(f.fetcher).not.toHaveBeenCalled();
		expect(f.popups[0]!.closed).toBe(true);
	});
	it("cancels the exact flow if navigation fails and settles even if closing throws", async () => {
		vi.useFakeTimers();
		const f = fixture();
		const pending = f.start();
		const rejected = expect(pending).rejects.toMatchObject({ code: "OUTCOME_UNKNOWN" });
		Object.defineProperty(f.popups[0]!.location, "href", {
			set() {
				throw new Error("window detached");
			},
		});
		f.popups[0]!.close.mockImplementation(() => {
			throw new Error("window detached");
		});
		await rejected;
		expect(f.paths()).toEqual(["/api/vegakey/flows", "/api/vegakey/flows/f1/cancel"]);
		expect(vi.getTimerCount()).toBe(0);
	});
	it.each([
		{ operationId: "other", url: "https://account.example/approve" },
		{ operationId: "op1", url: "invalid" },
	])("rejects invalid flow binding before navigation: %j", async (fields) => {
		const f = fixture({
			begin: Promise.resolve(Response.json({ flowId: "f1", state: "state1", ...fields })),
		});
		await expect(f.start()).rejects.toMatchObject({ code: "INVALID_RESPONSE", operationId: "op1" });
		expect(f.popups[0]!.location.href).toBe("about:blank");
		expect(f.popups[0]!.closed).toBe(true);
	});
	it.each(["abort", "timeout", "closed"])(
		"cancels a late created flow after %s without navigating",
		async (reason) => {
			vi.useFakeTimers();
			const begin = deferred<Response>();
			const f = fixture({ begin: begin.promise });
			const controller = new AbortController();
			const pending = f.start(controller);
			const rejected = expect(pending).rejects.toMatchObject({
				code: reason === "timeout" ? "OUTCOME_UNKNOWN" : "USER_CANCELED",
			});
			if (reason === "abort") controller.abort();
			if (reason === "closed") f.popups[0]!.closed = true;
			if (reason !== "abort") await vi.advanceTimersByTimeAsync(reason === "closed" ? 200 : 1_000);
			await rejected;
			begin.resolve(
				Response.json({
					flowId: "f1",
					operationId: "op1",
					state: "state1",
					url: "https://account.example/approve",
				}),
			);
			await tick();
			expect(f.paths()).toEqual(["/api/vegakey/flows", "/api/vegakey/flows/f1/cancel"]);
			expect(f.popups[0]!.location.href).toBe("about:blank");
			controller.abort();
			f.complete();
			await vi.advanceTimersByTimeAsync(2_000);
			expect(f.fetcher).toHaveBeenCalledTimes(2);
			expect(vi.getTimerCount()).toBe(0);
		},
	);
	it("accepts exactly one bound completion and keeps waiting if the popup closes during exchange", async () => {
		vi.useFakeTimers();
		const exchange = deferred<Response>();
		const f = fixture({ exchange: exchange.promise });
		const pending = f.start();
		await tick();
		const data = { type: "vegakey:accounts:result", flowId: "f1", state: "state1", code: "code" };
		f.emit(data, f.popups[0], "https://attacker.example");
		f.emit(data, {});
		f.emit({ ...data, flowId: "other" });
		f.emit({ ...data, state: "other" });
		f.emit({ ...data, code: "" });
		expect(f.fetcher).toHaveBeenCalledTimes(1);
		f.complete();
		f.complete();
		f.popups[0]!.closed = true;
		await vi.advanceTimersByTimeAsync(200);
		expect(f.paths()).toEqual(["/api/vegakey/flows", "/api/vegakey/flows/f1/exchange"]);
		exchange.resolve(Response.json({ session }));
		expect(await pending).toEqual({ session });
		expect(f.browser.removeEventListener).toHaveBeenCalledWith("message", expect.any(Function));
		expect(vi.getTimerCount()).toBe(0);
	});
	it("ignores late exchange completion after cancellation and never retries approval", async () => {
		const exchange = deferred<Response>();
		const f = fixture({ exchange: exchange.promise });
		const controller = new AbortController();
		const pending = f.start(controller);
		const rejected = expect(pending).rejects.toMatchObject({ code: "USER_CANCELED" });
		await tick();
		f.complete();
		controller.abort();
		await rejected;
		exchange.resolve(Response.json({ session }));
		await tick();
		f.complete();
		expect(f.paths()).toEqual([
			"/api/vegakey/flows",
			"/api/vegakey/flows/f1/exchange",
			"/api/vegakey/flows/f1/cancel",
		]);
	});
	it.each([
		{ receipt: { requestId: "other", audience: "app" } },
		{ receipt: { requestId: "request", audience: "other" } },
		{ grant: { requestId: "other", audience: "app" } },
		{ grant: { requestId: "request", audience: "other" } },
	])("rejects a mismatched exchanged approval before publishing identity: %j", async (result) => {
		const f = fixture({ result: { session, ...result } });
		const client = createVegakeyAccounts({ ...options, transport: f.transport });
		const pending = result.receipt
			? client.messages.sign({ requestId: "request" })
			: client.grants.create({ requestId: "request" });
		const rejected = expect(pending).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
		await tick();
		f.complete();
		await rejected;
		expect(client.getState().session).toBeNull();
		client.close();
	});
});
