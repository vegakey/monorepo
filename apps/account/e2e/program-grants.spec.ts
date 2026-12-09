import { expect, test, type Page } from "@playwright/test";
import { PublicKey } from "@solana/web3.js";
import {
	encodePasskeyWalletPermissionPolicy,
	hashPasskeyWalletPermissionPolicy,
	type PasskeyWalletPermissionPolicy,
} from "../../../packages/sdk/src/passkey-wallet/permission-policy";

const user = { id: "grant-reader", name: "Grant Reader", email: "reader@example.test" };
const key = (value: number) => new PublicKey(new Uint8Array(32).fill(value));
const program = key(10);
const wallet = key(11);
const [vault] = await PublicKey.findProgramAddress(
	[Buffer.from("vegakey-vault-v1"), wallet.toBytes()],
	program,
);
const [control] = await PublicKey.findProgramAddress(
	[Buffer.from("vegakey-grants-v1"), wallet.toBytes()],
	program,
);
const chainTime = BigInt(Math.floor(Date.now() / 1000));
const common = {
	version: 3 as const,
	validFrom: chainTime - 60n,
	validUntil: chainTime + 3600n,
	maxTransactions: 0n,
};

async function grant(value: number, policy: PasskeyWalletPermissionPolicy) {
	const signer = key(value);
	const [address] = await PublicKey.findProgramAddress(
		[Buffer.from("vegakey-grant-v1"), wallet.toBytes(), signer.toBytes()],
		program,
	);
	return {
		createdAt: Number(chainTime - 120n) * 1000,
		signerAddress: signer.toBase58(),
		policyAddress: address.toBase58(),
		controlAddress: control.toBase58(),
		algorithm: "falcon-512",
		signerStatus: "active",
		grantStatus: "active",
		status: "active",
		grantId: String(value),
		sequence: "0",
		enrollmentEpoch: "0",
		controlEpoch: "0",
		walletNonce: "1",
		remainingTransactions: null,
		remainingInstructions: null,
		remainingNative: "0",
		remainingTokens: Array<string>(8).fill("0"),
		tokenDecimals: Array<number | null>(8).fill(null),
		policyBase64: Buffer.from(encodePasskeyWalletPermissionPolicy(policy)).toString("base64"),
		policyHash: Buffer.from(await hashPasskeyWalletPermissionPolicy(policy)).toString("hex"),
	};
}

async function fixture() {
	return {
		accountId: user.id,
		checkedAt: Date.now(),
		state: "available",
		wallet: {
			walletAddress: wallet.toBase58(),
			vaultAddress: vault.toBase58(),
			programAddress: program.toBase58(),
			genesisHash: key(20).toBase58(),
			network: "localnet",
		},
		observedSlot: "100",
		chainTime: String(chainTime),
		grants: [
			await grant(12, { ...common, mode: "full-execution" }),
			await grant(13, {
				...common,
				mode: "direct-transfers",
				nativeSol: { kind: "capped", total: 1_000_000_000n },
				tokens: {
					kind: "all-supported",
					programs: ["spl-token", "token-2022"],
					token2022Profile: 1,
				},
				recipients: { kind: "any" },
			}),
		],
	};
}

for (const width of [1280, 320]) {
	test(`renders mixed signing algorithms including Winternitz at ${width}px`, async ({ page }) => {
		const snapshot = await fixture();
		const signing = [
			["es256", "ES256"],
			["ml-dsa-44", "ML-DSA-44"],
			["falcon-512", "Falcon-512"],
			["winternitz", "Winternitz"],
		] as const;
		snapshot.grants = await Promise.all(
			signing.map(async ([algorithm], index) => ({
				...(await grant(12 + index, { ...common, mode: "full-execution" })),
				algorithm,
			})),
		);
		await accountRoutes(page, async () => snapshot);
		await page.setViewportSize({ width, height: 900 });
		await page.goto("/grants");
		const section = page.getByRole("region", { name: "On-chain grants", exact: true });
		const table = section.getByRole("table", { name: "On-chain permissions", exact: true });
		const rows = table.locator("tbody tr");
		await expect(rows).toHaveCount(signing.length);
		for (const [index, [, label]] of signing.entries()) {
			await expect(rows.nth(index).getByRole("cell", { name: label, exact: true })).toBeVisible();
			await expect(rows.nth(index).getByText("Active", { exact: true })).toBeVisible();
		}
		await expect(section.getByRole("alert")).toHaveCount(0);
		await table.getByRole("button", { name: "View grant 15", exact: true }).click();
		const details = section.getByRole("region", { name: "Grant details", exact: true });
		await expect(
			details.getByRole("row", { name: "Algorithm Winternitz", exact: true }),
		).toBeVisible();
		await expect(details.getByText(key(15).toBase58(), { exact: true })).toBeVisible();
		await expect(details.getByRole("row", { name: "Status Active", exact: true })).toBeVisible();
		await expect(section.getByRole("alert")).toHaveCount(0);
	});
}

