import { expect, test, type Locator } from "@playwright/test";

test.beforeEach(async ({ page }) => {
	await page.route("**/api/v1/account/**", (route) =>
		route.fulfill({ json: { expiresAt: null, user: null } }),
	);
});

async function expectInsideViewport(target: Locator, width: number, height: number) {
	await expect(target).toBeVisible();
	await expect
		.poll(async () => {
			const box = await target.boundingBox();
			return (
				!!box &&
				box.x >= 0 &&
				box.y >= 56 &&
				box.x + box.width <= width &&
				box.y + box.height <= height
			);
		})
		.toBe(true);
}

for (const width of [721, 858, 1199]) {
	test(`keeps tablet integration directly below a window-sized preview at ${width}`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 900 });
		await page.goto("/?surface=inline");
		const configuration = page.getByRole("complementary", {
			name: "Account configuration",
			exact: true,
		});
		const preview = page.getByRole("region", { name: "Live account preview", exact: true });
		const integration = page.getByRole("complementary", {
			name: "Account SDK examples",
			exact: true,
		});
		const expectTabletLayout = async () => {
			await expect
				.poll(async () => {
					const [configBox, previewBox, integrationBox] = await Promise.all([
						configuration.boundingBox(),
						preview.boundingBox(),
						integration.boundingBox(),
					]);
					return (
						!!configBox &&
						!!previewBox &&
						!!integrationBox &&
						previewBox.height >= 320 &&
						previewBox.height <= 560 &&
						Math.abs(previewBox.x - (configBox.x + configBox.width)) < 1 &&
						Math.abs(integrationBox.x - previewBox.x) < 1 &&
						Math.abs(integrationBox.y - (previewBox.y + previewBox.height)) < 1 &&
						integrationBox.y < 900 &&
						integrationBox.x + integrationBox.width <= width
					);
				})
				.toBe(true);
			await expect
				.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
				.toBe(true);
		};
		await expectTabletLayout();
		await configuration.getByRole("button", { name: "Experiences", exact: true }).click();
		await configuration.getByRole("button", { name: "Security", exact: true }).click();
		await expectTabletLayout();
		await page.setViewportSize({ width, height: 480 });
		await expectTabletLayout();
	});
}

