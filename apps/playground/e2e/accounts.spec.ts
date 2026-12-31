import { expect, test } from "@playwright/test";
import {
	createHash,
	createPrivateKey,
	createPublicKey,
	verify as verifySignature,
} from "node:crypto";
import { VersionedTransaction } from "@solana/web3.js";

// Confirm HTTP identity only. An unbound wallet response avoids inventing a
// server wallet binding for tests of the real browser-wallet demonstrator.
async function mockAuthenticatedPages(page: import("@playwright/test").Page, signedIn = true) {
	await page.context().route("**/api/v1/account/session", (route) =>
		route.fulfill({
			json: {
				expiresAt: signedIn ? Date.UTC(2099, 0, 1) : null,
				user: signedIn ? { id: "preview-account", name: "Preview account", email: null } : null,
			},
		}),
	);
	await page
		.context()
		.route(/\/api\/v1\/account\/wallet(?:\?.*)?$/, (route) =>
			route.fulfill({ json: { status: "unbound" } }),
		);
}

async function restoreAuthenticatedPages(page: import("@playwright/test").Page) {
	await mockAuthenticatedPages(page);
	await page.evaluate(() => window.dispatchEvent(new Event("focus")));
	await expect(page.locator("[data-vegakey-account-launcher]")).toHaveText("Sign out");
}

function transactionSignature(bytes: Uint8Array): string {
	const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
	let value = BigInt(`0x${Buffer.from(bytes).toString("hex")}`);
	let result = "";
	while (value > 0n) {
		result = alphabet[Number(value % 58n)]! + result;
		value /= 58n;
	}
	for (const byte of bytes) {
		if (byte !== 0) break;
		result = `1${result}`;
	}
	return result;
}

for (const appearance of ["light", "dark"]) {
	for (const width of [320, 1280]) {
		test(`keeps receive focused and reachable in ${appearance} at ${width}px in a short viewport`, async ({
			page,
		}, info) => {
			await mockAuthenticatedPages(page);
			await page.emulateMedia({ reducedMotion: "reduce" });
			await page.setViewportSize({ width, height: 480 });
			const rpcMethods: string[] = [];
			await page.route("**/__vegakey/devnet/rpc", async (route) => {
				const request = route.request().postDataJSON();
				rpcMethods.push(request.method);
				await route.fulfill({
					json: {
						jsonrpc: "2.0",
						id: request.id,
						result:
							request.method === "getGenesisHash"
								? "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"
								: { context: { slot: 1 }, value: 0 },
					},
				});
			});
			await page.goto(
				`/popup?mode=receive&appearance=${appearance}&device=${width === 320 ? "mobile" : "desktop"}`,
			);
			const surface = page.locator("[data-vegakey-account-surface]");
			await expect(
				surface.getByRole("heading", { name: "Receive funds", exact: true }),
			).toBeVisible();
			const qr = surface.getByRole("img", { name: "SOL receiving address QR code" });
			await qr.scrollIntoViewIfNeeded();
			await expect(qr).toBeInViewport();
			// Smaller dotted modules failed native decoding for valid wallet addresses.
			expect(
				await qr.evaluate((element) => element.getBoundingClientRect().width),
			).toBeGreaterThanOrEqual(96);
			const uri = (await qr.getAttribute("data-value"))!;
			expect(uri).toMatch(/^solana:[1-9A-HJ-NP-Za-km-z]{32,44}$/);
			const address = surface.getByLabel("Receiving address", { exact: true });
			await expect(address).toHaveText(uri.slice("solana:".length));
			await expect(qr).toHaveCSS("background-color", "rgb(255, 255, 255)");
			const quietZone = await qr.evaluate((element) => {
				const style = getComputedStyle(element.parentElement!);
				return { background: style.backgroundColor, padding: Number.parseFloat(style.paddingTop) };
			});
			expect(quietZone.background).toBe("rgb(255, 255, 255)");
			expect(quietZone.padding).toBeGreaterThanOrEqual(16);
			await expect(surface.getByRole("region", { name: "Devnet wallet" })).toHaveCount(0);
			await expect(surface.getByText("Total balance", { exact: true })).toHaveCount(0);
			await expect(surface.getByRole("button", { name: /^Send/ })).toHaveCount(0);
			expect(rpcMethods).not.toContain("getBalance");
			await page.evaluate(() =>
				Object.defineProperty(navigator, "clipboard", {
					configurable: true,
					value: {
						writeText: async (value: string) => {
							(window as Window & { copiedReceiveAddress?: string }).copiedReceiveAddress = value;
						},
					},
				}),
			);
			const copy = surface.getByRole("button", { name: "Copy address", exact: true });
			await copy.scrollIntoViewIfNeeded();
			await expect(copy).toBeInViewport();
			const beforeCopy = await copy.boundingBox();
			await copy.click();
			await expect(surface.getByRole("status").filter({ hasText: /copied/i })).toHaveText(
				/copied/i,
			);
			await expect(copy).toHaveAccessibleName("Copy address");
			expect(await copy.boundingBox()).toEqual(beforeCopy);
			expect(
				await page.evaluate(
					() => (window as Window & { copiedReceiveAddress?: string }).copiedReceiveAddress,
				),
			).toBe(uri.slice("solana:".length));
			const qrPixels = await qr.locator("..").screenshot();
			const decoded = await page.evaluate(async (pixels) => {
				const Detector = (
					window as unknown as {
						BarcodeDetector?: new (options: { formats: string[] }) => {
							detect: (source: ImageBitmap) => Promise<{ rawValue: string }[]>;
						};
					}
				).BarcodeDetector;
				if (!Detector) return null;
				const bytes = Uint8Array.from(atob(pixels), (character) => character.charCodeAt(0));
				const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
				try {
					return (await new Detector({ formats: ["qr_code"] }).detect(bitmap)).map(
						(code) => code.rawValue,
					);
				} finally {
					bitmap.close();
				}
			}, qrPixels.toString("base64"));
			if (decoded) expect(decoded).toContain(uri);
			else
				info.annotations.push({
					type: "QR decode unavailable",
					description: "This browser does not expose native BarcodeDetector.",
				});
			expect(await surface.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
				true,
			);
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
			).toBe(true);
			const done = surface.getByRole("button", { name: "Done", exact: true });
			await done.scrollIntoViewIfNeeded();
			await expect(done).toBeInViewport();
			await done.click();
			await expect(
				surface.getByRole("heading", { name: "Your account", exact: true }),
			).toBeVisible();
		});
	}
}

test("submits one signed SOL transfer from an externally funded Devnet wallet", async ({
	page,
}) => {
	await mockAuthenticatedPages(page);
	let balance = 1_000_000_000;
	let airdrops = 0;
	const submitted: VersionedTransaction[] = [];
	await page.route("**/__vegakey/devnet/rpc", async (route) => {
		const request = route.request().postDataJSON();
		let result: unknown;
		switch (request.method) {
			case "getGenesisHash":
				result = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
				break;
			case "getBalance":
				result = { context: { slot: 1 }, value: balance };
				break;
			case "requestAirdrop":
				airdrops += 1;
				result = null;
				break;
			case "getLatestBlockhash":
				result = {
					context: { slot: 1 },
					value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 100 },
				};
				break;
			case "sendTransaction": {
				const transaction = VersionedTransaction.deserialize(
					Buffer.from(request.params[0], "base64"),
				);
				submitted.push(transaction);
				balance -= 100_005_000;
				result = transactionSignature(transaction.signatures[0]!);
				break;
			}
			case "getSignatureStatuses":
				result = {
					context: { slot: 1 },
					value: [{ slot: 1, confirmations: 1, err: null, confirmationStatus: "confirmed" }],
				};
				break;
			default:
				throw new Error(`Unexpected RPC ${request.method}`);
		}
		await route.fulfill({ json: { jsonrpc: "2.0", id: request.id, result } });
	});
	await page.goto("/popup?mode=account", { waitUntil: "domcontentloaded" });
	const wallet = page.getByRole("region", { name: "Devnet wallet" });
	await expect(wallet.getByRole("button", { name: "Request 1 test SOL" })).toHaveCount(0);
	await expect(wallet.getByRole("button", { name: "Refresh balance" })).toHaveCount(0);
	await expect(wallet.getByText("Test SOL received.", { exact: false })).toHaveCount(0);
	await expect(wallet.getByLabel("1 SOL", { exact: true })).toBeVisible();
	await expect(wallet.getByLabel("Recipient address")).not.toBeVisible();
	await wallet.getByRole("button", { name: "Send", exact: true }).click();
	await expect(wallet.getByLabel("Recipient address")).toBeFocused();
	await expect(page.getByRole("heading", { name: "Send funds", exact: true })).toBeVisible();
	await expect(wallet.getByText("Total balance", { exact: true })).toBeHidden();
	await expect(wallet.getByRole("region", { name: "Account connections" })).toHaveCount(0);
	await expect(wallet.getByLabel("Recipient address")).toHaveValue("");
	await expect(wallet.getByLabel("Recipient address")).toBeEditable();
	await wallet.getByLabel("Recipient address").fill("1nc1nerator11111111111111111111111111111111");
	await wallet.getByLabel("Amount in SOL").fill("0.1");
	await wallet.getByRole("button", { name: "Send" }).click();
	await expect(wallet.getByText("SOL sent.", { exact: false })).toBeVisible();
	await expect(wallet.getByLabel("0.899995 SOL", { exact: true })).toBeHidden();
	expect(airdrops).toBe(0);
	expect(submitted).toHaveLength(1);
	const transaction = submitted[0]!;
	expect(transaction.message.staticAccountKeys[1]!.toBase58()).toBe(
		"1nc1nerator11111111111111111111111111111111",
	);
	const transfer = transaction.message.compiledInstructions[0]!;
	expect(Buffer.from(transfer.data).readBigUInt64LE(4)).toBe(100_000_000n);
	await expect(wallet.getByRole("link", { name: "View confirmed transaction" })).toHaveAttribute(
		"href",
		`https://explorer.solana.com/tx/${transactionSignature(transaction.signatures[0]!)}?cluster=devnet`,
	);
});

test("keeps the account usable when its balance connection fails", async ({ page }) => {
	await mockAuthenticatedPages(page);
	let unavailable = true;
	await page.setViewportSize({ width: 375, height: 800 });
	await page.route("**/__vegakey/devnet/rpc", async (route) => {
		const request = route.request().postDataJSON();
		if (request.method === "getBalance" && unavailable) {
			await route.abort("failed");
			return;
		}
		await route.fulfill({
			json: {
				jsonrpc: "2.0",
				id: request.id,
				...(request.method === "getGenesisHash"
					? { result: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" }
					: { result: { context: { slot: 1 }, value: 250_000_000 } }),
			},
		});
	});
	await page.goto("/popup?mode=account&radius=pill", { waitUntil: "domcontentloaded" });
	const wallet = page.getByRole("region", { name: "Devnet wallet" });
	await expect(wallet.getByRole("alert")).toBeVisible();
	await expect(wallet.getByLabel("0 SOL", { exact: true })).toHaveCount(0);
	await expect(wallet.getByLabel("Recipient address")).not.toBeVisible();
	await wallet.getByText("Connection details", { exact: true }).click();
	await expect(
		page
			.getByRole("dialog", { name: "Connection details" })
			.getByText("Failed to fetch", { exact: true }),
	).toBeVisible();
	await wallet.getByRole("button", { name: "Deposit", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Deposit", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Skip for now" }).click();
	await expect(wallet.getByRole("button", { name: "Deposit", exact: true })).toBeFocused();
	await wallet.getByRole("button", { name: "Send", exact: true }).click();
	await expect(wallet.getByLabel("Recipient address")).toBeFocused();
	await wallet.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(wallet.getByRole("button", { name: "Send", exact: true })).toBeFocused();
	unavailable = false;
	await page.evaluate(() => window.dispatchEvent(new Event("focus")));
	await expect(wallet.getByLabel("0.25 SOL", { exact: true })).toBeVisible();
	await expect(wallet.getByRole("alert")).toHaveCount(0);
});

for (const appearance of ["light", "dark"]) {
	test(`falls back to Sign in for a removed Swap popup URL in ${appearance} mode`, async ({
		page,
	}) => {
		await page.setViewportSize({ width: 375, height: 667 });
		await page.goto(`/popup?mode=swap&appearance=${appearance}&device=mobile`);
		await expect(
			page.getByRole("heading", { name: "Sign in to Vegakey Playground", exact: true }),
		).toBeVisible();
		await expect(page.getByRole("heading", { name: "Swap", exact: true })).toHaveCount(0);
	});
}

test("omits Swap from playground pages and account management", async ({ page }) => {
	await mockAuthenticatedPages(page);
	await page.goto("/?surface=inline");
	await expect(controls(page).getByRole("button", { name: "Swap", exact: true })).toHaveCount(0);
	await controls(page).getByRole("button", { name: "Manage account", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "Account preview" });
	await expect(dialog.getByRole("heading", { name: "Your account", exact: true })).toBeVisible();
	await expect(dialog.getByRole("button", { name: "Swap", exact: true })).toHaveCount(0);
	await expect(page.locator("[data-vegakey-account-launcher]")).toHaveText("Sign in");
});

for (const appearance of ["light", "dark"]) {
	for (const width of [320, 1280]) {
		test(`navigates account deposits in ${appearance} at ${width}px with a Devnet wallet`, async ({
			page,
		}) => {
			await mockAuthenticatedPages(page);
			await page.setViewportSize({ width, height: 800 });
			await page.route("**/__vegakey/devnet/rpc", async (route) => {
				const request = route.request().postDataJSON();
				await route.fulfill({
					json: {
						jsonrpc: "2.0",
						id: request.id,
						result:
							request.method === "getGenesisHash"
								? "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"
								: { context: { slot: 1 }, value: 0 },
					},
				});
			});
			await page.goto(`/?surface=inline&experience=account&appearance=${appearance}`, {
				waitUntil: "domcontentloaded",
			});
			await controls(page).getByRole("button", { name: "Manage account", exact: true }).click();
			const surface = page.locator("[data-vegakey-account-surface]");
			await expect(
				surface.getByRole("heading", { name: "Your account", exact: true }),
			).toBeVisible();
			await expect(surface.locator("header [data-vegakey-requesting-website]")).toBeVisible();
			await expect(surface.getByText("Preview", { exact: true })).toHaveCount(0);
			await expect(surface.getByText(/^Your wallet on /)).toHaveCount(0);
			const deposit = surface.getByRole("button", { name: "Deposit", exact: true });
			await expect(deposit).toHaveCSS("height", "48px");
			await expect(deposit.locator('[data-vegakey-icon="deposit"]')).toHaveAttribute("width", "24");
			await expect(surface.getByRole("button", { name: "Send", exact: true })).toHaveCSS(
				"height",
				"48px",
			);
			await deposit.click();
			await expect(surface.getByRole("heading", { name: "Deposit", exact: true })).toBeFocused();
			await surface.getByRole("button", { name: /^Solana/ }).click();
			await expect(surface.getByRole("heading", { name: "Receive funds" })).toBeFocused();
			const qr = surface.locator("[data-vegakey-deposit-qr]");
			await expect(qr).toHaveAttribute("data-value", /^solana:[1-9A-HJ-NP-Za-km-z]{32,44}$/);
			await expect(surface.getByRole("button", { name: "Copy address" })).toBeVisible();
			const destination = await qr.getAttribute("data-value");
			expect(await surface.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
				true,
			);
			await surface.getByRole("button", { name: "Back to deposit" }).click();
			await surface.getByRole("button", { name: "Skip for now" }).click();
			await expect(deposit).toBeFocused();
			await deposit.click();
			await surface.getByRole("button", { name: /^Solana/ }).click();
			await surface.getByRole("button", { name: "Done", exact: true }).click();
			await expect(deposit).toBeFocused();
			await page.reload();
			await controls(page).getByRole("button", { name: "Manage account", exact: true }).click();
			await deposit.click();
			await surface.getByRole("button", { name: /^Solana/ }).click();
			await expect(qr).toHaveAttribute("data-value", destination!);
		});
	}
}

for (const appearance of ["light", "dark"]) {
	test(`keeps wallet actions reachable by keyboard in a short ${appearance} popup`, async ({
		page,
	}, info) => {
		await mockAuthenticatedPages(page);
		await page.emulateMedia({ reducedMotion: "reduce" });
		await page.setViewportSize({ width: 320, height: 480 });
		await page.route("**/__vegakey/devnet/rpc", async (route) => {
			const request = route.request().postDataJSON();
			expect(["getGenesisHash", "getBalance"]).toContain(request.method);
			await route.fulfill({
				json: {
					jsonrpc: "2.0",
					id: request.id,
					result:
						request.method === "getGenesisHash"
							? "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"
							: { context: { slot: 1 }, value: 1_000_000_000 },
				},
			});
		});
		await page.goto(`/popup?mode=account&appearance=${appearance}&device=mobile`);
		const surface = page.locator("[data-vegakey-account-surface]");
		const content = surface.locator("[data-vegakey-account-content]");
		const wallet = surface.getByRole("region", { name: "Devnet wallet" });
		await expect(wallet.getByLabel("1 SOL", { exact: true })).toBeVisible();
		await page.evaluate(() => document.fonts.ready);
		const shellBounds = (await surface.boundingBox())!;
		expect(shellBounds.height).toBeLessThanOrEqual(480);
		await expect(content).toHaveCSS("overflow-y", "auto");
		await surface.screenshot({ path: info.outputPath(`account-short-${appearance}.png`) });
		const deposit = wallet.getByRole("button", { name: "Deposit", exact: true });
		const send = wallet.getByRole("button", { name: "Send", exact: true });
		await deposit.focus();
		await expect(deposit).toBeInViewport({ ratio: 1 });
		await page.keyboard.press("Tab");
		await expect(send).toBeFocused();
		await expect(send).toBeInViewport({ ratio: 1 });
		await page.keyboard.press("Enter");
		const recipient = wallet.getByLabel("Recipient address");
		await expect(recipient).toBeFocused();
		await expect(recipient).toBeInViewport({ ratio: 1 });
		await expect(deposit).toBeHidden();
		await expect(send).toBeHidden();
		await recipient.fill("1nc1nerator11111111111111111111111111111111");
		await page.keyboard.press("Tab");
		const token = wallet.getByRole("combobox", { name: "Token" });
		await expect(token).toBeFocused();
		await expect(token).toHaveText("SOL");
		await page.keyboard.press("Tab");
		const amount = wallet.getByLabel("Amount in SOL");
		await expect(amount).toBeFocused();
		await expect(amount).toBeInViewport({ ratio: 1 });
		await amount.fill("0.1");
		await page.keyboard.press("Tab");
		const cancel = wallet.getByRole("button", { name: "Cancel", exact: true });
		const submit = wallet.getByRole("button", { name: "Send", exact: true });
		await expect(cancel).toBeFocused();
		await expect(cancel).toBeInViewport({ ratio: 1 });
		await expect(submit).toBeInViewport({ ratio: 1 });
		await expect(cancel).toHaveCSS("height", "48px");
		await expect(submit).toHaveCSS("height", "48px");
		const cancelBounds = (await cancel.boundingBox())!;
		const submitBounds = (await submit.boundingBox())!;
		expect(cancelBounds.y).toBeCloseTo(submitBounds.y, 0);
		expect(cancelBounds.width).toBeCloseTo(submitBounds.width, 0);
		expect(submitBounds.x - (cancelBounds.x + cancelBounds.width)).toBe(8);
		const formBounds = (await wallet.locator("form:visible").boundingBox())!;
		expect(cancelBounds.y + cancelBounds.height).toBeCloseTo(formBounds.y + formBounds.height, 0);
		await content.evaluate((element) => {
			element.scrollTop = element.scrollHeight;
		});
		await expect(cancel).toBeInViewport({ ratio: 1 });
		await expect(submit).toBeInViewport({ ratio: 1 });
		expect(await content.evaluate((element) => element.scrollHeight <= element.clientHeight)).toBe(
			true,
		);
		expect(await content.evaluate((element) => element.scrollTop)).toBe(0);
		const legalBounds = (await surface.locator("[data-vegakey-account-legal]").boundingBox())!;
		for (const control of [recipient, token, amount, cancel, submit]) {
			const bounds = (await control.boundingBox())!;
			expect(bounds.y + bounds.height).toBeLessThanOrEqual(legalBounds.y);
		}
		await page.keyboard.press("Tab");
		await expect(submit).toBeFocused();
		await page.keyboard.press("Shift+Tab");
		await expect(cancel).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(send).toBeFocused();
		await expect(send).toBeInViewport({ ratio: 1 });
		await expect(deposit).toBeInViewport({ ratio: 1 });
		await expect(recipient).not.toBeVisible();
		expect(await surface.boundingBox()).toEqual(shellBounds);
		for (const container of [surface, content, wallet]) {
			expect(
				await container.evaluate((element) => element.scrollWidth <= element.clientWidth),
			).toBe(true);
		}
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
			true,
		);
		if (appearance === "light") {
			await page.setViewportSize({ width: 1280, height: 800 });
			await page.goto("/popup?mode=account&appearance=light&device=desktop");
			await expect(surface.getByLabel("1 SOL", { exact: true })).toBeVisible();
			await page.evaluate(() => document.fonts.ready);
			await surface.screenshot({ path: info.outputPath("account-desktop-light.png") });
		} else {
			await page.setViewportSize({ width: 320, height: 800 });
			await page.goto("/popup?mode=account&appearance=dark&device=mobile");
			await expect(surface.getByLabel("1 SOL", { exact: true })).toBeVisible();
			await page.evaluate(() => document.fonts.ready);
			await surface.screenshot({ path: info.outputPath("account-compact-dark.png") });
		}
	});
}

for (const appearance of ["light", "dark"]) {
	for (const width of [320, 1280]) {
		for (const presentation of ["inline", "popup"] as const) {
			test(`anchors wallet actions and separates connection details in ${appearance} at ${width}px in ${presentation}`, async ({
				page,
			}) => {
				await mockAuthenticatedPages(page);
				await page.emulateMedia({ reducedMotion: "reduce" });
				await page.setViewportSize({ width, height: 800 });
				const rpcMethods: string[] = [];
				await page.route("**/__vegakey/devnet/rpc", async (route) => {
					const request = route.request().postDataJSON();
					rpcMethods.push(request.method);
					await route.fulfill({
						json: {
							jsonrpc: "2.0",
							id: request.id,
							result:
								request.method === "getGenesisHash"
									? "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"
									: { context: { slot: 1 }, value: 1_000_000_000 },
						},
					});
				});
				await page.goto(
					presentation === "inline"
						? `/?surface=inline&appearance=${appearance}`
						: `/popup?mode=account&appearance=${appearance}&device=${width === 320 ? "mobile" : "desktop"}`,
				);
				if (presentation === "inline") {
					// Give the real browser wallet an optional grant reader before mounting it.
					// Manage account must leave that capability unused, including on focus.
					await page.evaluate(async () => {
						const modulePath = "/src/devnet-wallet.ts";
						const { getPlaygroundDevnetWallet } = await import(modulePath);
						const wallet = await getPlaygroundDevnetWallet();
						const fixture = window as Window & { walletSessionReads?: number };
						fixture.walletSessionReads = 0;
						wallet.getSession = async () => {
							fixture.walletSessionReads! += 1;
							return { status: "none" };
						};
					});
					await controls(page).getByRole("button", { name: "Manage account", exact: true }).click();
					await expect(page.getByRole("dialog", { name: "Account preview" })).toBeVisible();
				}
				const surface = page.locator("[data-vegakey-account-surface]");
				const wallet = surface.getByRole("region", { name: "Devnet wallet", exact: true });
				await expect(wallet.getByLabel("1 SOL", { exact: true })).toBeVisible();
				await page.evaluate(() => document.fonts.ready);
				const connections = wallet.getByRole("region", { name: "Account connections" });
				const details = connections.locator("dl");
				await expect(details.locator("dt")).toHaveText(["Wallet address", "Passkey"]);
				await expect(details.locator("dd")).toHaveCount(2);
				await expect(details.locator("dd").last()).toHaveText("Not verified");
				const verify = connections.getByRole("button", { name: "Verify passkey", exact: true });
				await expect(details.getByRole("button", { name: "Verify passkey" })).toHaveCount(0);
				await expect(verify).toHaveCSS("height", "48px");
				const detailsBounds = (await details.boundingBox())!;
				const verifyBounds = (await verify.boundingBox())!;
				expect(verifyBounds.x).toBeCloseTo(detailsBounds.x, 0);
				expect(verifyBounds.width).toBeCloseTo(detailsBounds.width, 0);
				expect(verifyBounds.y).toBeGreaterThanOrEqual(detailsBounds.y + detailsBounds.height + 8);
				const divider = await details
					.locator("dt")
					.last()
					.evaluate((element) => {
						const row = element.parentElement!;
						const before = row.previousElementSibling!;
						return [getComputedStyle(row), getComputedStyle(before)].some((style, index) => {
							const edge = index === 0 ? "top" : "bottom";
							return (
								Number.parseFloat(style.getPropertyValue(`border-${edge}-width`)) >= 1 &&
								style.getPropertyValue(`border-${edge}-style`) !== "none" &&
								style.getPropertyValue(`border-${edge}-color`) !== "rgba(0, 0, 0, 0)"
							);
						});
					});
				expect(divider).toBe(true);
				await expect(wallet.getByRole("region", { name: "On-chain session" })).toHaveCount(0);
				await expect(wallet.getByRole("button", { name: "Show full wallet address" })).toHaveCount(
					0,
				);
				const copy = wallet.getByRole("button", { name: "Copy wallet address" });
				const muted = appearance === "light" ? "rgb(108, 108, 108)" : "rgb(153, 153, 153)";
				for (const control of [copy]) {
					await expect(
						control.locator("svg:not([data-vegakey-control-surface-svg])").first(),
					).toHaveCSS("color", muted);
				}
				const deposit = wallet.getByRole("button", { name: "Deposit", exact: true });
				const send = wallet.getByRole("button", { name: "Send", exact: true });
				await expect(send.locator('[data-vegakey-icon="arrow-up-right"]')).toBeVisible();
				const initialShell = (await surface.boundingBox())!;
				expect(initialShell.height).toBeCloseTo(672, 0);
				const initialActions = (await deposit.boundingBox())!;
				expect(initialActions.y - (verifyBounds.y + verifyBounds.height)).toBe(16);
				const sendBounds = (await send.boundingBox())!;
				expect(sendBounds.y).toBeCloseTo(initialActions.y, 0);
				expect(initialActions.height).toBe(48);
				expect(sendBounds.height).toBe(48);
				const banner = surface.locator("[data-vegakey-network-banner]");
				const bannerBounds = (await banner.boundingBox())!;
				expect(bannerBounds.y + bannerBounds.height).toBeCloseTo(
					initialShell.y + initialShell.height,
					0,
				);
				const legal = surface.locator("[data-vegakey-account-legal]");
				const footerBounds = (await ((await legal.count()) ? legal : banner).boundingBox())!;
				const footerGap = footerBounds.y - (initialActions.y + initialActions.height);
				expect(footerGap).toBeGreaterThanOrEqual(16);
				expect(footerGap).toBeLessThanOrEqual(24);
				const address = wallet.getByLabel(/^Wallet address:/);
				await expect(address).toHaveAttribute("title", /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
				const fullAddress = await address.getAttribute("title");
				await page.evaluate(() =>
					Object.defineProperty(navigator, "clipboard", {
						configurable: true,
						value: {
							writeText: async (value: string) => {
								(window as Window & { copiedWalletAddress?: string }).copiedWalletAddress = value;
							},
						},
					}),
				);
				await copy.focus();
				await page.keyboard.press("Enter");
				await expect(
					wallet.getByRole("status").filter({ hasText: "Wallet address copied." }),
				).toHaveText("Wallet address copied.");
				expect(
					await page.evaluate(
						() => (window as Window & { copiedWalletAddress?: string }).copiedWalletAddress,
					),
				).toBe(fullAddress);
				expect(await deposit.boundingBox()).toEqual(initialActions);
				await send.focus();
				await page.keyboard.press("Enter");
				await expect(wallet.getByLabel("Recipient address")).toBeFocused();
				const cancel = wallet.getByRole("button", { name: "Cancel", exact: true });
				await cancel.focus();
				await page.keyboard.press("Enter");
				await expect(send).toBeFocused();
				await expect(wallet.getByLabel("Recipient address")).not.toBeVisible();
				expect(await surface.boundingBox()).toEqual(initialShell);
				expect(await deposit.boundingBox()).toEqual(initialActions);
				for (const container of [surface, connections, details]) {
					expect(
						await container.evaluate((element) => element.scrollWidth <= element.clientWidth),
					).toBe(true);
				}
				expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
					true,
				);
				if (presentation === "inline") {
					await page.evaluate(() => window.dispatchEvent(new Event("focus")));
					await expect(wallet).toHaveAttribute("aria-busy", "false");
					expect(
						await page.evaluate(
							() => (window as Window & { walletSessionReads?: number }).walletSessionReads,
						),
					).toBe(0);
				}
				expect(rpcMethods).toContain("getBalance");
				expect(
					rpcMethods.every((method) => ["getGenesisHash", "getBalance"].includes(method)),
				).toBe(true);
			});
		}
	}
}

