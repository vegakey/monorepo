// Adapted from the local Halfspan design-system source. See HALFSPAN_SOURCE.txt for provenance.
"use client";
import { useControlStyles } from "../theme";

import { Select } from "@base-ui/react/select";
import * as stylex from "@stylexjs/stylex";
import { useCallback, useState } from "react";
import { styledProps, type StyledProps } from "../styled-props";

import { ChevronDownIcon, type CentralIconComponent } from "../../icons";
import { CheckIcon as CustomCopyCheckIcon } from "../../icons";
import { VegakeyControlSurface } from "../control-surface/vegakey-control-surface";
import type {
	VegakeyControlShape,
	VegakeyControlMaterial,
} from "../control-surface/vegakey-control-surface";
import { glassSurfaceStyles } from "../glass-surface/vegakey-glass-surface.stylex";
import {
	vegakeySelectMenuStyles as menuStyles,
	vegakeySelectStyles,
} from "./vegakey-select.stylex";
import { useVegakeyTheme, useSelectPopupStyle } from "../theme";

export interface VegakeySelectOption<Value extends string> {
	readonly disabled?: boolean | undefined;
	readonly icon?: CentralIconComponent | undefined;
	readonly label: string;
	readonly value: Value;
}

export interface VegakeySelectProps<Value extends string> extends StyledProps {
	readonly "aria-label"?: string | undefined;
	readonly "aria-labelledby"?: string | undefined;
	readonly chevronSize?: number | undefined;
	readonly disabled?: boolean | undefined;
	readonly icon?: CentralIconComponent | undefined;
	readonly material?: VegakeyControlMaterial | undefined;
	readonly maxVisibleOptions?: number | undefined;
	readonly id: string;
	readonly name?: string | undefined;
	readonly required?: boolean | undefined;
	readonly onValueChange: (value: Value) => void;
	readonly options: readonly VegakeySelectOption<Value>[];
	readonly placeholder?: string | undefined;
	readonly popupXstyle?: StyledProps["xstyle"];
	readonly portalContainer?: HTMLElement | ShadowRoot | null | undefined;
	readonly shape?: VegakeyControlShape | undefined;
	readonly size?: "compact" | "default" | undefined;
	readonly theme?: "dark" | "light" | undefined;
	readonly title?: string | undefined;
	readonly value: Value;
}

