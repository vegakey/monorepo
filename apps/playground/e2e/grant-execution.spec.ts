import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { createHash, createPrivateKey, createPublicKey, verify } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Connection, Keypair, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";
import { createPasskeyWalletClient } from "../../../packages/sdk/src/passkey-wallet-client";
import { readAccountWalletPermissions } from "../../../packages/server-runtime/src/api/auth/account-wallet-permissions";
import type { AccountWalletChainState } from "../../../packages/server-runtime/src/api/auth/account-wallet-chain";

const rpcUrl = "http://127.0.0.1:8899";

test.afterEach(async ({ page }, info) => {
	if (info.status !== info.expectedStatus)
		await info.attach("execution-page", {
			body: await page.locator("body").innerText(),
			contentType: "text/plain",
		});
});

type AssertionJSON = {
	id: string;
	type: string;
	response: { clientDataJSON: string; authenticatorData: string; signature: string };
};

/** Identity HTTP routes are fixtures. Every wallet proof, simulation and write is real. */
async function freshAccount(page: Page, context: BrowserContext, baseURL: string) {
	const connection = new Connection(rpcUrl, "confirmed");
	const genesisHash = await connection.getGenesisHash();
	const payer = await Keypair.generate();
	const wallet = await Keypair.generate();
	const recipient = await Keypair.generate();
	async function fund(address: PublicKey, lamports: number) {
		const signature = await connection.requestAirdrop(address, lamports);
		await expect
			.poll(async () => {
				const status = (await connection.getSignatureStatuses([signature])).value[0];
				expect(status?.err ?? null).toBeNull();
				return status?.confirmationStatus;
			})
			.toMatch(/confirmed|finalized/);
	}
	await fund(payer.publicKey, 10_000_000_000);
	await fund(recipient.publicKey, 1_000_000);
	const origin = new URL(baseURL).origin;
	const programKey = JSON.parse(
		await readFile(
			new URL(
				"../../../programs/vega/target/deploy/vegakey_passkey_wallet-keypair.json",
				import.meta.url,
			),
			"utf8",
		),
	) as number[];
	const programAddress = new PublicKey(Uint8Array.from(programKey.slice(32))).toBase58();
	const executable = await connection.getAccountInfo(new PublicKey(programAddress));
	expect(executable?.executable).toBe(true);
	const programData = await connection.getAccountInfo(new PublicKey(executable!.data.subarray(4)));
	const binary = await readFile(
		new URL("../../../programs/vega/target/deploy/vegakey_passkey_wallet.so", import.meta.url),
	);
	const programSha256 = createHash("sha256").update(binary).digest("hex");
	expect(
		createHash("sha256")
			.update(programData!.data.subarray(45, 45 + binary.length))
			.digest("hex"),
		"Localnet must contain the current compatible wallet program",
	).toBe(programSha256);
	const prf: { credentialId: string; bytes: number }[] = [];
	await page.exposeFunction("recordExecutionPrf", (value: (typeof prf)[number]) => prf.push(value));
	await page.addInitScript(() => {
		const get = navigator.credentials.get.bind(navigator.credentials);
		navigator.credentials.get = async (options) => {
			const result = await get(options);
			if (options?.publicKey?.extensions && "prf" in options.publicKey.extensions) {
				const credential = result as PublicKeyCredential;
				const extensions = credential.getClientExtensionResults() as {
					prf?: { results?: { first?: ArrayBuffer } };
				};
				await (
					window as unknown as {
						recordExecutionPrf(value: { credentialId: string; bytes: number }): Promise<void>;
					}
				).recordExecutionPrf({
					credentialId: credential.id,
					bytes: extensions.prf?.results?.first?.byteLength ?? 0,
				});
			}
			return result;
		};
	});
	await page.goto("/");
	const cdp = await context.newCDPSession(page);
	await cdp.send("WebAuthn.enable");
	const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
		options: {
			protocol: "ctap2",
			ctap2Version: "ctap2_1",
			transport: "internal",
			hasPrf: true,
			hasResidentKey: true,
			hasUserVerification: true,
			isUserVerified: true,
			automaticPresenceSimulation: true,
		},
	});
	const assertions: string[] = [];
	cdp.on("WebAuthn.credentialAsserted", ({ credential }) =>
		assertions.push(credential.credentialId),
	);
	const rootCredential = await page.evaluate(async () => {
		const credential = (await navigator.credentials.create({
			publicKey: {
				challenge: crypto.getRandomValues(new Uint8Array(32)),
				rp: { id: "localhost", name: "Grant execution integration" },
				user: {
					id: crypto.getRandomValues(new Uint8Array(32)),
					name: "execution-test",
					displayName: "Execution test",
				},
				pubKeyCredParams: [{ type: "public-key", alg: -7 }],
				authenticatorSelection: { residentKey: "required", userVerification: "required" },
				extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
			},
		})) as PublicKeyCredential;
		return {
			id: credential.id,
			prfEnabled: (credential.getClientExtensionResults() as { prf?: { enabled?: boolean } }).prf
				?.enabled,
		};
	});
	expect(rootCredential.prfEnabled).toBe(true);
	const credentials = (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials;
	expect(credentials).toHaveLength(1);
	const rootPublicKey = createPublicKey(
		createPrivateKey({
			key: Buffer.from(credentials[0]!.privateKey, "base64"),
			format: "der",
			type: "pkcs8",
		}),
	);
	const jwk = rootPublicKey.export({ format: "jwk" });
	const x = Buffer.from(jwk.x!, "base64url");
	const y = Buffer.from(jwk.y!, "base64url");
	const publicKey = Uint8Array.of(2 | (y[31]! & 1), ...x);
	const domain = new Uint8Array(
		createHash("sha256")
			.update(`execution-browser:${origin}:${wallet.publicKey.toBase58()}`)
			.digest(),
	);
	const root = await createPasskeyWalletClient({
		rpcUrl,
		programAddress,
		genesisHash,
		payer,
		wallet,
		domain,
		publicKey,
		rpId: "localhost",
		origin,
		allowedOrigins: [origin],
		algorithm: PasskeyWalletAlgorithm.Es256,
		transactionVersion: 1,
		requestAssertion: async ({ challenge }) => {
			const assertion = await page.evaluate(
				async ({ bytes, id }) => {
					const result = (await navigator.credentials.get({
						publicKey: {
							challenge: Uint8Array.from(bytes),
							rpId: "localhost",
							userVerification: "required",
							allowCredentials: [
								{
									type: "public-key",
									id: Uint8Array.from(atob(id.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
										c.charCodeAt(0),
									),
								},
							],
						},
					})) as PublicKeyCredential;
					const response = result.response as AuthenticatorAssertionResponse;
					return {
						authenticatorData: [...new Uint8Array(response.authenticatorData)],
						clientDataJSON: [...new Uint8Array(response.clientDataJSON)],
						signature: [...new Uint8Array(response.signature)],
					};
				},
				{ bytes: [...challenge], id: rootCredential.id },
			);
			return {
				authenticatorData: Uint8Array.from(assertion.authenticatorData),
				clientDataJSON: Uint8Array.from(assertion.clientDataJSON),
				signature: Uint8Array.from(assertion.signature),
			};
		},
	});
	await root.initialize();
	await root.activate();
	await fund(new PublicKey(root.vaultAddress), 2_000_000_000);
	const identity = {
		id: `execution-${wallet.publicKey.toBase58()}`,
		email: null,
		name: "Execution account",
	};
	const publicWallet = {
		accountId: identity.id,
		passkeyId: "execution-root",
		credentialId: rootCredential.id,
		algorithm: PasskeyWalletAlgorithm.Es256,
		publicKey: Buffer.from(publicKey).toString("base64"),
		domain: Buffer.from(domain).toString("base64"),
		programAddress,
		walletAddress: root.walletStateAddress,
		address: root.vaultAddress,
		genesisHash,
		network: "localnet",
		origins: [origin],
		rpId: "localhost",
	};
	const chainState: AccountWalletChainState = {
		version: 1,
		algorithm: PasskeyWalletAlgorithm.Es256,
		programAddress,
		genesisHash,
		rpcUrl,
		domain: publicWallet.domain,
		payerAddress: payer.publicKey.toBase58(),
		walletAddress: root.walletStateAddress,
		vaultAddress: root.vaultAddress,
		walletSecretBase64: Buffer.from(wallet.secretKey).toString("base64"),
		rawPublicKeyBase64: publicWallet.publicKey,
		rpId: "localhost",
		origins: [origin],
		transactions: [],
	};
	let connectChallenge = "";
	const accountMutations: string[] = [];
	await context.route("**/api/v1/account/**", async (route) => {
		const url = new URL(route.request().url());
		const path = url.pathname.replace("/api/v1/account/", "");
		if (route.request().method() === "POST") accountMutations.push(path);
		if (path === "session")
			return route.fulfill({ json: { expiresAt: Date.UTC(2099, 0, 1), user: identity } });
		if (path === "wallet")
			return route.fulfill({ json: { status: "ready", wallet: publicWallet } });
		if (path === "passkeys")
			return route.fulfill({
				json: [
					{
						id: publicWallet.passkeyId,
						credentialId: rootCredential.id,
						algorithm: PasskeyWalletAlgorithm.Es256,
					},
				],
			});
		if (path === "wallet/balance")
			return route.fulfill({
				json: {
					address: root.vaultAddress,
					network: "localnet",
					lamports: String(await connection.getBalance(new PublicKey(root.vaultAddress))),
				},
			});
		if (path === "wallet/grants") {
			const snapshot = await readAccountWalletPermissions(
				connection,
				chainState,
				15_000,
				{ rpcUrl, genesisHash },
				{ displayMetadata: "none" },
			);
			return route.fulfill({
				json: {
					accountId: identity.id,
					state: "available",
					wallet: { walletAddress: root.walletStateAddress, vaultAddress: root.vaultAddress },
					...snapshot,
				},
			});
		}
		if (path === "wallet/connect-options") {
			connectChallenge = crypto.randomUUID();
			return route.fulfill({
				json: {
					operationId: "execution-connect",
					publicKey: {
						challenge: connectChallenge,
						rpId: "localhost",
						allowCredentials: [{ type: "public-key", id: rootCredential.id }],
						userVerification: "required",
					},
				},
			});
		}
		if (path === "wallet/connect") {
			const assertion = route.request().postDataJSON().response as AssertionJSON;
			expect(assertion.id).toBe(rootCredential.id);
			const clientData = Buffer.from(assertion.response.clientDataJSON, "base64url");
			expect(JSON.parse(clientData.toString())).toMatchObject({
				type: "webauthn.get",
				origin,
				challenge: connectChallenge,
			});
			const authData = Buffer.from(assertion.response.authenticatorData, "base64url");
			expect(authData.subarray(0, 32)).toEqual(createHash("sha256").update("localhost").digest());
			expect(authData[32]! & 5).toBe(5);
			expect(
				verify(
					"sha256",
					Buffer.concat([authData, createHash("sha256").update(clientData).digest()]),
					rootPublicKey,
					Buffer.from(assertion.response.signature, "base64url"),
				),
			).toBe(true);
			return route.fulfill({ json: { status: "ready", wallet: publicWallet } });
		}
		if (path === "wallet/send") return route.fulfill({ json: { status: "none" } });
		throw new Error(`Unexpected execution account route: ${path}`);
	});
	// This test fixture is the fee payer, not a wallet authority. Its signatures are real.
	await context.route("**/__vegakey/localnet/sponsorship", async (route) => {
		const request = route.request().postDataJSON();
		if (request.method === "getPayerSigner")
			return route.fulfill({
				json: {
					jsonrpc: "2.0",
					id: request.id,
					result: {
						signer_address: payer.publicKey.toBase58(),
						payment_address: payer.publicKey.toBase58(),
					},
				},
			});
		expect(request.method).toBe("signTransaction");
		const transaction = VersionedTransaction.deserialize(
			Buffer.from(request.params.transaction, "base64"),
		);
		await transaction.sign([payer]);
		return route.fulfill({
			json: {
				jsonrpc: "2.0",
				id: request.id,
				result: {
					signer_pubkey: payer.publicKey.toBase58(),
					signed_transaction: Buffer.from(transaction.serialize()).toString("base64"),
				},
			},
		});
	});
	const sends: string[] = [];
	context.on("request", (request) => {
		if (!request.url().endsWith("/__vegakey/localnet/rpc") || request.method() !== "POST") return;
		const body = request.postDataJSON();
		if (body.method === "sendTransaction") {
			const transaction = VersionedTransaction.deserialize(Buffer.from(body.params[0], "base64"));
			if (
				transaction.message.staticAccountKeys.some((key) => key.toBase58() === root.walletStateAddress)
			)
				sends.push(body.params[0]);
		}
	});
	return {
		connection,
		root,
		rootCredentialId: rootCredential.id,
		payer,
		recipient,
		identity,
		publicWallet,
		assertions,
		prf,
		sends,
		accountMutations,
		programAddress,
		programSha256,
		cdp,
		authenticatorId,
	};
}

async function configuration(page: Page) {
	const transaction = page.getByRole("dialog", { name: "Create transaction", exact: true });
	if (await transaction.isVisible()) {
		await transaction.getByRole("button", { name: "Close transaction", exact: true }).click();
		await expect(transaction).toBeHidden();
	}
	if (page.viewportSize()!.width <= 720) {
		const menu = page.getByRole("dialog", { name: "Playground menu", exact: true });
		if (!(await menu.isVisible())) {
			await page.getByRole("button", { name: "Open playground menu", exact: true }).click();
		}
		await menu.getByRole("tab", { name: "Configuration", exact: true }).click();
		return menu;
	}
	return page.getByRole("complementary", { name: "Account configuration", exact: true });
}

async function execution(page: Page) {
	const dialog = page.getByRole("dialog", { name: "Create transaction", exact: true });
	if (!(await dialog.isVisible())) {
		const controls = await configuration(page);
		const create = controls.getByRole("button", { name: "Create transaction", exact: true });
		if (!(await create.isVisible()))
			await controls.getByRole("button", { name: "Permissions", exact: true }).click();
		await create.click();
	}
	return dialog.getByRole("region", { name: "Grant execution", exact: true });
}

async function choose(scope: Locator, label: string, option: string) {
	await scope.getByRole("combobox", { name: label, exact: true }).click();
	await scope.page().getByRole("option", { name: option, exact: true }).click();
}

async function approveGrant(page: Page) {
	const dialog = page.getByRole("dialog", { name: "Account preview", exact: true });
	await expect(dialog.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
	for (let attempt = 0; attempt < 2; attempt++) {
		await dialog.getByRole("button", { name: "Approve", exact: true }).click();
		await expect
			.poll(
				async () => {
					if (!(await dialog.isVisible())) return "closed";
					const alert = dialog.getByRole("alert");
					return (await alert.isVisible()) ? alert.innerText() : "pending";
				},
				{ timeout: 150_000 },
			)
			.not.toBe("pending");
		if (!(await dialog.isVisible())) return;
		await expect(dialog.getByRole("alert")).toContainText(
			"The network clock differs from this review. Review the chain expiry and approve again.",
		);
	}
	throw new Error("The approved grant did not finish after its explicit clock correction");
}

async function fieldValues(panel: Locator, name: string) {
	const row = panel.getByRole("rowheader", { name, exact: true }).locator("..");
	return row.getByRole("cell").allTextContents();
}

function buttonAppearance(element: HTMLElement) {
	const style = getComputedStyle(element);
	return Object.fromEntries(
		[
			"backgroundColor",
			"backgroundImage",
			"color",
			"borderRadius",
			"borderWidth",
			"boxShadow",
			"fontSize",
			"fontWeight",
			"height",
			"paddingInlineStart",
			"paddingInlineEnd",
		].map((property) => [property, style[property as keyof CSSStyleDeclaration]]),
	);
}

const flows = [
	{
		name: "ES256 passkey",
		authority: "Passkey",
		choice: "Browser passkey (ES256)",
		signing: "es256",
		signingLabel: "ES256",
	},
	{
		name: "Falcon burner keypair",
		authority: "Passkey",
		choice: "Burner keypair (test only)",
		signing: "falcon-512",
		signingLabel: "Falcon-512",
	},
	{
		name: "ML-DSA-44 burner keypair",
		authority: "Passkey",
		choice: "Burner keypair (test only)",
		signing: "ml-dsa-44",
		signingLabel: "ML-DSA-44",
	},
	{
		name: "Winternitz burner keypair",
		authority: "Passkey",
		choice: "Burner keypair (test only)",
		signing: "winternitz",
		signingLabel: "Winternitz",
	},
	{
		name: "wallet",
		authority: "Wallet",
		choice: "Test Ed25519 keypair",
		signing: "es256",
		signingLabel: "ES256",
	},
	{
		name: "program PDA",
		authority: "Program",
		choice: "Demo program PDA",
		signing: "es256",
		signingLabel: "ES256",
	},
] as const;

for (const width of [1280, 375]) {
	for (const flow of flows) {
		test(`explicit ${flow.name} grant execution changes real counters and balances at ${width}px`, async ({
			page,
			context,
			baseURL,
		}, info) => {
			await page.setViewportSize({ width, height: 900 });
			const fixture = await freshAccount(page, context, baseURL!);
			const { root, connection, recipient, assertions, prf, sends } = fixture;
			await page.goto(
				`/?experience=sign-in-review&permission=sol-recipient-budget&recipient=${recipient.publicKey.toBase58()}&duration=1h&transactionLimit=10&signing=${flow.signing}`,
			);
			await expect(page.locator("[data-vegakey-account-launcher]")).toHaveText("Sign out");
			let controls = await configuration(page);
			await controls.getByRole("button", { name: "Permissions", exact: true }).click();
			await choose(controls, "Grant signer", flow.choice);
			if (flow.authority === "Passkey") {
				if (flow.signing !== "es256")
					await choose(controls, "Delegate algorithm", flow.signingLabel);
			} else {
				await controls
					.getByRole("button", {
						name: flow.authority === "Wallet" ? "Generate test keypair" : "Prepare demo program",
						exact: true,
					})
					.click();
				const authority = controls.getByRole("textbox", {
					name: "Solana signer address",
				});
				await expect(authority).not.toHaveValue("");
				expect(PublicKey.isOnCurve(new PublicKey(await authority.inputValue()).toBytes())).toBe(
					flow.authority === "Wallet",
				);
			}
			const beforeApprovalPrf = prf.length;
			const policyRecipient = controls.getByRole("textbox", { name: "Recipient", exact: true });
			await policyRecipient.fill("");
			const disabledCreateGrant = controls.getByRole("button", {
				name: "Create grant",
				exact: true,
			});
			await expect(disabledCreateGrant).toBeDisabled();
			const disabledCreateAppearance = await disabledCreateGrant.evaluate(buttonAppearance);
			const disabledSubmit = (await execution(page)).getByRole("button", {
				name: "Submit transaction",
				exact: true,
			});
			await expect(disabledSubmit).toBeDisabled();
			const disabledAppearance = await disabledSubmit.evaluate(buttonAppearance);
			expect(disabledAppearance).toEqual(disabledCreateAppearance);
			expect(disabledAppearance.boxShadow).not.toBe("none");
			expect(parseFloat(String(disabledAppearance.height))).toBeGreaterThanOrEqual(40);
			await info.attach("disabled-submit-appearance", {
				body: JSON.stringify(disabledAppearance),
				contentType: "application/json",
			});
			if (flow.signing === "es256" && flow.authority === "Passkey") {
				await disabledSubmit.scrollIntoViewIfNeeded();
				await info.attach(`disabled-submit-${width}px`, {
					body: await page.screenshot(),
					contentType: "image/png",
				});
			}
			controls = await configuration(page);
			await policyRecipient.fill(recipient.publicKey.toBase58());
			await expect(disabledCreateGrant).toBeEnabled();
			const createAppearance = await disabledCreateGrant.evaluate(buttonAppearance);
			const credentialsBeforeApproval = await fixture.cdp.send("WebAuthn.getCredentials", {
				authenticatorId: fixture.authenticatorId,
			});
			await controls.getByRole("button", { name: "Create grant", exact: true }).click();
			await approveGrant(page);
			if (flow.authority !== "Passkey" || flow.signing !== "es256") {
				expect(prf.length).toBe(beforeApprovalPrf);
				expect(
					(
						await fixture.cdp.send("WebAuthn.getCredentials", {
							authenticatorId: fixture.authenticatorId,
						})
					).credentials,
				).toHaveLength(credentialsBeforeApproval.credentials.length);
				expect(Buffer.from(assertions.at(-1)!, "base64")).toEqual(
					Buffer.from(fixture.rootCredentialId, "base64url"),
				);
			}
			const panel = await execution(page);
			await expect(panel).toContainText("Current grant: active");
			const list =
				flow.authority === "Passkey"
					? await root.listPermissionGrants()
					: await root.listNativePermissionGrants();
			expect(list).toHaveLength(1);
			const signerAddress = list[0]!.signer.signerAddress;
			const readGrant = async () => {
				const grant =
					flow.authority === "Passkey"
						? await root.getPermissionGrant({ signerAddress })
						: await root.getNativePermissionGrant({ signerAddress });
				if (!grant) throw new Error("Expected the freshly approved policy to remain readable");
				return grant;
			};
			const initial = await readGrant();
			expect(initial.permission.sequence).toBe(0n);
			expect(initial.permission.remainingTransactions).toBe(10n);
			const recipientBefore = await connection.getBalance(recipient.publicKey);
			const vaultBefore = await connection.getBalance(new PublicKey(root.vaultAddress));
			await panel
				.getByRole("textbox", { name: "Execution recipient", exact: true })
				.fill(recipient.publicKey.toBase58());
			await panel
				.getByRole("textbox", { name: "Amount per transfer (SOL)", exact: true })
				.fill("0.001");
			const renderedControls = await panel.evaluate((element) => {
				const inputs = Array.from(
					element.querySelectorAll<HTMLInputElement>("input[data-vegakey-input]"),
				).map((input) => {
					const shell = input.parentElement!;
					const style = getComputedStyle(shell);
					return {
						background: style.backgroundColor,
						radius: parseFloat(style.borderRadius),
						height: shell.getBoundingClientRect().height,
						color: getComputedStyle(input).color,
					};
				});
				const buttons = Array.from(element.querySelectorAll<HTMLButtonElement>("button"))
					.filter((button) => /^Submit transaction$/.test(button.textContent ?? ""))
					.map((button) => {
						const style = getComputedStyle(button);
						return {
							name: button.textContent,
							background: style.backgroundColor,
							radius: parseFloat(style.borderRadius),
							height: button.getBoundingClientRect().height,
							padding: parseFloat(style.paddingInlineStart),
						};
					});
				return { inputs, buttons };
			});
			expect(renderedControls.inputs).toHaveLength(2);
			expect(renderedControls.buttons).toHaveLength(1);
			await info.attach("rendered-execution-controls", {
				body: JSON.stringify(renderedControls),
				contentType: "application/json",
			});
			if (flow.signing === "es256" && flow.authority === "Passkey") {
				await panel
					.getByRole("button", { name: "Submit transaction", exact: true })
					.scrollIntoViewIfNeeded();
				await info.attach(`execution-controls-${width}px`, {
					body: await page.screenshot(),
					contentType: "image/png",
				});
			}
			for (const control of [...renderedControls.inputs, ...renderedControls.buttons]) {
				expect(control.height).toBeGreaterThanOrEqual(40);
				expect(control.radius).toBeGreaterThanOrEqual(8);
			}
			for (const input of renderedControls.inputs) {
				expect(input.background).not.toBe("rgba(0, 0, 0, 0)");
				expect(Number(input.background.match(/[\d.]+/)?.[0])).toBeLessThan(128);
			}
			for (const button of renderedControls.buttons)
				expect(button.padding).toBeGreaterThanOrEqual(8);
			const submit = panel.getByRole("button", { name: "Submit transaction", exact: true });
			const submitAppearance = await submit.evaluate(buttonAppearance);
			expect(submitAppearance).toEqual(createAppearance);
			await expect(submit).toHaveAttribute("data-vegakey-button-variant", "secondary");
			await info.attach("submit-matches-create-grant", {
				body: JSON.stringify(submitAppearance),
				contentType: "application/json",
			});
			await expect(panel.getByRole("button", { name: "Refresh grant", exact: true })).toHaveCount(
				0,
			);
			await expect(panel.getByRole("button", { name: "Revoke grant", exact: true })).toHaveCount(0);
			const beforeReopen = {
				sends: sends.length,
				assertions: assertions.length,
				prf: prf.length,
			};
			await configuration(page);
			await execution(page);
			await expect(panel).toContainText("Current grant: active");
			await expect(submit).toBeEnabled();
			expect(sends.length).toBe(beforeReopen.sends);
			expect(assertions.length).toBe(beforeReopen.assertions);
			expect(prf.length).toBe(beforeReopen.prf);
			expect((await readGrant()).permission.sequence).toBe(0n);

			// An explicit invalid attempt must fail without consuming the grant or moving SOL.
			await choose(
				panel,
				"Scenario",
				flow.authority === "Passkey" ? "Over budget" : "Stale sequence",
			);
			await panel.getByRole("button", { name: "Submit transaction", exact: true }).click();
			await expect(panel.getByRole("status")).toHaveText(
				flow.authority === "Passkey" ? "Client blocked" : "Simulation rejected",
			);
			const rejected = await readGrant();
			expect(prf.length).toBe(beforeReopen.prf);
			expect(assertions.length).toBe(beforeReopen.assertions);
			if (flow.signing === "winternitz") expect(rejected.signer).toEqual(initial.signer);
			expect(rejected.permission.sequence).toBe(initial.permission.sequence);
			expect(rejected.permission.remainingTransactions).toBe(
				initial.permission.remainingTransactions,
			);
			expect(rejected.permission.remainingNative).toBe(initial.permission.remainingNative);
			expect(rejected.walletNonce).toBe(initial.walletNonce);
			expect(await connection.getBalance(recipient.publicKey)).toBe(recipientBefore);
			expect(await connection.getBalance(new PublicKey(root.vaultAddress))).toBe(vaultBefore);
			let failureLogs = "Blocked before signing";
			if (flow.authority !== "Passkey") {
				await panel.getByText("RPC logs", { exact: true }).click();
				await expect(panel.locator("pre")).toContainText("failed");
				failureLogs = await panel.locator("pre").innerText();
			}

			await choose(panel, "Scenario", "Valid transfer");
			const executionPrfBefore = prf.length;
			const executionAssertionsBefore = assertions.length;
			const signatures: string[] = [];
			for (const [mode, expectedSequence, expectedSpent] of [
				["Single transfer", 1n, 1_000_000n],
				["Batch of two transfers", 2n, 3_000_000n],
			] as const) {
				await choose(panel, "Transaction", mode);
				await panel.getByRole("button", { name: "Submit transaction", exact: true }).click();
				await expect(panel.getByRole("status")).toHaveText(/^(Finalized|Unknown)$/);
				if ((await panel.getByRole("status").innerText()) === "Unknown") {
					const pending = (await panel.getByText(/^Signature: /).innerText()).replace(
						"Signature: ",
						"",
					);
					await expect
						.poll(
							async () =>
								(await connection.getSignatureStatuses([pending])).value[0]?.confirmationStatus,
						)
						.toBe("finalized");
					const beforeRecovery = {
						sends: sends.length,
						assertions: assertions.length,
						prf: prf.length,
					};
					await panel.getByRole("button", { name: "Submit transaction", exact: true }).click();
					await expect(panel.getByRole("status")).toHaveText("Finalized");
					expect(sends.length).toBe(beforeRecovery.sends);
					expect(assertions.length).toBe(beforeRecovery.assertions);
					expect(prf.length).toBe(beforeRecovery.prf);
				}
				await expect(panel.getByRole("status")).toHaveText("Finalized");
				await expect
					.poll(async () => (await readGrant()).permission.sequence)
					.toBe(expectedSequence);
				const grant = await readGrant();
				expect(grant.permission.remainingTransactions).toBe(10n - expectedSequence);
				expect(grant.permission.remainingNative).toBe(
					initial.permission.remainingNative - expectedSpent,
				);
				const nonceDelta = expectedSequence;
				expect(grant.walletNonce).toBe(initial.walletNonce + nonceDelta);
				expect(await connection.getBalance(recipient.publicKey)).toBe(
					recipientBefore + expectedSpent,
				);
				expect(await connection.getBalance(new PublicKey(root.vaultAddress))).toBe(
					vaultBefore - expectedSpent,
				);
				await expect
					.poll(() => fieldValues(panel, "Policy sequence"))
					.toEqual([String(expectedSequence - 1n), String(expectedSequence)]);
				await expect
					.poll(() => fieldValues(panel, "Transactions left"))
					.toEqual([String(11n - expectedSequence), String(10n - expectedSequence)]);
				await expect
					.poll(() => fieldValues(panel, "Wallet nonce"))
					.toEqual([
						String(initial.walletNonce + expectedSequence - 1n),
						String(initial.walletNonce + nonceDelta),
					]);
				const signatureText = await panel.getByText(/^Signature: /).innerText();
				const signature = signatureText.replace("Signature: ", "");
				signatures.push(signature);
				const transaction = await connection.getTransaction(signature, {
					commitment: "confirmed",
					maxSupportedTransactionVersion: 1,
				});
				expect(transaction?.meta?.err).toBeNull();
				if (flow.authority === "Program") {
					expect(transaction?.meta?.logMessages?.join("\n")).toContain(
						"Program 3hmesni7kWHEWRt85JAMYTYUPNoKv54hTzEydStvxG1D invoke [1]",
					);
					expect(transaction?.meta?.logMessages?.join("\n")).toContain(
						`Program ${fixture.programAddress} invoke [2]`,
					);
				}
			}
			if (flow.authority !== "Passkey") {
				expect(assertions.length).toBe(executionAssertionsBefore);
				expect(prf.length).toBe(executionPrfBefore);
			} else if (flow.signing !== "es256") {
				expect(prf.length).toBe(executionPrfBefore);
				expect(assertions.length).toBe(executionAssertionsBefore);
			} else {
				expect(assertions.length - executionAssertionsBefore).toBe(2);
				expect(prf.length).toBe(executionPrfBefore);
				for (const credentialId of assertions.slice(executionAssertionsBefore))
					expect(Buffer.from(credentialId, "base64")).not.toEqual(
						Buffer.from(fixture.rootCredentialId, "base64url"),
					);
			}
			if (flow.signing === "winternitz")
				expect((await readGrant()).signer).not.toEqual(initial.signer);
			await expect(
				panel.getByRole("button", { name: "Submit transaction", exact: true }),
			).toBeInViewport();
			expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
				true,
			);
			await info.attach("real-grant-execution", {
				contentType: "application/json",
				body: JSON.stringify({
					flow: flow.name,
					width,
					programAddress: fixture.programAddress,
					programSha256: fixture.programSha256,
					walletAddress: root.walletStateAddress,
					vault: root.vaultAddress,
					signerAddress,
					signatures,
					sequence: "2",
					transactionsLeft: "8",
					recipientDelta: "3000000",
					walletNonceDelta: "2",
					failureLogs,
					nativePrfBytes: prf.map((result) => result.bytes),
				}),
			});
		});
	}
}
