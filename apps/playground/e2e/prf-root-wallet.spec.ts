import { expect, test } from "@playwright/test";
import { Connection, PublicKey } from "@solana/web3.js";
import { decodePasskeyWalletState, PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";

for (const [algorithm, label] of [
	[PasskeyWalletAlgorithm.MlDsa44, "ML-DSA-44"],
	[PasskeyWalletAlgorithm.Falcon512, "Falcon-512"],
] as const) {
	test(`creates, reloads and spends with a PRF-protected ${algorithm} root`, async ({
		page,
		context,
		baseURL,
	}) => {
		const url = new URL(baseURL!);
		url.hostname = "localhost";
		await page.goto(url.href);
		const cdp = await context.newCDPSession(page);
		await cdp.send("WebAuthn.enable");
		await cdp.send("WebAuthn.addVirtualAuthenticator", {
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
		// Provision an existing credential as test setup, before wallet creation begins.
		const protectorId = await page.evaluate(async () => {
			const result = (await navigator.credentials.create({
				publicKey: {
					challenge: crypto.getRandomValues(new Uint8Array(32)),
					rp: { id: location.hostname, name: "Existing PRF root protector" },
					user: {
						id: crypto.getRandomValues(new Uint8Array(32)),
						name: "root-protector",
						displayName: "Root protector",
					},
					pubKeyCredParams: [{ type: "public-key", alg: -7 }],
					authenticatorSelection: { residentKey: "required", userVerification: "required" },
					extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
				},
			})) as PublicKeyCredential;
			return result.id;
		});
		const assertions: { credentialId: string; bytes: number }[] = [];
		await page.exposeFunction(
			"observeRootPrf",
			(observation: { credentialId: string; bytes: number }) => assertions.push(observation),
		);
		await page.addInitScript(() => {
			const get = navigator.credentials.get.bind(navigator.credentials);
			navigator.credentials.get = async (request) => {
				const result = (await get(request)) as PublicKeyCredential;
				const output = result.getClientExtensionResults() as {
					prf?: { results?: { first?: ArrayBuffer } };
				};
				await (
					window as unknown as {
						observeRootPrf(input: { credentialId: string; bytes: number }): Promise<void>;
					}
				).observeRootPrf({
					credentialId: result.id,
					bytes: output.prf?.results?.first?.byteLength ?? 0,
				});
				return result;
			};
		});
		// The observer survives every reload. No native credential creation is allowed now.
		let registrations = 0;
		cdp.on("WebAuthn.credentialAdded", () => {
			registrations++;
		});
		await page.reload();
		await page.getByRole("button", { name: "Wallet root", exact: true }).click();
		await page.getByRole("combobox", { name: "Root signing scheme" }).click();
		await page.getByRole("option", { name: label, exact: true }).click();
		await page.getByRole("button", { name: "Create or resume PQ wallet" }).click();
		await expect(page.getByLabel("PQ wallet state address")).toContainText(
			/^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
			{ timeout: 90_000 },
		);
		const stateAddress = (await page.getByLabel("PQ wallet state address").textContent())!;
		const vaultAddress = (await page.getByLabel("PQ wallet vault").textContent())!;
		const connection = new Connection("http://127.0.0.1:8899", "confirmed");
		const readState = async () => {
			const state = await connection.getAccountInfo(new PublicKey(stateAddress));
			expect(state).not.toBeNull();
			return decodePasskeyWalletState(state!.data);
		};
		const before = await readState();
		expect(before.algorithm).toBe(algorithm);
		expect(before.activated).toBe(true);
		expect(assertions.length).toBeGreaterThanOrEqual(3);
		await page.reload();
		await page.getByRole("button", { name: "Wallet root", exact: true }).click();
		await page.getByRole("combobox", { name: "Root signing scheme" }).click();
		await page.getByRole("option", { name: label, exact: true }).click();
		await page.getByRole("button", { name: "Create or resume PQ wallet" }).click();
		await expect(page.getByLabel("PQ wallet state address")).toHaveText(stateAddress);
		await expect(page.getByLabel("PQ wallet vault")).toHaveText(vaultAddress);
		const funding = await connection.requestAirdrop(new PublicKey(vaultAddress), 1_000_000_000);
		await expect
			.poll(
				async () => (await connection.getSignatureStatuses([funding])).value[0]?.confirmationStatus,
			)
			.toMatch(/confirmed|finalized/);
		const recipient = new PublicKey(new Uint8Array(32).fill(72));
		const initialBalance = await connection.getBalance(recipient);
		await page.getByLabel("Root transaction recipient").fill(recipient.toBase58());
		await page.getByLabel("Root transaction amount").fill("0.001");
		const initialPrompts = assertions.length;
		await page.getByRole("button", { name: "Send root transaction" }).click();
		await expect
			.poll(() => connection.getBalance(recipient), { timeout: 90_000 })
			.toBe(initialBalance + 1_000_000n);
		const after = await readState();
		expect(after.nonce).toBe(before.nonce + 1n);
		expect(after.algorithm).toBe(algorithm);
		expect(assertions).toHaveLength(initialPrompts + 1);
		expect(
			assertions.every((value) => value.credentialId === protectorId && value.bytes === 32),
		).toBe(true);
		expect(registrations).toBe(0);
	});
}
