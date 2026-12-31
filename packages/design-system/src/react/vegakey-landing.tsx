import * as stylex from "@stylexjs/stylex";
import { vegakeyLandingStyles } from "./vegakey-landing.stylex";

export interface VegakeyLandingProps {
	playgroundUrl: string;
}

export function VegakeyLanding({ playgroundUrl }: VegakeyLandingProps) {
	return (
		<main data-vegakey-design-system="" {...stylex.props(vegakeyLandingStyles.main)}>
			<div {...stylex.props(vegakeyLandingStyles.statement)}>
				<p {...stylex.props(vegakeyLandingStyles.text, vegakeyLandingStyles.name)}>
					<img
						alt=""
						height="32"
						src="/icon.svg"
						width="32"
						{...stylex.props(vegakeyLandingStyles.mark)}
					/>
					Vegakey
				</p>
				<h1 {...stylex.props(vegakeyLandingStyles.text, vegakeyLandingStyles.heading)}>
					Your account. Your agents. Your control.
				</h1>
				<div {...stylex.props(vegakeyLandingStyles.copy)}>
					<p {...stylex.props(vegakeyLandingStyles.text)}>
						Vegakey is a Solana accounts SDK. Use your passkey to sign in to applications and access
						your smart wallet.
					</p>
					<p {...stylex.props(vegakeyLandingStyles.text)}>
						Give agents specific permissions to act on your behalf. Review their access, set an
						expiry and revoke it when you choose.
					</p>
				</div>
				<nav aria-label="Vegakey links" {...stylex.props(vegakeyLandingStyles.navigation)}>
					<a href="/docs" {...stylex.props(vegakeyLandingStyles.link)}>
						Explore the SDK
					</a>
					<a href={playgroundUrl} {...stylex.props(vegakeyLandingStyles.link)}>
						Account playground
					</a>
				</nav>
			</div>
		</main>
	);
}