for (const appearance of ["light", "dark"]) {
	for (const width of [320, 1280]) {
		test(`copies the wallet address in ${appearance} at ${width}px without shifting copy feedback`, async ({
			page,
		}, info) => {
			await mockAuthenticatedPages(page);
			await page.emulateMedia({ reducedMotion: "reduce" });
			await page.setViewportSize({ width, height: 800 });
			await page.route("**/__vegakey/devnet/rpc", async (route) => {
				const request = route.request().postDataJSON();
				expect(["getGenesisHash", "getBalance"]).toContain(request.method);
				await route.fulfill({
					json: {
						jsonrpc: "2.0",
						id: request.id,
						result:
							request.method === "getGenesisHash"
								? "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"
								: { context: { slot: 1 }, value: 1_000_000_000 },
					},
				});
			});
			await page.goto(`/?surface=inline&appearance=${appearance}`, {
				waitUntil: "domcontentloaded",
			});
			await controls(page).getByRole("button", { name: "Manage account", exact: true }).click();
			const surface = page.locator("[data-vegakey-account-surface]");
			const wallet = surface.getByRole("region", { name: "Devnet wallet" });
			await expect(wallet.getByLabel("1 SOL", { exact: true })).toBeVisible();
			const connections = wallet.getByRole("region", { name: "Account connections" });
			await expect(connections).toBeVisible();
			await expect(connections.getByText("Wallet address", { exact: true })).toBeVisible();
			await expect(connections.getByText("Passkey", { exact: true })).toBeVisible();
			await expect(connections.getByText("Not verified", { exact: true })).toBeVisible();
			await expect(connections.getByText("Used to sign in", { exact: true })).toHaveCount(0);
			await expect(connections.getByRole("button", { name: "Verify passkey" })).toBeVisible();
			const address = wallet.getByLabel(/^Wallet address:/);
			await expect(
				wallet.getByRole("button", { name: "Show full wallet address", exact: true }),
			).toHaveCount(0);
			const copy = wallet.getByRole("button", { name: "Copy wallet address", exact: true });
			const truncated = await address.textContent();
			await expect(address).toHaveAttribute("title", /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
			await expect(copy).not.toHaveAttribute("title");
			for (const button of [copy]) {
				const bounds = (await button.boundingBox())!;
				expect(bounds.width).toBeGreaterThanOrEqual(40);
				expect(bounds.height).toBeGreaterThanOrEqual(40);
				const glyph = button.locator("svg:not([data-vegakey-control-surface-svg])").first();
				const glyphBounds = (await glyph.boundingBox())!;
				expect(glyphBounds.width).toBeCloseTo(16);
				expect(glyphBounds.height).toBeCloseTo(16);
			}
			await expect(address).toHaveAttribute("title", /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
			const fullAddress = await address.getAttribute("title");
			expect(fullAddress).not.toBe(truncated);
			expect(await surface.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
				true,
			);
			await page.evaluate(() => {
				Object.defineProperty(navigator, "clipboard", {
					configurable: true,
					value: {
						writeText: async (value: string) => {
							(window as Window & { copiedWalletAddress?: string }).copiedWalletAddress = value;
						},
					},
				});
			});
			const beforeCopy = await copy.boundingBox();
			const beforeAddress = await address.boundingBox();
			const deposit = wallet.getByRole("button", { name: "Deposit", exact: true });
			const beforeDeposit = await deposit.boundingBox();
			await copy.click();
			const checkIcon = copy.locator('[data-vegakey-icon="check"]').locator("..");
			await expect(checkIcon).toHaveCSS("opacity", "1");
			await expect(checkIcon).toHaveCSS("transition-duration", "0s");
			await expect(copy.locator('[data-vegakey-icon="copy"]').locator("..")).toHaveCSS(
				"opacity",
				"0",
			);
			const feedback = wallet.getByRole("status").filter({ hasText: "Wallet address copied." });
			await expect(feedback).toHaveText("Wallet address copied.");
			expect(await feedback.evaluate((element) => getComputedStyle(element).position)).toBe(
				"absolute",
			);
			expect(
				await page.evaluate(
					() => (window as Window & { copiedWalletAddress?: string }).copiedWalletAddress,
				),
			).toBe(fullAddress);
			expect(await copy.boundingBox()).toEqual(beforeCopy);
			expect(await address.boundingBox()).toEqual(beforeAddress);
			expect(await deposit.boundingBox()).toEqual(beforeDeposit);
			await surface.screenshot({
				path: info.outputPath(`wallet-address-${appearance}-${width}.png`),
			});
			await expect(address).toHaveText(truncated!);
			await page.evaluate(() => {
				delete (window as Window & { copiedWalletAddress?: string }).copiedWalletAddress;
			});
			await copy.click();
			expect(
				await page.evaluate(
					() => (window as Window & { copiedWalletAddress?: string }).copiedWalletAddress,
				),
			).toBe(fullAddress);
		});
	}
}

for (const appearance of ["light", "dark"]) {
	for (const height of [600, 1000]) {
		for (const emailEnabled of [true, false]) {
			test(`keeps account geometry stable throughout modal opening in ${appearance} at ${height}px with email ${emailEnabled}`, async ({
				page,
			}, info) => {
				await page.setViewportSize({ width: 1440, height });
				await page.goto(`/?surface=inline&appearance=${appearance}&emailEnabled=${emailEnabled}`);
				for (let opening = 0; opening < 2; opening++) {
					await page.evaluate(() => {
						const frames: unknown[] = [];
						Object.assign(window, { accountOpeningFrames: frames });
						const observer = new MutationObserver(() => {
							const dialog = document.querySelector<HTMLDialogElement>(
								"[data-vegakey-account-dialog]",
							);
							if (!dialog?.open) return;
							observer.disconnect();
							let remaining = 30;
							const sample = () => {
								const elements = [
									dialog,
									...dialog.querySelectorAll<HTMLElement>("section, h1, input, button"),
								];
								frames.push(
									elements.map((element) => ({
										tag: element.tagName,
										text: element.textContent?.slice(0, 40),
										width: element.offsetWidth,
										height: element.offsetHeight,
										top: element.offsetTop,
										left: element.offsetLeft,
										surfaces: [
											...element.querySelectorAll<SVGElement>("[data-vegakey-control-surface-svg]"),
										].map((svg) => svg.getAttribute("viewBox")),
									})),
								);
								if (--remaining > 0) requestAnimationFrame(sample);
							};
							sample();
						});
						observer.observe(document.body, { childList: true, subtree: true });
					});
					await page.locator("[data-vegakey-account-launcher]").click();
					await expect
						.poll(() =>
							page.evaluate(
								() =>
									(window as unknown as Window & { accountOpeningFrames: unknown[] })
										.accountOpeningFrames.length,
							),
						)
						.toBe(30);
					const frames = await page.evaluate(
						() =>
							(window as unknown as Window & { accountOpeningFrames: unknown[] })
								.accountOpeningFrames,
					);
					await info.attach("opening-geometry", {
						body: JSON.stringify(frames, null, 2),
						contentType: "application/json",
					});
					expect(new Set(frames.map((frame) => JSON.stringify(frame))).size).toBe(1);
					await page.keyboard.press("Escape");
					await expect(page.getByRole("dialog", { name: "Account preview" })).toHaveCount(0);
				}
			});
		}
	}
}

test("keeps the opening panel opaque and allows immediate close and reopen", async ({ page }) => {
	await page.goto("/?surface=inline");
	const launcher = page.locator("[data-vegakey-account-launcher]");
	const dialog = page.getByRole("dialog", { name: "Account preview" });
	const shell = dialog.locator("[data-vegakey-account-dialog-shell]");
	await launcher.click();
	await expect(dialog).toBeVisible();
	const opening = await shell.evaluate((element) => {
		const animation = element.getAnimations()[0]!;
		animation.pause();
		animation.currentTime = 100;
		return {
			opacity: getComputedStyle(element).opacity,
			transform: getComputedStyle(element).transform,
			hostOpacity: getComputedStyle(element.parentElement!).opacity,
			hostTransform: getComputedStyle(element.parentElement!).transform,
		};
	});
	expect(opening.opacity).toBe("1");
	expect(opening.hostOpacity).toBe("1");
	expect(opening.hostTransform).toBe("none");
	expect(opening.transform).not.toBe("none");
	const closedImmediately = await dialog.evaluate((element) => {
		const oldDialog = element as HTMLDialogElement;
		oldDialog.querySelector<HTMLButtonElement>('[aria-label="Close account"]')!.click();
		const hidden = !oldDialog.open;
		document.querySelector<HTMLButtonElement>("[data-vegakey-account-launcher]")!.click();
		return hidden;
	});
	expect(closedImmediately).toBe(true);
	await expect(dialog).toHaveCount(1);
	await expect(dialog).toHaveJSProperty("open", true);
	// Let the previous dialog's queued native close event fire before checking its successor.
	await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
	await expect(dialog).toHaveJSProperty("open", true);
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await expect(launcher).toBeFocused();
	await page.emulateMedia({ reducedMotion: "reduce" });
	await launcher.click();
	await expect(shell).toHaveCSS("animation-name", "none");
	await expect(shell).toHaveCSS("opacity", "1");
});

const controls = (page: import("@playwright/test").Page) =>
	page.getByRole("complementary", { name: "Account configuration" });

test("uses the shared glass toast for reset and code-copy feedback", async ({ page }) => {
	await page.route("**/api/v1/account/sign-out", (route) =>
		route.fulfill({ json: { status: true } }),
	);
	await mockAuthenticatedPages(page, false);
	await page.goto("/", { waitUntil: "domcontentloaded" });
	const reset = controls(page).getByRole("button", { name: "Reset passkey demo", exact: true });
	const before = await reset.boundingBox();
	await reset.click();
	const resetToast = page.locator('[data-sonner-toast][data-type="success"]');
	await expect(resetToast).toContainText("Demo reset.");
	await expect(resetToast).toContainText("You're signed out.");
	await expect(resetToast).toContainText("Your saved passkey stays");
	await expect(resetToast.locator("[data-description]")).toHaveCSS("line-height", "16px");
	await expect(controls(page).getByText("Demo reset.", { exact: true })).toHaveCount(0);
	await expect.poll(() => reset.boundingBox()).toEqual(before);
	await reset.click();
	await expect(resetToast).toHaveCount(1);
	await resetToast.getByRole("button", { name: "Close notification" }).click();
	await expect(resetToast).toHaveCount(0);
	await page.evaluate(() =>
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText: async () => {} },
		}),
	);
	const integration = page.getByRole("complementary", {
		name: "Account SDK examples",
	});
	await integration.getByRole("button", { name: "Copy", exact: true }).click();
	await expect(page.locator("[data-sonner-toast]")).toContainText("SDK example copied.");
	await page.evaluate(() =>
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: async () => {
					throw new Error("Clipboard unavailable");
				},
			},
		}),
	);
	await integration.getByRole("button", { name: "Copied", exact: true }).click();
	await expect(page.locator('[data-sonner-toast][data-type="error"]')).toContainText(
		"Couldn't copy the example.",
	);
	await expect(integration.getByText("Couldn't copy the example.", { exact: true })).toHaveCount(0);
});

test("keeps the shared toast compact on mobile", async ({ page }) => {
	// The local annotation toolbar overlaps the toast close button at this viewport.
	await page.route("**/src/local-agentation.tsx*", (route) =>
		route.fulfill({
			contentType: "application/javascript",
			body: "export default function LocalAgentation() { return null; }",
		}),
	);
	await page.route("**/api/v1/account/sign-out", (route) =>
		route.fulfill({ json: { status: true } }),
	);
	await mockAuthenticatedPages(page, false);
	await page.setViewportSize({ width: 375, height: 667 });
	await page.goto("/", { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "Open playground menu", exact: true }).click();
	await controls(page).getByRole("button", { name: "Reset passkey demo", exact: true }).click();
	await page.getByRole("button", { name: "Close menu", exact: true }).click();
	const toast = page.locator("[data-sonner-toast]");
	await expect(toast).toContainText("Your saved passkey stays");
	await expect(toast.locator("[data-description]")).toHaveCSS("line-height", "16px");
	const bounds = await toast.boundingBox();
	expect(bounds).not.toBeNull();
	expect(bounds!.x).toBe(16);
	expect(bounds!.width).toBe(343);
	expect(bounds!.height).toBeLessThan(112);
	await toast.getByRole("button", { name: "Close notification" }).click();
	await expect(toast).toHaveCount(0);
});

test("separates the sign-in experience from direct SDK pages", async ({ page }) => {
	const pages = [
		["sign-in", "Sign in", "Sign in to Vegakey Playground"],
		["sign-in-review", "Passkey approval", "Authorize this app"],
		["email-review", "Email approval", "Authorize this app"],
		["payment-request", "Payment request", "Payment request"],
		["payment-ready", "Payment ready", "Payment request"],
		["deposit", "Deposit", "Deposit"],
		["receive", "Receive funds", "Receive funds"],
		["account", "Manage account", "Your account"],
		["agent-access", "Connect agent", "Connect an agent"],
	] as const;
	await page.goto("/?surface=inline", { waitUntil: "domcontentloaded" });
	const experiences = controls(page)
		.getByRole("button", { name: "Experiences", exact: true })
		.locator("..");
	const pageOptions = controls(page)
		.getByRole("button", { name: "Pages", exact: true })
		.locator("..");
	await expect(
		experiences.locator("button[aria-pressed]:not([data-vegakey-pill-option])"),
	).toHaveText(["Sign in"]);
	await expect(pageOptions.locator("button[aria-pressed]")).toHaveText(
		pages.slice(1).map(([, label]) => label),
	);
	for (const [id, label, heading] of pages) {
		await mockAuthenticatedPages(page, id !== "sign-in");
		await page.goto("/?surface=inline");
		await controls(page).getByRole("button", { name: label, exact: true }).click();
		await expect(
			controls(page).locator('button[aria-pressed="true"]:not([data-vegakey-pill-option])'),
		).toHaveCount(1);
		await expect(
			page
				.locator("dt")
				.filter({ hasText: id === "sign-in" ? /^Experience$/ : /^Page$/ })
				.locator("..")
				.getByRole("definition"),
		).toHaveText(label);
		if (id === "sign-in") await page.locator("[data-vegakey-account-launcher]").click();
		const dialog = page.getByRole("dialog", { name: "Account preview" });
		await expect(dialog.getByRole("heading", { name: heading, exact: true })).toBeVisible();
		await expect(page.locator("[data-vegakey-account-launcher]")).toHaveText(
			id === "sign-in" ? "Sign in" : "Sign out",
		);

		await expect(page.getByTestId("account-code-panel")).not.toContainText("demonstrator");
		await page.keyboard.press("Escape");
	}
	for (const [mode, , heading] of pages) {
		await mockAuthenticatedPages(page, mode !== "sign-in");
		await page.goto(`/popup?mode=${mode}`, { waitUntil: "domcontentloaded" });
		await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
	}
	await mockAuthenticatedPages(page, false);
	for (const url of ["/?experience=sign-up&surface=inline", "/popup?mode=sign-up"]) {
		await page.goto(url, { waitUntil: "domcontentloaded" });
		if (url.startsWith("/?")) await page.locator("[data-vegakey-account-launcher]").click();
		await expect(
			page.getByRole("heading", { name: "Sign in to Vegakey Playground", exact: true }),
		).toBeVisible();
		await expect(page.getByRole("heading", { name: "Create an account", exact: true })).toHaveCount(
			0,
		);
	}
});

for (const appearance of ["light", "dark"]) {
	test(`payment request supports funding and blocks an unavailable wallet in ${appearance} mode`, async ({
		page,
	}) => {
		await mockAuthenticatedPages(page);
		await page.setViewportSize({ width: 375, height: 667 });
		await page.goto(`/popup?mode=payment-request&appearance=${appearance}&device=mobile`, {
			waitUntil: "domcontentloaded",
		});
		await expect(page.getByRole("heading", { name: "Payment request" })).toBeVisible();
		await expect(page.getByText("0.12 SOL", { exact: true })).toBeVisible();
		await expect(page.getByText("Incinerator transfer", { exact: true })).toBeVisible();
		await page.getByRole("button", { name: "Deposit", exact: true }).click();
		await expect(page.getByRole("heading", { name: "Deposit", exact: true })).toBeVisible();
		await page.getByRole("button", { name: "Skip for now" }).click();
		await expect(page.getByRole("button", { name: "Reject", exact: true })).toBeVisible();
		await page.goto(`/popup?mode=payment-ready&appearance=${appearance}&device=mobile`, {
			waitUntil: "domcontentloaded",
		});
		await page.getByRole("button", { name: "Pay 0.12 SOL", exact: true }).click();
		await expect(
			page
				.getByRole("alert")
				.filter({ hasText: /wallet.*unavailable/i })
				.first(),
		).toBeVisible();
		await expect(page.getByText("Payment preview complete. No funds were sent.")).toHaveCount(0);
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
			true,
		);
	});
}

for (const presentation of ["inline", "popup"] as const) {
	for (const appearance of ["light", "dark"]) {
		test(`payment actions clear the banner in ${appearance} ${presentation} surfaces`, async ({
			page,
		}) => {
			await mockAuthenticatedPages(page);
			await page.emulateMedia({ reducedMotion: "reduce" });
			for (const viewport of [
				{ width: 416, height: 720 },
				{ width: 375, height: 480 },
				{ width: 320, height: 480 },
			]) {
				await page.setViewportSize(viewport);
				for (const [mode, label, action] of [
					["payment-request", "Payment request", "Deposit"],
					["payment-ready", "Payment ready", "Pay 0.12 SOL"],
				] as const) {
					if (presentation === "popup") {
						await page.goto(`/popup?mode=${mode}&appearance=${appearance}`, {
							waitUntil: "domcontentloaded",
						});
					} else {
						await page.goto(`/?surface=inline&appearance=${appearance}`, {
							waitUntil: "domcontentloaded",
						});
						await controls(page).getByRole("button", { name: label, exact: true }).click();
					}
					const surface = page.locator("[data-vegakey-account-surface]");
					const content = surface.locator("[data-vegakey-account-content]");
					const primary = surface.getByRole("button", { name: action, exact: true });
					await expect(primary).toBeVisible();
					await page.evaluate(() => document.fonts.ready);
					expect(await content.evaluate((node) => node.scrollHeight <= node.clientHeight)).toBe(
						true,
					);
					await expect(content).toHaveCSS("overflow-y", "auto");
					const legal = surface.locator("[data-vegakey-account-legal]");
					const inset = await legal
						.locator("..")
						.evaluate((node) => Number.parseFloat(getComputedStyle(node).paddingTop));
					expect(inset).toBeGreaterThanOrEqual(16);
					const banner = await surface.locator("[data-vegakey-network-banner]").boundingBox();
					for (const button of [
						primary,
						surface.getByRole("button", { name: "Reject", exact: true }),
					]) {
						const bounds = (await button.boundingBox())!;
						expect(bounds.height).toBe(48);
						expect(banner!.y - bounds.y - bounds.height).toBeGreaterThanOrEqual(inset);
					}
					await expect(surface.getByText(/to pay this request/)).toHaveCount(0);
				}
			}
		});
	}
}

for (const presentation of ["inline", "popup"] as const) {
	test(`keeps every SDK page reachable in ${presentation} surfaces`, async ({ page }) => {
		test.setTimeout(60_000);
		await page.emulateMedia({ reducedMotion: "reduce" });
		await page.route("**/__vegakey/devnet/rpc", async (route) => {
			const request = route.request().postDataJSON();
			await route.fulfill({
				json: {
					jsonrpc: "2.0",
					id: request.id,
					result:
						request.method === "getGenesisHash"
							? "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"
							: { context: { slot: 1 }, value: 0 },
				},
			});
		});
		for (const viewport of [
			{ width: 1280, height: 800 },
			{ width: 416, height: 720 },
			{ width: 375, height: 480 },
			{ width: 320, height: 480 },
		]) {
			await page.setViewportSize(viewport);
			let legalOffset: number | undefined;
			for (const [mode, label] of [
				["sign-in", "Sign in"],
				["sign-in-review", "Passkey approval"],
				["email-review", "Email approval"],
				["payment-request", "Payment request"],
				["payment-ready", "Payment ready"],
				["deposit", "Deposit"],
				["receive", "Receive funds"],
				["account", "Manage account"],
				["agent-access", "Connect agent"],
			] as const) {
				await mockAuthenticatedPages(page, mode !== "sign-in");
				if (presentation === "popup")
					await page.goto(`/popup?mode=${mode}`, { waitUntil: "domcontentloaded" });
				else {
					await page.goto("/?surface=inline", { waitUntil: "domcontentloaded" });
					if (mode === "sign-in") await page.locator("[data-vegakey-account-launcher]").click();
					else {
						if (viewport.width <= 720)
							await page.getByRole("button", { name: "Open playground menu", exact: true }).click();
						await controls(page).getByRole("button", { name: label, exact: true }).click();
					}
				}
				const surface = page.locator("[data-vegakey-account-surface]");
				await expect(surface).toBeVisible();
				await expect(surface.locator("header [data-vegakey-requesting-website]")).toBeVisible();
				if (presentation === "inline" && viewport.width <= 560) {
					const dialog = page.getByRole("dialog", { name: "Account preview" });
					await expect(dialog).toHaveAttribute("data-presentation", "drawer");
					const bounds = (await dialog.boundingBox())!;
					expect(bounds.x).toBe(0);
					expect(bounds.width).toBe(viewport.width);
					expect(bounds.y + bounds.height).toBe(viewport.height);
					await expect(surface).toHaveCSS("border-bottom-left-radius", "0px");
					await expect(surface).toHaveCSS("border-bottom-right-radius", "0px");
				}
				await page.evaluate(() => document.fonts.ready);
				const content = surface.locator("[data-vegakey-account-content]");
				await expect(content).toHaveCSS("overflow-y", "auto");
				if (viewport.height >= 720)
					await expect
						.poll(() => content.evaluate((node) => node.scrollHeight - node.clientHeight), {
							message: `${mode} at ${viewport.width}×${viewport.height}`,
						})
						.toBeLessThanOrEqual(1);
				const banner = (await surface.locator("[data-vegakey-network-banner]").boundingBox())!;
				const legal = surface.locator("[data-vegakey-account-legal]");
				await expect(legal).toHaveText("By continuing, you agree to our Terms and Privacy Policy.");
				await expect(legal).toBeInViewport();
				const legalBounds = (await legal.boundingBox())!;
				expect(legalBounds.height).toBe(32);
				expect(banner.y - legalBounds.y - legalBounds.height).toBe(16);
				const surfaceBounds = (await surface.boundingBox())!;
				const offset = legalBounds.y - surfaceBounds.y;
				legalOffset ??= offset;
				expect(offset, `${mode} uses the shared footer position`).toBe(legalOffset);
				await expect(content.locator("[data-vegakey-account-legal]")).toHaveCount(0);
				for (const button of await surface.getByRole("button").all()) {
					if (!(await button.isVisible())) continue;
					await button.scrollIntoViewIfNeeded();
					await expect(button).toBeInViewport();
					const bounds = (await button.boundingBox())!;
					if (!bounds) continue;
					expect(
						bounds.y + bounds.height,
						`${mode} button clears legal footer`,
					).toBeLessThanOrEqual(legalBounds.y);
				}
				if (mode === "receive") {
					await expect(surface.getByRole("button", { name: "Done", exact: true })).toBeInViewport();
					const done = (await surface
						.getByRole("button", { name: "Done", exact: true })
						.boundingBox())!;
					const inset = await content.evaluate((node) =>
						Number.parseFloat(getComputedStyle(node).paddingBottom),
					);
					expect(banner.y - done.y - done.height).toBeGreaterThanOrEqual(inset);
					await expect(surface.getByRole("heading", { name: "Receive funds" })).toBeVisible();
				}
			}
		}
	});
}

