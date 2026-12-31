import { type BrowserContext, type Page, expect, test } from "@playwright/test";
import { Keypair, PublicKey } from "@solana/web3.js";

// Restore the real account state through the same routes used by the playground.
async function mockGrantAccount(context: BrowserContext, signedIn = true) {
	const user = { id: "grant-account", name: "Grant account", email: null };
	const wallet = {
		accountId: user.id,
		passkeyId: "root",
		credentialId: "credential",
		programAddress: "program",
		walletAddress: "state",
		address: "4jUQdA6XQ65xDdgfyUyqz9bNXBfXm7nQ3XuJ5makaYkV",
		genesisHash: "genesis",
		network: "devnet",
		rpId: "127.0.0.1",
		origins: ["http://127.0.0.1"],
	};
	const mutations: string[] = [];
	let sessionGate: Promise<void> | undefined;
	let signOutGate: Promise<void> | undefined;
	let sessionReads = 0;
	await context.route("**/api/v1/account/**", async (route) => {
		const path = new URL(route.request().url()).pathname.replace("/api/v1/account/", "");
		if (route.request().method() === "POST") mutations.push(path);
		if (path === "session") {
			sessionReads++;
			await sessionGate;
			return route.fulfill({
				json: { expiresAt: signedIn ? Date.UTC(2099, 0, 1) : null, user: signedIn ? user : null },
			});
		}
		if (path === "wallet") return route.fulfill({ json: { status: "ready", wallet } });
		if (path === "wallet/balance")
			return route.fulfill({ json: { address: wallet.address, network: "devnet", lamports: "0" } });
		if (path === "sign-out") {
			await signOutGate;
			signedIn = false;
			return route.fulfill({ json: { status: true } });
		}
		throw new Error(`Unexpected account request ${path}`);
	});
	return {
		mutations,
		get sessionReads() {
			return sessionReads;
		},
		setSignedIn(value: boolean) {
			signedIn = value;
		},
		holdSession(gate?: Promise<void>) {
			sessionGate = gate;
		},
		holdSignOut(gate?: Promise<void>) {
			signOutGate = gate;
		},
	};
}

async function waitForGrantAccount(page: Page) {
	await expect(page.locator("[data-vegakey-account-launcher]")).toHaveText("Sign out");
}

// These tests stop at review. Account reads are fixtures and native credential
// methods remain genuine; observing them does not provide authentication results.
async function observeGrantReview(context: BrowserContext) {
	const credentials: string[] = [];
	const rpcMethods: string[] = [];
	await context.exposeBinding("recordGrantReviewCredential", (_source, method: string) => {
		credentials.push(method);
	});
	await context.addInitScript(() => {
		const observer = window as unknown as Window & {
			recordGrantReviewCredential(method: string): Promise<void>;
		};
		const get = navigator.credentials.get.bind(navigator.credentials);
		const create = navigator.credentials.create.bind(navigator.credentials);
		navigator.credentials.get = async (options) => {
			await observer.recordGrantReviewCredential("get");
			return get(options);
		};
		navigator.credentials.create = async (options) => {
			await observer.recordGrantReviewCredential("create");
			return create(options);
		};
	});
	context.on("request", (request) => {
		if (request.method() !== "POST") return;
		try {
			const body = request.postDataJSON();
			for (const entry of Array.isArray(body) ? body : [body]) {
				if (typeof entry?.method === "string") rpcMethods.push(entry.method);
			}
		} catch {
			// Account mutation bodies are recorded by mockGrantAccount instead.
		}
	});
	return { credentials, rpcMethods };
}

async function grantRecordCount(page: Page) {
	return page.evaluate(async () => {
		const databases = await indexedDB.databases();
		if (!databases.some(({ name }) => name === "vegakey-playground-account-grants")) return 0;
		return new Promise<number>((resolve, reject) => {
			const request = indexedDB.open("vegakey-playground-account-grants");
			request.addEventListener("error", () => reject(request.error), { once: true });
			request.addEventListener("success", () => {
				const database = request.result;
				const count = database.transaction("wallets").objectStore("wallets").count();
				count.addEventListener("error", () => reject(count.error), { once: true });
				count.addEventListener("success", () => {
					database.close();
					resolve(count.result);
				});
			});
		});
	});
}

for (const query of ["", "&signing=ml-dsa-44&keySource=prf", "&signing=es256&keySource=prf"]) {
	test(`new grants offer passkey-protected keys and preserve owner transaction default (${query || "defaults"})`, async ({
		page,
		context,
	}) => {
		const account = await mockGrantAccount(context);
		const observed = await observeGrantReview(context);
		await page.goto(`/?experience=sign-in-review&permission=sol-budget${query}`);
		await waitForGrantAccount(page);
		await page.getByRole("button", { name: "Permissions", exact: true }).click();
		const signer = page.getByRole("combobox", { name: "Grant signer", exact: true });
		if (!query) await expect(signer).toContainText("Burner keypair (test only)");
		else {
			await expect(signer).toContainText("Passkey-protected key");
		}
		await signer.click();
		await expect(
			page.getByRole("option", { name: "Passkey-protected key", exact: true }),
		).toBeVisible();
		await page.getByRole("option", { name: "Burner keypair (test only)", exact: true }).click();
		await page.getByRole("combobox", { name: "Delegate algorithm", exact: true }).click();
		await expect(page.getByRole("option", { name: /ES256/ })).toHaveCount(0);
		await page.keyboard.press("Escape");
		await page.getByRole("button", { name: "Create transaction", exact: true }).click();
		const dialog = page.getByRole("dialog", { name: "Create transaction", exact: true });
		await expect(dialog.getByRole("combobox", { name: "Signing account" })).toContainText(
			"Current passkey account · Owner approval",
		);
		await expect(dialog).toContainText("No new passkey or grant PDA is created.");
		expect(observed.credentials).toEqual([]);
		expect(observed.rpcMethods).toEqual([]);
		expect(account.mutations).toEqual([]);
		expect(await grantRecordCount(page)).toBe(0);
	});
}

