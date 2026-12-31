import { expect, test } from "@playwright/test";

test("wallet controls and credential details fit narrow cards", async ({ page }) => {
	await page.route("**/api/v1/account/session", (route) =>
		route.fulfill({
			json: {
				expiresAt: Date.UTC(2099, 0, 1),
				user: { id: "narrow-wallets", name: "Person", email: null },
			},
		}),
	);
	await page.route("**/api/v1/account/passkeys", (route) =>
		route.fulfill({
			json: [
				{
					id: "main",
					name: "Vegakey · ReedSkaterDragon · 2026-12-05",
					authenticatorName: "PasswordManagerWithAnUnbrokenProviderNameForWrapping",
					createdAt: 1796475600000,
					isMain: true,
					canManage: false,
					deviceType: "singleDevice",
				},
			],
		}),
	);
	await page.goto("/wallets");
	const card = page.getByRole("region", { name: "Your passkeys", exact: true });
	await expect(card.getByText("Main passkey", { exact: true })).toBeVisible();
	for (const width of [320, 375, 520, 721, 800, 960, 1024, 1280]) {
		await page.setViewportSize({ width, height: 900 });
		const layout = await card.evaluate((element) => {
			const bounds = element.getBoundingClientRect();
			const content = [...element.querySelectorAll("button, p, li svg, h2")].map((child) => {
				const box = child.getBoundingClientRect();
				return { left: box.left, right: box.right, width: box.width, scroll: child.scrollWidth };
			});
			return {
				left: bounds.left,
				right: bounds.right,
				viewport: document.documentElement.clientWidth,
				scroll: document.documentElement.scrollWidth,
				content,
			};
		});
		expect(layout.scroll).toBeLessThanOrEqual(layout.viewport);
		for (const child of layout.content) {
			expect(child.left).toBeGreaterThanOrEqual(layout.left);
			expect(child.right).toBeLessThanOrEqual(layout.right);
			expect(child.scroll).toBeLessThanOrEqual(Math.ceil(child.width));
		}
		const noticeIcon = card
			.locator("div")
			.filter({
				has: page.getByText("Verify your main passkey to add or remove passkeys.", { exact: true }),
			})
			.last()
			.locator("svg");
		await expect(noticeIcon).toHaveCSS("width", "16px");
	}
});

for (const reducedMotion of ["no-preference", "reduce"] as const) {
	test(`passkey controls stay steady between pointer presses with ${reducedMotion} motion`, async ({
		page,
	}) => {
		await page.emulateMedia({ reducedMotion });
		await page.route("**/api/v1/account/session", (route) =>
			route.fulfill({
				json: {
					expiresAt: Date.UTC(2099, 0, 1),
					user: { id: "portal-account", name: "Person", email: null },
				},
			}),
		);
		await page.route("**/api/v1/account/passkeys", (route) =>
			route.fulfill({ json: [{ id: "laptop", name: "Laptop", createdAt: 1794009600000 }] }),
		);
		await page.goto("/passkeys");
		const add = page.getByRole("button", { name: "Add passkey", exact: true });
		await expect(add).toBeEnabled();
		const controls = page.locator("main button");
		for (const control of await controls.all()) {
			await expect(control).toHaveCSS("transform", "none");
			await expect(control).toHaveCSS("will-change", "auto");
		}
		const colors = () =>
			controls.evaluateAll((buttons) =>
				buttons.map((button) => {
					const style = getComputedStyle(button);
					return [style.backgroundColor, style.color, style.opacity];
				}),
			);
		const idleColors = await colors();
		for (const x of [400, 640, 880, 1120]) {
			await page.mouse.move(x, 700);
			expect(await colors()).toEqual(idleColors);
		}
		await add.hover();
		await page.mouse.down();
		if (reducedMotion === "reduce") await expect(add).toHaveCSS("transform", "none");
		else await expect(add).toHaveCSS("transform", "matrix(0.98, 0, 0, 0.98, 0, 0)");
		// Release outside the control to avoid starting a native passkey ceremony.
		await page.mouse.move(1120, 700);
		await page.mouse.up();
		await expect(add).toHaveCSS("transform", "none");
		await add.focus();
		await page.keyboard.press("Tab");
		await page.keyboard.press("Shift+Tab");
		await expect(add).toBeFocused();
		await expect(add).toHaveCSS("outline-style", "none");
		await page.emulateMedia({ forcedColors: "active" });
		await expect(add).toHaveCSS("outline-style", "solid");
	});
}

for (const viewport of [
	{ width: 1280, height: 800 },
	{ width: 320, height: 740 },
]) {
	test(`account navigation retains its position and passkeys at ${viewport.width}px`, async ({
		page,
	}) => {
		await page.setViewportSize(viewport);
		const user = { id: "portal-account", name: "Person", email: null };
		let lists = 0;
		await page.route("**/api/v1/account/session", (route) =>
			route.fulfill({ json: { expiresAt: user ? Date.UTC(2099, 0, 1) : null, user } }),
		);
		await page.route("**/api/v1/account/passkeys", async (route) => {
			lists += 1;
			await route.fulfill({
				json: [
					{ id: "laptop", name: "Laptop", createdAt: 1794009600000 },
					{ id: "phone", name: "Phone", createdAt: 1794009600000 },
				],
			});
		});
		await page.goto("/");
		await expect(page.getByRole("heading", { name: "Your account", exact: true })).toBeVisible();
		await expect(page.getByText("Your account. Your access.")).toHaveCount(0);
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
		).toBe(true);
		const sidebar = page.getByLabel("Account navigation", { exact: true });
		const signOut = sidebar.getByRole("button", { name: "Sign out", exact: true });
		await expect(signOut).toBeVisible();
		await expect(sidebar.getByText("No email added", { exact: true })).toHaveCount(0);
		await expect(sidebar.getByText(user.name, { exact: true })).toHaveCount(0);
		const signOutBefore = viewport.width > 720 ? await signOut.boundingBox() : null;
		const account = await page
			.getByRole("heading", { name: "Your account", exact: true })
			.boundingBox();
		await page.getByRole("link", { name: "Wallets", exact: true }).click();
		await expect(page).toHaveURL(/\/wallets\?network=localnet$/);
		await expect(page.getByText("Laptop", { exact: true })).toBeVisible();
		const passkeys = await page
			.getByRole("heading", { name: "Wallets", exact: true })
			.boundingBox();
		expect(passkeys?.x).toBe(account?.x);
		expect(passkeys?.y).toBe(account?.y);
		await expect(signOut).toBeVisible();
		if (signOutBefore) expect((await signOut.boundingBox())?.y).toBe(signOutBefore.y);
		await expect(page.getByRole("button", { name: "Add phone passkey" })).toBeEnabled();
		await page.getByRole("link", { name: "Account", exact: true }).click();
		await page.getByRole("link", { name: "Wallets", exact: true }).click();
		await expect(page).toHaveURL(/\/wallets\?network=localnet$/);
		await expect(page.getByText("Laptop", { exact: true })).toBeVisible();
		expect(lists).toBe(1);
		await page.getByRole("link", { name: "Grants", exact: true }).click();
		await expect(page).toHaveURL(/\/grants\?network=localnet$/);
		await expect(page.getByRole("heading", { name: "Grants", exact: true })).toBeVisible();
		await expect(signOut).toBeVisible();
		if (signOutBefore) expect((await signOut.boundingBox())?.y).toBe(signOutBefore.y);
	});
}
