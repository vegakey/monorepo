import { expect, test, type Locator } from "@playwright/test";

// Visibility alone does not catch controls clipped by the account content scroller.
async function expectWithinContentViewport(control: Locator) {
	await expect(control).toBeVisible();
	await expect
		.poll(() =>
			control.evaluate((element) => {
				const content = element.closest("[data-vegakey-account-content]");
				if (!(content instanceof HTMLElement)) return false;
				const bounds = element.getBoundingClientRect();
				const clip = content.getBoundingClientRect();
				return (
					bounds.top >= Math.max(0, clip.top + content.clientTop) - 1 &&
					bounds.bottom <=
						Math.min(innerHeight, clip.top + content.clientTop + content.clientHeight) + 1 &&
					bounds.left >= Math.max(0, clip.left) - 1 &&
					bounds.right <= Math.min(innerWidth, clip.right) + 1
				);
			}),
		)
		.toBe(true);
}

// Keep the real launcher, cookie adapter and account surface. Only HTTP and native
// WebAuthn are controlled. Existing identity authentication needs no wallet access;
// first email enrollment must finish its new wallet before publishing completion.
for (const presentation of ["inline", "popup"] as const) {
	const outcomes = [
		"existing-passkey",
		"dismiss",
		"late-completion",
		"cancel-retry",
		"cancel-fallback",
		"fresh-unsupported",
		"cookie-reload",
		"cookie-session",
		"email-password",
		"new-email",
		"existing-email-ready",
		"existing-email-orphan",
		"permission-selected",
	] as const;
	for (const outcome of presentation === "inline"
		? ([...outcomes, "compact-email", "compact-passkey", "success-resize"] as const)
		: outcomes) {
		test(`${presentation} identity sign-in: ${outcome}`, async ({ page, context }, testInfo) => {
			const compact = outcome.startsWith("compact-");
			const emailCode =
				outcome === "new-email" ||
				outcome === "existing-email-ready" ||
				outcome === "existing-email-orphan";
			const emailEnabled = outcome === "compact-email" || outcome === "email-password" || emailCode;
			const immediate = outcome !== "fresh-unsupported";
			const cancelSignIn = outcome === "cancel-retry" || outcome === "cancel-fallback";
			if (compact) await page.setViewportSize({ width: 390, height: 568 });
			let registered = outcome === "cookie-session";
			let releaseVerification!: () => void;
			const verification = new Promise<void>((resolve) => {
				releaseVerification = resolve;
			});
			let verificationStarted = false;
			let nativeCreations = 0;
			let registrationOptionsRequested = false;
			let releaseRegistrationOptions!: () => void;
			const registrationOptions = new Promise<void>((resolve) => {
				releaseRegistrationOptions = resolve;
			});
			let enrolled = outcome === "existing-email-ready" || outcome === "existing-email-orphan";
			let walletConnected = outcome === "existing-email-ready";
			let walletConnectionStarted = false;
			let releaseWalletConnection!: () => void;
			const walletConnection = new Promise<void>((resolve) => {
				releaseWalletConnection = resolve;
			});
			const nativeRequests: { uiMode?: string; publicKey: unknown }[] = [];
			const requests: string[] = [];
			const walletRequests: string[] = [];
			const unexpectedRequests: string[] = [];
			const user = {
				id: "lifecycle-account",
				email: outcome === "email-password" || emailCode ? "person@example.test" : null,
				name: "Your account",
			};
			const wallet = {
				accountId: user.id,
				passkeyId: "enrolled-root",
				credentialId: "saved-credential",
				programAddress: "program",
				walletAddress: "state",
				address: "vault",
				genesisHash: "genesis",
				network: "localnet",
				rpId: "127.0.0.1",
				origins: [String(testInfo.project.use.baseURL)],
			};
			await context.exposeFunction("recordCredential", (kind: string, options?: unknown) => {
				if (kind === "create") nativeCreations += 1;
				else nativeRequests.push(options as (typeof nativeRequests)[number]);
			});
			await context.addInitScript(
				({ immediate: supportsImmediate, cancelSignIn: shouldCancelSignIn }) => {
					const recordCredential = (
						window as unknown as {
							recordCredential: (kind: string, options?: unknown) => Promise<void>;
						}
					).recordCredential;
					let gets = 0;
					class TestCredential {
						static async getClientCapabilities() {
							return { immediateGet: supportsImmediate };
						}
						static parseCreationOptionsFromJSON(value: unknown) {
							return value;
						}
						static parseRequestOptionsFromJSON(value: unknown) {
							return value;
						}
						toJSON() {
							return {
								id: "saved-credential",
								rawId: "saved-credential",
								type: "public-key",
								response: {
									attestationObject: "test",
									authenticatorData: "test",
									clientDataJSON: "test",
									signature: "test",
								},
								clientExtensionResults: {},
							};
						}
					}
					Object.defineProperty(window, "PublicKeyCredential", {
						configurable: true,
						value: TestCredential,
					});
					Object.defineProperty(navigator, "credentials", {
						configurable: true,
						value: {
							create: async () => {
								await recordCredential("create");
								return new TestCredential();
							},
							get: async (options: unknown) => {
								await recordCredential("get", options);
								if (shouldCancelSignIn && ++gets <= 2)
									throw new DOMException("Cancelled", "NotAllowedError");
								return new TestCredential();
							},
						},
					});
				},
				{ immediate, cancelSignIn },
			);
			await context.route("**/src/localnet-config.ts*", (route) =>
				route.fulfill({
					contentType: "text/javascript",
					body: 'export const playgroundNetwork="localnet", playgroundNetworkLabel="Solana Localnet", playgroundLocalnetEnabled=true, playgroundTestWalletEnabled=true, playgroundRpcUrl="/unused-rpc";',
				}),
			);
			// Legacy browser-wallet warming may start at page mount. Making its RPC
			// unavailable proves identity authentication does not wait for it.
			await context.route("**/unused-rpc", (route) => route.abort());
			await context.route("**/__vegakey/localnet/**", (route) => route.abort());
			await context.route("**/api/v1/account/**", async (route) => {
				const path = new URL(route.request().url()).pathname.replace("/api/v1/account/", "");
				requests.push(path);
				const json = (value: unknown) => route.fulfill({ json: value });
				if (path.startsWith("wallet")) {
					walletRequests.push(path);
					if (outcome === "email-password" && path === "wallet")
						return json({ status: "ready", wallet });
					if (emailCode) {
						if (path === "wallet")
							return json(walletConnected ? { status: "ready", wallet } : { status: "unbound" });
						if (path === "wallet/connect-options") {
							expect(enrolled).toBe(true);
							expect(route.request().postDataJSON()).toEqual({
								expectedAccountId: user.id,
								passkeyId: wallet.passkeyId,
							});
							return json({
								operationId: "first-wallet-approval",
								publicKey: {
									challenge: "first-wallet-approval",
									rpId: wallet.rpId,
									allowCredentials: [{ id: wallet.credentialId, type: "public-key" }],
								},
							});
						}
						if (path === "wallet/connect") {
							expect(route.request().postDataJSON()).toMatchObject({
								expectedAccountId: user.id,
								operationId: "first-wallet-approval",
								response: { id: wallet.credentialId },
							});
							walletConnectionStarted = true;
							await walletConnection;
							walletConnected = true;
							return json({ status: "ready", wallet });
						}
					}
					return route.fulfill({ status: 503, json: { error: { message: "Wallet unavailable" } } });
				}
				if (path === "session") {
					const cookie = await route
						.request()
						.headerValue("cookie")
						.catch(() => null);
					return json({
						expiresAt:
							registered && cookie?.includes(`lifecycle-account-session=${user.id}`)
								? Date.UTC(2099, 0, 1)
								: null,
						user:
							registered && cookie?.includes(`lifecycle-account-session=${user.id}`) ? user : null,
					});
				}
				if (path === "passkey/authentication-options")
					return json({
						challenge: "test",
						rpId: "127.0.0.1",
						allowCredentials: [],
						userVerification: "required",
					});
				if (path === "passkey/signup-options")
					return json({
						expiresAt: Date.UTC(2099, 0, 1),
						challenge: "test",
						user: { id: btoa(user.id) },
					});
				if (path === "passkeys")
					return json(
						enrolled
							? [{ id: wallet.passkeyId, credentialId: wallet.credentialId, algorithm: "es256" }]
							: [],
					);
				if (path === "passkey/registration-options") {
					registrationOptionsRequested = true;
					if (outcome === "new-email") await registrationOptions;
					return json({
						expiresAt: Date.UTC(2099, 0, 1),
						challenge: "registration",
						user: { id: btoa(user.id) },
					});
				}
				if (path === "passkey/registration-verify") {
					enrolled = true;
					return json({ verified: true });
				}
				if (
					path === "passkey/authentication-verify" ||
					path === "passkey/signup-verify" ||
					path === "password" ||
					path === "verify"
				) {
					if (outcome === "late-completion") {
						verificationStarted = true;
						await verification;
					}
					registered = true;
					return route
						.fulfill({
							headers: {
								"set-cookie": `lifecycle-account-session=${user.id}; Path=/; HttpOnly; SameSite=Lax`,
							},
							json:
								path === "password" || path === "verify" ? { status: true } : { verified: true },
						})
						.catch((error: unknown) => {
							if (outcome !== "late-completion") throw error;
						});
				}
				if (path === "start") {
					expect(route.request().postDataJSON()).toMatchObject({
						email: user.email,
						method: "email-code",
					});
					return json({ next: emailCode ? "verification" : "password" });
				}
				if (path === "sign-out") {
					expect(await route.request().headerValue("cookie")).toContain(
						`lifecycle-account-session=${user.id}`,
					);
					registered = false;
					return json({ status: true });
				}
				unexpectedRequests.push(path);
				return route.fulfill({
					status: 500,
					json: { error: { message: `Unexpected request: ${path}` } },
				});
			});
			if (registered)
				await context.addCookies([
					{
						name: "lifecycle-account-session",
						value: user.id,
						url: String(testInfo.project.use.baseURL),
					},
				]);
			await page.goto(
				`/?surface=${presentation}&emailEnabled=${emailEnabled}${outcome === "permission-selected" ? "&permission=sol-budget" : ""}`,
			);
			const launcher = page.locator("[data-vegakey-account-launcher]");
			if (outcome === "cookie-session") {
				await expect(launcher).toHaveText("Sign out");
				expect(requests).toContain("session");
				expect(nativeRequests).toHaveLength(0);
				expect(nativeCreations).toBe(0);
			} else {
				await expect(launcher).toHaveText("Sign in");
				await expect(launcher).toBeEnabled();
				const opened = presentation === "popup" ? page.waitForEvent("popup") : null;
				await launcher.click();
				const accountPage = opened ? await opened : page;
				const surface = accountPage.locator("[data-vegakey-account-surface]");
				await expect(
					surface.getByRole("heading", { name: /^Sign in(?: to Vegakey Playground)?$/ }),
				).toBeVisible();
				await expect(surface.getByLabel("Requested access")).toHaveCount(1);
				await expect(surface.getByRole("heading", { name: "Authorize this app" })).toHaveCount(0);
				await expect(surface.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
				const passkey = surface.getByRole("button", { name: "Continue with passkey", exact: true });
				const create = surface.getByRole("button", { name: "Create a new account", exact: true });
				await expect(create).toHaveCount(0);
				expect(nativeRequests).toHaveLength(0);
				expect(nativeCreations).toBe(0);
				expect(requests).not.toContain("passkey/signup-options");
				if (compact) {
					const methods = [passkey];
					if (emailEnabled)
						methods.unshift(
							surface.getByRole("button", { name: "Continue with email", exact: true }),
						);
					for (const method of methods) {
						await method.scrollIntoViewIfNeeded();
						await expectWithinContentViewport(method);
						const bounds = await method.boundingBox();
						expect(bounds?.height).toBeGreaterThanOrEqual(40);
					}
				}
				if (outcome === "dismiss") {
					await surface.getByRole("button", { name: "Close account", exact: true }).click();
					if (presentation === "popup") await expect.poll(() => accountPage.isClosed()).toBe(true);
					else await expect(surface).toHaveCount(0);
					await expect(launcher).toHaveText("Sign in");
					expect(nativeRequests).toHaveLength(0);
					expect(requests).not.toContain("passkey/authentication-verify");
					expect(walletRequests).toEqual([]);
					expect(unexpectedRequests).toEqual([]);
					return;
				}
				if (emailCode) {
					await surface.getByRole("textbox", { name: "Email address" }).fill(user.email!);
					await surface.getByRole("button", { name: "Continue with email", exact: true }).click();
					await surface.getByLabel("Digit 1", { exact: true }).focus();
					await accountPage.keyboard.type("123456");
					const focusMainWhileUnbound = async () => {
						// In the popup the main page has an independent adapter. Its cookie
						// refresh must observe the unbound wallet without broadcasting sign-in.
						const restoredWallet =
							presentation === "popup"
								? page.waitForResponse(
										(response) =>
											new URL(response.url()).pathname === "/api/v1/account/wallet" &&
											response.request().frame().page() === page,
									)
								: null;
						await page.evaluate(() => window.dispatchEvent(new Event("focus")));
						if (restoredWallet)
							expect(await (await restoredWallet).json()).toEqual({ status: "unbound" });
						await expect(launcher).toHaveText(
							presentation === "popup" ? "Press to find window" : "Sign in",
						);
						await expect(surface).toBeVisible();
					};
					if (outcome === "new-email") {
						await expect.poll(() => registrationOptionsRequested).toBe(true);
						expect(nativeCreations).toBe(0);
						await focusMainWhileUnbound();
						expect(nativeCreations).toBe(0);
						releaseRegistrationOptions();
					}
					if (outcome !== "existing-email-ready") {
						await expect.poll(() => walletConnectionStarted).toBe(true);
						expect(nativeCreations).toBe(outcome === "new-email" ? 1 : 0);
						expect(nativeRequests).toHaveLength(1);
						await expect(surface).toBeVisible();
						await expect(launcher).not.toHaveText("Sign out");
						expect(walletConnected).toBe(false);
						await focusMainWhileUnbound();
						releaseWalletConnection();
					}
				} else if (outcome === "email-password") {
					await surface.getByRole("textbox", { name: "Email address" }).fill(user.email!);
					await surface.getByRole("button", { name: "Continue with email", exact: true }).click();
					await surface.getByLabel("Password", { exact: true }).fill("correct-password");
					await surface.getByRole("button", { name: "Sign in", exact: true }).click();
				} else {
					if (cancelSignIn) {
						await passkey.click();
						await expect.poll(() => nativeRequests.length).toBe(2);
						await expect(passkey).toBeEnabled();
						await expect(create).toHaveCount(0);
						expect(nativeRequests[0]).toHaveProperty("uiMode", "immediate");
						expect(nativeRequests[1]).not.toHaveProperty("uiMode");
						expect(requests).not.toContain("passkey/authentication-verify");
						expect(requests).not.toContain("passkey/signup-options");
						expect(nativeCreations).toBe(0);
						await expect(launcher).not.toHaveText("Sign out");
					}
					await passkey.click();
				}
				if (outcome === "late-completion") {
					await expect.poll(() => verificationStarted).toBe(true);
					await surface.getByRole("button", { name: "Close account", exact: true }).click();
					if (presentation === "popup") await expect.poll(() => accountPage.isClosed()).toBe(true);
					else await expect(surface).toHaveCount(0);
					releaseVerification();
					await expect.poll(() => registered).toBe(true);
					await expect(launcher).toHaveText("Sign in");
				} else {
					if (
						outcome === "existing-passkey" ||
						outcome === "existing-email-ready" ||
						outcome === "email-password" ||
						outcome === "success-resize"
					) {
						await expect(surface).toHaveAttribute("data-vegakey-completion-phase", "success");
						if (
							outcome === "success-resize" ||
							(outcome === "existing-email-ready" && presentation === "inline")
						) {
							// Changing presentation must not retire a verified sign-in's completion.
							await page.setViewportSize({ width: 390, height: 667 });
							await expect(surface).toHaveAttribute("data-vegakey-completion-phase", "success");
						}
						await expect(surface.getByRole("status")).toHaveText("Success");
						await expect(
							surface.locator('[data-vegakey-account-completion-mark="success"]'),
						).toBeVisible();
					}
					await expect(launcher).toHaveText("Sign out");
					if (presentation === "popup") await expect.poll(() => accountPage.isClosed()).toBe(true);
					else await expect(surface).toHaveCount(0);
				}
				expect(nativeCreations).toBe(outcome === "new-email" ? 1 : 0);
				expect(nativeRequests).toHaveLength(
					outcome === "email-password" || outcome === "existing-email-ready"
						? 0
						: cancelSignIn
							? 3
							: 1,
				);
				expect(requests.filter((path) => path === "passkey/authentication-verify")).toHaveLength(
					emailCode || outcome === "email-password" ? 0 : 1,
				);
				expect(requests).not.toContain("passkey/signup-options");

				for (const request of nativeRequests) {
					expect(request.publicKey).toMatchObject({
						allowCredentials: emailCode ? [{ id: wallet.credentialId, type: "public-key" }] : [],
					});
					expect(request.publicKey).not.toHaveProperty("hints");
				}
				if (outcome === "cookie-reload") {
					const ceremonies = nativeRequests.length;
					await page.reload();
					await expect(launcher).toHaveText("Sign out");
					expect(nativeRequests).toHaveLength(ceremonies);
				}
				if (outcome === "existing-passkey") {
					// Cookie sign-out works while the separate Localnet backend is unavailable.
					await launcher.click();
					await expect(launcher).toHaveText("Sign in");
					await expect(launcher).toBeEnabled();
					expect(requests.filter((path) => path === "sign-out")).toHaveLength(1);
					expect(registered).toBe(false);
					expect(nativeRequests).toHaveLength(1);
				}
			}
			if (emailCode) {
				expect(walletConnected).toBe(true);
				expect(walletRequests).toContain("wallet");
				const connections = walletRequests.filter((path) => path === "wallet/connect");
				const options = walletRequests.filter((path) => path === "wallet/connect-options");
				expect(connections).toHaveLength(outcome === "existing-email-ready" ? 0 : 1);
				expect(options).toHaveLength(outcome === "existing-email-ready" ? 0 : 1);
				expect(requests.filter((path) => path === "passkey/registration-verify")).toHaveLength(
					outcome === "new-email" ? 1 : 0,
				);
			} else if (outcome === "permission-selected") {
				// Selecting a policy does not open grant review during plain identity sign-in.
				expect(walletRequests).toEqual([]);
				expect(requests.filter((path) => path.includes("grant"))).toEqual([]);
				expect(nativeCreations).toBe(0);
				expect(nativeRequests).toHaveLength(1);
			} else if (outcome === "email-password") {
				expect(walletRequests).toContain("wallet");
				expect(walletRequests.every((path) => path === "wallet")).toBe(true);
			} else {
				expect(walletRequests, "Existing identity sign-in must not access a wallet").toEqual([]);
			}
			expect(unexpectedRequests).toEqual([]);
		});
	}
}
