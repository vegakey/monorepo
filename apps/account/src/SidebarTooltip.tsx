import * as stylex from "@stylexjs/stylex";
import { Tooltip } from "@vegakey/react/primitives";
import { useId, useState, type ReactElement } from "react";
import { sidebarTooltipStyles as s } from "./sidebar-tooltip.stylex";

export function SidebarTooltip({
	children,
	label,
	enabled,
}: {
	children: ReactElement;
	label: string;
	enabled: boolean;
}) {
	const id = useId();
	const [open, setOpen] = useState(false);
	return (
		<Tooltip.Root disabled={!enabled} onOpenChange={setOpen}>
			<Tooltip.Trigger render={children} aria-describedby={enabled && open ? id : undefined} />
			<Tooltip.Portal>
				<Tooltip.Positioner side="right" sideOffset={8} {...stylex.props(s.positioner)}>
					<Tooltip.Popup
						role="tooltip"
						id={id}
						data-vegakey-design-system=""
						data-vegakey-theme="dark"
						{...stylex.props(s.popup)}
					>
						{label}
					</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}
