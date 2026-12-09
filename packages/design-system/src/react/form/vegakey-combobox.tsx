"use client";

import { Combobox } from "@base-ui/react/combobox";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { CheckIcon, ChevronDownIcon } from "../../icons";
import { VegakeyControlSurface } from "../control-surface/vegakey-control-surface";
import { VegakeyInput } from "./form-controls";
import { useControlStyles, useSelectPopupStyle, useVegakeyTheme } from "../theme";
import {
	vegakeySelectMenuStyles as menu,
	vegakeySelectStyles as select,
} from "./vegakey-select.stylex";
import { vegakeyComboboxStyles as s } from "./vegakey-combobox.stylex";

export interface VegakeyComboboxOption {
	readonly value: string;
	readonly label: string;
	readonly description?: string | undefined;
	readonly icon?: ReactNode;
}

export interface VegakeyComboboxProps {
	readonly id: string;
	readonly label: string;
	readonly value: VegakeyComboboxOption | null;
	readonly options: readonly VegakeyComboboxOption[];
	readonly onValueChange: (option: VegakeyComboboxOption) => void;
	readonly query: string;
	readonly onQueryChange: (query: string) => void;
	readonly open: boolean;
	readonly onOpenChange: (open: boolean) => void;
	readonly placeholder?: string;
	readonly searchPlaceholder?: string;
	readonly status?: ReactNode;
}

/** A searchable select with host-supplied asynchronous results. */
export function VegakeyCombobox({
	id,
	label,
	value,
	options,
	onValueChange,
	query,
	onQueryChange,
	open,
	onOpenChange,
	placeholder = "Select an option",
	searchPlaceholder = "Search…",
	status,
}: VegakeyComboboxProps) {
	const controls = useControlStyles();
	const popupStyle = useSelectPopupStyle();
	const theme = useVegakeyTheme();
	return (
		<Combobox.Root<VegakeyComboboxOption>
			items={options}
			value={value}
			filter={null}
			open={open}
			onOpenChange={onOpenChange}
			inputValue={query}
			onInputValueChange={onQueryChange}
			isItemEqualToValue={(item, selected) => item.value === selected.value}
			itemToStringLabel={(item) => item.label}
			itemToStringValue={(item) => item.value}
			onValueChange={(option) => {
				if (option) onValueChange(option);
			}}
		>
			<Combobox.Trigger
				id={id}
				aria-label={label}
				type="button"
				{...stylex.props(controls.host, controls.button, controls.select, select.trigger)}
				data-vegakey-control-host=""
				data-vegakey-control-shape="continuous"
				data-vegakey-combobox-trigger=""
			>
				<VegakeyControlSurface inheritRadius material="recessed" shape="continuous" />
				<span {...stylex.props(select.optionContent)}>
					{value?.icon}
					<span {...stylex.props(select.valueLabel)}>{value?.label ?? placeholder}</span>
				</span>
				<Combobox.Icon {...stylex.props(select.triggerIcon)}>
					<ChevronDownIcon aria-hidden size={16} />
				</Combobox.Icon>
			</Combobox.Trigger>
			<Combobox.Portal>
				<Combobox.Positioner
					align="start"
					sideOffset={8}
					collisionPadding={8}
					positionMethod="fixed"
					collisionAvoidance={{ side: "shift", align: "shift", fallbackAxisSide: "none" }}
					{...stylex.props(menu.positioner)}
				>
					<Combobox.Popup
						aria-label={label}
						{...stylex.props(controls.menuPopup, popupStyle, menu.popup, s.popup)}
						data-vegakey-design-system=""
						data-vegakey-theme={theme}
						data-vegakey-combobox-popup=""
					>
						<div {...stylex.props(s.search)}>
							<Combobox.Input
								render={<VegakeyInput xstyle={s.input} />}
								aria-label={`Search ${label.toLowerCase()}`}
								placeholder={searchPlaceholder}
								maxLength={100}
							/>
						</div>
						{status}
						<Combobox.List {...stylex.props(menu.list)}>
							{(option: VegakeyComboboxOption) => (
								<Combobox.Item
									key={option.value}
									value={option}
									className={(state) =>
										stylex.props(
											controls.menuRow,
											menu.item,
											state.highlighted && menu.itemHighlighted,
											state.selected && menu.itemSelected,
										).className
									}
									data-vegakey-menu-row=""
								>
									<span {...stylex.props(select.optionContent)}>
										{option.icon}
										<span {...stylex.props(s.text)}>
											<span {...stylex.props(select.valueLabel)}>{option.label}</span>
											{option.description && (
												<span {...stylex.props(s.description)}>{option.description}</span>
											)}
										</span>
									</span>
									<Combobox.ItemIndicator {...stylex.props(menu.indicator)}>
										<CheckIcon aria-hidden size={16} />
									</Combobox.ItemIndicator>
								</Combobox.Item>
							)}
						</Combobox.List>
					</Combobox.Popup>
				</Combobox.Positioner>
			</Combobox.Portal>
		</Combobox.Root>
	);
}
