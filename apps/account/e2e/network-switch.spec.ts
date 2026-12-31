import { expect, test } from "@playwright/test";

for (const width of [320, 1280]) {
	test(`account network switches wallet requests and persists across navigation at ${width}px`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 900 });
		const walletRequests: URL[] = [];
		const identityRequests: URL[] = [];
		await page.route("**/api/v1/account/**", (route) => {
			const url = new URL(route.request().url());
			const endpoint = url.pathname.replace("/api/v1/account/", "");
			if (endpoint.startsWith("wallet")) walletRequests.push(url);
			else identityRequests.push(url);
			if (endpoint === "session")
				return route.fulfill({
					json: {
						expiresAt: Date.UTC(2099, 0, 1),
						user: { id: "network-account", name: "Person", email: null },
					},
				});
			if (endpoint === "passkeys") return route.fulfill({ json: [] });
			if (endpoint === "wallet") return route.fulfill({ json: { status: "unbound" } });
			return route.fulfill({
				json: { accountId: "network-account", checkedAt: Date.now(), state: "unbound" },
			});
		});
		await page.goto("/?network=localnet");
		const select = page.getByRole("combobox", { name: "Account network" });
		await expect(select).toHaveText("Localnet");
		await expect.poll(() => walletRequests.length).toBeGreaterThan(0);
		expect(walletRequests.every((url) => url.searchParams.get("network") === "localnet")).toBe(
			true,
		);
		walletRequests.length = 0;
		await select.click();
		await page.getByRole("option", { name: "Devnet", exact: true }).click();
		await expect(select).toHaveText("Devnet");
		await expect(page).toHaveURL(/\?network=devnet$/);
		await expect.poll(() => walletRequests.length).toBeGreaterThan(0);
		expect(walletRequests.every((url) => url.searchParams.get("network") === "devnet")).toBe(true);
		await page.getByRole("link", { name: "Grants", exact: true }).click();
		await expect(page).toHaveURL(/\/grants\?network=devnet$/);
		await page.getByRole("link", { name: "Agents", exact: true }).click();
		await expect(page).toHaveURL(/\/agents\?network=devnet$/);
		await expect
			.poll(() => walletRequests.some((url) => url.pathname.endsWith("/wallet/agents")))
			.toBe(true);
		expect(walletRequests.every((url) => url.searchParams.get("network") === "devnet")).toBe(true);
		expect(identityRequests.every((url) => !url.searchParams.has("network"))).toBe(true);
		await page.goto("/");
		await expect(select).toHaveText("Devnet");
		await select.click();
		await page.getByRole("option", { name: "Localnet", exact: true }).click();
		await expect(select).toHaveText("Localnet");
		await expect(page).toHaveURL(/\?network=localnet$/);
		const layout = await page.evaluate(() => ({
			viewport: document.documentElement.clientWidth,
			scroll: document.documentElement.scrollWidth,
		}));
		expect(layout.scroll).toBeLessThanOrEqual(layout.viewport);
	});
}