for (const width of [1280, 320]) {
	test(`shows exact SOL and token spending allowances at ${width}px`, async ({ page }) => {
		const snapshot = await fixture();
		const direct = await grant(13, {
			...common,
			mode: "direct-transfers",
			nativeSol: { kind: "capped", total: 2_000_000_000n },
			tokens: {
				kind: "exact",
				rules: [{ program: "spl-token", mint: key(30).toBytes(), totalRawAmount: 100_000_000n }],
				token2022Profile: 0,
			},
			recipients: { kind: "any" },
		});
		snapshot.grants = [
			{
				...direct,
				remainingNative: "1000000000",
				remainingTokens: ["7654321", ...Array(7).fill("0")],
				tokenDecimals: [6, ...Array(7).fill(null)],
			},
		];
		await accountRoutes(page, async () => snapshot);
		await page.setViewportSize({ width, height: 900 });
		await page.goto("/grants");
		await expect(page.locator('[data-grant-status="active"]')).toHaveText("Active");
		await page.getByRole("button", { name: "View grant 13", exact: true }).click();
		const details = page.getByRole("region", { name: "Grant details", exact: true });
		await expect(details.getByRole("row", { name: "Status Active", exact: true })).toBeVisible();
		await expect(details.getByText("Use your main passkey to revoke this grant.")).toHaveCount(0);
		await expect(details.getByText("1 SOL remaining of 2 SOL", { exact: true })).toHaveAttribute(
			"title",
			"1,000,000,000 lamports remaining of 2,000,000,000 lamports",
		);
		await expect(details.getByText("7.654321 tokens", { exact: true })).toBeVisible();
		await expect(details.getByText("100 tokens", { exact: true })).toHaveAttribute(
			"title",
			"100,000,000 token base units · 6 decimals",
		);
		await expect(details.getByText(/Remaining allowance is not your wallet balance/)).toHaveCount(
			0,
		);
		const tokens = details.getByRole("region", { name: "Token selector table", exact: true });
		await tokens.scrollIntoViewIfNeeded();
		await tokens.evaluate((element) => {
			element.scrollLeft = element.scrollWidth;
		});
		await expect(
			details.getByRole("columnheader", { name: "Spending limit", exact: true }),
		).toBeInViewport();
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
		).toBe(true);
		if (process.env.GRANT_SCREENSHOT_DIR)
			await page.screenshot({
				path: `${process.env.GRANT_SCREENSHOT_DIR}/grant-amounts-${width}.png`,
				fullPage: true,
			});
	});
}

async function accountRoutes(page: Page, read: () => Promise<unknown>) {
	const requests = { approvals: 0, hosted: 0 };
	await page.addInitScript(() => {
		Object.defineProperty(window, "grantCredentialReads", { value: 0, writable: true });
		Object.defineProperty(navigator.credentials, "get", {
			configurable: true,
			value: async () => {
				(window as unknown as { grantCredentialReads: number }).grantCredentialReads += 1;
				throw new Error("Grant discovery must not request a passkey assertion");
			},
		});
	});
	await page.route("**/api/v1/approvals/host/**", (route) => {
		requests.hosted += 1;
		return route.fulfill({ status: 503, json: {} });
	});
	await page.route("**/api/v1/account/**", async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		expect(request.method()).toBe("GET");
		if (url.pathname.endsWith("/session")) {
			await route.fulfill({ json: { expiresAt: user ? Date.UTC(2099, 0, 1) : null, user } });
		} else if (url.pathname.endsWith("/wallet/grants")) {
			expect(url.searchParams.get("expectedAccountId")).toBe(user.id);
			await route.fulfill({ json: await read() });
		} else if (url.pathname.endsWith("/wallet/approvals")) {
			requests.approvals += 1;
			await route.fulfill({ json: { accountId: user.id, checkedAt: Date.now(), approvals: [] } });
		} else if (url.pathname.endsWith("/wallet")) {
			await route.fulfill({
				json: {
					status: "ready",
					wallet: {
						accountId: user.id,
						passkeyId: "root",
						credentialId: "root-credential",
						programAddress: program.toBase58(),
						walletAddress: wallet.toBase58(),
						address: vault.toBase58(),
						genesisHash: key(20).toBase58(),
						network: "localnet",
						origins: [url.origin],
						rpId: url.hostname,
					},
				},
			});
		} else {
			await route.fulfill({ status: 404, json: {} });
		}
	});
	return requests;
}

