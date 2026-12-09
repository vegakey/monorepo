import * as stylex from "@stylexjs/stylex";
import { fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { VegakeyButton, VegakeyButtonLink, VegakeyThemeProvider } from "../src/react";
import { VEGAKEY_BRAND, VEGAKEY_TOKEN_VALUES, VEGAKEY_WORDMARK } from "../src";

const styles = stylex.create({
	legacy: { marginTop: 8 },
	modern: { marginBottom: 16 },
	provider: { minWidth: 40 },
	dynamic: (padding: number) => ({ paddingInline: padding }),
});

describe("Halfspan controls with Vegakey compatibility", () => {
	it("combines inherited controls, xstyle and legacy arrays while preserving refs and native CSS", () => {
		const ref = createRef<HTMLButtonElement>();
		const onClick = vi.fn();
		render(
			<VegakeyThemeProvider theme="dark" controlStyles={{ button: styles.provider }}>
				<VegakeyButton
					ref={ref}
					onClick={onClick}
					xstyle={styles.modern}
					style={[styles.legacy, styles.dynamic(24)]}
					nativeStyle={{ paddingInline: 32 }}
				>
					Continue
				</VegakeyButton>
			</VegakeyThemeProvider>,
		);
		const button = screen.getByRole("button", { name: "Continue" });
		for (const rule of [styles.provider, styles.modern, styles.legacy]) {
			expect(button.className).toContain(stylex.props(rule).className);
		}
		expect(button.style.paddingInline).toBe("32px");
		expect(ref.current).toBe(button);
		fireEvent.click(button);
		expect(onClick).toHaveBeenCalledOnce();
	});
	it("accepts Halfspan native style and retains anchor semantics", () => {
		render(
			<VegakeyButtonLink href="/docs" style={{ opacity: 0.5 }}>
				Read docs
			</VegakeyButtonLink>,
		);
		expect(screen.getByRole("link", { name: "Read docs" })).toHaveAttribute("href", "/docs");
		expect(screen.getByRole("link", { name: "Read docs" })).toHaveStyle({ opacity: "0.5" });
	});
	it("uses Vegakey identity for the new accent and primary semantic roles", () => {
		expect(VEGAKEY_TOKEN_VALUES["--vegakey-accent"]).toBe(VEGAKEY_BRAND.color);
		expect(VEGAKEY_TOKEN_VALUES["--vegakey-primary"]).toBe("#0a0a0a");
		expect(VEGAKEY_TOKEN_VALUES["--vegakey-on-accent"]).toBe("#ffffff");
		expect(VEGAKEY_BRAND.mark.paths).toHaveLength(4);
		expect(VEGAKEY_WORDMARK.paths).toHaveLength(7);
	});
});
