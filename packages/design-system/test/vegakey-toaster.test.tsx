import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { VegakeyToaster, VegakeyThemeProvider, vegakeyToast } from "../src/react";

afterEach(() => {
	vegakeyToast.dismiss();
});

describe("VegakeyToaster", () => {
	it("dismisses a toast from its accessible close control", async () => {
		render(<VegakeyToaster theme="light" />);

		act(() => {
			vegakeyToast.success("Profile saved.");
		});

		const message = await screen.findByText("Profile saved.");
		const notification = message.closest("[data-sonner-toast]");
		const close = screen.getByRole("button", { name: "Close notification" });

		expect(notification).not.toBeNull();
		expect(notification).toHaveAttribute("data-x-position", "center");
		expect(notification).toHaveAttribute("data-y-position", "bottom");
		expect(close.closest("[data-sonner-toast]")).toBe(notification);
		expect(close.querySelector('[data-vegakey-icon="x"]')).not.toBeNull();

		fireEvent.click(close);

		await waitFor(() => expect(notification).toHaveAttribute("data-removed", "true"));
	});

	it("uses Vegakey action styling for interactive toasts", async () => {
		render(<VegakeyToaster theme="dark" />);

		act(() => {
			vegakeyToast("Policy updated.", {
				action: { label: "Undo", onClick: () => undefined },
			});
		});

		const action = await screen.findByRole("button", { name: "Undo" });
		expect(action.className).not.toBe("");
		expect(action.closest("[data-sonner-toast]")?.className).not.toBe("");
	});
});

describe("toaster theme boundaries", () => {
	it("renders directly in a standalone themed page", async () => {
		const { container, rerender } = render(
			<main data-vegakey-design-system data-vegakey-theme="dark">
				<VegakeyToaster theme="dark" />
			</main>,
		);
		act(() => {
			vegakeyToast("Theme notification.");
		});
		await waitFor(() =>
			expect(container.querySelector("[data-sonner-theme]")).toHaveAttribute(
				"data-sonner-theme",
				"dark",
			),
		);
		expect(container.querySelector("main")?.firstElementChild?.tagName).toBe("SECTION");
		rerender(
			<main data-vegakey-design-system data-vegakey-theme="light">
				<VegakeyToaster theme="light" />
			</main>,
		);
		await waitFor(() =>
			expect(container.querySelector("[data-sonner-theme]")).toHaveAttribute(
				"data-sonner-theme",
				"light",
			),
		);
	});

	it("inherits live provider changes and respects an explicit theme", async () => {
		const { container, rerender } = render(
			<VegakeyThemeProvider theme="dark">
				<VegakeyToaster />
			</VegakeyThemeProvider>,
		);
		act(() => {
			vegakeyToast("Provider notification.");
		});
		await screen.findByText("Provider notification.");
		expect(container.querySelector("[data-sonner-theme]")).toHaveAttribute(
			"data-sonner-theme",
			"dark",
		);
		rerender(
			<VegakeyThemeProvider theme="light">
				<VegakeyToaster />
			</VegakeyThemeProvider>,
		);
		await waitFor(() =>
			expect(container.querySelector("[data-sonner-theme]")).toHaveAttribute(
				"data-sonner-theme",
				"light",
			),
		);
		rerender(
			<VegakeyThemeProvider theme="light">
				<VegakeyToaster theme="dark" />
			</VegakeyThemeProvider>,
		);
		await waitFor(() =>
			expect(container.querySelector("[data-sonner-theme]")).toHaveAttribute(
				"data-sonner-theme",
				"dark",
			),
		);
	});

	it("renders in its host dialog and routes calls to the selected toaster", async () => {
		const { container } = render(
			<>
				<VegakeyToaster id="page" />
				<dialog open>
					<VegakeyToaster id="dialog" />
				</dialog>
			</>,
		);
		act(() => {
			vegakeyToast("Copied.", { toasterId: "dialog" });
		});
		const message = await screen.findByText("Copied.");
		expect(message.closest("dialog")).toBe(container.querySelector("dialog"));
		expect(screen.getAllByText("Copied.")).toHaveLength(1);
	});
});
