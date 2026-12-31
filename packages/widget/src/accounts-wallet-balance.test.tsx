import { renderToStaticMarkup } from "react-dom/server";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WalletBalance } from "./accounts-wallet-balance";

describe("wallet balance initial rendering", () => {
	afterEach(() => vi.restoreAllMocks());

	it("exposes one named balance while the real Torph renderer respects reduced motion", async () => {
		const matchMedia = window.matchMedia;
		vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
			...matchMedia(query),
			matches: query === "(prefers-reduced-motion: reduce)",
		}));
		const view = render(<WalletBalance balance="1.234567891" loading={false} />);
		const balance = screen.getByRole("status", { name: "1.234567891 SOL" });
		expect(screen.getAllByRole("status")).toHaveLength(1);
		expect(balance.firstElementChild).toHaveAttribute("aria-hidden", "true");
		await waitFor(() => expect(balance).toHaveTextContent("1.234567891 SOL"));
		view.rerender(<WalletBalance balance="2" loading={false} />);
		expect(screen.getByRole("status", { name: "2 SOL" })).toBe(balance);
		expect(screen.queryByRole("status", { name: "1.234567891 SOL" })).toBeNull();
		await waitFor(() => expect(balance.textContent).toBe("2 SOL"));
		expect(balance.querySelector("[torph-root]")).toBeNull();
	});

	it("renders the exact initial amount directly before Torph attaches", () => {
		const html = renderToStaticMarkup(<WalletBalance balance="1.234567891" loading={false} />);
		expect(html).toContain(">1.234567891 SOL</span>");
		expect(html).not.toContain("Loading balance");
	});

	it("keeps loading and unavailable states outside TextMorph", () => {
		const loading = renderToStaticMarkup(<WalletBalance balance={null} loading />);
		expect(loading).toContain('role="status"');
		expect(loading).toContain("Loading balance…");
		const unavailable = renderToStaticMarkup(<WalletBalance balance={null} loading={false} />);
		expect(unavailable).toContain('aria-label="Balance unavailable"');
		expect(unavailable).toContain("— SOL");
		expect(unavailable).not.toContain("0 SOL");
	});
});
