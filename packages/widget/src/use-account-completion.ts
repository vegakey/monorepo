import { VEGAKEY_MOTION } from "@vegakey/design-system";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

export type AccountCompletionPhase = null | "loading" | "success" | "closing";

export const ACCOUNT_COMPLETION_HOLD_MS =
	Number.parseFloat(VEGAKEY_MOTION.duration.verySlow) +
	Number.parseFloat(VEGAKEY_MOTION.duration.fast);
export const ACCOUNT_COMPLETION_CLOSE_MS = Number.parseFloat(VEGAKEY_MOTION.duration.fast);

/** Retain verified completion until its feedback finishes or its owner retires. */
export function useAccountCompletion(owner: string) {
	const token = useMemo(() => ({ owner }), [owner]);
	const active = useRef<{
		token: typeof token;
		completed: boolean;
		timers: ReturnType<typeof setTimeout>[];
	} | null>(null);
	const [view, setView] = useState<{ token: typeof token; phase: AccountCompletionPhase }>();

	useLayoutEffect(() => {
		const lifetime = { token, completed: false, timers: [] as ReturnType<typeof setTimeout>[] };
		active.current = lifetime;
		return () => {
			for (const timer of lifetime.timers) clearTimeout(timer);
			if (active.current === lifetime) active.current = null;
		};
	}, [token]);

	const complete = useCallback(
		(callback?: () => void) => {
			const lifetime = active.current;
			if (!lifetime || lifetime.token !== token || lifetime.completed) return;
			lifetime.completed = true;
			setView({ token, phase: "success" });
			if (!callback) return;
			const reduced =
				typeof window.matchMedia === "function" &&
				window.matchMedia("(prefers-reduced-motion: reduce)").matches;
			const deliver = () => {
				if (active.current !== lifetime) return;
				setView({ token, phase: "success" });
				try {
					callback();
				} catch {
					// Verified completion stays final if the host cannot dismiss its surface.
				}
			};
			lifetime.timers.push(
				setTimeout(() => {
					if (active.current !== lifetime) return;
					if (reduced) {
						deliver();
						return;
					}
					setView({ token, phase: "closing" });
					lifetime.timers.push(setTimeout(deliver, ACCOUNT_COMPLETION_CLOSE_MS));
				}, ACCOUNT_COMPLETION_HOLD_MS),
			);
		},
		[token],
	);
	const reset = useCallback(() => {
		const lifetime = active.current;
		if (!lifetime || lifetime.token !== token) return;
		for (const timer of lifetime.timers) clearTimeout(timer);
		lifetime.timers = [];
		lifetime.completed = false;
		setView(undefined);
	}, [token]);

	return { phase: view?.token === token ? view.phase : null, complete, reset };
}