test("selects all four passkey-protected algorithms without creating a key or grant", async ({
	page,
	context,
}) => {
	const account = await mockGrantAccount(context);
	const observed = await observeGrantReview(context);
	await page.goto("/?experience=sign-in-review&permission=sol-budget");
	await waitForGrantAccount(page);
	await page.getByRole("button", { name: "Permissions", exact: true }).click();
	await page.getByRole("combobox", { name: "Grant signer", exact: true }).click();
	await page.getByRole("option", { name: "Passkey-protected key", exact: true }).click();
	await expect(page.getByText(/Use an existing passkey for this site/)).toBeHidden();
	await expect(page.getByText(/PRF support varies by passkey/)).toBeHidden();
	await page.getByRole("button", { name: "About grant signers", exact: true }).click();
	await expect(page.getByText(/Use an existing passkey for this site/)).toBeVisible();
	await expect(page.getByText(/That passkey prompts before each signature/)).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByText(/Use an existing passkey for this site/)).toBeHidden();
	await page.getByRole("button", { name: "About delegate algorithms", exact: true }).click();
	await expect(page.getByText(/PRF support varies by passkey/)).toBeVisible();
	await expect(page.getByText(/32-byte PRF result/)).toBeVisible();
	await expect(page.getByText(/phone QR code/)).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByText(/PRF support varies by passkey/)).toBeHidden();
	for (const label of ["ML-DSA-44", "ES256", "Falcon-512", "Winternitz"]) {
		const picker = page.getByRole("combobox", { name: "Delegate algorithm", exact: true });
		await picker.click();
		await expect(page.getByRole("option")).toHaveCount(4);
		await page.getByRole("option", { name: label, exact: true }).click();
		await expect(picker).toHaveText(label);
		await expect(page.getByRole("combobox", { name: "Grant signer", exact: true })).toHaveText(
			"Passkey-protected key",
		);
	}
	await page.getByRole("button", { name: "About delegate algorithms", exact: true }).click();
	await expect(page.getByText(/Winternitz keeps an encrypted, durable journal/)).toBeVisible();
	expect(observed.credentials).toEqual([]);
	expect(observed.rpcMethods).toEqual([]);
	expect(account.mutations).toEqual([]);
	expect(await grantRecordCount(page)).toBe(0);
});

test("blocks empty, malformed, zero and whitespace native authority addresses before review", async ({
	page,
	context,
}) => {
	const account = await mockGrantAccount(context);
	const observed = await observeGrantReview(context);
	await page.goto("/?permission=sol-budget&experience=sign-in-review");
	await waitForGrantAccount(page);
	await page.getByRole("button", { name: "Permissions", exact: true }).click();
	await page.getByRole("combobox", { name: "Grant signer", exact: true }).click();
	await page.getByRole("option", { name: "Wallet or program PDA", exact: true }).click();
	const authority = page.getByRole("textbox", { name: "Solana signer address" });
	await expect(page.getByRole("combobox", { name: "Delegate algorithm", exact: true })).toHaveCount(
		0,
	);
	const walletAddress = (await Keypair.fromSeed(new Uint8Array(32).fill(42))).publicKey.toBase58();
	for (const value of ["", "invalid", "11111111111111111111111111111111", ` ${walletAddress}`]) {
		await authority.fill(value);
		if (value) await expect(authority).toHaveAttribute("aria-invalid", "true");
		await expect(page.getByRole("button", { name: "Create grant", exact: true })).toBeDisabled();
	}
	expect(observed.credentials).toEqual([]);
	expect(observed.rpcMethods).toEqual([]);
	expect(account.mutations).toEqual([]);
	expect(await grantRecordCount(page)).toBe(0);
});

