import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import type { PlaygroundNetwork } from "../../network-environment";
import { AmicroFlowerLink } from "../amicro/flower-hover";
import { vegakeyRuntimeOrigin } from "../runtime-config";
import { resolveAccountUrl } from "./portal-header-links";
import { portalHeaderStyles as styles } from "./portal-header.stylex";
import { PlaygroundNetworkSelect } from "./playground-network-select";

export function PortalHeader({
	menuButton,
	onNetworkChange,
}: {
	menuButton?: ReactNode;
	onNetworkChange(network: PlaygroundNetwork): void;
}) {
	return (
		<header className={`portal-header ${stylex.props(styles.root).className}`}>
			<div {...stylex.props(styles.brandGroup)}>
				<AmicroFlowerLink
					className={`portal-brand ${stylex.props(styles.brand).className}`}
					href="#account-preview"
					aria-label="Vega playground home"
				>
					<span {...stylex.props(styles.brandText)}>
						<span
							{...stylex.props(styles.brandWordmark)}
							aria-hidden="true"
							data-vegakey-brand-wordmark=""
						>
							Vega
						</span>
						<span className={`portal-product-name ${stylex.props(styles.productName).className}`}>
							Playground
						</span>
					</span>
				</AmicroFlowerLink>
				<PlaygroundNetworkSelect placement="header" onNetworkChange={onNetworkChange} />
			</div>
			<div className={`portal-header-actions ${stylex.props(styles.actions).className}`}>
				<a
					href={resolveAccountUrl(
						window.location.hostname,
						vegakeyRuntimeOrigin("account"),
						window.location.origin,
					)}
					{...stylex.props(styles.accountLink)}
				>
					Go to account
				</a>
				{menuButton}
			</div>
		</header>
	);
}
