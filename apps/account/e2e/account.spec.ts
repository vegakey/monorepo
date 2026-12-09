import { expect, test, type Page, type Route } from "@playwright/test";

const accountOrigin = `http://127.0.0.1:${process.env.ACCOUNT_E2E_PORT ?? "4299"}`;
const apiOrigin = "http://127.0.0.1:8788";
const authorizationServer = `${apiOrigin}/api/auth`;
const state = "state_account_e2e";
const consentUrl = `/popup/consent?client_id=vegakey_browser_e2e&scope=openid%20profile%20email%20offline_access&state=${state}&sig=signed`;
const longConsentUrl = `/popup/consent?${new URLSearchParams({
	client_id: "vegakey_browser_e2e",
	scope: [
		"openid",
		"profile",
		"email",
		"offline_access",
		"example.account.preferences:read",
		"example.account.notifications:read",
		"example.account.connections:read",
		"example.account.activity:read",
	].join(" "),
	state,
	sig: "signed",
})}`;

test.beforeEach(async ({ page }) => {
	await page.addInitScript(
		({ authorizationServer, state }) => {
			sessionStorage.setItem(
				"vegakey.account.oauth-launch",
				JSON.stringify({
					authorizationServer,
					messagingNonce: "nonce_account_e2e",
					openerOrigin: "http://127.0.0.1:5173",
					redirectUri: `${window.location.origin}/oauth/callback`,
					state,
				}),
			);
		},
		{ authorizationServer, state },
	);
	await page.route(`${accountOrigin}/api/v1/account/oauth-client**`, (route) =>
		json(route, {
			clientId: "vegakey_browser_e2e",
			name: "Northline E2E",
			scopes: ["openid", "profile", "email"],
			uri: "https://northline.example",
		}),
	);
	await page.route(`${accountOrigin}/api/v1/account/session`, (route) =>
		json(route, {
			user: { id: "account-person", email: "person@example.test", name: "Person" },
		}),
	);
});

test("uses the shared popup input behavior while typing", async ({ page }) => {
	await accountRoutes(page, async (route, path) => {
		if (path === "start") return json(route, { next: "password" });
		return route.fallback();
	});
	await page.goto(signedAuthUrl());

	const emailInput = page.getByLabel("Email");
	await emailInput.fill("existing@example.test");
	await expectSharedPopupInputBehavior(emailInput);
	await emailInput.press("Enter");

	const passwordInput = page.getByLabel("Password");
	await passwordInput.fill("correct-password");
	await expectSharedPopupInputBehavior(passwordInput);
});

test("existing user signs in and wrong password recovers inline", async ({ page }) => {
	let attempts = 0;
	await accountRoutes(page, async (route, path, body) => {
		if (path === "start") return json(route, { next: "password" });
		if (path === "password") {
			attempts += 1;
			if (attempts === 1) {
				return json(
					route,
					{
						error: {
							code: "account_auth_failed",
							message: "Email or password was not accepted.",
						},
					},
					401,
				);
			}
			expect(body).toMatchObject({ email: "existing@example.test", mode: "sign-in" });
			return json(route, { status: true });
		}
		return route.fallback();
	});
	await continueRoute(page, "post_login");
	await page.goto(signedAuthUrl());

	await page.getByLabel("Email").fill(" Existing@Example.Test ");
	await page.getByLabel("Email").press("Enter");
	await expect(page.getByRole("heading", { name: "Enter your password" })).toBeVisible();
	await page.getByLabel("Password").fill("wrong-password");
	await page.getByRole("button", { name: "Continue" }).click();
	await expect(page.getByRole("alert")).toHaveText(
		"Email or password was not accepted. Check both and try again.",
	);
	await page.getByLabel("Password").fill("correct-password");
	await page.getByRole("button", { name: "Continue" }).click();
	await expect(page.getByText("OAuth continuation received")).toBeVisible();
});

