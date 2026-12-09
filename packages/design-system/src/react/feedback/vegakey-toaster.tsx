"use client";

import { useVegakeyTheme } from "../theme";
import * as stylex from "@stylexjs/stylex";
import { Toaster } from "sonner";
import type { ExternalToast, ToasterProps } from "sonner";

import { CheckCircleIcon, InfoIcon, TriangleAlertIcon, XIcon } from "../../icons";
import { SkeletonBox } from "skullet/react";
import { glassSurfaceStyles } from "../glass-surface/vegakey-glass-surface.stylex";
import { vegakeyToasterStyles as styles } from "./vegakey-toaster.stylex";

export type VegakeyToastOptions = ExternalToast;
export { toast as vegakeyToast } from "sonner";

export type VegakeyToasterProps = Readonly<
	Pick<ToasterProps, "dir" | "duration" | "id" | "position" | "theme" | "visibleToasts">
>;

export function VegakeyToaster({
	dir,
	duration = 4_500,
	id,
	position = "bottom-center",
	theme,
	visibleToasts = 3,
}: VegakeyToasterProps) {
	const inheritedTheme = useVegakeyTheme();
	const actualTheme = theme ?? inheritedTheme ?? "system";
	const toastClassName = stylex.props(
		glassSurfaceStyles.base,
		glassSurfaceStyles.strong,
		styles.toast,
	).className;

	return (
		<Toaster
			className={stylex.props(styles.toaster).className ?? ""}
			closeButton
			containerAriaLabel="Notifications"
			{...(dir === undefined ? {} : { dir })}
			duration={duration}
			gap={8}
			icons={{
				error: <TriangleAlertIcon {...stylex.props(styles.errorIcon)} size={24} />,
				info: <InfoIcon size={24} />,
				loading: <SkeletonBox width={24} height={24} radius="50%" />,
				success: <CheckCircleIcon {...stylex.props(styles.successIcon)} size={24} />,
				warning: <TriangleAlertIcon {...stylex.props(styles.warningIcon)} size={24} />,
				close: <XIcon size={20} />,
			}}
			{...(id === undefined ? {} : { id })}
			mobileOffset={16}
			offset={24}
			position={position}
			swipeDirections={["right"]}
			theme={actualTheme}
			toastOptions={{
				classNames: {
					actionButton: stylex.props(styles.actionButton).className ?? "",
					cancelButton: stylex.props(styles.actionButton, styles.cancelButton).className ?? "",
					closeButton: stylex.props(styles.closeButton).className ?? "",
					content: stylex.props(styles.content).className ?? "",
					description: stylex.props(styles.description).className ?? "",
					icon: stylex.props(styles.icon).className ?? "",
					title: stylex.props(styles.title).className ?? "",
					toast: toastClassName ?? "",
				},
				closeButtonAriaLabel: "Close notification",
				unstyled: true,
			}}
			visibleToasts={visibleToasts}
		/>
	);
}
