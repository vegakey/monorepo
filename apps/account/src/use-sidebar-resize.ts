import { VEGAKEY_BREAKPOINTS, VEGAKEY_GRID, VEGAKEY_SPACE } from "@vegakey/design-system";
import {
	type CSSProperties,
	type HTMLAttributes,
	type KeyboardEvent,
	type PointerEvent,
	useCallback,
	useLayoutEffect,
	useRef,
	useState,
} from "react";

export const ACCOUNT_SIDEBAR_LIMITS = {
	default: 240,
	collapsed: 80,
	min: 200,
	max: 400,
	mainMin: 400,
	desktopMin: VEGAKEY_BREAKPOINTS.navigation,
	step: Number.parseInt(VEGAKEY_GRID.unit, 10),
	largeStep: Number.parseInt(VEGAKEY_SPACE[4], 10),
} as const;

type Layout = { available: number; desktop: boolean; width: number; collapsed: boolean };
type Drag = { pointerId: number; x: number; width: number; target: HTMLDivElement };

function isDesktop(available: number) {
	return available > ACCOUNT_SIDEBAR_LIMITS.desktopMin;
}

function maximumWidth(available: number, desktop: boolean) {
	const { min, max, mainMin, step } = ACCOUNT_SIDEBAR_LIMITS;
	// Compact navigation does not consume a sidebar column. Retain its desktop width.
	if (!desktop) return max;
	return Math.max(min, Math.min(max, Math.floor((available - mainMin) / step) * step));
}

function clampWidth(width: number, available: number, desktop: boolean) {
	return Math.max(ACCOUNT_SIDEBAR_LIMITS.min, Math.min(maximumWidth(available, desktop), width));
}

function visibleWidth(layout: Layout) {
	return layout.collapsed ? ACCOUNT_SIDEBAR_LIMITS.collapsed : layout.width;
}

export function useSidebarResize() {
	const [container, setContainer] = useState<HTMLDivElement | null>(null);
	const containerRef = useCallback((node: HTMLDivElement | null) => setContainer(node), []);
	const dragRef = useRef<Drag | null>(null);
	const [dragging, setDragging] = useState(false);
	const [layout, setLayout] = useState<Layout>(() => ({
		available: window.innerWidth,
		collapsed: false,
		desktop: isDesktop(window.innerWidth),
		width: clampWidth(
			ACCOUNT_SIDEBAR_LIMITS.default,
			window.innerWidth,
			isDesktop(window.innerWidth),
		),
	}));
	// Events may follow an observer notification before React commits its render.
	const layoutRef = useRef(layout);
	const stopDrag = useCallback(() => {
		const drag = dragRef.current;
		dragRef.current = null;
		if (drag?.target.hasPointerCapture(drag.pointerId)) {
			drag.target.releasePointerCapture(drag.pointerId);
		}
		setDragging(false);
	}, []);

	useLayoutEffect(() => {
		if (!container) return;
		const frame = container;
		let disposed = false;
		function viewportResize() {
			stopDrag();
			const current = layoutRef.current;
			const desktop = isDesktop(window.innerWidth);
			const available = frame.getBoundingClientRect().width || window.innerWidth;
			const next = {
				...current,
				available,
				desktop,
				width: desktop ? clampWidth(current.width, available, desktop) : current.width,
			};
			layoutRef.current = next;
			setLayout(next);
		}
		viewportResize();
		let previousWidth = layoutRef.current.available;
		const observer = new ResizeObserver(([entry]) => {
			if (!entry || disposed) return;
			const available = entry.contentRect.width;
			if (previousWidth === available) return;
			previousWidth = available;
			stopDrag();
			const current = layoutRef.current;
			const next = {
				...current,
				available,
				width: current.desktop ? clampWidth(current.width, available, true) : current.width,
			};
			layoutRef.current = next;
			setLayout(next);
		});
		observer.observe(container);
		window.addEventListener("resize", viewportResize);
		return () => {
			disposed = true;
			observer.disconnect();
			window.removeEventListener("resize", viewportResize);
			stopDrag();
		};
	}, [container, stopDrag]);

	function resize(nextWidth: number) {
		const current = layoutRef.current;
		if (!current.desktop) return;
		const { step, min, collapsed } = ACCOUNT_SIDEBAR_LIMITS;
		const collapse = nextWidth < (min + collapsed) / 2;
		const next = {
			...current,
			collapsed: collapse,
			width: collapse
				? current.width
				: clampWidth(Math.round(nextWidth / step) * step, current.available, true),
		};
		layoutRef.current = next;
		setLayout(next);
	}

	function start(event: PointerEvent<HTMLDivElement>) {
		const current = layoutRef.current;
		if (!current.desktop || dragRef.current || event.button !== 0 || !event.isPrimary) return;
		event.preventDefault();
		event.currentTarget.focus();
		event.currentTarget.setPointerCapture(event.pointerId);
		dragRef.current = {
			pointerId: event.pointerId,
			x: event.clientX,
			width: visibleWidth(current),
			target: event.currentTarget,
		};
		setDragging(true);
	}

	function move(event: PointerEvent<HTMLDivElement>) {
		const drag = dragRef.current;
		if (!drag || drag.pointerId !== event.pointerId) return;
		resize(drag.width + event.clientX - drag.x);
	}

	function end(event: PointerEvent<HTMLDivElement>) {
		if (dragRef.current?.pointerId === event.pointerId) stopDrag();
	}

	function keyDown(event: KeyboardEvent<HTMLDivElement>) {
		const current = layoutRef.current;
		if (!current.desktop) return;
		const { step, largeStep, min, collapsed } = ACCOUNT_SIDEBAR_LIMITS;
		const delta = event.shiftKey ? largeStep : step;
		let next: number;
		if (event.key === "ArrowLeft")
			next = current.collapsed || current.width <= min ? collapsed : current.width - delta;
		else if (event.key === "ArrowRight")
			next = current.collapsed ? current.width : current.width + delta;
		else if (event.key === "Home") next = collapsed;
		else if (event.key === "End") next = maximumWidth(current.available, true);
		else if (event.key === "Enter") next = current.collapsed ? current.width : collapsed;
		else return;
		event.preventDefault();
		stopDrag();
		resize(next);
	}

	const enabled = layout.desktop;
	const separatorProps: HTMLAttributes<HTMLDivElement> = {
		role: "separator",
		"aria-label": "Resize account sidebar",
		"aria-orientation": "vertical" as const,
		"aria-disabled": !enabled,
		"aria-valuemin": ACCOUNT_SIDEBAR_LIMITS.collapsed,
		"aria-valuemax": maximumWidth(layout.available, enabled),
		"aria-valuenow": visibleWidth(layout),
		"aria-valuetext": layout.collapsed ? "Collapsed" : `${layout.width} pixels`,
		tabIndex: enabled ? 0 : -1,
		onPointerDown: start,
		onPointerMove: move,
		onPointerUp: end,
		onPointerCancel: end,
		onLostPointerCapture: end,
		onKeyDown: keyDown,
		onDoubleClick: () => {
			if (!layoutRef.current.desktop) return;
			stopDrag();
			resize(ACCOUNT_SIDEBAR_LIMITS.default);
		},
	};
	return {
		containerRef,
		cancelDrag: stopDrag,
		widthVariables: { "--account-sidebar-width": `${visibleWidth(layout)}px` } as CSSProperties,
		collapsed: layout.collapsed,
		desktop: layout.desktop,
		dragging,
		separatorProps,
	};
}
