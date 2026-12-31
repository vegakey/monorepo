import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { VegakeyOtpCodeInput } from "../src/react";

describe("design-system form controls", () => {
	afterEach(cleanup);

	it("renders each opted-in OTP cell with the recessed control material", () => {
		const markup = renderToStaticMarkup(
			createElement(VegakeyOtpCodeInput, {
				controlSurface: true,
				disabled: false,
				onComplete: () => undefined,
			}),
		);

		expect(markup.match(/data-vegakey-control-recessed-host=""/gu)).toHaveLength(6);
		expect(markup.match(/data-vegakey-control-material="recessed"/gu)).toHaveLength(6);
	});

	it("keeps OTP surfaces continuous when the account requests pill controls", () => {
		const markup = renderToStaticMarkup(
			createElement(VegakeyOtpCodeInput, {
				controlSurface: true,
				controlShape: "pill",
				controlContinuousRadius: 999,
				disabled: false,
				invalid: true,
				ariaDescribedBy: "code-error",
				onComplete: () => undefined,
			}),
		);

		expect(markup.match(/data-vegakey-control-shape="continuous"/gu)).toHaveLength(6);
		expect(markup).not.toContain('data-vegakey-control-shape="pill"');
		expect(markup.match(/aria-invalid="true"/gu)).toHaveLength(6);
		expect(markup.match(/aria-describedby="code-error"/gu)).toHaveLength(6);
	});

	it("preserves code paste, autofill and keyboard navigation", () => {
		const onComplete = vi.fn();
		render(createElement(VegakeyOtpCodeInput, { disabled: false, onComplete }));
		const inputs = screen.getAllByRole("textbox");
		expect(inputs[0]).toHaveAttribute("autocomplete", "one-time-code");
		fireEvent.paste(inputs[0]!, { clipboardData: { getData: () => "123 456" } });
		expect(onComplete).toHaveBeenLastCalledWith("123456");
		expect(inputs[5]).toHaveFocus();
		fireEvent.keyDown(inputs[5]!, { key: "ArrowLeft" });
		expect(inputs[4]).toHaveFocus();
		fireEvent.keyDown(inputs[4]!, { key: "Backspace" });
		expect(inputs[4]).toHaveValue("");
		fireEvent.change(inputs[0]!, { target: { value: "654321" } });
		expect(onComplete).toHaveBeenLastCalledWith("654321");
	});
});
