import { expect, test, type Page } from "@playwright/test";

const networks = {
	devnet: { label: "Devnet", rpcUrl: "/__vegakey/devnet/rpc" },
	localnet: { label: "Localnet", rpcUrl: "/__vegakey/localnet/rpc" },
} as const;
type Network = keyof typeof networks;

test.beforeEach(async ({ context }) => {
	await context.route("**/api/v1/account/**", (route) =>
		route.fulfill({ json: { expiresAt: null, user: null } }),
	);
	await context.route("**/__vegakey/devnet/rpc", (route) =>
		route.fulfill({ json: { jsonrpc: "2.0", id: 1, result: { context: { slot: 1 }, value: 0 } } }),
	);
	await context.route("**/__vegakey/localnet/config", (route) =>
		route.fulfill({ status: 503, json: { error: "Local validator unavailable in browser tests" } }),
	);
	await context.route("**/__vegakey/localnet/rpc", (route) =>
		route.fulfill({ status: 503, json: { error: "Local validator unavailable in browser tests" } }),
	);
});

async function networkSelector(page: Page) {
	await expect(page.locator("header.portal-header")).toBeVisible();
	const menu = page.getByRole("button", { name: "Open playground menu", exact: true });
	if (await menu.isVisible()) await menu.click();
	return page.getByRole(page.viewportSize()!.width <= 720 ? "group" : "combobox", {
		name: "Playground network",
		exact: true,
	});
}

async function expectNetwork(page: Page, network: Network) {
	const selector = await networkSelector(page);
	if (page.viewportSize()!.width <= 720) {
		for (const option of ["devnet", "localnet"] as const)
			await expect(
				selector.getByRole("button", { name: networks[option].label, exact: true }),
			).toHaveAttribute("aria-pressed", String(option === network));
	} else await expect(selector).toHaveText(networks[network].label);
	await expect
		.poll(() =>
			page.evaluate(async (modulePath) => {
				const { playgroundNetwork, playgroundRpcUrl } = await import(modulePath);
				return { network: playgroundNetwork, rpcUrl: playgroundRpcUrl };
			}, "/src/localnet-config.ts"),
		)
		.toEqual({ network, rpcUrl: networks[network].rpcUrl });
}

async function selectNetwork(page: Page, network: Network) {
	const selector = await networkSelector(page);
	const mobile = page.viewportSize()!.width <= 720;
	if (!mobile) await selector.click();
	await Promise.all([
		page.waitForEvent("domcontentloaded"),
		(mobile ? selector : page)
			.getByRole(mobile ? "button" : "option", {
				name: networks[network].label,
				exact: true,
			})
			.click(),
	]);
	await expectNetwork(page, network);
}

test("exposes localnet configuration on the devnet-started server", async ({ request }) => {
	// POST proves the middleware is installed without contacting a local validator.
	// APIRequestContext bypasses the browser mocks used by the switching tests.
	const response = await request.post("/__vegakey/localnet/config");
	expect(response.status()).toBe(405);
	expect(await response.json()).toEqual({ error: "Use GET to read the local configuration." });
});

for (const width of [1280, 320]) {
	test(`switches both ways with a full navigation and preserves the URL and network on reload at ${width}px`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 900 });
		await page.goto(
			"/network-preview?surface=inline&appearance=light&example=keep-me#account-preview",
		);
		await expectNetwork(page, "devnet");
		for (const network of ["localnet", "devnet"] as const) {
			await page.evaluate(() =>
				document.documentElement.setAttribute("data-before-switch", "true"),
			);
			await selectNetwork(page, network);
			await expect(page.locator("html")).not.toHaveAttribute("data-before-switch");
			await expect(page).toHaveURL((url) => {
				return (
					url.pathname === "/network-preview" &&
					url.searchParams.get("network") === network &&
					url.searchParams.get("surface") === "inline" &&
					url.searchParams.get("appearance") === "light" &&
					url.searchParams.get("example") === "keep-me" &&
					url.hash === "#account-preview"
				);
			});
			await page.reload();
			await expectNetwork(page, network);
			await expect(page).toHaveURL((url) => url.searchParams.get("network") === network);
		}
	});
}

