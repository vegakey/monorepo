"use client";

import { Popover } from "@base-ui/react/popover";
import * as stylex from "@stylexjs/stylex";
import { useCallback, useRef, useState, type ReactElement, type ReactNode } from "react";
import type { XStyle } from "../styled-props";
import { useVegakeyTheme } from "../theme";
import { vegakeyPopoverStyles as styles } from "./vegakey-popover.stylex";

export interface VegakeyPopoverProps {
	readonly trigger: ReactElement;
	readonly children: ReactNode;
	readonly label: string;
	readonly open?: boolean | undefined;
	readonly openOnHover?: boolean | undefined;
	readonly hoverDelay?: number | undefined;
	readonly onOpenChange?: ((open: boolean) => void) | undefined;
	readonly xstyle?: XStyle;
}

export function VegakeyPopover({
	trigger,
	children,
	label,
	open,
	openOnHover = false,
	hoverDelay,
	onOpenChange,
	xstyle,
}: VegakeyPopoverProps) {
	const theme = useVegakeyTheme();
	const triggerRef = useRef<HTMLElement | null>(null);
	const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null);
	const setTrigger = useCallback((element: HTMLElement | null) => {
		triggerRef.current = element;
		// Keep overlays inside their dialog's stacking and focus boundary, outside
		// its scrolling content. Native dialogs also need to retain the top layer.
		setPortalContainer(element?.closest<HTMLElement>('dialog, [role="dialog"]') ?? null);
	}, []);

	return (
		<Popover.Root open={open} onOpenChange={onOpenChange} modal={false}>
			<Popover.Trigger
				render={trigger}
				ref={setTrigger}
				openOnHover={openOnHover}
				delay={hoverDelay}
			/>
			<Popover.Portal container={portalContainer ?? undefined}>
				<Popover.Positioner
					{...stylex.props(styles.positioner)}
					positionMethod="fixed"
					side="bottom"
					align="start"
					sideOffset={8}
					collisionPadding={16}
				>
					<Popover.Popup
						{...stylex.props(styles.popup, xstyle)}
						aria-label={label}
						data-vegakey-design-system=""
						data-vegakey-theme={theme}
						data-vegakey-popover-popup=""
						finalFocus={triggerRef}
					>
						{children}
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}