test("new user verifies email, recovers from an expired code, and creates a password", async ({
	page,
}) => {
	await accountRoutes(page, async (route, path, body) => {
		if (path === "start") return json(route, { next: "verification" });
		if (path === "verify") {
			if (body.otp === "000000") {
				return json(
					route,
					{
						error: {
							code: "account_auth_failed",
							message: "That code has expired.",
						},
					},
					400,
				);
			}
			expect(body.otp).toBe("000001");
			return json(route, { status: true });
		}
		if (path === "password") {
			expect(body).toMatchObject({ mode: "create", password: "new-user-password" });
			return json(route, { status: true });
		}
		return route.fallback();
	});
	await continueRoute(page, "created");
	await page.goto(signedAuthUrl());

	await page.getByLabel("Email").fill("new@example.test");
	await page.getByLabel("Email").press("Enter");
	await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
	const backBox = await page.getByRole("button", { name: "Back" }).boundingBox();
	const closeBox = await page.getByRole("button", { name: "Close Vegakey Account" }).boundingBox();
	expect(backBox).not.toBeNull();
	expect(closeBox).not.toBeNull();
	if (backBox && closeBox) {
		expect(
			Math.abs(backBox.y + backBox.height / 2 - (closeBox.y + closeBox.height / 2)),
		).toBeLessThan(1);
	}
	for (let index = 1; index <= 6; index += 1) await page.getByLabel(`Digit ${index}`).fill("0");
	await expect(page.getByRole("alert")).toHaveText(
		"That verification code was not accepted. Request a new code and try again.",
	);
	for (let index = 1; index <= 5; index += 1) await page.getByLabel(`Digit ${index}`).fill("0");
	await page.getByLabel("Digit 6").fill("1");
	await expect(page.getByRole("heading", { name: "Create your password" })).toBeVisible();
	await page.getByLabel("Password").fill("new-user-password");
	await page.getByRole("button", { name: "Continue" }).click();
	await expect(page.getByText("OAuth continuation received")).toBeVisible();
});

test("consent uses one pinned Allow action and navigates without exposing a 303", async ({
	page,
}) => {
	let consentBody = "";
	let acceptHeader = "";
	await page.setViewportSize({ height: 640, width: 448 });
	await page.route(`${accountOrigin}/consent-received`, (route) =>
		route.fulfill({ body: "Consent decision received", contentType: "text/plain" }),
	);
	await page.route(`${accountOrigin}/auth/consent`, async (route) => {
		consentBody = route.request().postData() ?? "";
		acceptHeader = route.request().headers().accept ?? "";
		await json(route, { url: `${accountOrigin}/consent-received` });
	});
	await page.goto(consentUrl);
	await expect(page.getByRole("heading", { name: "Connection Requested" })).toBeVisible();
	await expect(
		page.getByText(
			"Northline E2E has requested to connect to your account with the following permissions.",
		),
	).toBeVisible();
	await expect(page.locator("[data-vegakey-world-mark]")).toBeVisible();
	await expect(page.getByText("Signed in as")).toHaveCount(0);
	await expect(page.getByText("person@example.test")).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Use another account" })).toHaveCount(0);
	await expect(page.locator("[data-consent-scroll] [aria-live='polite']")).toHaveCount(0);
	const permissions = page.getByRole("region", { name: "Allowed permissions" });
	await expect(permissions.getByRole("listitem")).toHaveCount(4);
	await expect(permissions.getByText("Identify your Vegakey account")).toBeVisible();
	await expect(permissions.getByText("Continue while you’re away")).toBeVisible();
	const allowButton = page.getByRole("button", { name: "Allow" });
	await expect(page.getByRole("button", { name: "Cancel" })).toHaveCount(0);
	await expect(
		page.getByText("Your Vegakey account connects only to applications you approve"),
	).toHaveCount(0);
	await expect(allowButton).toBeVisible();
	await expect(allowButton).not.toBeFocused();
	const [actionBox, allowBox, shellBox] = await Promise.all([
		page.locator("[data-consent-actions]").boundingBox(),
		allowButton.boundingBox(),
		page.getByRole("region", { name: "Vegakey Account" }).boundingBox(),
	]);
	expect(actionBox).not.toBeNull();
	expect(allowBox).not.toBeNull();
	expect(shellBox).not.toBeNull();
	if (allowBox) expect(Math.abs(allowBox.height - 48)).toBeLessThan(1);
	if (actionBox && shellBox) {
		expect(Math.abs(actionBox.y + actionBox.height - (shellBox.y + shellBox.height))).toBeLessThan(
			1,
		);
	}
	await allowButton.click();
	await expect(page.getByText("Consent decision received")).toBeVisible();
	expect(acceptHeader).toContain("application/json");
	expect(new URLSearchParams(consentBody).get("accept")).toBe("true");
	expect(new URLSearchParams(consentBody).get("oauth_query")).toContain("sig=signed");
});

test("consent keeps Allow disabled until the signed-in session resolves", async ({ page }) => {
	let resolveSession!: () => void;
	const sessionResolution = new Promise<void>((resolve) => {
		resolveSession = resolve;
	});
	await page.route(`${accountOrigin}/api/v1/account/session`, async (route) => {
		await sessionResolution;
		await json(route, {
			user: { id: "account-person", email: "person@example.test", name: "Person" },
		});
	});

	await page.goto(consentUrl);
	const allowButton = page.getByRole("button", { name: "Allow" });
	await expect(allowButton).toBeDisabled();
	resolveSession();
	await expect(allowButton).toBeEnabled();
});

