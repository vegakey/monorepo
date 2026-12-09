import { createECDH } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Page, type Route } from "@playwright/test";
import { PublicKey } from "@solana/web3.js";
import {
	decodePasskeyWalletPermissionPolicy,
	hashPasskeyWalletPermissionPolicy,
} from "../../../packages/sdk/src/passkey-wallet/permission-policy";

const user = { id: "agent-owner", name: "Agent Owner", email: "owner@example.test" };
const address = (byte: number) => new PublicKey(new Uint8Array(32).fill(byte)).toBase58();
const key = createECDH("prime256v1");
key.generateKeys();
const publicRequest = {
	version: 1,
	name: "Claude",
	publicKey: key.getPublicKey("base64", "compressed"),
};
const wallet = {
	walletAddress: address(1),
	address: address(2),
	programAddress: address(3),
	genesisHash: address(4),
	domain: Buffer.alloc(32, 5).toString("base64"),
	publicKey: publicRequest.publicKey,
	algorithm: "es256",
	rpId: "127.0.0.1",
	origins: [`http://127.0.0.1:${process.env.ACCOUNT_E2E_PORT ?? "4299"}`],
	network: "localnet",
};
async function fixture(page: Page) {
	let options = 0,
		approvals = 0;
	let retained: Record<string, unknown> | null = null;
	await page.addInitScript(() => {
		Object.defineProperty(navigator.credentials, "get", {
			configurable: true,
			value: async () =>
				Object.assign(Object.create(PublicKeyCredential.prototype), {
					toJSON: () => ({
						id: "cm9vdA",
						rawId: "cm9vdA",
						type: "public-key",
						response: {
							authenticatorData: "YXV0aA",
							clientDataJSON: "Y2xpZW50",
							signature: "c2ln",
						},
						clientExtensionResults: {},
					}),
				}),
		});
	});
	await page.route("**/api/v1/account/**", async (route) => {
		const url = new URL(route.request().url());
		const path = url.pathname.replace("/api/v1/account/", "");
		if (path === "session")
			return route.fulfill({ json: { expiresAt: user ? Date.UTC(2099, 0, 1) : null, user } });
		if (path === "wallet/grants" || path === "wallet/agents") {
			const policy = retained
				? decodePasskeyWalletPermissionPolicy(
						Buffer.from(retained.policyBase64 as string, "base64"),
					)
				: null;
			const connected =
				retained && policy
					? [
							{
								...retained,
								createdAt: Date.now(),
								controlAddress: address(8),
								algorithm: "es256",
								signerStatus: "pending",
								grantStatus: "active",
								status: "pending",
								grantId: "1",
								sequence: "0",
								enrollmentEpoch: "0",
								controlEpoch: "0",
								walletNonce: "1",
								remainingTransactions: policy.maxTransactions.toString(),
								remainingInstructions: null,
								remainingNative:
									policy.mode === "direct-transfers" && policy.nativeSol.kind === "capped"
										? policy.nativeSol.total.toString()
										: "0",
								remainingTokens: Array<string>(8).fill("0"),
							},
						]
					: [];
			return route.fulfill({
				json: {
					accountId: user.id,
					checkedAt: Date.now(),
					state: "available",
					capabilities: { permissionVersion: 3, policyEnrollment: true },
					wallet: { ...wallet, vaultAddress: wallet.address },
					observedSlot: "100",
					chainTime: String(Math.floor(Date.now() / 1000)),
					grants: connected,
					agents: retained
						? [
								{
									name: null,
									publicKey: retained.publicKey,
									signerAddress: retained.signerAddress,
									policyAddress: retained.policyAddress,
								},
							]
						: [],
				},
			});
		}
		if (path === "wallet/grants/create-options") {
			options++;
			const body = route.request().postDataJSON();
			expect(body.expectedAccountId).toBe(user.id);
			expect(body.publicKey).toBe(publicRequest.publicKey);
			const bytes = Buffer.from(body.policyBase64, "base64");
			const policy = decodePasskeyWalletPermissionPolicy(bytes);
			expect(policy.maxTransactions).toBe(10n);
			retained = {
				publicKey: body.publicKey,
				policyBase64: body.policyBase64,
				policyHash: Buffer.from(await hashPasskeyWalletPermissionPolicy(bytes)).toString("hex"),
				signerAddress: address(6),
				policyAddress: address(7),
			};
			return route.fulfill({
				json: {
					operationId: "create-one",
					grant: retained,
					publicKey: {
						challenge: Buffer.alloc(32, 8).toString("base64url"),
						rpId: "127.0.0.1",
						userVerification: "required",
						allowCredentials: [{ id: "cm9vdA", type: "public-key" }],
					},
				},
			});
		}
		if (path === "wallet/grants/create") {
			if (route.request().method() === "POST") {
				approvals++;
				expect(route.request().postDataJSON().response.id).toBe("cm9vdA");
			}
			return route.fulfill({
				json: approvals
					? {
							status: "confirmed",
							operationId: "create-one",
							grant: retained,
							signature: "1".repeat(88),
							wallet,
						}
					: { status: "none" },
			});
		}
		return route.fulfill({ status: 404, json: {} });
	});
	return { counts: () => ({ options, approvals }), grant: () => retained };
}
for (const width of [375, 1280]) {
	test(`reviews and downloads an agent grant at ${width}px`, async ({ page }) => {
		const state = await fixture(page);
		await page.setViewportSize({ width, height: 900 });
		await page.goto(`/agents#request=${encodeURIComponent(JSON.stringify(publicRequest))}`);
		await page.getByLabel("Recipient address", { exact: true }).fill(address(9));
		await expect(page.getByLabel("Instructions overall", { exact: true })).toHaveCount(0);
		const deny = page.getByRole("button", { name: "Deny", exact: true });
		const connect = page.getByRole("button", { name: "Connect", exact: true });
		await expect(deny).toBeVisible();
		await expect(connect).toBeVisible();
		for (const name of [
			"Review permissions",
			"Check previous grant",
			"Check connection",
			"Deny connection",
		]) {
			await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
		}
		const denyBox = (await deny.boundingBox())!;
		const connectBox = (await connect.boundingBox())!;
		expect(Math.abs(denyBox.y - connectBox.y)).toBeLessThanOrEqual(1);
		expect(Math.abs(denyBox.width - connectBox.width)).toBeLessThanOrEqual(1);
		expect(Math.abs(denyBox.height - connectBox.height)).toBeLessThanOrEqual(1);
		expect(denyBox.x + denyBox.width).toBeLessThan(connectBox.x);
		expect(denyBox.height).toBeGreaterThanOrEqual(40);
		await page.getByRole("button", { name: "Connect", exact: true }).click();
		await expect(page.getByRole("heading", { name: "Review agent access" })).toBeVisible();
		expect(state.counts()).toEqual({ options: 0, approvals: 0 });
		await expect(page.getByText("0.1 SOL", { exact: true })).toBeVisible();
		await expect(page.getByText("10 transactions", { exact: true })).toBeVisible();
		await expect(
			page.getByText(`Agent key: ${publicRequest.publicKey}`, { exact: true }),
		).toBeVisible();
		if (process.env.AGENT_GRANT_SCREENSHOT_DIR)
			await page.screenshot({
				path: `${process.env.AGENT_GRANT_SCREENSHOT_DIR}/agent-review-${width}.png`,
				fullPage: true,
			});
		expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(
			false,
		);
		await page.getByRole("button", { name: "Approve with passkey", exact: true }).click();
		await expect(page.getByRole("heading", { name: "Grant approved", exact: true })).toBeVisible();
		const downloadEvent = page.waitForEvent("download");
		await page.getByRole("button", { name: "Download agent grant", exact: true }).click();
		const downloaded = await downloadEvent;
		const result = JSON.parse(await readFile((await downloaded.path())!, "utf8"));
		expect(result).toEqual({ version: 1, name: "Claude", ...state.grant(), wallet });
		expect(state.counts()).toEqual({ options: 1, approvals: 1 });
		await page.getByRole("button", { name: "Close", exact: true }).click();
		const agentsTable = page.getByRole("table", { name: "Connected agents" });
		await expect(agentsTable.getByText(publicRequest.publicKey, { exact: true })).toBeVisible();
		const pausedReads: Route[] = [];
		await page.route("**/api/v1/account/wallet/agents?*", (route) => {
			pausedReads.push(route);
		});
		await page.getByRole("link", { name: "Wallets", exact: true }).click();
		await page.getByRole("link", { name: "Agents", exact: true }).click();
		await expect(agentsTable.getByText(publicRequest.publicKey, { exact: true })).toBeVisible();
		await expect(page.getByRole("status", { name: "Loading connected agents" })).toHaveCount(0);
		await expect.poll(() => pausedReads.length).toBe(1);
		await page.reload();
		await expect(agentsTable.getByText(publicRequest.publicKey, { exact: true })).toBeVisible();
		await expect(page.getByRole("status", { name: "Loading connected agents" })).toHaveCount(0);
		await expect.poll(() => pausedReads.length).toBe(2);
		for (const route of pausedReads) await route.fulfill({ status: 503, json: {} });
		await expect(page.getByRole("alert")).toContainText("Try again");
		await expect(agentsTable.getByText(publicRequest.publicKey, { exact: true })).toBeVisible();
	});
}