for (const width of [1280, 1200, 1199, 858, 721, 720, 600, 320]) {
	test(`balances the header controls at ${width}px`, async ({ page }) => {
		await page.setViewportSize({ width, height: 900 });
		await page.goto("/?network=devnet");
		const header = page.locator("header.portal-header");
		const headerSelector = header.getByRole("combobox", {
			name: "Playground network",
			exact: true,
		});
		if (width > 720) await expect(headerSelector).toBeVisible();
		else await expect(headerSelector).toBeHidden();
		const [brand, actions] = await Promise.all([
			header.getByRole("link", { name: "Vega playground home", exact: true }).boundingBox(),
			header.locator(".portal-header-actions").boundingBox(),
		]);
		expect(brand!.x + brand!.width).toBeLessThanOrEqual(actions!.x);
		const account = header.getByRole("link", { name: "Go to account", exact: true });
		await expect(account).toBeInViewport({ ratio: 1 });
		const link = (await account.boundingBox())!;
		expect(link.x).toBeGreaterThan(brand!.x + brand!.width);
		if (width >= 1200) {
			expect(Math.abs(link.x + link.width / 2 - width / 2)).toBeLessThan(1);
		} else {
			expect(link.x).toBeGreaterThanOrEqual(width / 2);
		}
		const selector = await networkSelector(page);
		const selectorBounds = (await selector.boundingBox())!;
		expect(selectorBounds.height).toBe(width > 720 ? 28 : 40);
		if (width > 720) {
			expect(selectorBounds.width).toBe(104);
			const surfaceBounds = await selector
				.locator(":scope > [data-vegakey-control-surface]")
				.boundingBox();
			expect(surfaceBounds).toEqual(selectorBounds);
			expect(selectorBounds.x).toBeGreaterThan(brand!.x + brand!.width);
			if (width >= 1200) {
				expect(selectorBounds.x).toBeGreaterThan(link.x + link.width);
				expect(selectorBounds.x + selectorBounds.width).toBe(width - 24);
			} else {
				expect(selectorBounds.x + selectorBounds.width).toBeLessThan(link.x);
			}
			const product = (await header.locator(".portal-product-name").boundingBox())!;
			expect(
				Math.abs(product.y + product.height / 2 - selectorBounds.y - selectorBounds.height / 2),
			).toBeLessThan(1);
		}
		if (width <= 720) {
			await expect(
				page.locator("#configuration-panel").getByRole("group", {
					name: "Playground network",
					exact: true,
				}),
			).toBeVisible();
			const innerHeading = await page
				.locator("#configuration-panel > header")
				.evaluate((element) => {
					const style = getComputedStyle(element);
					const bounds = element.getBoundingClientRect();
					return {
						x: bounds.x + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
						width:
							element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
					};
				});
			expect(Math.abs(selectorBounds.x - innerHeading.x)).toBeLessThan(1);
			expect(Math.abs(selectorBounds.width - innerHeading.width)).toBeLessThan(1);
			const options = selector.getByRole("button");
			await expect(options).toHaveCount(2);
			const [devnet, localnet] = await Promise.all([
				options.nth(0).boundingBox(),
				options.nth(1).boundingBox(),
			]);
			expect(Math.abs(devnet!.width - localnet!.width)).toBeLessThan(1);
			for (const name of ["Devnet", "Localnet"])
				await expect(selector.getByRole("button", { name, exact: true })).toBeInViewport({
					ratio: 1,
				});
			await expect(page.locator("[data-vegakey-select-popup]")).toHaveCount(0);
			return;
		}
		await selector.click();
		const popup = page.locator("[data-vegakey-select-popup]");
		await expect(popup).toBeInViewport({ ratio: 1 });
		await expect
			.poll(async () => {
				const [triggerBox, popupBox] = await Promise.all([
					selector.boundingBox(),
					popup.boundingBox(),
				]);
				return Math.abs(triggerBox!.width - popupBox!.width);
			})
			.toBeLessThan(1);
		for (const name of ["Devnet", "Localnet"]) {
			await expect(page.getByRole("option", { name, exact: true })).toBeInViewport({ ratio: 1 });
		}
	});
}

