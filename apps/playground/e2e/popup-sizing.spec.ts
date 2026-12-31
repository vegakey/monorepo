import { expect, test } from "@playwright/test";

const pages = [
	["sign-in-review", "Passkey approval", "Authorize this app"],
	["email-review", "Email approval", "Authorize this app"],
	["payment-request", "Payment request", "Payment request"],
	["payment-ready", "Payment ready", "Payment request"],
	["deposit", "Deposit", "Deposit"],
	["receive", "Receive funds", "Receive funds"],
	["account", "Manage account", "Your account"],
	["agent-access", "Connect agent", "Connect an agent"],
] as const;

test.describe("standalone popup sizing", () => {
	for (const scenario of [
		{ appearance: "light", device: "desktop", availableHeight: 900, width: 416 },
		{ appearance: "dark", device: "mobile", availableHeight: 900, width: 375 },
		{ appearance: "light", device: "desktop", availableHeight: 480, width: 416 },
	]) {
		test(`keeps every ${scenario.device} ${scenario.appearance} page visible on a ${scenario.availableHeight}px screen`, async ({
			playwright,
			baseURL,
		}) => {
			// Exercise real window.resizeTo, which a fixed Playwright viewport overrides.
			const browser = await playwright.chromium.launch({ args: ["--window-size=1280,1000"] });
			const options = { viewport: null, ...(baseURL ? { baseURL } : {}) };
			Object.defineProperty(options, "deviceScaleFactor", { value: undefined, enumerable: true });
			const context = await browser.newContext(options);
			const page = await context.newPage();
			try {
				let signedIn = true;
				let releaseSession!: () => void;
				const sessionGate = new Promise<void>((resolve) => {
					releaseSession = resolve;
				});
				await context.route("**/api/v1/account/**", async (route) => {
					const sessionRequest = new URL(route.request().url()).pathname.endsWith("/session");
					if (sessionRequest && route.request().frame().page().url().includes("/popup"))
						await sessionGate;
					await route.fulfill({
						json: sessionRequest
							? {
									expiresAt: signedIn ? Date.UTC(2099, 0, 1) : null,
									user: signedIn ? { id: "popup-owner", name: "Popup owner", email: null } : null,
								}
							: { status: "unbound" },
					});
				});
				await context.addInitScript(({ availableHeight }) => {
					Object.defineProperty(window.screen, "availHeight", { get: () => availableHeight });
				}, scenario);
				await page.goto(
					`/?surface=popup&appearance=${scenario.appearance}&device=${scenario.device}`,
				);
				await expect(page.locator("[data-vegakey-account-launcher]")).toHaveText("Sign out");
				const opened = page.waitForEvent("popup");
				await page.getByRole("button", { name: pages[0][1], exact: true }).click();
				const popup = await opened;
				const initialSurface = await popup
					.locator("[data-vegakey-account-surface]")
					.elementHandle();
				expect(initialSurface).not.toBeNull();
				releaseSession();
				const expectedHeight = Math.min(672, scenario.availableHeight);
				async function expectFittedPage() {
					await expect.poll(() => popup.evaluate(() => window.innerHeight)).toBe(expectedHeight);
					await expect.poll(() => popup.evaluate(() => window.innerWidth)).toBe(scenario.width);
					const content = popup.locator("[data-vegakey-account-content]");
					await expect
						.poll(async () => (await content.boundingBox())?.height ?? 0)
						.toBeGreaterThan(expectedHeight - 120);
					await expect(popup.locator("[data-vegakey-network-banner]")).toBeInViewport();
				}
				for (const [index, [mode, name, heading]] of pages.entries()) {
					if (index > 0) await page.getByRole("button", { name, exact: true }).click();
					await expect(popup).toHaveURL(new RegExp(`/popup\\?mode=${mode}&`));
					await expect(popup.getByRole("heading", { name: heading, exact: true })).toBeVisible();
					if (index === 0)
						expect(await initialSurface!.evaluate((element) => element.isConnected)).toBe(false);
					await expectFittedPage();
				}
				await popup.evaluate(() => window.resizeTo(window.outerWidth, 240));
				await expectFittedPage();
				// Replacing a page with sign-in must also retain the usable window size.
				signedIn = false;
				await popup.evaluate(() => window.dispatchEvent(new Event("focus")));
				await expect(popup.getByRole("button", { name: "Continue with passkey" })).toBeEnabled();
				await expectFittedPage();
				await popup.close();
			} finally {
				await browser.close();
			}
		});
	}
});
