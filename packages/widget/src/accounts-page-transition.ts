import { VEGAKEY_MOTION } from "@vegakey/design-system";
import { useAnimate } from "motion/react";
import { useLayoutEffect, useRef } from "react";

/** Reveal a new page without moving the shell or remounting its request owner. */
export function useAccountPageTransition(page: string | undefined) {
	const [ref, animate] = useAnimate<HTMLDivElement>();
	const previous = useRef(page);
	useLayoutEffect(() => {
		const changed = previous.current !== page;
		previous.current = page;
		const element = ref.current;
		if (!changed || page === undefined || !element) return;
		const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
		if (reducedMotion.matches) return;
		const animation = animate(
			element,
			{ opacity: [0, 1] },
			{
				duration: Number.parseFloat(VEGAKEY_MOTION.duration.quick) / 1000,
				ease: VEGAKEY_MOTION.curve.smoothOut,
			},
		);
		const stop = () => {
			animation.stop();
			element.style.removeProperty("opacity");
		};
		reducedMotion.addEventListener("change", stop);
		return () => {
			reducedMotion.removeEventListener("change", stop);
			stop();
		};
	}, [page, animate, ref]);
	return ref;
}
