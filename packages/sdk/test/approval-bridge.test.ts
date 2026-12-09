import { describe, expect, it, vi } from "vitest";
import {
	createVegakeyApprovalServer,
	type VegakeyApprovalBridgeState,
	type VegakeyApprovalBridgeStore,
} from "../src/approval-bridge";

const APP = "https://app.example";
const context = { session: { id: "browser" }, csrf: true };
const input = {
	kind: "signIn",
	operationId: "op",
	returnUri: `${APP}/callback`,
	presentation: "popup",
};
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}
function memoryStore(): VegakeyApprovalBridgeStore {
	let committed: VegakeyApprovalBridgeState = { browsers: {}, flows: {} };
	let tail = Promise.resolve();
	return {
		async transaction(run) {
			const previous = tail;
			let release!: () => void;
			tail = new Promise<void>((done) => {
				release = done;
			});
			await previous;
			try {
				const data = structuredClone(committed);
				const result = await run(data);
				committed = structuredClone(data);
				return structuredClone(result);
			} finally {
				release();
			}
		},
	};
}
function fixture() {
	const store = memoryStore();
	const onSession = vi.fn();
	let sequence = 0;
	const results = new Map<string, Record<string, unknown>>();
	const fetcher = vi.fn(
		async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
			const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
			if (String(url).endsWith("/flows"))
				return Response.json({ flowId: `f${++sequence}`, state: body.state });
			if (String(url).endsWith("/sign-out")) return Response.json(null);
			if (String(url).endsWith("/session")) return Response.json({ token: body.sessionToken });
			const id = /\/flows\/([^/]+)\//.exec(String(url))![1]!;
			return Response.json(results.get(id) ?? { session: null });
		},
	);
	const bridge = (fetchImplementation: typeof fetch = fetcher as unknown as typeof fetch) =>
		createVegakeyApprovalServer({
			appId: "app",
			credential: "secret",
			providerOrigin: "https://accounts.example",
			appOrigin: APP,
			store,
			fetch: fetchImplementation,
			onSession,
		});
	return { store, onSession, results, fetcher, bridge };
}
const exchangeInput = (flow: { state: string }) => ({ state: flow.state, code: "code" });
const signOut = (bridge: ReturnType<typeof createVegakeyApprovalServer>) =>
	bridge.handle(
		new Request(`${APP}/api/vegakey/sign-out`, {
			method: "POST",
			headers: {
				Origin: APP,
				"X-Vegakey-Requested-With": "vegakey-sdk",
				"Content-Type": "application/json",
			},
			body: "{}",
		}),
		context,
	);

