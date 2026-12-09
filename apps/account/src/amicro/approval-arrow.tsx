/**
 * Adapted from Amicro AnimatedButton's slide-arrow by Syed Subhan Uddin (MIT).
 * Pinned source and license are retained beside this file.
 */
import * as stylex from "@stylexjs/stylex";
import { VEGAKEY_MOTION } from "@vegakey/design-system";
import { ArrowRightIcon } from "@vegakey/design-system/icons";
import { LazyMotion, domAnimation, m, useReducedMotion } from "motion/react";
import { approvalsStyles as styles } from "../account-approvals.stylex";

export function AmicroApprovalArrow({
	revealed,
	focused,
}: {
	revealed: boolean;
	focused: boolean;
}) {
	const reducedMotion = useReducedMotion();
	return (
		<span aria-hidden="true">
			<span {...stylex.props(styles.finePointerArrow)}>
				<LazyMotion features={domAnimation}>
					<m.span
						initial={false}
						animate={{
							opacity: revealed ? 1 : 0,
							x:
								revealed || reducedMotion || focused
									? 0
									: Number.parseFloat(VEGAKEY_MOTION.distance.small),
						}}
						transition={
							reducedMotion || focused ? { duration: 0 } : VEGAKEY_MOTION.spring.websiteReveal
						}
						{...stylex.props(styles.arrow)}
					>
						<ArrowRightIcon size={16} />
					</m.span>
				</LazyMotion>
			</span>
			<span {...stylex.props(styles.coarsePointerArrow)}>
				<ArrowRightIcon size={16} />
			</span>
		</span>
	);
}
