import { expect, test } from "@playwright/test";

test("uses the configured cluster even when the URL requests another network", async ({
	page,
}, info) => {
	// URL network selection remains separate from the confirmed account session.
	await page.route("**/api/v1/account/session", (route) =>
		route.fulfill({
			json: {
				expiresAt: Date.UTC(2099, 0, 1),
				user: { id: "environment-account", name: "Environment account", email: null },
			},
		}),
	);
	await page.route(/\/api\/v1\/account\/wallet(?:\?.*)?$/, (route) =>
		route.fulfill({ json: { status: "unbound" } }),
	);
	const errors: string[] = [];
	const rpcRequests: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	page.on("request", (request) => {
		if (/api\.[\w-]+\.solana\.com/.test(request.url())) rpcRequests.push(request.url());
	});
	if (info.project.name === "testnet") {
		await page.route("https://api.testnet.solana.com/", async (route) => {
			const request = route.request().postDataJSON();
			expect(["getGenesisHash", "getBalance"]).toContain(request.method);
			await route.fulfill({
				json: {
					jsonrpc: "2.0",
					id: request.id,
					result:
						request.method === "getGenesisHash"
							? "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY"
							: { context: { slot: 1 }, value: 1_234_567_890 },
				},
			});
		});
	}
	await page.goto("/popup?mode=account&network=devnet", { waitUntil: "domcontentloaded" });
	const surface = page.locator("[data-vegakey-account-surface]");
	const label = info.project.name === "testnet" ? "Testnet" : "Mainnet";
	await expect(surface.getByRole("group", { name: `Network: Solana ${label}` })).toBeVisible();
	if (info.project.name === "testnet") {
		const wallet = surface.getByRole("region", { name: "Testnet wallet" });
		await expect(wallet.getByLabel("1.23456789 SOL", { exact: true })).toBeVisible();
		const connections = wallet.getByRole("region", { name: "Account connections" });
		await expect(connections.getByText("Not verified", { exact: true })).toBeVisible();
		await surface.screenshot({ path: info.outputPath("testnet-account.png") });
		await connections.getByRole("button", { name: "Verify passkey", exact: true }).click();
		await expect(connections.getByRole("alert")).toHaveText(
			"Sign in with your passkey before verifying it.",
		);
		await expect(
			connections.getByRole("button", { name: "Verify passkey", exact: true }),
		).toBeEnabled();
		expect(
			await page.evaluate(() => localStorage.getItem("vegakey.playground.passkey-demo.v1")),
		).toBeNull();
		await wallet.getByRole("button", { name: "Show full wallet address" }).click();
		const address = await wallet.getByLabel("Wallet address", { exact: true }).textContent();
		expect(address).toBeTruthy();
		await expect(
			wallet
				.getByRole("button", { name: "Deposit", exact: true })
				.locator('[data-vegakey-icon="deposit"]'),
		).toBeVisible();
		await wallet.getByRole("button", { name: "Deposit", exact: true }).click();
		await expect(surface.locator('[data-vegakey-icon="deposit"]')).toBeVisible();
		await surface.getByRole("button", { name: /^Solana/ }).click();
		await expect(surface.locator("[data-vegakey-deposit-qr]")).toHaveAttribute(
			"data-value",
			`solana:${address}`,
		);
		const receivingDetails = surface.getByRole("table", { name: "Receiving details" });
		await expect(
			receivingDetails.getByRole("row", { name: "Network Solana Testnet" }),
		).toBeVisible();
		await expect(receivingDetails.getByRole("row", { name: "Asset SOL" })).toBeVisible();
		await surface.getByRole("button", { name: "Done", exact: true }).click();
		await expect(wallet.getByRole("button", { name: "Deposit", exact: true })).toBeFocused();
		await page.reload({ waitUntil: "domcontentloaded" });
		await wallet.getByRole("button", { name: "Show full wallet address" }).click();
		await expect(wallet.getByLabel("Wallet address", { exact: true })).toHaveText(address!);
		expect(rpcRequests.length).toBeGreaterThan(0);
		expect(rpcRequests.every((url) => url === "https://api.testnet.solana.com/")).toBe(true);
	} else {
		await expect(
			surface.getByRole("region", { name: /(?:Localnet|Devnet|Testnet) wallet/ }),
		).toHaveCount(0);
		await expect(surface.getByRole("button", { name: "Request 1 test SOL" })).toHaveCount(0);
		await expect(surface.getByRole("button", { name: "Deposit", exact: true })).toHaveCount(0);
		await expect(surface.locator("[data-vegakey-deposit-qr]")).toHaveCount(0);
		await surface.getByRole("button", { name: "Sign in with a passkey" }).click();
		await expect(
			surface.getByRole("status").filter({ hasText: "The account provider request failed." }),
		).toBeVisible();
		const databases = await page.evaluate(() => indexedDB.databases());
		expect(databases.some(({ name }) => name?.startsWith("vegakey-playground-"))).toBe(false);
		expect(rpcRequests).toEqual([]);
	}
	expect(errors).toEqual([]);
});
