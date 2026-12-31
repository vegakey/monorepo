import { expect, test } from "@playwright/test";

const pages = [
	["sign-in-review", "Passkey approval"],
	["email-review", "Email approval"],
	["payment-request", "Payment request"],
	["payment-ready", "Payment ready"],
	["deposit", "Deposit"],
	["receive", "Receive funds"],
	["account", "Manage account"],
	["agent-access", "Connect agent"],
] as const;
const user = { id: "page-access-owner", email: "owner@example.test", name: "Page owner" };

for (const { width, description } of [
	{ width: 1280, description: false },
	{ width: 390, description: false },
	{ width: 390, description: true },
]) {
	for (const dismissal of ["close", "timeout"] as const) {
		test(`keeps the ${description ? "multiline" : "short"} toast size stable during ${dismissal} at ${width}px`, async ({
			page,
		}) => {
			await page.setViewportSize({ width, height: 844 });
			await page.emulateMedia({ reducedMotion: "no-preference" });
			await page.route("**/api/v1/account/**", (route) =>
				route.fulfill({
					json: route.request().url().endsWith("/sign-out")
						? { status: true }
						: { expiresAt: null, user: null },
				}),
			);
			await page.goto("/", { waitUntil: "domcontentloaded" });
			await page.evaluate(() => document.fonts.ready);
			if (width < 600) {
				await page.getByRole("button", { name: "Open playground menu", exact: true }).click();
			}
			await page
				.getByRole("button", {
					name: description ? "Reset passkey demo" : "Passkey approval",
					exact: true,
				})
				.click({ force: true });
			const toast = page.locator("[data-sonner-toast]");
			await expect(toast).toContainText(
				description ? "Your saved passkey stays" : "You need to be signed in.",
			);
			await expect(toast).toHaveAttribute("data-mounted", "true");
			const sizes = await toast.evaluate(async (node, dismissal) => {
				const measure = () => {
					const rim = getComputedStyle(node, "::before");
					return {
						width: node.getBoundingClientRect().width,
						height: node.getBoundingClientRect().height,
						bufferBackground: rim.backgroundImage,
					};
				};
				const resting = measure();
				const leaving = await new Promise<ReturnType<typeof measure>>((resolve) => {
					const observer = new MutationObserver(() => {
						if (node.getAttribute("data-removed") === "true") {
							observer.disconnect();
							resolve(measure());
						}
					});
					observer.observe(node, { attributes: true, attributeFilter: ["data-removed"] });
					if (dismissal === "close")
						node.querySelector<HTMLButtonElement>("[data-close-button]")!.click();
				});
				return { resting, leaving };
			}, dismissal);
			// Sonner scales its invisible gesture buffer when removing a toast.
			// Painting the glass rim on it makes the outline jump to twice its height.
			expect(sizes.resting.bufferBackground).toBe("none");
			expect(sizes.leaving).toEqual(sizes.resting);
			await expect(toast).toHaveCount(0);
		});
	}
}

test.beforeEach(async ({ page }) => {
	// Product behavior excludes the development-only annotation toolbar.
	await page.route("**/src/local-agentation.tsx*", (route) =>
		route.fulfill({
			contentType: "text/javascript",
			body: "export default function LocalAgentation() { return null; }",
		}),
	);
});

for (const surface of ["inline", "popup"] as const) {
	test(`defaults sign-in expiration to one week in the ${surface} surface`, async ({
		page,
		context,
	}) => {
		const now = Date.UTC(2026, 11, 9, 20, 24);
		await context.addInitScript((time) => {
			Date.now = () => time;
		}, now);
		await context.route("**/api/v1/account/**", (route) =>
			route.fulfill({ json: { expiresAt: null, user: null } }),
		);
		await page.goto(`/?surface=${surface}`);
		const opened = surface === "popup" ? page.waitForEvent("popup") : null;
		await page
			.getByRole("button", {
				name: surface === "popup" ? "Open sign in in popup" : "Open sign in in this page",
			})
			.click();
		const preview = opened ? await opened : page;
		const deadline = await preview.evaluate(
			(time) =>
				new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
					time,
				),
			now + 7 * 24 * 60 * 60 * 1000,
		);
		const expiry = preview.getByText("Sign-in expires", { exact: true }).locator("..");
		await expect(expiry).toContainText(deadline);
		await expect(expiry).not.toContainText(/Not supplied|Invalid expiry/);
		if (opened) await preview.close();
	});
}

