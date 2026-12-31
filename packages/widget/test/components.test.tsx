import { VEGAKEY_MOTION, VEGAKEY_RADII } from "@vegakey/design-system";
import * as stylex from "@stylexjs/stylex";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import {
	VegakeyButton,
	VegakeyFormLabel,
	VegakeyInlineMessage,
	VegakeyInput,
	VegakeyInputShell,
	VegakeySkeletonRow,
	VegakeyStateCopy,
	VegakeyStatePanel,
	VegakeyStateText,
	VegakeyStateTitle,
} from "../src/components";
import { VegakeyAccountLauncher } from "../src/components/button/account-launcher";
import { VegakeyAccountButton } from "../src/accounts";
import { accountLauncherStyles } from "../src/components/button/account-launcher.stylex";

describe("reusable widget components", () => {
	it("preserves native button and form semantics", () => {
		render(
			<main data-vegakey-design-system>
				<VegakeyFormLabel htmlFor="merchant-name">Merchant name</VegakeyFormLabel>
				<VegakeyInputShell>
					<VegakeyInput id="merchant-name" autoComplete="organization" />
				</VegakeyInputShell>
				<VegakeyButton variant="secondary">Save merchant</VegakeyButton>
			</main>,
		);

		expect(screen.getByLabelText("Merchant name")).toHaveAttribute("autocomplete", "organization");
		expect(screen.getByLabelText("Merchant name").parentElement).toHaveAttribute(
			"data-vegakey-input-shell",
			"",
		);
		expect(screen.getByRole("button", { name: "Save merchant" })).toHaveAttribute("type", "button");
	});

	it("exposes reusable empty, status, and loading states", () => {
		render(
			<main data-vegakey-design-system>
				<VegakeyStatePanel>
					<VegakeyStateCopy>
						<VegakeyStateTitle>No orders yet</VegakeyStateTitle>
						<VegakeyStateText>Completed orders will appear here.</VegakeyStateText>
					</VegakeyStateCopy>
				</VegakeyStatePanel>
				<VegakeyInlineMessage role="status" tone="success">
					Order synchronized.
				</VegakeyInlineMessage>
				<VegakeySkeletonRow data-testid="loading-row" />
			</main>,
		);

		expect(screen.getByText("No orders yet")).toBeInTheDocument();
		expect(screen.getByRole("status")).toHaveTextContent("Order synchronized.");
		expect(screen.getByTestId("loading-row")).toHaveAttribute("aria-hidden", "true");
	});

	it("keeps account marks and keyboard interaction still while pressing the whole button", () => {
		const animate = vi.fn(() => ({ cancel: vi.fn() }) as unknown as Animation);
		const originalAnimate = Element.prototype.animate;
		Object.defineProperty(Element.prototype, "animate", { configurable: true, value: animate });
		try {
			render(<VegakeyAccountButton label="Sign in" />);
			const launcher = screen.getByRole("button", { name: "Sign in" });
			fireEvent.pointerDown(launcher);
			expect(animate).toHaveBeenCalledTimes(1);
			expect(animate.mock.instances[0]).toBe(launcher);
			fireEvent.keyDown(launcher, { key: "Enter" });
			fireEvent.keyDown(launcher, { key: " " });
			fireEvent.pointerEnter(launcher);
			expect(animate).toHaveBeenCalledTimes(1);
		} finally {
			if (originalAnimate)
				Object.defineProperty(Element.prototype, "animate", {
					configurable: true,
					value: originalAnimate,
				});
			else Reflect.deleteProperty(Element.prototype, "animate");
		}
	});

	it.each([
		{ size: "xs", height: "32px", font: "14px", line: "20px", icon: "16px" },
		{ size: "sm", height: "40px", font: "15px", line: "20px", icon: "16px" },
		{ size: "md", height: "48px", font: "16px", line: "20px", icon: "24px" },
		{ size: "lg", height: "64px", font: "17px", line: "24px", icon: "24px" },
	] as const)(
		"preserves the active account $size proportions",
		({ size, height, font, line, icon }) => {
			render(
				<VegakeyAccountButton
					appearance={{ size, radius: "md", variant: "solid" }}
					label="Sign in"
				/>,
			);
			expect(screen.getByRole("button", { name: "Sign in" })).toHaveStyle({
				"--vegakey-interactive-height": height,
				"--vegakey-launcher-font-size": font,
				"--vegakey-launcher-line-height": line,
				"--vegakey-launcher-icon-size": icon,
				"--vegakey-launcher-gap": "var(--vegakey-space-1)",
			});
		},
	);

	it("styles a standalone account launcher before a widget root mounts", () => {
		render(
			<VegakeyAccountLauncher
				appearance={{
					radius: "pill",
					size: "sm",
					theme: { ctaColor: "#f8fafa", ctaForegroundColor: "#111114" },
					variant: "solid",
				}}
				disabled
				label="Sign in"
				type="button"
			/>,
		);

		const launcher = screen.getByRole("button", { name: "Sign in" });
		expect(launcher).toBeDisabled();
		expect(launcher).toHaveAttribute("data-vegakey-button", "");
		expect(launcher).toHaveAttribute("data-vegakey-button-variant", "primary");
		expect(launcher).toHaveAttribute("data-vegakey-corner", "round");
		expect(launcher.className.split(" ").length).toBeGreaterThan(1);
		expect(launcher).toHaveStyle({
			"--vegakey-cta-bg": "#f8fafa",
			"--vegakey-cta-text": "#111114",
			"--vegakey-interactive-height": "40px",
			"--vegakey-interactive-radius": VEGAKEY_RADII.pill,
			"--vegakey-launcher-font-size": "15px",
			"--vegakey-launcher-icon-size": "16px",
			"--vegakey-launcher-line-height": "20px",
		});
	});

	it("uses the design-system muted button tier while an account popup is open", () => {
		render(<VegakeyAccountLauncher label="Press to find window" popupOpen type="button" />);

		const launcher = screen.getByRole("button", { name: "Press to find window" });
		expect(launcher).toHaveAttribute("data-vegakey-button-variant", "muted");
		expect(launcher).toHaveClass(stylex.props(accountLauncherStyles.popupOpen).className as string);
		expect(launcher.querySelector("[data-vegakey-world-mark] path")).toHaveAttribute(
			"fill",
			"currentColor",
		);
	});

	it("forwards its button ref through the design-system control", () => {
		const ref = createRef<HTMLButtonElement>();
		render(<VegakeyAccountLauncher label="Sign in" ref={ref} type="button" />);

		expect(ref.current).toBe(screen.getByRole("button", { name: "Sign in" }));
	});

	it.each([
		{ expected: "var(--vegakey-radius-md)", radius: "lg", round: false },
		{ expected: "20px", radius: "xl", round: false },
		{ expected: VEGAKEY_RADII.pill, radius: "pill", round: true },
	] as const)("keeps $radius launcher corners distinct", ({ expected, radius, round }) => {
		render(
			<VegakeyAccountLauncher
				appearance={{ radius, size: "md", variant: "solid" }}
				label="Sign in"
				type="button"
			/>,
		);

		const launcher = screen.getByRole("button", { name: "Sign in" });
		expect(launcher).toHaveStyle({
			"--vegakey-interactive-radius": expected,
		});
		if (round) {
			expect(launcher).toHaveAttribute("data-vegakey-corner", "round");
		} else {
			expect(launcher).not.toHaveAttribute("data-vegakey-corner");
		}
	});

	it.each([
		{ expected: "12px", size: "xs" },
		{ expected: "16px", size: "sm" },
		{ expected: "20px", size: "md" },
		{ expected: "28px", size: "lg" },
	] as const)("keeps xl distinct from pill at the $size button size", ({ expected, size }) => {
		render(
			<>
				<VegakeyAccountLauncher
					appearance={{ radius: "xl", size, variant: "solid" }}
					label={`XL ${size}`}
					type="button"
				/>
				<VegakeyAccountLauncher
					appearance={{ radius: "pill", size, variant: "solid" }}
					label={`Pill ${size}`}
					type="button"
				/>
			</>,
		);

		expect(screen.getByRole("button", { name: `XL ${size}` })).toHaveStyle({
			"--vegakey-interactive-radius": expected,
		});
		expect(screen.getByRole("button", { name: `Pill ${size}` })).toHaveStyle({
			"--vegakey-interactive-radius": VEGAKEY_RADII.pill,
		});
	});

	it.each([
		{
			fontSize: "14px",
			gap: "var(--vegakey-space-1)",
			height: "32px",
			iconSize: "16px",
			lineHeight: "20px",
			size: "xs",
		},
		{
			fontSize: "15px",
			gap: "var(--vegakey-space-1)",
			height: "40px",
			iconSize: "16px",
			lineHeight: "20px",
			size: "sm",
		},
		{
			fontSize: "16px",
			gap: "var(--vegakey-space-1)",
			height: "48px",
			iconSize: "24px",
			lineHeight: "20px",
			size: "md",
		},
		{
			fontSize: "17px",
			gap: "var(--vegakey-space-1)",
			height: "64px",
			iconSize: "24px",
			lineHeight: "24px",
			size: "lg",
		},
	] as const)(
		"scales $size launcher content with the button",
		({ fontSize, gap, height, iconSize, lineHeight, size }) => {
			render(
				<VegakeyAccountLauncher
					appearance={{ radius: "pill", size, variant: "solid" }}
					label="Sign in"
					type="button"
				/>,
			);

			const launcher = screen.getByRole("button", { name: "Sign in" });
			const mark = launcher.querySelector("[data-vegakey-world-mark]");

			expect(launcher).toHaveStyle({
				"--vegakey-interactive-height": height,
				"--vegakey-launcher-font-size": fontSize,
				"--vegakey-launcher-gap": gap,
				"--vegakey-launcher-icon-size": iconSize,
				"--vegakey-launcher-line-height": lineHeight,
			});
			expect(mark).toHaveStyle({
				height: "var(--vegakey-launcher-icon-size, 24px)",
				width: "var(--vegakey-launcher-icon-size, 24px)",
			});
		},
	);

	it("keeps the design-system gap exact for a custom Vegakey mark size", () => {
		render(
			<VegakeyAccountLauncher label="Sign In" markGap="default" markSize={20} type="button" />,
		);

		const launcher = screen.getByRole("button", { name: "Sign In" });
		const markSlot = launcher.querySelector("[data-vegakey-world-mark]")?.parentElement;

		expect(launcher).toHaveAttribute("data-mark-gap", "default");
		expect(markSlot).toHaveStyle({ width: "20px" });
		expect(markSlot?.querySelector("svg")).toHaveAttribute("width", "20");
	});

	it.each([
		{ initialLabel: "Sign in", nextLabel: "Press to find window" },
		{ initialLabel: "Manage account", nextLabel: "Sign in" },
		{ initialLabel: "Press to find window", nextLabel: "Sign in" },
	])(
		"uses the shared text swap for $initialLabel launcher states",
		async ({ initialLabel, nextLabel }) => {
			const { rerender } = render(
				<VegakeyAccountLauncher animateLabel label={initialLabel} type="button" />,
			);

			const launcher = screen.getByRole("button", { name: initialLabel });
			expect(launcher.querySelector("[data-vegakey-launcher-label]")).not.toBeNull();
			expect(
				launcher.querySelector(`[data-vegakey-launcher-label-state="${initialLabel}"]`),
			).not.toBeNull();

			rerender(
				<VegakeyAccountLauncher
					animateLabel
					aria-label={nextLabel}
					label={nextLabel}
					type="button"
				/>,
			);

			expect(screen.getByRole("button", { name: nextLabel })).toBeVisible();
			await waitFor(() => {
				expect(
					launcher.querySelector(`[data-vegakey-launcher-label-state="${nextLabel}"]`),
				).not.toBeNull();
				expect(
					launcher.querySelector(`[data-vegakey-launcher-label-state="${initialLabel}"]`),
				).toBeNull();
			});
		},
	);

	it("slides a trailing status icon into the labeled launcher", () => {
		const { rerender } = render(
			<VegakeyAccountLauncher
				label="Sign in"
				trailingIcon={<span data-testid="status-arrow">→</span>}
				type="button"
			/>,
		);

		const initial = screen.getByRole("button", { name: "Sign in" });
		expect(initial).not.toHaveAttribute("data-trailing-icon-active");
		expect(screen.getByTestId("status-arrow")).toBeInTheDocument();

		rerender(
			<VegakeyAccountLauncher
				label="Manage account"
				trailingIcon={<span data-testid="status-arrow">→</span>}
				trailingIconActive
				type="button"
			/>,
		);

		expect(screen.getByRole("button", { name: "Manage account" })).toHaveAttribute(
			"data-trailing-icon-active",
			"true",
		);
	});

	it("keeps the Vegakey mark still when a launcher has directional icon motion", () => {
		const animation = { cancel: vi.fn() } as unknown as Animation;
		const animate = vi.fn(() => animation);
		const originalAnimate = Element.prototype.animate;
		const originalMatchMedia = window.matchMedia;
		Object.defineProperty(Element.prototype, "animate", {
			configurable: true,
			value: animate,
		});
		Object.defineProperty(window, "matchMedia", {
			configurable: true,
			value: vi.fn(
				() =>
					({
						matches: false,
						addEventListener: vi.fn(),
						removeEventListener: vi.fn(),
						addListener: vi.fn(),
						removeListener: vi.fn(),
					}) as unknown as MediaQueryList,
			),
		});

		try {
			render(
				<VegakeyAccountLauncher
					label="Sign in"
					trailingIcon={<span aria-hidden="true">→</span>}
					type="button"
				/>,
			);
			const launcher = screen.getByRole("button", { name: "Sign in" });

			const touchPointerDown = new MouseEvent("pointerdown", { bubbles: true });
			Object.defineProperty(touchPointerDown, "pointerType", { value: "touch" });
			fireEvent(launcher, touchPointerDown);
			expect(animate).not.toHaveBeenCalled();

			fireEvent.keyDown(launcher, { key: "Enter" });
			expect(animate).not.toHaveBeenCalled();
			expect(animate).not.toHaveBeenCalledWith(
				[
					{ transform: "translateX(0)" },
					{ offset: 0.4, transform: `translateX(${VEGAKEY_MOTION.distance.micro})` },
					{ transform: "translateX(0)" },
				],
				expect.anything(),
			);
		} finally {
			if (originalAnimate) {
				Object.defineProperty(Element.prototype, "animate", {
					configurable: true,
					value: originalAnimate,
				});
			} else {
				Reflect.deleteProperty(Element.prototype, "animate");
			}
			if (originalMatchMedia) {
				Object.defineProperty(window, "matchMedia", {
					configurable: true,
					value: originalMatchMedia,
				});
			} else {
				Reflect.deleteProperty(window, "matchMedia");
			}
		}
	});
});
