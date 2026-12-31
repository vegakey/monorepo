import { expect, test } from "@playwright/test";

for (const { presentation, activityUnavailable } of [
	{ presentation: "inline", activityUnavailable: false },
	{ presentation: "popup", activityUnavailable: false },
	{ presentation: "inline", activityUnavailable: true },
] as const) {
	test(`zero balance account navigation: ${presentation}, activity unavailable=${activityUnavailable}`, async ({
		page,
		context,
		baseURL,
	}, info) => {
		const errors: string[] = [];
		const requests: string[] = [];
		const unexpected: string[] = [];
		const user = { id: "navigation-account", email: "navigation@example.test", name: "Navigation" };
		const address = "66kkZM11111111111111111111111111111111111111";
		context.on("page", (opened) => {
			opened.on("pageerror", (error) => errors.push(error.message));
			opened.on("console", (message) => {
				if (message.type() === "error") errors.push(message.text());
			});
		});
		page.on("pageerror", (error) => errors.push(error.message));
		page.on("console", (message) => {
			if (message.type() === "error") errors.push(message.text());
		});
		await context.route(
			(url) => /^https?:$/.test(url.protocol) && url.origin !== new URL(baseURL!).origin,
			(route) => {
				unexpected.push(new URL(route.request().url()).pathname);
				return route.abort();
			},
		);
		await context.route(
			/(?:api\.(?:devnet|testnet)\.solana\.com|__vegakey\/devnet\/rpc)/,
			(route) => {
				const request = route.request().postDataJSON();
				expect(["getBalance", "getGenesisHash"]).toContain(request.method);
				return route.fulfill({
					json: {
						jsonrpc: "2.0",
						id: request.id,
						result:
							request.method === "getGenesisHash"
								? "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"
								: { context: { slot: 1 }, value: 0 },
					},
				});
			},
		);
		await context.route("**/api/v1/account/**", (route) => {
			const request = route.request();
			const path = new URL(request.url()).pathname.replace("/api/v1/account/", "");
			requests.push(`${request.method()} ${path}`);
			if (path === "session")
				return route.fulfill({
					json: {
						expiresAt: Date.UTC(2099, 0, 1),
						user,
					},
				});
			if (path === "wallet")
				return route.fulfill({
					json: {
						status: "ready",
						wallet: {
							accountId: user.id,
							passkeyId: "root",
							credentialId: "credential",
							programAddress: "program",
							walletAddress: "state",
							address,
							genesisHash: "genesis",
							network: "devnet",
							rpId: "localhost",
							origins: ["http://localhost"],
						},
					},
				});
			if (path === "wallet/balance")
				return route.fulfill({ json: { address, network: "devnet", lamports: "0" } });
			if (path === "wallet/send" && request.method() === "GET")
				return route.fulfill(
					activityUnavailable
						? {
								status: 503,
								json: { error: { message: "Account activity temporarily unavailable." } },
							}
						: { json: { status: "none" } },
				);
			unexpected.push(`${request.method()} ${path}`);
			return route.fulfill({
				status: 500,
				json: { error: { message: "Unexpected mocked request" } },
			});
		});
		await page.goto(`/?surface=${presentation}&network=devnet&appearance=light`);
		const opened = presentation === "popup" ? page.waitForEvent("popup") : null;
		await page
			.getByRole("complementary", { name: "Account configuration" })
			.getByRole("button", { name: "Manage account", exact: true })
			.click();
		const account = opened ? await opened : page;
		const surface = account.locator("[data-vegakey-account-surface]");
		await expect(surface.getByRole("heading", { name: "Your account", exact: true })).toBeVisible();
		await expect(surface.getByLabel("0 SOL", { exact: true })).toBeVisible();
		await expect(surface.getByText("Not verified", { exact: true })).toBeVisible();
		const originalSurface = await surface.elementHandle();
		for (let attempt = 0; attempt < 2; attempt++) {
			if (activityUnavailable) {
				await expect(surface.getByRole("alert")).toHaveText(
					"Account activity temporarily unavailable.",
				);
				await expect(surface.getByRole("button", { name: "Deposit", exact: true })).toBeEnabled();
			}
			await expect(surface.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
			await surface.getByRole("button", { name: "Send", exact: true }).click();
			await expect(surface.getByRole("heading", { name: "Send funds", exact: true })).toBeVisible();
			await expect(surface.getByLabel("Recipient address")).toBeVisible();
			if (activityUnavailable) {
				await expect(surface.getByRole("status")).toHaveText(
					"Sending is temporarily unavailable. Return to your account to check recent activity.",
				);
				await surface.getByLabel("Recipient address").fill("1".repeat(32));
				await surface.getByLabel("Amount in SOL", { exact: true }).fill("0.1");
				await expect(surface.getByLabel("Recipient address")).toHaveValue("1".repeat(32));
				await expect(surface.getByLabel("Amount in SOL", { exact: true })).toHaveValue("0.1");
				await expect(surface.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
			}
			await expect(surface.getByRole("button", { name: "Cancel", exact: true })).toBeEnabled();
			await surface.getByRole("button", { name: "Cancel", exact: true }).click();
			await expect(
				surface.getByRole("heading", { name: "Your account", exact: true }),
			).toBeVisible();
			await surface.getByRole("button", { name: "Deposit", exact: true }).click();
			await expect(surface.getByRole("heading", { name: "Deposit", exact: true })).toBeVisible();
			await surface.getByRole("button", { name: /^Solana/ }).click();
			await expect(
				surface.getByRole("heading", { name: "Receive funds", exact: true }),
			).toBeVisible();
			await surface.getByRole("button", { name: "Back to deposit" }).click();
			await expect(surface.getByRole("heading", { name: "Deposit", exact: true })).toBeVisible();
			await surface.getByRole("button", { name: "Skip for now" }).click();
			await expect(
				surface.getByRole("heading", { name: "Your account", exact: true }),
			).toBeVisible();
		}
		expect(await originalSurface!.evaluate((element) => element.isConnected)).toBe(true);
		expect(
			errors.filter(
				(error) => !activityUnavailable || !error.includes("503 (Service Unavailable)"),
			),
		).toEqual([]);
		expect(unexpected).toEqual([]);
		expect(requests).toContain("GET wallet/send");
		expect(requests.every((request) => request.startsWith("GET "))).toBe(true);
		await info.attach("mocked-account-requests", {
			body: JSON.stringify(requests),
			contentType: "application/json",
		});
		await surface.screenshot({ path: info.outputPath("overview.png") });
	});
}