for (const viewport of [
	{ width: 320, height: 480 },
	{ width: 375, height: 667 },
	{ width: 440, height: 900 },
	{ width: 720, height: 600 },
]) {
	test(`keeps the preview visible and retains menu settings at ${viewport.width}`, async ({
		page,
	}, testInfo) => {
		await page.setViewportSize(viewport);
		await page.goto("/?surface=inline&appearance=light&emailEnabled=true");
		const trigger = page.getByRole("button", {
			name: "Open playground menu",
			exact: true,
			includeHidden: true,
		});
		const menu = page.getByRole("dialog", { name: "Playground menu", exact: true });
		await expect(menu).toBeHidden();
		await expect(trigger).toHaveAttribute("aria-expanded", "false");
		const launcher = page.locator("[data-vegakey-account-launcher]");
		await expect(launcher).toBeEnabled();
		await expectInsideViewport(launcher, viewport.width, viewport.height);
		for (const name of ["Desktop", "Mobile"]) {
			const device = page
				.getByRole("group", { name: "Preview device", exact: true })
				.getByRole("button", { name, exact: true });
			await expectInsideViewport(device, viewport.width, viewport.height);
			await device.click();
			await expectInsideViewport(launcher, viewport.width, viewport.height);
		}
		await expect
			.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
			.toBe(true);
		await trigger.click();
		await expect(menu).toBeVisible();
		await expect(menu).toHaveCSS("background-color", /^rgb\(/);
		const heading = menu.getByRole("heading", { name: "Configure your account", exact: true });
		const network = menu.getByRole("combobox", { name: "Playground network", exact: true });
		const experiences = menu.getByRole("button", { name: "Experiences", exact: true });
		await expect
			.poll(async () => {
				const [headingBox, networkBox, experiencesBox] = await Promise.all([
					heading.boundingBox(),
					network.boundingBox(),
					experiences.boundingBox(),
				]);
				return (
					!!headingBox &&
					!!networkBox &&
					!!experiencesBox &&
					headingBox.height <= 28 &&
					experiencesBox.y - (networkBox.y + networkBox.height) <= 24
				);
			})
			.toBe(true);
		await page.screenshot({ path: testInfo.outputPath("mobile-menu.png") });
		expect(await menu.evaluate((element) => element.closest("#renderer") !== null)).toBe(true);
		await expect(trigger).toHaveAttribute("aria-expanded", "true");
		await expect(menu.getByRole("tab", { name: "Configuration", exact: true })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await menu
			.getByRole("group", { name: "Email sign-in", exact: true })
			.getByRole("button", { name: "Disabled", exact: true })
			.click();
		await menu.getByRole("button", { name: "Appearance", exact: true }).click();
		await menu
			.getByRole("group", { name: "Preview appearance", exact: true })
			.getByRole("button", { name: "Dark", exact: true })
			.click();
		await menu.getByRole("button", { name: "Close menu", exact: true }).click();
		await expect(menu).toBeHidden();
		await expect(trigger).toBeFocused();
		await trigger.click();
		await expect(
			menu
				.getByRole("group", { name: "Email sign-in", exact: true })
				.getByRole("button", { name: "Disabled", exact: true }),
		).toHaveAttribute("aria-pressed", "true");
		await expect(
			menu
				.getByRole("group", { name: "Preview appearance", exact: true })
				.getByRole("button", { name: "Dark", exact: true }),
		).toHaveAttribute("aria-pressed", "true");
		await menu.getByRole("tab", { name: "Integration code", exact: true }).click();
		await expect(menu.getByRole("tabpanel", { name: "Configuration", exact: true })).toBeHidden();
		await expect(menu.getByRole("heading", { name: "Integration", exact: true })).toBeVisible();
		await expect(menu.getByRole("region", { name: "Grant execution", exact: true })).toHaveCount(0);
		for (const name of ["SDK", "React"])
			await expect(menu.getByRole("tab", { name, exact: true })).toBeVisible();
		await expect(menu.getByRole("button", { name: "Copy", exact: true })).toBeVisible();
		await menu.getByRole("button", { name: "Close menu", exact: true }).focus();
		for (const key of ["Shift+Tab", "Tab"]) {
			for (let index = 0; index < 12; index++) {
				await page.keyboard.press(key);
				await expect
					.poll(() => menu.evaluate((element) => element.contains(document.activeElement)))
					.toBe(true);
			}
		}
		await page.keyboard.press("Escape");
		await expect(menu).toBeHidden();
		await expect(trigger).toBeFocused();
		await trigger.click();
		await page.setViewportSize({ width: 1280, height: 900 });
		await expect(menu).toBeHidden();
		await expect(
			page.getByRole("complementary", { name: "Account configuration", exact: true }),
		).toBeVisible();
		await page.getByRole("button", { name: "Appearance", exact: true }).click();
		await expect(
			page
				.getByRole("group", { name: "Email sign-in", exact: true })
				.getByRole("button", { name: "Disabled", exact: true }),
		).toHaveAttribute("aria-pressed", "true");
		await expect(
			page
				.getByRole("group", { name: "Preview appearance", exact: true })
				.getByRole("button", { name: "Dark", exact: true }),
		).toHaveAttribute("aria-pressed", "true");
	});
}

test("hands direct pages to the Account preview and restores visible focus", async ({ page }) => {
	// Restore identity through HTTP before selecting an authenticated SDK page.
	await page.route("**/api/v1/account/session", (route) =>
		route.fulfill({
			json: {
				expiresAt: Date.UTC(2099, 0, 1),
				user: { id: "menu-account", name: "Menu account", email: null },
			},
		}),
	);
	await page.setViewportSize({ width: 375, height: 667 });
	await page.goto("/?surface=inline");
	const trigger = page.getByRole("button", {
		name: "Open playground menu",
		exact: true,
		includeHidden: true,
	});
	const menu = page.getByRole("dialog", { name: "Playground menu", exact: true });
	await trigger.click();
	await menu.getByRole("button", { name: "Email approval", exact: true }).click();
	await expect(menu).toBeHidden();
	const account = page.getByRole("dialog", { name: "Account preview", exact: true });
	await expect(account).toBeVisible();
	await expect(
		account.getByRole("heading", { name: "Authorize this app", exact: true }),
	).toBeVisible();
	const deny = account.getByRole("button", { name: "Deny", exact: true });
	await deny.scrollIntoViewIfNeeded();
	await expect(deny).toBeInViewport();
	await expect(deny).toBeEnabled();
	await account.getByRole("button", { name: "Close account", exact: true }).click();
	await expect(account).toBeHidden();
	await expect
		.poll(() =>
			page.evaluate(() => {
				const active = document.activeElement;
				if (
					!(active instanceof HTMLElement) ||
					!active.matches(
						"[data-vegakey-account-launcher], button[aria-label='Open playground menu']",
					)
				)
					return false;
				const box = active.getBoundingClientRect();
				return box.width > 0 && box.height > 0 && box.top >= 0 && box.bottom <= innerHeight;
			}),
		)
		.toBe(true);
});

test("dismisses the menu from its outside gutter", async ({ page }) => {
	await page.setViewportSize({ width: 375, height: 667 });
	await page.goto("/?surface=inline");
	const trigger = page.getByRole("button", {
		name: "Open playground menu",
		exact: true,
		includeHidden: true,
	});
	await trigger.click();
	await expect(page.getByRole("dialog", { name: "Playground menu", exact: true })).toBeVisible();
	await page.mouse.click(367, 320);
	await expect(page.getByRole("dialog", { name: "Playground menu", exact: true })).toBeHidden();
	await expect(trigger).toBeFocused();
});

test.describe("account drawer touch lifecycle", () => {
	test.use({ hasTouch: true });

	test("consumes a backdrop tap before exposing controls underneath", async ({ page }) => {
		await page.setViewportSize({ width: 375, height: 720 });
		await page.goto("/?surface=inline");
		await page.evaluate(() => {
			const button = document.createElement("button");
			button.id = "underlying-action";
			button.textContent = "Underlying action";
			button.style.cssText = "position:fixed;top:0;left:0;width:40px;height:12px;z-index:99999";
			button.dataset.clicks = "0";
			button.addEventListener("click", () => {
				button.dataset.clicks = String(Number(button.dataset.clicks) + 1);
			});
			document.body.append(button);
		});
		await page.locator("[data-vegakey-account-launcher]").tap();
		const dialog = page.getByRole("dialog", { name: "Account preview", exact: true });
		await expect(dialog).toBeVisible();
		await page.touchscreen.tap(20, 4);
		await expect(dialog).toHaveCount(0);
		await expect(page.locator("#underlying-action")).toHaveAttribute("data-clicks", "0");
	});

	for (const appearance of ["light", "dark"]) {
		test(`paints content and reopens after touch dismissal in ${appearance}`, async ({ page }) => {
			await page.setViewportSize({ width: 375, height: 667 });
			await page.goto(`/?surface=inline&appearance=${appearance}`);
			const launcher = page.locator("[data-vegakey-account-launcher]");
			const dialog = page.getByRole("dialog", { name: "Account preview", exact: true });
			for (const dismiss of ["close", "backdrop", "handle", "close"] as const) {
				await launcher.tap();
				await expect(dialog).toBeVisible();
				await expect(dialog.locator("[data-vegakey-account-dialog-shell]")).toHaveCSS(
					"transform",
					"none",
				);
				await expect(page.locator("html")).toHaveCSS("overflow", "hidden");
				const passkey = dialog.getByRole("button", {
					name: "Continue with passkey",
					exact: true,
					includeHidden: true,
				});
				await expect(passkey).toBeInViewport();
				const clip = (await passkey.boundingBox())!;
				const painted = await page.screenshot({ clip });
				await passkey.evaluate((element) => {
					element.style.visibility = "hidden";
				});
				const blank = await page.screenshot({ clip });
				await passkey.evaluate((element) => {
					element.style.removeProperty("visibility");
				});
				expect(painted.equals(blank), "The reopened drawer must paint its controls").toBe(false);
				if (dismiss === "close")
					await dialog.getByRole("button", { name: "Close account", exact: true }).tap();
				else if (dismiss === "handle")
					await dialog.getByRole("button", { name: "Dismiss drawer", exact: true }).tap();
				else {
					const bounds = (await dialog.boundingBox())!;
					expect(bounds.y).toBeGreaterThan(0);
					await page.touchscreen.tap(187, bounds.y / 2);
				}
				await expect(dialog).toHaveCount(0);
				await expect(page.locator("html")).not.toHaveCSS("overflow", "hidden");
			}
		});
	}

	for (const reducedMotion of ["reduce", "no-preference"] as const) {
		test(`settles after a short drag and viewport resize with motion ${reducedMotion}`, async ({
			page,
		}) => {
			await page.setViewportSize({ width: 375, height: 720 });
			await page.emulateMedia({ reducedMotion });
			await page.goto("/?surface=inline");
			await page.locator("[data-vegakey-account-launcher]").tap();
			const dialog = page.getByRole("dialog", { name: "Account preview", exact: true });
			const shell = dialog.locator("[data-vegakey-account-dialog-shell]");
			await expect(shell).toHaveCSS("transform", "none");
			const handle = dialog.getByRole("button", { name: "Dismiss drawer", exact: true });
			const bounds = (await handle.boundingBox())!;
			const x = bounds.x + bounds.width / 2;
			const y = bounds.y + bounds.height / 2;
			await page.mouse.move(x, y);
			await page.mouse.down();
			await page.mouse.move(x, y + 16, { steps: 4 });
			await expect(shell).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 16)");
			await page.mouse.up();
			await expect(dialog).toBeVisible();
			await expect(shell).toHaveCSS("transform", "none");
			for (const height of [480, 720]) {
				await page.setViewportSize({ width: 375, height });
				await expect(
					dialog.getByRole("button", { name: "Close account", exact: true }),
				).toBeInViewport();
				await expect
					.poll(async () => {
						const box = (await dialog.boundingBox())!;
						return Math.abs(box.y + box.height - height);
					})
					.toBeLessThanOrEqual(1);
			}
			await handle.tap();
			await expect(dialog).toHaveCount(0);
		});
	}
});
