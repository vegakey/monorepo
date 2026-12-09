import { afterEach, beforeEach, expect, it, vi } from "vitest";

const key = "vegakey:account-passkey-known:v1";
beforeEach(() => {
	vi.resetModules();
	const values = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		getItem: (storageKey: string) => values.get(storageKey) ?? null,
		setItem: (storageKey: string, value: string) => values.set(storageKey, value),
		clear: () => values.clear(),
		get length() {
			return values.size;
		},
	});
});
afterEach(() => vi.unstubAllGlobals());

it("starts unknown and accepts only the versioned marker without caching reads", async () => {
	const { hasRememberedAccountPasskey } = await import("./account-passkey-hint");
	expect(hasRememberedAccountPasskey()).toBe(false);
	localStorage.setItem(key, "true");
	expect(hasRememberedAccountPasskey()).toBe(false);
	localStorage.setItem(key, "1");
	expect(hasRememberedAccountPasskey()).toBe(true);
	localStorage.clear();
	expect(hasRememberedAccountPasskey()).toBe(false);
});

it("persists only a marker across remounts and an expired or cleared cookie session", async () => {
	const { rememberAccountPasskey, hasRememberedAccountPasskey } =
		await import("./account-passkey-hint");
	document.cookie = "account-session=signed-in; path=/";
	rememberAccountPasskey();
	document.cookie = "account-session=; Max-Age=0; path=/";
	expect(document.cookie).not.toContain("account-session=");
	expect(localStorage.length).toBe(1);
	expect(localStorage.getItem(key)).toBe("1");
	expect(hasRememberedAccountPasskey()).toBe(true);
	vi.resetModules();
	const remounted = await import("./account-passkey-hint");
	expect(remounted.hasRememberedAccountPasskey()).toBe(true);
});

it("keeps an in-memory hint when storage access is blocked", async () => {
	vi.stubGlobal("localStorage", {
		getItem: () => {
			throw new DOMException("Blocked", "SecurityError");
		},
		setItem: () => {
			throw new DOMException("Blocked", "SecurityError");
		},
	});
	const { rememberAccountPasskey, hasRememberedAccountPasskey } =
		await import("./account-passkey-hint");
	expect(hasRememberedAccountPasskey()).toBe(false);
	expect(() => rememberAccountPasskey()).not.toThrow();
	expect(hasRememberedAccountPasskey()).toBe(true);
});

it("keeps the verified memory hint if storage later becomes unavailable", async () => {
	const { rememberAccountPasskey, hasRememberedAccountPasskey } =
		await import("./account-passkey-hint");
	rememberAccountPasskey();
	vi.stubGlobal("localStorage", undefined);
	expect(hasRememberedAccountPasskey()).toBe(true);
});
