import { expect, test, type Locator, type Page } from "@playwright/test";

const user = { id: "sidebar-person", name: "Sidebar Person", email: null };

async function mockAccount(page: Page) {
	await page.route("**/api/v1/account/**", (route) => {
		const endpoint = new URL(route.request().url()).pathname.split("/").at(-1);
		if (endpoint === "session")
			return route.fulfill({ json: { expiresAt: user ? Date.UTC(2099, 0, 1) : null, user } });
		if (endpoint === "passkeys") return route.fulfill({ json: [] });
		if (endpoint === "wallet") return route.fulfill({ json: { status: "unbound" } });
		if (endpoint === "grants" || endpoint === "agents")
			return route.fulfill({
				json: { accountId: user.id, checkedAt: Date.now(), state: "unbound" },
			});
		throw new Error(`Unexpected account request: ${endpoint}`);
	});
}

async function expectWidth(sidebar: Locator, width: number) {
	await expect.poll(async () => (await sidebar.boundingBox())?.width).toBe(width);
}

async function frameWidth(sidebar: Locator) {
	return sidebar.evaluate((node) => node.parentElement!.getBoundingClientRect().width);
}

async function dragBy(page: Page, handle: Locator, distance: number) {
	const box = await handle.boundingBox();
	expect(box).not.toBeNull();
	const x = box!.x + box!.width / 2;
	const y = box!.y + box!.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x + distance, y, { steps: 4 });
	await page.mouse.up();
}

test("sidebar resize snaps, clamps, resets and retains width across navigation", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await mockAccount(page);
	await page.goto("/wallets");
	const sidebar = page.getByLabel("Account navigation", { exact: true });
	const handle = page.getByRole("separator", { name: "Resize account sidebar" });
	await expect(handle).toHaveAttribute("aria-controls", "account-sidebar");
	await expect(handle).toHaveAttribute("aria-orientation", "vertical");
	await expectWidth(sidebar, 240);
	await dragBy(page, handle, 27);
	await expectWidth(sidebar, 264);
	await dragBy(page, handle, 600);
	await expectWidth(sidebar, 400);
	await dragBy(page, handle, -600);
	await expectWidth(sidebar, 80);
	await dragBy(page, handle, 128);
	await expectWidth(sidebar, 208);
	await handle.focus();
	await page.keyboard.press("ArrowLeft");
	await expectWidth(sidebar, 200);
	await handle.focus();
	await page.keyboard.press("ArrowRight");
	await expectWidth(sidebar, 208);
	await page.keyboard.press("Shift+ArrowRight");
	await expectWidth(sidebar, 240);
	await page.keyboard.press("ArrowLeft");
	await expectWidth(sidebar, 232);
	await page.keyboard.press("Shift+ArrowLeft");
	await expectWidth(sidebar, 200);
	await page.keyboard.press("End");
	await expectWidth(sidebar, 400);
	await page.keyboard.press("Home");
	await expectWidth(sidebar, 80);
	await handle.dblclick();
	await expectWidth(sidebar, 240);
	await dragBy(page, handle, 64);
	await expectWidth(sidebar, 304);
	for (const name of ["Account", "Grants", "Wallets"]) {
		await sidebar.getByRole("link", { name, exact: true }).click();
		await expectWidth(sidebar, 304);
		await expect(sidebar.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
	}
	await expect(sidebar.getByText("No email added", { exact: true })).toHaveCount(0);
	await expect(sidebar.getByText(user.name, { exact: true })).toHaveCount(0);
	await expect(sidebar.locator("img, [role=img]")).toHaveCount(0);

	const box = (await handle.boundingBox())!;
	const x = box.x + box.width / 2;
	const y = box.y + box.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x + 16, y);
	await expectWidth(sidebar, 320);
	await handle.dispatchEvent("pointercancel", {
		pointerId: 1,
		pointerType: "mouse",
		bubbles: true,
	});
	await page.mouse.move(x + 80, y);
	await expectWidth(sidebar, 320);
	await page.mouse.up();
});