test("consent redirects a missing session to authentication with the OAuth query intact", async ({
	page,
}) => {
	await page.route(`${accountOrigin}/api/v1/account/session`, (route) =>
		json(route, { user: null }),
	);

	await page.goto(consentUrl);
	await expect(page).toHaveURL(/\/popup\/auth\?/);
	await expect(page.getByRole("heading", { name: "Continue with Vegakey" })).toBeVisible();
	const redirected = new URL(page.url());
	const original = new URL(consentUrl, accountOrigin);
	expect(redirected.pathname).toBe("/popup/auth");
	expect(redirected.searchParams.toString()).toBe(original.searchParams.toString());
});

test("consent keeps Allow pinned while only permissions scroll", async ({ page }) => {
	for (const viewport of [
		{ height: 640, width: 375 },
		{ height: 640, width: 448 },
		{ height: 720, width: 1_280 },
	]) {
		await page.setViewportSize(viewport);
		await page.goto(longConsentUrl);
		await expect(page.getByRole("region", { name: "Allowed permissions" })).toBeVisible();
		const allowButton = page.getByRole("button", { name: "Allow" });
		const scroll = page.locator("[data-consent-scroll]");
		const step = page.locator("[data-consent-step]");
		const before = await allowButton.boundingBox();
		await scroll.evaluate((element) => {
			element.scrollTop = element.scrollHeight;
		});
		const after = await allowButton.boundingBox();
		const [stepMetrics, pageMetrics] = await Promise.all([
			step.evaluate((element) => ({
				clientHeight: element.clientHeight,
				clientWidth: element.clientWidth,
				scrollHeight: element.scrollHeight,
				scrollWidth: element.scrollWidth,
			})),
			page.evaluate(() => ({
				clientHeight: document.documentElement.clientHeight,
				scrollHeight: document.documentElement.scrollHeight,
			})),
		]);
		expect(before).not.toBeNull();
		expect(after).not.toBeNull();
		if (before && after) expect(Math.abs(before.y - after.y)).toBeLessThan(1);
		expect(stepMetrics.scrollHeight).toBeLessThanOrEqual(stepMetrics.clientHeight);
		expect(stepMetrics.scrollWidth).toBeLessThanOrEqual(stepMetrics.clientWidth);
		expect(pageMetrics.scrollHeight).toBeLessThanOrEqual(pageMetrics.clientHeight);
	}
});

function signedAuthUrl(): string {
	return `/popup/auth?client_id=vegakey_browser_e2e&scope=openid%20profile%20email&state=${state}&sig=signed`;
}

async function accountRoutes(
	page: Page,
	handler: (
		route: Route,
		path: string,
		body: Record<string, unknown>,
	) => Promise<unknown> | unknown,
) {
	await page.route(`${accountOrigin}/api/v1/account/**`, async (route) => {
		const path = new URL(route.request().url()).pathname.split("/").at(-1) ?? "";
		const body = route.request().postDataJSON() as Record<string, unknown>;
		await handler(route, path, body);
	});
}

async function continueRoute(page: Page, flow: "created" | "post_login") {
	await page.route(`${accountOrigin}/auth/continue**`, (route) => {
		expect(new URL(route.request().url()).searchParams.get("flow")).toBe(flow);
		return route.fulfill({ body: "OAuth continuation received", contentType: "text/plain" });
	});
}

async function expectSharedPopupInputBehavior(input: ReturnType<Page["getByLabel"]>) {
	const shell = input.locator("xpath=ancestor::*[@data-vegakey-input-shell][1]");
	await input.evaluate((element) => element.blur());
	await expect(shell).toHaveCSS("box-shadow", "none");
	const restingBackground = await shell.evaluate(
		(element) => getComputedStyle(element).backgroundColor,
	);
	await input.focus();
	await expect(input).toBeFocused();
	await expect
		.poll(() => shell.evaluate((element) => getComputedStyle(element).backgroundColor))
		.toBe(restingBackground);
	await expect(input).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
	await expect(input).toHaveCSS("border-width", "0px");
	await expect(input).toHaveCSS("box-shadow", "none");
	await expect(input).toHaveCSS("outline-style", "none");
	await expect(shell).toHaveCSS("border-color", "rgba(0, 0, 0, 0)");
	await expect(shell).toHaveCSS("box-shadow", "none");
}

async function json(route: Route, body: unknown, status = 200) {
	await route.fulfill({
		body: JSON.stringify(
			body && typeof body === "object" && "user" in body
				? { expiresAt: body.user === null ? null : Date.UTC(2099, 0, 1), ...body }
				: body,
		),
		contentType: "application/json",
		headers: {
			"access-control-allow-credentials": "true",
			"access-control-allow-origin": accountOrigin,
		},
		status,
	});
}
