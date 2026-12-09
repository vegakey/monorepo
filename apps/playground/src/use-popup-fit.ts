import { useLayoutEffect } from "react";

/** Keep the script-opened account window at the shared shell size within the screen. */
export function usePopupFit(preferredWidth = 416) {
	useLayoutEffect(() => {
		if (!window.opener || window.name !== "vegakey-account") return;

		let frame = 0;
		let disposed = false;
		let lastRequest = "";
		const fit = () => {
			frame = 0;
			if (disposed) return;
			const chromeWidth = Math.max(0, window.outerWidth - window.innerWidth);
			const chromeHeight = Math.max(0, window.outerHeight - window.innerHeight);
			const availableWidth = window.screen.availWidth || window.outerWidth;
			const availableHeight = window.screen.availHeight || window.outerHeight;
			const width = Math.max(1, Math.min(preferredWidth, availableWidth - chromeWidth));
			// The shared account shell is 672px tall. Its content scrolls internally.
			// Measuring a page here can read a detached node during session restoration.
			const height = Math.max(1, Math.min(672, availableHeight - chromeHeight));
			if (Math.abs(window.innerWidth - width) <= 1 && Math.abs(window.innerHeight - height) <= 1) {
				return;
			}
			// Browsers may impose minimum sizes or ignore resizeTo. Do not keep
			// retrying an unchanged request against the same viewport.
			const request = `${width}:${height}:${chromeWidth}:${chromeHeight}:${window.innerWidth}:${window.innerHeight}`;
			if (request === lastRequest) return;
			lastRequest = request;
			window.resizeTo(width + chromeWidth, height + chromeHeight);
		};
		const scheduleFit = () => {
			if (!disposed && !frame) frame = window.requestAnimationFrame(fit);
		};
		window.addEventListener("resize", scheduleFit);
		scheduleFit();
		return () => {
			disposed = true;
			window.cancelAnimationFrame(frame);
			window.removeEventListener("resize", scheduleFit);
		};
	}, [preferredWidth]);
}
