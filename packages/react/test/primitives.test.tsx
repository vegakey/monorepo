import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Button, Collapsible, Toggle, ToggleGroup } from "../src/primitives";

describe("Vegakey React primitives", () => {
	it("uses Base UI button semantics without imposing visual styles", () => {
		const onClick = vi.fn();

		render(
			<Button className="vegakey-action" onClick={onClick} type="button">
				Get Started
			</Button>,
		);

		const action = screen.getByRole("button", { name: "Get Started" });
		expect(action).toHaveClass("vegakey-action");
		fireEvent.click(action);
		expect(onClick).toHaveBeenCalledOnce();
	});

	it("provides disclosure and exclusive toggle behavior", () => {
		render(
			<>
				<Collapsible.Root>
					<Collapsible.Trigger>Theme</Collapsible.Trigger>
					<Collapsible.Panel>Accent controls</Collapsible.Panel>
				</Collapsible.Root>
				<ToggleGroup aria-label="Renderer width" defaultValue={["desktop"]}>
					<Toggle value="desktop">Desktop</Toggle>
					<Toggle value="mobile">Mobile</Toggle>
				</ToggleGroup>
			</>,
		);

		const disclosure = screen.getByRole("button", { name: "Theme" });
		expect(disclosure).toHaveAttribute("aria-expanded", "false");
		fireEvent.click(disclosure);
		expect(disclosure).toHaveAttribute("aria-expanded", "true");
		expect(screen.getByText("Accent controls")).toBeVisible();

		const desktop = screen.getByRole("button", { name: "Desktop" });
		const mobile = screen.getByRole("button", { name: "Mobile" });
		expect(desktop).toHaveAttribute("aria-pressed", "true");
		fireEvent.click(mobile);
		expect(mobile).toHaveAttribute("aria-pressed", "true");
		expect(desktop).toHaveAttribute("aria-pressed", "false");
	});
});
