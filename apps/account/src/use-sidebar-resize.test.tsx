import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSidebarResize } from "./use-sidebar-resize";

class ResizeObserverMock {
	static instances: ResizeObserverMock[] = [];
	private target?: Element;
	readonly disconnect = vi.fn();

	constructor(private readonly callback: ResizeObserverCallback) {
		ResizeObserverMock.instances.push(this);
	}

	observe(target: Element) {
		this.target = target;
	}

	unobserve() {}

	resize(width: number, height = 800) {
		this.callback(
			[{ target: this.target, contentRect: { width, height } } as ResizeObserverEntry],
			this as unknown as ResizeObserver,
		);
	}
}

class TestPointerEvent extends MouseEvent {
	readonly pointerId: number;
	readonly isPrimary: boolean;

	constructor(type: string, init: PointerEventInit = {}) {
		super(type, init);
		this.pointerId = init.pointerId ?? 1;
		this.isPrimary = init.isPrimary ?? true;
	}
}

function Harness({ page = "Account", visible = true }: { page?: string; visible?: boolean }) {
	const { containerRef, widthVariables, dragging, separatorProps, cancelDrag } = useSidebarResize();
	if (!visible) return <p>Sign in</p>;
	return (
		<div ref={containerRef} style={widthVariables} data-testid="container">
			<div {...separatorProps} />
			<output data-testid="dragging">{String(dragging)}</output>
			<button onClick={cancelDrag}>Cancel resize</button>
			<p>{page}</p>
		</div>
	);
}

function setup(width = 1024) {
	const view = render(<Harness />);
	const separator = screen.getByRole("separator");
	const captures = new Set<number>();
	const setPointerCapture = vi.fn((pointerId: number) => captures.add(pointerId));
	const releasePointerCapture = vi.fn((pointerId: number) => {
		captures.delete(pointerId);
		fireEvent.lostPointerCapture(separator, { pointerId });
	});
	Object.assign(separator, {
		setPointerCapture,
		releasePointerCapture,
		hasPointerCapture: (pointerId: number) => captures.has(pointerId),
	});
	const observer = ResizeObserverMock.instances.at(-1)!;
	act(() => observer.resize(width));
	return { ...view, separator, observer, captures, setPointerCapture, releasePointerCapture };
}

function expectWidth(width: number, maximum = 400) {
	expect(screen.getByTestId("container").style.getPropertyValue("--account-sidebar-width")).toBe(
		`${width}px`,
	);
	const separator = screen.getByRole("separator");
	expect(separator).toHaveAttribute("aria-valuenow", String(width));
	expect(separator).toHaveAttribute("aria-valuemin", "80");
	expect(separator).toHaveAttribute("aria-valuemax", String(maximum));
	expect(width).toBeGreaterThanOrEqual(80);
	expect(width).toBeLessThanOrEqual(maximum);
}

function expectDragging(value: boolean) {
	expect(screen.getByTestId("dragging")).toHaveTextContent(String(value));
}

function viewportResize(width: number) {
	vi.stubGlobal("innerWidth", width);
	fireEvent(window, new Event("resize"));
}