async function revocationPasskey(page: Page, shouldCancel = false) {
	await page.addInitScript(
		({ cancelled }) => {
			Object.defineProperty(navigator.credentials, "get", {
				configurable: true,
				value: async (options: CredentialRequestOptions) => {
					const state = window as unknown as {
						grantCredentialReads: number;
						grantRevokeCredential?: unknown;
					};
					state.grantCredentialReads++;
					state.grantRevokeCredential = {
						rpId: options.publicKey?.rpId,
						userVerification: options.publicKey?.userVerification,
						credentials: options.publicKey?.allowCredentials?.length,
					};
					if (cancelled) throw new DOMException("Dismissed", "NotAllowedError");
					return Object.assign(Object.create(PublicKeyCredential.prototype), {
						toJSON: () => ({
							id: "cm9vdC1jcmVkZW50aWFs",
							rawId: "cm9vdC1jcmVkZW50aWFs",
							type: "public-key",
							response: {
								authenticatorData: "YXV0aGRhdGE",
								clientDataJSON: "Y2xpZW50",
								signature: "c2lnbmF0dXJl",
							},
							clientExtensionResults: {},
						}),
					});
				},
			});
		},
		{ cancelled: shouldCancel },
	);
}

for (const width of [1280, 320]) {
	test(`revokes only the selected grant with a fresh passkey at ${width}px`, async ({ page }) => {
		const snapshot = await fixture();
		const selected = snapshot.grants[0]!;
		await accountRoutes(page, async () => snapshot);
		await revocationPasskey(page);
		let commit = false;
		let finish!: () => void;
		const confirmation = new Promise<void>((resolve) => {
			finish = resolve;
		});
		await page.route("**/api/v1/account/wallet/grants/revoke**", async (route) => {
			const request = route.request();
			if (request.method() === "GET") {
				await route.fulfill({ json: { status: "none" } });
				return;
			}
			const body = request.postDataJSON();
			expect(body.expectedAccountId).toBe(user.id);
			if (new URL(request.url()).pathname.endsWith("revoke-options")) {
				expect(body).toMatchObject({
					signerAddress: selected.signerAddress,
					policyAddress: selected.policyAddress,
					grantId: selected.grantId,
					policyHash: selected.policyHash,
				});
				await route.fulfill({
					json: {
						operationId: "revoke-selected",
						publicKey: {
							challenge: "c2NvcGVkLXJldm9rZQ",
							rpId: "127.0.0.1",
							userVerification: "required",
							allowCredentials: [{ type: "public-key", id: "cm9vdC1jcmVkZW50aWFs" }],
						},
					},
				});
				return;
			}
			expect(body.operationId).toBe("revoke-selected");
			expect(body.response.id).toBe("cm9vdC1jcmVkZW50aWFs");
			commit = true;
			await confirmation;
			selected.status = "revoked";
			selected.grantStatus = "revoked";
			selected.signerStatus = "revoked";
			snapshot.observedSlot = "101";
			await route.fulfill({
				json: {
					status: "confirmed",
					operationId: "revoke-selected",
					target: {
						signerAddress: selected.signerAddress,
						policyAddress: selected.policyAddress,
						grantId: selected.grantId,
						policyHash: selected.policyHash,
					},
					signature: "1".repeat(64),
					finalizedSlot: "101",
					snapshot,
				},
			});
		});
		await page.setViewportSize({ width, height: 900 });
		await page.goto("/grants");
		await page.getByRole("button", { name: "Revoke grant 12 with passkey", exact: true }).click();
		await expect.poll(() => commit).toBe(true);
		await expect(
			page.getByRole("button", { name: "Revoke grant 13 with passkey", exact: true }),
		).toBeDisabled();
		await expect(page.getByText("Revoked", { exact: true })).toHaveCount(0);
		finish();
		const table = page.getByRole("table", { name: "On-chain permissions", exact: true });
		await expect(table.getByText("Revoked", { exact: true })).toHaveCount(1);
		await expect(table.getByText("Active", { exact: true })).toHaveCount(1);
		await expect(
			page.getByRole("button", { name: "Revoke grant 12 with passkey", exact: true }),
		).toHaveCount(0);
		await expect(
			page.getByRole("button", { name: "Revoke grant 13 with passkey", exact: true }),
		).toBeEnabled();
		expect(
			await page.evaluate(
				() => (window as unknown as { grantRevokeCredential: unknown }).grantRevokeCredential,
			),
		).toEqual({ rpId: "127.0.0.1", userVerification: "required", credentials: 1 });
		expect(
			await page.evaluate(
				() => (window as unknown as { grantCredentialReads: number }).grantCredentialReads,
			),
		).toBe(1);
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
		).toBe(true);
	});
}

