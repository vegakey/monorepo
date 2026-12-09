import { expect, test } from "@playwright/test";

test("returning home keeps the wallet visible during a failed background refresh", async ({
	page,
}) => {
	const user = { id: "cache-account", email: "cache@example.test", name: "Cache account" };
	const binding = {
		accountId: user.id,
		passkeyId: "main-key",
		credentialId: "credential-id",
		programAddress: "program-address",
		walletAddress: "wallet-account-address",
		address: "cached-vault-address",
		genesisHash: "localnet-genesis",
		network: "localnet",
		origins: ["http://localhost"],
		rpId: "localhost",
	};
	let reads = 0;
	let release!: () => void;
	const refresh = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route("**/api/v1/account/**", async (route) => {
		const path = new URL(route.request().url()).pathname.split("/").at(-1);
		if (path === "session")
			return route.fulfill({ json: { expiresAt: user ? Date.UTC(2099, 0, 1) : null, user } });
		if (path === "passkeys") return route.fulfill({ json: [] });
		if (path === "wallet") {
			reads += 1;
			if (reads === 1) return route.fulfill({ json: { status: "ready", wallet: binding } });
			await refresh;
			return route.fulfill({ status: 503, json: { error: { message: "Wallet offline" } } });
		}
		throw new Error(`Unexpected account request: ${path}`);
	});
	await page.goto("/");
	await expect(page.getByText(binding.address, { exact: true })).toBeVisible();
	await page.evaluate(() => {
		document.documentElement.dataset.cacheNavigation = "retained";
	});
	await page.getByRole("link", { name: "Wallets", exact: true }).click();
	await expect(page.getByRole("heading", { name: "No passkeys yet" })).toBeVisible();
	await page.getByRole("link", { name: "Vega account home" }).click();
	await expect(page.getByText(binding.address, { exact: true })).toBeVisible();
	await expect.poll(() => reads).toBe(2);
	await expect(page.locator("html")).toHaveAttribute("data-cache-navigation", "retained");
	release();
	await expect(page.getByRole("alert")).toHaveText("Wallet offline");
	await expect(page.getByText(binding.address, { exact: true })).toBeVisible();
	await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
});