for (const color of ["white", "glass"]) {
	test(`keeps the signed-out ${color} launcher stable while SDK pages are unavailable`, async ({
		page,
	}) => {
		await page.goto(`/?surface=inline&experience=account&color=${color}`);
		await page.evaluate(() => document.fonts.ready);
		const launcher = page.locator("[data-vegakey-account-launcher]");
		await expect(launcher).toHaveAttribute("aria-busy", "false");
		await expect(launcher).toHaveText("Sign in");
		await expect
			.poll(() => launcher.evaluate((button) => getComputedStyle(button).transform))
			.toBe("none");
		const initial = (await launcher.boundingBox())!;
		for (const label of [
			"Manage account",
			"Connect agent",
			"Passkey approval",
			"Email approval",
			"Deposit",
		] as const) {
			await expect(controls(page).getByRole("button", { name: label, exact: true })).toBeDisabled();
			const dialog = page.getByRole("dialog", { name: "Account preview" });
			await expect(dialog).toHaveCount(0);
			await expect(launcher).toHaveText("Sign in");
			await expect(launcher).toHaveAccessibleName("Open sign in in this page");
			await expect(launcher.locator("[data-vegakey-launcher-label-state]")).toHaveCount(1);
			const bounds = (await launcher.boundingBox())!;
			expect(bounds.width).toBeCloseTo(initial.width, 1);
			expect(bounds.height).toBeCloseTo(initial.height, 1);
			await page.keyboard.press("Escape");
		}
		await launcher.click();
		await expect(
			page.getByRole("heading", { name: "Sign in to Vegakey Playground", exact: true }),
		).toBeVisible();
	});
}

const waitForAccountOpening = (page: import("@playwright/test").Page) =>
	page.locator("[data-vegakey-account-dialog-shell]").evaluate(async (element) => {
		await Promise.all(
			element
				.getAnimations({ subtree: true })
				.filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().iterations))
				.map((animation) => animation.finished),
		);
	});

test("preserves the button workbench with configuration and integration rails", async ({
	page,
}) => {
	await page.goto("/", { waitUntil: "domcontentloaded" });
	await expect(controls(page)).toBeVisible();
	await expect(page.getByRole("button", { name: /Use .* preview appearance/ })).toHaveCount(0);
	const device = page.getByRole("group", { name: "Preview device", exact: true });
	await expect(device.getByRole("button", { name: "Desktop", exact: true })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await expect(page.locator("[data-vegakey-account-launcher]")).toBeVisible();
	await expect(page.locator("[data-vegakey-account-launcher]")).toHaveAttribute(
		"data-vegakey-launcher-material",
		"glass",
	);
	await expect(page.locator("[data-vegakey-liquid-glass]")).toBeVisible();
	await expect(page.locator(".portal-brand [data-vegakey-world-mark]")).toHaveCSS(
		"color",
		"rgb(255, 255, 255)",
	);
	await expect(
		controls(page).locator("button[aria-pressed]:not([data-vegakey-pill-option])"),
	).toHaveText([
		"Sign in",
		"Passkey approval",
		"Email approval",
		"Payment request",
		"Payment ready",
		"Deposit",
		"Receive funds",
		"Manage account",
		"Connect agent",
	]);
	expect(
		await controls(page)
			.locator("button[aria-pressed]:not([data-vegakey-pill-option])")
			.evaluateAll((buttons) =>
				buttons.map((button) =>
					button.querySelector("[data-central-icon]")?.getAttribute("data-central-icon"),
				),
			),
	).toEqual([
		"IconKey1",
		"IconFingerPrint1",
		"IconEmail1",
		"IconCreditCard1",
		"IconCreditCard1",
		"IconImport",
		"IconQrCode",
		"IconUser",
		"IconRobot3",
	]);
	await expect(page.locator("[data-testid=account-preview-frame] img")).toHaveCount(0);
	await expect(page.getByRole("complementary", { name: "Account SDK examples" })).toBeVisible();
	await expect(page.getByTestId("account-preview-frame")).toHaveAttribute(
		"data-appearance",
		"light",
	);
	await expect(page.locator("[data-vegakey-account-surface]")).toHaveCount(0);
	const frame = (await page.getByTestId("account-preview-frame").boundingBox())!;
	const button = (await page.locator("[data-vegakey-account-launcher]").boundingBox())!;
	expect(button.x).toBeGreaterThan(frame.x);
	expect(button.x + button.width).toBeLessThan(frame.x + frame.width);
	await device.getByRole("button", { name: "Mobile", exact: true }).click();
	await expect(page.getByTestId("account-preview-frame")).toHaveAttribute("data-device", "mobile");
	await expect(device.getByRole("button", { name: "Mobile", exact: true })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	const mobileFrame = (await page.getByTestId("account-preview-frame").boundingBox())!;
	expect(mobileFrame.width).toBeLessThan(frame.width);
	await page.locator("[data-vegakey-account-launcher]").click();
	await expect(page.getByRole("dialog", { name: "Account preview" })).toHaveAttribute(
		"data-presentation",
		"drawer",
	);
	await page.keyboard.press("Escape");
	await device.getByRole("button", { name: "Desktop", exact: true }).click();
	await expect(page.getByRole("navigation", { name: "Developer portal" })).toHaveCount(0);
	await expect(page.locator(".portal-version")).toHaveCount(0);
	await controls(page).getByRole("button", { name: "Button", exact: true }).click();
	await expect(
		controls(page)
			.getByRole("group", { name: "Button corners" })
			.getByRole("button", { name: "XXL", exact: true }),
	).toHaveAttribute("aria-pressed", "true");
	await page.getByRole("tab", { name: "React", exact: true }).click();
	await expect(page.getByTestId("account-code-panel")).toContainText('radius: "pill"');
	await expect(page.getByTestId("account-code-panel")).toContainText('material: "glass"');
});

test("keeps the launcher and header monochrome with standard launcher hover feedback", async ({
	page,
}) => {
	await page.goto("/?color=white");
	const launcher = page.locator("[data-vegakey-account-launcher]");
	const mark = launcher.locator("[data-vegakey-world-mark]");
	await expect(mark).toBeVisible();
	await expect(launcher.locator("[data-vegakey-rainbow-mark]")).toHaveCount(0);
	const brand = page.locator(".portal-brand");
	const headerMark = brand.locator("[data-vegakey-world-mark]");
	await expect(headerMark).toBeVisible();
	for (const reducedMotion of ["no-preference", "reduce"] as const) {
		await page.emulateMedia({ reducedMotion });
		await brand.locator("[data-vegakey-brand-wordmark]").hover();
		await page.mouse.move(0, 0);
		await brand.focus();
		await expect(brand.locator("[data-vegakey-rainbow-mark]")).toHaveCount(0);
		await expect(headerMark).toHaveCSS("color", "rgb(255, 255, 255)");
		await expect(headerMark).toHaveCSS("animation-name", "none");
	}
	const background = await launcher.evaluate(
		(element) => getComputedStyle(element).backgroundColor,
	);
	const color = await mark.evaluate((element) => getComputedStyle(element).color);
	await expect(mark).not.toHaveAttribute("data-vegakey-hover-spin");
	await launcher.hover();
	await expect(launcher).not.toHaveCSS("background-color", background);
	await expect(mark).toHaveCSS("transform", "none");
	expect(await mark.evaluate((element) => element.getAnimations().length)).toBe(0);
	await expect(mark).toHaveCSS("color", color);
	await expect(launcher.locator("[data-vegakey-rainbow-mark]")).toHaveCount(0);
	await launcher.focus();
	await expect(launcher.locator("[data-vegakey-rainbow-mark]")).toHaveCount(0);
});

const sampleFlowerTransition = async (mark: import("@playwright/test").Locator) => {
	await expect
		.poll(() =>
			mark.evaluate((element) => {
				const transition = element
					.getAnimations()
					.find(
						(animation) =>
							animation instanceof CSSTransition && animation.transitionProperty === "transform",
					);
				if (!transition) return null;
				transition.pause();
				transition.currentTime = 250;
				return {
					duration: transition.effect?.getTiming().duration,
					easing: getComputedStyle(element).transitionTimingFunction,
					rotated: !new DOMMatrixReadOnly(getComputedStyle(element).transform).isIdentity,
				};
			}),
		)
		.toEqual({
			duration: 500,
			easing: "cubic-bezier(0.34, 1.36, 0.64, 1)",
			rotated: true,
		});
};

const finishFlowerTransition = async (mark: import("@playwright/test").Locator) => {
	await mark.evaluate((element) => {
		for (const animation of element.getAnimations()) animation.finish();
	});
	await expect
		.poll(() =>
			mark.evaluate((element) => ({
				animations: element.getAnimations().length,
				identity: new DOMMatrixReadOnly(getComputedStyle(element).transform).isIdentity,
			})),
		)
		.toEqual({ animations: 0, identity: true });
};

test("spins only header flowers on hover and returns when interrupted in the workbench, modal and popup", async ({
	page,
}) => {
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.goto("/?surface=inline");
	const brand = page.locator(".portal-brand");
	const headerMark = brand.locator("[data-vegakey-world-mark]");
	await brand.locator("[data-vegakey-brand-wordmark]").hover();
	expect(await headerMark.evaluate((element) => element.getAnimations().length)).toBe(0);
	await expect(headerMark).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)");
	for (const presentation of ["workbench", "modal", "popup"] as const) {
		if (presentation === "modal") {
			await page.locator("[data-vegakey-account-launcher]").click();
			await waitForAccountOpening(page);
		} else if (presentation === "popup") {
			await page.goto("/popup");
		}
		const mark =
			presentation === "workbench"
				? headerMark
				: page.locator("[data-vegakey-account-surface] header [data-vegakey-world-mark]");
		await expect(mark).toHaveAttribute("data-vegakey-hover-spin", "");
		const color = await mark.evaluate((element) => getComputedStyle(element).color);
		await mark.hover();
		await sampleFlowerTransition(mark);
		await expect(mark).toHaveCSS("color", color);
		await page.mouse.move(0, 0);
		await sampleFlowerTransition(mark);
		await finishFlowerTransition(mark);
		await mark.hover();
		await sampleFlowerTransition(mark);
		await finishFlowerTransition(mark);
		await expect(mark).toHaveCSS("color", color);
	}
});

test("keeps header flowers still for keyboard focus and reduced motion", async ({ page }) => {
	for (const reducedMotion of ["no-preference", "reduce"] as const) {
		await page.emulateMedia({ reducedMotion });
		await page.goto("/?surface=inline");
		await page.mouse.move(0, 0);
		const brand = page.locator(".portal-brand");
		await page.keyboard.press("Tab");
		await brand.focus();
		await expect(brand).toBeFocused();
		for (const presentation of ["workbench", "modal", "popup"] as const) {
			if (presentation === "modal") {
				await page.locator("[data-vegakey-account-launcher]").focus();
				await page.keyboard.press("Enter");
				await waitForAccountOpening(page);
			} else if (presentation === "popup") {
				await page.goto("/popup");
				await page.keyboard.press("Tab");
			}
			const mark = page.locator(
				presentation === "workbench"
					? ".portal-brand [data-vegakey-world-mark]"
					: "[data-vegakey-account-surface] header [data-vegakey-world-mark]",
			);
			if (reducedMotion === "reduce") await mark.hover();
			expect(
				await mark.evaluate((element) => ({
					animations: element.getAnimations().length,
					identity: new DOMMatrixReadOnly(getComputedStyle(element).transform).isIdentity,
				})),
			).toEqual({ animations: 0, identity: true });
			await page.mouse.move(0, 0);
		}
	}
});

test("keeps header flowers still on touch devices", async ({ browser, baseURL }) => {
	if (!baseURL) throw new Error("The account browser tests require a base URL.");
	const context = await browser.newContext({ baseURL: baseURL!, hasTouch: true, isMobile: true });
	try {
		const page = await context.newPage();
		await page.emulateMedia({ reducedMotion: "no-preference" });
		for (const path of ["/?surface=inline", "/popup"]) {
			await page.goto(path);
			if (path !== "/popup") {
				await page.locator(".portal-brand [data-vegakey-world-mark]").hover();
				await page.locator("[data-vegakey-account-launcher]").tap();
				await waitForAccountOpening(page);
			}
			const mark = page.locator("[data-vegakey-account-surface] header [data-vegakey-world-mark]");
			await mark.hover();
			expect(
				await mark.evaluate((element) => ({
					fineHover: matchMedia("(hover: hover) and (pointer: fine)").matches,
					animations: element.getAnimations().length,
					identity: new DOMMatrixReadOnly(getComputedStyle(element).transform).isIdentity,
				})),
			).toEqual({ fineHover: false, animations: 0, identity: true });
		}
	} finally {
		await context.close();
	}
});

test("keeps gray pill selections readable on hover in both themes", async ({ page }) => {
	await page.goto("/");
	await controls(page).getByRole("button", { name: "Appearance", exact: true }).click();
	for (const theme of ["dark", "light"] as const) {
		await page
			.locator("#renderer")
			.evaluate((element, value) => element.setAttribute("data-vegakey-theme", value), theme);
		const groups = page.locator("[data-vegakey-pill-switcher]:visible");
		for (const group of await groups.all()) {
			const active = group.locator("[data-vegakey-pill-active]");
			const color = theme === "dark" ? "rgb(250, 250, 250)" : "rgb(10, 10, 10)";
			await expect(group.locator(":scope > span")).toHaveCSS(
				"background-color",
				theme === "dark" ? "rgb(33, 33, 33)" : "rgb(244, 244, 245)",
			);
			await expect(active).toHaveCSS("color", color);
			await active.hover();
			await expect(active).toHaveCSS("color", color);
		}
	}
});

test("previews button colors with keyboard selection and restores URL configuration", async ({
	page,
}) => {
	await page.goto("/?color=unknown");
	const launcher = page.locator("[data-vegakey-account-launcher]");
	await expect(launcher).toHaveAttribute("data-vegakey-launcher-material", "glass");
	await controls(page).getByRole("button", { name: "Appearance", exact: true }).click();
	const palette = controls(page).getByRole("group", { name: /Button color/ });
	await expect(palette.getByRole("radio", { name: "Glass", exact: true })).toBeChecked();
	await palette.getByRole("radio", { name: "Vegakey blue", exact: true }).check();
	await expect(launcher).toHaveCSS("background-color", "rgb(7, 53, 181)");
	await expect(launcher).toHaveCSS("color", "rgb(255, 255, 255)");
	await page.keyboard.press("ArrowRight");
	await expect(palette.getByRole("radio", { name: "Sand", exact: true })).toBeChecked();
	await expect(launcher).toHaveCSS("color", "rgb(10, 10, 10)");
	await page.getByRole("tab", { name: "React", exact: true }).click();
	await expect(page.getByTestId("account-code-panel")).toContainText(
		'ctaColor: "oklch(0.65 0.075 80)"',
	);
	const fill = await launcher.evaluate((element) => getComputedStyle(element).backgroundColor);
	await page.goto("/?color=sand");
	await expect(launcher).toHaveCSS("background-color", fill);
	await controls(page).getByRole("button", { name: "Appearance", exact: true }).click();
	await expect(palette.getByRole("radio", { name: "Sand", exact: true })).toBeChecked();
});

for (const preset of [
	{ id: "glass", label: "Glass", material: "glass", fill: null },
	{ id: "gray", label: "Grey", material: "flat", fill: "rgb(108, 108, 108)" },
	{ id: "black", label: "Black", material: "flat", fill: "rgb(10, 10, 10)" },
] as const) {
	test(`configures and restores the ${preset.label} launcher material from the URL`, async ({
		page,
	}) => {
		await page.goto("/?color=white&variant=outline");
		const launcher = page.locator("[data-vegakey-account-launcher]");
		const appearance = controls(page).getByRole("button", { name: "Appearance", exact: true });
		await appearance.click();
		const choice = controls(page).getByRole("radio", { name: preset.label, exact: true });
		await choice.check();
		await expect(choice).toBeChecked();
		await page.getByRole("tab", { name: "React", exact: true }).click();
		await expect(page.getByTestId("account-code-panel")).toContainText(
			`material: "${preset.material}"`,
		);
		await expect(page.getByTestId("account-code-panel")).toContainText('variant: "solid"');
		if (preset.fill) await expect(launcher).toHaveCSS("background-color", preset.fill);
		else {
			await expect(launcher).toHaveAttribute("data-vegakey-launcher-material", "glass");
			await expect(launcher.locator("[data-vegakey-liquid-glass]")).not.toHaveCSS(
				"backdrop-filter",
				"none",
			);
		}
		await expect(launcher).toHaveCSS("color", "rgb(255, 255, 255)");
		await page.goto(`/?color=${preset.id}&variant=outline`);
		await appearance.click();
		await expect(choice).toBeChecked();
		if (preset.fill) await expect(launcher).toHaveCSS("background-color", preset.fill);
		else {
			await expect(launcher).toHaveAttribute("data-vegakey-launcher-material", "glass");
			await expect(launcher.locator("[data-vegakey-liquid-glass]")).not.toHaveCSS(
				"backdrop-filter",
				"none",
			);
		}
		await page.getByRole("tab", { name: "React", exact: true }).click();
		await expect(page.getByTestId("account-code-panel")).toContainText(
			`material: "${preset.material}"`,
		);
		await expect(launcher).toHaveAttribute("data-vegakey-launcher-material", preset.material);
		if (preset.id === "glass") {
			await controls(page).getByRole("button", { name: "Popup", exact: true }).click();
			const popupPromise = page.waitForEvent("popup");
			await launcher.click();
			const popup = await popupPromise;
			await expect(launcher).toHaveText("Press to find window");
			await expect(launcher).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
			await expect(launcher).toHaveCSS("color", "rgb(255, 255, 255)");
			await expect(launcher.locator("[data-vegakey-liquid-glass]")).toHaveClass(/lg-glass/);
			await expect(launcher.locator("[data-vegakey-liquid-glass]")).toHaveAttribute("data-rim", "");
			await expect(launcher.locator("[data-vegakey-liquid-glass]")).not.toHaveCSS(
				"backdrop-filter",
				"none",
			);
			await popup.close();
		}
		if (preset.id === "black") {
			await expect(launcher.locator("[data-vegakey-amicro-glow]")).toHaveCount(0);
			for (const state of ["rest", "hover", "focus"] as const) {
				if (state === "hover") await launcher.hover();
				if (state === "focus") {
					await page.mouse.move(0, 0);
					await launcher.focus();
				}
				await expect(launcher).toHaveCSS("box-shadow", "none");
				await expect(launcher).toHaveCSS("background-image", "none");
				if (state !== "hover") await expect(launcher).toHaveCSS("background-color", preset.fill);
			}
		}
	});
}

test("previews text weights in the launcher and React example and restores URL configuration", async ({
	page,
}) => {
	await page.goto("/");
	const launcher = page.locator("[data-vegakey-account-launcher]");
	await expect(launcher).toHaveCSS("font-weight", "500");
	await controls(page).getByRole("button", { name: "Button", exact: true }).click();
	const weight = controls(page).getByRole("group", { name: "Text weight", exact: true });
	await expect(weight.getByRole("button")).toHaveText(["Regular", "Medium", "Semibold", "Bold"]);
	await expect(weight.getByRole("button", { name: "Medium", exact: true })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await page.getByRole("tab", { name: "React", exact: true }).click();
	for (const [label, value] of [
		["Regular", 400],
		["Medium", 500],
		["Semibold", 600],
		["Bold", 700],
	] as const) {
		const option = weight.getByRole("button", { name: label, exact: true });
		await option.click();
		await expect(option).toHaveAttribute("aria-pressed", "true");
		await expect(weight.getByRole("button", { pressed: true })).toHaveCount(1);
		await expect(launcher).toHaveCSS("font-weight", String(value));
		await expect(page.getByTestId("account-code-panel")).toContainText(`fontWeight: ${value},`);
	}
	await page.goto("/?fontWeight=700");
	await expect(launcher).toHaveCSS("font-weight", "700");
	await controls(page).getByRole("button", { name: "Button", exact: true }).click();
	await expect(weight.getByRole("button", { name: "Bold", exact: true })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await page.getByRole("tab", { name: "React", exact: true }).click();
	await expect(page.getByTestId("account-code-panel")).toContainText("fontWeight: 700,");
});

for (const [presentation, appearance] of [
	["inline", "light"],
	["popup", "dark"],
] as const) {
	test(`uses fixed typography in the ${appearance} ${presentation} preview`, async ({ page }) => {
		await page.emulateMedia({ reducedMotion: "reduce" });
		await page.goto(`/?surface=${presentation}&appearance=${appearance}&fontRoundness=100`);
		const launcher = page.locator("[data-vegakey-account-launcher]");
		await expect(launcher).toHaveCSS("font-variation-settings", '"ROND" 50');
		await controls(page).getByRole("button", { name: "Appearance", exact: true }).click();
		await expect(controls(page).getByRole("slider", { name: "Text roundness" })).toHaveCount(0);
		await expect(page.getByTestId("account-code-panel")).not.toContainText("fontRoundness");
		let accountPage = page;
		if (presentation === "popup") {
			const opened = page.waitForEvent("popup");
			await launcher.click();
			accountPage = await opened;
			expect(new URL(accountPage.url()).searchParams.has("fontRoundness")).toBe(false);
		} else await launcher.click();
		const account = accountPage.locator("[data-vegakey-account-surface]");
		for (const element of [
			account.getByRole("heading").first(),
			account.getByRole("textbox", { name: "Email address" }),
			account.getByRole("button", { name: "Continue with email" }),
			account.getByRole("button", { name: "Continue with passkey" }),
		]) {
			await expect(element).toHaveCSS("font-variation-settings", '"ROND" 50');
		}
		if (presentation === "popup") await accountPage.close();
		await page.goto("/popup?fontRoundness=0");
		await expect(page.getByRole("button", { name: "Continue with passkey" })).toHaveCSS(
			"font-variation-settings",
			'"ROND" 50',
		);
	});
}

test("restores the launcher icon choice from the URL and keeps icon-only mode usable", async ({
	page,
}) => {
	await page.goto("/");
	await controls(page).getByRole("button", { name: "Button", exact: true }).click();
	const launcher = page.locator("[data-vegakey-account-launcher]");
	const icon = controls(page).getByRole("group", { name: "Button icon", exact: true });
	const iconOnly = icon.getByRole("button", { name: "Icon only", exact: true });
	const mark = launcher.locator("[data-vegakey-world-mark]");
	await expect(icon.getByRole("button")).toHaveText(["With icon", "No icon", "Icon only"]);
	await expect(controls(page).getByRole("checkbox", { name: "Icon only" })).toHaveCount(0);
	await expect(mark).toHaveCount(1);
	await iconOnly.click();
	await expect(iconOnly).toHaveAttribute("aria-pressed", "true");
	await expect(launcher).toHaveAttribute("data-icon-only", "true");
	await icon.getByRole("button", { name: "No icon", exact: true }).click();
	await expect(mark).toHaveCount(0);
	await expect(launcher).toContainText("Sign in");
	await expect(iconOnly).toHaveAttribute("aria-pressed", "false");
	await expect(iconOnly).toBeEnabled();
	await page.getByRole("tab", { name: "React", exact: true }).click();
	await page.getByRole("button", { name: "Show full app", exact: true }).click();
	await expect(page.getByTestId("account-code-panel")).toContainText(
		"showMark={false} iconOnly={false}",
	);
	await page.goto("/?showMark=false");
	await expect(mark).toHaveCount(0);
	await controls(page).getByRole("button", { name: "Button", exact: true }).click();
	await expect(icon.getByRole("button", { name: "No icon", exact: true })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await icon.getByRole("button", { name: "With icon", exact: true }).click();
	await expect(mark).toHaveCount(1);
	await expect(iconOnly).toBeEnabled();
	await page.getByRole("tab", { name: "React", exact: true }).click();
	await page.getByRole("button", { name: "Show full app", exact: true }).click();
	await expect(page.getByTestId("account-code-panel")).toContainText(
		"showMark={true} iconOnly={false}",
	);
	await icon.getByRole("button", { name: "No icon", exact: true }).click();
	await iconOnly.click();
	await expect(mark).toHaveCount(1);
	await expect(launcher).toHaveAttribute("data-icon-only", "true");
	await expect(page.getByTestId("account-code-panel")).toContainText(
		"showMark={true} iconOnly={true}",
	);
	await page.goto("/?iconOnly=true");
	await controls(page).getByRole("button", { name: "Button", exact: true }).click();
	await expect(iconOnly).toHaveAttribute("aria-pressed", "true");
	await expect(mark).toHaveCount(1);
	await expect(launcher).toHaveAttribute("data-icon-only", "true");
});

test("falls back to Medium for invalid text weight query values", async ({ page }) => {
	for (const value of ["300", "bold", "700px", "500.0"]) {
		await page.goto(`/?fontWeight=${value}`);
		await expect(page.locator("[data-vegakey-account-launcher]")).toHaveCSS("font-weight", "500");
		await controls(page).getByRole("button", { name: "Button", exact: true }).click();
		await expect(
			controls(page)
				.getByRole("group", { name: "Text weight", exact: true })
				.getByRole("button", { name: "Medium", exact: true }),
		).toHaveAttribute("aria-pressed", "true");
		await page.getByRole("tab", { name: "React", exact: true }).click();
		await expect(page.getByTestId("account-code-panel")).toContainText("fontWeight: 500,");
	}
});

test("mobile drawers follow a downward drag and return focus after dismissal", async ({ page }) => {
	await page.setViewportSize({ width: 375, height: 720 });
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.goto("/?surface=inline");
	const launcher = page.locator("[data-vegakey-account-launcher]");
	await launcher.click();
	const dialog = page.getByRole("dialog", { name: "Account preview" });
	const handle = dialog.getByRole("button", { name: "Dismiss drawer" });
	const shell = dialog.locator("[data-vegakey-account-dialog-shell]");
	await expect(handle).toBeVisible();
	const bounds = (await handle.boundingBox())!;
	const x = bounds.x + bounds.width / 2;
	const y = bounds.y + bounds.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x, y + 16, { steps: 4 });
	await expect(shell).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 16)");
	await page.mouse.up();
	await expect(dialog).toBeVisible();
	await expect(shell).toHaveCSS("transform", "none");

	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x, y + 120, { steps: 8 });
	await page.mouse.up();
	await expect(dialog).toHaveCount(0);
	await expect(launcher).toBeFocused();

	await launcher.click();
	await handle.focus();
	await page.keyboard.press("Enter");
	await expect(dialog).toHaveCount(0);
	await expect(launcher).toBeFocused();
});

test("mobile drawer touch gestures cancel safely and swipe down to dismiss", async ({ page }) => {
	await page.setViewportSize({ width: 375, height: 720 });
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.goto("/?surface=inline");
	const launcher = page.locator("[data-vegakey-account-launcher]");
	await launcher.click();
	const dialog = page.getByRole("dialog", { name: "Account preview" });
	const handle = dialog.getByRole("button", { name: "Dismiss drawer" });
	const shell = dialog.locator("[data-vegakey-account-dialog-shell]");
	await expect(handle).toBeVisible();
	const bounds = (await handle.boundingBox())!;
	const x = bounds.x + bounds.width / 2;
	const y = bounds.y + bounds.height / 2;
	const touch = await page.context().newCDPSession(page);
	await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
	await touch.send("Input.dispatchTouchEvent", {
		type: "touchMove",
		touchPoints: [{ x, y: y + 16 }],
	});
	await expect(shell).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 16)");
	await touch.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
	await expect(dialog).toBeVisible();
	await expect(shell).toHaveCSS("transform", "none");
	await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
	await touch.send("Input.dispatchTouchEvent", {
		type: "touchMove",
		touchPoints: [{ x, y: y + 120 }],
	});
	await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
	await expect(dialog).toHaveCount(0);
	await expect(launcher).toBeFocused();
	await touch.detach();
});

