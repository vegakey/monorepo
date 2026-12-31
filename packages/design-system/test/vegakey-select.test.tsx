import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { VegakeySelect, VegakeyThemeProvider, type VegakeyTheme } from "../src/react";

function HostingSelect({
	theme,
	portalContainer,
}: {
	theme?: VegakeyTheme;
	portalContainer?: HTMLElement | ShadowRoot | null;
}) {
	const [value, setValue] = useState("resident");
	return (
		<VegakeySelect
			id="hosting"
			aria-label="Hosting"
			theme={theme}
			portalContainer={portalContainer}
			value={value}
			onValueChange={setValue}
			options={[
				{ label: "Always on", value: "resident" },
				{ label: "Wake when needed", value: "event-driven" },
			]}
		/>
	);
}

describe("select portal theme and focus", () => {
	it("keeps options inside an ARIA dialog and restores focus after pointer selection", async () => {
		const user = userEvent.setup();
		render(
			<div role="dialog" aria-label="Playground menu">
				<HostingSelect />
			</div>,
		);
		const dialog = screen.getByRole("dialog");
		const trigger = screen.getByRole("combobox", { name: "Hosting" });
		await user.click(trigger);
		expect(dialog).toContainElement(await screen.findByRole("listbox"));
		await user.click(screen.getByRole("option", { name: "Wake when needed" }));
		await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
		expect(trigger).toHaveTextContent("Wake when needed");
		expect(trigger).toHaveFocus();
	});
	it("keeps a native dialog's options inside the dialog and allows selecting another option", async () => {
		const user = userEvent.setup();
		render(
			<dialog open aria-label="Connect an agent">
				<HostingSelect />
			</dialog>,
		);
		const dialog = screen.getByRole("dialog");
		const trigger = screen.getByRole("combobox", { name: "Hosting" });
		await user.click(trigger);
		expect(dialog).toContainElement(await screen.findByRole("listbox"));
		await user.click(screen.getByRole("option", { name: "Wake when needed" }));
		await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
		expect(trigger).toHaveTextContent("Wake when needed");
		expect(trigger).toHaveFocus();
	});
	it("uses an explicit portal container ahead of the enclosing native dialog", async () => {
		const user = userEvent.setup();
		const portalContainer = document.createElement("div");
		document.body.append(portalContainer);
		const { unmount } = render(
			<dialog open aria-label="Connect an agent">
				<HostingSelect portalContainer={portalContainer} />
			</dialog>,
		);
		try {
			await user.click(screen.getByRole("combobox", { name: "Hosting" }));
			const listbox = await screen.findByRole("listbox");
			expect(portalContainer).toContainElement(listbox);
			expect(screen.getByRole("dialog")).not.toContainElement(listbox);
		} finally {
			unmount();
			portalContainer.remove();
		}
	});
	it("keeps the portal unmounted for an explicit null container inside a dialog", async () => {
		const user = userEvent.setup();
		const { rerender } = render(
			<dialog open aria-label="Connect an agent">
				<HostingSelect />
			</dialog>,
		);
		const trigger = screen.getByRole("combobox", { name: "Hosting" });
		await user.click(trigger);
		await screen.findByRole("listbox");
		rerender(
			<dialog open aria-label="Connect an agent">
				<HostingSelect portalContainer={null} />
			</dialog>,
		);
		await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
		await user.keyboard("{Escape}");
	});
	it("inherits live theme changes across its portal and restores keyboard focus after selecting", async () => {
		const user = userEvent.setup();
		const { rerender } = render(
			<VegakeyThemeProvider theme="dark">
				<HostingSelect />
			</VegakeyThemeProvider>,
		);
		const trigger = screen.getByRole("combobox", { name: "Hosting" });
		await user.tab();
		expect(trigger).toHaveFocus();
		await user.keyboard("{ArrowDown}");
		expect(
			(await screen.findByRole("listbox")).closest("[data-vegakey-select-popup]"),
		).toHaveAttribute("data-vegakey-theme", "dark");
		rerender(
			<VegakeyThemeProvider theme="light">
				<HostingSelect />
			</VegakeyThemeProvider>,
		);
		expect(screen.getByRole("listbox").closest("[data-vegakey-select-popup]")).toHaveAttribute(
			"data-vegakey-theme",
			"light",
		);
		await user.keyboard("{End}{Enter}");
		await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
		expect(trigger).toHaveTextContent("Wake when needed");
		expect(trigger).toHaveFocus();
	});
	it("respects an explicit theme and returns focus on Escape without changing the value", async () => {
		const user = userEvent.setup();
		render(
			<VegakeyThemeProvider theme="dark">
				<HostingSelect theme="light" />
			</VegakeyThemeProvider>,
		);
		const trigger = screen.getByRole("combobox", { name: "Hosting" });
		await user.click(trigger);
		expect(
			(await screen.findByRole("listbox")).closest("[data-vegakey-select-popup]"),
		).toHaveAttribute("data-vegakey-theme", "light");
		await user.keyboard("{End}{Escape}");
		await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
		expect(trigger).toHaveTextContent("Always on");
		expect(trigger).toHaveFocus();
	});
});
