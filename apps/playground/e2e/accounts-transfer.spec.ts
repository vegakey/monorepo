import { expect, test } from "@playwright/test";
import { createHash, generateKeyPairSync, verify } from "node:crypto";

for (const presentation of ["inline", "popup"] as const) {
	for (const recovery of [false, true]) {
		test(`confirms ${recovery ? "a retained" : "a new"} native transfer and closes ${presentation}`, async ({
			page,
			context,
			baseURL,
		}, info) => {
			const origin = new URL(baseURL!);
			origin.hostname = "localhost";
			const credentialId = Buffer.from("transfer-account-root").toString("base64url");
			const challenge = Buffer.from("exact-retained-transfer-challenge").toString("base64url");
			const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
			const user = { id: "transfer-account", email: "transfer@example.test", name: "Transfer" };
			const binding = {
				accountId: user.id,
				passkeyId: "root",
				credentialId,
				programAddress: "program",
				walletAddress: "state",
				address: "4jUQdA6XQ65xDdgfyUyqz9bNXBfXm7nQ3XuJ5makaYkV",
				genesisHash: "genesis",
				network: "devnet",
				rpId: "localhost",
				origins: [origin.origin],
			};
			let submitted = recovery;
			let activityFailures = recovery ? 0 : 1;
			let failedActivityReads = 0;
			let confirmed = false;
			let releaseConfirmation = false;
			let options = 0;
			let submissions = 0;
			let reconciliations = 0;
			const operationId = "retained-operation";
			const result = () =>
				submitted
					? {
							status: confirmed ? "confirmed" : "pending",
							operationId,
							...(confirmed ? { signature: "2".repeat(88) } : {}),
						}
					: { status: "none" };
			await context.route("**/api/v1/account/**", async (route) => {
				const url = new URL(route.request().url());
				const path = url.pathname.replace("/api/v1/account/", "");
				if (path === "session")
					return route.fulfill({ json: { expiresAt: user ? Date.UTC(2099, 0, 1) : null, user } });
				if (path === "wallet") return route.fulfill({ json: { status: "ready", wallet: binding } });
				if (path === "wallet/balance")
					return route.fulfill({
						json: { address: binding.address, network: binding.network, lamports: "2000000000" },
					});
				if (path === "wallet/send-options") {
					options++;
					expect(route.request().postDataJSON()).toEqual({
						expectedAccountId: user.id,
						recipient: "1".repeat(32),
						amount: "1",
					});
					return route.fulfill({
						json: {
							operationId,
							publicKey: {
								challenge,
								rpId: "localhost",
								allowCredentials: [{ type: "public-key", id: credentialId }],
							},
						},
					});
				}
				if (path === "wallet/send" && route.request().method() === "POST") {
					submissions++;
					const body = route.request().postDataJSON();
					expect(body).toMatchObject({
						expectedAccountId: user.id,
						operationId,
						response: { id: credentialId },
					});
					const assertion = body.response.response;
					const client = Buffer.from(assertion.clientDataJSON, "base64url");
					expect(JSON.parse(client.toString())).toMatchObject({
						type: "webauthn.get",
						challenge,
						origin: origin.origin,
					});
					const auth = Buffer.from(assertion.authenticatorData, "base64url");
					expect(auth[32]! & 4).toBe(4);
					expect(
						verify(
							"sha256",
							Buffer.concat([auth, createHash("sha256").update(client).digest()]),
							publicKey,
							Buffer.from(assertion.signature, "base64url"),
						),
					).toBe(true);
					submitted = true;
					return route.fulfill({ json: result() });
				}
				if (path === "wallet/send/reconcile") {
					reconciliations++;
					expect(route.request().postDataJSON()).toEqual({
						expectedAccountId: user.id,
						operationId,
					});
					confirmed = releaseConfirmation;
					return route.fulfill({ json: result() });
				}
				if (path === "wallet/send/acknowledge") {
					expect(route.request().postDataJSON()).toEqual({
						expectedAccountId: user.id,
						operationId,
					});
					return route.fulfill({ json: { status: "acknowledged", operationId } });
				}
				if (path === "wallet/send") {
					if (activityFailures > 0) {
						activityFailures--;
						failedActivityReads++;
						return route.fulfill({
							status: 409,
							json: {
								error: {
									code: "wallet_not_ready",
									message: "Connect your wallet before continuing.",
								},
							},
						});
					}
					return route.fulfill({ json: result() });
				}
				throw new Error(`Unexpected account call: ${path}`);
			});
			const appearance = presentation === "popup" ? "dark" : "light";
			await page.goto(`${origin.origin}/?surface=${presentation}&appearance=${appearance}`);
			const opened = presentation === "popup" ? page.waitForEvent("popup") : null;
			await page
				.getByRole("complementary", { name: "Account configuration" })
				.getByRole("button", { name: "Manage account", exact: true })
				.click();
			const popup = opened ? await opened : null;
			const account = popup ?? page;
			const surface = account.locator("[data-vegakey-account-surface]");
			await expect(
				surface.getByRole("heading", { name: "Your account", exact: true }),
			).toBeVisible();
			if (!recovery) {
				await expect.poll(() => failedActivityReads).toBe(1);
				await expect(surface.getByRole("region", { name: "Account activity" })).toHaveCount(0);
				await expect(surface.getByText("Connect your wallet before continuing.")).toHaveCount(0);
				await expect(
					surface.getByRole("button", {
						name: /Refresh balance|Connection details|Check transaction/,
					}),
				).toHaveCount(0);
				const cdp = await context.newCDPSession(account);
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
				await cdp.send("WebAuthn.addCredential", {
					authenticatorId,
					credential: {
						credentialId: Buffer.from(credentialId, "base64url").toString("base64"),
						isResidentCredential: true,
						rpId: "localhost",
						privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
						userHandle: Buffer.from(user.id).toString("base64"),
						signCount: 0,
					},
				});
				await expect(surface.getByLabel("2 SOL", { exact: true })).toBeVisible();
				await surface.getByRole("button", { name: "Send", exact: true }).click();
				const recipient = surface.getByLabel("Recipient address");
				const amount = surface.getByLabel("Amount in SOL", { exact: true });
				await recipient.fill("1".repeat(32));
				await amount.fill("1");
				for (const control of [
					recipient,
					amount,
					surface.getByRole("combobox", { name: "Token" }),
				]) {
					const field = control.locator("xpath=ancestor-or-self::*[@data-vegakey-control-host][1]");
					const fill = field.locator("[data-vegakey-control-surface-body]").first();
					await surface.getByRole("heading", { name: "Send funds" }).click();
					await account.mouse.move(0, 0);
					const resting = await fill.evaluate(
						(element) => getComputedStyle(element).backgroundColor,
					);
					expect(resting).toBe(appearance === "light" ? "rgb(244, 244, 245)" : "rgb(26, 26, 26)");
					await control.hover();
					await expect(fill).toHaveCSS("background-color", resting);
					await control.focus();
					await expect(fill).toHaveCSS("background-color", resting);
					await expect(field).toHaveCSS("outline-style", "none");
				}
				await expect(surface.getByText(/Sending is temporarily unavailable/)).toHaveCount(0);
				await expect(surface.getByRole("region", { name: "Account activity" })).toHaveCount(0);
				await expect(surface.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
				await expect(recipient).toHaveValue("1".repeat(32));
				await expect(amount).toHaveValue("1");
				await surface.screenshot({ path: info.outputPath("send-fields.png") });
				await surface.getByRole("button", { name: "Send", exact: true }).click();
				await expect(surface.getByRole("button", { name: "Sending…", exact: true })).toBeDisabled();
			} else {
				await expect(surface.getByText("Confirming transfer…", { exact: true })).toBeVisible();
			}
			await expect.poll(() => reconciliations).toBeGreaterThan(0);
			await expect(surface.getByRole("alert")).toHaveCount(0);
			expect(account.isClosed()).toBe(false);
			releaseConfirmation = true;
			const feedback = surface.getByRole("button", { name: "Confirmed", exact: true });
			await expect(feedback).toBeVisible();
			await expect(feedback).toBeDisabled();
			expect(submissions).toBe(recovery ? 0 : 1);
			expect(options).toBe(recovery ? 0 : 1);
			if (popup) await expect.poll(() => popup.isClosed()).toBe(true);
			else await expect(page.getByRole("dialog", { name: "Account preview" })).toHaveCount(0);
		});
	}
}

for (const network of ["devnet", "localnet"] as const) {
	test(`executes the ready incinerator payment on ${network} after approval and confirmation`, async ({
		page,
		context,
		baseURL,
	}, info) => {
		const origin = new URL(baseURL!);
		origin.hostname = "localhost";
		const user = { id: "payment-account", email: "payer@example.test", name: "Payer" };
		const credentialId = Buffer.from("payment-account-root").toString("base64url");
		const challenge = Buffer.from("incinerator-payment-approval").toString("base64url");
		const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
		const address = "4jUQdA6XQ65xDdgfyUyqz9bNXBfXm7nQ3XuJ5makaYkV";
		const binding = {
			accountId: user.id,
			passkeyId: "root",
			credentialId,
			programAddress: "program",
			walletAddress: "state",
			address,
			genesisHash:
				network === "devnet" ? "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" : "local-ledger",
			network,
			rpId: "localhost",
			origins: [origin.origin],
		};
		let submissions = 0;
		let approvals = 0;
		let retainedReads = 0;
		const reconciliationTimes: number[] = [];
		let releaseConfirmation = false;
		let submitted = false;
		const operationId = "payment-operation";
		const result = () =>
			submitted
				? {
						status: releaseConfirmation ? "confirmed" : "pending",
						operationId,
						...(releaseConfirmation ? { signature: "2".repeat(88) } : {}),
					}
				: { status: "none" };
		const externalRequests: string[] = [];
		await context.route("**/*", async (route) => {
			if (new URL(route.request().url()).origin === origin.origin) return route.continue();
			externalRequests.push(route.request().url());
			return route.abort("blockedbyclient");
		});
		await context.route("**/api/v1/account/**", async (route) => {
			const request = route.request();
			const url = new URL(request.url());
			const path = url.pathname.replace("/api/v1/account/", "");
			if (path === "session")
				return route.fulfill({ json: { expiresAt: Date.UTC(2099, 0, 1), user } });
			if (path.startsWith("wallet")) expect(url.searchParams.get("network")).toBe(network);
			if (path === "wallet") return route.fulfill({ json: { status: "ready", wallet: binding } });
			if (path === "wallet/balance")
				return route.fulfill({ json: { address, network, lamports: "2000000000" } });
			if (path === "wallet/send-options") {
				approvals++;
				expect(request.postDataJSON()).toEqual({
					expectedAccountId: user.id,
					recipient: "1nc1nerator11111111111111111111111111111111",
					amount: "0.12",
				});
				return route.fulfill({
					json: {
						operationId,
						publicKey: {
							challenge,
							rpId: "localhost",
							allowCredentials: [{ type: "public-key", id: credentialId }],
						},
					},
				});
			}
			if (path === "wallet/send" && request.method() === "POST") {
				submissions++;
				expect(request.postDataJSON()).toMatchObject({
					expectedAccountId: user.id,
					operationId,
					response: { id: credentialId },
				});
				submitted = true;
				if (network === "devnet")
					return route.fulfill({
						status: 503,
						json: { error: { code: "wallet_rpc_unavailable", message: "RPC unavailable" } },
					});
				return route.fulfill({ json: result() });
			}
			if (path === "wallet/send") {
				expect(request.method()).toBe("GET");
				expect(url.searchParams.get("expectedAccountId")).toBe(user.id);
				if (submitted) {
					expect(url.searchParams.get("operationId")).toBe(operationId);
					retainedReads++;
				}
				return route.fulfill({ json: result() });
			}
			if (path === "wallet/send/reconcile") {
				expect(request.method()).toBe("POST");
				expect(request.postDataJSON()).toEqual({ expectedAccountId: user.id, operationId });
				expect(retainedReads).toBeGreaterThan(0);
				reconciliationTimes.push(Date.now());
				if (network === "devnet" && reconciliationTimes.length === 1)
					return route.fulfill({
						status: 503,
						json: { error: { code: "wallet_rpc_unavailable", message: "RPC unavailable" } },
					});
				return route.fulfill({ json: result() });
			}
			throw new Error(`Unexpected payment request: ${path}`);
		});
		await page.goto(
			`${origin.origin}/popup?mode=payment-ready&network=${network}&appearance=light`,
		);
		await page.emulateMedia({ reducedMotion: network === "localnet" ? "reduce" : "no-preference" });
		if (network === "localnet") await page.setViewportSize({ width: 360, height: 800 });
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
		await cdp.send("WebAuthn.addCredential", {
			authenticatorId,
			credential: {
				credentialId: Buffer.from(credentialId, "base64url").toString("base64"),
				isResidentCredential: true,
				rpId: "localhost",
				privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
				userHandle: Buffer.from(user.id).toString("base64"),
				signCount: 0,
			},
		});
		// Hold the credential API before the virtual authenticator returns its assertion.
		// This exercises the UI while the native prompt is still awaiting user approval.
		await page.evaluate(() => {
			const get = navigator.credentials.get.bind(navigator.credentials);
			Object.defineProperty(navigator.credentials, "get", {
				configurable: true,
				value: (options: CredentialRequestOptions) =>
					new Promise<Credential | null>((resolve, reject) => {
						const state = window as Window & { paymentNativePrompts?: number };
						state.paymentNativePrompts = (state.paymentNativePrompts ?? 0) + 1;
						Object.assign(window, {
							paymentNativePrompt: {
								approve: () => get(options).then(resolve, reject),
								cancel: () =>
									reject(new DOMException("Passkey approval cancelled", "NotAllowedError")),
							},
						});
					}),
			});
		});
		const surface = page.locator("[data-vegakey-account-surface]");
		const pay = surface.getByRole("button", { name: "Pay 0.12 SOL" });
		await expect(pay).toBeEnabled();
		await expect(surface.getByText(address, { exact: true })).toBeVisible();
		await expect(surface.getByText("alex@example.com")).toHaveCount(0);
		expect(submissions).toBe(0);
		await page.evaluate(() =>
			Object.defineProperty(navigator, "clipboard", {
				configurable: true,
				value: {
					writeText: async (value: string) => {
						Object.assign(window, { copiedRecipient: value });
					},
				},
			}),
		);
		const copy = surface.getByRole("button", { name: "Copy full recipient" });
		const copyBox = await copy.boundingBox();
		expect(copyBox?.width).toBe(40);
		expect(copyBox?.height).toBe(40);
		await expect(copy.locator("[data-vegakey-icon]")).toHaveAttribute("width", "16");
		const beforeCopy = await pay.boundingBox();
		await copy.click();
		await expect(copy).toHaveAttribute("title", /copied/i);
		expect(await pay.boundingBox()).toEqual(beforeCopy);
		expect(
			await page.evaluate(() => (window as Window & { copiedRecipient?: string }).copiedRecipient),
		).toBe("1nc1nerator11111111111111111111111111111111");
		await surface.screenshot({ path: info.outputPath("payment-copied.png") });
		await pay.click();
		const completion = surface.locator('[data-vegakey-account-completion="loading"]');
		const spinning = surface.locator("[data-vegakey-world-mark][data-vegakey-spinning]");
		const approving = surface.getByRole("button", { name: "Approve with passkey…", exact: true });
		await expect(approving).toBeDisabled();
		await expect.poll(() => approvals).toBe(1);
		await page.waitForFunction(() => "paymentNativePrompt" in window);
		await expect(completion).toHaveCount(0);
		await expect(spinning).toHaveCount(0);
		await expect(surface.getByText("Success", { exact: true })).toHaveCount(0);
		expect(submissions).toBe(0);
		await surface.screenshot({ path: info.outputPath("payment-awaiting-passkey.png") });
		await page.evaluate(() => {
			const state = window as Window & { paymentNativePrompt?: { cancel(): void } };
			state.paymentNativePrompt!.cancel();
			delete state.paymentNativePrompt;
		});
		await expect(pay).toBeEnabled();
		await expect(surface.getByRole("alert")).toHaveText(
			"Wallet approval was cancelled. Try again when you are ready.",
		);
		await expect(completion).toHaveCount(0);
		await expect(spinning).toHaveCount(0);
		await expect(surface.getByText("Success", { exact: true })).toHaveCount(0);
		expect(submissions).toBe(0);
		await pay.click();
		await expect(approving).toBeDisabled();
		await expect.poll(() => approvals).toBe(2);
		await page.waitForFunction(() => "paymentNativePrompt" in window);
		await expect(completion).toHaveCount(0);
		await expect(spinning).toHaveCount(0);
		expect(submissions).toBe(0);
		await page.evaluate(() => {
			const state = window as Window & { paymentNativePrompt?: { approve(): void } };
			const surface = document.querySelector("[data-vegakey-account-surface]")!;
			let sawLoading = false;
			Object.assign(window, { paymentLoadingInterruptions: 0 });
			new MutationObserver(() => {
				const loading = surface.querySelector('[data-vegakey-account-completion="loading"]');
				const success = surface.querySelector('[data-vegakey-account-completion="success"]');
				if (loading) sawLoading = true;
				if (sawLoading && !success && (!loading || surface.querySelector('[role="alert"]'))) {
					const observed = window as unknown as Window & { paymentLoadingInterruptions: number };
					observed.paymentLoadingInterruptions++;
				}
			}).observe(surface, { subtree: true, childList: true, attributes: true });
			state.paymentNativePrompt!.approve();
			delete state.paymentNativePrompt;
		});
		await expect.poll(() => submissions).toBe(1);
		await expect(completion).toBeVisible();
		await expect(surface.getByRole("status")).toHaveText("Sending payment…");
		const flower = completion.locator("[data-vegakey-world-mark][data-vegakey-spinning]");
		await expect(flower).toBeVisible();
		const petals = flower.locator("[data-vegakey-flower-petals]");
		if (network === "localnet") await expect(petals).toHaveCSS("animation-name", "none");
		else {
			await expect(petals).not.toHaveCSS("animation-name", "none");
			await expect(petals).toHaveCSS("animation-iteration-count", "infinite");
		}
		await expect(surface.getByRole("button", { name: "Paying…" })).toHaveCount(0);
		await expect(surface.getByText("Success", { exact: true })).toHaveCount(0);
		const surfaceBox = (await surface.boundingBox())!;
		const flowerBox = (await flower.boundingBox())!;
		expect(
			Math.abs(flowerBox.x + flowerBox.width / 2 - surfaceBox.x - surfaceBox.width / 2),
		).toBeLessThan(2);
		expect(
			Math.abs(flowerBox.y + flowerBox.height / 2 - surfaceBox.y - surfaceBox.height / 2),
		).toBeLessThan(2);
		await surface.screenshot({ path: info.outputPath("payment-pending.png") });
		await expect(surface.getByText(/Payment preview complete/)).toHaveCount(0);
		if (network === "devnet") {
			await expect.poll(() => reconciliationTimes.length, { timeout: 10_000 }).toBeGreaterThan(1);
			expect(reconciliationTimes[1]! - reconciliationTimes[0]!).toBeGreaterThanOrEqual(750);
			await expect(completion).toBeVisible();
			await expect(flower).toBeVisible();
			await expect(surface.getByRole("status")).toHaveText("Sending payment…");
			await expect(surface.getByRole("alert")).toHaveCount(0);
			await expect(surface.getByText("Success", { exact: true })).toHaveCount(0);
			expect(submissions).toBe(1);
			expect(approvals).toBe(2);
			await surface.screenshot({ path: info.outputPath("payment-recovered-pending.png") });
		}
		releaseConfirmation = true;
		await expect(surface.locator('[data-vegakey-account-completion="success"]')).toBeVisible();
		await expect(surface.getByText("Success", { exact: true })).toBeVisible();
		await expect(surface.locator("[data-vegakey-world-mark][data-vegakey-spinning]")).toHaveCount(
			0,
		);
		expect(submissions).toBe(1);
		expect(approvals).toBe(2);
		expect(
			await page.evaluate(() => {
				const state = window as unknown as Window & {
					paymentNativePrompts: number;
					paymentLoadingInterruptions: number;
				};
				return {
					prompts: state.paymentNativePrompts,
					loadingInterruptions: state.paymentLoadingInterruptions,
					promptPending: "paymentNativePrompt" in window,
				};
			}),
		).toEqual({ prompts: 2, loadingInterruptions: 0, promptPending: false });
		expect(externalRequests).toEqual([]);
		await info.attach("payment-recovery-evidence", {
			contentType: "application/json",
			body: JSON.stringify({
				network,
				submissions,
				approvals,
				retainedReads,
				reconciliationTimes,
				reconciliationGapMs:
					reconciliationTimes.length > 1 ? reconciliationTimes[1]! - reconciliationTimes[0]! : null,
				externalRequests,
			}),
		});
		await surface.screenshot({ path: info.outputPath("payment-confirmed.png") });
	});
}
