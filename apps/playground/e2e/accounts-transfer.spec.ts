import { expect, test } from "@playwright/test";
import { createHash, generateKeyPairSync, verify } from "node:crypto";

for (const presentation of ["inline", "popup"] as const) {
	for (const recovery of [false, true]) {
		test(`confirms ${recovery ? "a retained" : "a new"} native transfer and closes ${presentation}`, async ({
			page,
			context,
			baseURL,
		}) => {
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
				if (path === "wallet/send") return route.fulfill({ json: result() });
				throw new Error(`Unexpected account call: ${path}`);
			});
			await page.goto(`${origin.origin}/?surface=${presentation}`);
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
				await surface.getByLabel("Recipient address").fill("1".repeat(32));
				await surface.getByLabel("Amount in SOL", { exact: true }).fill("1");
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
