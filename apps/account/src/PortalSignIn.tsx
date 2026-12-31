import { Dialog } from "@vegakey/react/primitives";
import { VEGAKEY_DARK_COLORS } from "@vegakey/design-system";
import * as stylex from "@stylexjs/stylex";
import { useId, useMemo, useState } from "react";
import {
	VegakeyAccountButton,
	VegakeyAccountPermission,
	VegakeyAccountSurface,
	sameVegakeyAccount,
	type EmailAuthAdapter,
	type VegakeyEmailUser,
} from "@vegakey/widget";
import type { AccountService } from "./account-service";
import { accountNetwork } from "./account-network";
import type { PortalPasskeyService } from "./AccountPortal";
import { portalStyles as s } from "./account-portal.stylex";

interface PortalSignInProps {
	disabled?: boolean;
	emailEnabled?: boolean;
	service: AccountService;
	passkeys: PortalPasskeyService | undefined;
	onAuthenticated: (user: VegakeyEmailUser) => void;
}

const appearance = {
	radius: "md",
	size: "md",
	variant: "solid",
	material: "glass",
	theme: {
		ctaColor: VEGAKEY_DARK_COLORS.primary.background,
		ctaForegroundColor: VEGAKEY_DARK_COLORS.text,
	},
} as const;

const identityPermissions = [
	VegakeyAccountPermission.UserId,
	VegakeyAccountPermission.Email,
	VegakeyAccountPermission.Name,
] as const;

/** Adapt the portal's cookie service without creating a provider wallet session. */
function portalSignInAdapter(
	service: AccountService,
	passkeys: PortalPasskeyService | undefined,
): EmailAuthAdapter {
	async function authenticate(
		method: "signIn" | "signInWithPhone",
		input: { signal: AbortSignal },
	) {
		const operation = passkeys?.[method];
		if (!operation) throw new Error("Passkey sign-in isn’t available yet.");
		const result = await operation.call(passkeys, input);
		input.signal.throwIfAborted();
		const user = await service.getSession();
		input.signal.throwIfAborted();
		if (!user || (result && !sameVegakeyAccount(result, user)))
			throw new Error("Your signed-in account could not be confirmed. Try again.");
		return user;
	}
	return {
		...(service.verificationMode && { verificationMode: service.verificationMode }),
		start: (input) => service.start(input),
		verify: (input) => service.verify(input),
		password: (input) => service.password(input),
		getSession: () => service.getSession(),
		...(service.hasRememberedAccount && {
			hasRememberedAccount: () => service.hasRememberedAccount!(),
		}),
		...(service.hasPasskey && { hasPasskey: (input) => service.hasPasskey!(input) }),
		...(service.createPasskey && { createPasskey: (input) => service.createPasskey!(input) }),
		...(passkeys && { signInWithPasskey: (input) => authenticate("signIn", input) }),
		...(passkeys?.signInWithPhone && {
			signInWithPhone: (input) => authenticate("signInWithPhone", input),
		}),
	};
}

export function PortalSignIn({
	disabled = false,
	service,
	passkeys,
	emailEnabled = true,
	onAuthenticated,
}: PortalSignInProps) {
	const [open, setOpen] = useState(false);
	const titleId = useId();
	const descriptionId = useId();
	const adapter = useMemo(() => portalSignInAdapter(service, passkeys), [service, passkeys]);
	const close = () => setOpen(false);
	return (
		<Dialog.Root open={open} onOpenChange={setOpen}>
			<Dialog.Trigger
				disabled={disabled}
				render={
					<VegakeyAccountButton
						label="Sign in"
						appearance={appearance}
						disabled={disabled}
						aria-busy={disabled}
					/>
				}
			/>
			<Dialog.Portal>
				<div data-vegakey-design-system="" data-vegakey-theme="dark">
					<Dialog.Backdrop {...stylex.props(s.signInBackdrop)} />
					<Dialog.Viewport {...stylex.props(s.signInViewport)}>
						<Dialog.Popup
							aria-labelledby={titleId}
							aria-describedby={descriptionId}
							{...stylex.props(s.signInPopup)}
						>
							{open && (
								<VegakeyAccountSurface
									mode="sign-in"
									network={accountNetwork}
									appearance="dark"
									buttonStyle={appearance}
									emailAuth={adapter}
									emailEnabled={emailEnabled}
									requestingOrigin={window.location.origin}
									requestingAppName="Vegakey Account"
									requestedPermissions={identityPermissions}
									titleId={titleId}
									descriptionId={descriptionId}
									onAuthenticated={onAuthenticated}
									onClose={close}
								/>
							)}
						</Dialog.Popup>
					</Dialog.Viewport>
				</div>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
