/**
 * Adapted from Amicro FadeUp by Syed Subhan Uddin (MIT).
 * Upstream commit: fa5f8ffbe39537a8db191806066b8773c47c82e9.
 * See LICENSE and fade-up.upstream.txt in this directory.
 */
import { VEGAKEY_MOTION } from "@vegakey/design-system";
import { LazyMotion, domAnimation, m, useReducedMotion } from "motion/react";
import type { ReactNode } from "react";

export function AmicroEntrance({
	children,
	className,
}: {
	children: ReactNode;
	className?: string;
}) {
	const reducedMotion = useReducedMotion();
	return (
		<LazyMotion features={domAnimation}>
			<m.div
				initial={
					reducedMotion ? false : { opacity: 0, y: Number.parseFloat(VEGAKEY_MOTION.distance.base) }
				}
				animate={{ opacity: 1, y: 0 }}
				transition={{
					duration: reducedMotion ? 0 : Number.parseFloat(VEGAKEY_MOTION.duration.fast) / 1000,
					ease: [0.22, 1, 0.36, 1],
				}}
				className={className}
			>
				{children}
			</m.div>
		</LazyMotion>
	);
}
