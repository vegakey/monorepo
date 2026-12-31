import { expect, test } from "@playwright/test";

const restoredUser = {
	id: "restored-account",
	name: "Restored Person",
	email: "restored@example.test",
};

for (const viewport of [
	{ width: 1280, height: 800 },
	{ width: 375, height: 800 },
]) {
	for (const [path, heading] of [
		["/", "Your account"],
		["/wallets", "Wallets"],
		["/passkeys", "Wallets"],
		["/grants", "Grants"],
	] as const) {
		for (const restoresAccount of [false, true]) {
			test(`cookie restore ${restoresAccount ? "confirms account" : "returns null"} on ${path} at ${viewport.width}px, including refresh`, async ({
				page,
			}) => {
				await page.setViewportSize(viewport);
				// A retained cookie is only a hint. Its presence cannot mount account content.
				await page.context().addCookies([
					{
						name: "better-auth.session_token",
						value: "unconfirmed-cookie",
						url: test.info().project.use.baseURL!,
						httpOnly: true,
					},
				]);
				await page.addInitScript(() => {
					const protectedContent =
						'[aria-label="Account navigation"], main h1, main h2, main [aria-busy="true"]:not(button), main [role="status"]';
					const state = { confirmed: false, prematureContent: false };
					Object.assign(window, { sessionRestoreProbe: state });
					new MutationObserver((records) => {
						if (state.confirmed) return;
						for (const record of records) {
							for (const node of record.addedNodes) {
								if (
									node instanceof Element &&
									(node.matches(protectedContent) || node.querySelector(protectedContent))
								)
									state.prematureContent = true;
							}
						}
					}).observe(document, { childList: true, subtree: true });
				});

				let releaseSession!: () => void;
				let sessionGate: Promise<void>;
				const holdSession = () => {
					sessionGate = new Promise<void>((resolve) => {
						releaseSession = resolve;
					});
				};
				let sessionReads = 0;
				const managementRequestStartTimes: number[] = [];
				await page.route("**/api/v1/account/**", async (route) => {
					const endpoint = new URL(route.request().url()).pathname.split("/").at(-1);
					if (endpoint === "session") {
						sessionReads += 1;
						await sessionGate;
						return route.fulfill({
							json: {
								expiresAt: restoresAccount ? Date.UTC(2099, 0, 1) : null,
								user: restoresAccount ? restoredUser : null,
							},
						});
					}
					managementRequestStartTimes.push(route.request().timing().startTime);
					if (endpoint === "passkeys") return route.fulfill({ json: [] });
					if (endpoint === "wallet") return route.fulfill({ json: { status: "unbound" } });
					if (endpoint === "grants")
						return route.fulfill({
							json: { accountId: restoredUser.id, checkedAt: Date.now(), state: "unbound" },
						});
					throw new Error(`Unexpected account request: ${endpoint}`);
				});

				for (const visit of ["initial", "refresh"]) {
					holdSession();
					const previousSessionReads = sessionReads;
					if (visit === "initial") await page.goto(path);
					else await page.reload();
					// A request from the confirmed previous document can reach the route during reload.
					const documentStartedAt = await page.evaluate(() => performance.timeOrigin);
					const managementReads = () =>
						managementRequestStartTimes.filter((startedAt) => startedAt >= documentStartedAt);
					await expect.poll(() => sessionReads).toBeGreaterThan(previousSessionReads);
					const launcher = page.getByRole("button", { name: "Sign in", exact: true });
					await expect(launcher).toBeVisible();
					await expect(launcher).toBeDisabled();
					await expect(launcher).toHaveAttribute("data-vegakey-launcher-material", "glass");
					await expect(launcher.locator("[data-vegakey-liquid-glass]")).toHaveCount(1);
					await expect(page.getByLabel("Account navigation", { exact: true })).toHaveCount(0);
					await expect(
						page.locator("main h1, main h2, main [role=status], main [aria-busy=true]:not(button)"),
					).toHaveCount(0);
					await expect(page.getByText(restoredUser.name, { exact: true })).toHaveCount(0);
					await expect(page.getByRole("dialog")).toHaveCount(0);
					expect(managementReads()).toHaveLength(0);
					// Font swaps can change geometry independently of session restoration.
					await page.evaluate(() => document.fonts.ready.then(() => undefined));
					// Let the pending view paint before checking both geometry and the flash probe.
					await page.evaluate(
						() =>
							new Promise<void>((resolve) => {
								requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
							}),
					);
					const before = await launcher.boundingBox();
					const probe = await page.evaluate(() => {
						const state = (
							window as unknown as {
								sessionRestoreProbe: { confirmed: boolean; prematureContent: boolean };
							}
						).sessionRestoreProbe;
						state.confirmed = true;
						return state.prematureContent;
					});
					expect(probe).toBe(false);
					releaseSession();

					if (restoresAccount) {
						await expect(
							page.getByRole("heading", { name: heading, exact: true, level: 1 }),
						).toBeVisible();
						await expect(page.getByLabel("Account navigation", { exact: true })).toHaveCount(1);
						await expect(launcher).toHaveCount(0);
					} else {
						await expect(launcher).toBeEnabled();
						expect(await launcher.boundingBox()).toEqual(before);
						await expect(page.getByLabel("Account navigation", { exact: true })).toHaveCount(0);
						expect(managementReads()).toHaveLength(0);
						await launcher.click();
						await expect(
							page.getByRole("dialog", { name: "Sign in to Vegakey Account", exact: true }),
						).toBeVisible();
						await page.keyboard.press("Escape");
						await expect(page.getByRole("dialog")).toHaveCount(0);
					}
					expect(
						await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
					).toBe(true);
				}
			});
		}
	}
}