test("account modals become drawers at the SDK breakpoint", async ({ page }) => {
	await page.setViewportSize({ width: 561, height: 800 });
	await page.goto("/?surface=inline");
	await page.locator("[data-vegakey-account-launcher]").click();
	const dialog = page.getByRole("dialog", { name: "Account preview" });
	await expect(dialog).toHaveAttribute("data-presentation", "modal");
	await expect(dialog.getByRole("button", { name: "Dismiss drawer" })).toHaveCount(0);
	await page.setViewportSize({ width: 560, height: 800 });
	await expect(dialog).toHaveAttribute("data-presentation", "drawer");
	await expect(dialog.getByRole("button", { name: "Dismiss drawer" })).toBeVisible();
	const bounds = (await dialog.boundingBox())!;
	expect(bounds.width).toBe(448);
	expect(bounds.y + bounds.height).toBe(800);
	await page.setViewportSize({ width: 561, height: 800 });
	await expect(dialog).toHaveAttribute("data-presentation", "modal");
	await expect(dialog.getByRole("button", { name: "Dismiss drawer" })).toHaveCount(0);
});

test("defaults to an in-page account dialog and returns focus after closing", async ({ page }) => {
	await page.goto("/");
	await expect(controls(page).getByRole("button", { name: "Modal", exact: true })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	const launcher = page.locator("[data-vegakey-account-launcher]");
	await expect(launcher).toHaveAccessibleName("Open sign in in this page");
	await launcher.click();
	const dialog = page.getByRole("dialog", { name: "Account preview" });
	await expect(dialog).toBeVisible();
	expect(page.context().pages()).toHaveLength(1);
	await expect(dialog.getByRole("button", { name: "Continue with passkey" })).toBeEnabled();

	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await expect(launcher).toBeFocused();
	await launcher.click();
	await dialog.getByRole("button", { name: "Close account" }).click();
	await expect(dialog).toHaveCount(0);
	await expect(launcher).toBeFocused();
	await page.goto("/?surface=unknown");
	await expect(controls(page).getByRole("button", { name: "Modal", exact: true })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await expect(launcher).toHaveAccessibleName("Open sign in in this page");
});

test("dismisses an in-page account only when the pointer starts and ends outside", async ({
	page,
}) => {
	await mockAuthenticatedPages(page);
	await page.goto("/?surface=inline&experience=agent-access&radius=md");
	const launcher = page.locator("[data-vegakey-account-launcher]");
	await controls(page).getByRole("button", { name: "Connect agent", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "Account preview" });
	await expect(dialog).toBeVisible();
	await expect(dialog).toHaveCSS("border-radius", "16px");
	const surface = dialog.locator(
		"[data-vegakey-account-dialog-shell] > [data-vegakey-control-surface]",
	);
	await expect(surface).toHaveAttribute("data-vegakey-control-surface-ready", "");
	const path = surface.locator("[data-vegakey-control-surface-path]");
	await expect(path).toHaveAttribute("d", /^M 16\.0000 0 L .+ C .+ Z$/);
	await expect(dialog).toHaveCSS("clip-path", "none");
	await expect(dialog.locator("[data-vegakey-account-surface]")).toHaveCSS(
		"background-color",
		"rgba(0, 0, 0, 0)",
	);
	const widePath = await path.getAttribute("d");
	await page.setViewportSize({ width: 375, height: 900 });
	await expect(path).not.toHaveAttribute("d", widePath!);

	const bounds = (await dialog.boundingBox())!;
	const inside = { x: bounds.x + bounds.width / 2, y: bounds.y + 8 };
	const outside = { x: bounds.x + bounds.width / 2, y: bounds.y - 8 };
	await page.mouse.click(inside.x, inside.y);
	await expect(dialog).toBeVisible();
	await page.mouse.move(inside.x, inside.y);
	await page.mouse.down();
	await page.mouse.move(outside.x, outside.y);
	await page.mouse.up();
	await expect(dialog).toBeVisible();

	await page.mouse.click(outside.x, outside.y);
	await expect(dialog).toHaveCount(0);
	await expect(
		page.getByRole("button", { name: "Open playground menu", exact: true }),
	).toBeFocused();
	await mockAuthenticatedPages(page, false);
	await page.evaluate(() => window.dispatchEvent(new Event("focus")));
	await expect(launcher).toHaveText("Sign in");
	await launcher.click();
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
	await expect(launcher).toBeFocused();
	await launcher.click();
	await dialog.getByRole("button", { name: "Close account" }).click();
	await expect(dialog).toHaveCount(0);
	await expect(launcher).toBeFocused();
});

test("restores the in-page mode from a visual URL and Close dismisses only its dialog", async ({
	page,
}) => {
	await mockAuthenticatedPages(page);
	await page.goto("/?surface=inline&experience=agent-access&device=mobile&appearance=dark");
	await page.getByRole("tab", { name: "React", exact: true }).click();
	await page.getByRole("button", { name: "Show full app", exact: true }).click();
	await expect(page.getByTestId("account-code-panel")).toContainText("showModal()");
	await page.reload();
	await controls(page).getByRole("button", { name: "Connect agent", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "Account preview" });
	await expect(dialog).toHaveCSS("color-scheme", "dark");
	await expect(dialog).toHaveAttribute("data-presentation", "drawer");
	const bounds = (await dialog.boundingBox())!;
	expect(bounds.width).toBeLessThanOrEqual(448);
	expect(bounds.y + bounds.height).toBe(page.viewportSize()!.height);
	await dialog.getByRole("button", { name: "Close account", exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await expect(
		controls(page).getByRole("button", { name: "Connect agent", exact: true }),
	).toBeFocused();
	expect(page.context().pages()).toHaveLength(1);
});

test("keeps the find-window label until its popup closes and refocuses without restarting", async ({
	page,
	context,
}) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.goto("/?surface=popup");
	const launcher = page.locator("[data-vegakey-account-launcher]");
	const popupEvent = page.waitForEvent("popup");
	await launcher.click();
	const popup = await popupEvent;
	await expect(launcher).toHaveText("Press to find window");
	await expect(launcher).toHaveAccessibleName("Press to find window");
	await expect(launcher).toHaveAttribute("data-popup-open", "true");
	const email = popup.getByRole("textbox", { name: "Email address" });
	await email.fill("alex@example.test");
	await popup.evaluate(() => {
		window.focus = () => {
			document.documentElement.dataset.refocused = "true";
		};
	});
	await page.bringToFront();
	await launcher.click();
	await expect(popup.locator("html")).toHaveAttribute("data-refocused", "true");
	await expect(email).toHaveValue("alex@example.test");
	expect(context.pages()).toHaveLength(2);
	await expect(launcher).toHaveText("Press to find window");
	await mockAuthenticatedPages(page);
	await page.evaluate(() => window.dispatchEvent(new Event("focus")));
	await expect(
		controls(page).getByRole("button", { name: "Connect agent", exact: true }),
	).toBeEnabled();
	await controls(page).getByRole("button", { name: "Connect agent", exact: true }).click();
	await expect(popup.getByRole("heading", { name: "Connect an agent" })).toBeVisible();
	await launcher.click();
	await expect(popup.getByRole("heading", { name: "Connect an agent" })).toBeVisible();
	expect(context.pages()).toHaveLength(2);
	await mockAuthenticatedPages(page, false);
	await page.evaluate(() => window.dispatchEvent(new Event("focus")));
	await expect(
		controls(page).getByRole("button", { name: "Connect agent", exact: true }),
	).toBeDisabled();
	await popup.close();
	await expect(launcher).toHaveText("Sign in");
	await expect(launcher).toHaveAccessibleName("Open sign in in popup");
	await expect(launcher).not.toHaveAttribute("data-popup-open");
	const reopened = page.waitForEvent("popup");
	await launcher.click();
	await (await reopened).close();
	await expect(launcher).toHaveText("Sign in");
});

test("retains the original launcher label when a popup is blocked", async ({ page }) => {
	await page.goto("/?surface=popup");
	await page.evaluate(() => {
		window.open = () => null;
	});
	const launcher = page.locator("[data-vegakey-account-launcher]");
	await launcher.click();
	await expect(launcher).toHaveText("Sign in");
	await expect(launcher).not.toHaveAttribute("data-popup-open");
});

test("opens a real standalone popup for account sign-in", async ({ page }) => {
	await page.goto("/?surface=popup");
	const popupEvent = page.waitForEvent("popup");
	await expect(page.locator("[data-vegakey-account-launcher]")).toBeEnabled();
	await page.locator("[data-vegakey-account-launcher]").focus();
	await page.keyboard.press("Enter");
	const popup = await popupEvent;
	await expect(popup).toHaveURL(/\/popup\?mode=sign-in&appearance=light/);
	await expect(popup.getByTestId("popup-document")).toBeVisible();
	await expect(popup.getByRole("complementary")).toHaveCount(0);
	await expect(popup.getByRole("dialog")).toHaveCount(0);
	await expect(popup.getByRole("button", { name: "Continue with passkey" })).toBeEnabled();
	await popup.close();
});

for (const appearance of ["light", "dark"] as const) {
	test(`keeps pending account passkey placeholders in the ${appearance} account theme`, async ({
		page,
		baseURL,
	}) => {
		await page.addInitScript(() => {
			const state = { requests: 0, cancellations: 0 };
			(window as Window & { pendingAccountPasskey?: typeof state }).pendingAccountPasskey = state;
			Object.defineProperty(navigator.credentials, "get", {
				configurable: true,
				value: (options: CredentialRequestOptions) => {
					state.requests += 1;
					return new Promise((_resolve, reject) => {
						options.signal?.addEventListener("abort", () => {
							state.cancellations += 1;
							reject(new DOMException("Cancelled", "AbortError"));
						});
					});
				},
			});
		});
		await page.route("**/api/v1/account/**", async (route) => {
			const path = new URL(route.request().url()).pathname;
			if (path.endsWith("/session")) await route.fulfill({ json: { expiresAt: null, user: null } });
			else if (path.endsWith("/passkey/authentication-options")) {
				await route.fulfill({
					json: { challenge: "c2VydmVyLWNoYWxsZW5nZQ", rpId: "localhost" },
				});
			} else throw new Error(`Unexpected account call: ${path}`);
		});
		const origin = new URL(baseURL!);
		origin.hostname = "localhost";
		await page.goto(`${origin.origin}/?surface=inline&appearance=${appearance}&radius=md`, {
			waitUntil: "domcontentloaded",
		});
		const state = () =>
			page.evaluate(
				() =>
					(
						window as Window & {
							pendingAccountPasskey?: { requests: number; cancellations: number };
						}
					).pendingAccountPasskey,
			);
		const launcher = page.locator("[data-vegakey-account-launcher]");
		await launcher.click();
		const dialog = page.getByRole("dialog", { name: "Account preview", exact: true });
		for (const attempt of [1, 2]) {
			await dialog.getByRole("button", { name: "Continue with passkey", exact: true }).click();
			await expect.poll(state).toEqual({ requests: attempt, cancellations: attempt - 1 });
			const pending = dialog.locator("[skullet-loading]");
			await expect(pending).toBeVisible();
			await expect(pending).toHaveCSS(
				"--skullet-base",
				appearance === "dark" ? "#1a1a1a" : "#f4f4f5",
			);
			await expect(pending).toHaveCSS("--skullet-radius", "8px");
			await dialog.getByRole("button", { name: "Close account", exact: true }).click();
			await expect(dialog).not.toBeVisible();
			await expect.poll(state).toEqual({ requests: attempt, cancellations: attempt });
			await launcher.click();
			await expect(
				dialog.getByRole("button", { name: "Continue with passkey", exact: true }),
			).toBeEnabled();
		}
	});
}

test("rejects an unregistered native account passkey without creating a local demo", async ({
	page,
	baseURL,
}) => {
	const origin = new URL(baseURL!);
	origin.hostname = "localhost";
	await page.goto(origin.href, { waitUntil: "domcontentloaded" });
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("WebAuthn.enable");
	const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
		options: {
			protocol: "ctap2",
			transport: "internal",
			hasResidentKey: true,
			hasUserVerification: true,
			isUserVerified: true,
			automaticPresenceSimulation: true,
		},
	});
	// Seed an authenticator credential without registering it with the account service.
	const credentialId = await page.evaluate(async () => {
		const credential = (await navigator.credentials.create({
			publicKey: {
				challenge: crypto.getRandomValues(new Uint8Array(32)),
				rp: { id: "localhost", name: "Account test" },
				user: { id: new Uint8Array([1]), name: "unregistered", displayName: "Unregistered" },
				pubKeyCredParams: [{ type: "public-key", alg: -7 }],
				authenticatorSelection: { residentKey: "required", userVerification: "required" },
			},
		})) as PublicKeyCredential;
		const create = navigator.credentials.create.bind(navigator.credentials);
		(window as Window & { unexpectedPasskeyCreates?: number }).unexpectedPasskeyCreates = 0;
		Object.defineProperty(navigator.credentials, "create", {
			configurable: true,
			value: (options: CredentialCreationOptions) => {
				const state = window as Window & { unexpectedPasskeyCreates?: number };
				state.unexpectedPasskeyCreates = (state.unexpectedPasskeyCreates ?? 0) + 1;
				return create(options);
			},
		});
		return credential.id;
	});
	const original = (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials;
	expect(original).toHaveLength(1);
	let verifications = 0;
	await page.route("**/api/v1/account/**", async (route) => {
		const path = new URL(route.request().url()).pathname;
		if (path.endsWith("/session")) await route.fulfill({ json: { expiresAt: null, user: null } });
		else if (path.endsWith("/passkey/authentication-options")) {
			await route.fulfill({
				json: {
					challenge: "c2VydmVyLWNoYWxsZW5nZQ",
					rpId: "localhost",
					allowCredentials: [{ type: "public-key", id: credentialId }],
				},
			});
		} else if (path.endsWith("/passkey/authentication-verify")) {
			const { response } = route.request().postDataJSON();
			expect(response.id).toBe(credentialId);
			expect(response.response.signature).toBeTruthy();
			const clientData = JSON.parse(
				Buffer.from(response.response.clientDataJSON, "base64url").toString(),
			);
			expect(clientData).toMatchObject({
				type: "webauthn.get",
				challenge: "c2VydmVyLWNoYWxsZW5nZQ",
				origin: origin.origin,
			});
			verifications += 1;
			await route.fulfill({ status: 400, json: { error: { code: "PASSKEY_NOT_FOUND" } } });
		} else throw new Error(`Unexpected account call: ${path}`);
	});
	const launcher = page.locator("[data-vegakey-account-launcher]");
	await launcher.click();
	const dialog = page.getByRole("dialog", { name: "Account preview", exact: true });
	for (const attempt of [1, 2]) {
		await dialog.getByRole("button", { name: "Continue with passkey", exact: true }).click();
		await expect(dialog.getByText(/This passkey is not registered to an account/)).toBeVisible();
		expect(verifications).toBe(attempt);
		await expect(dialog.getByRole("heading", { name: "Authorize this app" })).toHaveCount(0);
		await expect(dialog.getByRole("heading", { name: "Your account" })).toHaveCount(0);
		await expect(dialog.getByRole("button", { name: "Continue with passkey" })).toBeEnabled();
		const current = (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials;
		expect(current).toHaveLength(1);
		expect(current[0]!.credentialId).toBe(original[0]!.credentialId);
		expect(current[0]!.signCount).toBe(original[0]!.signCount + attempt);
		expect(
			await page.evaluate(() => ({
				creates: (window as Window & { unexpectedPasskeyCreates?: number })
					.unexpectedPasskeyCreates,
				demo: localStorage.getItem("vegakey.playground.passkey-demo.v1"),
			})),
		).toEqual({ creates: 0, demo: null });
	}
	await dialog.getByRole("button", { name: "Close account", exact: true }).click();
	await expect(launcher).toHaveText("Sign in");
});

test.describe("native popup sizing", () => {
	test("keeps the standalone popup height stable while content scrolls", async ({
		playwright,
		baseURL,
	}) => {
		const nativeBrowser = await playwright.chromium.launch();
		try {
			const options = { viewport: null, ...(baseURL ? { baseURL } : {}) };
			// Clear the desktop preset's scale factor for a native browser viewport.
			Object.defineProperty(options, "deviceScaleFactor", { value: undefined, enumerable: true });
			const context = await nativeBrowser.newContext(options);
			const page = await context.newPage();
			await mockAuthenticatedPages(page);
			await page.goto("/?surface=popup");
			const opened = page.waitForEvent("popup");
			await controls(page).getByRole("button", { name: "Email approval", exact: true }).click();
			const popup = await opened;
			const account = popup.locator("[data-vegakey-account-surface]");
			await expect(account).toBeVisible();
			await popup.evaluate(() => document.fonts.ready);
			const readLayout = () =>
				account.evaluate((element) => {
					const content = element.querySelector<HTMLElement>("[data-vegakey-account-content]")!;
					const footer = element.querySelector<HTMLElement>("[data-vegakey-network-banner]")!;
					const bounds = element.getBoundingClientRect();
					const chrome = Math.max(0, window.outerHeight - window.innerHeight);
					return {
						width: window.innerWidth,
						height: window.innerHeight,
						contentHeight: content.clientHeight,
						scrollHeight: content.scrollHeight,
						availableHeight: screen.availHeight - chrome,
						x: bounds.x,
						y: bounds.y,
						cardWidth: bounds.width,
						cardHeight: bounds.height,
						footerBottom: footer.getBoundingClientRect().bottom,
					};
				});
			const expectFit = async () => {
				await expect
					.poll(async () => {
						const layout = await readLayout();
						return Math.abs(layout.height - Math.min(672, layout.availableHeight));
					})
					.toBeLessThanOrEqual(1);
				const layout = await readLayout();
				expect(layout.width).toBe(416);
				expect(layout.x).toBe(0);
				expect(layout.y).toBe(0);
				expect(layout.cardWidth).toBe(layout.width);
				expect(layout.cardHeight).toBeCloseTo(layout.height, 0);
				expect(layout.footerBottom).toBeCloseTo(layout.height, 0);
				return layout;
			};
			const initial = await expectFit();
			await account.locator("[data-vegakey-account-content]").evaluate((element) => {
				const content = document.createElement("p");
				content.dataset.popupResizeFixture = "";
				content.style.cssText = "height:768px;min-height:768px;margin:0";
				content.textContent = "Additional account status";
				element.append(content);
			});
			const expanded = await expectFit();
			expect(expanded.scrollHeight).toBeGreaterThan(expanded.contentHeight);
			expect(expanded.height).toBe(initial.height);
			await account.locator("[data-popup-resize-fixture]").scrollIntoViewIfNeeded();
			await expect(account.locator("[data-popup-resize-fixture]")).toBeInViewport();
			await account.locator("[data-popup-resize-fixture]").evaluate((element) => element.remove());
			const restored = await expectFit();
			expect(restored.height).toBe(initial.height);
			await popup.getByRole("button", { name: "About permissions", exact: true }).click();
			await expect(
				popup.getByRole("dialog", { name: "About permissions", exact: true }),
			).toBeVisible();
			expect((await readLayout()).height).toBe(restored.height);
		} finally {
			await nativeBrowser.close();
		}
	});
});

test("hands a CLI agent code to the real portal and Close dismisses the popup", async ({
	page,
	context,
}) => {
	await mockAuthenticatedPages(page);
	await context.route("http://127.0.0.1:4191/agents", (route) =>
		route.fulfill({ contentType: "text/html", body: "<h1>Connection review</h1>" }),
	);
	await page.goto("/?surface=popup");
	const popupEvent = page.waitForEvent("popup");
	await controls(page).getByRole("button", { name: "Connect agent", exact: true }).click();
	const popup = await popupEvent;
	await expect(popup.getByRole("heading", { name: "Connect an agent" })).toBeVisible();
	await expect(popup.getByLabel("Agent login command", { exact: true })).toContainText(
		"vega agent login --agent claude",
	);
	await expect(popup.getByRole("button", { name: "Preview approval" })).toHaveCount(0);
	const reviewEvent = context.waitForEvent("page");
	await popup
		.getByRole("textbox", { name: "Character 1", exact: true })
		.pressSequentially("abcd1234");
	const review = await reviewEvent;
	await expect(review).toHaveURL("http://127.0.0.1:4191/agents#device=ABCD-1234");
	await expect(popup.getByRole("link", { name: "Open connection review" })).toHaveAttribute(
		"href",
		"http://127.0.0.1:4191/agents#device=ABCD-1234",
	);
	await review.close();
	const closed = popup.waitForEvent("close");
	await popup.getByRole("button", { name: "Close account", exact: true }).click();
	await closed;
});

test("query parameters only select explicit demo previews", async ({ page }) => {
	await page.goto("/popup?mode=account&appearance=light&authorized=true&session=anything");
	await expect(page.getByRole("button", { name: "Continue with passkey" })).toBeVisible();
	await expect(page.getByRole("heading", { name: "Your account", exact: true })).toHaveCount(0);
	await expect(page.getByTestId("popup-document")).toHaveAttribute("data-vegakey-theme", "light");
	await page.goto("/popup?mode=unknown&appearance=unknown");
	await expect(page.getByRole("button", { name: "Continue with passkey" })).toBeVisible();
	await expect(page.getByTestId("popup-document")).toHaveAttribute("data-vegakey-theme", "light");
	await expect(page.getByTestId("popup-document")).toHaveCSS(
		"background-color",
		"rgb(255, 255, 255)",
	);
	expect(
		await page
			.locator("[data-vegakey-account-surface]")
			.evaluate((element) => element.getBoundingClientRect().width),
	).toBeLessThanOrEqual(416);
});

test("changes account mode and preserves device and appearance settings", async ({ page }) => {
	await mockAuthenticatedPages(page);
	await page.goto("/?device=mobile");
	await controls(page)
		.getByRole("button", { name: /^Connect agent/ })
		.click();
	await expect(page.locator("[data-vegakey-account-launcher]")).toHaveAccessibleName("Sign out");
	await page.keyboard.press("Escape");
	await controls(page).getByRole("button", { name: "Manage account", exact: true }).click();
	await expect(page.locator("[data-vegakey-account-launcher]")).toHaveAccessibleName("Sign out");
	await page.keyboard.press("Escape");
	await controls(page).getByRole("button", { name: "Sign in", exact: true }).click();
	await controls(page).getByRole("button", { name: "Appearance", exact: true }).click();
	await controls(page).getByRole("button", { name: "Dark", exact: true }).click();
	await expect(page.getByTestId("account-preview-frame")).toHaveAttribute("data-device", "mobile");
	await expect(page.getByTestId("account-preview-frame")).toHaveAttribute(
		"data-appearance",
		"dark",
	);
	await expect(page.locator("[data-vegakey-account-launcher]")).toBeVisible();
	await expect(page.locator("[data-vegakey-account-launcher]")).toHaveAccessibleName("Sign out");
});

test("restores collapsible controls and highlighted setup tabs with keyboard navigation", async ({
	page,
}) => {
	await page.goto("/");
	const buttonSettings = controls(page).getByRole("button", { name: "Button", exact: true });
	await expect(buttonSettings).toHaveAttribute("aria-expanded", "false");
	await expect(buttonSettings).toHaveCSS("border-radius", "16px");
	await expect(buttonSettings).toHaveCSS("margin", "0px");
	await expect(buttonSettings).toHaveCSS("padding-left", "8px");
	await expect(buttonSettings).toHaveCSS("padding-right", "8px");
	await buttonSettings.click();
	const launcher = page.locator("[data-vegakey-account-launcher]");
	const originalHeight = (await launcher.boundingBox())!.height;
	const originalBackground = await launcher.evaluate(
		(element) => getComputedStyle(element).backgroundColor,
	);
	const size = controls(page).getByRole("group", { name: "Button size", exact: true });
	const corners = controls(page).getByRole("group", { name: "Button corners", exact: true });
	await expect(
		controls(page).getByRole("group", { name: "Button style", exact: true }),
	).toHaveCount(0);
	const weight = controls(page).getByRole("group", { name: "Text weight", exact: true });
	for (const [group, labels] of [
		[size, ["XS", "SM", "MD", "LG"]],
		[corners, ["None", "SM", "MD", "LG", "XL", "XXL"]],
		[weight, ["Regular", "Medium", "Semibold", "Bold"]],
	] as const) {
		await expect(group).toBeVisible();
		await expect(group.getByRole("button")).toHaveText([...labels]);
		await expect(group.getByRole("button", { pressed: true })).toHaveCount(1);
		await group.getByRole("button", { pressed: true }).focus();
		for (const [key, label] of [
			["Home", labels[0]],
			["ArrowRight", labels[1]],
			["ArrowLeft", labels[0]],
			["End", labels[labels.length - 1]!],
		] as const) {
			await page.keyboard.press(key);
			const selected = group.getByRole("button", { name: label, exact: true });
			await expect(selected).toHaveAttribute("aria-pressed", "true");
			await expect(selected).toBeFocused();
			await expect(group.getByRole("button", { pressed: true })).toHaveCount(1);
		}
	}
	await expect
		.poll(async () => (await launcher.boundingBox())!.height)
		.toBeGreaterThan(originalHeight);
	await expect(launcher).toHaveCSS("border-radius", "999px");
	await expect(launcher).toHaveCSS("background-color", originalBackground);
	await buttonSettings.focus();
	await page.keyboard.press("Enter");
	await expect(buttonSettings).toHaveAttribute("aria-expanded", "false");
	await expect(size).toBeHidden();
	const sdk = page.getByRole("tab", { name: "SDK", exact: true });
	await sdk.click();
	await expect(sdk).toHaveAttribute("aria-selected", "true");
	await expect(page.getByTestId("account-code-panel")).toContainText("mountVegakeyAccountSurface");
	await sdk.focus();
	await page.keyboard.press("ArrowRight");
	await expect(page.getByRole("tab", { name: "React", exact: true })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	await expect(page.getByTestId("account-code-panel")).toContainText("VegakeyAccountSurface");
	await expect(page.getByTestId("account-code-panel")).toContainText(
		'radius: "pill", size: "lg", variant: "solid",',
	);
	await expect(page.getByTestId("account-code-panel")).toContainText("fontWeight: 700,");
	await expect(
		page.getByTestId("account-code-panel").locator('[data-code-token="keyword"]').first(),
	).toBeVisible();
	await page.keyboard.press("ArrowRight");
	await expect(sdk).toHaveAttribute("aria-selected", "true");
	await expect(page.getByTestId("account-code-panel")).toContainText("mountVegakeyAccountSurface");
	await page.goto("/?size=lg&radius=pill&fontWeight=700");
	await expect(launcher).toHaveCSS("border-radius", "999px");
	await expect
		.poll(async () => (await launcher.boundingBox())!.height)
		.toBeGreaterThan(originalHeight);
	await expect(launcher).toHaveCSS("background-color", originalBackground);
	await buttonSettings.click();
	for (const [group, label] of [
		[size, "LG"],
		[corners, "XXL"],
	] as const) {
		await expect(group.getByRole("button", { name: label, exact: true })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
	}
});

test("restores visual URL configuration without granting account authorization", async ({
	page,
}) => {
	await page.goto(
		"/?surface=popup&experience=agent-access&device=mobile&appearance=dark&trigger=floating&size=lg&radius=md&variant=outline&iconOnly=true&session=secret&authorized=true",
	);
	await page.reload();
	await expect(page.getByTestId("account-preview-frame")).toHaveAttribute("data-device", "mobile");
	await expect(page.getByTestId("account-preview-frame")).toHaveAttribute(
		"data-appearance",
		"dark",
	);
	const popupEvent = page.waitForEvent("popup");
	await page.locator("[data-vegakey-account-launcher]").click();
	const popup = await popupEvent;
	await expect(popup).toHaveURL(/mode=sign-in&appearance=dark/);
	await expect(popup.getByRole("button", { name: "Continue with passkey" })).toBeVisible();
	await expect(
		controls(page).getByRole("button", { name: "Connect agent", exact: true }),
	).toBeDisabled();
	await expect(popup).toHaveURL(/mode=sign-in&appearance=dark/);
	await expect(popup.getByRole("combobox", { name: "Agent to connect" })).toHaveCount(0);
	await popup.close();
});

for (const width of [375, 560, 768, 1280]) {
	test(`keeps workbench and popup within a ${width}px viewport`, async ({ page }) => {
		await mockAuthenticatedPages(page);
		await page.setViewportSize({ width, height: 900 });
		await page.goto("/");
		await expect(page.getByTestId("account-preview-frame")).toBeVisible();
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
		).toBe(true);
		await page.goto("/popup?mode=agent-access");
		await expect(page.locator("[data-vegakey-account-surface]")).toBeVisible();
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
		).toBe(true);
	});
}

test("keeps mode changes usable with reduced motion", async ({ page }) => {
	await mockAuthenticatedPages(page);
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.goto("/");
	const mode = controls(page).getByRole("button", { name: /^Connect agent/ });
	await mode.click();
	await expect(mode).toHaveAttribute("aria-pressed", "true");
	await expect(page.locator("[data-vegakey-account-launcher]")).toHaveAccessibleName("Sign out");
});

test("uses shared agent controls in light and dark appearances without horizontal overflow", async ({
	page,
}) => {
	await mockAuthenticatedPages(page);
	for (const appearance of ["light", "dark"]) {
		await page.goto(`/popup?mode=agent-access&appearance=${appearance}`, {
			waitUntil: "domcontentloaded",
		});
		await expect(page.getByRole("heading", { name: "Connect an agent" })).toBeVisible();
		await expect(page.getByRole("group", { name: "Network: Solana Devnet" })).toBeVisible();
		await expect(page.getByText(/Choose permissions and limits in your account/)).toHaveCount(0);
		const copy = page.getByRole("button", { name: "Copy agent login command" });
		await expect(copy).toHaveCSS("width", "40px");
		await expect(copy).toHaveCSS("height", "40px");
		await expect(copy).toHaveCSS("padding-left", "0px");
		await expect(copy.locator("svg")).toHaveCSS("width", "16px");
		await expect(copy.locator("svg")).toHaveCSS("height", "16px");
		await expect(copy).toHaveCSS(
			"color",
			appearance === "dark" ? "rgb(153, 153, 153)" : "rgb(108, 108, 108)",
		);
		await page.getByRole("combobox", { name: "Agent to connect" }).click();
		await page.getByRole("option", { name: "Codex", exact: true }).click();
		await expect(page.getByLabel("Agent login command", { exact: true })).toContainText(
			"--agent codex",
		);
		for (const [name, id] of [
			["Gemini CLI", "gemini-cli"],
			["Aider", "aider"],
			["Continue", "continue"],
			["Kilo Code", "kilo-code"],
			["Goose", "goose"],
			["Qwen Code", "qwen-code"],
		] as const) {
			await page.getByRole("combobox", { name: "Agent to connect" }).click();
			await page.getByRole("option", { name, exact: true }).click();
			await expect(page.getByLabel("Agent login command", { exact: true })).toContainText(
				`--agent ${id}`,
			);
		}
		await expect(page.getByText("Install the CLI", { exact: true })).toHaveCount(0);
		await expect(page.getByText("Run in your terminal", { exact: true })).toBeVisible();
		const help = page.getByRole("button", { name: "About the CLI", exact: true });
		await help.click();
		const tooltip = page.getByRole("dialog", { name: "About the CLI", exact: true });
		await expect(tooltip).toHaveText("Go to the docs to learn more about downloading the CLI.");
		await expect(tooltip.getByRole("link", { name: "docs", exact: true })).toHaveAttribute(
			"href",
			"https://docs.vegakey.org/cli-overview#install",
		);
		await page.keyboard.press("Escape");
		await expect(tooltip).toBeHidden();
		await expect(help).toBeFocused();
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
		).toBe(true);
	}
});

for (const [width, appearance] of [
	[1280, "light"],
	[375, "dark"],
] as const) {
	test(`opens and selects agents above the ${width}px native account dialog`, async ({ page }) => {
		await mockAuthenticatedPages(page);
		await page.emulateMedia({ reducedMotion: "reduce" });
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.goto(`/?surface=inline&appearance=${appearance}`);
		await controls(page).getByRole("button", { name: "Connect agent", exact: true }).click();
		const dialog = page.getByRole("dialog", { name: "Account preview", exact: true });
		await expect(dialog.getByRole("heading", { name: "Connect an agent" })).toBeVisible();
		await page.setViewportSize({ width, height: 900 });
		await expect(dialog).toHaveAttribute("data-presentation", width === 375 ? "drawer" : "modal");
		const heading = (await dialog
			.getByRole("heading", { name: "Run in your terminal" })
			.boundingBox())!;
		const helpIcon = (await dialog
			.getByRole("button", { name: "About the CLI" })
			.locator("svg")
			.boundingBox())!;
		expect(helpIcon.x - heading.x - heading.width).toBeCloseTo(4, 0);
		const picker = dialog.getByRole("combobox", { name: "Agent to connect" });
		await picker.click();
		await expect(dialog.getByRole("option")).toHaveCount(30);
		await expect(dialog.getByRole("option", { name: "Codex", exact: true })).toBeVisible();
		await dialog.getByRole("option", { name: "Qwen Code", exact: true }).click();
		await expect(picker).toHaveAttribute("aria-expanded", "false");
		await expect(dialog.getByLabel("Agent login command", { exact: true })).toContainText(
			"--agent qwen-code",
		);
		await expect(picker).toBeFocused();
		await picker.press("ArrowDown");
		await expect(dialog.getByRole("listbox")).toBeVisible();
		await page.keyboard.press("End");
		await page.keyboard.press("Enter");
		await expect(dialog.getByLabel("Agent login command", { exact: true })).toContainText(
			"--agent other",
		);
		await expect(dialog).toBeVisible();
	});
}

test("suppresses agent control press movement with reduced motion", async ({ page }) => {
	await mockAuthenticatedPages(page);
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.goto("/popup?mode=agent-access&appearance=dark");
	const copy = page.getByRole("button", { name: "Copy agent login command" });
	await expect(page.getByTestId("popup-document")).toHaveCSS("background-color", "rgb(10, 10, 10)");
	const box = await copy.boundingBox();
	await page.mouse.move(box!.x + 16, box!.y + 16);
	await page.mouse.down();
	try {
		await expect(copy).toHaveCSS("transform", "none");
	} finally {
		await page.mouse.up();
	}
});

async function launcherCenter(page: import("@playwright/test").Page) {
	const box = (await page.locator("[data-vegakey-account-launcher]").boundingBox())!;
	return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function expectLauncherCenter(page: import("@playwright/test").Page, expectedY: number) {
	await expect
		.poll(async () => (await launcherCenter(page)).x)
		.toBeCloseTo(page.viewportSize()!.width / 2, 1);
	await expect.poll(async () => (await launcherCenter(page)).y).toBeCloseTo(expectedY, 1);
}

test("centers the account modal on the live preview and preserves viewport clearance", async ({
	page,
}) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.goto("/");
	await page.locator("[data-vegakey-account-launcher]").click();
	const dialog = page.getByRole("dialog", { name: "Account preview" });
	const frame = page.getByTestId("account-preview-frame");
	for (const width of [1440, 1920]) {
		await page.setViewportSize({ width, height: 1000 });
		await expect
			.poll(async () => {
				const card = (await dialog.boundingBox())!;
				const preview = (await frame.boundingBox())!;
				return Math.hypot(
					card.x + card.width / 2 - (preview.x + preview.width / 2),
					card.y + card.height / 2 - (preview.y + preview.height / 2),
				);
			})
			.toBeLessThan(1);
	}
	await page.setViewportSize({ width: 1440, height: 600 });
	await expect
		.poll(async () => {
			const card = (await dialog.boundingBox())!;
			return card.y >= 16 && card.y + card.height <= 584;
		})
		.toBe(true);
	await page.setViewportSize({ width: 1000, height: 900 });
	await expect
		.poll(async () => {
			const card = (await dialog.boundingBox())!;
			return card.y + card.height / 2;
		})
		.toBeCloseTo(450, 1);
	await page.setViewportSize({ width: 560, height: 800 });
	await expect(dialog).toHaveAttribute("data-presentation", "drawer");
	await expect
		.poll(async () => {
			const card = (await dialog.boundingBox())!;
			return card.y + card.height;
		})
		.toBeCloseTo(800, 1);
	await page.setViewportSize({ width: 1440, height: 1000 });
	await expect(dialog).toHaveAttribute("data-presentation", "modal");
	await expect
		.poll(async () => {
			const card = (await dialog.boundingBox())!;
			const preview = (await frame.boundingBox())!;
			return Math.abs(card.y + card.height / 2 - (preview.y + preview.height / 2));
		})
		.toBeLessThan(1);
});

async function deviceGeometry(page: import("@playwright/test").Page) {
	const box = (await page
		.getByRole("group", { name: "Preview device", exact: true })
		.boundingBox())!;
	return { x: box.x, centerY: box.y + box.height / 2, width: box.width, height: box.height };
}

async function expectDeviceGeometry(
	page: import("@playwright/test").Page,
	expected: Awaited<ReturnType<typeof deviceGeometry>>,
) {
	await expect
		.poll(async () => (await deviceGeometry(page)).x)
		.toBeCloseTo(page.viewportSize()!.width / 2 - expected.width / 2, 1);
	for (const key of ["centerY", "width", "height"] as const) {
		await expect.poll(async () => (await deviceGeometry(page))[key]).toBeCloseTo(expected[key], 1);
	}
	await expect
		.poll(async () => {
			const hint = (await page.locator("#account-preview footer span").boundingBox())!;
			return hint.x + hint.width / 2;
		})
		.toBeCloseTo(page.viewportSize()!.width / 2, 1);
}

test("resizes both side panels by dragging and keeps the launcher fixed after release", async ({
	page,
}) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.goto("/");
	const configuration = page.getByRole("separator", { name: "Resize configuration panel" });
	const integration = page.getByRole("separator", { name: "Resize integration panel" });
	const configurationPanel = controls(page);
	const integrationPanel = page.getByRole("complementary", {
		name: "Account SDK examples",
	});
	await expect(configurationPanel).toHaveCSS("scrollbar-width", "none");
	await expect(integrationPanel).toHaveCSS("scrollbar-width", "none");
	const initialDevice = await deviceGeometry(page);
	for (const width of [1200, 1440, 1920, 1440]) {
		await page.setViewportSize({ width, height: 1000 });
		for (const panel of [configurationPanel, integrationPanel]) {
			await expect.poll(async () => (await panel.boundingBox())!.width).toBe(416);
		}
		await expect.poll(async () => (await launcherCenter(page)).x).toBeCloseTo(width / 2, 1);
		await expectDeviceGeometry(page, initialDevice);
	}
	const initialCenter = await launcherCenter(page);
	for (const [handle, panel, otherPanel, delta, expectedWidth] of [
		[configuration, configurationPanel, integrationPanel, 64, 480],
		[integration, integrationPanel, configurationPanel, -32, 448],
	] as const) {
		const otherWidth = (await otherPanel.boundingBox())!.width;
		const box = (await handle.boundingBox())!;
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width / 2 + delta, box.y + box.height / 2, { steps: 4 });
		await expect.poll(async () => (await panel.boundingBox())!.width).toBe(expectedWidth);
		await expectLauncherCenter(page, initialCenter.y);
		await expectDeviceGeometry(page, initialDevice);
		await page.mouse.up();
		await page.mouse.move(720, 32);
		expect((await panel.boundingBox())!.width).toBe(expectedWidth);
		expect((await otherPanel.boundingBox())!.width).toBe(otherWidth);
		await expect(handle).toHaveAttribute("aria-valuenow", String(expectedWidth));
		await expectLauncherCenter(page, initialCenter.y);
		await expectDeviceGeometry(page, initialDevice);
	}
	await configuration.dblclick();
	await expect.poll(async () => (await configurationPanel.boundingBox())!.width).toBe(416);
	expect((await integrationPanel.boundingBox())!.width).toBe(448);
	await expect(configuration).toHaveAttribute("aria-valuenow", "416");
	await expectLauncherCenter(page, initialCenter.y);
	await expectDeviceGeometry(page, initialDevice);
	await integration.dblclick();
	await expect.poll(async () => (await integrationPanel.boundingBox())!.width).toBe(416);
	expect((await configurationPanel.boundingBox())!.width).toBe(416);
	await expect(integration).toHaveAttribute("aria-valuenow", "416");
	await expectLauncherCenter(page, initialCenter.y);
	await expectDeviceGeometry(page, initialDevice);
	for (const name of ["Appearance", "Button"]) {
		const section = configurationPanel.getByRole("button", { name, exact: true });
		if ((await section.getAttribute("aria-expanded")) === "false") await section.click();
	}
	await expect
		.poll(() => configurationPanel.evaluate((panel) => panel.scrollHeight > panel.clientHeight))
		.toBe(true);
	await configurationPanel.evaluate((panel) => {
		panel.scrollTop = 0;
	});
	const scrollBox = (await configurationPanel.boundingBox())!;
	await page.mouse.move(scrollBox.x + scrollBox.width / 2, scrollBox.y + 80);
	await page.mouse.wheel(0, 400);
	await expect
		.poll(() => configurationPanel.evaluate((panel) => panel.scrollTop))
		.toBeGreaterThan(0);
	await expectLauncherCenter(page, initialCenter.y);
	await expectDeviceGeometry(page, initialDevice);
});