describe("approval bridge browser ownership", () => {
	it("keeps historical session and null results from overwriting a newer identity across instances", async () => {
		const t = fixture();
		const first = t.bridge();
		const other = t.bridge();
		const a = await first.flows.begin(input, context);
		t.results.set(a.flowId, {
			session: { subject: "alice" },
			sessionToken: "alice-token",
			receipt: { id: "receipt" },
		});
		await first.flows.exchange(a.flowId, exchangeInput(a), context);
		const b = await other.flows.begin(input, context);
		t.results.set(b.flowId, { session: { subject: "bob" }, sessionToken: "bob-token" });
		await other.flows.exchange(b.flowId, exchangeInput(b), context);
		expect(await first.flows.get(a.flowId, context)).toEqual({
			session: null,
			receipt: { id: "receipt" },
		});
		t.results.set(a.flowId, { session: null });
		await first.flows.get(a.flowId, context);
		expect(await t.store.transaction((s) => s.browsers.browser?.token)).toBe("bob-token");
		expect(t.onSession.mock.calls.map(([session]) => session.subject)).toEqual(["alice", "bob"]);
		expect((await signOut(other)).status).toBe(200);
		t.results.set(a.flowId, { session: { subject: "alice" }, sessionToken: "alice-token" });
		t.results.set(b.flowId, { session: { subject: "bob" }, sessionToken: "bob-token" });
		expect((await first.flows.get(a.flowId, context)).session).toBeNull();
		expect((await other.flows.get(b.flowId, context)).session).toBeNull();
		expect(await t.store.transaction((s) => s.browsers.browser)).toEqual({ generation: 3 });
		expect(t.onSession).toHaveBeenCalledTimes(2);
	});

	it("does not let a delayed begin or its exchange acquire a newer flow's ownership", async () => {
		const t = fixture();
		const started = deferred<void>();
		const delayed = deferred<Response>();
		const slow = t.bridge((async (url, init) => {
			if (String(url).endsWith("/flows")) {
				started.resolve();
				return delayed.promise;
			}
			return t.fetcher(url, init);
		}) as typeof fetch);
		const beginning = slow.flows.begin(input, context);
		await started.promise;
		const current = t.bridge();
		const b = await current.flows.begin(input, context);
		t.results.set(b.flowId, { session: { subject: "bob" }, sessionToken: "bob-token" });
		await current.flows.exchange(b.flowId, exchangeInput(b), context);
		delayed.resolve(Response.json({ flowId: "delayed" }));
		const a = await beginning;
		t.results.set(a.flowId, { session: { subject: "alice" }, sessionToken: "alice-token" });
		expect((await slow.flows.exchange(a.flowId, exchangeInput(a), context)).session).toBeNull();
		expect(await t.store.transaction((s) => s.browsers.browser?.token)).toBe("bob-token");
		expect(t.onSession.mock.calls.map(([session]) => session.subject)).toEqual(["bob"]);
	});

	it("keeps logout ownership when an older begin response and exchange arrive later", async () => {
		const t = fixture();
		const started = deferred<void>();
		const delayed = deferred<Response>();
		const bridge = t.bridge((async (url, init) => {
			if (String(url).endsWith("/flows")) {
				started.resolve();
				return delayed.promise;
			}
			return t.fetcher(url, init);
		}) as typeof fetch);
		const beginning = bridge.flows.begin(input, context);
		await started.promise;
		expect((await signOut(t.bridge())).status).toBe(200);
		delayed.resolve(Response.json({ flowId: "delayed" }));
		const a = await beginning;
		t.results.set(a.flowId, { session: { subject: "alice" }, sessionToken: "alice-token" });
		expect((await bridge.flows.exchange(a.flowId, exchangeInput(a), context)).session).toBeNull();
		expect(await t.store.transaction((s) => s.browsers.browser)).toEqual({ generation: 2 });
		expect(t.onSession).not.toHaveBeenCalled();
	});

	it("recovers the current flow after a lost exchange response without leaking its bearer", async () => {
		const t = fixture();
		const current = t.bridge();
		const flow = await current.flows.begin(input, context);
		t.results.set(flow.flowId, { session: { subject: "alice" }, sessionToken: "alice-token" });
		const lost = t.bridge((async (url: string | URL | Request, init?: RequestInit) => {
			await t.fetcher(url, init);
			throw Error("response lost");
		}) as unknown as typeof fetch);
		await expect(lost.flows.exchange(flow.flowId, exchangeInput(flow), context)).rejects.toThrow(
			"response lost",
		);
		expect(await current.flows.get(flow.flowId, context)).toEqual({
			session: { subject: "alice" },
		});
		expect(await t.store.transaction((s) => s.browsers.browser?.token)).toBe("alice-token");
		expect(t.onSession).toHaveBeenCalledTimes(1);
	});

	it("serializes a delayed exchange with logout across bridge instances", async () => {
		const t = fixture();
		const started = deferred<void>();
		const response = deferred<Response>();
		const slow = t.bridge((async (url, init) => {
			if (String(url).endsWith("/exchange")) {
				started.resolve();
				return response.promise;
			}
			return t.fetcher(url, init);
		}) as typeof fetch);
		const flow = await slow.flows.begin(input, context);
		const exchanging = slow.flows.exchange(flow.flowId, exchangeInput(flow), context);
		await started.promise;
		const signedOut = signOut(t.bridge());
		// Let the request body parse and enqueue its transaction behind exchange.
		for (let i = 0; i < 12; i++) await Promise.resolve();
		response.resolve(Response.json({ session: { subject: "alice" }, sessionToken: "alice-token" }));
		await exchanging;
		expect((await signedOut).status).toBe(200);
		expect(await t.store.transaction((s) => s.browsers.browser)).toEqual({ generation: 2 });
		// Logout queued during exchange must also suppress its delayed application hook.
		expect(t.onSession).not.toHaveBeenCalled();
	});

	it("suppresses a delayed application hook when recovery has already expired the same flow", async () => {
		const t = fixture();
		const started = deferred<void>();
		const response = deferred<Response>();
		const slow = t.bridge((async (url, init) => {
			if (String(url).endsWith("/exchange")) {
				started.resolve();
				return response.promise;
			}
			return t.fetcher(url, init);
		}) as typeof fetch);
		const flow = await slow.flows.begin(input, context);
		const exchanging = slow.flows.exchange(flow.flowId, exchangeInput(flow), context);
		await started.promise;
		t.results.set(flow.flowId, { session: null });
		const expired = t.bridge().flows.get(flow.flowId, context);
		response.resolve(Response.json({ session: { subject: "alice" }, sessionToken: "alice-token" }));
		await exchanging;
		await expired;
		expect(await t.store.transaction((s) => s.browsers.browser?.token)).toBeUndefined();
		expect(t.onSession).not.toHaveBeenCalled();
	});
});
