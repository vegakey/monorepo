import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountPermissionDescription } from "./accounts-permission-description";

const recipient = "7YttLkHDoNj9wyDur5wycWa77Sp9os3Q9guK7y2kD9mA";
const shortened = "7YttLk…D9mA";
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const writeText = vi.fn();

beforeEach(() => {
	writeText.mockReset().mockResolvedValue(undefined);
	Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});

afterEach(() => {
	cleanup();
	if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
	else Reflect.deleteProperty(navigator, "clipboard");
});

function description(address = recipient) {
	return (
		<dl>
			<dt>Recipient</dt>
			<AccountPermissionDescription description={address} format="address" />
		</dl>
	);
}

describe("AccountPermissionDescription", () => {
	it("copies the full recipient from its shortened display", async () => {
		render(description());
		expect(screen.getByText(shortened)).toHaveAttribute("title", recipient);
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Copy recipient address" }));
		});
		expect(writeText).toHaveBeenCalledExactlyOnceWith(recipient);
		expect(screen.getByRole("status")).toHaveTextContent(/copied/i);
	});

	it("announces clipboard failure and keeps copy available to retry", async () => {
		writeText.mockRejectedValue(new Error("Clipboard unavailable"));
		render(description());
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Copy recipient address" }));
		});
		expect(screen.getByRole("status")).toHaveTextContent(
			"Couldn’t copy recipient address. Try again.",
		);
		expect(screen.getByRole("button", { name: /copy recipient address/i })).toBeEnabled();
		expect(screen.getByText(shortened)).toHaveAttribute("title", recipient);
	});

	it.each(["Loading recipient…", recipient, undefined])(
		"renders plain descriptions without recipient controls: %s",
		(value) => {
			const { container } = render(
				<dl>
					<dt>Permission</dt>
					<AccountPermissionDescription description={value} />
				</dl>,
			);
			expect(container.querySelector("dd")).toHaveTextContent(value ?? "Requested");
			expect(screen.queryByRole("button")).toBeNull();
		},
	);

	it("resets clipboard feedback and copies the new recipient when the address changes", async () => {
		const view = render(description());
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Copy recipient address" }));
		});
		const next = "11111111111111111111111111111111";
		view.rerender(description(next));
		expect(screen.getByText("111111…1111")).toBeVisible();
		expect(screen.queryByText(next)).toBeNull();
		expect(screen.queryByText(recipient)).toBeNull();
		expect(screen.getByRole("button", { name: "Copy recipient address" })).toBeEnabled();
		expect(screen.queryByRole("status")?.textContent ?? "").toBe("");
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Copy recipient address" }));
		});
		expect(writeText).toHaveBeenLastCalledWith(next);
	});
});