test("compact navigation hides resizing and restores the desktop width", async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await mockAccount(page);
	await page.goto("/wallets");
	const sidebar = page.getByLabel("Account navigation", { exact: true });
	const handle = page.getByRole("separator", { name: "Resize account sidebar" });
	await expect(handle).toBeVisible();
	await handle.focus();
	await page.keyboard.press("End");
	await expectWidth(sidebar, 400);
	await page.setViewportSize({ width: 720, height: 800 });
	await expect(handle).toBeHidden();
	await expectWidth(sidebar, await frameWidth(sidebar));
	await expect(sidebar.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
	await sidebar.getByRole("link", { name: "Account", exact: true }).click();
	await page.setViewportSize({ width: 375, height: 800 });
	await expect(handle).toBeHidden();
	await expectWidth(sidebar, await frameWidth(sidebar));
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	await page.setViewportSize({ width: 1280, height: 800 });
	await expect(handle).toBeVisible();
	await expectWidth(sidebar, 400);
	await page.setViewportSize({ width: 760, height: 800 });
	const availableMaximum = Math.floor(((await frameWidth(sidebar)) - 400) / 8) * 8;
	await expectWidth(sidebar, availableMaximum);
	await handle.focus();
	await page.keyboard.press("End");
	await expectWidth(sidebar, availableMaximum);
});

for (const width of [1280, 375]) {
	test(`Wallets sidebar sign-out retains failure, disables pending and clears success at ${width}px`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 800 });
		await mockAccount(page);
		let signedIn = true;
		let attempts = 0;
		let release!: () => void;
		const pending = new Promise<void>((resolve) => {
			release = resolve;
		});
		await page.route("**/api/v1/account/session", (route) =>
			route.fulfill({
				json: { expiresAt: signedIn ? Date.UTC(2099, 0, 1) : null, user: signedIn ? user : null },
			}),
		);
		await page.route("**/api/v1/account/sign-out", async (route) => {
			expect(route.request().method()).toBe("POST");
			attempts += 1;
			if (attempts === 1)
				return route.fulfill({ status: 503, json: { error: { code: "auth_unavailable" } } });
			await pending;
			signedIn = false;
			return route.fulfill({ json: { status: true } });
		});
		await page.goto("/wallets");
		const sidebar = page.getByLabel("Account navigation", { exact: true });
		await expect(page.getByRole("button", { name: "Sign out", exact: true })).toHaveCount(1);
		await sidebar.getByRole("button", { name: "Sign out", exact: true }).click();
		const dialog = page.getByRole("dialog", { name: "Are you sure you want to sign out?" });
		await expect(dialog).toBeVisible();
		expect(attempts).toBe(0);
		await expect(dialog).toContainText("Continue with passkey");
		await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
		await expect(dialog).toHaveCount(0);
		await expect(sidebar.getByRole("button", { name: "Sign out", exact: true })).toBeFocused();
		expect(attempts).toBe(0);
		await sidebar.getByRole("button", { name: "Sign out", exact: true }).click();
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
		expect(attempts).toBe(0);
		await sidebar.getByRole("button", { name: "Sign out", exact: true }).click();
		await dialog.getByRole("button", { name: "Sign out", exact: true }).click();
		await expect(dialog.getByRole("alert")).toContainText(
			"Your account could not be signed out. Try again.",
		);
		await expect(
			page.getByRole("heading", { name: "Wallets", exact: true, includeHidden: true }),
		).toBeVisible();
		await dialog.getByRole("button", { name: "Sign out", exact: true }).click();
		const signingOut = dialog.getByRole("button", { name: "Signing out…", exact: true });
		await expect(signingOut).toBeDisabled();
		await expect(signingOut).toHaveAttribute("aria-busy", "true");
		await page.keyboard.press("Escape");
		await expect(dialog).toBeVisible();
		await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeDisabled();
		expect(attempts).toBe(2);
		release();
		await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
		await expect(sidebar).toHaveCount(0);
		await expect(page.getByRole("heading", { name: "Wallets", exact: true })).toHaveCount(0);
		await page.reload();
		await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
		await expect(sidebar).toHaveCount(0);
	});
}

