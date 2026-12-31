import { VEGAKEY_BREAKPOINTS } from "@vegakey/design-system";
import { VegakeyControlSurface, VegakeyThemeProvider } from "@vegakey/design-system/react";
import {
	getVegakeyAccountRounding,
	type VegakeyAccountButtonStyle,
	type VegakeyAccountSecurityOptions,
} from "@vegakey/widget";
import * as stylex from "@stylexjs/stylex";
import { type RefObject, useCallback, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { AccountDemo } from "./account-demo";
import { GrantPreview } from "./grant-preview";
import { grantPreviewKey, showsGrantPreview } from "./grant-preview-mode";
import type { PlaygroundGrantOptions } from "./grant-examples";
import { AccountDrawerHandle } from "./account-drawer-handle";
import type { AccountMode } from "./account-pages";
import { usePlaygroundSignIn } from "./playground-sign-in";
import { accountDialogStyles as s } from "./account-preview-dialog.stylex";

const mobileQuery = `(max-width: ${VEGAKEY_BREAKPOINTS.sdk}px)`;
function subscribeMobile(changed: () => void) {
	const media = window.matchMedia(mobileQuery);
	media.addEventListener("change", changed);
	return () => media.removeEventListener("change", changed);
}
const mobileSnapshot = () => window.matchMedia(mobileQuery).matches;
const serverMobileSnapshot = () => false;

function isOutside(dialog: HTMLDialogElement, x: number, y: number) {
	const bounds = dialog.getBoundingClientRect();
	return x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom;
}

export function AccountPreviewDialog({
	mode: requestedMode,
	appearance,
	device,
	previewRef,
	buttonStyle,
	security,
	emailEnabled = true,
	grantOptions,
	onClose,
}: {
	mode: AccountMode;
	appearance: "light" | "dark";
	device: "desktop" | "mobile";
	previewRef: RefObject<HTMLDivElement | null>;
	buttonStyle: VegakeyAccountButtonStyle;
	security?: VegakeyAccountSecurityOptions | undefined;
	emailEnabled?: boolean | undefined;
	grantOptions?: PlaygroundGrantOptions | undefined;
	onClose(): void;
}) {
	const signedIn = usePlaygroundSignIn();
	const mode = signedIn ? requestedMode : "sign-in";
	const rounding = getVegakeyAccountRounding(buttonStyle);
	const mobileViewport = useSyncExternalStore(
		subscribeMobile,
		mobileSnapshot,
		serverMobileSnapshot,
	);
	const drawer = device === "mobile" || mobileViewport;
	const dialogRef = useRef<HTMLDialogElement | null>(null);
	const shellRef = useRef<HTMLDivElement | null>(null);
	const dismissed = useRef(false);
	const outsidePointer = useRef<{ x: number; y: number } | null>(null);
	useLayoutEffect(() => {
		const dialog = dialogRef.current;
		const preview = previewRef.current;
		if (drawer || !dialog || !preview) return;
		const desktop = window.matchMedia("(min-width: 1200px)");
		const reset = () => {
			dialog.style.removeProperty("top");
			dialog.style.removeProperty("bottom");
			dialog.style.removeProperty("margin-block");
		};
		const position = () => {
			if (!desktop.matches) return reset();
			const bounds = preview.getBoundingClientRect();
			const height = dialog.getBoundingClientRect().height;
			// Match the preview center while retaining the modal's viewport gutters.
			const top = Math.max(
				16,
				Math.min(bounds.top + bounds.height / 2 - height / 2, window.innerHeight - height - 16),
			);
			dialog.style.top = `${top}px`;
			dialog.style.bottom = "auto";
			dialog.style.marginBlock = "0";
		};
		const observer = new ResizeObserver(position);
		observer.observe(preview);
		observer.observe(dialog);
		window.addEventListener("resize", position);
		position();
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", position);
			reset();
		};
	}, [drawer, previewRef]);
	const attachDialog = useCallback((dialog: HTMLDialogElement | null) => {
		dialogRef.current = dialog;
		if (dialog && !dialog.open) dialog.showModal();
	}, []);
	const close = useCallback(() => {
		if (dismissed.current) return;
		dismissed.current = true;
		dialogRef.current?.close();
		// Commit dismissal before a new activation can reuse this closed dialog.
		flushSync(onClose);
	}, [onClose]);
	return (
		<VegakeyThemeProvider theme={appearance}>
			{/* Native backdrop clicks have keyboard equivalents through Escape and Close. */}
			{/* react-doctor-disable-next-line react-doctor/no-noninteractive-element-interactions */}
			<dialog
				ref={attachDialog}
				aria-label="Account preview"
				data-vegakey-theme={appearance}
				data-vegakey-account-dialog=""
				data-presentation={drawer ? "drawer" : "modal"}
				style={{
					...rounding.style,
					...(drawer && {
						borderBottomLeftRadius: 0,
						borderBottomRightRadius: 0,
						"--vegakey-account-shell-bottom-radius": "0px",
					}),
				}}
				onClose={close}
				onCancel={(event) => {
					event.preventDefault();
					close();
				}}
				onPointerDown={(event) => {
					if (!event.isPrimary || event.button !== 0) return;
					outsidePointer.current =
						event.target === event.currentTarget &&
						isOutside(event.currentTarget, event.clientX, event.clientY)
							? { x: event.clientX, y: event.clientY }
							: null;
				}}
				onPointerCancel={() => {
					outsidePointer.current = null;
				}}
				onClick={(event) => {
					const startedOutside = outsidePointer.current;
					outsidePointer.current = null;
					if (
						startedOutside &&
						event.target === event.currentTarget &&
						Math.hypot(event.clientX - startedOutside.x, event.clientY - startedOutside.y) <= 8 &&
						isOutside(event.currentTarget, event.clientX, event.clientY)
					)
						// Keep the modal in the top layer until the touch's click is consumed.
						close();
				}}
				{...stylex.props(s.dialog, appearance === "dark" && s.dark, drawer && s.drawer)}
			>
				<div
					ref={shellRef}
					{...stylex.props(s.shell, drawer && s.drawerShell)}
					data-vegakey-account-dialog-shell=""
				>
					<VegakeyControlSurface material="flat" continuousRadius={rounding.shellRadius} />
					{drawer && <AccountDrawerHandle shellRef={shellRef} onClose={close} />}
					<div {...stylex.props(s.content, drawer && s.drawerContent)}>
						{grantOptions && showsGrantPreview(mode, grantOptions) ? (
							<GrantPreview
								key={grantPreviewKey(grantOptions)}
								options={grantOptions}
								appearance={appearance}
								buttonStyle={buttonStyle}
								security={security}
								onClose={close}
							/>
						) : (
							<AccountDemo
								mode={mode}
								appearance={appearance}
								buttonStyle={buttonStyle}
								security={security}
								emailEnabled={emailEnabled}
								onClose={close}
								onDeny={close}
							/>
						)}
					</div>
				</div>
			</dialog>
		</VegakeyThemeProvider>
	);
}
