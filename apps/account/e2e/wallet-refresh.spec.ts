import { expect, test } from "@playwright/test";

const user = { id: "wallet-refresh-account", email: "wallet@example.test", name: "Wallet Owner" };
const wallet = {
	accountId: user.id,
	passkeyId: "wallet-root",
	credentialId: "wallet-root-credential",
	programAddress: "11111111111111111111111111111111",
	walletAddress: "Vote111111111111111111111111111111111111111",
	address: "Stake11111111111111111111111111111111111111",
	genesisHash: "configured-localnet",
	network: "localnet",
	origins: ["http://127.0.0.1:4618"],
	rpId: "localhost",
};

for (const width of [1280, 375]) {
	test(`wallet address and passkey label survive refresh at ${width}px while reads are pending`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 900 });
		let refreshing = false;
		let walletReads = 0;
		let releaseWallet!: () => void;
		let releaseLabels!: () => void;
		const walletGate = new Promise<void>((resolve) => {
			releaseWallet = resolve;
		});
		const labelsGate = new Promise<void>((resolve) => {
			releaseLabels = resolve;
		});
		const replacement = { ...wallet, address: "SysvarC1ock11111111111111111111111111111111" };
		await page.route("**/api/v1/account/**", async (route) => {
			const endpoint = new URL(route.request().url()).pathname.split("/").at(-1);
			if (endpoint === "session")
				return route.fulfill({ json: { expiresAt: user ? Date.UTC(2099, 0, 1) : null, user } });
			if (endpoint === "wallet") {
				walletReads += 1;
				if (refreshing) await walletGate;
				return route.fulfill({
					json: { status: "ready", wallet: refreshing ? replacement : wallet },
				});
			}
			if (endpoint === "passkeys") {
				if (refreshing) await labelsGate;
				return route.fulfill({
					json: [
						{
							id: wallet.passkeyId,
							name: refreshing ? "Renamed wallet key" : "Main wallet key",
							createdAt: 1,
						},
					],
				});
			}
			throw new Error(`Unexpected account request: ${endpoint}`);
		});
		await page.goto("/");
		const card = page.getByRole("heading", { name: "Wallet", exact: true }).locator("..");
		await expect(card.getByText(wallet.address, { exact: true })).toBeVisible();
		await expect(
			card.getByRole("rowheader", { name: "Main wallet key", exact: true }),
		).toBeVisible();
		await page.addInitScript(() => {
			Object.assign(window, { walletSkeletonFlashed: false });
			new MutationObserver(() => {
				for (const heading of document.querySelectorAll("h2")) {
					if (
						heading.textContent === "Wallet" &&
						heading.closest("section")?.querySelector("[skullet-bar]")
					)
						Object.assign(window, { walletSkeletonFlashed: true });
				}
			}).observe(document, { childList: true, subtree: true });
		});
		refreshing = true;
		try {
			await page.reload();
			await expect.poll(() => walletReads).toBe(2);
			await expect(card.getByText(wallet.address, { exact: true })).toBeVisible();
			await expect(
				card.getByRole("rowheader", { name: "Main wallet key", exact: true }),
			).toBeVisible();
			await expect(card.locator("[skullet-bar]")).toHaveCount(0);
			expect(
				await page.evaluate(
					() => (window as unknown as { walletSkeletonFlashed: boolean }).walletSkeletonFlashed,
				),
			).toBe(false);
			releaseWallet();
			await expect(card.getByText(replacement.address, { exact: true })).toBeVisible();
			await expect(card.getByText(wallet.address, { exact: true })).toHaveCount(0);
			releaseLabels();
			await expect(
				card.getByRole("rowheader", { name: "Renamed wallet key", exact: true }),
			).toBeVisible();
			await expect(card.locator("[skullet-bar]")).toHaveCount(0);
		} finally {
			releaseWallet();
			releaseLabels();
		}
	});
}