test("program access requires a separate acknowledgement", async ({ page }) => {
	const state = await fixture(page);
	await page.goto(`/agents#request=${encodeURIComponent(JSON.stringify(publicRequest))}`);
	await page.getByRole("combobox", { name: "Allowed actions" }).click();
	await page.getByRole("option", { name: "Use a program for trading or other actions" }).click();
	await page.getByLabel("Program address", { exact: true }).fill(address(10));
	await page.getByLabel("Instruction prefix (hex, 1–8 bytes)", { exact: true }).fill("01020304");
	await page.getByRole("button", { name: "Connect", exact: true }).click();
	const approve = page.getByRole("button", { name: "Approve with passkey", exact: true });
	await expect(approve).toBeDisabled();
	await expect(page.getByText(/This program access has no spending cap/)).toBeVisible();
	await page
		.getByRole("checkbox", { name: "I understand this program access has no spending cap." })
		.check();
	await expect(approve).toBeEnabled();
	await page.getByRole("button", { name: "Edit permissions", exact: true }).click();
	await expect(page.getByLabel("Program address", { exact: true })).toHaveValue(address(10));
	await expect(page.getByText("Connected as Claude", { exact: true })).toBeVisible();
	await expect(page.getByLabel("Agent public request", { exact: true })).toHaveCount(0);
	await page.getByRole("button", { name: "Close", exact: true }).click();
	await expect(page.getByRole("button", { name: "Connect agent", exact: true })).toBeFocused();
	expect(state.counts()).toEqual({ options: 0, approvals: 0 });
});

