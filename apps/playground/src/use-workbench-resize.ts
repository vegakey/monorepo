import {
	type CSSProperties,
	type KeyboardEvent,
	type PointerEvent,
	useCallback,
	useLayoutEffect,
	useRef,
	useState,
} from "react";

export const WORKBENCH_PANE_LIMITS = {
	min: 240,
	max: 480,
	default: 416,
	previewMin: 320,
	desktopMin: 1200,
	step: 8,
	largeStep: 32,
} as const;
type Pane = "configuration" | "integration";
type Widths = Record<Pane, number>;
type Drag = {
	side: Pane;
	pointerId: number;
	x: number;
	width: number;
	target: HTMLDivElement;
};

function defaultWidths(): Widths {
	const value = WORKBENCH_PANE_LIMITS.default;
	return { configuration: value, integration: value };
}

function maximumWidth(available: number): number {
	const { min, max, previewMin } = WORKBENCH_PANE_LIMITS;
	// Reserve the same clear space on both sides of the viewport-centered preview.
	return Math.max(min, Math.min(max, Math.floor((available - previewMin) / 2)));
}

function clampWidths(widths: Widths, available: number): Widths {
	const max = maximumWidth(available);
	const clamp = (width: number) => Math.max(WORKBENCH_PANE_LIMITS.min, Math.min(max, width));
	return { configuration: clamp(widths.configuration), integration: clamp(widths.integration) };
}

export function useWorkbenchResize() {
	const containerRef = useRef<HTMLDivElement>(null);
	const dragRef = useRef<Drag | null>(null);
	const availableRef = useRef(window.innerWidth);
	const [dragSide, setDragSide] = useState<Pane | null>(null);
	const [layout, setLayout] = useState(() => ({
		available: window.innerWidth,
		widths: defaultWidths(),
	}));
	const stopDrag = useCallback(() => {
		const drag = dragRef.current;
		dragRef.current = null;
		if (drag?.target.hasPointerCapture(drag.pointerId)) {
			drag.target.releasePointerCapture(drag.pointerId);
		}
		setDragSide(null);
	}, []);

	useLayoutEffect(() => {
		const container = containerRef.current;
		if (!container) return;
		const observer = new ResizeObserver(([entry]) => {
			if (!entry) return;
			const available = Math.round(entry.contentRect.width);
			if (available === availableRef.current) return;
			availableRef.current = available;
			stopDrag();
			setLayout((current) => {
				if (current.available === available) return current;
				return {
					available,
					widths:
						available >= WORKBENCH_PANE_LIMITS.desktopMin
							? clampWidths(current.widths, available)
							: current.widths,
				};
			});
		});
		observer.observe(container);
		return () => {
			observer.disconnect();
			const drag = dragRef.current;
			dragRef.current = null;
			if (drag?.target.hasPointerCapture(drag.pointerId)) {
				drag.target.releasePointerCapture(drag.pointerId);
			}
		};
	}, [stopDrag]);

	const maximum = () => maximumWidth(layout.available);
	const resize = (side: Pane, next: number) => {
		setLayout((current) => {
			const max = maximumWidth(current.available);
			const width = Math.round(Math.max(WORKBENCH_PANE_LIMITS.min, Math.min(max, next)));
			return { ...current, widths: { ...current.widths, [side]: width } };
		});
	};
	function start(side: Pane, event: PointerEvent<HTMLDivElement>) {
		if (
			layout.available < WORKBENCH_PANE_LIMITS.desktopMin ||
			event.button !== 0 ||
			!event.isPrimary
		)
			return;
		stopDrag();
		event.preventDefault();
		event.currentTarget.focus();
		event.currentTarget.setPointerCapture(event.pointerId);
		dragRef.current = {
			side,
			pointerId: event.pointerId,
			x: event.clientX,
			width: layout.widths[side],
			target: event.currentTarget,
		};
		setDragSide(side);
	}
	function move(event: PointerEvent<HTMLDivElement>) {
		const drag = dragRef.current;
		if (!drag || drag.pointerId !== event.pointerId) return;
		resize(
			drag.side,
			drag.width + (event.clientX - drag.x) * (drag.side === "configuration" ? 1 : -1),
		);
	}
	function end(event: PointerEvent<HTMLDivElement>) {
		if (dragRef.current?.pointerId === event.pointerId) stopDrag();
	}
	function keyDown(side: Pane, event: KeyboardEvent<HTMLDivElement>) {
		const step = event.shiftKey ? WORKBENCH_PANE_LIMITS.largeStep : WORKBENCH_PANE_LIMITS.step;
		const direction = side === "configuration" ? 1 : -1;
		let next: number;
		if (event.key === "ArrowLeft") next = layout.widths[side] - step * direction;
		else if (event.key === "ArrowRight") next = layout.widths[side] + step * direction;
		else if (event.key === "Home") next = WORKBENCH_PANE_LIMITS.min;
		else if (event.key === "End") next = maximum();
		else return;
		event.preventDefault();
		stopDrag();
		resize(side, next);
	}
	const widthVariables = {
		"--configuration-pane-width": `${layout.widths.configuration}px`,
		"--integration-pane-width": `${layout.widths.integration}px`,
	} as CSSProperties;
	return {
		containerRef,
		widthVariables,
		dragSide,
		separator: (side: Pane) => ({
			"aria-valuemin": WORKBENCH_PANE_LIMITS.min,
			"aria-valuemax": maximum(),
			"aria-valuenow": layout.widths[side],
			onPointerDown: (event: PointerEvent<HTMLDivElement>) => start(side, event),
			onPointerMove: move,
			onPointerUp: end,
			onPointerCancel: end,
			onLostPointerCapture: end,
			onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => keyDown(side, event),
			onDoubleClick: () => {
				stopDrag();
				resize(side, defaultWidths()[side]);
			},
		}),
	};
}