test("explains why signed-out page presses are blocked without opening a preview", async ({
	page,
}) => {
	await page.route("**/api/v1/account/**", (route) =>
		route.fulfill({ json: { expiresAt: null, user: null } }),
	);
	const popups: unknown[] = [];
	page.on("popup", (popup) => popups.push(popup));
	for (const surface of ["inline", "popup"]) {
		await page.goto(`/?surface=${surface}&experience=agent-access`, {
			waitUntil: "domcontentloaded",
		});
		await page.addStyleTag({ content: "[data-agentation-root] { display: none !important; }" });
		const configuration = page.getByRole("complementary", { name: "Account configuration" });
		for (const [, name] of pages) {
			const button = configuration.getByRole("button", { name, exact: true });
			await expect(button).toBeDisabled();
			const restingFill = await button.evaluate((node) => getComputedStyle(node).backgroundColor);
			// The control remains aria-disabled for page access but accepts a press for feedback.
			await button.click({ force: true });
			const toast = page.locator("[data-sonner-toast]");
			await expect(toast).toHaveText("You need to be signed in.");
			await expect(toast).toHaveCSS("backdrop-filter", /blur\(/);
			await expect(button).toHaveAttribute("aria-pressed", "false");
			await expect(button).toHaveCSS("background-color", restingFill);
			await expect(page.locator("[data-sonner-toaster]")).toHaveAttribute(
				"data-x-position",
				"center",
			);
			await expect
				.poll(async () => {
					const bounds = await toast.boundingBox();
					return bounds
						? Math.abs(bounds.x + bounds.width / 2 - page.viewportSize()!.width / 2)
						: Infinity;
				})
				.toBeLessThanOrEqual(2);
			await toast.getByRole("button", { name: "Close notification" }).click();
			await expect(toast).toHaveCount(0);
		}
		const button = configuration.getByRole("button", { name: "Passkey approval", exact: true });
		for (const key of ["Enter", "Space"]) {
			await button.focus();
			await button.press(key);
			const toast = page.locator("[data-sonner-toast]");
			await expect(toast).toHaveText("You need to be signed in.");
			await toast.getByRole("button", { name: "Close notification" }).click();
			await expect(toast).toHaveCount(0);
		}
		await expect(page.getByRole("dialog", { name: "Account preview" })).toHaveCount(0);
		await expect(
			configuration.getByRole("button", { name: "Sign in", exact: true }),
		).toHaveAttribute("aria-pressed", "true");
		expect(popups).toEqual([]);
	}
});

test.describe("signed-out page feedback on touch screens", () => {
	test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
	test("shows the centered toast on tap while keeping the configuration menu open", async ({
		page,
	}) => {
		await page.route("**/api/v1/account/**", (route) =>
			route.fulfill({ json: { expiresAt: null, user: null } }),
		);
		await page.goto("/", { waitUntil: "domcontentloaded" });
		await page.addStyleTag({ content: "[data-agentation-root] { display: none !important; }" });
		await page.getByRole("button", { name: "Open playground menu", exact: true }).tap();
		const menu = page.getByRole("dialog", { name: "Playground menu", exact: true });
		for (const [, name] of pages) {
			await menu.getByRole("button", { name, exact: true }).tap({ force: true });
			const toast = page.locator("[data-sonner-toast]");
			await expect(toast).toHaveText("You need to be signed in.");
			await expect(page.locator("[data-sonner-toaster]")).toHaveAttribute(
				"data-x-position",
				"center",
			);
			await expect(menu).toBeVisible();
			await expect
				.poll(async () => {
					const bounds = await toast.boundingBox();
					return bounds
						? Math.abs(bounds.x + bounds.width / 2 - page.viewportSize()!.width / 2)
						: Infinity;
				})
				.toBeLessThanOrEqual(2);
			await toast.getByRole("button", { name: "Close notification" }).tap();
			await expect(toast).toHaveCount(0);
		}
		await expect(page.getByRole("dialog", { name: "Account preview" })).toHaveCount(0);
	});
});

test("keeps every page disabled until sign-in is confirmed and disables them after sign-out", async ({
	page,
}) => {
	let signedIn = true;
	let release!: () => void;
	const session = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route("**/api/v1/account/**", async (route) => {
		const path = new URL(route.request().url()).pathname;
		if (path.endsWith("/session")) {
			await session;
			return route.fulfill({
				json: { expiresAt: signedIn ? Date.UTC(2099, 0, 1) : null, user: signedIn ? user : null },
			});
		}
		if (path.endsWith("/sign-out")) {
			signedIn = false;
			return route.fulfill({ json: { status: true } });
		}
		return route.fulfill({ status: 404, json: {} });
	});
	await page.goto("/?surface=inline");
	const configuration = page.getByRole("complementary", { name: "Account configuration" });
	for (const [, name] of pages)
		await expect(configuration.getByRole("button", { name, exact: true })).toBeDisabled();
	await expect(page.getByRole("dialog", { name: "Account preview" })).toHaveCount(0);
	release();
	const launcher = page.locator("[data-vegakey-account-launcher]");
	await expect(launcher).toHaveText("Sign out");
	for (const [, name] of pages)
		await expect(configuration.getByRole("button", { name, exact: true })).toBeEnabled();
	const agentPage = configuration.getByRole("button", { name: "Connect agent", exact: true });
	await expect(agentPage).toHaveAttribute("aria-pressed", "false");
	await configuration.getByRole("button", { name: "Connect agent", exact: true }).click();
	const preview = page.getByRole("dialog", { name: "Account preview" });
	await expect(
		preview.getByRole("heading", { name: "Connect an agent", exact: true }),
	).toBeVisible();
	await expect(agentPage).toHaveAttribute("aria-pressed", "true");
	await page.keyboard.press("Escape");
	await expect(agentPage).toHaveAttribute("aria-pressed", "false");
	await launcher.click();
	await expect(launcher).toHaveText("Sign in");
	for (const [, name] of pages)
		await expect(configuration.getByRole("button", { name, exact: true })).toBeDisabled();
});

for (const [mode] of pages) {
	test(`direct ${mode} URL shows sign-in without opening the page`, async ({ page }) => {
		const walletRequests: string[] = [];
		await page.route("**/api/v1/account/**", (route) => {
			const path = new URL(route.request().url()).pathname;
			if (path.includes("/wallet")) walletRequests.push(path);
			return route.fulfill({ json: { expiresAt: null, user: null } });
		});
		await page.goto(`/popup?mode=${mode}&permission=sol-incinerator-unlimited`);
		await expect(page.getByRole("button", { name: "Continue with passkey" })).toBeEnabled();
		await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
		await expect(page.getByText("Total balance", { exact: true })).toHaveCount(0);
		await expect(page.getByRole("textbox", { name: /^Character / })).toHaveCount(0);
		await expect(page.getByLabel("Receiving address", { exact: true })).toHaveCount(0);
		expect(walletRequests).toEqual([]);
	});
}

test("a signed-in popup returns to sign-in when its session ends", async ({ page }) => {
	let signedIn = true;
	await page.route("**/api/v1/account/**", (route) =>
		route.fulfill({
			json: { expiresAt: signedIn ? Date.UTC(2099, 0, 1) : null, user: signedIn ? user : null },
		}),
	);
	await page.goto("/popup?mode=agent-access");
	await expect(page.getByRole("heading", { name: "Connect an agent", exact: true })).toBeVisible();
	signedIn = false;
	await page.evaluate(() => window.dispatchEvent(new Event("focus")));
	await expect(page.getByRole("button", { name: "Continue with passkey" })).toBeEnabled();
	await expect(page.getByRole("heading", { name: "Connect an agent", exact: true })).toHaveCount(0);
});

test("mobile page controls stay disabled while signed out", async ({ page }) => {
	await page.setViewportSize({ width: 375, height: 667 });
	await page.route("**/api/v1/account/**", (route) =>
		route.fulfill({ json: { expiresAt: null, user: null } }),
	);
	await page.goto("/?surface=inline&experience=account");
	await page.getByRole("button", { name: "Open playground menu", exact: true }).click();
	const menu = page.getByRole("dialog", { name: "Playground menu" });
	for (const [, name] of pages)
		await expect(menu.getByRole("button", { name, exact: true })).toBeDisabled();
	await expect(menu.getByText("Sign in to open SDK pages.")).toBeVisible();
	await expect(page.getByRole("dialog", { name: "Account preview" })).toHaveCount(0);
});

test("an open modal returns to sign-in when another window signs out", async ({ page }) => {
	let signedIn = true;
	await page.route("**/api/v1/account/**", (route) =>
		route.fulfill({
			json: { expiresAt: signedIn ? Date.UTC(2099, 0, 1) : null, user: signedIn ? user : null },
		}),
	);
	await page.goto("/?surface=inline");
	await page.getByRole("button", { name: "Connect agent", exact: true }).click();
	const preview = page.getByRole("dialog", { name: "Account preview" });
	await expect(
		preview.getByRole("heading", { name: "Connect an agent", exact: true }),
	).toBeVisible();
	signedIn = false;
	await page.evaluate(() => window.dispatchEvent(new Event("focus")));
	await expect(preview.getByRole("button", { name: "Continue with passkey" })).toBeEnabled();
	await expect(preview.getByRole("heading", { name: "Connect an agent", exact: true })).toHaveCount(
		0,
	);
});
