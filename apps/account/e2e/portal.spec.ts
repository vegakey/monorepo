import { expect, test, type Page, type Route } from "@playwright/test";

const accountOrigin = `http://127.0.0.1:${process.env.ACCOUNT_E2E_PORT ?? "4299"}`;
const user = { id: "portal-person", email: "person@example.test", name: "Portal Person" };

test("shows only grants after reload without transaction or hosted reads", async ({ page }) => {
	let reads = 0;
	let approvalReads = 0;
	let hostedReads = 0;
	await accountRoutes(page, (route, path) => {
		if (path === "session") return json(route, { user });
		if (path === "grants") {
			reads += 1;
			expect(route.request().method()).toBe("GET");
			expect(new URL(route.request().url()).searchParams.get("expectedAccountId")).toBe(user.id);
			return json(route, { accountId: user.id, checkedAt: Date.now(), state: "unbound" });
		}
		if (path === "approvals") {
			approvalReads += 1;
			return json(route, {}, 503);
		}
		return json(route, {}, 404);
	});
	await page.route("**/api/v1/approvals/host/**", (route) => {
		hostedReads += 1;
		return json(route, {}, 503);
	});
	await page.goto("/grants");
	for (let visit = 0; visit < 2; visit += 1) {
		await expect(page.getByRole("heading", { name: "Grants", exact: true })).toHaveCount(1);
		await expect(
			page.getByRole("heading", { name: "Grants", level: 1, exact: true }),
		).toBeVisible();
		await expect(
			page
				.getByRole("heading", { name: "Grants", level: 1, exact: true })
				.locator("..")
				.locator("p"),
		).toHaveText("Review and revoke wallet access.");
		await expect(page.getByRole("region", { name: "On-chain grants", exact: true })).toContainText(
			"This account has no wallet binding.",
		);
		await expect(page.getByRole("region", { name: "Transactions", exact: true })).toHaveCount(0);
		await expect(page.getByRole("button", { name: "Sign in to hosted approvals" })).toHaveCount(0);
		await expect(page.getByText(/Permissions retained by your wallet program/)).toHaveCount(0);
		await expect(page.getByText(/Closed policies are omitted/)).toHaveCount(0);
		if (visit === 0) await page.reload();
	}
	expect(reads).toBe(2);
	expect(approvalReads).toBe(0);
	expect(hostedReads).toBe(0);
	await page.setViewportSize({ width: 375, height: 800 });
	await expectNoHorizontalOverflow(page);
});

test("retries grants without presenting a load failure as an empty list", async ({ page }) => {
	let reads = 0;
	await accountRoutes(page, (route, path) => {
		if (path === "session") return json(route, { user });
		if (path === "grants") {
			reads += 1;
			return reads === 1
				? json(route, {}, 503)
				: json(route, { accountId: user.id, checkedAt: Date.now(), state: "unbound" });
		}
		return json(route, {}, 404);
	});
	await page.goto("/grants");
	await expect(page.getByRole("alert")).toHaveText(
		"On-chain permissions are unavailable. Try again.",
	);
	await expect(page.getByText(/This account has no wallet binding/)).toHaveCount(0);
	await expect(page.getByText(/No retained on-chain permissions/)).toHaveCount(0);
	await page.getByRole("button", { name: "Try again" }).click();
	await expect(page.getByText(/This account has no wallet binding/)).toBeVisible();
	await expect(page.getByRole("alert")).toHaveCount(0);
	expect(reads).toBe(2);
});

