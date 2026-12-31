import { expect, test } from "@playwright/test";

test.use({ hasTouch: true });

for (const viewport of [
	{ width: 320, height: 480 },
	{ width: 375, height: 667 },
	{ width: 430, height: 780 },
]) {
	for (const appearance of ["light", "dark"]) {
		for (const emailEnabled of [true, false]) {
			test(`keeps mobile sign-in and approval actions reachable at ${viewport.width} in ${appearance} with email ${emailEnabled}`, async ({
				page,
			}, testInfo) => {
				await page.setViewportSize(viewport);
				let signedIn = false;
				await page.route("**/api/v1/account/**", (route) =>
					route.fulfill({
						json: {
							expiresAt: signedIn ? Date.UTC(2099, 0, 1) : null,
							user: signedIn ? { id: "mobile-account", name: "Mobile account", email: null } : null,
						},
					}),
				);
				await page.addInitScript(() => {
					Object.defineProperty(PublicKeyCredential, "getClientCapabilities", {
						configurable: true,
						value: async () => ({ immediateGet: true }),
					});
				});
				await page.goto(`/?surface=inline&appearance=${appearance}&emailEnabled=${emailEnabled}`);
				await page.locator("[data-vegakey-account-launcher]").click();
				const dialog = page.getByRole("dialog", { name: "Account preview", exact: true });
				await expect(dialog).toHaveAttribute("data-presentation", "drawer");
				await page.evaluate(async () => {
					await document.fonts.ready;
					await Promise.all(
						document
							.getAnimations()
							.filter((animation) =>
								Number.isFinite(animation.effect?.getComputedTiming().iterations),
							)
							.map((animation) => animation.finished.catch(() => {})),
					);
				});
				const content = dialog.locator("[data-vegakey-account-content]");
				const expectReachableAction = async (name: string) => {
					const button = dialog.getByRole("button", { name, exact: true });
					await button.scrollIntoViewIfNeeded();
					await expect(button).toBeVisible();
					await expect
						.poll(async () => {
							const action = (await button.boundingBox())!;
							const area = (await content.boundingBox())!;
							return action.y >= area.y && action.y + action.height <= area.y + area.height + 1;
						})
						.toBe(true);
					await expect(button).toHaveCSS("height", "48px");
				};
				if (emailEnabled) await expectReachableAction("Continue with email");
				else
					await expect(dialog.getByRole("button", { name: "Continue with email" })).toHaveCount(0);
				await expectReachableAction("Continue with passkey");
				await expect(
					dialog.getByRole("button", { name: "Create a new account", exact: true }),
				).toHaveCount(0);
				for (const name of ["Continue with passkey"]) {
					const button = dialog.getByRole("button", { name, exact: true, includeHidden: true });
					await button.scrollIntoViewIfNeeded();
					await expect(button).toHaveCSS("transform", "none");
					await expect(button).toHaveCSS("will-change", "auto");
					const clip = (await button.boundingBox())!;
					const painted = await page.screenshot({ clip, animations: "disabled" });
					const previous = await button.evaluate((element) => {
						const value = element.style.visibility;
						element.style.visibility = "hidden";
						return value;
					});
					let blank: Buffer;
					try {
						blank = await page.screenshot({ clip, animations: "disabled" });
					} finally {
						await button.evaluate((element, value) => {
							element.style.visibility = value;
						}, previous);
					}
					expect(painted.equals(blank), `${name} must paint visible pixels`).toBe(false);
				}
				await dialog.screenshot({
					path: testInfo.outputPath("single-sign-in-mobile.png"),
					animations: "disabled",
				});
				const checkPermissions = async () => {
					const list = dialog.getByLabel("Requested access");
					await expect(list).toBeVisible();
					await expect(dialog.getByLabel("Requested access").getByRole("term")).toHaveText([
						"User ID",
						"Email address",
						"Wallet address",
					]);
					for (const term of await list.getByRole("term").all()) {
						await term.scrollIntoViewIfNeeded();
						await expect(term).toBeInViewport();
					}
					await expect(dialog.getByRole("button", { name: /^Permissions/ })).toHaveCount(0);
				};
				const checkPermissionInfo = async () => {
					const info = dialog.getByRole("button", { name: "About permissions", exact: true });
					await info.scrollIntoViewIfNeeded();
					const target = (await info.boundingBox())!;
					expect(target.width).toBeGreaterThanOrEqual(40);
					expect(target.height).toBeGreaterThanOrEqual(40);
					await expect(info.locator("svg")).toHaveCSS("width", "16px");
					await expect(info.locator("svg")).toHaveCSS("height", "16px");
					await expect(
						dialog.getByText("This app gets only the access shown, until it expires.", {
							exact: true,
						}),
					).toHaveCount(0);
					await info.tap();
					const popup = page.getByRole("dialog", { name: "About permissions", exact: true });
					await expect(popup).toBeVisible();
					await expect(popup).toContainText(
						"This app gets only the access shown, until it expires.",
					);
					await page.keyboard.press("Escape");
					await expect(popup).toHaveCount(0);
					await expect(info).toBeFocused();
					await expect(dialog).toBeVisible();
				};
				await dialog.getByRole("heading", { level: 2 }).scrollIntoViewIfNeeded();
				await expect(
					dialog.getByRole("heading", {
						name: /^Sign in(?: to Vegakey Playground)?$/,
						exact: true,
					}),
				).toBeVisible();
				const loginHeading = dialog.getByRole("heading", {
					name: "Log in",
					exact: true,
					includeHidden: true,
				});
				const reviewDescription = dialog.getByText(
					"Review the requested access before signing in.",
					{
						exact: true,
					},
				);
				if ((await dialog.getByRole("heading", { level: 2 }).textContent()) === "Sign in") {
					await expect(loginHeading).toBeHidden();
					await expect(reviewDescription).toHaveCSS("clip-path", "inset(50%)");
					await expect(reviewDescription).toHaveCSS("width", "1px");
				} else {
					await expect(loginHeading).toBeVisible();
					await expect(reviewDescription).toBeVisible();
				}
				await checkPermissions();
				await checkPermissionInfo();
				await dialog.getByRole("button", { name: "Close account", exact: true }).click();
				signedIn = true;
				await page.evaluate(() => window.dispatchEvent(new Event("focus")));
				await expect(page.locator("[data-vegakey-account-launcher]")).toHaveText("Sign out");
				await page.getByRole("button", { name: "Open playground menu", exact: true }).click();
				await page.getByRole("button", { name: "Email approval", exact: true }).click();
				await expect(dialog.getByRole("heading", { name: "Authorize this app" })).toBeVisible();
				await expectReachableAction("Approve");
				await expectReachableAction("Deny");
				await checkPermissions();
				await checkPermissionInfo();
				await expectReachableAction("Approve");
				await dialog.getByRole("button", { name: "Approve", exact: true }).click();
				await expect(dialog.getByRole("alert")).toBeVisible();
				await expectReachableAction("Approve");
				await expectReachableAction("Deny");
				await expect(dialog.locator("[data-vegakey-account-legal]")).toBeVisible();
				await expect(dialog.locator("[data-vegakey-network-banner]")).toBeVisible();
				await checkPermissions();
				await expectReachableAction("Approve");
			});
		}
	}
}