beforeEach(() => {
	ResizeObserverMock.instances = [];
	vi.stubGlobal("ResizeObserver", ResizeObserverMock);
	vi.stubGlobal("PointerEvent", TestPointerEvent);
	vi.stubGlobal("innerWidth", 1024);
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("useSidebarResize", () => {
	it("starts with the default width and an accessible desktop separator", () => {
		const { separator } = setup();
		expectWidth(240);
		expectDragging(false);
		expect(separator).toHaveAccessibleName("Resize account sidebar");
		expect(separator).toHaveAttribute("aria-orientation", "vertical");
		expect(separator).toHaveAttribute("aria-disabled", "false");
		expect(separator).toHaveAttribute("tabindex", "0");
	});

	it("supports small and shifted keyboard steps, bounds and reset", () => {
		const { separator } = setup(779);
		fireEvent.keyDown(separator, { key: "ArrowRight" });
		expectWidth(248, 376);
		fireEvent.keyDown(separator, { key: "ArrowRight", shiftKey: true });
		expectWidth(280, 376);
		fireEvent.keyDown(separator, { key: "ArrowLeft", shiftKey: true });
		expectWidth(248, 376);
		fireEvent.keyDown(separator, { key: "ArrowLeft" });
		expectWidth(240, 376);
		fireEvent.keyDown(separator, { key: "Home" });
		fireEvent.keyDown(separator, { key: "ArrowLeft" });
		expectWidth(80, 376);
		fireEvent.keyDown(separator, { key: "End" });
		fireEvent.keyDown(separator, { key: "ArrowRight" });
		expectWidth(376, 376);
		fireEvent.doubleClick(separator);
		expectWidth(240, 376);
		const event = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
		fireEvent(separator, event);
		expect(event.defaultPrevented).toBe(false);
		expectWidth(240, 376);
	});

	it("snaps pointer widths to the grid and clamps both ends", () => {
		const { separator, captures, releasePointerCapture } = setup();
		fireEvent.pointerDown(separator, { pointerId: 7, clientX: 100, button: 0, isPrimary: true });
		expect(separator).toHaveFocus();
		expectDragging(true);
		expect(captures.has(7)).toBe(true);
		fireEvent.pointerMove(separator, { pointerId: 7, clientX: 111 });
		expectWidth(248);
		fireEvent.pointerMove(separator, { pointerId: 7, clientX: 112 });
		expectWidth(256);
		fireEvent.pointerMove(separator, { pointerId: 7, clientX: -100 });
		expectWidth(80);
		fireEvent.pointerMove(separator, { pointerId: 7, clientX: 1000 });
		expectWidth(400);
		fireEvent.pointerUp(separator, { pointerId: 7 });
		expectDragging(false);
		expect(releasePointerCapture).toHaveBeenCalledExactlyOnceWith(7);
		expect(captures.size).toBe(0);
	});

	it("collapses below the drawer threshold and expands within the same captured drag", () => {
		const { separator, captures } = setup();
		fireEvent.pointerDown(separator, { pointerId: 1, clientX: 240 });
		fireEvent.pointerMove(separator, { pointerId: 1, clientX: 144 });
		expectWidth(200);
		fireEvent.pointerMove(separator, { pointerId: 1, clientX: 136 });
		expectWidth(80);
		expect(separator).toHaveAttribute("aria-valuetext", "Collapsed");
		expectDragging(true);
		expect(captures.has(1)).toBe(true);
		fireEvent.pointerMove(separator, { pointerId: 1, clientX: 272 });
		expectWidth(272);
		fireEvent.pointerUp(separator, { pointerId: 1 });
		fireEvent.keyDown(separator, { key: "Enter" });
		expectWidth(80);
		fireEvent.keyDown(separator, { key: "Enter" });
		expectWidth(272);
		fireEvent.keyDown(separator, { key: "Home" });
		fireEvent.keyDown(separator, { key: "ArrowRight" });
		expectWidth(272);
		for (let step = 0; step < 10; step++) fireEvent.keyDown(separator, { key: "ArrowLeft" });
		expectWidth(80);
		fireEvent.keyDown(separator, { key: "ArrowRight" });
		expectWidth(200);
	});

	it("ignores nonprimary buttons and pointers without replacing an active pointer", () => {
		const { separator, setPointerCapture } = setup();
		fireEvent.pointerDown(separator, { pointerId: 1, button: 2, isPrimary: true });
		fireEvent.pointerDown(separator, { pointerId: 2, button: 0, isPrimary: false });
		expectDragging(false);
		expect(setPointerCapture).not.toHaveBeenCalled();
		fireEvent.pointerDown(separator, { pointerId: 3, clientX: 100 });
		fireEvent.pointerDown(separator, { pointerId: 4, clientX: 200 });
		fireEvent.pointerMove(separator, { pointerId: 4, clientX: 300 });
		fireEvent.pointerUp(separator, { pointerId: 4 });
		fireEvent.pointerCancel(separator, { pointerId: 4 });
		fireEvent.lostPointerCapture(separator, { pointerId: 4 });
		expectWidth(240);
		expectDragging(true);
		expect(setPointerCapture).toHaveBeenCalledExactlyOnceWith(3);
		fireEvent.pointerMove(separator, { pointerId: 3, clientX: 132 });
		expectWidth(272);
		fireEvent.pointerUp(separator, { pointerId: 3 });
		expectDragging(false);
	});

	it.each(["pointerCancel", "lostPointerCapture"] as const)(
		"cleans up %s and ignores stale events after a successor drag starts",
		(event) => {
			const { separator, captures, releasePointerCapture } = setup();
			fireEvent.pointerDown(separator, { pointerId: 1, clientX: 100 });
			fireEvent.pointerMove(separator, { pointerId: 1, clientX: 132 });
			if (event === "lostPointerCapture") captures.delete(1);
			fireEvent[event](separator, { pointerId: 1 });
			expectDragging(false);
			expect(captures.size).toBe(0);
			expect(releasePointerCapture).toHaveBeenCalledTimes(event === "pointerCancel" ? 1 : 0);
			fireEvent.pointerMove(separator, { pointerId: 1, clientX: 500 });
			expectWidth(272);
			fireEvent.pointerDown(separator, { pointerId: 2, clientX: 200 });
			fireEvent.lostPointerCapture(separator, { pointerId: 1 });
			fireEvent.pointerUp(separator, { pointerId: 1 });
			expectDragging(true);
			fireEvent.pointerMove(separator, { pointerId: 2, clientX: 208 });
			expectWidth(280);
		},
	);

	it("releases pointer capture before keyboard changes and double-click resets", () => {
		const { separator, releasePointerCapture } = setup();
		fireEvent.pointerDown(separator, { pointerId: 1, clientX: 100 });
		fireEvent.keyDown(separator, { key: "End" });
		expectDragging(false);
		expectWidth(400);
		fireEvent.pointerMove(separator, { pointerId: 1, clientX: 108 });
		expectWidth(400);
		fireEvent.pointerDown(separator, { pointerId: 2, clientX: 100 });
		fireEvent.doubleClick(separator);
		expectDragging(false);
		expectWidth(240);
		expect(releasePointerCapture.mock.calls).toEqual([[1], [2]]);
	});

	it("floors the available maximum to the grid and cancels dragging on container resize", () => {
		const { separator, observer, releasePointerCapture } = setup();
		fireEvent.keyDown(separator, { key: "End" });
		fireEvent.pointerDown(separator, { pointerId: 1, clientX: 100 });
		act(() => observer.resize(799.9));
		expectWidth(392, 392);
		expectDragging(false);
		expect(releasePointerCapture).toHaveBeenCalledExactlyOnceWith(1);
		fireEvent.pointerMove(separator, { pointerId: 1, clientX: 92 });
		expectWidth(392, 392);
		act(() => observer.resize(721));
		expectWidth(320, 320);
		fireEvent.pointerDown(separator, { pointerId: 2, clientX: 100 });
		act(() => observer.resize(721, 600));
		expectDragging(true);
		viewportResize(721);
		expectDragging(false);
		expect(releasePointerCapture).toHaveBeenLastCalledWith(2);
	});

	it("disables every compact interaction, cancels capture and restores the prior desktop width", () => {
		const { separator, observer, setPointerCapture, releasePointerCapture } = setup();
		fireEvent.keyDown(separator, { key: "End" });
		fireEvent.pointerDown(separator, { pointerId: 1, clientX: 100 });
		viewportResize(720);
		act(() => observer.resize(720));
		expectDragging(false);
		expect(releasePointerCapture).toHaveBeenCalledExactlyOnceWith(1);
		expect(separator).toHaveAttribute("aria-disabled", "true");
		expect(separator).toHaveAttribute("tabindex", "-1");
		fireEvent.pointerMove(separator, { pointerId: 1, clientX: 0 });
		fireEvent.pointerDown(separator, { pointerId: 2, clientX: 0 });
		fireEvent.keyDown(separator, { key: "Home" });
		fireEvent.doubleClick(separator);
		expectWidth(400);
		expectDragging(false);
		expect(setPointerCapture).toHaveBeenCalledTimes(1);
		viewportResize(360);
		act(() => observer.resize(360));
		expectWidth(400);
		viewportResize(1024);
		act(() => observer.resize(1024));
		expectWidth(400);
		expect(separator).toHaveAttribute("aria-disabled", "false");
		expect(separator).toHaveAttribute("tabindex", "0");
		viewportResize(720);
		act(() => observer.resize(720));
		viewportResize(721);
		act(() => observer.resize(721));
		expectWidth(320, 320);
	});

	it("uses the viewport breakpoint when the frame is narrowed by a scrollbar", () => {
		vi.stubGlobal("innerWidth", 721);
		const { separator } = setup(706);
		expect(separator).toHaveAttribute("aria-disabled", "false");
		fireEvent.keyDown(separator, { key: "End" });
		expectWidth(304, 304);
	});

	it("observes a frame that mounts after authentication and allows explicit cancellation", () => {
		const view = render(<Harness visible={false} />);
		expect(ResizeObserverMock.instances).toHaveLength(0);
		view.rerender(<Harness />);
		const separator = screen.getByRole("separator");
		const capture = new Set<number>();
		Object.assign(separator, {
			setPointerCapture: (id: number) => capture.add(id),
			hasPointerCapture: (id: number) => capture.has(id),
			releasePointerCapture: (id: number) => capture.delete(id),
		});
		const observer = ResizeObserverMock.instances.at(-1)!;
		act(() => observer.resize(779));
		fireEvent.keyDown(separator, { key: "End" });
		expectWidth(376, 376);
		fireEvent.pointerDown(separator, { pointerId: 1, clientX: 100 });
		fireEvent.click(screen.getByRole("button", { name: "Cancel resize" }));
		expectDragging(false);
		expect(capture.size).toBe(0);
		fireEvent.pointerMove(separator, { pointerId: 1, clientX: 0 });
		expectWidth(376, 376);
		fireEvent.pointerDown(separator, { pointerId: 2, clientX: 100 });
		view.rerender(<Harness visible={false} />);
		expect(observer.disconnect).toHaveBeenCalledOnce();
		expect(capture.size).toBe(0);
		view.rerender(<Harness />);
		expectDragging(false);
		expect(ResizeObserverMock.instances).toHaveLength(2);
		act(() => ResizeObserverMock.instances.at(-1)!.resize(779));
		expectWidth(376, 376);
		act(() => observer.resize(600));
		expectWidth(376, 376);
	});

	it("releases capture and disconnects its observer on unmount", () => {
		const { separator, observer, captures, releasePointerCapture, unmount } = setup();
		fireEvent.pointerDown(separator, { pointerId: 8, clientX: 100 });
		unmount();
		expect(captures.size).toBe(0);
		expect(releasePointerCapture).toHaveBeenCalledExactlyOnceWith(8);
		expect(observer.disconnect).toHaveBeenCalledOnce();
	});

	it("retains the width when the page changes without remounting the shell", () => {
		const { separator, rerender } = setup();
		fireEvent.keyDown(separator, { key: "ArrowRight", shiftKey: true });
		rerender(<Harness page="Wallets" />);
		expect(screen.getByText("Wallets")).toBeInTheDocument();
		expectWidth(272);
	});
});
