import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useAccountPopup } from "./use-account-popup";

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

it("focuses the current preview without navigating and preserves changed URL settings", () => {
	let href = new URL("/popup?mode=account&appearance=dark", window.location.href).href;
	const navigate = vi.fn((value: string) => {
		href = new URL(value, window.location.href).href;
	});
	const popup = {
		closed: false,
		focus: vi.fn(),
		location: {
			get href() {
				return href;
			},
			set href(value: string) {
				navigate(value);
			},
		},
	};
	const openWindow = vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
	const { result } = renderHook(useAccountPopup);
	act(() => result.current.open("/popup?mode=account&appearance=dark", "popup"));
	act(() => result.current.open("/popup?mode=account&appearance=dark", "popup", true));
	expect(navigate).not.toHaveBeenCalled();
	expect(popup.focus).toHaveBeenCalledTimes(2);
	expect(openWindow).toHaveBeenCalledTimes(1);

	act(() => result.current.open("/popup?mode=account&appearance=light", "popup", true));
	expect(navigate).toHaveBeenLastCalledWith("/popup?mode=account&appearance=light");
	act(() => result.current.open("/popup?mode=receive&appearance=light", "popup", true));
	expect(navigate).toHaveBeenLastCalledWith("/popup?mode=receive&appearance=light");
	expect(navigate).toHaveBeenCalledTimes(2);

	// The launcher focuses an open flow even if its default URL differs.
	act(() => result.current.open("/popup?mode=sign-in", "popup"));
	expect(navigate).toHaveBeenCalledTimes(2);
});

it("closes and forgets the current popup so the next sign-in starts a fresh flow", () => {
	const popup = { closed: false, focus: vi.fn(), close: vi.fn() };
	const nextPopup = { closed: false, focus: vi.fn(), close: vi.fn() };
	const openWindow = vi
		.spyOn(window, "open")
		.mockReturnValueOnce(popup as unknown as Window)
		.mockReturnValueOnce(nextPopup as unknown as Window);
	const { result } = renderHook(useAccountPopup);
	act(() => result.current.open("/popup?mode=sign-in", "popup"));
	expect(result.current.isOpen).toBe(true);
	act(() => result.current.close());
	expect(popup.close).toHaveBeenCalledOnce();
	expect(result.current.isOpen).toBe(false);
	act(() => result.current.close());
	expect(popup.close).toHaveBeenCalledOnce();
	act(() => result.current.open("/popup?mode=sign-in", "popup"));
	expect(openWindow).toHaveBeenCalledTimes(2);
	expect(nextPopup.focus).toHaveBeenCalledOnce();
	expect(result.current.isOpen).toBe(true);
});
