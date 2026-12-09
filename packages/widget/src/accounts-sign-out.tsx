import * as stylex from "@stylexjs/stylex";
import {
	VEGAKEY_DESIGN_SYSTEM_STYLEX_STYLES,
	VEGAKEY_TOKEN_DECLARATIONS,
} from "@vegakey/design-system";
import { VegakeyButton, VegakeyThemeProvider } from "@vegakey/design-system/react";
import { Dialog } from "@vegakey/react/primitives";
import { useLayoutEffect, useRef, useState } from "react";
import { darkTheme } from "../../design-system/src/tokens.stylex";
import { signOutStyles as s } from "./accounts-sign-out.stylex";
import { VEGAKEY_WIDGET_STYLEX_STYLES } from "./stylex-styles.generated";

export interface VegakeySignOutDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** Sign out the host session. Reject on failure so the dialog can offer retry. */
	onSignOut: () => Promise<void>;
	appearance?: "light" | "dark" | undefined;
}

/** Confirms cookie-account sign-out without removing the account or its passkeys. */
export function VegakeySignOutDialog(props: VegakeySignOutDialogProps) {
	return props.open ? <SignOutDialog {...props} /> : null;
}

function SignOutDialog({
	open,
	onOpenChange,
	onSignOut,
	appearance = "light",
}: VegakeySignOutDialogProps) {
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const inFlight = useRef(false);
	const mounted = useRef(false);
	const cancel = useRef<HTMLButtonElement>(null);
	const launcher = useRef<HTMLElement | null>(null);
	useLayoutEffect(() => {
		mounted.current = true;
		if (document.activeElement instanceof HTMLElement) launcher.current = document.activeElement;
		return () => {
			mounted.current = false;
			// Base UI deliberately skips return focus for outside presses. Restore it for this
			// confirmation flow after the pointer event and portal teardown have completed.
			requestAnimationFrame(() => {
				if (!mounted.current && launcher.current?.isConnected)
					launcher.current.focus({ preventScroll: true });
			});
		};
	}, []);

	function changeOpen(next: boolean) {
		if (!inFlight.current) onOpenChange(next);
	}

	async function confirm() {
		if (inFlight.current || !open) return;
		inFlight.current = true;
		setPending(true);
		setError(null);
		try {
			await onSignOut();
			if (mounted.current) onOpenChange(false);
		} catch (cause) {
			if (mounted.current) {
				setError(cause instanceof Error ? cause.message : "Couldn’t sign out. Try again.");
			}
		} finally {
			inFlight.current = false;
			setPending(false);
		}
	}

	return (
		<VegakeyThemeProvider theme={appearance}>
			<Dialog.Root open={open} onOpenChange={changeOpen}>
				<Dialog.Portal>
					<div
						data-vegakey-design-system=""
						data-vegakey-theme={appearance}
						data-vegakey-sign-out-dialog=""
						{...stylex.props(appearance === "dark" && darkTheme)}
					>
						<style>{`[data-vegakey-sign-out-dialog]{${VEGAKEY_TOKEN_DECLARATIONS}}${VEGAKEY_DESIGN_SYSTEM_STYLEX_STYLES}${VEGAKEY_WIDGET_STYLEX_STYLES}`}</style>
						<Dialog.Backdrop {...stylex.props(s.backdrop)} />
						<Dialog.Viewport {...stylex.props(s.viewport)}>
							<Dialog.Popup
								initialFocus={cancel}
								finalFocus={launcher}
								aria-busy={pending}
								{...stylex.props(s.popup)}
							>
								<Dialog.Title {...stylex.props(s.title)}>
									Are you sure you want to sign out?
								</Dialog.Title>
								<Dialog.Description {...stylex.props(s.copy)}>
									Signing out doesn’t delete your account or passkey. To reconnect, choose Continue
									with passkey and approve the browser prompt with your saved passkey. Keep access
									to the device or password manager that stores it.
								</Dialog.Description>
								{error && (
									<p role="alert" {...stylex.props(s.error)}>
										{error}
									</p>
								)}
								<div {...stylex.props(s.actions)}>
									<VegakeyButton
										ref={cancel}
										variant="secondary"
										disabled={pending}
										onClick={() => changeOpen(false)}
										xstyle={s.button}
									>
										Cancel
									</VegakeyButton>
									<VegakeyButton
										aria-busy={pending}
										disabled={pending}
										onClick={() => void confirm()}
										xstyle={s.button}
									>
										{pending ? "Signing out…" : "Sign out"}
									</VegakeyButton>
								</div>
							</Dialog.Popup>
						</Dialog.Viewport>
					</div>
				</Dialog.Portal>
			</Dialog.Root>
		</VegakeyThemeProvider>
	);
}