test("fits the header at 320px and supports keyboard network selection in the sidebar", async ({
	page,
}) => {
	await page.setViewportSize({ width: 320, height: 568 });
	await page.goto("/?network=devnet");
	const header = page.locator("header.portal-header");
	const menuButton = page.getByRole("button", { name: "Open playground menu", exact: true });
	await expect(menuButton).toBeInViewport({ ratio: 1 });
	expect(
		await header.evaluate((element) => {
			const bounds = element.getBoundingClientRect();
			return (
				bounds.left >= 0 && bounds.right <= innerWidth && element.scrollWidth <= element.clientWidth
			);
		}),
	).toBe(true);
	await expectNetwork(page, "devnet");
	for (const [key, network] of [
		["ArrowRight", "localnet"],
		["ArrowLeft", "devnet"],
		["End", "localnet"],
		["Home", "devnet"],
	] as const) {
		const selector = await networkSelector(page);
		await expect(selector).toBeInViewport({ ratio: 1 });
		await selector.getByRole("button", { pressed: true }).focus();
		await page.evaluate(() => document.documentElement.setAttribute("data-before-switch", "true"));
		await Promise.all([page.waitForEvent("domcontentloaded"), page.keyboard.press(key)]);
		await expect(page.locator("html")).not.toHaveAttribute("data-before-switch");
		await expectNetwork(page, network);
		await expect(page).toHaveURL((url) => url.searchParams.get("network") === network);
		await expect(page.locator("[data-vegakey-select-popup]")).toHaveCount(0);
	}
});

test("remembers the selection when reopening the playground and keeps Devnet off Localnet", async ({
	page,
}) => {
	await page.goto("/?network=localnet");
	await expectNetwork(page, "localnet");
	await selectNetwork(page, "devnet");
	const localRequests: string[] = [];
	page.on("request", (request) => {
		if (new URL(request.url()).pathname.startsWith("/__vegakey/localnet/"))
			localRequests.push(request.url());
	});
	await page.goto("/");
	await expectNetwork(page, "devnet");
	await page.waitForLoadState("networkidle");
	expect(localRequests).toEqual([]);
	await selectNetwork(page, "localnet");
	await page.goto("/");
	await expectNetwork(page, "localnet");
});

test("passes the selected network to launcher popups and closes the old popup on switch", async ({
	page,
}) => {
	await page.goto("/?surface=popup&network=devnet");
	await expectNetwork(page, "devnet");
	const launcher = page.locator("[data-vegakey-account-launcher]");
	const opened = page.waitForEvent("popup");
	await launcher.click();
	const devnetPopup = await opened;
	await expect(devnetPopup).toHaveURL(
		(url) => url.pathname === "/popup" && url.searchParams.get("network") === "devnet",
	);
	await expect(
		devnetPopup.getByRole("button", { name: "Continue with passkey", exact: true }),
	).toBeVisible();
	await selectNetwork(page, "localnet");
	await expect.poll(() => devnetPopup.isClosed()).toBe(true);
	const reopened = page.waitForEvent("popup");
	await launcher.click();
	const localnetPopup = await reopened;
	await expect(localnetPopup).toHaveURL(
		(url) => url.pathname === "/popup" && url.searchParams.get("network") === "localnet",
	);
	await expect(
		localnetPopup.getByRole("button", { name: "Continue with passkey", exact: true }),
	).toBeVisible();
	await localnetPopup.close();
});