export function VegakeySelect<Value extends string>({
	"aria-label": ariaLabel,
	"aria-labelledby": ariaLabelledBy,
	chevronSize = 16,
	disabled = false,
	icon,
	material = "recessed",
	maxVisibleOptions,
	id,
	name,
	required,
	onValueChange,
	options,
	placeholder,
	popupXstyle: customPopupXstyle,
	portalContainer,
	shape = "continuous",
	size = "default",
	xstyle,
	className,
	style,
	theme,
	title,
	value,
}: VegakeySelectProps<Value>) {
	const controls = useControlStyles();
	const inheritedTheme = useVegakeyTheme();
	const popupXstyle = useSelectPopupStyle();
	const [instant, setInstant] = useState(false);
	const [dialogContainer, setDialogContainer] = useState<HTMLElement | null>(null);
	const setTrigger = useCallback((element: HTMLElement | null) => {
		// Keep menus inside their dialog's focus boundary and stacking context.
		setDialogContainer(element?.closest<HTMLElement>('dialog, [role="dialog"]') ?? null);
	}, []);
	const selectedOption = options.find((option) => option.value === value);
	const SelectedIcon = selectedOption?.icon ?? icon;
	return (
		<Select.Root
			disabled={disabled}
			id={id}
			items={options}
			name={name}
			required={required}
			onOpenChange={(_, details) => setInstant(details.event.type.startsWith("key"))}
			onValueChange={(nextValue) => {
				if (nextValue !== null) onValueChange(nextValue);
			}}
			value={value}
		>
			<Select.Trigger
				ref={setTrigger}
				{...styledProps(
					[
						controls.host,
						controls.button,
						controls.select,
						vegakeySelectStyles.trigger,
						size === "compact" && vegakeySelectStyles.triggerCompact,
						xstyle,
					],
					className,
					style,
				)}
				aria-label={ariaLabel}
				aria-labelledby={ariaLabelledBy}
				data-vegakey-control-host=""
				data-vegakey-control-shape={shape}
				data-vegakey-select-trigger=""
				title={title}
				type="button"
			>
				<VegakeyControlSurface
					inheritRadius={shape === "continuous"}
					material={material}
					shape={shape}
				/>
				<Select.Value {...stylex.props(vegakeySelectStyles.value)}>
					{() => (
						<span {...stylex.props(vegakeySelectStyles.optionContent)}>
							{SelectedIcon ? (
								<SelectedIcon
									aria-hidden="true"
									size={16}
									{...stylex.props(vegakeySelectStyles.optionIcon)}
								/>
							) : null}
							<span {...stylex.props(vegakeySelectStyles.valueLabel)}>
								{selectedOption?.label ?? (value || placeholder)}
							</span>
						</span>
					)}
				</Select.Value>
				<Select.Icon {...stylex.props(vegakeySelectStyles.triggerIcon)}>
					<ChevronDownIcon aria-hidden="true" size={chevronSize} />
				</Select.Icon>
			</Select.Trigger>
			<Select.Portal
				container={portalContainer === undefined ? (dialogContainer ?? undefined) : portalContainer}
			>
				<Select.Positioner
					align="start"
					{...stylex.props(menuStyles.positioner)}
					alignItemWithTrigger={false}
					collisionPadding={8}
					positionMethod="fixed"
					side="bottom"
					sideOffset={8}
				>
					<Select.Popup
						{...stylex.props(controls.menuPopup, popupXstyle)}
						className={(state) =>
							stylex.props(
								controls.menuPopup,
								popupXstyle,
								glassSurfaceStyles.base,
								glassSurfaceStyles.strong,
								glassSurfaceStyles.menu,
								menuStyles.popup,
								customPopupXstyle,
								(state.transitionStatus === "starting" || state.transitionStatus === "ending") &&
									menuStyles.transitioning,
								instant && menuStyles.instant,
							).className
						}
						data-vegakey-design-system=""
						data-vegakey-glass-surface=""
						data-vegakey-glass-material="strong"
						data-vegakey-menu-shell=""
						data-vegakey-select-popup=""
						data-vegakey-theme={theme ?? inheritedTheme}
					>
						<Select.List
							{...stylex.props(
								menuStyles.list,
								maxVisibleOptions !== undefined &&
									menuStyles.listMaxHeight(
										`calc(${maxVisibleOptions} * var(--vegakey-space-5) + ${maxVisibleOptions - 1} * var(--vegakey-space-half))`,
									),
							)}
						>
							{options.map((option) => {
								const OptionIcon = option.icon;
								return (
									<Select.Item
										key={option.value}
										{...stylex.props(controls.menuRow)}
										className={(state) =>
											stylex.props(
												controls.menuRow,
												menuStyles.item,
												state.highlighted && menuStyles.itemHighlighted,
												state.selected && menuStyles.itemSelected,
												state.disabled && menuStyles.itemDisabled,
											).className
										}
										data-vegakey-menu-row=""
										disabled={option.disabled}
										value={option.value}
									>
										<Select.ItemText>
											<span {...stylex.props(vegakeySelectStyles.optionContent)}>
												{OptionIcon ? (
													<OptionIcon
														aria-hidden="true"
														size={16}
														{...stylex.props(vegakeySelectStyles.optionIcon)}
													/>
												) : null}
												<span>{option.label}</span>
											</span>
										</Select.ItemText>
										<Select.ItemIndicator {...stylex.props(menuStyles.indicator)}>
											<CustomCopyCheckIcon aria-hidden="true" size={16} />
										</Select.ItemIndicator>
									</Select.Item>
								);
							})}
						</Select.List>
					</Select.Popup>
				</Select.Positioner>
			</Select.Portal>
		</Select.Root>
	);
}