test("Agents navigation uses the Halfspan bot and the picker changes CLI login", async ({
	page,
}) => {
	const state = await fixture(page);
	await page.setViewportSize({ width: 375, height: 900 });
	await page.goto("/grants");
	await expect(page.getByRole("button", { name: "Connect agent", exact: true })).toHaveCount(0);
	const agents = page.getByRole("link", { name: "Agents", exact: true });
	await expect(agents).toHaveAttribute("href", "/agents");
	await expect(agents.locator('svg[data-vegakey-icon="agent-bot"]')).toBeVisible();
	await agents.click();
	await expect(agents).toHaveAttribute("aria-current", "page");
	await expect(page.getByRole("heading", { name: "Agents", exact: true })).toBeVisible();
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await page.getByText("Agent setup", { exact: true }).click();
	await expect(page.getByRole("combobox", { name: "Agent", exact: true })).toContainText("Claude");
	await expect(page.getByRole("combobox", { name: "Agent", exact: true })).not.toContainText(
		"Claude Code",
	);
	await page.getByRole("combobox", { name: "Agent", exact: true }).click();
	await page.getByRole("option", { name: "Codex", exact: true }).click();
	await expect(page.getByRole("listbox")).toHaveCount(0);
	const picker = page.getByRole("combobox", { name: "Agent", exact: true });
	const connect = page.getByRole("button", { name: "Connect agent", exact: true });
	const setupCard = page.getByRole("region", { name: "Agent setup", exact: true });
	await expect(setupCard.getByRole("combobox", { name: "Agent", exact: true })).toContainText(
		"Codex",
	);
	await expect(setupCard.getByLabel("Agent login command", { exact: true })).toHaveText(
		`vega agent login --agent codex --account-url ${new URL(page.url()).origin}`,
	);
	await expect(setupCard.getByLabel("CLI install command", { exact: true })).toHaveText(
		`curl -fsSL ${new URL(page.url()).origin}/install.sh | sh`,
	);
	await expect(setupCard.getByRole("link", { name: "Download CLI", exact: true })).toHaveCount(0);
	const tableCard = page.getByRole("region", { name: "Connected agents", exact: true });
	const setupBox = (await setupCard.boundingBox())!;
	const tableBox = (await tableCard.boundingBox())!;
	expect(setupBox.y).toBeGreaterThanOrEqual(tableBox.y + tableBox.height + 32);
	await connect.click();
	await expect(page.getByRole("dialog", { name: "Connect an agent" })).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await expect(connect).toBeFocused();
	await expect(picker).toContainText("Codex");
	expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
	await page.evaluate(() => window.scrollTo(0, 0));
	if (process.env.AGENT_GRANT_SCREENSHOT_DIR)
		await page.screenshot({
			path: `${process.env.AGENT_GRANT_SCREENSHOT_DIR}/agents-375.png`,
			fullPage: true,
		});
	expect(state.counts()).toEqual({ options: 0, approvals: 0 });
});

