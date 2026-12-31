import { VEGAKEY_BREAKPOINTS } from "@vegakey/design-system";
import { CloseIcon } from "@vegakey/design-system/icons";
import { VegakeyPillSwitcher } from "@vegakey/design-system/react";
import { Dialog } from "@vegakey/react/primitives";
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, type RefObject, useId, useState, useSyncExternalStore } from "react";
import { mobileWorkbenchMenuStyles as s } from "./mobile-workbench-menu.stylex";

const compactQuery = `(max-width: ${VEGAKEY_BREAKPOINTS.navigation}px)`;
function subscribeCompact(changed: () => void) {
	const media = window.matchMedia(compactQuery);
	media.addEventListener("change", changed);
	return () => media.removeEventListener("change", changed);
}
const compactSnapshot = () => window.matchMedia(compactQuery).matches;
const serverSnapshot = () => false;
const tabs = [
	{ value: "configuration", label: "Configuration" },
	{ value: "code", label: "Integration code" },
] as const;

export function useCompactWorkbench(): boolean {
	return useSyncExternalStore(subscribeCompact, compactSnapshot, serverSnapshot);
}

export function MobileWorkbenchMenu({
	open,
	onOpenChange,
	triggerRef,
	containerRef,
	configuration,
	integration,
	notifications,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	triggerRef: RefObject<HTMLButtonElement | null>;
	containerRef: RefObject<HTMLElement | null>;
	configuration: ReactNode;
	integration: ReactNode;
	notifications?: ReactNode;
}) {
	const [tab, setTab] = useState<"configuration" | "code">("configuration");
	const id = useId();
	return (
		<Dialog.Root open={open} onOpenChange={onOpenChange}>
			{/* Wait for the page owner instead of letting a pending ref fall back to body. */}
			<Dialog.Portal container={containerRef.current ? containerRef : null} keepMounted>
				<Dialog.Backdrop {...stylex.props(s.backdrop)} />
				<Dialog.Popup finalFocus={triggerRef} {...stylex.props(s.popup)}>
					<header {...stylex.props(s.header)}>
						<Dialog.Title {...stylex.props(s.title)}>Playground menu</Dialog.Title>
						<Dialog.Close aria-label="Close menu" {...stylex.props(s.close)}>
							<CloseIcon size={16} />
						</Dialog.Close>
					</header>
					<div {...stylex.props(s.tabs)}>
						<VegakeyPillSwitcher
							ariaLabel="Playground menu sections"
							role="tablist"
							value={tab}
							onValueChange={setTab}
							options={tabs.map((option) => ({
								...option,
								id: `${id}-tab-${option.value}`,
								controls: `${id}-panel-${option.value}`,
							}))}
							xstyle={s.switcher}
							optionXstyle={s.tab}
						/>
					</div>
					<div {...stylex.props(s.content)}>
						{tabs.map(({ value }) => (
							<section
								key={value}
								role="tabpanel"
								id={`${id}-panel-${value}`}
								aria-labelledby={`${id}-tab-${value}`}
								hidden={tab !== value}
							>
								{value === "configuration" ? configuration : integration}
							</section>
						))}
					</div>
					{notifications}
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
