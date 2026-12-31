import { VEGAKEY_MOTION } from "@vegakey/design-system";
import * as stylex from "@stylexjs/stylex";
import { TextMorph } from "torph/react";
import { devnetWalletStyles as d } from "./accounts-devnet-wallet.stylex";
import { emailStyles as e } from "./accounts-email.stylex";

export function WalletBalance({ balance, loading }: { balance: string | null; loading: boolean }) {
	return (
		<div {...stylex.props(e.root)}>
			<p {...stylex.props(d.copy)}>Total balance</p>
			<p
				{...stylex.props(d.balance)}
				role={balance === null ? undefined : "status"}
				aria-label={
					balance !== null ? `${balance} SOL` : !loading ? "Balance unavailable" : undefined
				}
			>
				{balance === null ? (
					loading ? (
						<span {...stylex.props(d.loading)} role="status">
							Loading balance…
						</span>
					) : (
						"— SOL"
					)
				) : (
					<span aria-hidden="true">
						<TextMorph
							duration={Number.parseFloat(VEGAKEY_MOTION.duration.quick)}
							ease={VEGAKEY_MOTION.easing.smoothOut}
							respectReducedMotion
						>
							{`${balance} SOL`}
						</TextMorph>
					</span>
				)}
			</p>
		</div>
	);
}
