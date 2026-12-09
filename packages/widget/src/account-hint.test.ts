import { afterEach, beforeEach, expect, it, vi } from "vitest";

function storage(initial?: unknown) {
	const records = new Map<string, unknown>();
	if (initial !== undefined) records.set("account-known", initial);
	let created = false;
	const database = {
		close: vi.fn(),
		addEventListener: vi.fn(),
		createObjectStore: vi.fn(),
		transaction: () => {
			const request = { result: undefined as unknown };
			const transaction = {
				oncomplete: () => {},
				addEventListener: vi.fn(),
				objectStore: () => ({
					get: (key: string) => {
						request.result = records.get(key);
						return request;
					},
					put: (value: unknown, key: string) => {
						records.set(key, value);
						return request;
					},
				}),
			};
			queueMicrotask(() => transaction.oncomplete());
			return transaction;
		},
	};
	const open = vi.fn(() => {
		const request = {
			result: database,
			addEventListener: vi.fn(),
			onupgradeneeded: () => {},
			onsuccess: () => {},
		};
		queueMicrotask(() => {
			if (!created) {
				created = true;
				request.onupgradeneeded();
			}
			request.onsuccess();
		});
		return request;
	});
	vi.stubGlobal("indexedDB", { open });
	return { records, open, database };
}

beforeEach(() => {
	vi.resetModules();
	const values = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => values.set(key, value),
		clear: () => values.clear(),
		get length() {
			return values.size;
		},
	});
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it.each([undefined, false, "true", "1", { id: "account" }])(
	"keeps absent or invalid stored history unknown: %j",
	async (value) => {
		const saved = storage(value);
		const hint = await import("./account-hint");
		expect(hint.hasRememberedAccount()).toBeUndefined();
		await expect(hint.restoreRememberedAccount()).resolves.toBeUndefined();
		expect(saved.database.close).toHaveBeenCalledOnce();
	},
);

it("hydrates only a boolean without authenticating or storing account fields", async () => {
	const saved = storage(true);
	const hint = await import("./account-hint");
	expect(hint.hasRememberedAccount()).toBeUndefined();
	await expect(hint.restoreRememberedAccount()).resolves.toBe(true);
	expect([...saved.records]).toEqual([["account-known", true]]);
	expect(localStorage.length).toBe(0);
});

it("retains confirmed account history after reload and cookie removal", async () => {
	const saved = storage();
	const hint = await import("./account-hint");
	await hint.rememberAccount();
	expect(hint.hasRememberedAccount()).toBe(true);
	await hint.restoreRememberedAccount();
	document.cookie = "account-session=; Max-Age=0; path=/";
	vi.resetModules();
	const reloaded = await import("./account-hint");
	await expect(reloaded.restoreRememberedAccount()).resolves.toBe(true);
	expect([...saved.records]).toEqual([["account-known", true]]);
	expect(localStorage.length).toBe(0);
});

it("migrates the legacy passkey marker into IndexedDB", async () => {
	const saved = storage();
	localStorage.setItem("vegakey:account-passkey-known:v1", "1");
	const hint = await import("./account-hint");
	await expect(hint.restoreRememberedAccount()).resolves.toBe(true);
	await hint.rememberAccount();
	expect([...saved.records]).toEqual([["account-known", true]]);
});

it("remembers passkey verification as account presence", async () => {
	storage();
	const passkey = await import("./account-passkey-hint");
	const hint = await import("./account-hint");
	passkey.rememberAccountPasskey();
	await expect(hint.restoreRememberedAccount()).resolves.toBe(true);
	expect(passkey.hasRememberedAccountPasskey()).toBe(true);
});

it("keeps failed storage unknown and confirmed history in memory", async () => {
	vi.stubGlobal("indexedDB", {
		open: () => {
			throw new Error("Blocked");
		},
	});
	const hint = await import("./account-hint");
	await expect(hint.restoreRememberedAccount()).resolves.toBeUndefined();
	hint.rememberAccount();
	await expect(hint.restoreRememberedAccount()).resolves.toBe(true);
});

it("bounds a stalled open and closes a connection that succeeds later", async () => {
	vi.useFakeTimers();
	const close = vi.fn();
	const request = { result: { close }, addEventListener: vi.fn(), onsuccess: () => {} };
	vi.stubGlobal("indexedDB", { open: () => request });
	const hint = await import("./account-hint");
	const restored = hint.restoreRememberedAccount();
	await vi.advanceTimersByTimeAsync(1000);
	await expect(restored).resolves.toBeUndefined();
	request.onsuccess();
	expect(close).toHaveBeenCalledOnce();
});
