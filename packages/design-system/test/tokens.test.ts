import { readFileSync } from "node:fs";
import { fileURLToPath, URL as NodeURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
	VEGAKEY_ACCENTS,
	VEGAKEY_BORDERS,
	VEGAKEY_BREAKPOINTS,
	VEGAKEY_COPY,
	VEGAKEY_GRID,
	VEGAKEY_ICON_RULES,
	VEGAKEY_LIGHT_COLORS,
	VEGAKEY_BRAND,
	VEGAKEY_MOTION,
	VEGAKEY_NEUTRALS,
	VEGAKEY_RADII,
	VEGAKEY_SHADOWS,
	VEGAKEY_SPACE,
	VEGAKEY_TOKEN_DECLARATIONS,
	VEGAKEY_TOKEN_VALUES,
	VEGAKEY_TYPOGRAPHY,
	VEGAKEY_TYPE_RULES,
	VEGAKEY_WORLD_MARK,
	VEGAKEY_WORLD_MARK_SVG,
	createRecoveryCopy,
} from "../src";

describe("Vegakey design foundations", () => {
	it("keeps the product breakpoints stable", () => {
		expect(VEGAKEY_BREAKPOINTS).toEqual({
			marketing: 768,
			checkoutPage: 768,
			navigation: 720,
			featureGrid: 640,
			marketingCompact: 580,
			sdk: 560,
			marketingSmall: 420,
		});
	});

	it("exports the 8px soft grid and its explicit half-step exception", () => {
		expect(VEGAKEY_GRID).toEqual({ half: "4px", unit: "8px" });
		expect(VEGAKEY_SPACE).toEqual({
			0: "0px",
			half: "4px",
			1: "8px",
			2: "16px",
			3: "24px",
			4: "32px",
			5: "40px",
			6: "48px",
			7: "56px",
			8: "64px",
			10: "80px",
			12: "96px",
			16: "128px",
		});
		expect(VEGAKEY_RADII).toEqual({
			xs: "4px",
			sm: "8px",
			md: "16px",
			menu: "16px",
			menuRow: "max(0px, calc(var(--vegakey-radius-menu) - var(--vegakey-radius-menu-gap)))",
			lg: "24px",
			xl: "32px",
			xxl: "32px",
			cap: "9999px",
			pill: "9999px",
		});
		expect(VEGAKEY_ICON_RULES).toMatchObject({
			corner: "large",
			library: "Central Icons",
			masterGrid: 24,
			minimumHitTarget: 40,
			package: "@central-icons-react/round-outlined-radius-3-stroke-2",
			radius: 3,
			strokeLinecap: "round",
			strokeLinejoin: "round",
			strokeWidth: 2,
			style: "line",
		});
		expect(VEGAKEY_ICON_RULES.sizes).toEqual({ compact: 16, default: 24, feature: 32 });
		expect(VEGAKEY_MOTION.distance).toEqual({
			micro: "4px",
			small: "8px",
			base: "16px",
			medium: "24px",
			large: "32px",
		});
		expect(VEGAKEY_MOTION.duration.fast).toBe("250ms");
		expect(VEGAKEY_MOTION.spring.buttonSlide).toEqual({
			type: "spring",
			stiffness: 520,
			damping: 38,
		});
		expect(VEGAKEY_SHADOWS.controlRaised).toContain("drop-shadow");
		expect(VEGAKEY_SHADOWS.glass).toContain("drop-shadow");
		expect(VEGAKEY_SHADOWS.surface).toContain("0 0 0 1px");
		expect(VEGAKEY_TOKEN_DECLARATIONS).toContain(
			`--vegakey-shadow-glass: ${VEGAKEY_SHADOWS.glass};`,
		);
		expect(VEGAKEY_TOKEN_DECLARATIONS).toContain("--modal-close-dur: 150ms;");

		const styles = readFileSync(
			fileURLToPath(new NodeURL("../styles.css", import.meta.url)),
			"utf8",
		);
		const spatialTokens = {
			"--vegakey-grid": VEGAKEY_GRID.unit,
			"--vegakey-grid-half": VEGAKEY_GRID.half,
			"--vegakey-space-0": VEGAKEY_SPACE[0],
			"--vegakey-space-half": VEGAKEY_SPACE.half,
			"--vegakey-space-1": VEGAKEY_SPACE[1],
			"--vegakey-space-2": VEGAKEY_SPACE[2],
			"--vegakey-space-3": VEGAKEY_SPACE[3],
			"--vegakey-space-4": VEGAKEY_SPACE[4],
			"--vegakey-space-5": VEGAKEY_SPACE[5],
			"--vegakey-space-6": VEGAKEY_SPACE[6],
			"--vegakey-space-7": VEGAKEY_SPACE[7],
			"--vegakey-space-8": VEGAKEY_SPACE[8],
			"--vegakey-space-10": VEGAKEY_SPACE[10],
			"--vegakey-space-12": VEGAKEY_SPACE[12],
			"--vegakey-space-16": VEGAKEY_SPACE[16],
			"--vegakey-radius-xs": VEGAKEY_RADII.xs,
			"--vegakey-radius-sm": VEGAKEY_RADII.sm,
			"--vegakey-radius-md": VEGAKEY_RADII.md,
			"--vegakey-radius-menu": VEGAKEY_RADII.menu,
			"--vegakey-radius-menu-row": VEGAKEY_RADII.menuRow,
			"--vegakey-radius-lg": VEGAKEY_RADII.lg,
			"--vegakey-radius-xl": VEGAKEY_RADII.xl,
			"--vegakey-radius-cap": VEGAKEY_RADII.cap,
			"--distance-micro": VEGAKEY_MOTION.distance.micro,
			"--distance-small": VEGAKEY_MOTION.distance.small,
			"--distance-base": VEGAKEY_MOTION.distance.base,
			"--distance-medium": VEGAKEY_MOTION.distance.medium,
			"--distance-large": VEGAKEY_MOTION.distance.large,
		} as const;

		for (const [property, value] of Object.entries(spatialTokens)) {
			const declaration = `${property}: ${value};`;
			expect(VEGAKEY_TOKEN_VALUES[property as keyof typeof VEGAKEY_TOKEN_VALUES]).toBe(value);
			expect(VEGAKEY_TOKEN_DECLARATIONS).toContain(declaration);
			expect(styles.replace(/\s+/g, "")).toContain(declaration.replace(/\s+/g, ""));
		}
	});

	it("exports the semantic light palette and Allo UI typography", () => {
		expect(VEGAKEY_LIGHT_COLORS).toMatchObject({
			bg: "#ffffff",
			surface: "#f9f8f6",
			text: "#0a0a0a",
			muted: "#6c6c6c",
			sidebar: { background: "#ffffff", hover: "#f9f8f6", selected: "#f4f4f5", text: "#6c6c6c" },
			selected: { background: "#f4f4f5", text: "#0a0a0a" },
			menu: "#ffffff",
			menuHover: "#f4f4f5",
		});
		expect(VEGAKEY_TYPOGRAPHY).toEqual({
			fontFamily:
				'Allo, "Inter Variable", Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
			fontSize: {
				compact: 15,
				base: 16,
			},
			fontVariationSettings: '"ROND" 50',
			fontWeight: {
				regular: 400,
				medium: 500,
			},
			lineHeight: 20,
		});
		const stylesheet = readFileSync(
			fileURLToPath(new NodeURL("../styles.css", import.meta.url)),
			"utf8",
		);
		expect(stylesheet).toContain('font-family: "Allo";');
		expect(stylesheet).toContain('url("./fonts/AlloVariable.woff2") format("woff2")');
		expect(stylesheet).toContain("font-weight: 100 900;");
		expect(
			readFileSync(fileURLToPath(new NodeURL("../fonts/AlloVariable.woff2", import.meta.url)))
				.length,
		).toBeGreaterThan(0);

		const styles = readFileSync(
			fileURLToPath(new NodeURL("../styles.css", import.meta.url)),
			"utf8",
		);
		const normalizedStyles = styles.replace(/\s+/g, " ");
		const semanticTokens = {
			"--vegakey-bg": VEGAKEY_LIGHT_COLORS.bg,
			"--vegakey-surface": VEGAKEY_LIGHT_COLORS.surface,
			"--vegakey-text": VEGAKEY_LIGHT_COLORS.text,
			"--vegakey-muted": VEGAKEY_LIGHT_COLORS.muted,
			"--vegakey-sidebar-bg": VEGAKEY_LIGHT_COLORS.sidebar.background,
			"--vegakey-sidebar-hover": VEGAKEY_LIGHT_COLORS.sidebar.hover,
			"--vegakey-sidebar-selected": VEGAKEY_LIGHT_COLORS.sidebar.selected,
			"--vegakey-sidebar-text": VEGAKEY_LIGHT_COLORS.sidebar.text,
			"--vegakey-selected-bg": VEGAKEY_LIGHT_COLORS.selected.background,
			"--vegakey-selected-text": VEGAKEY_LIGHT_COLORS.selected.text,
			"--vegakey-menu": VEGAKEY_LIGHT_COLORS.menu,
			"--vegakey-menu-hover": VEGAKEY_LIGHT_COLORS.menuHover,
			"--vegakey-font-family": VEGAKEY_TYPOGRAPHY.fontFamily,
			"--vegakey-font-size-compact": `${VEGAKEY_TYPOGRAPHY.fontSize.compact}px`,
			"--vegakey-font-size-base": `${VEGAKEY_TYPOGRAPHY.fontSize.base}px`,
			"--vegakey-font-weight-regular": `${VEGAKEY_TYPOGRAPHY.fontWeight.regular}`,
			"--vegakey-font-weight-medium": `${VEGAKEY_TYPOGRAPHY.fontWeight.medium}`,
			"--vegakey-line-height-base": `${VEGAKEY_TYPOGRAPHY.lineHeight}px`,
		} as const;

		for (const [property, value] of Object.entries(semanticTokens)) {
			const declaration = `${property}: ${value};`;
			expect(VEGAKEY_TOKEN_VALUES[property as keyof typeof VEGAKEY_TOKEN_VALUES]).toBe(value);
			expect(VEGAKEY_TOKEN_DECLARATIONS).toContain(declaration);
			expect(normalizedStyles).toContain(declaration);
		}
	});

	it("keeps the published Vegakey mark SVG synchronized with its geometry", () => {
		const svg = readFileSync(
			fileURLToPath(new NodeURL("../vegakey-world-mark.svg", import.meta.url)),
			"utf8",
		);

		expect(svg).toBe(VEGAKEY_WORLD_MARK_SVG);
		expect(svg).toContain(`viewBox="${VEGAKEY_WORLD_MARK.viewBox}"`);
		for (const path of VEGAKEY_WORLD_MARK.paths) {
			expect(svg).toContain(`d="${path}"`);
		}
		expect(svg).toContain(`fill="${VEGAKEY_BRAND.color}"`);
		expect(svg).not.toContain("stroke=");
		expect(svg).not.toContain("opacity=");
		expect(VEGAKEY_BRAND).toMatchObject({ color: "#0735B5", mark: { viewBox: "0 0 100 100" } });
		expect(VEGAKEY_BRAND.mark.paths).toHaveLength(4);
	});

	it("keeps the absolute neutral ramp in sync across TypeScript and CSS", () => {
		expect(VEGAKEY_NEUTRALS).toEqual({
			0: "#f9f8f6",
			200: "#d5d9e2",
			400: "#999999",
			600: "#6c6c6c",
			800: "#262626",
			1000: "#0a0a0a",
		});

		const styles = readFileSync(
			fileURLToPath(new NodeURL("../styles.css", import.meta.url)),
			"utf8",
		);

		for (const [step, value] of Object.entries(VEGAKEY_NEUTRALS)) {
			const property = `--vegakey-neutral-${step}` as keyof typeof VEGAKEY_TOKEN_VALUES;
			const declaration = `${property}: ${value};`;

			expect(VEGAKEY_TOKEN_VALUES[property]).toBe(value);
			expect(VEGAKEY_TOKEN_DECLARATIONS).toContain(declaration);
			expect(styles).toContain(declaration);
		}
	});

	it("exports the soft merchant accent palette to TypeScript and CSS", () => {
		expect(VEGAKEY_ACCENTS).toEqual({
			sand: "oklch(0.65 0.075 80)",
			mint: "oklch(0.65 0.08 160)",
			aqua: "oklch(0.65 0.085 205)",
			sky: "oklch(0.65 0.09 245)",
			iris: "oklch(0.65 0.095 285)",
			lilac: "oklch(0.65 0.105 315)",
			rose: "oklch(0.65 0.105 355)",
			coral: "oklch(0.65 0.1 35)",
		});

		const styles = readFileSync(
			fileURLToPath(new NodeURL("../styles.css", import.meta.url)),
			"utf8",
		);

		for (const [name, value] of Object.entries(VEGAKEY_ACCENTS)) {
			const property = `--vegakey-accent-${name}` as keyof typeof VEGAKEY_TOKEN_VALUES;
			const declaration = `${property}: ${value};`;

			expect(VEGAKEY_TOKEN_VALUES[property]).toBe(value);
			expect(VEGAKEY_TOKEN_DECLARATIONS).toContain(declaration);
			expect(styles).toContain(declaration);
		}
	});

	it("exports low-contrast hairlines with a stronger accessibility fallback", () => {
		expect(VEGAKEY_BORDERS).toEqual({
			width: "0.5px",
			controlWidth: "1px",
			highContrastWidth: "1px",
			subtleOnLight: "#d5d9e28c",
			strongOnLight: "rgb(10 10 10 / 15%)",
			subtleOnDark: "#24272b99",
			strongOnDark: "#363738",
		});
		const styles = readFileSync(
			fileURLToPath(new NodeURL("../styles.css", import.meta.url)),
			"utf8",
		);

		const tokens = {
			"--vegakey-border-width": VEGAKEY_BORDERS.width,
			"--vegakey-control-border-width": VEGAKEY_BORDERS.controlWidth,
			"--vegakey-border-subtle-on-light": VEGAKEY_BORDERS.subtleOnLight,
			"--vegakey-border-strong-on-light": VEGAKEY_BORDERS.strongOnLight,
			"--vegakey-border-subtle-on-dark": VEGAKEY_BORDERS.subtleOnDark,
			"--vegakey-border-strong-on-dark": VEGAKEY_BORDERS.strongOnDark,
		} as const;

		for (const [property, value] of Object.entries(tokens)) {
			const declaration = `${property}: ${value};`;
			expect(VEGAKEY_TOKEN_VALUES[property as keyof typeof VEGAKEY_TOKEN_VALUES]).toBe(value);
			expect(VEGAKEY_TOKEN_DECLARATIONS).toContain(declaration);
			expect(styles).toContain(declaration);
		}

		expect(styles).toContain("--vegakey-border-width: 1px;");
	});

	it("keeps state and recovery copy direct", () => {
		expect(VEGAKEY_COPY.actions.addToCart).toBe("Add to Cart");
		expect(VEGAKEY_COPY.actions.buyNow).toBe("Buy Now");
		expect(VEGAKEY_COPY.actions.cart).toBe("Cart");
		expect(VEGAKEY_COPY.actions.completeOrder).toBe("Complete order");
		expect(VEGAKEY_COPY.actions.findCheckoutWindow).toBe("Press to find window");
		expect(VEGAKEY_COPY.actions.payNow).toBe("Pay Now");
		expect(VEGAKEY_COPY.actions.signIn).toBe("Sign In");
		expect(VEGAKEY_COPY.actions.tipNow).toBe("Tip Now");
		expect(VEGAKEY_COPY.states.openingCheckout).toBe("Opening checkout");
		expect(VEGAKEY_COPY.states.loadingCheckoutDetails).toBe("Loading the latest checkout details…");
		expect(VEGAKEY_COPY.states.openingAuth).toBe("Opening auth");
		expect(VEGAKEY_COPY.states.preparingSecureSignIn).toBe("Preparing secure sign-in…");
		expect(VEGAKEY_COPY.states.requestingConnection).toBe("Requesting Connection");
		expect(createRecoveryCopy("Connection failed.", "Choose a wallet and try again.")).toEqual({
			detail: "Choose a wallet and try again.",
			title: "Connection failed.",
		});
	});

	it("keeps button typography comfortably legible by default", () => {
		expect(VEGAKEY_TYPE_RULES.button).toEqual({
			fontSize: 16,
			fontWeight: 500,
			lineHeight: 20,
		});
		expect(VEGAKEY_TYPE_RULES.launcher).toEqual({
			fontSize: 16,
			fontWeight: 500,
			lineHeight: 20,
		});
	});
});
