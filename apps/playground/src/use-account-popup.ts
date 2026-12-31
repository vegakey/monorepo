import { useCallback, useEffect, useRef, useState } from "react";

/** Keep the launcher attached to its open popup without restarting the account flow. */
export function useAccountPopup() {
	const popup = useRef<Window | null>(null);
	const [isOpen, setIsOpen] = useState(false);
	const open = useCallback((url: string, features: string, navigate = false) => {
		if (popup.current && !popup.current.closed) {
			if (navigate && popup.current.location.href !== new URL(url, window.location.href).href)
				popup.current.location.href = url;
			popup.current.focus();
			return;
		}
		popup.current = window.open(url, "vegakey-account", features);
		setIsOpen(Boolean(popup.current && !popup.current.closed));
		popup.current?.focus();
	}, []);
	const close = useCallback(() => {
		popup.current?.close();
		popup.current = null;
		setIsOpen(false);
	}, []);

	useEffect(() => {
		if (!isOpen) return;
		const checkClosed = () => {
			if (popup.current?.closed) {
				popup.current = null;
				setIsOpen(false);
			}
		};
		const timer = window.setInterval(checkClosed, 250);
		window.addEventListener("focus", checkClosed);
		return () => {
			window.clearInterval(timer);
			window.removeEventListener("focus", checkClosed);
		};
	}, [isOpen]);

	return { isOpen, open, close };
}
