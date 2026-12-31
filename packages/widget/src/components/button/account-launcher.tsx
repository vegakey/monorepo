import { VEGAKEY_MOTION, VEGAKEY_TYPOGRAPHY } from "@vegakey/design-system";
import { VegakeyButton, VegakeyLiquidGlass } from "@vegakey/design-system/react";
import type {
	VegakeyAccountButtonRadius,
	VegakeyAccountButtonSize,
	VegakeyAccountButtonVariant,
	VegakeyAccountLauncherTheme,
} from "../../account-launcher-types";
import * as stylex from "@stylexjs/stylex";
import { AnimatePresence, LazyMotion, domMax, MotionConfig, useReducedMotion } from "motion/react";
import * as m from "motion/react-m";
import {
	type ComponentProps,
	type CSSProperties,
	forwardRef,
	type ReactNode,
	type PointerEvent,
	useEffect,
	useRef,
	useState,
} from "react";
import { getControlProperties, getThemeProperties } from "../../react-styles";
import { VegakeyWorldMark } from "../brand/vegakey-world-mark";
import { stylexVariableName } from "../../widget-vars.stylex";
import { amicroGlowStyles, launcherGlowVars } from "./amicro-glow.stylex";
import { accountLauncherStyles } from "./account-launcher.stylex";

export interface VegakeyAccountLauncherAppearance {
	readonly material?: "flat" | "glass" | undefined;
	readonly fontWeight?: 400 | 500 | 600 | 700 | undefined;
	readonly radius: VegakeyAccountButtonRadius;
	readonly size: VegakeyAccountButtonSize;
	readonly theme?: VegakeyAccountLauncherTheme | undefined;
	readonly variant: VegakeyAccountButtonVariant;
}

export type VegakeyAccountLauncherProps = Omit<
	ComponentProps<"button">,
	"children" | "className" | "render"
> & {
	badge?: number | string | undefined;
	className?: string | undefined;
	appearance?: VegakeyAccountLauncherAppearance | undefined;
	animateLabel?: boolean | undefined;
	connected?: boolean | undefined;
	iconOnly?: boolean | undefined;
	label: string;
	markGap?: "default" | "none" | "tight" | undefined;
	markSize?: number | string | undefined;
	showMark?: boolean | undefined;
	raisedEdge?: boolean | undefined;
	hoverGlow?: boolean | undefined;
	popupOpen?: boolean | undefined;
	pending?: boolean | undefined;
	trailingIcon?: ReactNode | undefined;
	trailingIconActive?: boolean | undefined;
};

// Motion's style contains native CSS. Keep it out of the button's StyleX style slot.
const LauncherMotionHost = forwardRef<
	HTMLButtonElement,
	Omit<ComponentProps<typeof VegakeyButton>, "style"> & {
		buttonProps?: ComponentProps<"button"> | undefined;
		style?: CSSProperties | undefined;
	}
>(function LauncherMotionHost({ buttonProps, style, nativeStyle, ...props }, ref) {
	// Native drag and animation handlers must bypass Motion's gesture prop names.
	return (
		<VegakeyButton
			{...buttonProps}
			{...props}
			ref={ref}
			nativeStyle={{ ...nativeStyle, ...style }}
		/>
	);
});
const MotionLauncherButton = m.create(LauncherMotionHost);

function shouldReduceMotion() {
	return (
		typeof window.matchMedia === "function" &&
		window.matchMedia("(prefers-reduced-motion: reduce)").matches
	);
}

const labelSwapTransition = {
	duration: Number.parseFloat(VEGAKEY_MOTION.duration.quick) / 1000,
	ease: "easeInOut",
} as const;

function AnimatedLauncherLabel({ label }: { readonly label: string }) {
	const reduceMotion = useReducedMotion();

	return (
		<span {...stylex.props(accountLauncherStyles.labelSlot)} data-vegakey-launcher-label="">
			{/* Keep the outgoing label in flow until it fades so shorter text cannot clip it. */}
			<AnimatePresence initial={false} mode="wait">
				<m.span
					{...stylex.props(accountLauncherStyles.label)}
					animate={{ filter: "blur(0px)", opacity: 1, y: 0 }}
					data-vegakey-launcher-label-state={label}
					exit={
						reduceMotion
							? { opacity: 0 }
							: {
									filter: `blur(${VEGAKEY_MOTION.blur.small})`,
									opacity: 0,
									y: -Number.parseFloat(VEGAKEY_MOTION.distance.micro),
								}
					}
					initial={
						reduceMotion
							? false
							: {
									filter: `blur(${VEGAKEY_MOTION.blur.small})`,
									opacity: 0,
									y: Number.parseFloat(VEGAKEY_MOTION.distance.micro),
								}
					}
					key={label}
					transition={reduceMotion ? { duration: 0 } : labelSwapTransition}
				>
					{label}
				</m.span>
			</AnimatePresence>
		</span>
	);
}

