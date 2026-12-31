// Adapted from the local Halfspan design-system source. See HALFSPAN_SOURCE.txt for provenance.
import { useControlStyles } from "../theme";
import * as stylex from "@stylexjs/stylex";
import { type KeyboardEvent, useLayoutEffect, useRef } from "react";

import type { XStyle } from "../styled-props";
import { pillSwitcherStyles as styles } from "./vegakey-pill-switcher.stylex";

export interface VegakeyPillSwitcherOption<Value extends string> {
	readonly controls?: string | undefined;
	readonly disabled?: boolean | undefined;
	readonly id?: string | undefined;
	readonly label: string;
	readonly value: Value;
}

export interface VegakeyPillSwitcherProps<Value extends string> {
	readonly xstyle?: XStyle | undefined;
	readonly optionXstyle?: XStyle | undefined;
	readonly ariaLabel: string;
	readonly onValueChange?: ((value: Value) => void) | undefined;
	readonly options: readonly VegakeyPillSwitcherOption<Value>[];
	readonly role?: "group" | "tablist" | undefined;
	readonly value: Value;
}

export function VegakeyPillSwitcher<Value extends string>({
	xstyle,
	optionXstyle,
	ariaLabel,
	onValueChange,
	options,
	role = "group",
	value,
}: VegakeyPillSwitcherProps<Value>) {
	const controls = useControlStyles();
	const rootRef = useRef<HTMLDivElement>(null);
	const selectionRef = useRef<HTMLSpanElement>(null);
	const positionedRef = useRef(false);
	const animationIntentRef = useRef(false);
	const tablist = role === "tablist";

	useLayoutEffect(() => {
		const root = rootRef.current;
		const selection = selectionRef.current;
		const selected = root?.querySelector<HTMLElement>("[data-vegakey-pill-active]");
		if (!root || !selection || !selected) return;
		const position = (animate: boolean) => {
			const selectedStyle = getComputedStyle(selected);
			const width = selected.offsetWidth;
			selection.toggleAttribute("data-animate", positionedRef.current && animate && width > 0);
			selection.style.width = `${width}px`;
			selection.style.height = `${selected.offsetHeight}px`;
			selection.style.borderRadius = selectedStyle.borderRadius;
			selection.style.setProperty("corner-shape", selectedStyle.getPropertyValue("corner-shape"));
			selection.style.opacity = width > 0 ? "1" : "0";
			selection.style.transform = `translate3d(${selected.offsetLeft}px, ${selected.offsetTop - selection.offsetTop}px, 0)`;
			positionedRef.current = width > 0;
		};
		position(animationIntentRef.current);
		animationIntentRef.current = false;
		const observer = new ResizeObserver(() => position(false));
		observer.observe(root);
		observer.observe(selected);
		return () => observer.disconnect();
	}, [value]);

	const select = (nextValue: Value, animate: boolean) => {
		animationIntentRef.current = animate;
		if (nextValue !== value) onValueChange?.(nextValue);
	};

	const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
		const enabledIndices = options.flatMap((option, optionIndex) =>
			option.disabled ? [] : [optionIndex],
		);
		if (!enabledIndices.length) return;
		const currentIndex = enabledIndices.indexOf(index);
		let nextIndex: number | undefined;
		if (event.key === "ArrowRight")
			nextIndex = enabledIndices[(currentIndex + 1) % enabledIndices.length];
		if (event.key === "ArrowLeft")
			nextIndex =
				enabledIndices[(currentIndex - 1 + enabledIndices.length) % enabledIndices.length];
		if (event.key === "Home") nextIndex = enabledIndices[0];
		if (event.key === "End") nextIndex = enabledIndices[enabledIndices.length - 1];
		if (nextIndex === undefined) return;
		event.preventDefault();
		const option = options[nextIndex];
		if (!option) return;
		rootRef.current
			?.querySelectorAll<HTMLButtonElement>("[data-vegakey-pill-option]")
			.item(nextIndex)
			.focus();
		select(option.value, false);
	};

	return (
		<div
			{...stylex.props(styles.root, xstyle)}
			aria-label={ariaLabel}
			data-vegakey-pill-switcher=""
			ref={rootRef}
			role={role}
		>
			<span {...stylex.props(styles.selection)} aria-hidden="true" ref={selectionRef} />
			{options.map((option, index) => {
				const active = option.value === value;
				return (
					<button
						{...stylex.props(
							controls.button,
							styles.option,
							active && styles.active,
							option.disabled && styles.disabled,
							optionXstyle,
						)}
						aria-controls={tablist ? option.controls : undefined}
						aria-pressed={tablist ? undefined : active}
						aria-selected={tablist ? active : undefined}
						data-vegakey-pill-active={active ? "" : undefined}
						data-vegakey-pill-option=""
						disabled={option.disabled}
						id={tablist ? option.id : undefined}
						key={option.value}
						onClick={(event) => select(option.value, event.detail > 0)}
						onKeyDown={(event) => handleKeyDown(event, index)}
						role={tablist ? "tab" : undefined}
						tabIndex={tablist ? (active ? 0 : -1) : undefined}
						type="button"
					>
						{option.label}
					</button>
				);
			})}
		</div>
	);
}