for (const presentation of ["inline", "popup"] as const) {
	for (const authorityKind of ["wallet", "PDA"] as const) {
		test(`reviews the exact native ${authorityKind} authority in ${presentation} without preparing a delegate`, async ({
			page,
			context,
		}, info) => {
			const account = await mockGrantAccount(context);
			const observed = await observeGrantReview(context);
			const wallet = (await Keypair.fromSeed(new Uint8Array(32).fill(42))).publicKey;
			const [pda] = await PublicKey.findProgramAddress(
				[new TextEncoder().encode("native-grant-review")],
				new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"),
			);
			const address = (authorityKind === "wallet" ? wallet : pda).toBase58();
			expect(PublicKey.isOnCurve(new PublicKey(address).toBytes())).toBe(
				authorityKind === "wallet",
			);
			await page.goto(`/?surface=${presentation}&permission=sol-budget&experience=sign-in-review`);
			await waitForGrantAccount(page);
			await page.getByRole("button", { name: "Permissions", exact: true }).click();
			await page.getByRole("combobox", { name: "Grant signer", exact: true }).click();
			await page.getByRole("option", { name: "Wallet or program PDA", exact: true }).click();
			await page.getByRole("textbox", { name: "Solana signer address" }).fill(address);
			await expect(
				page.getByRole("combobox", { name: "Delegate algorithm", exact: true }),
			).toHaveCount(0);
			await page.getByRole("tab", { name: "SDK", exact: true }).click();
			await expect(page.getByTestId("account-code-panel")).toContainText("wallet.createGrant(");
			await expect(page.getByTestId("account-code-panel")).toContainText('kind: "native"');
			await expect(page.getByTestId("account-code-panel")).toContainText(address);
			const opened = presentation === "popup" ? page.waitForEvent("popup") : null;
			await page.getByRole("button", { name: "Create grant", exact: true }).click();
			const preview = opened ? await opened : page;
			if (presentation === "popup") {
				const params = new URL(preview.url()).searchParams;
				expect(params.get("authority")).toBe("solana");
				expect(params.get("authorityAddress")).toBe(address);
			}
			const surface = preview.locator("[data-vegakey-account-surface]");
			await expect(surface.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
			await expect(surface).toContainText(
				"This approved authority can spend within these limits without your account passkey.",
			);
			await surface.getByRole("button", { name: /^Permissions \(/ }).click();
			const review = preview.getByRole("dialog", { name: "Requested permissions" });
			await expect(review.getByText("Authority", { exact: true })).toBeVisible();
			await expect(review.getByText(address, { exact: true })).toHaveCount(1);
			await expect(review).toContainText("1 SOL");
			await expect(review.getByText("Signing", { exact: true })).toHaveCount(0);
			await expect(review).not.toContainText(/ML-DSA|Falcon|Winternitz|ES256|PRF/);
			expect(observed.credentials).toEqual([]);
			expect(observed.rpcMethods).toEqual([]);
			expect(account.mutations).toEqual([]);
			expect(await grantRecordCount(preview)).toBe(0);
			await info.attach("native-authority-review-boundary", {
				body: JSON.stringify({
					presentation,
					authorityKind,
					address,
					onCurve: authorityKind === "wallet",
					credentials: observed.credentials,
					rpcMethods: observed.rpcMethods,
					accountMutations: account.mutations,
					persistedGrants: 0,
					boundary:
						"Mocked account reads; stopped before approval, no enrollment or execution verified",
				}),
				contentType: "application/json",
			});
		});
	}
}

test("switches from native authority to an explicit burner delegate in popup review", async ({
	page,
	context,
}) => {
	const account = await mockGrantAccount(context);
	const observed = await observeGrantReview(context);
	const address = (await Keypair.fromSeed(new Uint8Array(32).fill(42))).publicKey.toBase58();
	await page.goto(
		`/?surface=popup&experience=sign-in-review&permission=sol-budget&authority=solana&authorityAddress=${address}&signing=falcon-512`,
	);
	await waitForGrantAccount(page);
	await page.getByRole("button", { name: "Permissions", exact: true }).click();
	await expect(page.getByRole("textbox", { name: "Solana signer address" })).toHaveValue(address);
	await page.getByRole("combobox", { name: "Grant signer", exact: true }).click();
	await page.getByRole("option", { name: "Burner keypair (test only)", exact: true }).click();
	await expect(page.getByRole("textbox", { name: "Solana signer address" })).toHaveCount(0);
	await expect(
		page.getByRole("combobox", { name: "Delegate algorithm", exact: true }),
	).toContainText("Falcon-512");
	await expect(
		page.getByText("These unencrypted private keys are for testing only.", {
			exact: false,
		}),
	).toBeVisible();
	await expect(page.getByRole("button", { name: "Create grant", exact: true })).toBeEnabled();
	const opened = page.waitForEvent("popup");
	await page.getByRole("button", { name: "Create grant", exact: true }).click();
	const preview = await opened;
	const params = new URL(preview.url()).searchParams;
	expect(params.get("authority")).toBeNull();
	expect(params.get("authorityAddress")).toBeNull();
	expect(params.get("signing")).toBe("falcon-512");
	expect(params.get("keySource")).toBe("burner");
	await preview.getByRole("button", { name: /^Permissions \(/ }).click();
	const review = preview.getByRole("dialog", { name: "Requested permissions" });
	await expect(review.getByText("Signing", { exact: true })).toBeVisible();
	await expect(review).toContainText("Falcon-512");
	await expect(review).not.toContainText(address);
	expect(observed.credentials).toEqual([]);
	expect(observed.rpcMethods).toEqual([]);
	expect(account.mutations).toEqual([]);
	expect(await grantRecordCount(preview)).toBe(0);
});

test("uses canonical Devnet USDC in code and popup review without a mint picker or lookup", async ({
	page,
	context,
}) => {
	await mockGrantAccount(context);
	const mint = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
	const legacyMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
	const lookups: string[] = [];
	page.on("request", (request) => {
		if (new URL(request.url()).pathname === "/__vegakey/tokens/search") lookups.push(request.url());
	});
	await page.goto(
		`/?surface=popup&permission=token-budget&experience=sign-in-review&tokenMint=${legacyMint}&tokenProgram=token-2022`,
	);
	await page.getByRole("button", { name: "Permissions", exact: true }).click();
	await expect(page.getByRole("combobox", { name: "Token mint", exact: true })).toHaveCount(0);
	await expect(page.getByRole("combobox", { name: "Token program", exact: true })).toHaveCount(0);
	await page.getByRole("tab", { name: "SDK", exact: true }).click();
	await expect(page.getByTestId("account-code-panel")).toContainText(mint);
	await expect(page.getByTestId("account-code-panel")).not.toContainText(legacyMint);
	await expect(page.getByTestId("account-code-panel")).toContainText('program: "spl-token"');
	await waitForGrantAccount(page);
	const opened = page.waitForEvent("popup");
	await page.getByRole("button", { name: "Create grant", exact: true }).click();
	const popup = await opened;
	expect(new URL(popup.url()).searchParams.get("tokenMint")).toBeNull();
	expect(new URL(popup.url()).searchParams.get("tokenProgram")).toBeNull();
	await popup.getByRole("button", { name: /^Permissions \(/ }).click();
	const review = popup.getByRole("dialog", { name: "Requested permissions" });
	await expect(review.locator(`span[title="${mint}"]`)).toBeVisible();
	await expect(review).toContainText("100 USDC");
	await expect(review).toContainText("Token mint");
	await expect(review).toContainText("Token program");
	await expect(review).not.toContainText(/sample|decimals/i);
	await expect(review).not.toContainText(legacyMint);
	expect(lookups).toEqual([]);
});

for (const presentation of ["inline", "popup"] as const) {
	test(`requires a confirmed session to create a grant in ${presentation}`, async ({
		page,
		context,
	}) => {
		const account = await mockGrantAccount(context, false);
		let releaseSession!: () => void;
		account.holdSession(
			new Promise<void>((resolve) => {
				releaseSession = resolve;
			}),
		);
		await context.addInitScript(() => {
			Object.defineProperty(navigator, "credentials", {
				value: {
					get: () => {
						throw new Error("This check must not sign");
					},
					create: () => {
						throw new Error("This check must not enroll");
					},
				},
			});
		});
		await page.goto(`/?surface=${presentation}&permission=sol-budget`);
		await page.getByRole("button", { name: "Permissions", exact: true }).click();
		const create = page.getByRole("button", { name: "Create grant", exact: true });
		const launcher = page.locator("[data-vegakey-account-launcher]");
		await expect.poll(() => account.sessionReads).toBeGreaterThan(0);
		await expect(launcher).toBeDisabled();
		await expect(create).toBeDisabled();
		account.holdSession();
		releaseSession();
		await expect(launcher).toHaveText("Sign in");
		await expect(launcher).toBeEnabled();
		await expect(create).toBeDisabled();
		await expect(page.getByText("Sign in to create a grant.", { exact: true })).toBeVisible();
		// A confirmed cookie refresh is sufficient. No native ceremony is needed.
		account.setSignedIn(true);
		await page.evaluate(() => window.dispatchEvent(new Event("focus")));
		await waitForGrantAccount(page);
		await expect(create).toBeEnabled();
		await expect(page.getByText("Sign in to create a grant.", { exact: true })).toHaveCount(0);
		const opened = presentation === "popup" ? page.waitForEvent("popup") : null;
		await create.click();
		const preview = opened ? await opened : page;
		const surface = preview.locator("[data-vegakey-account-surface]");
		await expect(surface.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
		await surface.getByRole("button", { name: "Close account", exact: true }).click();
		if (presentation === "popup") await expect.poll(() => preview.isClosed()).toBe(true);
		expect(account.mutations).toEqual([]);
		await expect(launcher).toHaveText("Sign out");
		let releaseSignOut!: () => void;
		account.holdSignOut(
			new Promise<void>((resolve) => {
				releaseSignOut = resolve;
			}),
		);
		await launcher.click();
		await expect.poll(() => account.mutations).toEqual(["sign-out"]);
		await expect(create).toBeDisabled();
		releaseSignOut();
		await expect(launcher).toHaveText("Sign in");
		await expect(create).toBeDisabled();
		await expect(page.getByText("Sign in to create a grant.", { exact: true })).toBeVisible();
		expect(account.mutations).toEqual(["sign-out"]);
	});
}

for (const presentation of ["inline", "popup"] as const) {
	for (const email of [null, "grants@example.test"]) {
		test(`restores the signed-in account for ${presentation} grant review (email: ${email})`, async ({
			page,
			context,
		}) => {
			let cookie: { id: string; name: string; email: string | null } | null = {
				id: "grant-account",
				name: "Grant account",
				email,
			};
			const wallet = {
				accountId: cookie.id,
				passkeyId: "root",
				credentialId: "credential",
				programAddress: "program",
				walletAddress: "state",
				address: "4jUQdA6XQ65xDdgfyUyqz9bNXBfXm7nQ3XuJ5makaYkV",
				genesisHash: "genesis",
				network: "devnet",
				rpId: "127.0.0.1",
				origins: ["http://127.0.0.1"],
			};
			const mutations: string[] = [];
			let holdSession = false;
			let sessionReadsWaiting = 0;
			let releaseSession!: () => void;
			const sessionGate = new Promise<void>((resolve) => {
				releaseSession = resolve;
			});
			await context.addInitScript(() => {
				Object.defineProperty(navigator, "credentials", {
					value: {
						get: () => {
							throw new Error("Existing cookie review must not authenticate again");
						},
						create: () => {
							throw new Error("Existing cookie review must not create a credential");
						},
					},
				});
			});
			await context.route("**/api/v1/account/**", async (route) => {
				const request = route.request();
				const path = new URL(request.url()).pathname.replace("/api/v1/account/", "");
				if (request.method() === "POST") mutations.push(path);
				if (path === "session") {
					if (holdSession) {
						sessionReadsWaiting++;
						await sessionGate;
					}
					return route.fulfill({
						json: { expiresAt: cookie ? Date.UTC(2099, 0, 1) : null, user: cookie },
					});
				}
				if (path === "passkey/authentication-options") {
					expect(cookie).toBeNull();
					return route.fulfill({ json: { challenge: "test", allowCredentials: [] } });
				}
				if (path === "wallet") return route.fulfill({ json: { status: "ready", wallet } });
				if (path === "wallet/balance")
					return route.fulfill({
						json: { address: wallet.address, network: "devnet", lamports: "0" },
					});
				if (path === "wallet/connect-options")
					return route.fulfill({
						status: 503,
						json: { error: { message: "Approval service unavailable" } },
					});
				throw new Error(`Unexpected account request ${path}`);
			});
			await page.goto(`/?surface=${presentation}&permission=sol-budget`);
			await expect(page.locator("[data-vegakey-account-launcher]")).toHaveText("Sign out");
			// Open the account once so the review can inherit its confirmed wallet snapshot.
			if (presentation === "popup")
				await page.getByRole("button", { name: "Modal", exact: true }).click();
			await page.getByRole("button", { name: "Deposit", exact: true }).click();
			const accountPreview = page;
			await expect
				.poll(() =>
					page.evaluate(
						() =>
							(
								window as Window & {
									vegakeyWalletDisplay?: () => { identity: { id: string } } | null;
								}
							).vegakeyWalletDisplay?.()?.identity.id,
					),
				)
				.toBe(cookie.id);
			await accountPreview.getByRole("button", { name: "Close account", exact: true }).click();
			if (presentation === "popup")
				await page.getByRole("button", { name: "Popup", exact: true }).click();
			await page.getByRole("button", { name: "Permissions", exact: true }).click();
			holdSession = true;
			const open = async () => {
				const opened = presentation === "popup" ? page.waitForEvent("popup") : null;
				await page.getByRole("button", { name: "Create grant", exact: true }).click();
				return opened ? await opened : page;
			};
			let account = await open();
			let surface = account.locator("[data-vegakey-account-surface]");
			await expect.poll(() => sessionReadsWaiting).toBeGreaterThan(0);
			if (presentation === "popup") {
				// A fresh window must confirm its cookie session before exposing approval.
				await expect(surface.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
				await expect(account.getByRole("status")).toHaveText("Signing in…");
			} else {
				await expect(surface.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
			}
			await expect(surface.getByText("Checking your account…", { exact: true })).toHaveCount(0);
			await expect(surface.getByRole("button", { name: "Continue with passkey" })).toHaveCount(0);
			holdSession = false;
			releaseSession();
			await expect(surface.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
			await surface.getByRole("button", { name: /^Permissions \(/ }).click();
			await expect(account.getByRole("dialog", { name: "Requested permissions" })).toContainText(
				"1 SOL",
			);
			await account.keyboard.press("Escape");
			expect(mutations).toEqual([]);
			await surface.getByRole("button", { name: "Close account", exact: true }).click();
			if (presentation === "popup") await expect.poll(() => account.isClosed()).toBe(true);
			account = await open();
			surface = account.locator("[data-vegakey-account-surface]");
			await expect(surface.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
			expect(mutations).toEqual([]);
			await surface.getByRole("button", { name: "Approve", exact: true }).click();
			// A ready wallet skips connection. This deliberately incomplete binding
			// must fail validation before enrollment or a native ceremony.
			await expect(surface.getByRole("alert")).toContainText(
				"Sign in with your account wallet on this playground’s network before approving.",
			);
			expect(mutations).toEqual([]);
			// A cookie can expire while the launcher still displays its last confirmed state.
			await surface.getByRole("button", { name: "Close account", exact: true }).click();
			if (presentation === "popup") await expect.poll(() => account.isClosed()).toBe(true);
			cookie = null;
			account = await open();
			surface = account.locator("[data-vegakey-account-surface]");
			await expect(surface.getByRole("button", { name: "Continue with passkey" })).toBeVisible();
			await expect(surface.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
			expect(mutations).toEqual([]);
		});
	}
}

test("configures signing and permissions with matching code and authentication before approval", async ({
	page,
	context,
}) => {
	const account = await mockGrantAccount(context, false);
	const approvalRequests: string[] = [];
	page.on("request", (request) => {
		if (request.method() !== "POST") return;
		const body = request.postDataJSON();
		if (
			typeof body?.method === "string" &&
			(body.method.startsWith("get") || body.method === "simulateTransaction")
		)
			return;
		approvalRequests.push(request.url());
	});
	await page.addInitScript(() => {
		Object.defineProperty(navigator, "credentials", {
			value: {
				get: () => {
					throw new Error("A grant must not request a signature before authentication");
				},
				create: () => {
					throw new Error("A grant must not enroll a credential before authentication");
				},
			},
		});
	});
	await page.clock.setFixedTime(new Date("2026-12-04T18:00:00Z"));
	await page.goto("/?experience=sign-in-review&permission=sol-budget");
	await page.getByRole("button", { name: "Permissions", exact: true }).click();
	await page.getByRole("combobox", { name: "Grant signer", exact: true }).click();
	await page.getByRole("option", { name: "Burner keypair (test only)", exact: true }).click();
	await page.getByRole("combobox", { name: "Delegate algorithm", exact: true }).click();
	await page.getByRole("option", { name: /Falcon-512/ }).click();
	await expect(
		page.getByText("These unencrypted private keys are for testing only.", { exact: false }),
	).toBeVisible();
	await expect(page.getByTestId("account-code-panel")).toContainText("GrantApproval");
	await page.getByRole("tab", { name: "SDK", exact: true }).click();
	await expect(page.getByTestId("account-code-panel")).toContainText(
		"PasskeyWalletAlgorithm.Falcon512",
	);
	await expect(page.getByTestId("account-code-panel")).toContainText("wallet.createGrant(");
	await expect(page.getByTestId("account-code-panel")).toContainText('kind: "signature"');
	await page.getByRole("combobox", { name: "Expires after", exact: true }).click();
	await page.getByRole("option", { name: "15 minutes", exact: true }).click();
	await page.getByRole("button", { name: "1", exact: true }).click();
	await expect(page.getByRole("button", { name: "Create grant", exact: true })).toBeDisabled();
	await expect(page.getByText("Sign in to create a grant.", { exact: true })).toBeVisible();
	account.setSignedIn(true);
	await page.evaluate(() => window.dispatchEvent(new Event("focus")));
	await waitForGrantAccount(page);
	await page.getByRole("button", { name: "Create grant", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "Account preview", exact: true });
	await dialog.getByRole("button", { name: /^Permissions \(/ }).click();
	const permissions = page.getByRole("dialog", { name: "Requested permissions" });
	for (const removed of [
		"Token transfers",
		"Not allowed",
		"Recipients",
		"Create an on-chain grant",
		"Sign-in expires",
		"Expires after",
	])
		await expect(permissions.getByText(removed, { exact: true })).toHaveCount(0);
	await expect(permissions.getByText("1 SOL", { exact: true })).toBeVisible();
	await expect(permissions.getByText("Expires", { exact: true })).toHaveCount(1);
	const expiry = await page.evaluate(() =>
		new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
			Date.parse("2026-12-04T18:15:00Z"),
		),
	);
	await expect(permissions.getByText(expiry, { exact: true })).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(dialog.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
	await expect(
		dialog.getByRole("button", { name: "Continue with passkey", exact: true }),
	).toHaveCount(0);
	expect(approvalRequests).toEqual([]);
});

for (const appearance of ["light", "dark"]) {
	for (const width of [375, 1280]) {
		test(`keeps capped grant authority visible in ${appearance} at ${width}px`, async ({
			page,
			context,
		}) => {
			await mockGrantAccount(context);
			await page.setViewportSize({ width, height: 704 });
			await page.goto(
				`/popup?mode=sign-in-review&permission=sol-budget&signing=ml-dsa-44&keySource=burner&duration=15m&transactionLimit=10&appearance=${appearance}`,
			);
			const surface = page.locator("[data-vegakey-account-surface]");
			await surface.getByRole("button", { name: /^Permissions \(/ }).click();
			const permissions = page.getByRole("dialog", { name: "Requested permissions" });
			await expect(permissions.getByText("Root administration", { exact: true })).toHaveCount(0);
			await expect(permissions.getByText("Not allowed", { exact: true })).toHaveCount(0);
			await expect(permissions.getByText("Create an on-chain grant", { exact: true })).toHaveCount(
				0,
			);
			await expect(permissions.getByText("Sign-in expires", { exact: true })).toHaveCount(0);
			await expect(permissions.getByText("Expires", { exact: true })).toBeVisible();
			await expect(page.getByRole("dialog", { name: "Requested permissions" })).toContainText(
				"ML-DSA-44",
			);
			await expect(page.getByRole("dialog", { name: "Requested permissions" })).toContainText(
				"1 SOL",
			);
			await page.screenshot({ path: test.info().outputPath("grant-review.png") });
			await test.info().attach("grant-review", {
				path: test.info().outputPath("grant-review.png"),
				contentType: "image/png",
			});
			const approve = surface.getByRole("button", { name: "Approve", exact: true });
			await page.keyboard.press("Escape");
			await approve.scrollIntoViewIfNeeded();
			await expect(approve).toBeInViewport();
			await expect(
				surface.getByRole("button", { name: "Continue with passkey", exact: true }),
			).toHaveCount(0);
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
			).toBe(true);
		});
	}
}

for (const preset of [
	{
		permission: "sol-usdc-budget",
		label: "SOL + USDC budget",
		mint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
		amount: "tokenUnits(100, 6)",
		displayAmount: "100 USDC",
	},
	{
		permission: "wrapped-sol-budget",
		label: "Wrapped SOL budget",
		mint: "So11111111111111111111111111111111111111112",
		amount: "tokenUnits(1, 9)",
		displayAmount: "1 wrapped SOL",
	},
]) {
	test(`offers ${preset.label} through the existing permissions control`, async ({
		page,
		context,
	}) => {
		await mockGrantAccount(context);
		await page.goto(`/?permission=${preset.permission}&experience=sign-in-review`);
		await page.getByRole("button", { name: "Permissions", exact: true }).click();
		await expect(
			page.getByRole("combobox", { name: "Requested access", exact: true }),
		).toContainText(preset.label);
		await expect(page.getByRole("combobox", { name: "Token mint", exact: true })).toHaveCount(0);
		await page.getByRole("tab", { name: "SDK", exact: true }).click();
		const code = page.getByTestId("account-code-panel");
		await expect(code).toContainText(preset.mint);
		await expect(code).toContainText(preset.amount);
		await expect(code).toContainText("PasskeyWalletAlgorithm.MlDsa44");
		await expect(code).not.toContainText("maxInstructions");
		if (preset.permission === "sol-usdc-budget") await expect(code).toContainText("sol(1)");
		await waitForGrantAccount(page);
		await page.getByRole("button", { name: "Create grant", exact: true }).click();
		await page.getByRole("button", { name: /^Permissions \(/ }).click();
		const review = page.getByRole("dialog", { name: "Requested permissions" });
		await expect(review).toContainText(preset.displayAmount);
		await expect(review).not.toContainText("raw units");
	});
}

test("requires one explicit recipient for a 10 SOL grant and defaults to 365 days", async ({
	page,
	context,
}) => {
	await mockGrantAccount(context);
	const address = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
	await page.goto("/?surface=popup&permission=sol-recipient-budget&experience=sign-in-review");
	await page.getByRole("button", { name: "Permissions", exact: true }).click();
	const recipient = page.getByRole("textbox", { name: "Recipient", exact: true });
	const create = page.getByRole("button", { name: "Create grant", exact: true });
	await expect(recipient).toHaveValue("");
	const shell = recipient.locator("..");
	await expect(shell).toHaveAttribute("data-vegakey-input-shell", "");
	expect(await shell.evaluate((element) => getComputedStyle(element).height)).toBe("48px");
	expect(await shell.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe(
		"rgba(0, 0, 0, 0)",
	);
	await expect(create).toHaveAttribute("data-vegakey-button-variant", "secondary");
	const reset = page.getByRole("button", { name: "Reset passkey demo", exact: true });
	expect(await create.evaluate((element) => getComputedStyle(element).boxShadow)).toBe(
		await reset.evaluate((element) => getComputedStyle(element).boxShadow),
	);
	await expect(page.getByRole("combobox", { name: "Expires after", exact: true })).toContainText(
		"365 days",
	);
	await expect(create).toBeDisabled();
	await recipient.fill("invalid");
	await expect(recipient).toHaveAttribute("aria-invalid", "true");
	await expect(create).toBeDisabled();
	await recipient.fill(address);
	await expect(create).toBeEnabled();
	await page.getByRole("tab", { name: "SDK", exact: true }).click();
	const code = page.getByTestId("account-code-panel");
	await expect(code).toContainText("sol(10)");
	await expect(code).toContainText("expiresIn(days(365), validFrom)");
	await expect(code).toContainText(address);
	await expect(code).toContainText('kind: "owners"');
	await waitForGrantAccount(page);
	const opened = page.waitForEvent("popup");
	await create.click();
	const popup = await opened;
	expect(new URL(popup.url()).searchParams.get("recipient")).toBe(address);
	expect(new URL(popup.url()).searchParams.get("duration")).toBe("365d");
	await popup.getByRole("button", { name: /^Permissions \(/ }).click();
	const review = popup.getByRole("dialog", { name: "Requested permissions" });
	await expect(review).toContainText("10 SOL");
	await expect(review.locator(`span[title="${address}"]`)).toBeVisible();
	await expect(review).not.toContainText("Instructions");
});

test("offers unlimited SOL to the incinerator for 10 days in code and popup review", async ({
	page,
	context,
}) => {
	await mockGrantAccount(context);
	const address = "1nc1nerator11111111111111111111111111111111";
	await page.goto("/?surface=popup&experience=sign-in-review");
	await page.getByRole("button", { name: "Permissions", exact: true }).click();
	await page.getByRole("combobox", { name: "Requested access", exact: true }).press("Enter");
	// Exercise the long menu through its supported keyboard route when the panel is low in the viewport.
	const incinerator = page.getByRole("option", {
		name: "Unlimited SOL to incinerator",
		exact: true,
	});
	// Opening from the keyboard establishes item focus before keyboard navigation.
	await expect(page.getByRole("option", { name: "Identity only", exact: true })).toBeFocused();
	await page.keyboard.press("End");
	await expect(
		page.getByRole("option", { name: "Jupiter route swaps", exact: true }),
	).toBeFocused();
	await page.keyboard.press("ArrowUp");
	await expect(incinerator).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(page.getByRole("combobox", { name: "Expires after", exact: true })).toContainText(
		"10 days",
	);
	await expect(page.getByRole("button", { name: "Unlimited", exact: true })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await expect(page.getByRole("textbox", { name: "Recipient", exact: true })).toHaveCount(0);
	await page.getByRole("tab", { name: "SDK", exact: true }).click();
	const code = page.getByTestId("account-code-panel");
	await expect(code).toContainText("nativeSol: unlimited()");
	await expect(code).toContainText("expiresIn(days(10), validFrom)");
	await expect(code).toContainText("maxTransactions: 0");
	await expect(code).toContainText(address);
	await waitForGrantAccount(page);
	const opened = page.waitForEvent("popup");
	await page.getByRole("button", { name: "Create grant", exact: true }).click();
	const popup = await opened;
	expect(new URL(popup.url()).searchParams.get("duration")).toBe("10d");
	expect(new URL(popup.url()).searchParams.get("transactionLimit")).toBe("unlimited");
	await popup.getByRole("button", { name: /^Permissions \(/ }).click();
	const review = popup.getByRole("dialog", { name: "Requested permissions" });
	await expect(review).toContainText("Unlimited SOL");
	await expect(review.locator(`span[title="${address}"]`)).toBeVisible();
	await expect(review.getByText("Unlimited", { exact: true })).toBeVisible();
	await expect(review).not.toContainText("Spending limit");
});

test("offers only Jupiter route entrypoints and explains uncapped nested program authority", async ({
	page,
}) => {
	await page.goto("/?permission=jupiter-swaps&experience=sign-in-review");
	await page.getByRole("button", { name: "Permissions", exact: true }).click();
	await expect(page.getByRole("combobox", { name: "Requested access", exact: true })).toContainText(
		"Jupiter route swaps",
	);
	await expect(page.getByRole("textbox", { name: "Recipient", exact: true })).toHaveCount(0);
	await expect(
		page
			.getByRole("complementary", { name: "Account configuration" })
			.getByText(/No spending or output cap\. Routes can call other programs\./),
	).toBeVisible();
	await page.getByRole("tab", { name: "React", exact: true }).click();
	const code = page.getByTestId("account-code-panel");
	await page.getByRole("button", { name: "Show full example", exact: true }).click();
	await expect(code).toContainText("permissions.trustedPrograms");
	await expect(code).toContainText("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
	await expect(code).toContainText("e517cb977ae3ad2a");
	await expect(code).toContainText("c1209b3341d69c81");
	await expect(code).toContainText("No spending or output cap");
	await expect(code).toContainText("Routes can call other programs.");
	await expect(code).not.toContainText("VegakeyGrantField.SpendingLimit");
	await expect(code).not.toContainText("VegakeyGrantField.TokenAmounts");
});

for (const width of [1280, 375, 320]) {
	test(`keeps transaction modal state, focus and signer modes consistent at ${width}px`, async ({
		page,
		context,
	}) => {
		await mockGrantAccount(context, width === 1280);
		const height = width === 320 ? 480 : 900;
		await page.setViewportSize({ width, height });
		await page.goto(
			"/?experience=sign-in-review&permission=sol-budget&keySource=burner&signing=winternitz",
		);
		if (width === 1280) await waitForGrantAccount(page);
		const compact = width <= 720;
		if (compact) await page.getByRole("button", { name: "Open playground menu" }).click();
		const settings = page.locator("#configuration-panel");
		await settings.getByRole("button", { name: "Permissions", exact: true }).click();
		await expect(settings.getByRole("combobox", { name: "Delegate algorithm" })).toContainText(
			"Winternitz",
		);
		await expect(settings.getByRole("region", { name: "Grant execution" })).toHaveCount(0);
		await settings.getByRole("combobox", { name: "Grant signer" }).click();
		await expect(
			page.getByRole("option", { name: "Passkey-protected key", exact: true }),
		).toBeVisible();
		await page.getByRole("option", { name: "Burner keypair (test only)", exact: true }).click();
		await expect(settings.getByRole("combobox", { name: "Delegate algorithm" })).toContainText(
			"Winternitz",
		);
		await expect(
			settings.getByRole("heading", { name: "Test transaction", exact: true }),
		).toBeVisible();
		const testHeading = settings.getByRole("heading", { name: "Test transaction", exact: true });
		await expect(testHeading).toHaveCSS("font-size", "15px");
		await expect(testHeading).toHaveCSS("font-weight", "500");
		const integration = page.locator("#integration-panel");
		await expect(integration.getByRole("region", { name: "Grant execution" })).toHaveCount(0);
		const dialog = page.getByRole("dialog", { name: "Create transaction", exact: true });
		const create = settings.getByRole("button", { name: "Create transaction", exact: true });
		const menu = page.getByRole("dialog", { name: "Playground menu", exact: true });
		await expect(dialog).toBeHidden();
		await create.focus();
		await page.keyboard.press("Enter");
		await expect(dialog).toBeVisible();
		await expect
			.poll(async () => {
				const box = await dialog.boundingBox();
				return (
					!!box &&
					box.x >= 0 &&
					box.y >= 0 &&
					box.x + box.width <= width &&
					box.y + box.height <= height
				);
			})
			.toBe(true);
		const initialDialogBox = await dialog.boundingBox();
		const content = dialog.locator(":scope > header + div");
		await expect(content).toHaveCSS("scrollbar-width", "none");
		if (width === 320) {
			expect(await content.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
				true,
			);
			await content.evaluate((element) => {
				element.scrollTop = element.scrollHeight;
			});
			await expect.poll(() => content.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
			await content.evaluate((element) => {
				element.scrollTop = 0;
			});
		}
		const transactions = dialog.getByRole("region", {
			name: width === 1280 ? "Owner execution" : "Grant execution",
			exact: true,
		});
		const grantSettings = transactions.getByRole("complementary", {
			name: width === 1280 ? "Account authority" : "Grant settings",
		});
		if (width === 1280) {
			await expect(transactions.getByRole("combobox", { name: "Signing account" })).toContainText(
				"Current passkey account · Owner approval",
			);
		} else await expect(grantSettings).toContainText("Choose a signing account");
		await expect(grantSettings).not.toContainText("Falcon-512");
		const form = transactions.getByRole("combobox", { name: "Transaction", exact: true });
		const formBox = await form.boundingBox();
		const grantBox = await grantSettings.boundingBox();
		if (compact) expect(grantBox!.y).toBeGreaterThan(formBox!.y);
		else {
			expect((await dialog.boundingBox())!.width).toBeGreaterThan(900);
			expect(grantBox!.x).toBeGreaterThan(formBox!.x + formBox!.width);
			const signerPicker = transactions.getByRole("combobox", { name: "Signing account" });
			await expect(signerPicker).toBeVisible();
			const submitBox = await transactions
				.getByRole("button", { name: "Submit transaction", exact: true })
				.boundingBox();
			const bodyBox = await content.boundingBox();
			expect(submitBox!.y + submitBox!.height).toBeLessThanOrEqual(bodyBox!.y + bodyBox!.height);
			await expect(content).toHaveCSS("overflow-y", "hidden");
			await expect(transactions.locator(":scope > div").first()).toHaveCSS("overflow-y", "hidden");
			await expect(grantSettings).toHaveCSS("overflow-y", "auto");
			await expect(grantSettings).toHaveCSS("scrollbar-width", "none");
			const beforeScroll = await form.boundingBox();
			// A long result must scroll within the details column, without moving the form.
			await grantSettings.evaluate((element) => {
				const result = document.createElement("div");
				result.textContent = "Long transaction result";
				result.style.height = "1200px";
				result.style.flexShrink = "0";
				element.append(result);
			});
			await grantSettings.hover();
			await page.mouse.wheel(0, 400);
			await expect
				.poll(() => grantSettings.evaluate((element) => element.scrollTop))
				.toBeGreaterThan(0);
			expect(await form.boundingBox()).toEqual(beforeScroll);
			expect(await content.evaluate((element) => element.scrollTop)).toBe(0);
			await grantSettings.evaluate((element) => {
				element.lastElementChild?.remove();
				element.scrollTop = 0;
			});
		}

		await expect(transactions.locator("details, summary")).toHaveCount(0);
		const submit = transactions.getByRole("button", { name: "Submit transaction", exact: true });
		await expect(submit).toBeVisible();
		await expect(submit).toBeDisabled();
		await expect(
			transactions.getByRole("button", { name: "Refresh grant", exact: true }),
		).toHaveCount(0);
		await expect(
			transactions.getByRole("button", { name: "Revoke grant", exact: true }),
		).toHaveCount(0);
		const transaction = transactions.getByRole("combobox", { name: "Transaction", exact: true });
		await transaction.focus();
		await page.keyboard.press("Enter");
		await expect(
			dialog.getByRole("option", { name: "Batch of two transfers", exact: true }),
		).toBeVisible();
		await page.keyboard.press("End");
		await page.keyboard.press("Enter");
		await expect(transaction).toContainText("Batch of two transfers");
		expect(await dialog.boundingBox()).toEqual(initialDialogBox);
		await expect(transaction).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(dialog).toBeHidden();
		await expect(create).toBeFocused();
		if (compact) await expect(menu).toBeVisible();
		await create.click();
		await expect(transaction).toContainText("Batch of two transfers");
		const close = dialog.getByRole("button", { name: "Close transaction", exact: true });
		await close.focus();
		for (const key of ["Shift+Tab", "Tab"]) {
			for (let index = 0; index < 16; index++) {
				await page.keyboard.press(key);
				await expect
					.poll(() => dialog.evaluate((element) => element.contains(document.activeElement)))
					.toBe(true);
			}
		}
		await close.scrollIntoViewIfNeeded();
		await expect(close).toBeInViewport();
		await close.click();
		await expect(dialog).toBeHidden();
		await expect(create).toBeFocused();
		if (compact) {
			await expect(menu).toBeVisible();
			await menu.getByRole("tab", { name: "Integration code", exact: true }).click();
		}
		await expect(
			integration.getByRole("heading", { name: "Integration", exact: true }),
		).toBeVisible();
		await integration.getByRole("tab", { name: "SDK", exact: true }).click();
		await expect(integration.getByTestId("account-code-panel")).toContainText(
			"PasskeyWalletAlgorithm.Winternitz",
		);
		if (compact) {
			await page.getByRole("button", { name: "Close menu", exact: true }).click();
			await expect(page.getByRole("button", { name: "Open playground menu" })).toBeFocused();
		}
	});
}
