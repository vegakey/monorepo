import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VegakeyOtpCodeInput } from "../src/react/form/otp-code-input";

const agentProps = {
	length: 8,
	allowedCharacters: "0123456789ABCDEFGHJKMNPQRSTVWXYZ",
	separatorAfter: 4,
	label: "Agent code",
	autoFocus: false,
	disabled: false,
} as const;

function cells() {
	return screen.getAllByRole<HTMLInputElement>("textbox");
}
function paste(input: HTMLInputElement, value: string) {
	fireEvent.paste(input, { clipboardData: { getData: () => value } });
}
function values() {
	return cells().map((cell) => cell.value);
}

afterEach(cleanup);

describe("VegakeyOtpCodeInput", () => {
	it("retains six numeric cells, first-cell autofocus and completion deduplication by default", async () => {
		const user = userEvent.setup();
		const onComplete = vi.fn();
		const firstInputRef = createRef<HTMLInputElement>();
		render(
			<VegakeyOtpCodeInput
				disabled={false}
				firstInputRef={firstInputRef}
				onComplete={onComplete}
			/>,
		);
		expect(cells()).toHaveLength(6);
		expect(screen.getByRole("group", { name: "Verification code" })).toBeInTheDocument();
		expect(cells()[0]).toHaveFocus();
		expect(firstInputRef.current).toBe(cells()[0]);
		expect(cells()[0]).toHaveAttribute("inputmode", "numeric");
		expect(cells()[0]).not.toHaveAttribute("autocapitalize");
		expect(cells()[0]).not.toHaveAttribute("autocorrect");
		expect(cells()[0]).toHaveAttribute("autocomplete", "one-time-code");
		expect(cells()[5]).toHaveAccessibleName("Digit 6");
		paste(cells()[0]!, "a12-34 56z7");
		expect(values()).toEqual(["1", "2", "3", "4", "5", "6"]);
		expect(cells()[5]).toHaveFocus();
		expect(onComplete).toHaveBeenCalledExactlyOnceWith("123456");
		paste(cells()[0]!, "123456");
		expect(onComplete).toHaveBeenCalledTimes(1);
		await user.keyboard("{Backspace}");
		expect(cells()[5]).toHaveValue("");
		expect(cells()[5]).toHaveFocus();
		await user.keyboard("6");
		expect(onComplete).toHaveBeenCalledTimes(2);
	});

	it("retains invalid reset, disabled cells and per-cell error descriptions", () => {
		const { rerender } = render(<VegakeyOtpCodeInput disabled={false} />);
		paste(cells()[0]!, "123456");
		rerender(<VegakeyOtpCodeInput disabled={false} invalid ariaDescribedBy="code-error" />);
		expect(values()).toEqual(Array(6).fill(""));
		expect(cells()[0]).toHaveFocus();
		for (const cell of cells()) {
			expect(cell).toHaveAttribute("aria-invalid", "true");
			expect(cell).toHaveAttribute("aria-describedby", "code-error");
		}
		rerender(<VegakeyOtpCodeInput disabled />);
		for (const cell of cells()) expect(cell).toBeDisabled();
	});

	it("pastes eight uppercase characters across a visible dash despite single-character maxlength", () => {
		const onChange = vi.fn();
		const onComplete = vi.fn();
		render(<VegakeyOtpCodeInput {...agentProps} onChange={onChange} onComplete={onComplete} />);
		expect(cells()).toHaveLength(8);
		expect(cells()[0]).not.toHaveFocus();
		expect(cells()[7]).toHaveAccessibleName("Character 8");
		expect(cells()[0]).toHaveAttribute("inputmode", "text");
		expect(cells()[0]).toHaveAttribute("autocapitalize", "characters");
		expect(cells()[0]).toHaveAttribute("autocorrect", "off");
		const group = screen.getByRole("group", { name: "Agent code" });
		expect(group.children).toHaveLength(9);
		expect(group.children[4]).toHaveTextContent("-");
		expect(group.children[4]).toHaveAttribute("aria-hidden", "true");
		for (const cell of cells()) expect(cell).toHaveAttribute("maxlength", "1");
		paste(cells()[0]!, " abcd-efgh \n");
		expect(values()).toEqual("ABCDEFGH".split(""));
		expect(onChange).toHaveBeenLastCalledWith("ABCDEFGH");
		expect(onComplete).toHaveBeenCalledExactlyOnceWith("ABCDEFGH");
		expect(cells()[7]).toHaveFocus();
	});

	it.each(["a2c4e6g8", "a2c4-e6g8"])(
		"completes full mixed alphanumeric paste %s from a middle cell once",
		(value) => {
			const onComplete = vi.fn();
			render(<VegakeyOtpCodeInput {...agentProps} onComplete={onComplete} />);
			paste(cells()[4]!, value);
			expect(values()).toEqual("A2C4E6G8".split(""));
			expect(onComplete).toHaveBeenCalledExactlyOnceWith("A2C4E6G8");
			paste(cells()[4]!, value);
			expect(onComplete).toHaveBeenCalledTimes(1);
		},
	);

	it("keeps partial grouped pastes at the selected cell", () => {
		render(<VegakeyOtpCodeInput {...agentProps} />);
		paste(cells()[4]!, "e6g8");
		expect(values()).toEqual(["", "", "", "", "E", "6", "G", "8"]);
	});

	it("keeps default numeric pastes at the selected cell even for a full-length code", () => {
		render(<VegakeyOtpCodeInput disabled={false} />);
		paste(cells()[3]!, "123456");
		expect(values()).toEqual(["", "", "", "1", "2", "3"]);
	});

	it("distributes whole-code autofill and filters unsupported letters without substitutions", () => {
		render(<VegakeyOtpCodeInput {...agentProps} />);
		fireEvent.change(cells()[0]!, { target: { value: "iOlu abcd-efgh" } });
		expect(values()).toEqual("ABCDEFGH".split(""));
	});

	it("advances and selects across the dash while arrows and backspace retain edit positions", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		render(<VegakeyOtpCodeInput {...agentProps} onChange={onChange} />);
		await user.click(cells()[0]!);
		await user.keyboard("abcd");
		expect(cells()[4]).toHaveFocus();
		expect(onChange).toHaveBeenLastCalledWith("ABCD");
		await user.keyboard("efgh");
		await user.click(cells()[3]!);
		expect(cells()[3]!.selectionStart).toBe(0);
		expect(cells()[3]!.selectionEnd).toBe(1);
		// user-event's maxlength handling blocks replacement even with a selected character.
		// Dispatch the browser's resulting change after checking native selection above.
		fireEvent.change(cells()[3]!, { target: { value: "9" } });
		expect(cells()[4]).toHaveFocus();
		expect(onChange).toHaveBeenLastCalledWith("ABC9EFGH");
		await user.keyboard("{ArrowLeft}");
		expect(cells()[3]).toHaveFocus();
		await user.keyboard("{ArrowRight}");
		expect(cells()[4]).toHaveFocus();
		await user.keyboard("{Backspace}");
		expect(cells()[4]).toHaveValue("");
		expect(onChange).toHaveBeenLastCalledWith("ABC9FGH");
		await user.keyboard("{Backspace}");
		expect(cells()[3]).toHaveFocus();
	});

	it("completes only full codes once and reports Delete and native clears to the parent", async () => {
		const user = userEvent.setup();
		const onComplete = vi.fn();
		function CodeEntry() {
			const [code, setCode] = useState("");
			return (
				<>
					<VegakeyOtpCodeInput {...agentProps} onChange={setCode} onComplete={onComplete} />
					<output>{code}</output>
				</>
			);
		}
		render(<CodeEntry />);
		paste(cells()[0]!, "ABCD-EFG");
		expect(onComplete).not.toHaveBeenCalled();
		await user.keyboard("h");
		expect(onComplete).toHaveBeenCalledExactlyOnceWith("ABCDEFGH");
		paste(cells()[0]!, "ABCD-EFGH");
		expect(onComplete).toHaveBeenCalledTimes(1);
		await user.click(cells()[4]!);
		await user.keyboard("{Delete}");
		expect(cells()[4]).toHaveFocus();
		expect(screen.getByRole("status")).toHaveTextContent("ABCDFGH");
		expect(onComplete).toHaveBeenCalledTimes(1);
		await user.keyboard("e");
		expect(onComplete).toHaveBeenCalledTimes(2);
		expect(onComplete).toHaveBeenLastCalledWith("ABCDEFGH");
		fireEvent.change(cells()[0]!, { target: { value: "" } });
		expect(screen.getByRole("status")).toHaveTextContent("BCDEFGH");
		expect(onComplete).toHaveBeenCalledTimes(2);
	});
});
