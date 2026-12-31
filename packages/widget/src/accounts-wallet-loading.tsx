import * as stylex from "@stylexjs/stylex";
import { ArrowUpRightIcon, CopyIcon } from "@vegakey/design-system/icons";
import { AccountButton } from "./accounts-button";
import { AccountConnections } from "./accounts-connections";
import { AccountDepositIcon } from "./account-deposit-icon";
import { accountStyles as s } from "./accounts.stylex";
import { devnetWalletStyles as d } from "./accounts-devnet-wallet.stylex";
import { emailStyles as e } from "./accounts-email.stylex";

/** Reserves the wallet layout while its host initializes the actual adapter. */
export function AccountWalletLoading() {
	return (
		<section {...stylex.props(d.root)} aria-label="Loading wallet" aria-busy="true">
			<div {...stylex.props(e.root)}>
				<p {...stylex.props(d.copy)}>Total balance</p>
				<p {...stylex.props(d.balance)}>
					<span {...stylex.props(d.loading)} role="status">
						Loading balance…
					</span>
				</p>
			</div>
			<AccountConnections
				providerSession={false}
				loading
				disabled
				walletAddress={
					<div {...stylex.props(d.address)}>
						<p {...stylex.props(d.addressText)}>Loading…</p>
						<AccountButton
							type="button"
							variant="secondary"
							xstyle={[s.action, s.deny, d.iconButton]}
							aria-label="Copy wallet address"
							disabled
						>
							<CopyIcon size={16} aria-hidden="true" />
						</AccountButton>
					</div>
				}
			/>
			<div {...stylex.props(d.actions, d.bottomActions)}>
				<div {...stylex.props(e.root)}>
					<AccountButton type="button" xstyle={[s.action, s.primary]} disabled>
						<AccountDepositIcon />
						Deposit
					</AccountButton>
				</div>
				<AccountButton type="button" variant="secondary" xstyle={[s.action, s.deny]} disabled>
					<ArrowUpRightIcon size={24} aria-hidden="true" />
					Send
				</AccountButton>
			</div>
		</section>
	);
}
