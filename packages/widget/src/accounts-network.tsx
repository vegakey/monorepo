import * as stylex from "@stylexjs/stylex";
import { accountNetworkStyles as s } from "./accounts-network.stylex";

export function AccountNetworkBanner({ label }: { label: string }) {
	return (
		<div
			{...stylex.props(s.banner, label === "Solana Devnet" && s.devnet)}
			role="group"
			aria-label={`Network: ${label}`}
			data-vegakey-network=""
			data-vegakey-network-banner=""
		>
			<div {...stylex.props(s.viewport)} aria-hidden="true">
				<div {...stylex.props(s.track)} data-vegakey-network-track="">
					{[0, 1].map((group) => (
						<div {...stylex.props(s.group, group === 1 && s.duplicate)} key={group}>
							{[0, 1, 2, 3, 4, 5, 6, 7].map((copy) => (
								<span {...stylex.props(s.label, copy > 0 && s.duplicate)} key={copy}>
									{label}
								</span>
							))}
						</div>
					))}
				</div>
			</div>
		</div>
	);
}
