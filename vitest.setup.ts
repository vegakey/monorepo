import "@testing-library/jest-dom/vitest";
import { configure } from "@testing-library/react";

configure({ asyncUtilTimeout: 5_000 });

// Glass surfaces observe browser layout. JSDOM has no layout or ResizeObserver;
// browser tests cover the actual measurements and material rendering.
if (typeof window !== "undefined" && typeof window.ResizeObserver === "undefined") {
	class ResizeObserverMock {
		observe() {}
		unobserve() {}
		disconnect() {}
	}
	Object.defineProperty(window, "ResizeObserver", {
		configurable: true,
		value: ResizeObserverMock,
	});
}

// Base UI dispatches PointerEvent instances to keep keyboard, mouse, and touch
// activation behavior aligned. JSDOM does not currently provide the constructor.
if (typeof window !== "undefined" && typeof window.PointerEvent === "undefined") {
	Object.defineProperty(window, "PointerEvent", {
		configurable: true,
		value: MouseEvent,
	});
}

// Motion-aware controls query reduced-motion preferences. JSDOM does not
// currently provide matchMedia, so dashboard component tests need a stable
// no-preference implementation.
if (typeof window !== "undefined" && typeof window.matchMedia === "undefined") {
	Object.defineProperty(window, "matchMedia", {
		configurable: true,
		value: (query: string): MediaQueryList => ({
			addEventListener: () => undefined,
			addListener: () => undefined,
			dispatchEvent: () => false,
			matches: false,
			media: query,
			onchange: null,
			removeEventListener: () => undefined,
			removeListener: () => undefined,
		}),
	});
}

// Base UI's Scroll Area waits for subtree animations before recomputing its
// thumb. JSDOM does not implement the Web Animations query API.
if (
	typeof HTMLElement !== "undefined" &&
	typeof HTMLElement.prototype.getAnimations === "undefined"
) {
	Object.defineProperty(HTMLElement.prototype, "getAnimations", {
		configurable: true,
		value: () => [],
	});
}

// JSDOM does not expose DOMMatrixReadOnly. Canvas libraries use m22 to read
// the viewport scale while measuring draggable nodes.
if (typeof window !== "undefined" && typeof window.DOMMatrixReadOnly === "undefined") {
	class DOMMatrixReadOnlyMock {
		readonly m22: number;

		constructor(transform = "") {
			const scale = /scale\(([^)]+)\)/.exec(transform)?.[1];
			this.m22 = scale ? Number(scale) : 1;
		}
	}

	Object.defineProperty(window, "DOMMatrixReadOnly", {
		configurable: true,
		value: DOMMatrixReadOnlyMock,
	});
}