test("keeps on-chain permissions off the Account page", async ({ page }) => {
	let reads = 0;
	await accountRoutes(page, async () => {
		reads += 1;
		return fixture();
	});
	await page.goto("/");
	await expect(page.getByRole("heading", { name: "Wallet", exact: true })).toBeVisible();
	await expect(page.getByRole("region", { name: "On-chain grants", exact: true })).toHaveCount(0);
	expect(reads).toBe(0);
});

test("updates an already-open empty grants page when returning from another tab", async ({
	page,
}) => {
	const snapshot = await fixture();
	let created = false;
	let reads = 0;
	await accountRoutes(page, async () => {
		reads++;
		return { ...snapshot, grants: created ? snapshot.grants : [] };
	});
	await page.goto("/grants");
	await expect(page.getByRole("heading", { name: "No grants yet" })).toBeVisible();
	const documentId = await page.evaluate(() => {
		const id = crypto.randomUUID();
		document.documentElement.dataset.grantRefreshDocument = id;
		return id;
	});
	created = true;
	await page.evaluate(() => window.dispatchEvent(new Event("focus")));
	await expect(page.getByRole("button", { name: "View grant 12", exact: true })).toBeVisible();
	await expect(page.getByRole("button", { name: "View grant 13", exact: true })).toBeVisible();
	await expect(page.getByRole("heading", { name: "No grants yet" })).toHaveCount(0);
	expect(await page.locator("html").getAttribute("data-grant-refresh-document")).toBe(documentId);
	expect(reads).toBeGreaterThanOrEqual(2);
	expect(
		await page.evaluate(
			() => (window as unknown as { grantCredentialReads: number }).grantCredentialReads,
		),
	).toBe(0);
});