test("supports keyboard panel resizing, clamps widths independently and hides dividers when stacked", async ({
	page,
}) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.goto("/?surface=popup");
	const left = page.getByRole("separator", { name: "Resize configuration panel" });
	const right = page.getByRole("separator", { name: "Resize integration panel" });
	const leftPanel = controls(page);
	const rightPanel = page.getByRole("complementary", {
		name: "Account SDK examples",
	});
	const initialCenter = await launcherCenter(page);
	const initialDevice = await deviceGeometry(page);
	await expectDeviceGeometry(page, initialDevice);
	expect(initialCenter.x).toBeCloseTo(720, 1);
	const expectWidths = async (leftWidth: number, rightWidth: number) => {
		await expect.poll(async () => (await leftPanel.boundingBox())!.width).toBe(leftWidth);
		await expect.poll(async () => (await rightPanel.boundingBox())!.width).toBe(rightWidth);
		await expect(left).toHaveAttribute("aria-valuenow", String(leftWidth));
		await expect(right).toHaveAttribute("aria-valuenow", String(rightWidth));
	};
	await expectWidths(416, 416);
	await left.focus();
	await page.keyboard.press("ArrowRight");
	await expectWidths(424, 416);
	await expectLauncherCenter(page, initialCenter.y);
	await expectDeviceGeometry(page, initialDevice);
	await page.keyboard.press("Shift+ArrowRight");
	await expectWidths(456, 416);
	await expectLauncherCenter(page, initialCenter.y);
	await expectDeviceGeometry(page, initialDevice);
	await page.keyboard.press("Shift+ArrowLeft");
	await expectWidths(424, 416);
	await expectLauncherCenter(page, initialCenter.y);
	await expectDeviceGeometry(page, initialDevice);
	await right.focus();
	await page.keyboard.press("ArrowLeft");
	await expectWidths(424, 424);
	await expectLauncherCenter(page, initialCenter.y);
	await expectDeviceGeometry(page, initialDevice);
	await page.keyboard.press("Shift+ArrowRight");
	await expectWidths(424, 392);
	await expectLauncherCenter(page, initialCenter.y);
	await expectDeviceGeometry(page, initialDevice);
	await page.keyboard.press("End");
	await expectWidths(424, 480);
	await expectLauncherCenter(page, initialCenter.y);
	await expectDeviceGeometry(page, initialDevice);

	await page.setViewportSize({ width: 1200, height: 1000 });
	await expectWidths(424, 440);
	await expect(left).toHaveAttribute("aria-valuemax", "440");
	await expect(right).toHaveAttribute("aria-valuemax", "440");
	await expectLauncherCenter(page, initialCenter.y);
	await expectDeviceGeometry(page, initialDevice);
	await left.focus();
	await page.keyboard.press("End");
	await expectWidths(440, 440);
	await expectLauncherCenter(page, initialCenter.y);
	await expectDeviceGeometry(page, initialDevice);
	await expect
		.poll(
			async () =>
				(await page.getByRole("region", { name: "Live account preview" }).boundingBox())!.width,
		)
		.toBeGreaterThanOrEqual(320);

	await page.setViewportSize({ width: 1440, height: 1000 });
	await expect(left).toHaveAttribute("aria-valuemax", "480");
	await left.focus();
	await page.keyboard.press("End");
	await right.focus();
	await page.keyboard.press("Home");
	await expectWidths(480, 240);
	await expectLauncherCenter(page, initialCenter.y);
	await expectDeviceGeometry(page, initialDevice);
	await page.setViewportSize({ width: 1200, height: 1000 });
	await expectWidths(440, 240);
	await expectLauncherCenter(page, initialCenter.y);
	await expectDeviceGeometry(page, initialDevice);
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	await page.setViewportSize({ width: 900, height: 900 });
	await expect(left).toBeHidden();
	await expect(right).toBeHidden();
	await page.setViewportSize({ width: 1440, height: 1000 });
	await expect(left).toBeVisible();
	await expect(right).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

for (const appearance of ["light", "dark"] as const) {
	test(`shows a vertical neutral sign-in form in ${appearance} mode`, async ({
		page,
	}, testInfo) => {
		await page.setViewportSize({ width: 1280, height: 1000 });
		await page.addInitScript(() => {
			Object.defineProperty(PublicKeyCredential, "getClientCapabilities", {
				configurable: true,
				value: async () => ({ immediateGet: false }),
			});
		});
		await page.goto(`/?surface=inline&appearance=${appearance}&radius=md`);
		await page.locator("[data-vegakey-account-launcher]").click();
		const dialog = page.getByRole("dialog", { name: "Account preview" });
		await expect(dialog.locator("[data-vegakey-account-surface]")).toHaveCSS("min-height", "0px");
		const title = dialog.getByRole("heading", { level: 2 });
		await expect(title).toHaveCSS("font-size", "24px");
		await expect(title).toHaveCSS("line-height", "28px");
		await expect(
			dialog.getByText("Review the requested access before signing in.", { exact: true }),
		).toBeVisible();
		await expect(title).toHaveText("Sign in to Vegakey Playground");
		const shell = dialog.locator("[data-vegakey-account-dialog-shell]");
		await waitForAccountOpening(page);
		await expect(shell).toHaveCSS("border-radius", "12px");
		await expect(shell.locator(":scope > div")).toHaveCSS("overflow-y", "clip");
		await expect(shell.locator(":scope > div")).toHaveCSS("border-radius", "12px");
		await expect.poll(async () => Math.round((await dialog.boundingBox())!.width)).toBe(416);
		const requestingSite = dialog.locator("[data-vegakey-requesting-website]");
		await expect(requestingSite).toBeVisible();
		await expect(requestingSite).toHaveText(new URL(page.url()).host);
		const header = dialog.locator("header");
		const siteBounds = (await requestingSite.boundingBox())!;
		const headerBounds = (await header.boundingBox())!;
		expect(
			Math.abs(siteBounds.x + siteBounds.width / 2 - headerBounds.x - headerBounds.width / 2),
		).toBeLessThan(1);
		const close = dialog.getByRole("button", { name: "Close account" });
		await expect(close).toHaveCSS("width", "40px");
		await expect(close).toHaveCSS("height", "40px");
		const closeIcon = close.locator("svg[data-central-icon]");
		await expect(closeIcon).toHaveAttribute("width", "16");
		await expect(closeIcon).toHaveCSS("width", "16px");
		await expect(closeIcon).toHaveCSS("height", "16px");
		const closeSurface = close.locator("[data-vegakey-control-surface]");
		await expect(closeSurface).toHaveCSS("width", "32px");
		await expect(closeSurface).toHaveCSS("height", "32px");
		await expect(requestingSite).not.toHaveAttribute("href");
		await expect(requestingSite.locator("a")).toHaveCount(0);
		await expect(dialog.getByLabel("Network: Solana Devnet", { exact: true })).toBeVisible();
		await expect(dialog.getByRole("heading", { name: "Permissions", exact: true })).toBeVisible();
		await expect(dialog.getByRole("heading", { name: "Log in", exact: true })).toBeVisible();
		await expect(dialog.getByLabel("Requested access").getByRole("term")).toHaveText([
			"User ID",
			"Email address",
			"Wallet address",
		]);
		await expect(dialog.getByRole("button", { name: /^Permissions/ })).toHaveCount(0);
		await expect(dialog.getByRole("textbox", { name: "Email address" })).toBeVisible();
		await expect(dialog.getByRole("textbox", { name: "Email address" })).toHaveAttribute(
			"data-vegakey-input",
			"",
		);
		await expect(dialog.locator("[data-vegakey-input-shell]")).toBeVisible();
		await expect(dialog.getByRole("button", { name: "Continue with email" })).toBeVisible();
		await expect(dialog.getByRole("button", { name: "Continue with email" })).toHaveAttribute(
			"data-vegakey-button",
			"",
		);
		await expect(dialog.getByRole("button", { name: "Continue with passkey" })).toBeVisible();
		await expect(
			dialog
				.getByRole("button", { name: "Continue with passkey" })
				.locator('[data-central-icon="IconFingerPrint1"]'),
		).toBeVisible();
		const foreground = appearance === "light" ? "rgb(10, 10, 10)" : "rgb(250, 250, 250)";
		await expect(dialog.locator("[data-vegakey-world-mark]")).toHaveCSS("color", foreground);
		await expect(
			dialog.getByRole("heading", { name: "Sign in to Vegakey Playground", exact: true }),
		).toHaveCSS("color", foreground);
		const passkeyBounds = (await dialog
			.getByRole("button", { name: "Continue with passkey" })
			.boundingBox())!;
		const contentBounds = (await dialog.locator("[data-vegakey-account-content]").boundingBox())!;
		await expect(
			dialog.getByRole("button", { name: "Create a new account", exact: true }),
		).toHaveCount(0);

		expect(passkeyBounds.y).toBeGreaterThanOrEqual(contentBounds.y);
		expect(passkeyBounds.y + passkeyBounds.height).toBeLessThanOrEqual(
			contentBounds.y + contentBounds.height,
		);
		await testInfo.attach("initial-sign-in-geometry", {
			body: JSON.stringify({ passkeyBounds, contentBounds }),
			contentType: "application/json",
		});
		await dialog.screenshot({
			path: testInfo.outputPath(`initial-sign-in-${appearance}.png`),
			animations: "disabled",
		});
		await dialog.getByRole("button", { name: "Close account", exact: true }).click();
		await restoreAuthenticatedPages(page);
		await controls(page).getByRole("button", { name: "Email approval", exact: true }).click();
		await expect(dialog.getByRole("heading", { name: "Authorize this app" })).toBeVisible();
		await waitForAccountOpening(page);
		const permissionsHeading = dialog.getByRole("heading", {
			name: "Permissions",
			exact: true,
			level: 3,
		});
		await expect(permissionsHeading).toBeVisible();
		const loginHeading = dialog.getByRole("heading", { name: "Log in", level: 3, exact: true });
		await expect(loginHeading).toHaveCount(0);
		for (const heading of [permissionsHeading]) {
			await expect(heading).toHaveCSS("font-size", "16px");
			await expect(heading).toHaveCSS("line-height", "20px");
		}
		await expect(dialog.getByRole("separator")).toHaveCount(0);
		await expect(dialog.getByRole("button", { name: /^Permissions/ })).toHaveCount(0);
		const permissions = dialog.getByLabel("Requested access");
		await expect(permissions).toBeVisible();
		await expect(permissions.getByRole("term")).toHaveText([
			"User ID",
			"Email address",
			"Wallet address",
		]);
		await expect(permissions.getByRole("definition")).toHaveText([
			"Identify your account",
			"Read your email",
			"View your wallet address",
		]);
		for (const description of await permissions.getByRole("definition").all()) {
			expect(
				await description.evaluate(
					(element) =>
						element.scrollWidth <= element.clientWidth + 1 &&
						element.scrollHeight <= element.clientHeight + 1,
				),
			).toBe(true);
		}
		const section = dialog.locator("[data-vegakey-account-permissions]");
		await expect(section.getByText("Sign-in expires", { exact: true })).toBeVisible();
		await expect(section).not.toContainText(/Not supplied|Invalid expiry/);
		await expect(section.locator("[data-vegakey-network]")).toHaveCount(0);
		await expect(section).not.toContainText("Solana");
		const legal = dialog.locator("[data-vegakey-account-legal]");
		await expect(legal).toHaveText("By continuing, you agree to our Terms and Privacy Policy.");
		expect((await legal.boundingBox())!.height).toBe(32);
		const info = dialog.getByRole("button", { name: "About permissions", exact: true });
		const infoBounds = (await info.boundingBox())!;
		expect(infoBounds.width).toBeGreaterThanOrEqual(40);
		expect(infoBounds.height).toBeGreaterThanOrEqual(40);
		await expect(info.locator("svg")).toHaveAttribute("width", "16");
		await expect(info.locator("svg")).toHaveCSS("width", "16px");
		await expect(info.locator("svg")).toHaveCSS("height", "16px");
		const headingBounds = (await permissionsHeading.boundingBox())!;
		const iconBounds = (await info.locator("svg").boundingBox())!;
		expect(iconBounds.x - headingBounds.x - headingBounds.width).toBeCloseTo(4, 0);
		expect(iconBounds.y + iconBounds.height / 2).toBeCloseTo(
			headingBounds.y + headingBounds.height / 2,
			0,
		);
		await info.hover();
		await expect(info).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
		await page.mouse.move(0, 0);
		const explanation = "This app gets only the access shown, until it expires.";
		await expect(dialog.getByText(explanation, { exact: true })).toHaveCount(0);
		const closedBounds = (await dialog.boundingBox())!;
		await info.click();
		const about = page.getByRole("dialog", { name: "About permissions", exact: true });
		await expect(about).toBeVisible();
		await expect(about.getByText(explanation, { exact: true })).toBeVisible();
		const openBounds = (await dialog.boundingBox())!;
		expect(openBounds.height).toBeCloseTo(closedBounds.height, 0);
		expect(openBounds.width).toBeCloseTo(closedBounds.width, 0);
		await page.keyboard.press("Escape");
		await expect(about).toHaveCount(0);
		await expect(dialog).toBeVisible();
		await expect(info).toBeFocused();
		await expect(info).toHaveCSS("outline-style", "none");
	});
}

test("keeps the current network in a compact fixed footer with reduced motion", async ({
	page,
}) => {
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.goto("/?surface=inline");
	await page.locator("[data-vegakey-account-launcher]").click();
	const account = page.locator("[data-vegakey-account-surface]");
	await waitForAccountOpening(page);
	const banner = account.getByRole("group", { name: "Network: Solana Devnet", exact: true });
	await expect(banner).toHaveAttribute("data-vegakey-network", "");
	await expect(banner).toHaveAttribute("data-vegakey-network-banner", "");
	await expect(account.locator(":scope > :last-child")).toHaveAttribute(
		"data-vegakey-network-banner",
		"",
	);
	expect(
		await banner.evaluate(
			(element) => element.previousElementSibling?.lastElementChild?.textContent,
		),
	).toBe("By continuing, you agree to our Terms and Privacy Policy.");
	await expect(account.locator("[data-vegakey-network]")).toHaveCount(1);
	const track = banner.locator("[data-vegakey-network-track]");
	await expect(track.locator(":scope > *")).toHaveCount(2);
	const labels = track.getByText("Solana Devnet", { exact: true });
	expect(await labels.count()).toBeGreaterThan(2);
	for (const label of await labels.all()) {
		expect(await label.evaluate((element) => !!element.closest('[aria-hidden="true"]'))).toBe(true);
	}
	await expect(track).not.toContainText(/Mainnet|Testnet|unavailable/);
	const bannerBounds = (await banner.boundingBox())!;
	const accountBounds = (await account.boundingBox())!;
	expect(bannerBounds.x).toBeCloseTo(accountBounds.x, 0);
	expect(bannerBounds.width).toBeCloseTo(accountBounds.width, 0);
	expect(bannerBounds.height).toBe(24);
	expect(bannerBounds.y + bannerBounds.height).toBeCloseTo(
		accountBounds.y + accountBounds.height,
		0,
	);
	await expect(banner.getByRole("button")).toHaveCount(0);
	await expect(track).not.toContainText("•");
	const labelGap = await labels.evaluateAll((elements) => {
		const first = document.createRange();
		first.selectNodeContents(elements[0]!);
		const second = document.createRange();
		second.selectNodeContents(elements[1]!);
		return second.getBoundingClientRect().left - first.getBoundingClientRect().right;
	});
	expect(labelGap).toBeCloseTo(8, 0);
	await expect(track).not.toHaveCSS("animation-name", "none");
	await expect(track).toHaveCSS("animation-iteration-count", "infinite");
	await expect(track).toHaveCSS("animation-play-state", "running");
	const travel = await track.evaluate((element) => {
		const animation = element.getAnimations()[0]!;
		const duration = Number(animation.effect!.getComputedTiming().duration);
		animation.pause();
		animation.currentTime = 0;
		const start = new DOMMatrixReadOnly(getComputedStyle(element).transform).m41;
		animation.currentTime = duration / 2;
		const middle = new DOMMatrixReadOnly(getComputedStyle(element).transform).m41;
		animation.play();
		return { start, middle };
	});
	expect(travel.middle).toBeGreaterThan(travel.start);
	await page.setViewportSize({ width: 320, height: 480 });
	await expect(page.getByRole("dialog", { name: "Account preview" })).toHaveAttribute(
		"data-presentation",
		"drawer",
	);
	await waitForAccountOpening(page);
	const content = account.locator("[data-vegakey-account-content]");
	const pinned = (await banner.boundingBox())!;
	await expect(banner).toBeInViewport();
	await content.evaluate((element) => {
		element.scrollTop = element.scrollHeight;
	});
	expect((await banner.boundingBox())!.y).toBeCloseTo(pinned.y, 0);
	await page.emulateMedia({ reducedMotion: "reduce" });
	await expect(track).toHaveCSS("animation-name", "none");
	await expect(labels.first()).toBeVisible();
	for (const label of (await labels.all()).slice(1)) await expect(label).toBeHidden();
	await expect(banner).toHaveAccessibleName("Network: Solana Devnet");
});

for (const presentation of ["inline", "popup"] as const) {
	test(`keeps three permissions inline inside a short ${presentation} viewport`, async ({
		page,
	}) => {
		await mockAuthenticatedPages(page);
		await page.emulateMedia({ reducedMotion: "reduce" });
		await page.setViewportSize({ width: 320, height: 480 });
		await page.goto(
			presentation === "inline" ? "/?surface=inline&radius=md" : "/popup?mode=email-review",
		);
		if (presentation === "inline") {
			await page.getByRole("button", { name: "Open playground menu", exact: true }).click();
			await controls(page).getByRole("button", { name: "Email approval", exact: true }).click();
		}
		const account = page.locator("[data-vegakey-account-surface]");
		const trigger = account.getByRole("button", { name: "Permissions (3 requested)", exact: true });
		const approve = account.getByRole("button", { name: "Approve", exact: true });
		await approve.scrollIntoViewIfNeeded();
		await expect(approve).toBeInViewport();
		await expect(trigger).toHaveCount(0);
		const list = account.getByLabel("Requested access");
		await expect(list).toBeVisible();
		await expect(list.getByRole("term")).toHaveText(["User ID", "Email address", "Wallet address"]);
		await list.scrollIntoViewIfNeeded();
		await expect(list).toBeInViewport({ ratio: 1 });
	});
}

test("restores square corners from the URL and ignores retired style variants", async ({
	page,
}) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	for (const variant of ["solid", "outline", "soft"]) {
		await page.goto(`/?variant=${variant}`);
		const launcher = page.locator("[data-vegakey-account-launcher]");
		await expect(launcher).toHaveAttribute("data-vegakey-launcher-material", "glass");
		await page.getByRole("button", { name: "Button", exact: true }).click();
		await expect(page.getByRole("group", { name: "Button style" })).toHaveCount(0);
		const corners = page.getByRole("group", { name: "Button corners" });
		await corners.getByRole("button", { name: "None", exact: true }).click();
		await expect(launcher).toHaveCSS("border-radius", "0px");
		await page.getByRole("tab", { name: "React", exact: true }).click();
		await expect(page.getByTestId("account-code-panel")).toContainText(
			'radius: "none", size: "md", variant: "solid",',
		);
		await page.goto(`/?radius=none&variant=${variant}`);
		await expect(launcher).toHaveCSS("border-radius", "0px");
		await expect(launcher).toHaveAttribute("data-vegakey-launcher-material", "glass");
	}
});

