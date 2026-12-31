import { expect, test } from "@playwright/test";

const user = { id: "passkey-manager", email: null, name: "Passkey manager" };

test("verifies the main passkey before managing secondary sign-in keys", async ({ page }) => {
	let verified = false;
	let removed = false;
	await page.addInitScript(() => {
		Object.defineProperty(navigator.credentials, "get", {
			value: async (options: CredentialRequestOptions) => {
				if (options.publicKey?.userVerification !== "required") throw new Error("UV required");
				const credential = Object.create(PublicKeyCredential.prototype);
				credential.toJSON = () => ({ id: "bWFpbg", type: "public-key", response: {} });
				return credential;
			},
		});
	});
	await page.route("**/api/v1/account/**", async (route) => {
		const path = new URL(route.request().url()).pathname.split("/").at(-1);
		let body: unknown;
		if (path === "session") body = { expiresAt: user ? Date.UTC(2099, 0, 1) : null, user };
		else if (path === "passkeys")
			body = [
				{
					id: "main",
					name: "Laptop",
					createdAt: 1796328000000,
					isMain: true,
					isCurrent: verified,
					canManage: verified,
					removable: false,
				},
				...(!removed
					? [
							{
								id: "phone",
								name: "Phone",
								createdAt: 1796328000000,
								isMain: false,
								isCurrent: !verified,
								canManage: verified,
								removable: verified,
							},
						]
					: []),
			];
		else if (path === "verification-options") {
			expect(route.request().postDataJSON()).toEqual({ id: "main", expectedAccountId: user.id });
			body = {
				challenge: "Y2hhbGxlbmdl",
				rpId: "127.0.0.1",
				allowCredentials: [{ id: "bWFpbg", type: "public-key" }],
			};
		} else if (path === "verification-verify") {
			expect(route.request().postDataJSON()).toMatchObject({
				id: "main",
				expectedAccountId: user.id,
				response: { id: "bWFpbg" },
			});
			verified = true;
			body = { verified: true, id: "main" };
		} else if (path === "removal-options") {
			expect(route.request().postDataJSON()).toEqual({ id: "phone", expectedAccountId: user.id });
			body = {
				challenge: "cmVtb3Zl",
				rpId: "127.0.0.1",
				allowCredentials: [{ id: "bWFpbg", type: "public-key" }],
			};
		} else if (path === "remove") {
			expect(route.request().postDataJSON()).toMatchObject({
				id: "phone",
				expectedAccountId: user.id,
				response: { id: "bWFpbg" },
			});
			removed = true;
			body = { status: true, removal: { confirmed: true, kind: "sign-in", passkeyId: "phone" } };
		} else throw new Error(`Unexpected account route: ${path}`);
		await route.fulfill({ json: body });
	});
	await page.goto("/passkeys");
	await expect(page.getByText("Main passkey", { exact: true })).toBeVisible();
	await expect(page.getByText("Current passkey", { exact: true })).toBeVisible();
	await expect(page.getByRole("button", { name: "Add passkey", exact: true })).toBeDisabled();
	await expect(page.getByRole("button", { name: "Remove Phone" })).toHaveCount(0);
	await page.getByRole("button", { name: "Verify Laptop" }).click();
	await expect(page.getByText("Main passkey · Current passkey", { exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Close notification" }).click();
	await expect(page.getByRole("button", { name: "Add passkey", exact: true })).toBeEnabled();
	await expect(page.getByRole("button", { name: "Remove Phone" })).toBeVisible();
	await expect(page.getByRole("button", { name: "Remove Laptop" })).toHaveCount(0);
	await page.getByRole("button", { name: "Remove Phone" }).click();
	await page.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(page.getByRole("button", { name: "Remove Phone" })).toBeVisible();
	await page.setViewportSize({ width: 375, height: 800 });
	await page.getByRole("button", { name: "Remove Phone" }).click();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
		true,
	);
	await page.getByRole("button", { name: "Use passkey to remove" }).click();
	await expect(
		page.getByRole("region", { name: "Your passkeys" }).getByRole("listitem"),
	).toHaveCount(1);
	await expect(page.getByText("Main passkey · Current passkey", { exact: true })).toBeVisible();
	await expect(page.getByRole("button", { name: "Verify Laptop" })).toBeInViewport();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
		true,
	);
});
