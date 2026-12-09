import * as stylex from "@stylexjs/stylex";
import { VEGAKEY_BREAKPOINTS } from "@vegakey/design-system";
import { VegakeyPillSwitcher } from "@vegakey/design-system/react";
import type { ReactNode, RefObject } from "react";
import type { AccountPresentation } from "./account-code";
import { accountStyles as s } from "./accounts.stylex";
import { AmicroEntrance } from "./vegakey-transitions";

export function WorkbenchPreview({
	device,
	appearance,
	surface,
	previewRef,
	onDeviceChange,
	children,
}: {
	device: "desktop" | "mobile";
	appearance: "light" | "dark";
	surface: AccountPresentation;
	previewRef: RefObject<HTMLDivElement | null>;
	onDeviceChange: (device: "desktop" | "mobile") => void;
	children: ReactNode;
}) {
	return (
		<section
			id="account-preview"
			aria-label="Live account preview"
			{...stylex.props(s.previewPane)}
		>
			<div {...stylex.props(s.previewToolbar)}>
				<VegakeyPillSwitcher
					ariaLabel="Preview device"
					xstyle={[s.fullPill, s.deviceSwitcher, s.viewportCentered]}
					value={device}
					onValueChange={onDeviceChange}
					options={[
						{ value: "desktop", label: "Desktop" },
						{ value: "mobile", label: "Mobile" },
					]}
					optionXstyle={s.pillOption}
				/>
			</div>
			<AmicroEntrance className={stylex.props(s.stage).className ?? ""}>
				<div
					ref={previewRef}
					data-testid="account-preview-frame"
					data-device={device}
					data-appearance={appearance}
					data-sdk-breakpoint={VEGAKEY_BREAKPOINTS.sdk}
					{...stylex.props(s.buttonPreview, device === "mobile" && s.mobilePreview)}
				>
					{children}
				</div>
			</AmicroEntrance>
			<footer {...stylex.props(s.previewFooter)}>
				<span {...stylex.props(s.viewportCentered)}>
					{surface === "popup" ? "Opens in a separate window" : "Opens in this page"}
				</span>
			</footer>
		</section>
	);
}
