import { createContext, useContext, useLayoutEffect, useState, type RefObject } from "react";

const compactHeight = 560;

export const AccountCompactLayoutContext = createContext(false);

export function useAccountCompactLayout() {
	return useContext(AccountCompactLayoutContext);
}

/** Match the account height query so compact pages can use a single disclosure tree. */
export function useAccountLayoutSize(ref: RefObject<HTMLElement | null>) {
	const [compact, setCompact] = useState(false);
	useLayoutEffect(() => {
		const element = ref.current;
		if (!element) return;
		const measure = () => {
			const height = element.getBoundingClientRect().height;
			if (height > 0) setCompact(height <= compactHeight);
		};
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, [ref]);
	return compact;
}