test("keeps the website badge bounded and follows the selected corners", async ({ page }) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	for (const radius of ["sm", "pill"] as const) {
		await page.goto(`/?surface=inline&radius=${radius}`);
		await page.locator("[data-vegakey-account-launcher]").click();
		const badge = page.locator("[data-vegakey-requesting-website]");
		const path = badge.locator("[data-vegakey-control-surface-path]");
		await expect(path).toHaveAttribute(
			"d",
			radius === "pill" ? /A 16\.0000 16\.0000/ : /^M 8\.0000 0 L .* C /,
		);
		await badge.locator("[data-vegakey-website-name]").evaluate((name) => {
			name.textContent = "a-very-long-requesting-website-name.with-many-subdomains.example.com";
		});
		for (const width of [1280, 320]) {
			await page.setViewportSize({ width, height: 800 });
			await expect.poll(async () => (await badge.boundingBox())!.width).toBeLessThanOrEqual(240);
			const header = page.locator("[data-vegakey-account-surface] header");
			expect(await header.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
				true,
			);
			const name = badge.locator("[data-vegakey-website-name]");
			await expect(name).toHaveCSS("text-overflow", "ellipsis");
			expect(await name.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(
				true,
			);
			await expect(badge.locator("svg[data-central-icon]")).toHaveCSS("width", "16px");
		}
		await expect(badge).not.toHaveAttribute("href");
		await expect(badge).not.toHaveAttribute("tabindex");
	}
});

test("selects full pill corners with XXL and restores them from the URL and in popup", async ({
	page,
}) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.goto("/?surface=inline");
	await page.getByRole("button", { name: "Button", exact: true }).click();
	const corners = page.getByRole("group", { name: "Button corners" });
	await corners.getByRole("button", { name: "XXL", exact: true }).click();
	await expect(corners.getByRole("button", { name: "XXL", exact: true })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	const launcher = page.locator("[data-vegakey-account-launcher]");
	await expect(launcher).toHaveAttribute("data-vegakey-corner", "round");
	await expect(launcher).toHaveCSS("border-radius", "999px");
	await page.goto("/?surface=inline&radius=pill");
	await page.locator("[data-vegakey-account-launcher]").click();
	const dialog = page.getByRole("dialog", { name: "Account preview" });
	for (const control of [
		dialog.locator("[data-vegakey-input-shell]"),
		dialog.getByRole("button", { name: "Continue with email" }),
		dialog.getByRole("button", { name: "Continue with passkey" }),
	]) {
		await expect(control).toHaveCSS("corner-shape", "round");
		await expect(control.locator("[data-vegakey-control-surface-path]")).toHaveAttribute(
			"d",
			/A 24\.0000 24\.0000/,
		);
	}
	await expect(dialog.locator("[data-vegakey-account-dialog-shell]")).toHaveCSS(
		"border-radius",
		"32px",
	);
	await page.goto("/popup?radius=pill");
	await expect(
		page
			.getByRole("button", { name: "Continue with email" })
			.locator("[data-vegakey-control-surface-path]"),
	).toHaveAttribute("d", /A 24\.0000 24\.0000/);
});

test("keeps account control fills in measured squircles without native corner support", async ({
	page,
}) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.goto("/?surface=inline&appearance=dark&radius=md");
	await page.addStyleTag({ content: "* { corner-shape: round !important; }" });
	await page.locator("[data-vegakey-account-launcher]").click();
	const dialog = page.getByRole("dialog", { name: "Account preview" });
	const email = dialog.getByRole("textbox", { name: "Email address" });
	const field = dialog.locator("[data-vegakey-input-shell]");
	const submit = dialog.getByRole("button", { name: "Continue with email" });
	const passkey = dialog.getByRole("button", { name: "Continue with passkey" });
	const close = dialog.getByRole("button", { name: "Close account" });
	for (const control of [field, submit, passkey, close]) {
		const radius = await control.evaluate((el) =>
			Number.parseFloat(getComputedStyle(el).borderRadius),
		);
		await expect(control).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
		await expect(control).toHaveCSS("clip-path", "none");
		await expect(control.locator("[data-vegakey-control-surface-body]")).toHaveCSS(
			"clip-path",
			/^path\(/,
		);
		await expect(control.locator("[data-vegakey-control-surface-path]")).toHaveAttribute(
			"d",
			new RegExp(`^M ${radius.toFixed(4).replace(".", "\\.")} 0 L .* C `),
		);
	}
	await close.focus();
	await page.mouse.move(0, 0);
	const restingFill = await field
		.locator("[data-vegakey-control-surface-body]")
		.evaluate((el) => getComputedStyle(el).backgroundColor);
	await email.focus();
	await expect(field.locator("[data-vegakey-control-surface-body]")).not.toHaveCSS(
		"background-color",
		restingFill,
	);
	await submit.hover();
	await page.mouse.down();
	await expect(submit).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
	await page.mouse.up();
	await submit.evaluate((el) => {
		(el as HTMLButtonElement).disabled = true;
	});
	await expect(submit).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
	await page.keyboard.press("Tab");
	await passkey.focus();
	await expect(passkey).toHaveCSS("outline-style", "none");
	await page.setViewportSize({ width: 375, height: 480 });
	await expect(field.locator("[data-vegakey-control-surface-body]")).toHaveCSS(
		"clip-path",
		/^path\(/,
	);
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("shares button rounding across in-page and popup account surfaces", async ({ page }) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.setViewportSize({ width: 1280, height: 1000 });
	for (const [radius, size] of [
		["none", "xs"],
		["none", "lg"],
		["sm", "md"],
		["md", "md"],
		["lg", "md"],
		["xl", "md"],
		["xl", "xs"],
		["xl", "lg"],
	] as const) {
		for (const presentation of ["inline", "popup"] as const) {
			await page.goto(`/?surface=${presentation}&radius=${radius}&size=${size}`);
			const launcher = page.locator("[data-vegakey-account-launcher]");
			const corners = await launcher.evaluate((element) => getComputedStyle(element).borderRadius);
			let accountPage = page;
			if (presentation === "popup") {
				const popup = page.waitForEvent("popup");
				await launcher.click();
				accountPage = await popup;
				const query = new URL(accountPage.url()).searchParams;
				expect(query.get("radius")).toBe(radius);
				expect(query.get("size")).toBe(size);
			} else {
				await launcher.click();
			}
			const account = accountPage.locator("[data-vegakey-account-surface]");
			const scroll = account.locator("..");
			const shell = scroll.locator("..");
			for (const element of [
				shell,
				scroll,
				account.locator("[data-vegakey-input-shell]"),
				account.getByRole("button", { name: "Continue with email" }),
				account.getByRole("button", { name: "Continue with passkey" }),
				account.getByRole("button", { name: "Close account" }),
			]) {
				await expect(element).toHaveCSS("border-radius", corners);
			}
			const path = shell.locator(
				":scope > [data-vegakey-control-surface] [data-vegakey-control-surface-path]",
			);
			await expect(path).toHaveAttribute(
				"d",
				Number.parseFloat(corners) === 0
					? /^M 0(?:\.0000)? 0 L /
					: new RegExp(`^M ${Number.parseFloat(corners).toFixed(4).replace(".", "\\.")} 0 L `),
			);
			await expect(scroll).toHaveCSS("overflow-y", presentation === "popup" ? "hidden" : "clip");
			await expect(account.locator("[data-vegakey-account-content]")).toHaveCSS(
				"overflow-y",
				"auto",
			);
			if (presentation === "popup") await accountPage.close();
			else await page.keyboard.press("Escape");
		}
	}
});

for (const reducedMotion of ["no-preference", "reduce"] as const) {
	test(`smooths email page changes with ${reducedMotion} motion without resetting the form`, async ({
		page,
	}) => {
		await page.emulateMedia({ reducedMotion });
		await page.addInitScript(() => {
			const animate = Element.prototype.animate;
			Element.prototype.animate = function (keyframes, options) {
				if (this.hasAttribute("data-vegakey-account-page")) {
					this.setAttribute("data-test-page-motion", JSON.stringify({ keyframes, options }));
				}
				return animate.call(this, keyframes, options);
			};
		});
		await page.route("**/api/v1/account/start", (route) =>
			route.fulfill({ json: { next: "verification" } }),
		);
		await page.route("**/api/v1/account/session", (route) =>
			route.fulfill({ json: { expiresAt: null, user: null } }),
		);
		await page.goto("/?surface=inline");
		await page.locator("[data-vegakey-account-launcher]").click();
		const surface = page.locator("[data-vegakey-account-surface]");
		const header = surface.locator("header");
		const footer = surface.locator("[data-vegakey-account-footer]");
		// Let the host's opening animation finish before comparing fixed landmarks.
		await expect(surface).toHaveCSS("transform", "none");
		await surface.evaluate(async (element) => {
			await Promise.all(
				(element.closest("dialog") ?? element)
					.getAnimations({ subtree: true })
					.filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
					.map((animation) => animation.finished.catch(() => {})),
			);
		});
		const before = { header: await header.boundingBox(), footer: await footer.boundingBox() };
		await surface.getByRole("textbox", { name: "Email address" }).fill("alex@example.test");
		await surface.getByRole("button", { name: "Continue with email" }).click();
		const digit = surface.getByRole("textbox", { name: "Digit 1", exact: true });
		await expect(digit).toBeFocused();
		const content = surface.locator("[data-vegakey-account-page]");
		if (reducedMotion === "reduce")
			await expect(content).not.toHaveAttribute("data-test-page-motion");
		else {
			await expect(content).toHaveAttribute("data-test-page-motion", /translateY\(8px\)/);
			const motion = JSON.parse((await content.getAttribute("data-test-page-motion"))!);
			expect(motion.options.duration).toBe(250);
		}
		expect(await header.boundingBox()).toEqual(before.header);
		expect(await footer.boundingBox()).toEqual(before.footer);
		await digit.fill("2");
		await expect(digit).toHaveValue("2");
		await surface.getByRole("button", { name: "Use a different email" }).click();
		await expect(surface.getByRole("textbox", { name: "Email address" })).toHaveValue(
			"alex@example.test",
		);
	});
}

test("keeps review headings free of focus outlines while retaining control focus", async ({
	page,
}) => {
	await mockAuthenticatedPages(page);
	await page.goto("/?surface=inline");
	for (const label of ["Email approval", "Passkey approval"]) {
		await controls(page).getByRole("button", { name: label, exact: true }).click();
		const surface = page.locator("[data-vegakey-account-surface]");
		const heading = surface.getByRole("heading", { name: "Permissions", exact: true });
		await expect(heading).toBeFocused();
		await expect(heading).toHaveCSS("outline-style", "none");
		await page.keyboard.press("Tab");
		const trigger = surface.locator("button:focus");
		await expect(trigger).toHaveCount(1);
		await expect(trigger).toHaveCSS("outline-style", "none");
		await page.keyboard.press("Escape");
	}
});

for (const appearance of ["light", "dark"]) {
	test(`keeps ${appearance} verification cells square and gray with squircle corners`, async ({
		page,
	}) => {
		await page.route("**/api/v1/account/start", (route) =>
			route.fulfill({ json: { next: "verification" } }),
		);
		await page.route("**/api/v1/account/session", (route) =>
			route.fulfill({ json: { expiresAt: null, user: null } }),
		);
		await page.setViewportSize({ width: 1280, height: 1000 });
		await page.goto(`/?surface=inline&radius=pill&size=md&appearance=${appearance}`);
		await page.locator("[data-vegakey-account-launcher]").click();
		const dialog = page.getByRole("dialog", { name: "Account preview" });
		const fieldFill = appearance === "light" ? "rgb(244, 244, 245)" : "rgb(26, 26, 26)";
		await dialog.getByRole("textbox", { name: "Email address" }).fill("alex@example.test");
		await dialog.getByRole("button", { name: "Continue with email" }).click();
		const digit = dialog.getByRole("textbox", { name: "Digit 1", exact: true });
		const cell = digit.locator("..");
		// Measured controls share the 48px field height and fit six equal columns.
		await expect(cell).toHaveCSS("height", "48px");
		await expect(cell).toHaveCSS("width", "48px");
		await expect(cell).toHaveCSS("border-radius", "16px");
		await expect(digit).toHaveCSS("outline-style", "none");
		const idleCell = dialog.getByRole("textbox", { name: "Digit 2", exact: true }).locator("..");
		await expect(idleCell.locator("[data-vegakey-control-surface-body]")).toHaveCSS(
			"background-color",
			fieldFill,
		);
		await expect(idleCell.locator("[data-vegakey-control-surface-path]")).toHaveCSS(
			"stroke",
			"rgba(0, 0, 0, 0)",
		);
		await expect(cell.locator("[data-vegakey-control-surface-path]")).toHaveAttribute(
			"d",
			/^M 16\.0000 0 L /,
		);
		await digit.fill("1");
		await expect(cell.locator(":scope > span:not([data-vegakey-control-surface])")).toHaveCSS(
			"font-size",
			"16px",
		);
		await page.setViewportSize({ width: 375, height: 667 });
		const compactCell = (await cell.boundingBox())!;
		expect(compactCell.width).toBeGreaterThanOrEqual(40);
		expect(compactCell.width).toBeLessThanOrEqual(48);
		expect(compactCell.height).toBeCloseTo(compactCell.width, 1);
		await expect(cell).toHaveCSS("border-radius", "16px");
	});
}

test("keeps compact account shells rounded and fits the complete request in short viewports", async ({
	page,
}) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.setViewportSize({ width: 375, height: 480 });
	for (const presentation of ["inline", "popup"] as const) {
		await page.goto(presentation === "inline" ? "/?surface=inline&radius=md" : "/popup");
		if (presentation === "inline") await page.locator("[data-vegakey-account-launcher]").click();
		const account = page.locator("[data-vegakey-account-surface]");
		const scroll = account.locator("..");
		await expect(scroll).toHaveCSS("border-radius", "12px");
		await expect(scroll).toHaveCSS("overflow-y", presentation === "popup" ? "hidden" : "clip");
		await expect(account.locator("[data-vegakey-account-content]")).toHaveCSS("overflow-y", "auto");
		const bounds = (await scroll.boundingBox())!;
		if (presentation === "inline") {
			expect(bounds.x).toBeGreaterThanOrEqual(16);
			expect(bounds.y).toBeGreaterThanOrEqual(16);
			expect(bounds.width).toBeLessThanOrEqual(343);
			expect(bounds.height).toBeLessThanOrEqual(448);
		} else {
			expect(bounds.x).toBe(0);
			expect(bounds.y).toBe(0);
			expect(bounds.width).toBe(375);
			expect(bounds.height).toBeLessThanOrEqual(480);
		}
		expect(await scroll.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
			true,
		);
		const passkey = account.getByRole("button", { name: "Continue with passkey" });
		await passkey.scrollIntoViewIfNeeded();
		await expect(passkey).toBeInViewport();
		const website = account.locator("[data-vegakey-requesting-website]");
		await website.scrollIntoViewIfNeeded();
		await expect(website).toBeInViewport();
		await expect(website).not.toHaveAttribute("href");
		await expect(account).toBeVisible();
	}
});

for (const presentation of ["inline", "popup"] as const) {
	test(`closes the ${presentation} after confirmed email sign-in review approval`, async ({
		page,
		context,
	}) => {
		let passwordBody: unknown;
		let signedOut = false;
		await context.route("**/api/v1/account/sign-out", async (route) => {
			signedOut = true;
			await route.fulfill({ json: { status: true } });
		});
		await context.route("**/api/v1/account/start", async (route) => {
			expect(route.request().postDataJSON()).toEqual({
				email: "alex@example.test",
				method: "email-code",
			});
			await route.fulfill({ json: { next: "password" } });
		});
		await context.route("**/api/v1/account/password", async (route) => {
			passwordBody = route.request().postDataJSON();
			await route.fulfill({ json: { status: true } });
		});
		await context.route("**/api/v1/account/session", async (route) => {
			await route.fulfill({
				json: {
					expiresAt: signedOut ? null : Date.UTC(2099, 0, 1),
					user: signedOut ? null : { id: "account-alex", email: "alex@example.test", name: "Alex" },
				},
			});
		});
		await page.goto(`/?surface=${presentation}`);
		const popupOpened = presentation === "popup" ? page.waitForEvent("popup") : null;
		await page.locator("[data-vegakey-account-launcher]").click();
		const popup = popupOpened ? await popupOpened : null;
		const dialog = popup
			? popup.locator("[data-vegakey-account-surface]")
			: page.getByRole("dialog");
		await dialog.getByRole("textbox", { name: "Email address" }).fill("alex@example.test");
		await dialog.getByRole("button", { name: "Continue with email" }).click();
		await dialog.getByLabel("Password", { exact: true }).fill("test-password-123");
		await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
		await expect(dialog.getByRole("heading", { name: "Authorize this app" })).toBeVisible();
		await expect(dialog.getByText("alex@example.test", { exact: true })).toBeVisible();
		await expect(dialog.getByLabel("Requested access")).toHaveCount(0);
		await expect(dialog.getByRole("button", { name: "Permissions (3 requested)" })).toBeVisible();
		await dialog.getByRole("button", { name: "Approve", exact: true }).click();
		if (popup) await expect.poll(() => popup.isClosed()).toBe(true);
		else {
			await expect(dialog).toHaveCount(0);
			await expect(page.locator("[data-vegakey-account-launcher]")).toBeFocused();
		}
		await expect(
			page.getByText("Request preview complete. No app access was granted.", { exact: true }),
		).toHaveCount(0);
		expect(passwordBody).toEqual({
			email: "alex@example.test",
			password: "test-password-123",
			mode: "sign-in",
		});
		const launcher = page.locator("[data-vegakey-account-launcher]");
		await expect(launcher).toHaveText("Sign out");
		await launcher.click();
		await expect(launcher).toHaveText("Sign in");
		expect(signedOut).toBe(true);
		if (presentation === "inline") {
			await launcher.click();
			await expect(
				page.getByRole("dialog").getByRole("textbox", { name: "Email address" }),
			).toHaveValue("");
		}
	});
}

for (const presentation of ["inline", "popup"] as const) {
	for (const mode of ["sign-in-review", "email-review"] as const) {
		test(`signs ${mode} preview and waits for server confirmation in ${presentation}`, async ({
			page,
			context,
			baseURL,
		}) => {
			const origin = new URL(baseURL!);
			origin.hostname = "localhost";
			await context.addInitScript(() => {
				// Count requests while leaving the native browser ceremony intact.
				const nativeGet = navigator.credentials.get.bind(navigator.credentials);
				const state = window as Window & { nativePasskeyRequests?: number };
				state.nativePasskeyRequests = 0;
				Object.defineProperty(navigator.credentials, "get", {
					configurable: true,
					value: (options: CredentialRequestOptions) => {
						state.nativePasskeyRequests! += 1;
						return nativeGet(options);
					},
				});
			});
			let credentialId = "";
			let privateKey = "";
			let optionsRequests = 0;
			let verifications = 0;
			let confirmed = false;
			let challenge = "";
			// Hold the successful retry so premature dismissal is observable.
			let allowVerification!: () => void;
			const verificationAllowed = new Promise<void>((resolve) => {
				allowVerification = resolve;
			});
			const accountCalls: string[] = [];
			await context.route("**/api/v1/account/**", async (route) => {
				const path = new URL(route.request().url()).pathname.replace("/api/v1/account/", "");
				accountCalls.push(path);
				if (path === "session") {
					await route.fulfill({
						json: {
							expiresAt: Date.UTC(2099, 0, 1),
							user: { id: "preview-account", email: "person@example.test", name: "Person" },
						},
					});
				} else if (path === "passkey/authentication-options") {
					optionsRequests += 1;
					challenge = Buffer.alloc(32, optionsRequests).toString("base64url");
					await route.fulfill({
						json: {
							challenge,
							rpId: "localhost",
							allowCredentials: [{ type: "public-key", id: credentialId }],
							userVerification: "required",
						},
					});
				} else if (path === "passkey/authentication-verify") {
					const { response } = route.request().postDataJSON();
					expect(response.id).toBe(credentialId);
					expect(response.type).toBe("public-key");
					const clientData = Buffer.from(response.response.clientDataJSON, "base64url");
					expect(JSON.parse(clientData.toString())).toMatchObject({
						type: "webauthn.get",
						challenge,
						origin: origin.origin,
					});
					const authenticatorData = Buffer.from(response.response.authenticatorData, "base64url");
					expect(authenticatorData[32]! & 0x05).toBe(0x05);
					expect(
						verifySignature(
							"sha256",
							Buffer.concat([authenticatorData, createHash("sha256").update(clientData).digest()]),
							createPublicKey(
								createPrivateKey({
									key: Buffer.from(privateKey, "base64"),
									format: "der",
									type: "pkcs8",
								}),
							),
							Buffer.from(response.response.signature, "base64url"),
						),
					).toBe(true);
					verifications += 1;
					if (verifications === 1) {
						await route.fulfill({ status: 400, json: { error: { code: "INVALID_PROOF" } } });
						return;
					}
					await verificationAllowed;
					confirmed = true;
					await route.fulfill({ json: { verified: true } });
				} else throw new Error(`Unexpected account call: ${path}`);
			});
			const grantCalls: string[] = [];
			context.on("request", (request) => {
				if (new URL(request.url()).pathname.startsWith("/api/v1/approvals"))
					grantCalls.push(request.url());
			});
			await page.goto(`${origin.origin}/?surface=${presentation}`);
			const popupOpened = presentation === "popup" ? page.waitForEvent("popup") : null;
			const opener = page
				.getByRole("complementary", { name: "Account configuration" })
				.getByRole("button", {
					name: mode === "email-review" ? "Email approval" : "Passkey approval",
					exact: true,
				});
			await opener.click();
			const popup = popupOpened ? await popupOpened : null;
			const browserPage = popup ?? page;
			await expect(browserPage.locator("[data-vegakey-account-surface]")).toBeVisible();
			const cdp = await context.newCDPSession(browserPage);
			await cdp.send("WebAuthn.enable");
			const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
				options: {
					protocol: "ctap2",
					transport: "internal",
					hasResidentKey: true,
					hasUserVerification: true,
					isUserVerified: true,
					automaticPresenceSimulation: true,
				},
			});
			credentialId = await browserPage.evaluate(async () => {
				const credential = (await navigator.credentials.create({
					publicKey: {
						challenge: crypto.getRandomValues(new Uint8Array(32)),
						rp: { id: "localhost", name: "Preview test" },
						user: { id: new Uint8Array([1]), name: "person", displayName: "Person" },
						pubKeyCredParams: [{ type: "public-key", alg: -7 }],
						authenticatorSelection: { residentKey: "required", userVerification: "required" },
					},
				})) as PublicKeyCredential;
				return credential.id;
			});
			const original = (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials;
			expect(original).toHaveLength(1);
			privateKey = original[0]!.privateKey;
			const nativeRequests = () =>
				browserPage.evaluate(
					() => (window as Window & { nativePasskeyRequests?: number }).nativePasskeyRequests,
				);
			const review = popup
				? popup.locator("[data-vegakey-account-surface]")
				: page.getByRole("dialog");
			await expect(review.getByRole("heading", { name: "Authorize this app" })).toBeVisible();
			expect(await nativeRequests()).toBe(0);
			expect(optionsRequests).toBe(0);
			expect(verifications).toBe(0);
			const approve = review.getByRole("button", { name: "Approve", exact: true });
			await approve.click();
			await expect(review.getByRole("alert")).toBeVisible();
			await expect(approve).toBeEnabled();
			expect(await nativeRequests()).toBe(1);
			expect(verifications).toBe(1);
			await expect(review.getByRole("heading", { name: "Authorize this app" })).toBeVisible();
			try {
				await approve.click();
				await expect.poll(() => verifications).toBe(2);
				expect(await nativeRequests()).toBe(2);
				await expect(review.getByRole("status")).toHaveText("Approving…");
				await expect(
					review.locator('[data-vegakey-account-completion-mark="loading"]'),
				).toBeVisible();
				await expect(approve).toBeHidden();
				expect(browserPage.isClosed()).toBe(false);
				expect(confirmed).toBe(false);
				const current = (await cdp.send("WebAuthn.getCredentials", { authenticatorId }))
					.credentials;
				expect(current[0]!.signCount).toBe(original[0]!.signCount + 2);
			} finally {
				allowVerification();
			}
			await expect(review.getByRole("status")).toHaveText("Success");
			if (popup) await expect.poll(() => popup.isClosed()).toBe(true);
			else {
				await expect(review).toHaveCount(0);
				await expect(opener).toBeFocused();
			}
			await expect(
				page.getByText("Request preview complete. No app access was granted.", { exact: true }),
			).toHaveCount(0);
			expect(
				accountCalls.every((path) =>
					["session", "passkey/authentication-options", "passkey/authentication-verify"].includes(
						path,
					),
				),
			).toBe(true);
			expect(grantCalls).toEqual([]);
		});
	}
}

