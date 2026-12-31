import type { ReactNode } from "react";
import { HelpCircleIcon } from "@vegakey/design-system/icons";
import { VegakeyButton, VegakeyPopover } from "@vegakey/design-system/react";
import * as stylex from "@stylexjs/stylex";
import { helpTooltipStyles as s } from "./help-tooltip.stylex";

/** Match the account modal's help popover, including hover and click support. */
export function HelpTooltip({ label, children }: { label: string; children: ReactNode }) {
	return (
		<VegakeyPopover
			label={label}
			openOnHover
			hoverDelay={100}
			xstyle={s.tooltip}
			trigger={
				<VegakeyButton variant="text" aria-label={label} xstyle={s.info}>
					<HelpCircleIcon size={16} {...stylex.props(s.icon)} />
				</VegakeyButton>
			}
		>
			<div {...stylex.props(s.copy)}>{children}</div>
		</VegakeyPopover>
	);
}