test("CLI login fills only the public request and still requires explicit review", async ({
	page,
}) => {
	const state = await fixture(page);
	await page.goto(`/agents#request=${encodeURIComponent(JSON.stringify(publicRequest))}`);
	await expect(page.getByText("Connected as Claude", { exact: true })).toBeVisible();
	await expect(page.getByLabel("Agent public request", { exact: true })).toHaveCount(0);
	await expect(page).toHaveURL(/\/agents$/);
	await expect(page.getByRole("button", { name: "Approve with passkey", exact: true })).toHaveCount(
		0,
	);
	expect(state.counts()).toEqual({ options: 0, approvals: 0 });
	await page.getByLabel("Recipient address", { exact: true }).fill(address(9));
	await page.getByRole("button", { name: "Connect", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Review agent access" })).toBeVisible();
	await expect(
		page.getByText(`Agent key: ${publicRequest.publicKey}`, { exact: true }),
	).toBeVisible();
	expect(state.counts()).toEqual({ options: 0, approvals: 0 });
});

test("CLI setup collapses below connected agents and copies the selected command", async ({
	page,
}) => {
	const state = await fixture(page);
	await page.setViewportSize({ width: 1280, height: 1000 });
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await page.goto("/agents");
	const setup = page.getByRole("region", { name: "Agent setup", exact: true });
	await expect(setup.getByRole("combobox", { name: "Agent", exact: true })).toBeHidden();
	await setup.locator("summary").focus();
	await page.keyboard.press("Enter");
	const copyInstall = setup.getByRole("button", { name: "Copy CLI install command", exact: true });
	await copyInstall.hover();
	const contrast = () =>
		copyInstall.evaluate((button) => {
			const style = getComputedStyle(button);
			const luminances = [style.color, style.backgroundColor].map((color) => {
				const channels = color
					.match(/[\d.]+/g)!
					.slice(0, 3)
					.map(Number)
					.map((value) => {
						const channel = value / 255;
						return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
					});
				return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
			});
			const foreground = luminances[0]!;
			const background = luminances[1]!;
			return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
		});
	expect(await contrast()).toBeGreaterThanOrEqual(3);
	await copyInstall.click();
	expect(await contrast()).toBeGreaterThanOrEqual(3);
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
		`curl -fsSL ${new URL(page.url()).origin}/install.sh | sh`,
	);
	await setup.getByRole("combobox", { name: "Agent", exact: true }).click();
	await page.getByRole("option", { name: "ChatGPT", exact: true }).click();
	await expect(setup.getByRole("heading", { name: "Connect ChatGPT", exact: true })).toBeVisible();
	await setup.getByRole("button", { name: "Copy agent login command", exact: true }).click();
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
		`vega agent login --agent chatgpt --account-url ${new URL(page.url()).origin}`,
	);
	await expect(setup.getByRole("link", { name: "Download CLI", exact: true })).toHaveCount(0);
	await setup.locator("summary").click();
	await expect(setup.getByRole("combobox", { name: "Agent", exact: true })).toBeHidden();
	await setup.locator("summary").click();
	await expect(setup.getByRole("combobox", { name: "Agent", exact: true })).toContainText(
		"ChatGPT",
	);
	await expect(page.getByRole("table", { name: "Connected agents", exact: true })).toBeVisible();
	await page.evaluate(() => window.scrollTo(0, 0));
	if (process.env.AGENT_GRANT_SCREENSHOT_DIR) {
		await copyInstall.hover();
		await setup.screenshot({
			path: `${process.env.AGENT_GRANT_SCREENSHOT_DIR}/agent-setup-hover.png`,
		});
		await page.screenshot({
			path: `${process.env.AGENT_GRANT_SCREENSHOT_DIR}/agents-1280.png`,
			fullPage: true,
		});
	}
	expect(state.counts()).toEqual({ options: 0, approvals: 0 });
});
