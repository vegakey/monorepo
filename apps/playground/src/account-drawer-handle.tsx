import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, type PointerEvent, type RefObject } from "react";
import { accountDialogStyles as s } from "./account-preview-dialog.stylex";

export function AccountDrawerHandle({
	shellRef,
	onClose,
}: {
	shellRef: RefObject<HTMLDivElement | null>;
	onClose(): void;
}) {
	const gesture = useRef<{
		pointerId: number;
		startY: number;
		startedAt: number;
		distance: number;
	} | null>(null);
	const suppressClick = useRef(false);

	useEffect(() => {
		const shell = shellRef.current;
		return () => {
			shell?.style.removeProperty("--vegakey-drawer-drag-transform");
			shell?.style.removeProperty("transition");
		};
	}, [shellRef]);

	function reset() {
		gesture.current = null;
		const shell = shellRef.current;
		if (!shell) return;
		shell.style.removeProperty("transition");
		shell.style.removeProperty("--vegakey-drawer-drag-transform");
	}

	function start(event: PointerEvent<HTMLButtonElement>) {
		if (!event.isPrimary || event.button !== 0 || gesture.current || !shellRef.current) return;
		suppressClick.current = false;
		gesture.current = {
			pointerId: event.pointerId,
			startY: event.clientY,
			startedAt: event.timeStamp,
			distance: 0,
		};
		shellRef.current.style.animationName = "none";
		shellRef.current.style.transition = "none";
		event.currentTarget.setPointerCapture(event.pointerId);
	}

	function move(event: PointerEvent<HTMLButtonElement>) {
		const active = gesture.current;
		const shell = shellRef.current;
		if (!active || active.pointerId !== event.pointerId || !shell) return;
		active.distance = Math.max(0, event.clientY - active.startY);
		if (Math.abs(event.clientY - active.startY) > 4) suppressClick.current = true;
		shell.style.setProperty("--vegakey-drawer-drag-transform", `translateY(${active.distance}px)`);
	}

	function finish(event: PointerEvent<HTMLButtonElement>) {
		const active = gesture.current;
		if (!active || active.pointerId !== event.pointerId) return;
		const distance = Math.max(0, event.clientY - active.startY);
		const elapsed = Math.max(1, event.timeStamp - active.startedAt);
		const threshold = Math.min(96, (shellRef.current?.offsetHeight ?? 384) / 4);
		const dismiss = distance >= threshold || (distance >= 32 && distance / elapsed > 0.5);
		reset();
		if (event.currentTarget.hasPointerCapture(event.pointerId))
			event.currentTarget.releasePointerCapture(event.pointerId);
		if (dismiss) onClose();
	}

	return (
		<div {...stylex.props(s.handleSlot)}>
			<button
				type="button"
				aria-label="Dismiss drawer"
				{...stylex.props(s.handle)}
				onPointerDown={start}
				onPointerMove={move}
				onPointerUp={finish}
				onPointerCancel={() => {
					suppressClick.current = true;
					reset();
				}}
				onLostPointerCapture={() => {
					if (gesture.current) reset();
				}}
				onClick={(event) => {
					if (event.detail > 0 && suppressClick.current) {
						suppressClick.current = false;
						return;
					}
					onClose();
				}}
			>
				<span {...stylex.props(s.handleBar)} aria-hidden="true" />
			</button>
		</div>
	);
}
