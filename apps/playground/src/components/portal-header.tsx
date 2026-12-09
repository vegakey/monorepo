import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { AmicroFlowerLink } from "../amicro/flower-hover";
import { vegakeyRuntimeOrigin } from "../runtime-config";
import { resolveAccountUrl } from "./portal-header-links";
import { portalHeaderStyles as styles } from "./portal-header.stylex";

export function PortalHeader({ menuButton }: { menuButton?: ReactNode }) {
	return (
		<header className={`portal-header ${stylex.props(styles.root).className}`}>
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
			<div className={`portal-header-actions ${stylex.props(styles.actions).className}`}>
				{menuButton}
				<span className={`portal-version ${stylex.props(styles.version).className}`}>
					Web SDK · v0
				</span>
			</div>
		</header>
	);
}
