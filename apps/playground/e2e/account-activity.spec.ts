import { expect, test } from "@playwright/test";

for (const presentation of ["inline", "popup"] as const) {
	test(`acknowledges a failed transfer across ${presentation} reopen and page refresh`, async ({
		page,
		context,
		baseURL,
	}) => {
		const user = { id: "activity-account", email: null, name: "Your account" };
		const binding = {
			accountId: user.id,
			passkeyId: "root",
			credentialId: "credential",
			programAddress: "program",
			walletAddress: "state",
			address: "vault",
			genesisHash: "genesis",
			network: "devnet",
			rpId: "localhost",
			origins: [baseURL!],
		};
		const operationId = "failed-operation";
		let acknowledged = false;
		let reads = 0;
		let acknowledgements = 0;
		await context.route("**/api/v1/account/**", async (route) => {
			const request = route.request();
			const path = new URL(request.url()).pathname.replace("/api/v1/account/", "");
			if (path === "session")
				return route.fulfill({ json: { expiresAt: user ? Date.UTC(2099, 0, 1) : null, user } });
			if (path === "wallet") return route.fulfill({ json: { status: "ready", wallet: binding } });
			if (path === "wallet/balance")
				return route.fulfill({
					json: { address: binding.address, network: binding.network, lamports: "1000000000" },
				});
			if (path === "wallet/send/acknowledge") {
				expect(request.method()).toBe("POST");
				expect(request.postDataJSON()).toEqual({ expectedAccountId: user.id, operationId });
				acknowledged = true;
				acknowledgements++;
				return route.fulfill({ json: { status: "acknowledged", operationId } });
			}
			if (path === "wallet/send") {
				expect(request.method()).toBe("GET");
				reads++;
				return route.fulfill({
					json: acknowledged
						? { status: "none" }
						: { status: "failed", operationId, signature: "2".repeat(88) },
				});
			}
			throw new Error(`Unexpected account request ${path}`);
		});
		async function openAccount() {
			const opened = presentation === "popup" ? page.waitForEvent("popup") : null;
			await page
				.getByRole("complementary", { name: "Account configuration" })
				.getByRole("button", { name: "Manage account", exact: true })
				.click();
			return opened ? await opened : page;
		}
		async function closeAccount(account: Awaited<ReturnType<typeof openAccount>>) {
			await account.getByRole("button", { name: "Close account", exact: true }).click();
			if (account !== page) await expect.poll(() => account.isClosed()).toBe(true);
			else await expect(page.getByRole("dialog", { name: "Account preview" })).toHaveCount(0);
		}
		await page.goto(`/?surface=${presentation}`);
		const account = await openAccount();
		const activity = account.getByRole("region", { name: "Account activity" });
		await expect(activity.getByRole("status")).toHaveText(
			"Transfer failed. Review the result before continuing.",
		);
		const initialReads = reads;
		// A terminal result stays stable instead of entering another two-second polling cycle.
		await account.waitForTimeout(2_500);
		expect(reads).toBe(initialReads);
		await expect(activity).toHaveAttribute("aria-busy", "false");
		await activity.getByRole("button", { name: "Continue", exact: true }).click();
		await expect(activity).toHaveCount(0);
		expect(acknowledgements).toBe(1);
		await closeAccount(account);
		const reopened = await openAccount();
		await expect(reopened.getByLabel("1 SOL", { exact: true })).toBeVisible();
		await expect(reopened.getByRole("region", { name: "Account activity" })).toHaveCount(0);
		await closeAccount(reopened);
		await page.reload();
		const refreshed = await openAccount();
		await expect(refreshed.getByLabel("1 SOL", { exact: true })).toBeVisible();
		await expect(refreshed.getByRole("region", { name: "Account activity" })).toHaveCount(0);
		expect(acknowledgements).toBe(1);
	});
}
