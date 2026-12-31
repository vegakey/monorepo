import { type RefObject, useCallback, useState } from "react";
import { CloseIcon } from "@vegakey/design-system/icons";
import { VegakeyButton } from "@vegakey/design-system/react";
import { Dialog } from "@vegakey/react/primitives";
import * as stylex from "@stylexjs/stylex";
import type { PlaygroundGrantOptions } from "./grant-examples";
import { GrantExecutionPanel } from "./grant-execution-panel";
import { grantTransactionDialogStyles as s } from "./grant-transaction-dialog.stylex";
import { mobileWorkbenchMenuStyles as menu } from "./mobile-workbench-menu.stylex";

export function GrantTransactionDialog({
	options,
	signedIn,
	canCreateGrant,
	containerRef,
}: {
	options: PlaygroundGrantOptions;
	signedIn: boolean;
	canCreateGrant: boolean;
	containerRef: RefObject<HTMLElement | null>;
}) {
	const [open, setOpen] = useState(false);
	const [parentDialog, setParentDialog] = useState<HTMLElement | null>(null);
	const triggerRef = useCallback((element: HTMLButtonElement | null) => {
		setParentDialog(element?.closest<HTMLElement>('dialog, [role="dialog"]') ?? null);
	}, []);
	return (
		<Dialog.Root open={open} onOpenChange={setOpen}>
			<Dialog.Trigger ref={triggerRef} render={<VegakeyButton variant="secondary" />}>
				Create transaction
			</Dialog.Trigger>
			{/* Keep nested dialogs inside the mobile menu's accessibility boundary. */}
			<Dialog.Portal
				container={parentDialog ?? (containerRef.current ? containerRef : null)}
				keepMounted
			>
				<Dialog.Backdrop {...stylex.props(s.backdrop)} />
				<Dialog.Popup {...stylex.props(s.popup)}>
					<header {...stylex.props(s.header)}>
						<div {...stylex.props(s.heading)}>
							<Dialog.Title {...stylex.props(s.title)}>Create transaction</Dialog.Title>
							<Dialog.Description {...stylex.props(s.description)}>
								Test a transaction with owner approval or a delegate grant.
							</Dialog.Description>
						</div>
						<Dialog.Close aria-label="Close transaction" {...stylex.props(menu.close)}>
							<CloseIcon size={18} />
						</Dialog.Close>
					</header>
					<div {...stylex.props(s.content)}>
						<GrantExecutionPanel
							options={options}
							signedIn={signedIn}
							canCreateGrant={canCreateGrant}
							active={open}
						/>
					</div>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
