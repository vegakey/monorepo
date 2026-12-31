import { VEGAKEY_MOTION } from "@vegakey/design-system";
import { CloseIcon } from "@vegakey/design-system/icons";
import { VegakeyControlSurface } from "@vegakey/design-system/react";
import * as stylex from "@stylexjs/stylex";
import { LazyMotion, domAnimation, MotionConfig, useReducedMotion } from "motion/react";
import * as m from "motion/react-m";
import { useEffect, useRef } from "react";
import { VegakeyWorldMark } from "./components/brand/vegakey-world-mark";
import { accountCompletionStyles as s } from "./accounts-completion.stylex";
import { accountStyles as a } from "./accounts.stylex";
import { AccountButton } from "./accounts-button";
import { useAccountRounding } from "./accounts-rounding";

export interface AccountCompletionProps {
	phase: "loading" | "success" | "closing";
	loadingLabel?: string | undefined;
	onClose?: (() => void) | undefined;
}

/** Presentation only: the request owner confirms success and controls dismissal. */
export function AccountCompletion({
	phase,
	loadingLabel = "Completing request…",
	onClose,
}: AccountCompletionProps) {
	const reduceMotion = useReducedMotion();
	const rounding = useAccountRounding();
	const status = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		status.current?.focus({ preventScroll: true });
		return () => {
			if (previous?.isConnected && !previous.closest("[inert]"))
				previous.focus({ preventScroll: true });
		};
	}, []);
	const success = phase !== "loading";
	const duration = reduceMotion ? 0 : Number.parseFloat(VEGAKEY_MOTION.duration.quick) / 1000;

	return (
		<MotionConfig reducedMotion="user">
			<LazyMotion features={domAnimation}>
				<m.div
					{...stylex.props(s.root, s.surface, success && s.surfaceSuccess)}
					data-vegakey-account-completion={phase}
					initial={reduceMotion ? false : { opacity: 0 }}
					animate={{
						opacity: phase === "closing" && !reduceMotion ? 0 : 1,
						y:
							phase === "closing" && !reduceMotion
								? -Number.parseFloat(VEGAKEY_MOTION.distance.micro)
								: 0,
						scale: phase === "closing" && !reduceMotion ? Number(VEGAKEY_MOTION.scale.small) : 1,
					}}
					transition={{
						duration: reduceMotion ? 0 : Number.parseFloat(VEGAKEY_MOTION.duration.fast) / 1000,
					}}
				>
					{onClose && (
						<AccountButton
							variant="quiet"
							aria-label="Close account"
							onClick={onClose}
							controlSurface={false}
							xstyle={[a.close, a.deny, s.close]}
						>
							<span {...stylex.props(a.closeFace)} aria-hidden="true">
								<VegakeyControlSurface
									continuousRadius={rounding.radius}
									material="raised"
									shape={rounding.shape}
								/>
								<CloseIcon size={16} {...stylex.props(a.closeIcon)} />
							</span>
						</AccountButton>
					)}
					<m.div
						{...stylex.props(s.content)}
						role="status"
						ref={status}
						tabIndex={-1}
						aria-live="polite"
						aria-atomic="true"
						initial={false}
						animate={{
							y: success && !reduceMotion ? -Number.parseFloat(VEGAKEY_MOTION.distance.micro) : 0,
						}}
						transition={{ duration }}
					>
						<span
							{...stylex.props(s.mark, success && s.markSuccess)}
							aria-hidden="true"
							data-vegakey-account-completion-mark={phase}
						>
							<VegakeyWorldMark size={32} spinning={!success} aria-hidden="true" />
						</span>
						<m.span
							{...stylex.props(s.label)}
							aria-hidden={!success}
							initial={false}
							animate={{ opacity: success ? 1 : 0 }}
							transition={{ duration }}
						>
							{success ? "Success" : null}
						</m.span>
						{!success && <span {...stylex.props(s.visuallyHidden)}>{loadingLabel}</span>}
					</m.div>
				</m.div>
			</LazyMotion>
		</MotionConfig>
	);
}
