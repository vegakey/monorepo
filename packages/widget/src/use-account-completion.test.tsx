import { act, cleanup, renderHook } from "@testing-library/react";
import { StrictMode, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	ACCOUNT_COMPLETION_CLOSE_MS,
	ACCOUNT_COMPLETION_HOLD_MS,
	useAccountCompletion,
} from "./use-account-completion";

const strictWrapper = ({ children }: { children: ReactNode }) => (
	<StrictMode>{children}</StrictMode>
);

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal(
		"matchMedia",
		vi.fn(() => ({ matches: false })),
	);
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it("holds success then closes before delivering completion exactly once", () => {
	const callback = vi.fn();
	const replay = vi.fn();
	const { result } = renderHook(() => useAccountCompletion("request"));
	expect(result.current.phase).toBeNull();
	act(() => result.current.complete(callback));
	expect(result.current.phase).toBe("success");
	act(() => {
		result.current.complete(replay);
		vi.advanceTimersByTime(ACCOUNT_COMPLETION_HOLD_MS - 1);
	});
	expect(result.current.phase).toBe("success");
	expect(callback).not.toHaveBeenCalled();
	act(() => vi.advanceTimersByTime(1));
	expect(result.current.phase).toBe("closing");
	act(() => vi.advanceTimersByTime(ACCOUNT_COMPLETION_CLOSE_MS));
	expect(callback).toHaveBeenCalledOnce();
	act(() => {
		result.current.complete(replay);
		vi.runAllTimers();
	});
	expect(callback).toHaveBeenCalledOnce();
	expect(replay).not.toHaveBeenCalled();
});

it.each(["success", "closing"])("cancels %s work when the owner changes", (phase) => {
	const callback = vi.fn();
	const replacement = vi.fn();
	const { result, rerender } = renderHook(({ owner }) => useAccountCompletion(owner), {
		initialProps: { owner: "first" },
	});
	const staleComplete = result.current.complete;
	act(() => result.current.complete(callback));
	if (phase === "closing") act(() => vi.advanceTimersByTime(ACCOUNT_COMPLETION_HOLD_MS));
	rerender({ owner: "second" });
	expect(result.current.phase).toBeNull();
	act(() => {
		staleComplete(callback);
		vi.runAllTimers();
	});
	expect(callback).not.toHaveBeenCalled();
	act(() => result.current.complete(replacement));
	act(() => vi.advanceTimersByTime(ACCOUNT_COMPLETION_HOLD_MS));
	act(() => vi.advanceTimersByTime(ACCOUNT_COMPLETION_CLOSE_MS));
	expect(replacement).toHaveBeenCalledOnce();
});

it.each([0, ACCOUNT_COMPLETION_HOLD_MS])(
	"cancels deferred callbacks on unmount after %i ms",
	(time) => {
		const callback = vi.fn();
		const { result, unmount } = renderHook(() => useAccountCompletion("request"));
		act(() => result.current.complete(callback));
		act(() => vi.advanceTimersByTime(time));
		unmount();
		act(() => vi.runAllTimers());
		expect(callback).not.toHaveBeenCalled();
	},
);

it("keeps standalone success visible without replaying it", () => {
	const callback = vi.fn();
	const { result } = renderHook(() => useAccountCompletion("request"));
	act(() => result.current.complete());
	act(() => {
		vi.runAllTimers();
		result.current.complete(callback);
	});
	expect(result.current.phase).toBe("success");
	expect(callback).not.toHaveBeenCalled();
});

it("holds reduced-motion success then completes without a closing phase", () => {
	vi.stubGlobal(
		"matchMedia",
		vi.fn(() => ({ matches: true })),
	);
	const callback = vi.fn();
	const { result } = renderHook(() => useAccountCompletion("request"));
	act(() => result.current.complete(callback));
	act(() => vi.advanceTimersByTime(ACCOUNT_COMPLETION_HOLD_MS));
	expect(result.current.phase).toBe("success");
	expect(callback).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
});

it.each([false, true])(
	"retains final success when the host throws (reduced motion: %s)",
	(reduced) => {
		vi.stubGlobal(
			"matchMedia",
			vi.fn(() => ({ matches: reduced })),
		);
		const callback = vi.fn(() => {
			throw new Error("Host dismissal failed");
		});
		const replay = vi.fn();
		const { result } = renderHook(() => useAccountCompletion("request"));
		act(() => result.current.complete(callback));
		act(() => vi.advanceTimersByTime(ACCOUNT_COMPLETION_HOLD_MS));
		act(() => vi.advanceTimersByTime(ACCOUNT_COMPLETION_CLOSE_MS));
		expect(result.current.phase).toBe("success");
		expect(callback).toHaveBeenCalledOnce();
		act(() => {
			result.current.complete(replay);
			vi.runAllTimers();
		});
		expect(callback).toHaveBeenCalledOnce();
		expect(replay).not.toHaveBeenCalled();
	},
);

it("can complete after StrictMode replays its mount lifecycle", () => {
	const callback = vi.fn();
	const { result } = renderHook(() => useAccountCompletion("request"), { wrapper: strictWrapper });
	act(() => result.current.complete(callback));
	act(() => vi.advanceTimersByTime(ACCOUNT_COMPLETION_HOLD_MS));
	act(() => vi.advanceTimersByTime(ACCOUNT_COMPLETION_CLOSE_MS));
	expect(callback).toHaveBeenCalledOnce();
});