test("shared popup sign-in verifies email before opening the account", async ({ page }) => {
	let signedIn = false;
	await accountRoutes(page, (route, path) => {
		if (path === "session") return json(route, { user: signedIn ? user : null });
		if (path === "start") {
			expect(route.request().postDataJSON()).toEqual({ email: user.email, method: "email-code" });
			return json(route, { next: "verification" });
		}
		if (path === "verify") {
			expect(route.request().postDataJSON()).toEqual({ email: user.email, otp: "123456" });
			signedIn = true;
			return json(route, { status: true });
		}
		if (path === "registration-options")
			return json(route, { error: { code: "auth_unavailable" } }, 503);
		return json(route, {}, 404);
	});
	await page.goto("/");
	const surface = await openSignInDialog(page);
	await expect(
		surface.getByRole("heading", { name: "Sign in to Vegakey Account", exact: true }),
	).toBeVisible();
	await expect(surface.getByLabel("Requested access")).toContainText("User ID");
	await expect(surface.getByLabel("Requested access")).toContainText("Email address");
	await expect(
		surface.getByLabel("Requested access").getByText("Name", { exact: true }),
	).toBeVisible();
	await expect(surface.getByRole("group", { name: "Network: Solana Localnet" })).toBeVisible();
	await expect(surface.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
	await surface.getByLabel("Email address", { exact: true }).fill(user.email);
	await surface.getByRole("button", { name: "Continue with email" }).click();
	await expect(surface.getByRole("heading", { name: "Check your email" })).toBeVisible();
	for (const [index, digit] of [..."123456"].entries())
		await surface.getByLabel(`Digit ${index + 1}`, { exact: true }).fill(digit);
	await expect(surface.getByRole("button", { name: "Create passkey", exact: true })).toBeVisible();
	await expect(page.getByRole("region", { name: "Profile" })).toHaveCount(0);
	await surface.getByRole("button", { name: "Not now" }).click();
	await expectProfile(page);
	await expect(surface).toHaveCount(0);
});

test("signed-out portal opens and dismisses the shared sign-in dialog with launcher focus restoration", async ({
	page,
}) => {
	await page.setViewportSize({ width: 375, height: 800 });
	await accountRoutes(page, (route, path) => {
		if (path === "session") return json(route, { user: null });
		return json(route, {}, 404);
	});
	await page.goto("/");
	const launcher = page.getByRole("button", { name: "Sign in", exact: true });
	await expect(launcher).toBeVisible();
	await expect(page.locator("[data-vegakey-account-surface]")).toHaveCount(0);
	await expect(
		page.getByRole("dialog", { name: "Sign in to Vegakey Account", exact: true }),
	).toHaveCount(0);
	await expect(page.getByRole("alert")).toHaveCount(0);
	await expectNoHorizontalOverflow(page);

	await launcher.click();
	let dialog = page.getByRole("dialog", { name: "Sign in to Vegakey Account", exact: true });
	await expect(dialog.locator("[data-vegakey-account-surface]")).toBeVisible();
	await expect(dialog.getByLabel("Requested access")).toContainText("User ID");
	await expect(dialog.getByLabel("Requested access")).toContainText("Email address");
	await expect(
		dialog.getByLabel("Requested access").getByText("Name", { exact: true }),
	).toBeVisible();
	await expect(dialog.getByRole("group", { name: "Network: Solana Localnet" })).toBeVisible();
	await expect(dialog.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await expect(launcher).toBeFocused();

	await launcher.click();
	dialog = page.getByRole("dialog", { name: "Sign in to Vegakey Account", exact: true });
	await page.getByRole("button", { name: "Close account", exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await expect(launcher).toBeFocused();

	await launcher.click();
	dialog = page.getByRole("dialog", { name: "Sign in to Vegakey Account", exact: true });
	await page.mouse.click(12, 12);
	await expect(dialog).toHaveCount(0);
	await expect(launcher).toBeFocused();
});

test("email and password sign-in waits for the confirmed session before showing the account", async ({
	page,
}) => {
	let signedIn = false;
	let sessionRequests = 0;
	let confirmSession!: () => void;
	const confirmation = new Promise<void>((resolve) => {
		confirmSession = resolve;
	});
	await accountRoutes(page, async (route, path) => {
		if (path === "session") {
			sessionRequests += 1;
			if (signedIn) await confirmation;
			return json(route, { user: signedIn ? user : null });
		}
		if (path === "start") {
			expect(route.request().postDataJSON()).toEqual({ email: user.email, method: "email-code" });
			return json(route, { next: "password" });
		}
		if (path === "password") {
			expect(route.request().postDataJSON()).toEqual({
				email: user.email,
				password: "correct-password",
				mode: "sign-in",
			});
			signedIn = true;
			return json(route, { status: true });
		}
	});
	await page.goto("/");
	const surface = await openSignInDialog(page);
	await enterPassword(page);
	await surface.getByRole("button", { name: "Sign in", exact: true }).click();
	await expect.poll(() => sessionRequests).toBe(2);
	await expect(page.getByRole("heading", { name: "Your account", exact: true })).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Signing in…" })).toBeDisabled();
	confirmSession();
	await expectProfile(page);
	await page
		.getByRole("navigation", { name: "Account", exact: true })
		.getByRole("link", { name: "Wallets", exact: true })
		.click();
	await expect(page).toHaveURL(`${accountOrigin}/wallets`);
	await expectEmptyPasskeys(page);
	await expect(page.getByRole("heading", { name: "Wallets", exact: true })).toBeFocused();
	await page.goBack();
	await expectProfile(page);
});

test("new user recovers from a rejected code and can finish after failed passkey enrollment", async ({
	page,
}) => {
	let signedIn = false;
	let verifications = 0;
	let sessionRequests = 0;
	await accountRoutes(page, (route, path) => {
		if (path === "session") {
			sessionRequests += 1;
			return json(route, { user: signedIn ? user : null });
		}
		if (path === "start") {
			expect(route.request().postDataJSON()).toEqual({ email: user.email, method: "email-code" });
			return json(route, { next: "verification" });
		}
		if (path === "verify") {
			verifications += 1;
			expect(route.request().postDataJSON()).toEqual({
				email: user.email,
				otp: verifications === 1 ? "000000" : "000001",
			});
			if (verifications === 1) return json(route, { error: { code: "account_auth_failed" } }, 400);
			signedIn = true;
			return json(route, { status: true });
		}
		if (path === "registration-options")
			return json(route, { error: { code: "auth_unavailable" } }, 503);
		return undefined;
	});
	await page.goto("/");
	const surface = await openSignInDialog(page);
	await surface.getByLabel("Email address", { exact: true }).fill(user.email);
	await surface.getByRole("button", { name: "Continue with email" }).click();
	await expect(surface.getByRole("heading", { name: "Check your email" })).toBeVisible();
	for (let digit = 1; digit <= 6; digit += 1)
		await surface.getByLabel(`Digit ${digit}`, { exact: true }).fill("0");
	await expect(page.getByRole("alert")).toHaveText(
		"That verification code was not accepted. Request a new code and try again.",
	);
	await expect(surface.getByRole("heading", { name: "Check your email" })).toBeVisible();
	for (let digit = 1; digit <= 5; digit += 1)
		await surface.getByLabel(`Digit ${digit}`, { exact: true }).fill("0");
	await surface.getByLabel("Digit 6", { exact: true }).fill("1");
	await expect(surface.getByRole("heading", { name: "Create a passkey" })).toBeVisible();
	await expect(surface.getByRole("button", { name: "Create passkey", exact: true })).toBeEnabled();
	await surface.getByRole("button", { name: "Not now", exact: true }).click();
	await expectProfile(page);
	expect(verifications).toBe(2);
	expect(sessionRequests).toBeGreaterThanOrEqual(3);
	await expect(page).toHaveURL(`${accountOrigin}/`);
});

for (const confirmedUser of [
	null,
	{ id: "someone-else", email: "someone-else@example.test", name: "Someone Else" },
]) {
	test(`successful password response rejects ${confirmedUser ? "a different" : "a missing"} confirmed account`, async ({
		page,
	}) => {
		let passwordAccepted = false;
		await accountRoutes(page, (route, path) => {
			if (path === "session") return json(route, { user: passwordAccepted ? confirmedUser : null });
			if (path === "start") return json(route, { next: "password" });
			if (path === "password") {
				passwordAccepted = true;
				return json(route, { status: true });
			}
			return undefined;
		});
		await page.goto("/");
		const surface = await openSignInDialog(page);
		await enterPassword(page);
		await surface.getByRole("button", { name: "Sign in", exact: true }).click();
		await expect(page.getByRole("alert")).toHaveText(
			"Your signed-in account could not be confirmed. Try again.",
		);
		await expect(page.getByRole("navigation", { name: "Account", exact: true })).toHaveCount(0);
		await expect(surface.getByLabel("Password", { exact: true })).toHaveValue("");
	});
}

for (const path of ["/wallets", "/passkeys"]) {
	test(`authenticated ${path} deep link survives refresh and can navigate back to the account`, async ({
		page,
	}) => {
		let sessionRequests = 0;
		await accountRoutes(page, (route, path) => {
			if (path === "session") {
				sessionRequests += 1;
				return json(route, { user });
			}
			return undefined;
		});
		await page.goto(path);
		await expect(page).toHaveURL(`${accountOrigin}${path}`);
		await expectEmptyPasskeys(page);
		const requestsBeforeReload = sessionRequests;
		await page.reload();
		await expect(page).toHaveURL(`${accountOrigin}${path}`);
		await expectEmptyPasskeys(page);
		expect(sessionRequests).toBeGreaterThan(requestsBeforeReload);
		const nav = page.getByRole("navigation", { name: "Account", exact: true });
		await expect(nav.getByRole("link", { name: "Wallets", exact: true })).toHaveAttribute(
			"aria-current",
			"page",
		);
		await nav.getByRole("link", { name: "Account", exact: true }).click();
		await expect(page).toHaveURL(`${accountOrigin}/`);
		await expectProfile(page);
		await page.getByRole("button", { name: "Manage passkeys" }).click();
		await expect(page).toHaveURL(`${accountOrigin}/wallets`);
		await expectEmptyPasskeys(page);
		await page.goBack();
		await expect(page).toHaveURL(`${accountOrigin}/`);
		await expectProfile(page);
	});
}

for (const reducedMotion of ["no-preference", "reduce"] as const) {
	test(`account reload shows the disabled glass launcher with ${reducedMotion} motion`, async ({
		page,
	}) => {
		await page.emulateMedia({ reducedMotion, colorScheme: "light" });
		let restoring = false;
		let confirmSession!: () => void;
		const sessionGate = new Promise<void>((resolve) => {
			confirmSession = resolve;
		});
		await accountRoutes(page, async (route, path) => {
			if (path === "session") {
				if (restoring) await sessionGate;
				return json(route, { user });
			}
		});
		await page.goto("/");
		await expectProfile(page);
		restoring = true;
		try {
			await page.reload();
			const launcher = page.getByRole("button", { name: "Sign in", exact: true });
			await expect(launcher).toBeVisible();
			await expect(launcher).toBeDisabled();
			await expect(launcher).toHaveAttribute("data-vegakey-launcher-material", "glass");
			await expect(launcher.locator("[data-vegakey-liquid-glass]")).toHaveCount(1);
			await expect(page.getByLabel("Account navigation", { exact: true })).toHaveCount(0);
			await expect(page.locator("main h1, main h2, main [role=status], [skullet-bar]")).toHaveCount(
				0,
			);
			confirmSession();
			await expectProfile(page);
			await expect(launcher).toHaveCount(0);
		} finally {
			confirmSession();
		}
	});
}

test("passkeys reload mounts the shell after the session confirms and keeps it steady while credentials restore", async ({
	page,
}) => {
	let restoring = false;
	let sessionRequests = 0;
	let listRequests = 0;
	let grantRequests = 0;
	let confirmSession!: () => void;
	let releaseList!: () => void;
	const sessionGate = new Promise<void>((resolve) => {
		confirmSession = resolve;
	});
	const listGate = new Promise<void>((resolve) => {
		releaseList = resolve;
	});
	await accountRoutes(page, async (route, path) => {
		if (path === "session") {
			expect(route.request().method()).toBe("GET");
			sessionRequests += 1;
			if (restoring) await sessionGate;
			return json(route, { user });
		}
	});
	// Override the fixture's immediate empty list so both reload phases are observable.
	await page.route(`${accountOrigin}/api/v1/account/passkeys`, async (route) => {
		expect(route.request().method()).toBe("GET");
		listRequests += 1;
		if (restoring) await listGate;
		await json(route, []);
	});
	await page.route(`${accountOrigin}/api/v1/approvals/**`, async (route) => {
		grantRequests += 1;
		await json(route, { error: { code: "unexpected_request" } }, 500);
	});
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.goto("/passkeys");
	await expectEmptyPasskeys(page);
	await page.evaluate(() => document.fonts.ready);
	const nav = page.getByRole("navigation", { name: "Account", exact: true });
	const heading = page.getByRole("heading", { name: "Wallets", exact: true });
	const card = page.getByRole("region", { name: "Your passkeys", exact: true });
	const anchors = [
		page.getByRole("banner"),
		page.getByRole("complementary", { name: "Account navigation" }),
		nav,
		heading,
		card,
	];
	const positions = async () =>
		Promise.all(
			anchors.map(async (anchor) => {
				await expect(anchor).toBeVisible();
				const box = await anchor.boundingBox();
				if (!box) throw new Error("Account shell anchor has no layout box");
				return { x: box.x, y: box.y, width: box.width };
			}),
		);
	const readyPositions = await positions();
	const expectStableShell = async () => {
		await expect(nav.getByRole("link", { name: "Wallets", exact: true })).toHaveAttribute(
			"aria-current",
			"page",
		);
		await expect(page.getByText("Loading your account…", { exact: true })).toHaveCount(0);
		await expect(page.locator("[data-vegakey-account-surface]")).toHaveCount(0);
		const current = await positions();
		for (const [index, position] of current.entries()) {
			for (const dimension of ["x", "y", "width"] as const)
				expect(
					Math.abs(position[dimension] - readyPositions[index]![dimension]),
				).toBeLessThanOrEqual(1);
		}
	};
	const previousSessionRequests = sessionRequests;
	const previousListRequests = listRequests;
	restoring = true;
	try {
		await page.reload();
		await expect.poll(() => sessionRequests).toBeGreaterThan(previousSessionRequests);
		await page.evaluate(() => document.fonts.ready);
		const launcher = page.getByRole("button", { name: "Sign in", exact: true });
		await expect(launcher).toBeVisible();
		await expect(launcher).toBeDisabled();
		await expect(launcher).toHaveAttribute("data-vegakey-launcher-material", "glass");
		await expect(launcher.locator("[data-vegakey-liquid-glass]")).toHaveCount(1);
		await expect(page.getByLabel("Account navigation", { exact: true })).toHaveCount(0);
		await expect(nav).toHaveCount(0);
		await expect(heading).toHaveCount(0);
		await expect(card).toHaveCount(0);
		await expect(page.locator("main [role=status], [skullet-bar]")).toHaveCount(0);
		await expect(page.getByText(user.name, { exact: true })).toHaveCount(0);
		await expect(page.getByText(user.email, { exact: true })).toHaveCount(0);
		await expect(page.getByText(user.id, { exact: true })).toHaveCount(0);
		expect(listRequests).toBe(previousListRequests);
		expect(grantRequests).toBe(0);
		await expect(page.getByRole("button", { name: "Sign out", exact: true })).toHaveCount(0);
		await expect(page.getByRole("button", { name: "Add passkey", exact: true })).toHaveCount(0);
		await expect(page.getByRole("button", { name: "Add phone passkey", exact: true })).toHaveCount(
			0,
		);

		confirmSession();
		await expect(launcher).toHaveCount(0);
		await expect.poll(() => listRequests).toBeGreaterThan(previousListRequests);
		await expect(page.getByRole("status", { name: "Loading passkeys", exact: true })).toBeVisible();
		await expect(page.getByRole("button", { name: "Add passkey", exact: true })).toBeDisabled();
		await expectStableShell();

		releaseList();
		await expectEmptyPasskeys(page);
		await expectStableShell();
		await expect(page.getByRole("status", { name: "Loading passkeys", exact: true })).toHaveCount(
			0,
		);
		expect(grantRequests).toBe(0);
	} finally {
		confirmSession();
		releaseList();
	}
});

test("failed sign-out retains the account and a successful retry confirms the session ended", async ({
	page,
}) => {
	let signOutAttempts = 0;
	let signedIn = true;
	let sessionRequests = 0;
	await accountRoutes(page, (route, path) => {
		if (path === "session") {
			sessionRequests += 1;
			return json(route, { user: signedIn ? user : null });
		}
		if (path === "sign-out") {
			expect(route.request().method()).toBe("POST");
			signOutAttempts += 1;
			if (signOutAttempts === 1) return json(route, { error: { code: "auth_unavailable" } }, 503);
			signedIn = false;
			return json(route, { status: true });
		}
		return undefined;
	});
	await page.goto("/");
	await expectProfile(page);
	await page.getByRole("button", { name: "Sign out", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "Are you sure you want to sign out?" });
	expect(signOutAttempts).toBe(0);
	await dialog.getByRole("button", { name: "Sign out", exact: true }).click();
	await expect(dialog.getByRole("alert")).toContainText(
		"Your account could not be signed out. Try again.",
	);
	await expect(
		page.getByRole("heading", { name: "Your account", exact: true, includeHidden: true }),
	).toHaveCount(1);
	await dialog.getByRole("button", { name: "Sign out", exact: true }).click();
	await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
	await expect(page.getByRole("navigation", { name: "Account", exact: true })).toHaveCount(0);
	expect(signOutAttempts).toBe(2);
	expect(sessionRequests).toBe(2);
	await page.reload();
	await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
});

test("account service failure offers a retry that restores the authenticated deep link", async ({
	page,
}) => {
	let sessionRequests = 0;
	await accountRoutes(page, (route, path) => {
		if (path === "session") {
			sessionRequests += 1;
			return sessionRequests === 1
				? json(route, { error: { code: "unavailable" } }, 503)
				: json(route, { user });
		}
		return undefined;
	});
	await page.goto("/passkeys");
	await expect(page.getByRole("heading", { name: "Account unavailable" })).toBeVisible();
	await expect(page.getByRole("alert")).toHaveText(
		"The account service is unavailable. Try again later.",
	);
	await page.getByRole("button", { name: "Try again", exact: true }).click();
	await expectEmptyPasskeys(page);
	await expect(page).toHaveURL(`${accountOrigin}/passkeys`);
	expect(sessionRequests).toBeGreaterThanOrEqual(2);
});

test("profile update waits for a fresh session and persists after reload", async ({ page }) => {
	let currentUser = user;
	let updated = false;
	let confirmationRequested = false;
	let confirmSession!: () => void;
	const confirmation = new Promise<void>((resolve) => {
		confirmSession = resolve;
	});
	await accountRoutes(page, async (route, path) => {
		if (path === "session") {
			if (updated) {
				confirmationRequested = true;
				await confirmation;
			}
			return json(route, { user: currentUser });
		}
	});
	await page.route(`${accountOrigin}/api/auth/update-user`, (route) => {
		expect(route.request().method()).toBe("POST");
		expect(route.request().postDataJSON()).toEqual({ name: "Updated Person" });
		currentUser = { ...user, name: "Updated Person" };
		updated = true;
		return json(route, { status: true });
	});
	await page.goto("/");
	await expectProfile(page);
	await page.getByRole("button", { name: "Edit profile" }).click();
	await page.getByLabel("Name", { exact: true }).fill(" Updated Person ");
	await page.getByRole("button", { name: "Save changes" }).click();
	await expect.poll(() => confirmationRequested).toBe(true);
	await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
	await expect(page.getByText("Profile updated.", { exact: true })).toHaveCount(0);
	await expect(
		page
			.getByRole("complementary", { name: "Account navigation" })
			.getByText(user.name, { exact: true }),
	).toHaveCount(0);
	confirmSession();
	const profile = page.getByRole("region", { name: "Profile", exact: true });
	await expect(page.locator("[data-sonner-toast]")).toContainText("Profile updated.");
	await expect(profile.getByRole("status")).toHaveCount(0);
	await expect(profile.getByText("Updated Person", { exact: true })).toBeVisible();
	await page.reload();
	await expect(profile.getByText("Updated Person", { exact: true })).toBeVisible();
	await expect(profile.getByText(user.email, { exact: true })).toBeVisible();
});

test("profile errors use the shared toast and an unconfirmed update never reports success", async ({
	page,
}) => {
	let updates = 0;
	await accountRoutes(page, (route, path) => {
		if (path === "session") return json(route, { user });
		return undefined;
	});
	await page.route(`${accountOrigin}/api/auth/update-user`, (route) => {
		updates += 1;
		return updates === 1
			? json(route, { code: "UNAVAILABLE" }, 503)
			: json(route, { status: true });
	});
	await page.goto("/");
	await page.getByRole("button", { name: "Edit profile" }).click();
	await page.getByLabel("Name", { exact: true }).fill("Updated Person");
	await page.getByRole("button", { name: "Save changes" }).click();
	await expect(page.locator("[data-sonner-toast]")).toContainText(
		"Your profile could not be saved. Try again.",
	);
	await expect(page.getByLabel("Name", { exact: true })).toBeFocused();
	await expect(
		page.getByRole("region", { name: "Profile", exact: true }).getByRole("alert"),
	).toHaveCount(0);
	await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Updated Person");
	await expect(page.getByText("Profile updated.", { exact: true })).toHaveCount(0);
	await page.getByRole("button", { name: "Save changes" }).click();
	await expect(page.locator("[data-sonner-toast]")).toContainText(
		"Your updated profile could not be confirmed. Reload your account and try again.",
	);
	await expect(page.getByText("Profile updated.", { exact: true })).toHaveCount(0);
	await page.getByRole("button", { name: "Cancel", exact: true }).click();
	await expectProfile(page);
});

test("password change validates confirmation and waits for the same-account session", async ({
	page,
}) => {
	let changed = false;
	let confirmationRequested = false;
	let confirmSession!: () => void;
	const confirmation = new Promise<void>((resolve) => {
		confirmSession = resolve;
	});
	await accountRoutes(page, async (route, path) => {
		if (path === "session") {
			if (changed) {
				confirmationRequested = true;
				await confirmation;
			}
			return json(route, { user });
		}
	});
	await page.route(`${accountOrigin}/api/auth/change-password`, (route) => {
		expect(route.request().method()).toBe("POST");
		expect(route.request().postDataJSON()).toEqual({
			currentPassword: "current-password",
			newPassword: "new-password",
			revokeOtherSessions: true,
		});
		changed = true;
		return json(route, { token: null, user });
	});
	await page.goto("/");
	await fillPasswordChange(page);
	await page.getByLabel("Confirm new password", { exact: true }).fill("different-password");
	await expect(page.getByText("Passwords don’t match.", { exact: true })).toBeVisible();
	await expect(page.getByRole("button", { name: "Save password" })).toBeDisabled();
	expect(changed).toBe(false);
	await page.getByLabel("Confirm new password", { exact: true }).fill("new-password");
	await page.getByRole("button", { name: "Save password" }).click();
	await expect.poll(() => confirmationRequested).toBe(true);
	await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
	await expect(
		page.getByText("Password changed. Other sessions have been signed out.", { exact: true }),
	).toHaveCount(0);
	confirmSession();
	await expect(page.locator("[data-sonner-toast]")).toContainText(
		"Password changed. Other sessions have been signed out.",
	);
	await expect(page.getByRole("form", { name: "Change password", exact: true })).toHaveCount(0);
	await expectProfile(page);
	await page.getByRole("button", { name: "Change password", exact: true }).click();
	await expect(page.getByLabel("Current password", { exact: true })).toHaveValue("");
	await expect(page.getByLabel("New password", { exact: true })).toHaveValue("");
	await expect(page.getByLabel("Confirm new password", { exact: true })).toHaveValue("");
	await page.getByRole("button", { name: "Cancel", exact: true }).click();
});

test("password API errors and a changed account session use toasts without success", async ({
	page,
}) => {
	let changes = 0;
	await accountRoutes(page, (route, path) => {
		if (path === "session")
			return json(route, {
				user: changes > 1 ? { ...user, id: "another-account", email: "other@example.test" } : user,
			});
		return undefined;
	});
	await page.route(`${accountOrigin}/api/auth/change-password`, (route) => {
		changes += 1;
		return changes === 1
			? json(route, { code: "INVALID_PASSWORD", message: "Invalid password" }, 400)
			: json(route, { token: null, user });
	});
	await page.goto("/");
	await fillPasswordChange(page);
	await page.getByRole("button", { name: "Save password" }).click();
	await expect(page.locator("[data-sonner-toast]")).toContainText(
		"Your current password was not accepted.",
	);
	await expect(page.getByLabel("Current password", { exact: true })).toBeFocused();
	await expect(
		page.getByText("Password changed. Other sessions have been signed out.", { exact: true }),
	).toHaveCount(0);
	await page.getByRole("button", { name: "Save password" }).click();
	await expect(page.locator("[data-sonner-toast]")).toContainText(
		"Your account session could not be confirmed after changing your password. Sign in again.",
	);
	await expect(
		page.getByText("Password changed. Other sessions have been signed out.", { exact: true }),
	).toHaveCount(0);
	await expect(page.getByRole("form", { name: "Change password", exact: true })).toBeVisible();
});

for (const width of [320, 1280]) {
	test(`passkey cancellation uses a dismissible shared toast at ${width}px`, async ({ page }) => {
		await page.setViewportSize({ width, height: 800 });
		await page.emulateMedia({ reducedMotion: "reduce" });
		await page.addInitScript(() => {
			Object.defineProperty(navigator.credentials, "create", { value: async () => null });
		});
		await accountRoutes(page, (route, path) => {
			if (path === "session") return json(route, { user });
			if (path === "registration-options")
				return json(route, {
					challenge: "AQIDBA",
					rp: { name: "Vegakey", id: "127.0.0.1" },
					user: { id: "cG9ydGFsLXBlcnNvbg", name: user.email, displayName: user.name },
					pubKeyCredParams: [{ type: "public-key", alg: -7 }],
				});
			return json(route, {}, 404);
		});
		await page.goto("/passkeys");
		await expectEmptyPasskeys(page);
		const card = page.getByRole("region", { name: "Your passkeys", exact: true });
		const before = await card.boundingBox();
		await page.getByRole("button", { name: "Add passkey", exact: true }).click();
		const toast = page.locator('[data-sonner-toast][data-type="error"]');
		await expect(toast).toContainText(
			"Passkey creation was cancelled. Try again when you are ready.",
		);
		await expect(page.getByRole("region", { name: /Notifications/ })).toBeAttached();
		await expect(card.getByRole("alert")).toHaveCount(0);
		await expect(page.getByRole("button", { name: "Refresh passkeys" })).toHaveCount(0);
		await expect(page.getByRole("button", { name: "Add passkey", exact: true })).toBeEnabled();
		expect((await card.boundingBox())!.height).toBe(before!.height);
		await page.getByRole("button", { name: "Add passkey", exact: true }).click();
		await expect(toast).toHaveCount(1);
		await expectNoHorizontalOverflow(page);
		await expect(toast).toBeInViewport();
		await toast.getByRole("button", { name: "Close notification" }).click();
		await expect(toast).toHaveCount(0);
	});
}

for (const width of [375, 560, 768, 1_280]) {
	test(`portal fits ${width}px and signed-in navigation remains reachable`, async ({ page }) => {
		let signedIn = false;
		await page.setViewportSize({ width, height: 800 });
		await accountRoutes(page, (route, path) => {
			if (path === "session") return json(route, { user: signedIn ? user : null });
			return undefined;
		});
		await page.goto("/");
		await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
		await expect(page.locator("[data-vegakey-account-surface]")).toHaveCount(0);
		await page.getByRole("button", { name: "Sign in", exact: true }).click();
		const dialog = page.getByRole("dialog", { name: "Sign in to Vegakey Account", exact: true });
		await expect(dialog.getByRole("button", { name: "Continue with passkey" })).toBeEnabled();
		await expect(
			dialog.getByText("Passkey sign-in isn’t available yet. Continue with email."),
		).toHaveCount(0);
		const surface = dialog.locator("[data-vegakey-account-surface]");
		await expect(surface).toBeVisible();
		await expect(surface.locator("[data-vegakey-world-mark]")).toBeVisible();
		await expect(surface.locator("[data-vegakey-account-legal]")).toBeVisible();
		await expect(surface).toHaveCSS("height", "672px");
		const expectedSurfaceWidth = width <= 560 ? width : 416;
		await expect.poll(async () => (await surface.boundingBox())!.width).toBe(expectedSurfaceWidth);
		await expectNoHorizontalOverflow(page);
		signedIn = true;
		await page.reload();
		await expectProfile(page);
		await expectNoHorizontalOverflow(page);
		const nav = page.getByRole("navigation", { name: "Account", exact: true });
		const passkeys = nav.getByRole("link", { name: "Wallets", exact: true });
		await expect(passkeys).toBeInViewport();
		await passkeys.click();
		await expectEmptyPasskeys(page);
		await expectNoHorizontalOverflow(page);
		const account = nav.getByRole("link", { name: "Account", exact: true });
		await expect(account).toBeInViewport();
		await account.focus();
		await page.keyboard.press("Enter");
		await expectProfile(page);
	});
}

async function enterPassword(page: Page) {
	const surface = page.locator("[data-vegakey-account-surface]");
	await surface.getByLabel("Email address", { exact: true }).fill(" Person@Example.Test ");
	await surface.getByRole("button", { name: "Continue with email" }).click();
	await expect(surface.getByRole("heading", { name: "Enter your password" })).toBeVisible();
	await surface.getByLabel("Password", { exact: true }).fill("correct-password");
}

async function openSignInDialog(page: Page) {
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	const namedDialog = page.getByRole("dialog", { name: "Sign in to Vegakey Account", exact: true });
	await expect(namedDialog.locator("[data-vegakey-account-surface]")).toBeVisible();
	return page.getByRole("dialog").locator("[data-vegakey-account-surface]");
}

async function fillPasswordChange(page: Page) {
	await page.getByRole("button", { name: "Change password", exact: true }).click();
	await page.getByLabel("Current password", { exact: true }).fill("current-password");
	await page.getByLabel("New password", { exact: true }).fill("new-password");
	await page.getByLabel("Confirm new password", { exact: true }).fill("new-password");
}

async function expectProfile(page: Page) {
	await expect(page.getByRole("heading", { name: "Your account", exact: true })).toBeVisible();
	const profile = page.getByRole("region", { name: "Profile", exact: true });
	await expect(profile.getByText(user.name, { exact: true })).toBeVisible();
	await expect(profile.getByText(user.email, { exact: true })).toBeVisible();
}

async function expectEmptyPasskeys(page: Page) {
	await expect(page.getByRole("heading", { name: "Wallets", exact: true })).toBeVisible();
	await expect(page.getByRole("heading", { name: "No passkeys yet" })).toBeVisible();
	await expect(page.getByRole("button", { name: "Add passkey" })).toBeEnabled();
}

async function expectNoHorizontalOverflow(page: Page) {
	const widths = await page.evaluate(() => ({
		viewport: document.documentElement.clientWidth,
		document: document.documentElement.scrollWidth,
		body: document.body.scrollWidth,
	}));
	expect(widths.document).toBeLessThanOrEqual(widths.viewport);
	expect(widths.body).toBeLessThanOrEqual(widths.viewport);
}

async function accountRoutes(
	page: Page,
	handler: (route: Route, path: string) => Promise<unknown> | undefined,
) {
	// These fixtures exercise explicit email and passkey actions rather than Immediate UI.
	await page.addInitScript(() => {
		PublicKeyCredential.getClientCapabilities = async () => ({ immediateGet: false });
	});
	await page.route(`${accountOrigin}/api/v1/account/**`, async (route) => {
		const path = new URL(route.request().url()).pathname.split("/").at(-1) ?? "";
		if (path === "passkeys" && route.request().method() === "GET") {
			await json(route, []);
			return;
		}
		const response = handler(route, path);
		if (response) await response;
		else if (path === "wallet" && route.request().method() === "GET")
			await json(route, { status: "unbound", wallet: null });
		else {
			expect.soft(path, "Unexpected account API request").toBe("a mocked route");
			await json(route, { error: { code: "unexpected_request" } }, 500);
		}
	});
}

async function json(route: Route, body: unknown, status = 200) {
	await route.fulfill({
		body: JSON.stringify(
			body && typeof body === "object" && "user" in body
				? { expiresAt: body.user === null ? null : Date.UTC(2099, 0, 1), ...body }
				: body,
		),
		contentType: "application/json",
		status,
	});
}