test("shows a first-load skeleton and cached grants while refreshing after navigation", async ({
	page,
}) => {
	const snapshot = await fixture();
	let reads = 0;
	let finishFirst!: () => void;
	let finishRefresh!: () => void;
	const first = new Promise<void>((resolve) => {
		finishFirst = resolve;
	});
	const refresh = new Promise<void>((resolve) => {
		finishRefresh = resolve;
	});
	const requests = await accountRoutes(page, async () => {
		reads += 1;
		await (reads === 1 ? first : refresh);
		return snapshot;
	});
	await page.goto("/grants");
	const loading = page.getByRole("status", { name: "Loading on-chain grants", exact: true });
	const table = page.getByRole("table", { name: "On-chain permissions", exact: true });
	await expect(loading).toBeVisible();
	await expect(table).toHaveCount(0);
	finishFirst();
	await expect(table).toBeVisible();
	await expect(loading).toHaveCount(0);
	const navigation = page.getByRole("navigation", { name: "Account", exact: true });
	await navigation.getByRole("link", { name: "Account", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Wallet", exact: true })).toBeVisible();
	await navigation.getByRole("link", { name: "Grants", exact: true }).click();
	await expect.poll(() => reads).toBe(2);
	await expect(table).toBeVisible();
	await expect(loading).toHaveCount(0);
	await expect(
		table
			.getByRole("row")
			.filter({ has: page.getByRole("button", { name: "View grant 12", exact: true }) })
			.getByText("Active", { exact: true }),
	).toBeVisible();
	snapshot.grants[0]!.status = "revoked";
	snapshot.grants[0]!.controlEpoch = "1";
	finishRefresh();
	await expect(table.getByText("Revoked", { exact: true })).toBeVisible();
	expect(requests.approvals).toBe(0);
	expect(requests.hosted).toBe(0);
});

for (const [path, width] of [
	["/grants", 1280],
	["/grants", 320],
] as const) {
	test(`reads program grants on ${path} at ${width}px and reloads revocation`, async ({ page }) => {
		const snapshot = await fixture();
		let reads = 0;
		const requests = await accountRoutes(page, async () => {
			reads += 1;
			return snapshot;
		});
		await page.setViewportSize({ width, height: 900 });
		await page.goto(path);
		const section = page.getByRole("region", { name: "On-chain grants", exact: true });
		await expect(section).toBeVisible();
		const table = section.getByRole("table", { name: "On-chain permissions", exact: true });
		const scroll = section.getByRole("region", { name: "On-chain grants table", exact: true });
		await expect(table).toBeVisible();
		await expect(page.getByRole("heading", { name: "Grants", exact: true })).toHaveCount(1);
		await expect(
			page.getByRole("heading", { name: "Grants", level: 1, exact: true }),
		).toBeVisible();
		await expect(page.getByRole("region", { name: "Transactions", exact: true })).toHaveCount(0);
		await expect(page.getByText(/Permissions retained by your wallet program/)).toHaveCount(0);
		await expect(page.getByText(/Closed policies are omitted/)).toHaveCount(0);
		await expect(scroll).toHaveCSS("scrollbar-width", "none");
		if (process.env.GRANT_SCREENSHOT_DIR) {
			await page.screenshot({
				path: `${process.env.GRANT_SCREENSHOT_DIR}/program-grants-${width}.png`,
				fullPage: true,
			});
		}
		for (const name of [
			"Permissions",
			"Signing",
			"Status",
			"Created",
			"Expires",
			"Grant actions",
		]) {
			await expect(table.getByRole("columnheader", { name, exact: true })).toBeVisible();
		}
		const rows = table.locator("tbody tr");
		await expect(rows).toHaveCount(2);
		await expect(table.getByTitle("Creation time unavailable", { exact: true })).toHaveCount(0);
		await expect(
			table.locator(`time[datetime="${new Date(Number(chainTime - 120n) * 1000).toISOString()}"]`),
		).toHaveCount(2);
		for (const row of await rows.all()) {
			await expect.poll(async () => (await row.boundingBox())?.height).toBe(72);
			for (const time of await row.locator("time").all()) {
				await expect(time).toHaveCSS("white-space", "nowrap");
				await expect
					.poll(() =>
						time.evaluate((element) => {
							const range = document.createRange();
							range.selectNodeContents(element);
							return range.getClientRects().length;
						}),
					)
					.toBe(1);
			}
		}
		const permission = table.getByRole("rowheader", { name: "Full execution", exact: true });
		await expect(table.getByText(key(12).toBase58(), { exact: true })).toHaveCount(0);
		await expect(table.getByText(key(13).toBase58(), { exact: true })).toHaveCount(0);
		await expect(table.getByText("Falcon-512", { exact: true }).first()).toBeVisible();
		await expect(table.getByText("Active", { exact: true })).toHaveCount(2);
		await expect(table.getByText("Exhausted", { exact: true })).toHaveCount(0);
		if (width === 320) {
			expect(await scroll.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(
				true,
			);
		}
		await scroll.evaluate((element) => {
			element.scrollLeft = element.scrollWidth;
		});
		const left = await scroll.evaluate((element) => element.scrollLeft);
		const opener = table.getByRole("button", { name: "View grant 12", exact: true });
		await opener.focus();
		await opener.press("Enter");
		const details = section.getByRole("region", { name: "Grant details", exact: true });
		await expect(
			details.getByRole("heading", { name: "Grant permissions", exact: true }),
		).toBeFocused();
		await expect(details.getByText(key(12).toBase58(), { exact: true })).toBeVisible();
		await expect(details.getByText("No financial cap", { exact: true })).toBeVisible();
		await expect(details.getByRole("article")).toHaveCSS("opacity", "1");
		await expect(
			details.getByRole("article").getByRole("button", { name: "Back to grants" }),
		).toHaveCount(0);
		await details.getByText("Exact permission details", { exact: true }).click();
		const code = details.locator("pre code");
		await expect(code).toBeVisible();
		await expect(code.locator('[data-code-token="property"]').first()).toBeVisible();
		await expect(code).toContainText('"walletNonce": "1"');
		await expect(
			details.getByRole("table", { name: "Grant permissions", exact: true }),
		).toBeVisible();
		await expect(page.getByRole("heading", { name: "Grants", exact: true })).toHaveCount(0);
		await expect(page.getByRole("region", { name: "Transactions", exact: true })).toHaveCount(0);
		await expect(page.getByText("Exact chain snapshot", { exact: true })).toHaveCount(0);
		await expect(page.getByText(/Read snapshot:/)).toHaveCount(0);
		if (process.env.GRANT_SCREENSHOT_DIR) {
			await page.screenshot({
				path: `${process.env.GRANT_SCREENSHOT_DIR}/program-grant-details-${width}.png`,
				fullPage: true,
			});
		}
		await expect(table).toBeHidden();
		await expect(
			section.getByRole("table", { name: "On-chain permissions", includeHidden: true }),
		).toHaveCount(1);
		await details.getByRole("button", { name: "Back to grants", exact: true }).click();
		await expect(table).toBeVisible();
		await expect(opener).toBeFocused();
		expect(await scroll.evaluate((element) => element.scrollLeft)).toBe(left);
		await table.getByRole("button", { name: "View grant 13", exact: true }).click();
		const tokenTable = details.getByRole("table", { name: "Token selector", exact: true });
		await expect(tokenTable).toBeVisible();
		await expect(details.getByRole("article")).toHaveCSS("opacity", "1");
		await expect(
			tokenTable.getByRole("columnheader", { name: "Program", exact: true }),
		).toBeVisible();
		await expect(tokenTable.getByText("spl-token", { exact: true })).toBeVisible();
		await expect(tokenTable.getByText("token-2022", { exact: true })).toBeVisible();
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
		).toBe(false);
		if (process.env.GRANT_SCREENSHOT_DIR) {
			await page.screenshot({
				path: `${process.env.GRANT_SCREENSHOT_DIR}/program-grant-tokens-${width}.png`,
				fullPage: true,
			});
		}
		await details.getByRole("button", { name: "Back to grants", exact: true }).click();
		await scroll.evaluate((element) => {
			element.scrollLeft = 0;
		});
		await permission.click();
		await expect(details).toBeVisible();
		await details.getByRole("button", { name: "Back to grants", exact: true }).click();
		await expect(opener).toBeFocused();
		await opener.press("Space");
		await expect(details).toBeVisible();
		snapshot.grants[0]!.controlEpoch = "1";
		snapshot.grants[0]!.status = "revoked";
		snapshot.grants[1]!.controlEpoch = "1";
		snapshot.grants[1]!.status = "revoked";
		snapshot.observedSlot = "101";
		snapshot.checkedAt = Date.now();
		await details.getByRole("button", { name: "Back to grants", exact: true }).click();
		await page.reload();
		await expect(details).toHaveCount(0);
		await expect(page.getByRole("button", { name: /Refresh/ })).toHaveCount(0);
		await expect(table).toBeVisible();
		await expect(table.getByText("Revoked", { exact: true })).toHaveCount(2);
		await expect(table.getByText("Active", { exact: true })).toHaveCount(0);
		await table.getByRole("button", { name: "View grant 12", exact: true }).click();
		await expect(details.getByText("Revoked", { exact: true })).toBeVisible();
		expect(reads).toBe(2);
		expect(requests.approvals).toBe(0);
		expect(requests.hosted).toBe(0);
		expect(
			await page.evaluate(
				() => (window as unknown as { grantCredentialReads: number }).grantCredentialReads,
			),
		).toBe(0);
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
		).toBe(false);
	});
}