test("sidebar collapses to named icons, restores its width and retains compact navigation", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await mockAccount(page);
	await page.goto("/wallets");
	const sidebar = page.getByLabel("Account navigation", { exact: true });
	const handle = page.getByRole("separator", { name: "Resize account sidebar" });
	await handle.focus();
	await page.keyboard.press("Shift+ArrowRight");
	await page.keyboard.press("Shift+ArrowRight");
	await expectWidth(sidebar, 304);
	await expect(sidebar.getByRole("button", { name: /^(Collapse|Expand) sidebar$/ })).toHaveCount(0);
	await dragBy(page, handle, -176);
	await expectWidth(sidebar, 80);
	await expect(handle).toBeVisible();
	await expect(handle).toHaveAttribute("aria-valuenow", "80");
	await expect(handle).toHaveAttribute("aria-valuetext", "Collapsed");
	for (const name of ["Account", "Wallets", "Grants", "Agents"]) {
		const link = sidebar.getByRole("link", { name, exact: true });
		await expect(link).not.toHaveAttribute("title");
		await expect(link.locator("span")).toBeHidden();
		await expect(link.locator("svg")).toBeVisible();
		const box = (await link.boundingBox())!;
		expect(box.width).toBeGreaterThanOrEqual(40);
		expect(box.height).toBeGreaterThanOrEqual(40);
		await link.click();
		await expect(link).toHaveAttribute("aria-current", "page");
		await expectWidth(sidebar, 80);
	}
	const signOut = sidebar.getByRole("button", { name: "Sign out", exact: true });
	await expect(signOut).toBeVisible();
	await expect(signOut.locator("span")).toBeHidden();
	if (process.env.SIDEBAR_SCREENSHOT_DIR)
		await page.screenshot({ path: `${process.env.SIDEBAR_SCREENSHOT_DIR}/sidebar-collapsed.png` });
	await page.setViewportSize({ width: 375, height: 800 });
	await expectWidth(sidebar, await frameWidth(sidebar));
	await expect(handle).toBeHidden();
	await expect(
		sidebar.getByRole("link", { name: "Agents", exact: true }).locator("span"),
	).toBeVisible();
	await expect(signOut.locator("span")).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	await page.setViewportSize({ width: 1280, height: 800 });
	await expectWidth(sidebar, 80);
	await handle.focus();
	await page.keyboard.press("Enter");
	await expectWidth(sidebar, 200);
	await expect(handle).toBeVisible();
	await expect(
		sidebar.getByRole("link", { name: "Agents", exact: true }).locator("span"),
	).toBeVisible();

	await dragBy(page, handle, -80);
	await expectWidth(sidebar, 80);
	await dragBy(page, handle, 192);
	await expectWidth(sidebar, 272);
	await handle.focus();
	await page.keyboard.press("Enter");
	await expectWidth(sidebar, 80);
	await page.keyboard.press("ArrowRight");
	await expectWidth(sidebar, 272);
	await handle.dblclick();
	await expectWidth(sidebar, 240);
});

test("collapsed sidebar labels use grouped tooltips for hover and keyboard focus", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await mockAccount(page);
	await page.goto("/wallets");
	const sidebar = page.getByLabel("Account navigation", { exact: true });
	const handle = page.getByRole("separator", { name: "Resize account sidebar" });
	const account = sidebar.getByRole("link", { name: "Account", exact: true });
	const wallets = sidebar.getByRole("link", { name: "Wallets", exact: true });
	await wallets.focus();
	await expect(page.getByRole("tooltip")).toHaveCount(0);
	await handle.focus();
	await page.keyboard.press("Home");
	await expectWidth(sidebar, 80);
	await account.hover();
	const tooltip = page.getByRole("tooltip");
	await expect(tooltip).toHaveText("Account");
	await expect(account).toHaveAttribute(
		"aria-describedby",
		(await tooltip.getAttribute("id")) as string,
	);
	await expect(account).not.toHaveAttribute("title");
	const tipBox = (await tooltip.boundingBox())!;
	const iconBox = (await account.boundingBox())!;
	expect(tipBox.x).toBeGreaterThan(iconBox.x + iconBox.width);
	await wallets.hover();
	await expect(tooltip).toHaveText("Wallets");
	await page.keyboard.press("Escape");
	await expect(tooltip).toHaveCount(0);
	await sidebar.getByRole("link", { name: "Agents", exact: true }).focus();
	await page.keyboard.press("Tab");
	const signOut = sidebar.getByRole("button", { name: "Sign out", exact: true });
	await expect(signOut).toBeFocused();
	await expect(tooltip).toHaveText("Sign out");
	await page.keyboard.press("Escape");
	await expect(tooltip).toHaveCount(0);
	await account.hover();
	await expect(tooltip).toHaveText("Account");
	if (process.env.SIDEBAR_SCREENSHOT_DIR)
		await page.screenshot({ path: `${process.env.SIDEBAR_SCREENSHOT_DIR}/sidebar-tooltip.png` });
	await page.setViewportSize({ width: 375, height: 800 });
	await expect(account.locator("span")).toBeVisible();
	await expect(tooltip).toHaveCount(0);
	await account.focus();
	await expect(tooltip).toHaveCount(0);
});