for (const skipPasskey of [false, true]) {
	test(`verifies an email code then ${skipPasskey ? "skips cancelled optional passkey setup" : "creates a passkey for the verified account"}`, async ({
		page,
		context,
	}) => {
		if (skipPasskey)
			await context.addInitScript(() => {
				Object.defineProperty(navigator.credentials, "create", {
					configurable: true,
					value: async () => {
						throw new DOMException("Cancelled", "NotAllowedError");
					},
				});
			});
		const cdp = await context.newCDPSession(page);
		await cdp.send("WebAuthn.enable");
		const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
			options: {
				protocol: "ctap2",
				transport: "internal",
				hasResidentKey: true,
				hasUserVerification: true,
				isUserVerified: true,
				automaticPresenceSimulation: true,
			},
		});
		let verified = false;
		let enrolled = false;
		let inventoryChecks = 0;
		let credentialId = "fixture-credential";
		await page.route("**/api/v1/account/**", async (route) => {
			const path = new URL(route.request().url()).pathname.replace("/api/v1/account/", "");
			if (path === "start") {
				expect(route.request().postDataJSON()).toEqual({
					email: "alex@example.test",
					method: "email-code",
				});
				await route.fulfill({ json: { next: "verification" } });
			} else if (path === "verify") {
				expect(route.request().postDataJSON()).toEqual({
					email: "alex@example.test",
					otp: "123456",
				});
				verified = true;
				await route.fulfill({ json: { status: true } });
			} else if (path === "session") {
				await route.fulfill({
					json: {
						expiresAt: verified ? Date.UTC(2099, 0, 1) : null,
						user: verified
							? { id: "verified-email-account", email: "alex@example.test", name: "Alex" }
							: null,
					},
				});
			} else if (path === "passkeys") {
				expect(verified).toBe(true);
				inventoryChecks++;
				await route.fulfill({ json: [] });
			} else if (path === "wallet") {
				await route.fulfill({
					json: {
						status: "ready",
						wallet: {
							accountId: "verified-email-account",
							passkeyId: "fixture-passkey",
							credentialId,
							programAddress: "fixture-program",
							walletAddress: "fixture-wallet",
							address: "fixture-vault",
							genesisHash: "fixture-genesis",
							network: "devnet",
							origins: [new URL(route.request().url()).origin],
							rpId: "localhost",
						},
					},
				});
			} else if (path === "passkey/registration-options") {
				expect(verified).toBe(true);
				await route.fulfill({
					json: {
						expiresAt: Date.UTC(2099, 0, 1),
						challenge: "c2VydmVyLWdlbmVyYXRlZC1jaGFsbGVuZ2U",
						rp: { name: "Vegakey", id: "localhost" },
						user: {
							id: "dmVyaWZpZWQtZW1haWwtdXNlcg",
							name: "alex@example.test",
							displayName: "Alex",
						},
						pubKeyCredParams: [{ type: "public-key", alg: -7 }],
						authenticatorSelection: { residentKey: "required", userVerification: "required" },
						attestation: "none",
						timeout: 60000,
					},
				});
			} else if (path === "passkey/registration-verify") {
				const body = route.request().postDataJSON();
				expect(body.response.type).toBe("public-key");
				expect(body.response.response.attestationObject).toBeTruthy();
				credentialId = body.response.id;
				enrolled = true;
				await route.fulfill({ json: { verified: true } });
			} else {
				throw new Error(`Unexpected account call: ${path}`);
			}
		});
		const port = process.env.ACCOUNTS_PLAYGROUND_PORT ?? "5178";
		await page.goto(`http://localhost:${port}/?surface=inline`);
		await page.locator("[data-vegakey-account-launcher]").click();
		const dialog = page.getByRole("dialog");
		await expect(
			dialog.getByRole("button", { name: "Create a new account", exact: true }),
		).toHaveCount(0);
		await dialog.getByRole("textbox", { name: "Email address" }).fill("alex@example.test");
		await dialog.getByRole("button", { name: "Continue with email" }).click();
		await expect(dialog.getByRole("heading", { name: "Check your email" })).toBeVisible();
		await expect(dialog.getByRole("button", { name: "Continue with passkey" })).toHaveCount(0);
		await expect(dialog.getByRole("button", { name: /^Permissions/ })).toHaveCount(0);
		await expect(dialog.getByRole("button", { name: "Use a different email" })).toBeVisible();
		await dialog.screenshot({ path: test.info().outputPath("email-code-desktop.png") });
		await page.setViewportSize({ width: 320, height: 700 });
		await expect(dialog.getByRole("group", { name: "Verification code" })).toBeVisible();
		const fits = await dialog.evaluate((element) => {
			const bounds = element.getBoundingClientRect();
			return [...element.querySelectorAll('[aria-label^="Digit "]')].every((input) => {
				const digit = input.getBoundingClientRect();
				return digit.left >= bounds.left && digit.right <= bounds.right;
			});
		});
		expect(fits).toBe(true);
		await dialog.screenshot({ path: test.info().outputPath("email-code-compact.png") });
		await page.setViewportSize({ width: 1280, height: 800 });
		await dialog.getByLabel("Digit 1", { exact: true }).focus();
		await page.keyboard.type("123456");
		if (skipPasskey) {
			await expect(dialog.getByRole("button", { name: "Not now", exact: true })).toBeVisible();
			await expect(
				dialog.getByRole("button", { name: "Create a new account", exact: true }),
			).toHaveCount(0);
			await dialog.getByRole("button", { name: "Not now", exact: true }).click();
		}
		await expect(dialog.getByRole("heading", { name: "Authorize this app" })).toBeVisible();
		expect(inventoryChecks).toBe(1);
		expect(enrolled).toBe(!skipPasskey);
		const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
		expect(credentials).toHaveLength(skipPasskey ? 0 : 1);
		if (!skipPasskey) expect(credentials[0]?.rpId).toBe("localhost");
		await expect(dialog.getByText("alex@example.test", { exact: true })).toBeVisible();
	});
}

test("controls requesting website expansion in modal and popup previews", async ({
	page,
	baseURL,
}) => {
	const url = new URL(baseURL!);
	url.hostname = "playground.vegakey.localhost";
	const shortHost = `vegakey.localhost:${url.port}`;
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.goto(url.href, { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "Security", exact: true }).click();
	const setting = page.getByRole("group", { name: "Show subdomains", exact: true });
	await expect(setting.getByRole("button", { name: "Hide", exact: true })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	const code = page.getByTestId("account-code-panel");
	await expect(code).toContainText("security={{ showSubdomains: false }}");
	const launcher = page.getByRole("button", { name: "Open sign in in this page" });
	await launcher.click();
	const badge = page.locator("[data-vegakey-requesting-website]");
	await expect(badge).toHaveText(shortHost);
	await expect(badge).toHaveRole("button");
	await expect(badge).toHaveAttribute("aria-expanded", "false");
	await expect(badge).toHaveAttribute("title", url.host);
	await badge.hover();
	await expect(badge).toHaveCSS("cursor", "pointer");
	await expect(badge).toHaveText(url.host);
	await expect(badge).toHaveAttribute("aria-expanded", "true");
	await page.mouse.move(0, 0);
	await expect(badge).toHaveText(shortHost);
	await expect(badge).toHaveAttribute("aria-expanded", "false");
	await expect(badge.locator("[inert]")).toHaveCount(0);
	await expect(badge).toHaveCSS("transform", "none");
	expect((await badge.boundingBox())!.height).toBeGreaterThanOrEqual(40);
	await expect(badge.locator("[data-vegakey-control-surface]")).toHaveCSS("height", "32px");
	const account = page.locator("[data-vegakey-account-surface]");
	const shell = account.locator("..");
	const beforeExpansion = (await shell.boundingBox())!;
	const shortWidth = (await badge.boundingBox())!.width;
	const frames = await badge.evaluate(async (element) => {
		const surface = element.closest("[data-vegakey-account-surface]")!;
		const shellElement = surface.parentElement!;
		const samples: {
			width: number;
			x: number;
			y: number;
			shellWidth: number;
			height: number;
			overflow: boolean;
			badgeCenter: number;
			iconDistorted: boolean;
			clipsContent: boolean;
		}[] = [];
		const started = performance.now();
		(element as HTMLButtonElement).click();
		while (performance.now() - started < 650) {
			await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
			const bounds = shellElement.getBoundingClientRect();
			const badgeBounds = element.getBoundingClientRect();
			const icon = element.querySelector("[data-vegakey-website-name]")?.previousElementSibling;
			const iconBounds = icon?.getBoundingClientRect();
			samples.push({
				width: element.getBoundingClientRect().width,
				x: bounds.x,
				y: bounds.y,
				shellWidth: bounds.width,
				height: bounds.height,
				badgeCenter: badgeBounds.x + badgeBounds.width / 2,
				iconDistorted: !iconBounds || Math.abs(iconBounds.width - iconBounds.height) > 0.5,
				clipsContent: getComputedStyle(element).overflowX === "clip",
				overflow:
					surface.scrollWidth > surface.clientWidth ||
					shellElement.scrollWidth > shellElement.clientWidth,
			});
		}
		return samples;
	});
	await expect(badge).toHaveText(url.host);
	await expect(badge).toHaveAttribute("aria-expanded", "true");
	await expect(badge).toHaveAttribute("title", url.host);
	const expandedWidth = (await badge.boundingBox())!.width;
	expect(expandedWidth).toBeGreaterThan(shortWidth + 8);
	expect(frames.some(({ width }) => width > shortWidth + 1 && width < expandedWidth - 1)).toBe(
		true,
	);
	for (const [index, frame] of frames.entries()) {
		expect(frame.width).toBeGreaterThanOrEqual(shortWidth - 0.5);
		expect(frame.width).toBeLessThanOrEqual(expandedWidth + 0.5);
		if (index > 0) expect(frame.width).toBeGreaterThanOrEqual(frames[index - 1]!.width - 0.5);
		expect(frame.badgeCenter).toBeCloseTo(frames[0]!.badgeCenter, 0);
		expect(frame.iconDistorted).toBe(false);
		expect(frame.clipsContent).toBe(true);
		expect(frame.x).toBeCloseTo(beforeExpansion.x, 0);
		expect(frame.y).toBeCloseTo(beforeExpansion.y, 0);
		expect(frame.shellWidth).toBeCloseTo(beforeExpansion.width, 0);
		expect(frame.height).toBeCloseTo(beforeExpansion.height, 0);
		expect(frame.overflow).toBe(false);
	}
	await badge.evaluate(async (element) => {
		for (let index = 0; index < 6; index += 1) {
			(element as HTMLButtonElement).click();
			await new Promise((resolve) => setTimeout(resolve, 45));
		}
	});
	await expect(badge).toHaveAttribute("aria-expanded", "true");
	await expect(badge).toHaveText(url.host);
	await expect(badge.locator("[inert]")).toHaveCount(0);
	await page.emulateMedia({ reducedMotion: "reduce" });
	await badge.focus();
	await page.keyboard.press("Enter");
	await expect(badge).toHaveText(shortHost);
	await expect(badge).toHaveAttribute("aria-expanded", "false");
	await expect(badge).toHaveCSS("transform", "none");
	await page.keyboard.press("Space");
	await expect(badge).toHaveText(url.host);
	await expect(badge).toHaveAttribute("aria-expanded", "true");
	await page.keyboard.press("Escape");
	await setting.getByRole("button", { name: "Show", exact: true }).click();
	await expect(code).toContainText("security={{ showSubdomains: true }}");
	await launcher.click();
	await expect(badge).toHaveText(url.host);
	await expect(badge).toHaveAttribute("title", url.host);
	await expect(badge).not.toHaveRole("button");
	await expect(badge).not.toHaveAttribute("aria-expanded");
	await expect(badge).toHaveCSS("height", "32px");
	await page.keyboard.press("Escape");
	await page.getByRole("button", { name: "Popup", exact: true }).click();
	const opened = page.waitForEvent("popup");
	await page.getByRole("button", { name: "Open sign in in popup" }).click();
	const popup = await opened;
	const fullBadge = popup.locator("[data-vegakey-requesting-website]");
	await expect(fullBadge).toHaveText(url.host);
	await expect(fullBadge).toHaveAttribute("title", url.host);
	await expect(fullBadge).not.toHaveRole("button");
	await expect(fullBadge).not.toHaveAttribute("aria-expanded");
	await popup.close();
	await setting.getByRole("button", { name: "Hide", exact: true }).click();
	await page.emulateMedia({ reducedMotion: "reduce" });
	const hiddenOpened = page.waitForEvent("popup");
	await page.getByRole("button", { name: "Open sign in in popup" }).click();
	const hiddenPopup = await hiddenOpened;
	await hiddenPopup.emulateMedia({ reducedMotion: "reduce" });
	const hiddenBadge = hiddenPopup.locator("[data-vegakey-requesting-website]");
	await expect(hiddenBadge).toHaveText(shortHost);
	await expect(hiddenBadge).toHaveRole("button");
	await expect(hiddenBadge).toHaveAttribute("aria-expanded", "false");
	await expect(hiddenBadge).toHaveAttribute("title", url.host);
	await hiddenBadge.hover();
	await expect(hiddenBadge).toHaveCSS("cursor", "pointer");
	const popupShell = hiddenPopup.locator("[data-vegakey-account-surface]").locator("..");
	const popupBounds = await popupShell.boundingBox();
	await hiddenBadge.click();
	await expect(hiddenBadge).toHaveText(url.host);
	await expect(hiddenBadge).toHaveAttribute("aria-expanded", "true");
	await hiddenPopup.mouse.move(0, 0);
	await expect(hiddenBadge).toHaveAttribute("aria-expanded", "true");
	const immediate = await hiddenBadge.evaluate(async (element) => {
		const width = element.getBoundingClientRect().width;
		const transform = getComputedStyle(element).transform;
		await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
		return { width, nextWidth: element.getBoundingClientRect().width, transform };
	});
	expect(immediate.width).toBe(immediate.nextWidth);
	expect(immediate.transform).toBe("none");
	expect(await popupShell.boundingBox()).toEqual(popupBounds);
	expect(await popupShell.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
		true,
	);
	await hiddenBadge.focus();
	await hiddenPopup.keyboard.press("Space");
	await expect(hiddenBadge).toHaveText(shortHost);
	await expect(hiddenBadge).toHaveAttribute("aria-expanded", "false");
	await hiddenPopup.close();
});

for (const appearance of ["light", "dark"] as const) {
	for (const presentation of ["inline", "popup"] as const) {
		test(`keeps sign-in button hierarchy and phone reachable in ${appearance} ${presentation} at 320px`, async ({
			page,
		}, info) => {
			await page.emulateMedia({ reducedMotion: "reduce" });
			await page.setViewportSize({ width: 320, height: 480 });
			for (const emailEnabled of [true, false]) {
				const query = `appearance=${appearance}&emailEnabled=${emailEnabled}`;
				await page.goto(
					presentation === "inline" ? `/?surface=inline&${query}` : `/popup?${query}`,
				);
				if (presentation === "inline")
					await page.locator("[data-vegakey-account-launcher]").click();
				const account = page.locator("[data-vegakey-account-surface]");
				const passkey = account.getByRole("button", { name: "Continue with passkey", exact: true });
				await expect(passkey).toBeEnabled();
				const colors = await passkey.evaluate((element) => {
					const style = getComputedStyle(element);
					return {
						fill: style.getPropertyValue("--vegakey-control-raised-fill").trim(),
						secondary: style.getPropertyValue("--vegakey-secondary-background").trim(),
					};
				});
				expect(colors.fill).toBeTruthy();
				if (emailEnabled) expect(colors.fill).toBe(colors.secondary);
				else expect(colors.fill).toBe(appearance === "light" ? "#0a0a0a" : "#fafafa");
				const phone = account.getByRole("button", { name: "Use a phone", exact: true });
				await expect(phone).toHaveCount(emailEnabled ? 0 : 1);
				await expect(account.getByRole("textbox", { name: "Email address" })).toHaveCount(
					emailEnabled ? 1 : 0,
				);
				if (!emailEnabled) {
					await expect(phone).toBeEnabled();
					expect(
						await phone.evaluate((element) =>
							getComputedStyle(element).getPropertyValue("--vegakey-control-raised-fill").trim(),
						),
					).toBe(colors.secondary);
					await expect(account.getByText("or", { exact: true })).toBeVisible();
					await expect(phone.locator('[data-vegakey-icon="qr-code"]')).toBeVisible();
					await expect(phone).toHaveAttribute(
						"title",
						"Use a passkey on your phone through your browser.",
					);
					await expect(phone).toBeInViewport({ ratio: 1 });
					await expect(passkey).toBeInViewport({ ratio: 1 });
					const content = account.locator("[data-vegakey-account-content]");
					expect(
						await content.evaluate((element) => element.scrollHeight <= element.clientHeight),
					).toBe(true);
					await expect(account.locator("[data-vegakey-account-legal]")).toBeInViewport({
						ratio: 1,
					});
					await expect(account.locator("[data-vegakey-network-banner]")).toBeInViewport({
						ratio: 1,
					});
					await account.screenshot({ path: info.outputPath("passkey-phone-compact.png") });
				}
				expect(
					await account.evaluate((element) => element.scrollWidth <= element.clientWidth),
				).toBe(true);
				expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
					true,
				);
				const bounds = (await account.boundingBox())!;
				expect(bounds.x).toBeGreaterThanOrEqual(0);
				expect(bounds.x + bounds.width).toBeLessThanOrEqual(320);
				expect(bounds.y).toBeGreaterThanOrEqual(0);
				expect(bounds.y + bounds.height).toBeLessThanOrEqual(480);
			}
		});
	}
}

