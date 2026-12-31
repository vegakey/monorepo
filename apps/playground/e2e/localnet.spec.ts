import { expect, test } from "@playwright/test";
import { Connection, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { PLAYGROUND_SEND_RECIPIENT } from "../src/playground-recipient";

test("shows the configured recipient and only requested permissions without wallet RPC", async ({
	page,
}) => {
	await page.route("**/__vegakey/localnet/config", (route) => route.abort());
	let signedIn = false;
	await page.route("**/api/v1/account/session", (route) =>
		route.fulfill({
			json: {
				expiresAt: signedIn ? Date.UTC(2099, 0, 1) : null,
				user: signedIn ? { id: "localnet-preview", name: "Localnet preview", email: null } : null,
			},
		}),
	);
	for (const mode of ["sign-in", "sign-in-review", "email-review"]) {
		signedIn = mode !== "sign-in";
		await page.goto(`/popup?mode=${mode}`, { waitUntil: "domcontentloaded" });
		await page.getByRole("button", { name: /Permissions \(/ }).click();
		const access = page.getByLabel("Requested access");
		await expect(access.locator("dt")).toHaveText([
			"Can send",
			"Spending limit",
			"Number of payments",
			"Recipient",
		]);
		await expect(access.getByLabel("Recipient address", { exact: true })).toHaveAttribute(
			"title",
			PLAYGROUND_SEND_RECIPIENT,
		);
		await expect(access.getByRole("button", { name: "Copy recipient address" })).toBeVisible();
		await expect(access.getByText("Loading recipient…", { exact: true })).toHaveCount(0);
		await expect(access.getByText("Not allowed", { exact: true })).toHaveCount(0);
	}
});

test("approves a scoped grant, reuses it across reloads and revokes it on sign-out", async ({
	page,
	request,
	baseURL,
}) => {
	test.setTimeout(90000);
	const configuration = await request.get("/__vegakey/localnet/config");
	expect(configuration.ok()).toBe(true);
	const config = (await configuration.json()) as {
		programAddress: string;
		genesisHash: string;
		rpcPath: string;
		sponsorshipPath?: string;
	};
	const sponsored = process.env.VEGAKEY_SPONSORSHIP_ENABLED === "true";
	expect(config.sponsorshipPath).toBe(sponsored ? "/__vegakey/localnet/sponsorship" : undefined);
	let sponsorAddress: string | undefined;
	if (sponsored) {
		const discovery = await request.post(config.sponsorshipPath!, {
			headers: { "x-vegakey-network": "localnet" },
			data: { jsonrpc: "2.0", id: 1, method: "getPayerSigner", params: [] },
		});
		expect(discovery.ok()).toBe(true);
		sponsorAddress = (await discovery.json()).result.signer_address;
	}
	const connection = new Connection("http://127.0.0.1:8899", "confirmed");
	const program = new PublicKey(config.programAddress);
	await expect.poll(async () => (await connection.getAccountInfo(program))?.executable).toBe(true);
	const origin = new URL(baseURL!);
	origin.hostname = "localhost";
	await page.goto(new URL("/popup?mode=sign-in", origin).href, { waitUntil: "domcontentloaded" });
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
	await page.getByRole("button", { name: /Permissions \(/ }).click();
	await expect(page.getByLabel("Recipient address", { exact: true })).toHaveText(
		`${PLAYGROUND_SEND_RECIPIENT.slice(0, 6)}…${PLAYGROUND_SEND_RECIPIENT.slice(-4)}`,
	);
	await expect(page.getByLabel("Recipient address", { exact: true })).toHaveAttribute(
		"title",
		PLAYGROUND_SEND_RECIPIENT,
	);
	await page.keyboard.press("Escape");
	const surface = page.locator("[data-vegakey-account-surface]");
	const signInBounds = await surface.boundingBox();
	await page.getByRole("button", { name: "Continue with passkey" }).click();
	await expect(page.getByRole("heading", { name: "Authorize this app" })).toBeVisible();
	expect(await surface.boundingBox()).toEqual(signInBounds);
	const approveBounds = await page
		.getByRole("button", { name: "Approve", exact: true })
		.boundingBox();
	const legalBounds = await page.locator("[data-vegakey-account-legal]").boundingBox();
	expect(legalBounds!.y - approveBounds!.y - approveBounds!.height).toBe(16);
	const permissions = page.getByRole("button", { name: /Permissions \(/ });
	await permissions.click();
	expect(await surface.boundingBox()).toEqual(signInBounds);
	const access = page.getByLabel("Requested access");
	await expect(access.getByText("1 SOL", { exact: true })).toBeVisible();
	await expect(access.getByText("No limit")).toBeVisible();
	for (const action of ["Swap", "Purchase"]) {
		await expect(access.getByText(action, { exact: true })).toHaveCount(0);
	}
	await expect(access.getByText("Not allowed", { exact: true })).toHaveCount(0);
	const recipient = (await access
		.getByLabel("Recipient address", { exact: true })
		.getAttribute("title"))!;
	expect(recipient).toBe(PLAYGROUND_SEND_RECIPIENT);
	await page.keyboard.press("Escape");
	await expect(permissions).toBeFocused();
	expect(await surface.boundingBox()).toEqual(signInBounds);
	const beforeApproval = (await cdp.send("WebAuthn.getCredentials", { authenticatorId }))
		.credentials[0]!.signCount;
	await page.getByRole("button", { name: "Approve", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Your account" })).toBeVisible();
	expect(await surface.boundingBox()).toEqual(signInBounds);
	const approvedCount = (await cdp.send("WebAuthn.getCredentials", { authenticatorId }))
		.credentials[0]!.signCount;
	expect(approvedCount).toBe(beforeApproval + 1);
	const wallet = page.getByRole("region", { name: "Localnet wallet" });
	const readSession = () =>
		page.evaluate(async (modulePath) => {
			const { getPlaygroundLocalnetWallet } = await import(modulePath);
			const localWallet = await getPlaygroundLocalnetWallet();
			const session = await localWallet.getSession();
			return {
				walletAddress: localWallet.address,
				status: session.status,
				recipient: session.status === "none" ? null : session.recipient,
				remainingLamports: session.status === "none" ? null : session.remainingLamports.toString(),
				restored: await localWallet.restoreSession(),
			};
		}, "/src/localnet-wallet.ts");
	await expect.poll(readSession).toMatchObject({ status: "active", recipient, restored: true });
	const vault = (await readSession()).walletAddress;
	const signature = await connection.requestAirdrop(new PublicKey(vault), 1_000_000_000);
	expect((await connection.confirmTransaction(signature, "confirmed")).value.err).toBeNull();
	await page.evaluate(() => window.dispatchEvent(new Event("focus")));
	await expect(wallet.getByLabel("1 SOL", { exact: true })).toBeVisible();
	await wallet.getByRole("button", { name: "Send", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Send funds", exact: true })).toBeVisible();
	await expect(wallet.getByLabel("Recipient address")).toHaveValue("");
	await wallet.getByLabel("Recipient address").fill(PLAYGROUND_SEND_RECIPIENT);
	await expect(wallet.getByLabel("Recipient address")).toBeEditable();
	await wallet.getByLabel("Amount in SOL").fill("0.1");
	await wallet.getByRole("button", { name: "Send", exact: true }).click();
	await expect(wallet.getByText("SOL sent.", { exact: false })).toBeVisible();
	await expect(wallet.getByText("Total balance", { exact: true })).toBeHidden();
	await expect.poll(readSession).toMatchObject({ remainingLamports: "900000000" });
	const transferSignature = (await wallet
		.getByLabel("Confirmed transaction signature")
		.textContent())!;
	const transfer = await connection.getTransaction(transferSignature, {
		maxSupportedTransactionVersion: 1,
	});
	expect(transfer!.meta!.err).toBeNull();
	expect(transfer!.version).toBe(1);
	const message = transfer!.transaction.message;
	if (sponsorAddress) {
		expect(message.staticAccountKeys[0]!.toBase58()).toBe(sponsorAddress);
		const reservedPayerSlot = await page.evaluate(async (programAddress) => {
			const db = await new Promise<IDBDatabase>((resolve, reject) => {
				const open = indexedDB.open("vegakey-playground-localnet", 1);
				open.addEventListener("success", () => resolve(open.result), { once: true });
				open.addEventListener("error", () => reject(open.error), { once: true });
			});
			try {
				const secret = await new Promise<Uint8Array>((resolve, reject) => {
					const read = db.transaction("credentials").objectStore("credentials").get(programAddress);
					read.addEventListener("success", () => resolve(read.result), { once: true });
					read.addEventListener("error", () => reject(read.error), { once: true });
				});
				return Array.from(secret.slice(0, 64));
			} finally {
				db.close();
			}
		}, config.programAddress);
		expect(reservedPayerSlot).toEqual(Array(64).fill(0));
	}
	const programIndex = message.staticAccountKeys.findIndex((key) => key.equals(program));
	const instruction = message.compiledInstructions.find(
		(ix) => ix.programIdIndex === programIndex,
	)!;
	expect(instruction.data[0]).toBe(5);
	expect(message.staticAccountKeys[instruction.accountKeyIndexes[3]!]!.toBase58()).toBe(
		PLAYGROUND_SEND_RECIPIENT,
	);
	expect(new DataView(instruction.data.slice().buffer).getBigUint64(9, true)).toBe(100_000_000n);
	await page.reload({ waitUntil: "domcontentloaded" });
	await expect(page.getByRole("heading", { name: "Your account" })).toBeVisible();
	await expect
		.poll(readSession)
		.toMatchObject({ status: "active", remainingLamports: "900000000", restored: true });
	expect(
		(await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials[0]!.signCount,
	).toBe(approvedCount);
	// The transfer lands on Surfpool while its first confirmation response is lost.
	let uncertainSignature: string | undefined;
	let dropConfirmation = true;
	await page.route("**/__vegakey/localnet/rpc", async (route) => {
		const body = route.request().postDataJSON();
		if (body.method === "sendTransaction") {
			const transaction = VersionedTransaction.deserialize(Buffer.from(body.params[0], "base64"));
			const index = transaction.message.staticAccountKeys.findIndex((key) => key.equals(program));
			const delegated = transaction.message.compiledInstructions.some(
				(ix) => ix.programIdIndex === index && ix.data[0] === 5,
			);
			if (delegated) {
				const response = await route.fetch();
				uncertainSignature = (await response.json()).result;
				await route.fulfill({ response });
				return;
			}
		}
		if (
			dropConfirmation &&
			uncertainSignature &&
			body.method === "getSignatureStatuses" &&
			body.params[0][0] === uncertainSignature
		) {
			dropConfirmation = false;
			await route.fulfill({
				json: {
					jsonrpc: "2.0",
					id: body.id,
					error: { code: -32000, message: "Confirmation connection lost" },
				},
			});
			return;
		}
		await route.continue();
	});
	await wallet.getByRole("button", { name: "Send", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Send funds", exact: true })).toBeVisible();
	await expect(wallet.getByLabel("Recipient address")).toHaveValue("");
	await wallet.getByLabel("Recipient address").fill(PLAYGROUND_SEND_RECIPIENT);
	await wallet.getByLabel("Amount in SOL").fill("0.1");
	await wallet.getByRole("button", { name: "Send", exact: true }).click();
	await expect(wallet.getByRole("alert").filter({ hasText: "may still complete" })).toBeVisible();
	expect(await connection.getBalance(new PublicKey(vault))).toBe(800_000_000n);
	await page.reload({ waitUntil: "domcontentloaded" });
	await expect(page.getByRole("heading", { name: "Your account" })).toBeVisible();
	const recovery = wallet.getByRole("region", { name: "Account activity" });
	await expect(recovery.getByText(/Transfer confirmed/)).toBeVisible();
	await expect(recovery.getByLabel("Pending transaction signature")).toHaveText(
		uncertainSignature!,
	);
	await wallet.getByRole("button", { name: "Send", exact: true }).click();
	await wallet.getByLabel("Recipient address").fill(PLAYGROUND_SEND_RECIPIENT);
	await wallet.getByLabel("Amount in SOL").fill("0.1");
	await wallet.getByRole("button", { name: "Send", exact: true }).click();
	await expect(
		wallet.getByRole("alert").filter({ hasText: /Open Manage account to check transaction/i }),
	).toBeVisible();
	expect(await connection.getBalance(new PublicKey(vault))).toBe(800_000_000n);
	await expect(recovery).toHaveCount(0);
	await wallet.getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Your account", exact: true })).toBeVisible();
	await recovery.getByRole("button", { name: "Check transaction" }).click();
	await expect(recovery.getByText(/Transfer confirmed/)).toBeVisible();
	await recovery.getByRole("button", { name: "Continue", exact: true }).click();
	await expect(recovery).toHaveCount(0);
	await wallet.getByRole("button", { name: "Send", exact: true }).click();
	await expect(wallet.getByLabel("Recipient address")).toHaveValue(PLAYGROUND_SEND_RECIPIENT);
	await expect(wallet.getByLabel("Amount in SOL")).toHaveValue("0.1");
	await wallet.getByRole("button", { name: "Send", exact: true }).click();
	await expect(wallet.getByText("SOL sent.", { exact: false })).toBeVisible();
	expect(await connection.getBalance(new PublicKey(vault))).toBe(700_000_000n);
	expect(
		(await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials[0]!.signCount,
	).toBe(approvedCount);
	await expect(wallet.getByLabel("Recipient address")).toBeEditable();
	// Model a retained grant from the former payer-recipient policy without changing chain state.
	await page.unrouteAll({ behavior: "wait" });
	const oldRecipient = message.staticAccountKeys[0]!.toBytes();
	expect(new PublicKey(oldRecipient).toBase58()).not.toBe(PLAYGROUND_SEND_RECIPIENT);
	await page.route("**/__vegakey/localnet/rpc", async (route) => {
		if (route.request().postDataJSON().method !== "getMultipleAccounts") {
			await route.continue();
			return;
		}
		const response = await route.fetch();
		const result = await response.json();
		for (const account of result.result?.value ?? []) {
			if (!account?.data || account.owner !== config.programAddress) continue;
			const data = Buffer.from(account.data[0], "base64");
			if (data.length !== 20928 || data.subarray(0, 8).toString() !== "VGWAL001") continue;
			data.set(oldRecipient, 320);
			account.data[0] = data.toString("base64");
		}
		await route.fulfill({ response, json: result });
	});
	await page.reload({ waitUntil: "domcontentloaded" });
	expect(
		await page.evaluate(async (modulePath) => {
			const { getPlaygroundLocalnetWallet } = await import(modulePath);
			return (await getPlaygroundLocalnetWallet()).restoreSession();
		}, "/src/localnet-wallet.ts"),
	).toBe(false);
	await expect(page.getByRole("button", { name: "Continue with passkey" })).toBeVisible();
	await page.unrouteAll({ behavior: "wait" });
	await page.reload({ waitUntil: "domcontentloaded" });
	await expect(page.getByRole("heading", { name: "Your account" })).toBeVisible();
	await expect
		.poll(readSession)
		.toMatchObject({ status: "active", remainingLamports: "700000000" });
	// The main document restores the same matching grant and revokes it before clearing Sign out.
	await page.goto(origin.href, { waitUntil: "domcontentloaded" });
	const launcher = page.locator("[data-vegakey-account-launcher]");
	await expect(launcher).toHaveAccessibleName("Sign out");
	await launcher.click();
	await expect(launcher).toHaveAccessibleName("Open sign in in this page");
	await page.goto(new URL("/popup?mode=account", origin).href, { waitUntil: "domcontentloaded" });
	await expect.poll(readSession).toMatchObject({ status: "none", restored: false });
	await page.goto(new URL("/popup?mode=sign-in", origin).href, { waitUntil: "domcontentloaded" });
	await expect(page.getByRole("button", { name: "Continue with passkey" })).toBeVisible();
	expect(
		(await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials[0]!.signCount,
	).toBe(approvedCount);
});

test("shows a local startup error without falling back to Devnet", async ({ page }) => {
	await page.route("**/api/v1/account/session", (route) =>
		route.fulfill({
			json: {
				expiresAt: Date.UTC(2099, 0, 1),
				user: { id: "localnet-preview", name: "Localnet preview", email: null },
			},
		}),
	);
	await page.route(/\/api\/v1\/account\/wallet(?:\?.*)?$/, (route) =>
		route.fulfill({ json: { status: "unbound" } }),
	);
	const devnetRequests: string[] = [];
	page.on("request", (request) => {
		if (request.url().includes("api.devnet.solana.com")) devnetRequests.push(request.url());
	});
	await page.route("**/__vegakey/localnet/config", (route) =>
		route.fulfill({
			status: 503,
			json: { error: "Start just program-localnet, then reopen the wallet." },
		}),
	);
	await page.goto("/popup?mode=account", { waitUntil: "domcontentloaded" });
	await expect(
		page.getByText("Couldn’t open the Localnet wallet.", { exact: false }),
	).toBeVisible();
	await expect(page.getByRole("region", { name: "Devnet wallet" })).toHaveCount(0);
	expect(devnetRequests).toEqual([]);
});

test("sign-out recovers a confirmed transfer after its response is lost without replay", async ({
	page,
}) => {
	test.setTimeout(90000);
	const connection = new Connection("http://127.0.0.1:8899", "confirmed");
	await page.goto("/?surface=inline");
	// Vite can reload once while it prepares the dynamically loaded wallet dependencies.
	await expect
		.poll(() =>
			page
				.evaluate(async (modulePath) => {
					const { getPlaygroundLocalnetWallet } = await import(modulePath);
					return (await getPlaygroundLocalnetWallet()).address;
				}, "/src/localnet-wallet.ts")
				.catch(() => null),
		)
		.not.toBeNull();
	// The adapter owns this separate Localnet software authority. Set up its real
	// program grant directly so this sign-out regression does not depend on native sign-in UI.
	const vault = await page.evaluate(async (modulePath) => {
		const { getPlaygroundLocalnetWallet } = await import(modulePath);
		const wallet = await getPlaygroundLocalnetWallet();
		await wallet.approveSession(await wallet.getApprovalRequest());
		return wallet.address;
	}, "/src/localnet-wallet.ts");
	const airdrop = await connection.requestAirdrop(new PublicKey(vault), 1_000_000_000);
	expect((await connection.confirmTransaction(airdrop, "confirmed")).value.err).toBeNull();
	let uncertainSignature: string | undefined;
	let lost = false;
	await page.route("**/__vegakey/localnet/rpc", async (route) => {
		const body = route.request().postDataJSON();
		if (body.method === "sendTransaction") {
			const response = await route.fetch();
			uncertainSignature = (await response.json()).result;
			await route.fulfill({ response });
			return;
		}
		if (
			!lost &&
			uncertainSignature &&
			body.method === "getSignatureStatuses" &&
			body.params[0][0] === uncertainSignature
		) {
			lost = true;
			await route.fulfill({
				json: {
					jsonrpc: "2.0",
					id: body.id,
					error: { code: -32000, message: "Confirmation connection lost" },
				},
			});
			return;
		}
		await route.continue();
	});
	const error = await page.evaluate(
		async ({ modulePath, recipient }) => {
			const { getPlaygroundLocalnetWallet } = await import(modulePath);
			try {
				await (await getPlaygroundLocalnetWallet()).sendSol({ recipient, amount: "0.1" });
				return null;
			} catch (cause) {
				return cause instanceof Error ? cause.message : String(cause);
			}
		},
		{ modulePath: "/src/localnet-wallet.ts", recipient: PLAYGROUND_SEND_RECIPIENT },
	);
	expect(lost).toBe(true);
	expect(error).toContain("may still complete");
	expect(await connection.getBalance(new PublicKey(vault))).toBe(900_000_000n);
	await page.unrouteAll({ behavior: "wait" });
	await page.reload();
	const launcher = page.locator("[data-vegakey-account-launcher]");
	await expect(launcher).toHaveAccessibleName("Sign out");
	await launcher.click();
	await expect(launcher).toHaveAccessibleName("Open sign in in this page");
	await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
	const result = await page.evaluate(async (modulePath) => {
		const { getPlaygroundLocalnetWallet } = await import(modulePath);
		const wallet = await getPlaygroundLocalnetWallet();
		return {
			session: (await wallet.getSession()).status,
			pending: await wallet.getPendingTransaction(),
		};
	}, "/src/localnet-wallet.ts");
	expect(result).toEqual({ session: "none", pending: null });
	expect(await connection.getBalance(new PublicKey(vault))).toBe(900_000_000n);
});