for (const enrollment of ["new passkey", "existing passkey"] as const) {
	test(`routes Devnet email setup through the selected network with ${enrollment}`, async ({
		page,
		context,
	}, testInfo) => {
		const user = { id: "network-email-account", email: "person@example.test", name: "Person" };
		const wallet = {
			accountId: user.id,
			passkeyId: "network-root",
			credentialId: "network-credential",
			programAddress: "program",
			walletAddress: "wallet",
			address: "vault",
			genesisHash: "devnet-genesis",
			network: "devnet",
			rpId: "127.0.0.1",
			origins: [String(testInfo.project.use.baseURL)],
		};
		let signedIn = false;
		let registered = enrollment === "existing passkey";
		let connected = false;
		let finalized = false;
		let pendingReads = 0;
		let unavailableReads = 0;
		let connectionStarted = false;
		let releaseConnection!: () => void;
		const connection = new Promise<void>((resolve) => {
			releaseConnection = resolve;
		});
		let creations = 0;
		const assertions: unknown[] = [];
		const walletRequests: { path: string; network: string | null; method: string }[] = [];
		const unexpected: string[] = [];
		await context.exposeFunction("recordNetworkCredential", (kind: string, options?: unknown) => {
			if (kind === "create") creations += 1;
			else assertions.push(options);
		});
		await context.addInitScript(() => {
			const record = (
				window as unknown as {
					recordNetworkCredential(kind: string, options?: unknown): Promise<void>;
				}
			).recordNetworkCredential;
			class Credential {
				static async getClientCapabilities() {
					return { immediateGet: false };
				}
				static parseCreationOptionsFromJSON(value: unknown) {
					return value;
				}
				static parseRequestOptionsFromJSON(value: unknown) {
					return value;
				}
				toJSON() {
					return {
						id: "network-credential",
						type: "public-key",
						response: {
							attestationObject: "test",
							authenticatorData: "test",
							clientDataJSON: "test",
							signature: "test",
						},
					};
				}
			}
			Object.defineProperty(window, "PublicKeyCredential", {
				configurable: true,
				value: Credential,
			});
			Object.defineProperty(navigator, "credentials", {
				configurable: true,
				value: {
					create: async () => {
						await record("create");
						return new Credential();
					},
					get: async (options: unknown) => {
						await record("get", options);
						return new Credential();
					},
				},
			});
		});
		await context.route("**/api/v1/account/**", async (route) => {
			const request = route.request();
			const url = new URL(request.url());
			const path = url.pathname.replace("/api/v1/account/", "");
			const json = (value: unknown) => route.fulfill({ json: value });
			if (path === "wallet" || path.startsWith("wallet/")) {
				walletRequests.push({
					path,
					network: url.searchParams.get("network"),
					method: request.method(),
				});
				expect(url.searchParams.getAll("network")).toEqual(["devnet"]);
				expect(url.searchParams.has("rpcUrl")).toBe(false);
				if (request.method() === "GET")
					expect(url.searchParams.get("expectedAccountId")).toBe(user.id);
				else expect(request.postDataJSON()).toMatchObject({ expectedAccountId: user.id });
				if (path === "wallet") {
					if (!connected) return json({ status: "unbound" });
					if (!finalized) pendingReads += 1;
					if (pendingReads <= 4) {
						unavailableReads += 1;
						return route.fulfill({
							status: 503,
							json: {
								error: {
									code: "wallet_rpc_unavailable",
									message: "The account wallet is unavailable. Try again.",
								},
							},
						});
					}
					return json({ status: finalized ? "ready" : "pending", wallet });
				}
				if (path === "wallet/connect-options") {
					expect(registered).toBe(true);
					expect(request.postDataJSON()).toEqual({
						expectedAccountId: user.id,
						passkeyId: wallet.passkeyId,
					});
					return json({
						operationId: "network-approval",
						publicKey: {
							challenge: "network-approval",
							rpId: wallet.rpId,
							allowCredentials: [{ id: wallet.credentialId, type: "public-key" }],
						},
					});
				}
				if (path === "wallet/connect") {
					expect(request.postDataJSON()).toMatchObject({
						operationId: "network-approval",
						response: { id: wallet.credentialId },
					});
					connectionStarted = true;
					await connection;
					connected = true;
					return json({ status: "pending", wallet });
				}
				if (path === "wallet/balance")
					return json({ address: wallet.address, network: wallet.network, lamports: "2000000000" });
			} else {
				expect(url.searchParams.has("network")).toBe(false);
				if (path === "session")
					return json({
						user: signedIn ? user : null,
						expiresAt: signedIn ? Date.UTC(2099, 0, 1) : null,
					});
				if (path === "start") return json({ next: "verification" });
				if (path === "verify") {
					signedIn = true;
					return json({ status: true });
				}
				if (path === "passkeys")
					return json(
						registered
							? [
									{
										id: wallet.passkeyId,
										credentialId: wallet.credentialId,
										algorithm: "es256",
										isMain: true,
									},
								]
							: [],
					);
				if (path === "passkey/registration-options")
					return json({
						challenge: "registration",
						expiresAt: Date.UTC(2099, 0, 1),
						user: { id: btoa(user.id) },
					});
				if (path === "passkey/registration-verify") {
					registered = true;
					return json({ verified: true });
				}
			}
			unexpected.push(path);
			return route.fulfill({ status: 500, json: { error: { message: `Unexpected: ${path}` } } });
		});
		// Exercise the actual header selection and document reload, without replacing config modules.
		await page.goto("/?surface=inline&emailEnabled=true&network=localnet");
		await expectNetwork(page, "localnet");
		await selectNetwork(page, "devnet");
		const launcher = page.locator("[data-vegakey-account-launcher]");
		await launcher.click();
		const surface = page.locator("[data-vegakey-account-surface]");
		await surface.getByRole("textbox", { name: "Email address" }).fill(user.email);
		await surface.getByRole("button", { name: "Continue with email", exact: true }).click();
		await surface.getByLabel("Digit 1", { exact: true }).focus();
		await page.keyboard.type("123456");
		await expect.poll(() => connectionStarted).toBe(true);
		await expect(surface).toHaveAttribute("data-vegakey-completion-phase", "loading");
		await expect(surface.locator("[data-vegakey-account-completion=loading]")).toContainText(
			"Setting up your wallet…",
		);
		expect(creations).toBe(enrollment === "new passkey" ? 1 : 0);
		expect(assertions).toHaveLength(1);
		await expect(launcher).not.toHaveText("Sign out");
		await expect(
			surface.getByRole("button", { name: "Finish wallet setup", exact: true }),
		).toHaveCount(0);
		await expect(surface.getByText("Finish wallet setup", { exact: true })).toHaveCount(0);
		releaseConnection();
		await expect.poll(() => pendingReads, { timeout: 15_000 }).toBeGreaterThanOrEqual(6);
		expect(unavailableReads).toBe(4);
		await expect(surface).toHaveAttribute("data-vegakey-completion-phase", "loading");
		await expect(surface.locator("[data-vegakey-account-completion=loading]")).toContainText(
			"Setting up your wallet…",
		);
		await expect(launcher).not.toHaveText("Sign out");
		await expect(
			surface.getByRole("button", { name: "Finish wallet setup", exact: true }),
		).toHaveCount(0);
		expect(assertions).toHaveLength(1);
		finalized = true;
		await expect(launcher).toHaveText("Sign out");
		await expect(surface).toHaveCount(0);
		const display = await page.evaluate(async (modulePath) => {
			const { playgroundEmailAuth } = await import(modulePath);
			const current = await playgroundEmailAuth.loadWalletDisplay({
				expectedNetwork: "devnet",
				signal: new AbortController().signal,
			});
			return {
				network: current?.binding.network,
				balance: String(await current?.wallet.getBalance()),
			};
		}, "/src/account-email-auth.ts");
		expect(display).toEqual({ network: "devnet", balance: "2000000000" });
		expect(walletRequests).toContainEqual({ path: "wallet", network: "devnet", method: "GET" });
		expect(walletRequests).toContainEqual({
			path: "wallet/balance",
			network: "devnet",
			method: "GET",
		});
		for (const path of ["wallet/connect-options", "wallet/connect"])
			expect(walletRequests.filter((request) => request.path === path)).toEqual([
				{ path, network: "devnet", method: "POST" },
			]);
		expect(creations).toBe(enrollment === "new passkey" ? 1 : 0);
		expect(assertions).toHaveLength(1);
		expect(unexpected).toEqual([]);
	});
}
