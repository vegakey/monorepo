import { createECDH } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { PublicKey } from "@solana/web3.js";
import {
	decodePasskeyWalletPermissionPolicy,
	encodePasskeyWalletPermissionPolicy,
	exactMints,
	hashPasskeyWalletPermissionPolicy,
	owners,
	permissions,
} from "../../../packages/sdk/src/passkey-wallet/permission-policy";

// These browser fixtures exercise the shipped UI, not a backend or chain deployment.
const user = { id: "device-owner", name: "Device Owner", email: "device@example.test" };
const bytes = (byte: number) => new Uint8Array(32).fill(byte);
const address = (byte: number) => new PublicKey(bytes(byte)).toBase58();
const key = createECDH("prime256v1");
key.generateKeys();
const publicRequest = {
	version: 1,
	name: "Trading client",
	publicKey: key.getPublicKey("base64", "compressed"),
};
const userCode = "ABCD-EFGH";
const operationId = "device-create-one";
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
type Grant = {
	publicKey: string;
	policyBase64: string;
	policyHash: string;
	signerAddress: string;
	policyAddress: string;
};
async function fixture(
	context: BrowserContext,
	input: {
		tokens?: boolean;
		recover?: boolean;
		mutate?: boolean;
		code?: string;
		recoveredStatus?: "approved" | "confirmed";
	} = {},
) {
	const now = Math.floor(Date.now() / 1000);
	const connectionCode = input.code ?? userCode;
	const requested =
		input.tokens || input.recover
			? Buffer.from(
					encodePasskeyWalletPermissionPolicy(
						permissions.transfers({
							validFrom: BigInt(now - 10),
							validUntil: BigInt(now + 3600),
							maxTransactions: 7n,
							tokens: exactMints([
								{ program: "spl-token", mint: bytes(10), totalRawAmount: 1234567n },
							]),
							recipients: owners([bytes(9)]),
						}),
					),
				).toString("base64")
			: undefined;
	async function grant(policyBase64: string): Promise<Grant> {
		return {
			publicKey: publicRequest.publicKey,
			policyBase64,
			policyHash: Buffer.from(
				await hashPasskeyWalletPermissionPolicy(Buffer.from(policyBase64, "base64")),
			).toString("hex"),
			signerAddress: address(6),
			policyAddress: address(7),
		};
	}
	let retained = input.recover ? await grant(requested!) : null;
	const requests: {
		path: string;
		method: string;
		code: string | null;
		operation: string | null;
	}[] = [];
	let options = 0,
		approvals = 0,
		denials = 0,
		reconciles = 0;
	await context.addInitScript(() => {
		const state = window as unknown as { rootAssertions: number };
		state.rootAssertions = 0;
		Object.defineProperty(navigator.credentials, "get", {
			configurable: true,
			value: async () => {
				state.rootAssertions++;
				return Object.assign(Object.create(PublicKeyCredential.prototype), {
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
				});
			},
		});
	});
	const result = (status: "pending" | "confirmed", mutate = false) => ({
		status,
		operationId,
		grant: mutate ? { ...retained, policyAddress: address(12) } : retained,
		...(status === "confirmed" ? { signature: "1".repeat(88), wallet } : {}),
	});
	await context.route("**/api/v1/account/**", async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		const path = url.pathname.replace("/api/v1/account/", "");
		if (path === "session")
			return route.fulfill({ json: { expiresAt: user ? Date.UTC(2099, 0, 1) : null, user } });
		if (path === "wallet/grants" || path === "wallet/agents")
			return route.fulfill({
				json: {
					accountId: user.id,
					checkedAt: Date.now(),
					state: "available",
					capabilities: { permissionVersion: 3, policyEnrollment: true },
					wallet: { ...wallet, vaultAddress: wallet.address },
					observedSlot: "100",
					chainTime: String(now),
					grants: [],
					agents: [],
				},
			});
		if (
			path === "wallet/device" ||
			path === "wallet/device/deny" ||
			path.startsWith("wallet/grants/create")
		) {
			const body = request.method() === "POST" ? request.postDataJSON() : null;
			const code = body?.userCode ?? url.searchParams.get("userCode");
			const owner = body?.expectedAccountId ?? url.searchParams.get("expectedAccountId");
			expect(code).toBe(connectionCode);
			expect(owner).toBe(user.id);
			requests.push({
				path,
				method: request.method(),
				code,
				operation: body?.operationId ?? url.searchParams.get("operationId"),
			});
			if (path === "wallet/device")
				return route.fulfill({
					json: {
						userCode: connectionCode,
						request: { ...publicRequest, ...(requested ? { policyBase64: requested } : {}) },
						sourceOrigin: "https://client.example.test",
						expiresAt: Date.now() + 300_000,
						status: input.recover ? (input.recoveredStatus ?? "approved") : "awaiting",
						...(input.recover ? { operationId } : {}),
					},
				});
			if (path === "wallet/device/deny") {
				denials++;
				return route.fulfill({ json: { status: "denied" } });
			}
			if (path === "wallet/grants/create-options") {
				options++;
				expect(body.publicKey).toBe(publicRequest.publicKey);
				if (requested) expect(body.policyBase64).toBe(requested);
				else {
					const policy = decodePasskeyWalletPermissionPolicy(
						Buffer.from(body.policyBase64, "base64"),
					);
					expect(policy.maxTransactions).toBe(10n);
					expect(policy.version).toBe(3);
					expect(policy).not.toHaveProperty("maxInstructions");
					expect(policy.mode).toBe("direct-transfers");
					if (policy.mode === "direct-transfers") {
						expect(policy.nativeSol).toEqual({ kind: "capped", total: 100_000_000n });
						expect(policy.recipients).toEqual({ kind: "owners", addresses: [bytes(9)] });
					}
				}
				retained = await grant(body.policyBase64);
				return route.fulfill({
					json: {
						operationId,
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
			if (path === "wallet/grants/create/reconcile") {
				reconciles++;
				expect(body.operationId).toBe(operationId);
				return route.fulfill({ json: result("pending") });
			}
			if (request.method() === "POST") {
				approvals++;
				expect(body.operationId).toBe(operationId);
				expect(body.response.id).toBe("cm9vdA");
				return route.fulfill({ json: result("confirmed") });
			}
			if (input.recover)
				return route.fulfill({
					json: result(
						url.searchParams.has("operationId") ? "confirmed" : "pending",
						input.mutate && url.searchParams.has("operationId"),
					),
				});
			return route.fulfill({ json: { status: "none" } });
		}
		return route.fulfill({ status: 404, json: {} });
	});
	return {
		counts: () => ({ options, approvals, denials, reconciles }),
		requests,
		grant: () => retained,
		requested,
	};
}
async function openPopup(page: Page, width: number) {
	await page.route("**/__device-test-opener", (route) =>
		route.fulfill({
			contentType: "text/html",
			body: `<button>Open device connection</button><script>document.querySelector('button').onclick=()=>window.open('/agents#device=${userCode}','_blank','popup,width=${width},height=900')</script>`,
		}),
	);
	await page.goto("/__device-test-opener");
	const opened = page.waitForEvent("popup");
	await page.getByRole("button", { name: "Open device connection" }).click();
	const popup = await opened;
	await popup.setViewportSize({ width, height: 900 });
	return popup;
}
const assertions = (page: Page) =>
	page.evaluate(() => (window as unknown as { rootAssertions: number }).rootAssertions);

for (const variant of [
	{ width: 1280, tokens: false },
	{ width: 375, tokens: true },
]) {
	test(`device popup reviews ${variant.tokens ? "canonical token" : "default SOL"} access at ${variant.width}px`, async ({
		page,
		context,
	}, info) => {
		const state = await fixture(context, variant);
		const popup = await openPopup(page, variant.width);
		await expect(popup.getByText(userCode, { exact: true })).toBeVisible();
		await expect(
			popup.getByText("Requested by https://client.example.test", { exact: true }),
		).toBeVisible();
		await expect(popup.getByLabel("Agent public request", { exact: true })).toHaveCount(0);
		await expect(popup.locator("textarea")).toHaveCount(0);
		await expect(
			popup.getByRole("button", { name: "Approve with passkey", exact: true }),
		).toHaveCount(0);
		expect(state.counts()).toEqual({ options: 0, approvals: 0, denials: 0, reconciles: 0 });
		expect(await assertions(popup)).toBe(0);
		if (variant.tokens) {
			await expect(popup.getByLabel("Recipient address", { exact: true })).toHaveCount(0);
			await expect(
				popup.getByText(`${address(10)} · spl-token · 1234567 base units total`, { exact: true }),
			).toBeVisible();
		} else await popup.getByLabel("Recipient address", { exact: true }).fill(address(9));
		const deny = popup.getByRole("button", { name: "Deny", exact: true });
		const connect = popup.getByRole("button", { name: "Connect", exact: true });
		await expect(deny).toBeVisible();
		await expect(connect).toBeVisible();
		for (const name of [
			"Review permissions",
			"Check previous grant",
			"Check connection",
			"Deny connection",
		]) {
			await expect(popup.getByRole("button", { name, exact: true })).toHaveCount(0);
		}
		const denyBox = (await deny.boundingBox())!;
		const connectBox = (await connect.boundingBox())!;
		expect(Math.abs(denyBox.y - connectBox.y)).toBeLessThanOrEqual(1);
		expect(Math.abs(denyBox.width - connectBox.width)).toBeLessThanOrEqual(1);
		expect(Math.abs(denyBox.height - connectBox.height)).toBeLessThanOrEqual(1);
		expect(denyBox.x + denyBox.width).toBeLessThan(connectBox.x);
		expect(denyBox.height).toBeGreaterThanOrEqual(40);
		await popup.screenshot({ path: info.outputPath("device-permissions.png"), fullPage: true });
		await popup.getByRole("button", { name: "Connect", exact: true }).click();
		await expect(
			popup.getByRole("heading", { name: "Review agent access", exact: true }),
		).toBeVisible();
		await expect(
			popup.getByText(`Agent key: ${publicRequest.publicKey}`, { exact: true }),
		).toBeVisible();
		await expect(
			popup.getByText(variant.tokens ? "7 transactions" : "10 transactions", { exact: true }),
		).toBeVisible();
		expect(await popup.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(
			false,
		);
		expect(state.counts().approvals).toBe(0);
		expect(await assertions(popup)).toBe(0);
		await popup.screenshot({ path: info.outputPath("device-review.png"), fullPage: true });
		await popup.getByRole("button", { name: "Approve with passkey", exact: true }).click();
		await expect(popup.getByRole("heading", { name: "Grant approved", exact: true })).toBeVisible();
		await expect(popup.getByText(/Return to your client to finish connecting/)).toBeVisible();
		await expect(popup.getByText(/Download this grant and give it to your agent/)).toHaveCount(0);
		expect(await assertions(popup)).toBe(1);
		expect(state.counts()).toEqual({ options: 1, approvals: 1, denials: 0, reconciles: 0 });
		const downloadButton = popup.getByRole("button", { name: "Download agent grant", exact: true });
		if (await downloadButton.count()) {
			const downloading = popup.waitForEvent("download");
			await downloadButton.click();
			const exported = JSON.parse(await readFile((await (await downloading).path())!, "utf8"));
			expect(exported).toEqual({ version: 1, name: publicRequest.name, ...state.grant(), wallet });
		}
		await popup.screenshot({ path: info.outputPath("device-approved.png"), fullPage: true });
	});
}

test("manual connection code opens the device view through same-document hash navigation", async ({
	page,
	context,
}) => {
	const state = await fixture(context);
	await page.goto("/agents");
	await page.getByRole("button", { name: "Connect agent", exact: true }).click();
	await expect(page.getByRole("dialog", { name: "Connect an agent", exact: true })).toBeVisible();
	const code = page.getByRole("group", { name: "Agent code", exact: true });
	await expect(code.getByRole("textbox")).toHaveCount(8);
	const documentId = await page.evaluate(() => {
		const marker = crypto.randomUUID();
		(window as unknown as { deviceDocumentId: string }).deviceDocumentId = marker;
		return marker;
	});
	await expect(page.getByRole("button", { name: "Continue with code", exact: true })).toHaveCount(
		0,
	);
	await code.getByRole("textbox").first().focus();
	await page.keyboard.type("abcdefgh");
	await expect(page).toHaveURL(/\/agents#device=ABCD-EFGH$/);
	await expect(page.getByText(userCode, { exact: true })).toBeVisible();
	await expect(
		page.getByText("Requested by https://client.example.test", { exact: true }),
	).toBeVisible();
	await expect(page.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
	await expect(page.getByRole("group", { name: "Agent code", exact: true })).toHaveCount(0);
	await expect(page.getByRole("combobox", { name: "Agent to connect", exact: true })).toHaveCount(
		0,
	);
	expect(
		await page.evaluate(() => (window as unknown as { deviceDocumentId: string }).deviceDocumentId),
	).toBe(documentId);
	expect(await assertions(page)).toBe(0);
	expect(state.counts()).toEqual({ options: 0, approvals: 0, denials: 0, reconciles: 0 });
	expect(state.requests).toEqual([
		{ path: "wallet/device", method: "GET", code: userCode, operation: null },
	]);
});

for (const width of [375, 1280]) {
	test(`agent code supports grouped typing, editing and paste at ${width}px`, async ({
		page,
		context,
	}) => {
		const connectionCode = "A2C4-E6G8";
		const pastedCode = width === 375 ? "a2c4e6g8" : "a2c4-e6g8";
		const state = await fixture(context, { code: connectionCode });
		await page.setViewportSize({ width, height: 900 });
		await page.goto("/agents");
		await page.getByRole("button", { name: "Connect agent", exact: true }).click();
		const dialog = page.getByRole("dialog", { name: "Connect an agent", exact: true });
		const code = dialog.getByRole("group", { name: "Agent code", exact: true });
		const cells = code.getByRole("textbox");
		await expect(cells).toHaveCount(8);
		await expect(code.getByText("-", { exact: true })).toBeVisible();
		await expect(
			dialog.getByRole("button", { name: "Continue with code", exact: true }),
		).toHaveCount(0);
		await cells.first().focus();
		await page.keyboard.type("a2c4");
		await expect(cells.nth(3)).toHaveValue("4");
		await expect(cells.nth(4)).toBeFocused();
		await page.keyboard.type("e6g");
		await expect(page).toHaveURL(/\/agents$/);
		expect(state.requests).toEqual([]);
		await cells.nth(7).press("ArrowLeft");
		await expect(cells.nth(6)).toBeFocused();
		await cells.nth(6).press("Backspace");
		await expect(cells.nth(6)).toHaveValue("");
		await cells.nth(6).press("Backspace");
		await expect(cells.nth(5)).toBeFocused();
		await cells.nth(6).fill("g");
		await cells.nth(5).press("Delete");
		await expect(cells.nth(5)).toHaveValue("");
		await cells.nth(5).fill("6");
		for (const [index, character] of [..."A2C4E6G"].entries())
			await expect(cells.nth(index)).toHaveValue(character);
		await expect(cells.nth(7)).toHaveValue("");
		expect(state.requests).toEqual([]);
		const boxes = await cells.evaluateAll((inputs) =>
			inputs.map((input) => {
				const box = input.getBoundingClientRect();
				return { top: box.top, width: box.width, height: box.height };
			}),
		);
		expect(boxes.every((box) => Math.abs(box.top - boxes[0]!.top) < 1)).toBe(true);
		expect(boxes.every((box) => box.width > 24 && Math.abs(box.width - box.height) < 1)).toBe(true);
		const contrasts = await cells.evaluateAll((inputs) => {
			const canvas = document.createElement("canvas");
			canvas.width = canvas.height = 1;
			const paint = canvas.getContext("2d")!;
			function luminance(color: string) {
				paint.clearRect(0, 0, 1, 1);
				paint.fillStyle = color;
				paint.fillRect(0, 0, 1, 1);
				const channels = [...paint.getImageData(0, 0, 1, 1).data].slice(0, 3).map((value) => {
					const channel = value / 255;
					return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
				});
				return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
			}
			return inputs
				.filter((input) => input.nextElementSibling)
				.map((input) => {
					const text = luminance(getComputedStyle(input.nextElementSibling!).color);
					const background = luminance(getComputedStyle(input.parentElement!).backgroundColor);
					return (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05);
				});
		});
		expect(contrasts).toHaveLength(7);
		expect(contrasts.every((contrast) => contrast >= 4.5)).toBe(true);
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
			true,
		);
		await dialog.screenshot({ path: test.info().outputPath("agent-code.png") });
		await cells.nth(width === 375 ? 4 : 0).evaluate((input, pasted) => {
			const clipboardData = new DataTransfer();
			clipboardData.setData("text/plain", pasted);
			input.dispatchEvent(
				new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
			);
		}, pastedCode);
		await expect(page.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
		expect(state.requests).toEqual([
			{ path: "wallet/device", method: "GET", code: connectionCode, operation: null },
		]);
		expect(await assertions(page)).toBe(0);
	});
}

test("device popup denial never requests a root assertion or grant", async ({ page, context }) => {
	const state = await fixture(context);
	const popup = await openPopup(page, 480);
	await popup.getByRole("button", { name: "Deny", exact: true }).click();
	await expect(
		popup.getByRole("heading", { name: "Connection denied", exact: true }),
	).toBeVisible();
	await expect(popup.getByText(/This request was denied/)).toBeVisible();
	expect(await assertions(popup)).toBe(0);
	expect(state.counts()).toEqual({ options: 0, approvals: 0, denials: 1, reconciles: 0 });
	expect(state.requests.map((request) => request.path)).toEqual([
		"wallet/device",
		"wallet/device/deny",
	]);
});

for (const { mutate, recoveredStatus } of [
	{ mutate: false, recoveredStatus: "approved" as const },
	{ mutate: false, recoveredStatus: "confirmed" as const },
	{ mutate: true, recoveredStatus: "approved" as const },
]) {
	test(`device recovery from ${recoveredStatus} ${mutate ? "rejects a replaced server grant" : "uses the exact code and operation without another approval"}`, async ({
		page,
		context,
	}) => {
		const state = await fixture(context, { recover: true, mutate, recoveredStatus });
		const popup = await openPopup(page, 480);
		await expect(popup.getByText(/This request already has your approval/)).toBeVisible();
		await expect(
			popup.getByRole("button", { name: "Approve with passkey", exact: true }),
		).toHaveCount(0);
		for (const name of ["Connect", "Deny", "Review permissions", "Check previous grant"]) {
			await expect(popup.getByRole("button", { name, exact: true })).toHaveCount(0);
		}
		await popup.getByRole("button", { name: "Check connection", exact: true }).click();
		if (mutate) {
			await expect(popup.getByRole("alert")).toContainText(
				"Agent grant details could not be verified",
			);
			await expect(popup.getByRole("heading", { name: "Grant approved", exact: true })).toHaveCount(
				0,
			);
		} else
			await expect(
				popup.getByRole("heading", { name: "Grant approved", exact: true }),
			).toBeVisible();
		expect(await assertions(popup)).toBe(0);
		expect(state.counts()).toEqual({ options: 0, approvals: 0, denials: 0, reconciles: 1 });
		expect(state.requests).toEqual([
			{ path: "wallet/device", method: "GET", code: userCode, operation: null },
			{ path: "wallet/grants/create", method: "GET", code: userCode, operation: null },
			{
				path: "wallet/grants/create/reconcile",
				method: "POST",
				code: userCode,
				operation: operationId,
			},
			{ path: "wallet/grants/create", method: "GET", code: userCode, operation: operationId },
		]);
	});
}
