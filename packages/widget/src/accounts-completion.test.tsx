import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountCompletion } from "./accounts-completion";

const preference = vi.hoisted(() => ({ reduced: false }));
vi.mock("motion/react", async (importOriginal) => ({
	...(await importOriginal<typeof import("motion/react")>()),
	useReducedMotion: () => preference.reduced,
}));

describe("account completion feedback", () => {
	afterEach(() => {
		preference.reduced = false;
	});
	it("announces loading while showing only the decorative flower", () => {
		render(<AccountCompletion phase="loading" />);
		const status = screen.getByRole("status");
		expect(status).toHaveAttribute("aria-live", "polite");
		expect(status).toHaveAttribute("aria-atomic", "true");
		expect(screen.getByText("Completing request…")).toBeInTheDocument();
		expect(screen.queryByText("Success")).toBeNull();
		expect(status.querySelector("[data-vegakey-world-mark]")).toHaveAttribute(
			"aria-hidden",
			"true",
		);
		expect(status.querySelector("[data-vegakey-world-mark]")).toHaveAttribute("width", "32");
		const petals = status.querySelector("[data-vegakey-flower-petals]")!;
		const center = status.querySelector("[data-vegakey-flower-center]")!;
		expect(petals.closest("[mask]")).toHaveAttribute("mask", expect.stringContaining("url(#"));
		expect(petals.contains(center)).toBe(false);
	});

	it("retains the same flower through success and announces the visible result once", () => {
		const { rerender } = render(<AccountCompletion phase="loading" />);
		const flower = document.querySelector("[data-vegakey-world-mark]");
		rerender(<AccountCompletion phase="success" />);
		expect(document.querySelector("[data-vegakey-world-mark]")).toBe(flower);
		expect(flower).not.toHaveAttribute("data-vegakey-spinning");
		expect(screen.getByRole("status")).toHaveTextContent(/^Success$/);
		expect(screen.getByText("Success")).toHaveAttribute("aria-hidden", "false");
		expect(screen.queryByText("Completing request…")).toBeNull();
		expect(
			document.querySelector('[data-vegakey-account-completion-mark="success"]'),
		).not.toBeNull();
	});

	it("uses the host's loading announcement and keeps dismissal available", () => {
		const close = vi.fn();
		render(<AccountCompletion phase="loading" loadingLabel="Approving…" onClose={close} />);
		expect(screen.getByRole("status")).toHaveTextContent("Approving…");
		fireEvent.click(screen.getByRole("button", { name: "Close account" }));
		expect(close).toHaveBeenCalledOnce();
	});

	it("keeps reduced-motion success visible through the host's closing phase without spatial movement", () => {
		preference.reduced = true;
		render(<AccountCompletion phase="closing" />);
		const overlay = document.querySelector("[data-vegakey-account-completion]") as HTMLElement;
		expect(overlay.style.transform).toBe("none");
		expect(overlay.style.opacity).toBe("1");
		expect(screen.getByRole("status")).toHaveTextContent(/^Success$/);
	});
});
