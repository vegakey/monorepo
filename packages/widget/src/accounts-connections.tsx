import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { accountConnectionStyles as c } from "./accounts-connections.stylex";
import { AccountPasskeyVerification } from "./accounts-passkey-verification";

interface AccountConnectionsProps {
	providerSession: boolean;
	walletAddress?: ReactNode;
	onVerifyPasskey?: ((signal: AbortSignal) => Promise<void>) | undefined;
	disabled?: boolean;
	loading?: boolean;
}

/** Describes known account binding, never a browser credential inventory. */
export function AccountConnections({
	providerSession,
	walletAddress,
	onVerifyPasskey,
	disabled = false,
	loading = false,
}: AccountConnectionsProps) {
	return (
		<section {...stylex.props(c.root)} aria-label="Account connections">
			<AccountPasskeyVerification
				loading={loading}
				onVerify={onVerifyPasskey}
				providerSession={providerSession}
				disabled={disabled}
			>
				<div {...stylex.props(c.row)}>
					<dt {...stylex.props(c.label)}>Wallet address</dt>
					<dd {...stylex.props(c.value)}>{walletAddress ?? "Available"}</dd>
				</div>
			</AccountPasskeyVerification>
		</section>
	);
}
