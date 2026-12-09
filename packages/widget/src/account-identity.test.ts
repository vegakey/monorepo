import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	isActiveVegakeyEmailUser,
	readAccountIdentitySession,
	watchAccountSessionExpiry,
} from "./account-identity";
import { useActiveCookieIdentity } from "./use-active-cookie-identity";

const now = 1_800_000_000_000;
const identity = { id: "account", email: null, name: "Your account" };

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(now);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("cookie identity deadlines", () => {
	it("uses the exact server deadline and expires at its exclusive boundary", () => {
		const expiresAt = now + 10 * 24 * 60 * 60 * 1000;
		const user = readAccountIdentitySession({ user: identity, expiresAt });
		expect(user).toEqual({ ...identity, sessionExpiresAt: expiresAt });
		expect(isActiveVegakeyEmailUser(user, expiresAt - 1)).toBe(true);
		expect(isActiveVegakeyEmailUser(user, expiresAt)).toBe(false);
		vi.setSystemTime(expiresAt);
		expect(readAccountIdentitySession({ user: identity, expiresAt })).toBeNull();
	});

	it.each([undefined, null, "1800000001000", NaN, Infinity, -1, 1.5, 9e15])(
		"rejects a signed-in HTTP response with invalid expiry %s",
		(expiresAt) => {
			expect(() => readAccountIdentitySession({ user: identity, expiresAt })).toThrow(/expiry/);
		},
	);

	it("accepts signed-out responses and custom adapters without a deadline", () => {
		expect(readAccountIdentitySession({ user: null, expiresAt: null })).toBeNull();
		expect(isActiveVegakeyEmailUser(identity)).toBe(true);
	});

	it("notifies at the deadline while the page is idle", () => {
		const expire = vi.fn();
		const stop = watchAccountSessionExpiry({ ...identity, sessionExpiresAt: now + 1000 }, expire);
		vi.advanceTimersByTime(999);
		expect(expire).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(expire).toHaveBeenCalledOnce();
		window.dispatchEvent(new Event("focus"));
		expect(expire).toHaveBeenCalledOnce();
		stop();
	});

	it.each(["focus", "pageshow", "visibilitychange"])(
		"rechecks a sleeping page on %s without waiting for a timer",
		(event) => {
			const expire = vi.fn();
			const stop = watchAccountSessionExpiry({ ...identity, sessionExpiresAt: now + 1000 }, expire);
			vi.setSystemTime(now + 2000);
			(event === "visibilitychange" ? document : window).dispatchEvent(new Event(event));
			expect(expire).toHaveBeenCalledOnce();
			stop();
		},
	);

	it("splits long deadlines without overflowing the browser timer", () => {
		const expire = vi.fn();
		const delay = 32 * 24 * 60 * 60 * 1000;
		const stop = watchAccountSessionExpiry({ ...identity, sessionExpiresAt: now + delay }, expire);
		vi.advanceTimersByTime(2_147_483_647);
		expect(expire).not.toHaveBeenCalled();
		vi.advanceTimersByTime(delay - 2_147_483_647);
		expect(expire).toHaveBeenCalledOnce();
		stop();
	});

	it("does not extend the observed lifetime when the wall clock moves backward", () => {
		let elapsed = 0;
		vi.spyOn(performance, "now").mockImplementation(() => elapsed);
		const expire = vi.fn();
		const stop = watchAccountSessionExpiry({ ...identity, sessionExpiresAt: now + 1000 }, expire);
		elapsed = 500;
		vi.advanceTimersByTime(500);
		vi.setSystemTime(now - 3_600_000);
		elapsed = 1000;
		vi.advanceTimersByTime(500);
		expect(expire).toHaveBeenCalledOnce();
		window.dispatchEvent(new Event("focus"));
		expect(expire).toHaveBeenCalledOnce();
		stop();
	});

	it("replaces the previous identity subscription without clearing its successor", () => {
		const first = { ...identity, sessionExpiresAt: now + 1000 };
		const second = { ...identity, sessionExpiresAt: now + 2000 };
		const hook = renderHook(({ user }) => useActiveCookieIdentity(user), {
			initialProps: { user: first },
		});
		hook.rerender({ user: second });
		act(() => vi.advanceTimersByTime(1000));
		expect(hook.result.current).toBe(second);
		act(() => vi.advanceTimersByTime(1000));
		expect(hook.result.current).toBeUndefined();
		vi.setSystemTime(now);
		hook.rerender({ user: second });
		expect(hook.result.current).toBeUndefined();
		hook.unmount();
	});

	it("cancels pending expiry and wake listeners when the owner unmounts", () => {
		const expire = vi.fn();
		const stop = watchAccountSessionExpiry({ ...identity, sessionExpiresAt: now + 1000 }, expire);
		stop();
		vi.advanceTimersByTime(2000);
		window.dispatchEvent(new Event("focus"));
		document.dispatchEvent(new Event("visibilitychange"));
		expect(expire).not.toHaveBeenCalled();
	});
});