for (const presentation of ["inline", "popup"] as const) {
	test(`requests native phone and ordinary discoverable passkeys through the account adapter in ${presentation}`, async ({
		page,
	}) => {
		await page.addInitScript(() => {
			class BrowserCredential {
				static parseRequestOptionsFromJSON(options: PublicKeyCredentialRequestOptionsJSON) {
					return { ...options, challenge: new Uint8Array([1, 2, 3]) };
				}
				toJSON() {
					return { id: "account-passkey", type: "public-key", response: { signature: "signed" } };
				}
			}
			Object.defineProperty(window, "PublicKeyCredential", {
				configurable: true,
				value: BrowserCredential,
			});
			Object.defineProperty(navigator, "credentials", {
				configurable: true,
				value: {
					get: async (options: CredentialRequestOptions) => {
						if (options.publicKey) {
							(
								window as Window & { capturedPasskeyOptions?: CredentialRequestOptions }
							).capturedPasskeyOptions = options;
						}
						return new BrowserCredential();
					},
				},
			});
		});
		let verified = false;
		let verifications = 0;
		await page.route("**/api/v1/account/**", async (route) => {
			const path = new URL(route.request().url()).pathname.replace("/api/v1/account/", "");
			if (path === "session") {
				await route.fulfill({
					json: {
						expiresAt: verified ? Date.UTC(2099, 0, 1) : null,
						user: verified
							? { id: "phone-account", email: "phone@example.test", name: "Phone user" }
							: null,
					},
				});
			} else if (path === "passkey/authentication-options") {
				await route.fulfill({
					json: {
						challenge: "c2VydmVyLWNoYWxsZW5nZQ",
						rpId: "127.0.0.1",
						allowCredentials: [],
					},
				});
			} else if (path === "passkey/authentication-verify") {
				expect(route.request().postDataJSON()).toEqual({
					response: {
						id: "account-passkey",
						type: "public-key",
						response: { signature: "signed" },
					},
				});
				verified = true;
				verifications += 1;
				await route.fulfill({ json: { verified: true } });
			} else throw new Error(`Unexpected account call: ${path}`);
		});
		for (const phone of [true, false]) {
			verified = false;
			await page.goto(
				presentation === "inline"
					? "/?surface=inline&emailEnabled=false"
					: "/popup?emailEnabled=false",
			);
			if (presentation === "inline") await page.locator("[data-vegakey-account-launcher]").click();
			const account = page.locator("[data-vegakey-account-surface]");
			await expect(
				account.getByRole("button", { name: "Continue with passkey", exact: true }),
			).toBeEnabled();
			expect(
				await page.evaluate(
					() =>
						(window as Window & { capturedPasskeyOptions?: CredentialRequestOptions })
							.capturedPasskeyOptions,
				),
			).toBeUndefined();
			await account
				.getByRole("button", { name: phone ? "Use a phone" : "Continue with passkey", exact: true })
				.click();
			await expect(account.getByRole("heading", { name: "Authorize this app" })).toBeVisible();
			await expect(account.getByText("phone@example.test", { exact: true })).toBeVisible();
			const options = await page.evaluate(
				() =>
					(window as Window & { capturedPasskeyOptions?: CredentialRequestOptions })
						.capturedPasskeyOptions,
			);
			expect(options).toMatchObject({
				publicKey: { rpId: "127.0.0.1", userVerification: "required", allowCredentials: [] },
			});
			expect(options).not.toHaveProperty("uiMode");
			if (phone) expect(options?.publicKey).toHaveProperty("hints", ["hybrid"]);
			else expect(options?.publicKey).not.toHaveProperty("hints");
		}
		expect(verifications).toBe(2);
	});
}

test("disables email sign-in in modal and popup previews", async ({ page }) => {
	await page.goto("/?emailEnabled=false");
	const setting = page.getByRole("group", { name: "Email sign-in", exact: true });
	const code = page.getByTestId("account-code-panel");
	await expect(setting.getByRole("button", { name: "Disabled", exact: true })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await expect(code).toContainText("emailEnabled={false}");
	await page.getByRole("button", { name: "Open sign in in this page" }).click();
	const dialog = page.getByRole("dialog", { name: "Account preview" });
	await expect(dialog.getByRole("button", { name: "Continue with passkey" })).toBeVisible();
	await expect(dialog.getByRole("textbox", { name: "Email address" })).toHaveCount(0);
	await expect(dialog.getByRole("button", { name: "Continue with email" })).toHaveCount(0);
	await expect(dialog.getByText("or", { exact: true })).toBeVisible();
	await dialog.getByRole("button", { name: "Close account" }).click();
	await page
		.getByRole("group", { name: "Account opening mode" })
		.getByRole("button", { name: "Popup", exact: true })
		.click();
	const popupPromise = page.waitForEvent("popup");
	await page.getByRole("button", { name: "Open sign in in popup" }).click();
	const popup = await popupPromise;
	await expect(popup).toHaveURL(/emailEnabled=false/);
	await expect(popup.getByRole("button", { name: "Continue with passkey" })).toBeVisible();
	await expect(popup.getByRole("textbox", { name: "Email address" })).toHaveCount(0);
	await popup.close();
	await setting.getByRole("button", { name: "Enabled", exact: true }).click();
	await expect(code).toContainText("emailEnabled={true}");
	await page
		.getByRole("group", { name: "Account opening mode" })
		.getByRole("button", { name: "Modal", exact: true })
		.click();
	await page.getByRole("button", { name: "Open sign in in this page" }).click();
	await expect(dialog.getByRole("textbox", { name: "Email address" })).toBeVisible();
	await expect(dialog.getByRole("button", { name: "Continue with email" })).toBeVisible();
});

test("shows concise page examples and copies the selected detail level", async ({ page }) => {
	await page.addInitScript(() =>
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: async (value: string) => {
					(window as Window & { copiedAccountCode?: string }).copiedAccountCode = value;
				},
			},
		}),
	);
	await page.goto("/");
	const code = page.getByTestId("account-code-panel").locator("pre code");
	for (const tab of ["React", "SDK"]) {
		await page.getByRole("tab", { name: tab, exact: true }).click();
		const pageCode = await code.innerText();
		expect(pageCode).toContain("onAuthenticated");
		expect(pageCode).not.toMatch(/setInterval|showModal|signOutCookieAccount/);
		await page.getByRole("button", { name: "Show full app", exact: true }).click();
		await expect(code).toContainText("signOutCookieAccount");
		expect((await code.innerText()).split("\n").length).toBeGreaterThan(
			pageCode.split("\n").length * 2,
		);
		await page.getByRole("button", { name: "Copy", exact: true }).click();
		expect(
			await page.evaluate(
				() => (window as Window & { copiedAccountCode?: string }).copiedAccountCode,
			),
		).toBe(await code.innerText());
		await page.getByRole("button", { name: "Show page only", exact: true }).click();
		await expect(code).toHaveText(pageCode);
		await page.getByRole("button", { name: "Copy", exact: true }).click();
		expect(
			await page.evaluate(
				() => (window as Window & { copiedAccountCode?: string }).copiedAccountCode,
			),
		).toBe(pageCode);
	}
});

test("keeps every sidebar configuration group in both UI snippets and copies the selected code", async ({
	page,
}) => {
	test.setTimeout(90_000);
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.addInitScript(() =>
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: async (value: string) => {
					(window as Window & { copiedAccountCode?: string }).copiedAccountCode = value;
				},
			},
		}),
	);
	await page.goto("/?surface=inline");
	await page.getByRole("button", { name: "Show full app", exact: true }).click();
	const code = page.getByTestId("account-code-panel").locator("pre code");
	const choose = async (group: string, name: string) => {
		await page
			.getByRole("group", { name: group, exact: true })
			.getByRole("button", { name, exact: true })
			.click();
	};
	const checkBoth = async (react: string, sdk = react) => {
		await page.getByRole("tab", { name: "React", exact: true }).click();
		await expect(code).toContainText(react);
		await page.getByRole("tab", { name: "SDK", exact: true }).click();
		await expect(code).toContainText(sdk);
	};
	for (const [label, enabled] of [
		["Disabled", false],
		["Enabled", true],
	] as const) {
		await choose("Email sign-in", label);
		await checkBoth(`emailEnabled={${enabled}}`, `emailEnabled: ${enabled}`);
	}
	for (const [label, method] of [
		["Popup", "window.open("],
		["Modal", "showModal()"],
	] as const) {
		await choose("Account opening mode", label);
		await checkBoth(method);
	}
	await page.getByRole("button", { name: "Security", exact: true }).click();
	for (const [label, show] of [
		["Show", true],
		["Hide", false],
	] as const) {
		await choose("Show subdomains", label);
		await checkBoth(
			`security={{ showSubdomains: ${show} }}`,
			`security: { showSubdomains: ${show} }`,
		);
	}
	await page.getByRole("button", { name: "Button", exact: true }).click();
	for (const size of ["xs", "sm", "md", "lg"]) {
		await choose("Button size", size.toUpperCase());
		await checkBoth(`size: "${size}"`);
	}
	for (const [label, radius] of [
		["None", "none"],
		["SM", "sm"],
		["MD", "md"],
		["LG", "lg"],
		["XL", "xl"],
		["XXL", "pill"],
	] as const) {
		await choose("Button corners", label);
		await checkBoth(`radius: "${radius}"`);
	}
	for (const [label, weight] of [
		["Regular", 400],
		["Medium", 500],
		["Semibold", 600],
		["Bold", 700],
	] as const) {
		await choose("Text weight", label);
		await checkBoth(`fontWeight: ${weight}`);
	}
	for (const [label, mark, only] of [
		["No icon", false, false],
		["Icon only", true, true],
		["With icon", true, false],
	] as const) {
		await choose("Button icon", label);
		await checkBoth(
			`showMark={${mark}} iconOnly={${only}}`,
			`showMark: ${mark}, iconOnly: ${only}`,
		);
	}
	await page.getByRole("button", { name: "Appearance", exact: true }).click();
	for (const appearance of ["dark", "light"]) {
		await choose("Preview appearance", appearance === "dark" ? "Dark" : "Light");
		await checkBoth(`appearance="${appearance}"`, `appearance: "${appearance}"`);
	}
	for (const [label, color, material] of [
		["Black", "#0a0a0a", "flat"],
		["White", "#ffffff", "flat"],
		["Glass", "#ffffff", "glass"],
	] as const) {
		await page.getByRole("radio", { name: label, exact: true }).check();
		await checkBoth(`ctaColor: "${color}"`);
		await checkBoth(`material: "${material}"`);
	}
	// Edit after each tab selection so Copy cannot use a stale tab or configuration.
	for (const [tab, weight] of [
		["React", "Regular"],
		["SDK", "Bold"],
	] as const) {
		await page.getByRole("tab", { name: tab, exact: true }).click();
		await choose("Text weight", weight);
		await expect(code).toContainText(`fontWeight: ${weight === "Regular" ? 400 : 700}`);
		const visibleCode = await code.innerText();
		await page
			.getByTestId("account-code-panel")
			.getByRole("button", { name: "Copy", exact: true })
			.click();
		await expect
			.poll(() =>
				page.evaluate(() => (window as Window & { copiedAccountCode?: string }).copiedAccountCode),
			)
			.toBe(visibleCode);
		await expect(
			page.getByTestId("account-code-panel").getByRole("button", { name: "Copied", exact: true }),
		).toBeVisible();
		await choose("Text weight", weight === "Regular" ? "Bold" : "Regular");
		const copy = page
			.getByTestId("account-code-panel")
			.getByRole("button", { name: "Copy", exact: true });
		await expect(copy).toBeVisible();
		await copy.click();
		await expect(
			page.getByTestId("account-code-panel").getByRole("button", { name: "Copied", exact: true }),
		).toBeVisible();
		await choose("Button icon", tab === "React" ? "No icon" : "With icon");
		await expect(copy).toBeVisible();
	}
});

test("keeps each selected page and experience in both UI snippets", async ({ page }) => {
	await mockAuthenticatedPages(page);
	test.setTimeout(60_000);
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.goto("/?surface=inline");
	await page.evaluate(() =>
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: async (value: string) => {
					(window as Window & { copiedAuthExample?: string }).copiedAuthExample = value;
				},
			},
		}),
	);
	const code = page.getByTestId("account-code-panel").locator("pre code");
	const selections = [
		["Passkey approval", "sign-in"],
		["Email approval", "sign-in"],
		["Payment request", "payment-request"],
		["Payment ready", "payment-request"],
		["Deposit", "account"],
		["Receive funds", "account"],
		["Manage account", "account"],
		["Connect agent", "agent-access"],
		["Sign in", "sign-in"],
	] as const;
	for (const [label, mode] of selections) {
		await page
			.getByRole("complementary", { name: "Account configuration" })
			.getByRole("button", { name: label, exact: true })
			.click();
		if (label !== "Sign in") {
			await expect(page.getByRole("dialog", { name: "Account preview" })).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(page.getByRole("dialog", { name: "Account preview" })).toHaveCount(0);
		}
		for (const tab of ["React", "SDK"]) {
			await page.getByRole("tab", { name: tab, exact: true }).click();
			await expect(code).toContainText(tab === "React" ? `mode="${mode}"` : `mode: "${mode}"`);
			await expect(code).not.toContainText("initialAuthMode");
			if (label === "Sign in") {
				await page
					.getByTestId("account-code-panel")
					.getByRole("button", { name: /^(Copy|Copied)$/, exact: true })
					.click();
				const copied = await page.evaluate(
					() => (window as Window & { copiedAuthExample?: string }).copiedAuthExample,
				);
				expect(copied).toContain(tab === "React" ? `mode="sign-in"` : `mode: "sign-in"`);
				expect(copied).not.toContain("initialAuthMode");
			}
			await expect(code).not.toContainText("demonstrator");
			await expect(code).not.toContainText("onPasskeyDemo");
			if (label === "Sign in") {
				await expect(code).toContainText("emailAuth");
				await expect(code).not.toContainText("createVegakeyAccountClient");
			} else if (label === "Connect agent") {
				await expect(code).toContainText("agentConnection");
			} else await expect(code).toContainText("accountProvider");
			await expect(code).not.toContainText("watchAccountPopup");
			await expect(code).not.toContainText("showModal()");
			if (label.startsWith("Payment")) {
				await expect(code).toContainText(
					label === "Payment ready"
						? "fundedPaymentRequest as paymentRequest"
						: "{ paymentRequest, approvePayment",
				);
			}
		}
	}
});

for (const appearance of ["light", "dark"] as const) {
	for (const viewport of [
		{ width: 1280, height: 800 },
		{ width: 320, height: 480 },
	]) {
		for (const presentation of ["inline", "popup"] as const) {
			test(`keeps Manage account geometry through wallet initialization in ${appearance} ${presentation} at ${viewport.width}px`, async ({
				page,
				context,
			}) => {
				await mockAuthenticatedPages(page);
				let releaseAdapter!: () => void;
				let releaseBalance!: () => void;
				const adapterGate = new Promise<void>((resolve) => {
					releaseAdapter = resolve;
				});
				const balanceGate = new Promise<void>((resolve) => {
					releaseBalance = resolve;
				});
				let adapterRequested = false;
				let balanceRequested = false;
				await context.route("**/src/devnet-wallet.ts*", async (route) => {
					adapterRequested = true;
					await adapterGate;
					await route.continue();
				});
				await context.route("**/__vegakey/devnet/rpc", async (route) => {
					const request = route.request().postDataJSON();
					if (request.method === "getBalance") {
						balanceRequested = true;
						await balanceGate;
					}
					await route.fulfill({
						json: {
							jsonrpc: "2.0",
							id: request.id,
							result:
								request.method === "getGenesisHash"
									? "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"
									: { context: { slot: 1 }, value: 2_000_000_000 },
						},
					});
				});
				try {
					await page.emulateMedia({ reducedMotion: "reduce" });
					await page.setViewportSize(viewport);
					await page.goto(
						presentation === "popup"
							? `/popup?mode=account&appearance=${appearance}`
							: `/?surface=inline&appearance=${appearance}`,
						{ waitUntil: "commit" },
					);
					await page.evaluate(() => document.fonts.ready);
					if (presentation === "inline") {
						await page
							.getByRole("complementary", { name: "Account configuration" })
							.getByRole("button", { name: "Manage account", exact: true })
							.click();
					}
					await expect.poll(() => adapterRequested).toBe(true);
					const surface = page.locator("[data-vegakey-account-surface]");
					const verify = surface.getByRole("button", { name: "Verify passkey", exact: true });
					const deposit = surface.getByRole("button", { name: "Deposit", exact: true });
					const send = surface.getByRole("button", { name: "Send", exact: true });
					const copy = surface.getByRole("button", { name: "Copy wallet address", exact: true });
					await expect(surface.getByText("Total balance", { exact: true })).toBeVisible();
					await expect(surface.getByText("Loading balance…", { exact: true })).toBeVisible();
					for (const fallback of [
						"alex@example.test",
						"Not signed in",
						"Preview account management",
					]) {
						await expect(surface).not.toContainText(fallback);
					}
					for (const control of [verify, deposit, send, copy]) await expect(control).toBeDisabled();
					const measured = [
						surface,
						surface.getByRole("heading", { name: "Your account", exact: true }),
						surface.getByText("Total balance", { exact: true }).locator(".."),
						surface.getByRole("region", { name: "Account connections" }).locator("dl"),
						verify,
						deposit,
						send,
					];
					const measure = async () =>
						Promise.all(
							measured.map(async (element) => {
								const box = await element.boundingBox();
								expect(box).not.toBeNull();
								return box!;
							}),
						);
					const initial = await measure();
					const expectStable = async () => {
						const current = await measure();
						for (let index = 0; index < initial.length; index += 1) {
							for (const dimension of ["x", "y", "width", "height"] as const) {
								expect(
									Math.abs(current[index]![dimension] - initial[index]![dimension]),
									`element ${index} ${dimension}`,
								).toBeLessThanOrEqual(1);
							}
						}
					};
					releaseAdapter();
					await expect(verify).toBeEnabled();
					await expect.poll(() => balanceRequested).toBe(true);
					await expect(surface.getByText("Loading balance…", { exact: true })).toBeVisible();
					await expectStable();
					releaseBalance();
					await expect(surface.getByLabel("2 SOL", { exact: true })).toBeVisible();
					await expectStable();
				} finally {
					releaseAdapter();
					releaseBalance();
				}
			});
		}
	}
}

for (const presentation of ["inline", "popup"] as const) {
	test(`opens account recovery from blocked sign-out in ${presentation}`, async ({
		page,
		context,
	}) => {
		// Exercise the host's recovery UI without a live chain or native credential prompt.
		await context.route("**/src/localnet-session.ts*", (route) =>
			route.fulfill({
				contentType: "application/javascript",
				body: `
				import { setPlaygroundSignIn } from "/src/playground-sign-in.ts";
				import { LocalnetTransactionRecoveryError } from "/src/localnet-transaction-journal.ts";
				setPlaygroundSignIn("passkey");
				export function useLocalnetSession() {}
				export function getLocalnetSessionRevision() { return 0; }
				export function canRestoreLocalnetSession() { return true; }
				export function markLocalnetApproval() {}
				export async function revokeLocalnetSession() {
					throw new LocalnetTransactionRecoveryError("2".repeat(88));
				}
			`,
			}),
		);
		await context.route("**/src/playground-wallet.ts*", (route) =>
			route.fulfill({
				contentType: "application/javascript",
				body: `export function getCachedPlaygroundWallet() { return undefined; }
				export async function getPlaygroundWallet() { return {
				address: "11111111111111111111111111111111", network: "devnet",
				getBalance: async () => 0n,
				getPendingTransaction: async () => ({ signature: "2".repeat(88), kind: "transfer", status: "pending" }),
			}; }`,
			}),
		);
		await page.goto(`/?surface=${presentation}`);
		const launcher = page.locator("[data-vegakey-account-launcher]");
		await expect(launcher).toHaveAccessibleName("Sign out");
		await launcher.click();
		const toast = page.locator("[data-sonner-toast]");
		await expect(toast).toContainText("Couldn't sign out.");
		await expect(toast).not.toContainText("2".repeat(88));
		await expect(launcher).toHaveAccessibleName("Sign out");
		await expect(launcher).toBeEnabled();
		await launcher.click();
		await expect(toast).toHaveCount(1);
		const opened = presentation === "popup" ? page.waitForEvent("popup") : null;
		await toast.getByRole("button", { name: "Manage account" }).click();
		const popup = opened ? await opened : null;
		const account = popup ?? page;
		await expect(account.getByRole("heading", { name: "Your account", exact: true })).toBeVisible();
		await expect(account.getByRole("region", { name: "Account activity" })).toContainText(
			"Confirming transfer…",
		);
		if (popup) await popup.close();
		else await page.keyboard.press("Escape");
		await expect(launcher).toHaveAccessibleName("Sign out");
	});
}

test("signs out a cookie account independently of Localnet revocation", async ({ page }) => {
	await page.route("**/src/localnet-session.ts*", (route) =>
		route.fulfill({
			contentType: "application/javascript",
			body: `
			import { setPlaygroundSignIn } from "/src/playground-sign-in.ts";
			setPlaygroundSignIn("email");
			export function useLocalnetSession() {}
			export function getLocalnetSessionRevision() { return 0; }
			export function canRestoreLocalnetSession() { return true; }
			export function markLocalnetApproval() {}
			export function revokeLocalnetSession() {
				throw new Error("Identity sign-out must not revoke the Localnet demo wallet");
			}
		`,
		}),
	);
	let cookieSignOuts = 0;
	await page.route("**/api/v1/account/sign-out", (route) => {
		cookieSignOuts++;
		return route.fulfill({ json: { status: true } });
	});
	await page.route("**/api/v1/account/session", (route) =>
		route.fulfill({ json: { expiresAt: null, user: null } }),
	);
	await page.goto("/?surface=inline");
	const launcher = page.locator("[data-vegakey-account-launcher]");
	await expect(launcher).toHaveAccessibleName("Sign out");
	await launcher.click();
	await expect(launcher).toHaveAccessibleName("Open sign in in this page");
	expect(cookieSignOuts).toBe(1);
});

test("restores the cookie account after refresh and stays signed out after cookie revocation", async ({
	page,
	context,
	baseURL,
}) => {
	const user = { id: "refresh-account", email: null, name: "Your account" };
	let revoked = false;
	const mutations: string[] = [];
	await context.addCookies([{ name: "playground-session-test", value: "active", url: baseURL! }]);
	await page.route("**/api/v1/account/**", async (route) => {
		const request = route.request();
		const path = new URL(request.url()).pathname;
		expect(request.headers().cookie).toContain("playground-session-test=active");
		if (request.method() !== "GET") mutations.push(path);
		if (path.endsWith("/sign-out")) {
			revoked = true;
			await route.fulfill({ json: { status: true } });
		} else if (path.endsWith("/session")) {
			await route.fulfill({
				json: { expiresAt: revoked ? null : Date.UTC(2099, 0, 1), user: revoked ? null : user },
			});
		} else if (path.endsWith("/wallet")) {
			await route.fulfill({
				json: {
					status: "ready",
					wallet: {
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
					},
				},
			});
		} else {
			throw new Error(`Unexpected account request ${path}`);
		}
	});
	await page.goto("/");
	const launcher = page.locator("[data-vegakey-account-launcher]");
	await expect(launcher).toHaveAccessibleName("Sign out");
	await page.reload();
	await expect(launcher).toHaveAccessibleName("Sign out");
	expect(mutations).toEqual([]);
	await launcher.click();
	await expect(launcher).toHaveAccessibleName("Open sign in in this page");
	await page.reload();
	await expect(launcher).toHaveAccessibleName("Open sign in in this page");
	expect(mutations).toEqual(["/api/v1/account/sign-out"]);
});

test("reset signs out the account across reload while preserving its native passkey", async ({
	page,
	baseURL,
}) => {
	const origin = new URL(baseURL!);
	origin.hostname = "localhost";
	const user = { id: "reset-account", email: null, name: "Reset account" };
	let revoked = false;
	let signedOutSessionReads = 0;
	const mutations: string[] = [];
	let confirmSignOut!: () => void;
	const signOutConfirmation = new Promise<void>((resolve) => {
		confirmSignOut = resolve;
	});
	await page.route("**/api/v1/account/**", async (route) => {
		const request = route.request();
		const path = new URL(request.url()).pathname;
		if (request.method() !== "GET") mutations.push(path);
		if (path.endsWith("/sign-out")) {
			expect(request.method()).toBe("POST");
			await signOutConfirmation;
			revoked = true;
			await route.fulfill({ json: { status: true } });
		} else if (path.endsWith("/session")) {
			if (revoked) signedOutSessionReads++;
			await route.fulfill({
				json: { expiresAt: revoked ? null : Date.UTC(2099, 0, 1), user: revoked ? null : user },
			});
		} else if (path.endsWith("/wallet")) {
			await route.fulfill({ json: { status: "unbound" } });
		} else {
			throw new Error(`Unexpected account request ${path}`);
		}
	});
	await page.goto(origin.href);
	const launcher = page.locator("[data-vegakey-account-launcher]");
	await expect(launcher).toHaveAccessibleName("Sign out");
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("WebAuthn.enable");
	const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
		options: {
			protocol: "ctap2",
			transport: "internal",
			hasResidentKey: true,
			hasUserVerification: true,
			isUserVerified: true,
			automaticPresenceSimulation: true,
		},
	});
	// Keep a real authenticator credential alongside its browser-local public metadata.
	const metadata = await page.evaluate(async () => {
		const credential = (await navigator.credentials.create({
			publicKey: {
				challenge: crypto.getRandomValues(new Uint8Array(32)),
				rp: { id: "localhost", name: "Reset test" },
				user: { id: new Uint8Array([1]), name: "reset", displayName: "Reset account" },
				pubKeyCredParams: [{ type: "public-key", alg: -7 }],
				authenticatorSelection: { residentKey: "required", userVerification: "required" },
			},
		})) as PublicKeyCredential;
		const response = credential.response as AuthenticatorAttestationResponse;
		const publicKey = btoa(String.fromCharCode(...new Uint8Array(response.getPublicKey()!)))
			.replace(/\+/g, "-")
			.replace(/\//g, "_")
			.replace(/=+$/, "");
		const record = JSON.stringify({
			version: 1,
			id: credential.id,
			publicKey,
			origin: location.origin,
			rpId: location.hostname,
		});
		localStorage.setItem("vegakey.playground.passkey-demo.v1", record);
		return record;
	});
	const original = (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials;
	expect(original).toHaveLength(1);
	const savedMetadata = () =>
		page.evaluate(() => localStorage.getItem("vegakey.playground.passkey-demo.v1"));
	const reset = controls(page).getByRole("button", { name: "Reset passkey demo", exact: true });
	await reset.click();
	await expect.poll(() => mutations).toEqual(["/api/v1/account/sign-out"]);
	await expect(reset).toBeDisabled();
	expect(await savedMetadata()).toBe(metadata);
	await expect(page.locator('[data-sonner-toast][data-type="success"]')).toHaveCount(0);
	confirmSignOut();
	await expect(launcher).toHaveAccessibleName("Open sign in in this page");
	await expect(reset).toBeEnabled();
	await expect(page.locator('[data-sonner-toast][data-type="success"]')).toContainText(
		"Demo reset.",
	);
	expect(signedOutSessionReads).toBeGreaterThan(0);
	expect(await savedMetadata()).toBeNull();
	await page.reload();
	await expect(launcher).toHaveAccessibleName("Open sign in in this page");
	expect(signedOutSessionReads).toBeGreaterThan(1);
	expect(await savedMetadata()).toBeNull();
	expect(mutations).toEqual(["/api/v1/account/sign-out"]);
	expect((await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials).toEqual(
		original,
	);
});
