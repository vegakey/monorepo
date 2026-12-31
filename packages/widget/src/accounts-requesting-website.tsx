import { VEGAKEY_MOTION } from "@vegakey/design-system";
import { GlobeIcon } from "@vegakey/design-system/icons";
import { VegakeyControlSurface } from "@vegakey/design-system/react";
import * as stylex from "@stylexjs/stylex";
import { AnimatePresence, LazyMotion, domMax, m, MotionConfig, useIsPresent } from "motion/react";
import { forwardRef, useState, useSyncExternalStore } from "react";
import { useAccountRounding } from "./accounts-rounding";
import { requestingWebsiteStyles as s } from "./accounts-requesting-website.stylex";

type Website = { host: string; fullHost: string };

const reducedMotionQuery = "(prefers-reduced-motion: reduce)";
function subscribeReducedMotion(changed: () => void) {
	const media = window.matchMedia?.(reducedMotionQuery);
	media?.addEventListener("change", changed);
	return () => media?.removeEventListener("change", changed);
}
const reducedMotionSnapshot = () => window.matchMedia?.(reducedMotionQuery).matches ?? false;
const serverReducedMotion = () => true;

const WebsiteName = forwardRef<HTMLSpanElement, { host: string; reduced: boolean }>(
	function WebsiteName({ host, reduced }, ref) {
		const present = useIsPresent();
		return (
			<m.span
				ref={ref}
				layout={reduced ? false : "position"}
				inert={!present}
				aria-hidden={!present || undefined}
				{...stylex.props(s.content)}
				initial={reduced ? false : { opacity: 0 }}
				animate={{ opacity: 1 }}
				exit={{ opacity: 0 }}
				transition={
					reduced
						? { duration: 0 }
						: { ...VEGAKEY_MOTION.spring.websiteReveal, opacity: { duration: 0.14 } }
				}
			>
				<GlobeIcon {...stylex.props(s.icon)} size={16} />
				<span data-vegakey-website-name={present ? "" : undefined} {...stylex.props(s.name)}>
					{host}
				</span>
			</m.span>
		);
	},
);

export function RequestingWebsite({ website }: { website: Website }) {
	return <WebsiteBadge key={`${website.host}:${website.fullHost}`} website={website} />;
}

function WebsiteBadge({ website }: { website: Website }) {
	const rounding = useAccountRounding();
	const reducedMotion = useSyncExternalStore(
		subscribeReducedMotion,
		reducedMotionSnapshot,
		serverReducedMotion,
	);
	const [pressed, setPressed] = useState(false);
	const [hovered, setHovered] = useState(false);
	const expanded = pressed || hovered;
	const expandable = website.host !== website.fullHost;
	const content = (
		<>
			<span {...stylex.props(s.surface, expandable && s.interactiveSurface)}>
				<VegakeyControlSurface
					material="flat"
					shape={rounding.shape}
					continuousRadius={rounding.radius}
				/>
			</span>
			<AnimatePresence initial={false} mode="popLayout">
				<WebsiteName
					key={expanded ? website.fullHost : website.host}
					host={expanded ? website.fullHost : website.host}
					reduced={!!reducedMotion}
				/>
			</AnimatePresence>
		</>
	);
	return (
		<MotionConfig reducedMotion="user">
			<LazyMotion features={domMax}>
				{expandable ? (
					<m.button
						type="button"
						{...stylex.props(s.badge, s.interactive)}
						data-vegakey-requesting-website=""
						title={website.fullHost}
						aria-expanded={expanded}
						aria-label={`${expanded ? "Hide" : "Show"} subdomains for ${website.fullHost}`}
						layout={!reducedMotion}
						layoutDependency={expanded}
						transition={{
							layout: reducedMotion ? { duration: 0 } : VEGAKEY_MOTION.spring.websiteReveal,
						}}
						onHoverStart={() => setHovered(true)}
						onHoverEnd={() => setHovered(false)}
						onClick={() => {
							setHovered(false);
							setPressed((value) => !value);
						}}
					>
						{content}
					</m.button>
				) : (
					<span
						{...stylex.props(s.badge)}
						data-vegakey-requesting-website=""
						title={website.fullHost}
					>
						{content}
					</span>
				)}
			</LazyMotion>
		</MotionConfig>
	);
}