function useLauncherPress({
	onKeyDown,
	onPointerDown,
	unavailable,
}: Pick<VegakeyAccountLauncherProps, "onKeyDown" | "onPointerDown"> & {
	unavailable: boolean | undefined;
}) {
	const pressRef = useRef<Animation | null>(null);

	useEffect(
		() => () => {
			pressRef.current?.cancel();
		},
		[],
	);

	function pressButton(button: HTMLButtonElement) {
		if (unavailable || shouldReduceMotion() || typeof button.animate !== "function") return;

		pressRef.current?.cancel();
		pressRef.current = button.animate(
			[
				{ transform: "scale(1)" },
				{ offset: 0.4, transform: `scale(${VEGAKEY_MOTION.scale.small})` },
				{ transform: "scale(1)" },
			],
			{
				duration: Number.parseFloat(VEGAKEY_MOTION.duration.fast),
				easing: VEGAKEY_MOTION.easing.smoothOut,
			},
		);
	}

	const handlePointerDown: NonNullable<ComponentProps<"button">["onPointerDown"]> = (event) => {
		onPointerDown?.(event);
		if (!event.defaultPrevented && event.pointerType !== "touch") {
			pressButton(event.currentTarget);
		}
	};

	const handleKeyDown: NonNullable<ComponentProps<"button">["onKeyDown"]> = (event) => {
		onKeyDown?.(event);
	};

	return { handlePointerDown, handleKeyDown };
}

export const VegakeyAccountLauncher = forwardRef<HTMLButtonElement, VegakeyAccountLauncherProps>(
	function VegakeyAccountLauncher(
		{
			appearance,
			animateLabel = false,
			badge,
			connected = false,
			className,
			iconOnly = false,
			label,
			markGap = "default",
			markSize,
			showMark = true,
			raisedEdge = false,
			hoverGlow = false,
			disabled,
			onPointerEnter,
			onPointerMove,
			onPointerLeave,
			onFocus,
			onBlur,
			onKeyDown,
			onPointerDown,
			popupOpen = false,
			pending = false,
			style,
			trailingIcon,
			trailingIconActive = false,
			...props
		},
		ref,
	) {
		const reduceMotion = useReducedMotion();
		const [revealsFromIcon] = useState(pending);
		const unavailable = disabled || pending;
		const resolvedMarkSize =
			markSize ?? (iconOnly ? 32 : "var(--vegakey-launcher-icon-size, 24px)");
		const iconClassName = stylex.props(
			accountLauncherStyles.icon,
			markGap === "tight" && accountLauncherStyles.iconTightGap,
			markGap === "none" && accountLauncherStyles.iconNoGap,
			trailingIconActive && accountLauncherStyles.iconInactive,
		).className;
		const labelClassName = stylex.props(accountLauncherStyles.label).className;
		const trailingIconClassName = stylex.props(
			accountLauncherStyles.trailingIcon,
			trailingIconActive && accountLauncherStyles.trailingIconActive,
		).className;
		const badgeClassName = stylex.props(accountLauncherStyles.badge).className;
		const connectionDotClassName = stylex.props(accountLauncherStyles.connectionDot).className;
		const appearanceProperties = appearance
			? {
					...getControlProperties({
						radius: appearance.radius,
						size: appearance.size,
						variant: appearance.variant,
					}),
					...getThemeProperties(appearance.theme),
					borderRadius: "var(--vegakey-interactive-radius)",
					fontWeight: appearance.fontWeight,
					fontVariationSettings: VEGAKEY_TYPOGRAPHY.fontVariationSettings,
				}
			: undefined;
		const usesRoundCorners = appearance?.radius === "pill";
		const glass = appearance?.material === "glass";
		const glowRef = useRef<HTMLSpanElement>(null);
		const [hovered, setHovered] = useState(false);
		const [focused, setFocused] = useState(false);
		function moveGlow(event: PointerEvent<HTMLButtonElement>) {
			if (!hoverGlow || unavailable || event.pointerType === "touch" || shouldReduceMotion())
				return;
			const bounds = event.currentTarget.getBoundingClientRect();
			glowRef.current?.style.setProperty(
				stylexVariableName(launcherGlowVars.x),
				`${event.clientX - bounds.left}px`,
			);
			glowRef.current?.style.setProperty(
				stylexVariableName(launcherGlowVars.y),
				`${event.clientY - bounds.top}px`,
			);
		}
		const { handlePointerDown, handleKeyDown } = useLauncherPress({
			onKeyDown,
			onPointerDown,
			unavailable,
		});

		return (
			<MotionConfig reducedMotion="user">
				<LazyMotion features={domMax}>
					<MotionLauncherButton
						buttonProps={props}
						aria-busy={pending || props["aria-busy"] || false}
						aria-label={props["aria-label"] ?? (pending ? "Loading" : undefined)}
						controlShape={usesRoundCorners ? "pill" : "continuous"}
						disabled={unavailable}
						className={className}
						data-vegakey-account-launcher=""
						data-vegakey-launcher-material={glass ? "glass" : "flat"}
						data-vegakey-corner={usesRoundCorners ? "round" : undefined}
						data-connected={connected || undefined}
						data-icon-only={pending || iconOnly}
						data-mark-gap={markGap}
						data-popup-open={popupOpen || undefined}
						data-pending={pending || undefined}
						data-trailing-icon-active={trailingIconActive || undefined}
						nativeStyle={{
							...appearanceProperties,
							...style,
							...(pending
								? {
										"--vegakey-action-background-disabled":
											"var(--vegakey-action-background, var(--vegakey-neutral-1000))",
										"--vegakey-action-text-disabled":
											"var(--vegakey-action-text, var(--vegakey-neutral-0))",
									}
								: {}),
						}}
						style={{
							...(style?.borderRadius !== undefined
								? { borderRadius: style.borderRadius }
								: appearanceProperties
									? { borderRadius: appearanceProperties.borderRadius }
									: {}),
							...(pending && !iconOnly
								? { width: style?.height ?? "var(--vegakey-interactive-height, 40px)" }
								: {}),
						}}
						layout={!reduceMotion}
						layoutDependency={pending}
						initial={false}
						transition={{
							layout: reduceMotion ? { duration: 0 } : VEGAKEY_MOTION.spring.websiteReveal,
						}}
						onKeyDown={handleKeyDown}
						onPointerDown={handlePointerDown}
						onPointerEnter={(event) => {
							onPointerEnter?.(event);
							if (event.defaultPrevented || !hoverGlow || unavailable) return;
							moveGlow(event);
							setHovered(event.pointerType !== "touch");
						}}
						onPointerMove={(event) => {
							onPointerMove?.(event);
							if (!event.defaultPrevented) moveGlow(event);
						}}
						onPointerLeave={(event) => {
							onPointerLeave?.(event);
							setHovered(false);
						}}
						onFocus={(event) => {
							onFocus?.(event);
							if (event.defaultPrevented || !hoverGlow || unavailable) return;
							const visible = event.currentTarget.matches(":focus-visible");
							if (visible) {
								glowRef.current?.style.removeProperty(stylexVariableName(launcherGlowVars.x));
								glowRef.current?.style.removeProperty(stylexVariableName(launcherGlowVars.y));
							}
							setFocused(visible);
						}}
						onBlur={(event) => {
							onBlur?.(event);
							setFocused(false);
						}}
						ref={ref}
						xstyle={[
							accountLauncherStyles.root,
							glass ? accountLauncherStyles.glass : accountLauncherStyles.flat,
							hoverGlow && amicroGlowStyles.host,
							raisedEdge && accountLauncherStyles.raisedEdge,
							popupOpen && !glass && accountLauncherStyles.popupOpen,
							iconOnly && accountLauncherStyles.iconOnly,
							pending && !iconOnly && accountLauncherStyles.pending,
							(pending || revealsFromIcon) && accountLauncherStyles.revealing,
						]}
						variant={popupOpen ? "muted" : "primary"}
					>
						{glass && <VegakeyLiquidGlass />}
						{hoverGlow && (
							<span
								{...stylex.props(
									amicroGlowStyles.layer,
									!unavailable && (hovered || focused) && amicroGlowStyles.active,
								)}
								aria-hidden="true"
								data-vegakey-amicro-glow=""
								ref={glowRef}
							/>
						)}
						<m.span
							{...stylex.props(
								accountLauncherStyles.content,
								revealsFromIcon && accountLauncherStyles.revealingContent,
							)}
							layout={reduceMotion ? false : "position"}
							layoutDependency={pending}
							transition={reduceMotion ? { duration: 0 } : VEGAKEY_MOTION.spring.websiteReveal}
						>
							{pending || iconOnly || showMark ? (
								<span
									className={
										pending || iconOnly
											? stylex.props(accountLauncherStyles.icon, accountLauncherStyles.iconNoGap)
													.className
											: iconClassName
									}
									style={{
										width:
											pending || iconOnly ? resolvedMarkSize : trailingIconActive ? 0 : markSize,
										transitionProperty: revealsFromIcon ? "none" : undefined,
									}}
								>
									<VegakeyWorldMark aria-hidden="true" size={resolvedMarkSize} />
								</span>
							) : null}
							{!pending && !iconOnly ? (
								<m.span
									{...stylex.props(accountLauncherStyles.content)}
									initial={revealsFromIcon && !reduceMotion ? { opacity: 0 } : false}
									animate={{ opacity: 1 }}
									transition={{
										opacity: {
											delay: revealsFromIcon && !reduceMotion ? 0.14 : 0,
											duration: reduceMotion ? 0 : 0.14,
										},
									}}
								>
									{animateLabel ? (
										<AnimatedLauncherLabel label={label} />
									) : (
										<span className={labelClassName}>{label}</span>
									)}
									{trailingIcon ? (
										<span aria-hidden="true" className={trailingIconClassName}>
											{trailingIcon}
										</span>
									) : null}
								</m.span>
							) : null}
						</m.span>
						{!pending && badge !== undefined ? (
							<span className={badgeClassName} aria-hidden="true">
								{badge}
							</span>
						) : null}
						{!pending && connected ? (
							<span className={connectionDotClassName} aria-hidden="true" />
						) : null}
					</MotionLauncherButton>
				</LazyMotion>
			</MotionConfig>
		);
	},
);
