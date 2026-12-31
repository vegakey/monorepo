import { PasskeyWalletAlgorithm } from "@vegakey/sdk/passkey-wallet";
import { expect, test, type Page } from "@playwright/test";
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import {
	Connection,
	Keypair,
	PublicKey,
	SystemProgram,
	VersionedTransaction,
} from "@solana/web3.js";
import type { AccountGrantRecord } from "../src/account-program-grant-storage";
import {
	createPasskeyWalletClient,
	type PasskeyWalletSignerConfiguration,
} from "../../../packages/sdk/src/passkey-wallet-client";
import {
	compilePasskeyWalletPermissionPolicy,
	decodePasskeyWalletPermissionControl,
	decodePasskeyWalletPermissionPolicy,
} from "../../../packages/sdk/src/passkey-wallet/permissions";
import { readAccountWalletPermissions } from "../../../packages/server-runtime/src/api/auth/account-wallet-permissions";
import type { AccountWalletChainState } from "../../../packages/server-runtime/src/api/auth/account-wallet-chain";
import { createAccountWalletSend } from "../../../packages/server-runtime/src/api/auth/account-wallet-send";
import {
	validateSponsoredTransaction,
	type SponsorPolicy,
} from "../../../infra/development/surfpool/kora-policy";

const rpcUrl = "http://127.0.0.1:8899";
type NativeAssertionJSON = {
	id: string;
	type: string;
	response: { clientDataJSON: string; authenticatorData: string; signature: string };
};

// Observe native results without replacing the credential, extension output or PRF bytes.
// Counts survive page reloads so recovery cannot hide an extra unlock prompt.
async function observeNativePrf(page: Page) {
	const observations: { credentialId: string; bytes: number }[] = [];
	await page.exposeFunction("recordNativePrf", (value: (typeof observations)[number]) => {
		observations.push(value);
	});
	await page.addInitScript(() => {
		const get = navigator.credentials.get.bind(navigator.credentials);
		navigator.credentials.get = async (options) => {
			const result = await get(options);
			if (options?.publicKey?.extensions && "prf" in options.publicKey.extensions) {
				const credential = result as PublicKeyCredential | null;
				const output = credential?.getClientExtensionResults() as
					| {
							prf?: { results?: { first?: ArrayBuffer } };
					  }
					| undefined;
				await (
					window as unknown as Window & {
						recordNativePrf(value: { credentialId: string; bytes: number }): Promise<void>;
					}
				).recordNativePrf({
					credentialId: credential?.id ?? "",
					bytes: output?.prf?.results?.first?.byteLength ?? 0,
				});
			}
			return result;
		};
	});
	return observations;
}

test("native Chromium recovers legacy encrypted secrets and cancels a pending unlock", async ({
	page,
	context,
}, info) => {
	const observations = await observeNativePrf(page);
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
	let nativeCreations = 0;
	cdp.on("WebAuthn.credentialAdded", () => nativeCreations++);
	let nativeAssertions = 0;
	cdp.on("WebAuthn.credentialAsserted", () => {
		nativeAssertions += 1;
	});
	const credential = await page.evaluate(async () => {
		const result = (await navigator.credentials.create({
			publicKey: {
				challenge: crypto.getRandomValues(new Uint8Array(32)),
				rp: { id: "localhost", name: "Delegate PRF integration" },
				user: {
					id: crypto.getRandomValues(new Uint8Array(32)),
					name: "prf-test",
					displayName: "PRF test",
				},
				pubKeyCredParams: [{ type: "public-key", alg: -7 }],
				authenticatorSelection: { residentKey: "required", userVerification: "required" },
				extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
			},
		})) as PublicKeyCredential;
		return {
			id: result.id,
			enabled: (result.getClientExtensionResults() as { prf?: { enabled?: boolean } }).prf?.enabled,
		};
	});
	expect(credential.enabled).toBe(true);
	// Legacy recovery still supports aborting a pending native PRF unlock.
	await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId, enabled: false });
	const cancellation = await page.evaluate(async (credentialId) => {
		const protectionPath = "/src/account-delegate-protection.ts";
		const { createDelegateUnlock, createDelegateProtection } = (await import(
			protectionPath
		)) as typeof import("../src/account-delegate-protection");
		const controller = new AbortController();
		const unlock = createDelegateUnlock({
			credentialId,
			rpId: "localhost",
			origin: location.origin,
			scope: JSON.stringify(["native-prf-smoke", "binding".repeat(1024)]),
			credentials: navigator.credentials,
			check: async () => {},
		});
		const timer = setTimeout(() => controller.abort(), 100);
		try {
			await unlock(createDelegateProtection(), controller.signal);
			return "unexpected delegate";
		} catch (error) {
			return error instanceof DOMException ? error.name : String(error);
		} finally {
			clearTimeout(timer);
		}
	}, credential.id);
	expect(cancellation).toBe("AbortError");
	expect(nativeAssertions).toBe(0);
	expect(observations).toEqual([]);
	expect(nativeCreations).toBe(1);
	await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId, enabled: true });
	const roundTrip = await page.evaluate(async (credentialId) => {
		const path = "/src/account-delegate-protection.ts";
		const {
			createDelegateUnlock,
			createDelegateProtection,
			encryptDelegateSecret,
			decryptDelegateSecret,
		} = (await import(path)) as typeof import("../src/account-delegate-protection");
		const input = {
			credentialId,
			rpId: "localhost",
			origin: location.origin,
			scope: JSON.stringify(["native-prf-smoke", "binding".repeat(1024)]),
			credentials: navigator.credentials,
			check: async () => {},
		};
		const protection = createDelegateProtection();
		const key = await createDelegateUnlock(input)(protection);
		const plaintext = crypto.getRandomValues(new Uint8Array(64));
		const envelope = await encryptDelegateSecret(key, plaintext, "native browser smoke");
		// Recreate the unlock function and protection record. No in-memory key is reused.
		const restoredKey = await createDelegateUnlock(input)(
			structuredClone(protection),
			undefined,
			Uint8Array.of(1, 2),
		);
		const restored = await decryptDelegateSecret(
			restoredKey,
			structuredClone(envelope),
			"native browser smoke",
		);
		try {
			return {
				matches: restored.every((byte, index) => byte === plaintext[index]),
				extractable: key.extractable || restoredKey.extractable,
				ciphertextBytes: envelope.ciphertext.length,
				scopeBytes: new TextEncoder().encode(input.scope).length,
			};
		} finally {
			plaintext.fill(0);
			restored.fill(0);
		}
	}, credential.id);
	expect(roundTrip).toMatchObject({ matches: true, extractable: false, ciphertextBytes: 80 });
	expect(roundTrip.scopeBytes).toBeGreaterThan(1024);
	expect(nativeAssertions).toBe(2);
	expect(observations).toEqual([
		{ credentialId: credential.id, bytes: 32 },
		{ credentialId: credential.id, bytes: 32 },
	]);
	await info.attach("native-prf-evidence", {
		contentType: "application/json",
		body: JSON.stringify({
			browser: await context.browser()!.version(),
			ctap2Version: "ctap2_1",
			hasPrf: true,
			registrationPrfEnabled: credential.enabled,
			cancellation,
			nativeAssertions,
			observations,
			roundTrip,
		}),
	});
});

test("native Chromium rejects unsupported PRF without creating a delegate or another passkey", async ({
	page,
	context,
}, info) => {
	const observations = await observeNativePrf(page);
	await page.goto("/");
	const cdp = await context.newCDPSession(page);
	await cdp.send("WebAuthn.enable");
	await cdp.send("WebAuthn.addVirtualAuthenticator", {
		options: {
			protocol: "ctap2",
			ctap2Version: "ctap2_1",
			transport: "internal",
			hasPrf: false,
			hasHmacSecret: false,
			hasResidentKey: true,
			hasUserVerification: true,
			isUserVerified: true,
			automaticPresenceSimulation: true,
		},
	});
	let nativeCreations = 0;
	cdp.on("WebAuthn.credentialAdded", () => nativeCreations++);
	let nativeAssertions = 0;
	cdp.on("WebAuthn.credentialAsserted", () => {
		nativeAssertions += 1;
	});
	const credential = await page.evaluate(async () => {
		const result = (await navigator.credentials.create({
			publicKey: {
				challenge: crypto.getRandomValues(new Uint8Array(32)),
				rp: { id: "localhost", name: "Unsupported root integration" },
				user: {
					id: crypto.getRandomValues(new Uint8Array(32)),
					name: "no-prf-test",
					displayName: "No PRF test",
				},
				pubKeyCredParams: [{ type: "public-key", alg: -7 }],
				authenticatorSelection: { residentKey: "required", userVerification: "required" },
				extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
			},
		})) as PublicKeyCredential;
		return {
			id: result.id,
			enabled:
				(result.getClientExtensionResults() as { prf?: { enabled?: boolean } }).prf?.enabled ??
				null,
		};
	});
	expect(credential.enabled).toBe(false);
	const errors = await page.evaluate(async (credentialId) => {
		const protectionPath = "/src/account-delegate-protection.ts";
		const delegatePath = "/src/account-program-grant-credential.ts";
		const { createDelegateUnlock } = (await import(
			protectionPath
		)) as typeof import("../src/account-delegate-protection");
		const { createAccountDelegate } = (await import(
			delegatePath
		)) as typeof import("../src/account-program-grant-credential");
		const unlock = createDelegateUnlock({
			credentialId,
			rpId: "localhost",
			origin: location.origin,
			scope: "native-no-prf-smoke",
			credentials: navigator.credentials,
			check: async () => {},
		});
		const failures: string[] = [];
		for (const algorithm of [
			"es256",
			"ml-dsa-44",
			"falcon-512",
			"winternitz",
		] as PasskeyWalletAlgorithm[]) {
			try {
				await createAccountDelegate(
					algorithm,
					"localhost",
					new AbortController().signal,
					navigator.credentials,
					undefined,
					unlock,
					"prf",
					{ scope: "native-no-prf-smoke" },
				);
				failures.push("Unexpected software delegate");
			} catch (error) {
				failures.push(error instanceof Error ? error.message : String(error));
			}
		}
		return failures;
	}, credential.id);
	expect(errors).toHaveLength(4);
	for (const error of errors)
		expect(error).toContain("browser returned the PRF extension without a result");
	expect(nativeAssertions).toBe(4);
	expect(observations).toEqual(
		Array.from({ length: 4 }, () => ({ credentialId: credential.id, bytes: 0 })),
	);
	const retainedCredentials = nativeCreations;
	expect(retainedCredentials).toBe(1);
	await info.attach("native-no-prf-evidence", {
		contentType: "application/json",
		body: JSON.stringify({
			browser: await context.browser()!.version(),
			ctap2Version: "ctap2_1",
			hasPrf: false,
			registrationPrfEnabled: credential.enabled,
			nativeAssertions,
			observations,
			retainedCredentials,
			errors,
		}),
	});
});

for (const algorithm of [
	PasskeyWalletAlgorithm.Falcon512,
	PasskeyWalletAlgorithm.MlDsa44,
] as const) {
	test(`native account approval enrolls a ${algorithm} grant and enforces its one-payment cap on Localnet`, async ({
		page,
		context,
		baseURL,
	}, info) => {
		const connection = new Connection(rpcUrl, "confirmed");
		const genesisHash = await connection.getGenesisHash();
		// Every run gets separate accounts. No validator restart or shared wallet mutation.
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
		const identity = {
			id: `grant-${wallet.publicKey.toBase58()}`,
			email: null,
			name: "Grant test account",
		};
		const origin = new URL(baseURL!).origin;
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
		const programData = await connection.getAccountInfo(
			new PublicKey(executable!.data.subarray(4)),
		);
		const binary = await readFile(
			new URL("../../../programs/vega/target/deploy/vegakey_passkey_wallet.so", import.meta.url),
		);
		const programSha256 = createHash("sha256").update(binary).digest("hex");
		expect(
			createHash("sha256")
				.update(programData!.data.subarray(45, 45 + binary.length))
				.digest("hex"),
			"Surfpool must load the current program build before testing grants",
		).toBe(programSha256);
		const prfObservations = await observeNativePrf(page);
		await page.goto("/");
		const cdp = await context.newCDPSession(page);
		await cdp.send("WebAuthn.enable");
		await cdp.send("WebAuthn.addVirtualAuthenticator", {
			options: {
				protocol: "ctap2",
				ctap2Version: "ctap2_1",
				hasPrf: true,
				transport: "internal",
				hasResidentKey: true,
				hasUserVerification: true,
				isUserVerified: true,
				automaticPresenceSimulation: true,
			},
		});
		let credentialCreations = 0;
		cdp.on("WebAuthn.credentialAdded", () => credentialCreations++);
		let assertions = 0;
		cdp.on("WebAuthn.credentialAsserted", () => {
			assertions += 1;
		});
		// Chromium owns the credential and performs every native WebAuthn operation.
		// Registration exposes only public SPKI for verifying account API assertions.
		const rootCredential = await page.evaluate(async () => {
			const credential = (await navigator.credentials.create({
				publicKey: {
					challenge: crypto.getRandomValues(new Uint8Array(32)),
					rp: { id: "localhost", name: "Vegakey grant integration" },
					user: {
						id: crypto.getRandomValues(new Uint8Array(32)),
						name: "grant-test",
						displayName: "Grant test account",
					},
					pubKeyCredParams: [{ type: "public-key", alg: -7 }],
					authenticatorSelection: { residentKey: "required", userVerification: "required" },
					extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
				},
			})) as PublicKeyCredential;
			return {
				id: credential.id,
				spki: [
					...new Uint8Array(
						(credential.response as AuthenticatorAttestationResponse).getPublicKey()!,
					),
				],
				prfEnabled: (credential.getClientExtensionResults() as { prf?: { enabled?: boolean } }).prf
					?.enabled,
			};
		});
		expect(rootCredential.prfEnabled).toBe(true);
		const credentialId = rootCredential.id;
		expect(credentialCreations).toBe(1);
		const publicKeyObject = createPublicKey({
			key: Buffer.from(rootCredential.spki),
			format: "der",
			type: "spki",
		});
		const jwk = publicKeyObject.export({ format: "jwk" });
		const x = Buffer.from(jwk.x!, "base64url"),
			y = Buffer.from(jwk.y!, "base64url");
		const publicKey = Uint8Array.of(2 | (y[31]! & 1), ...x);
		const domain = new Uint8Array(
			createHash("sha256")
				.update(`grant-browser:${origin}:${wallet.publicKey.toBase58()}`)
				.digest(),
		);
		async function requestNativeAssertion(pinnedId: string, challenge: Uint8Array) {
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
				{ bytes: [...challenge], id: pinnedId },
			);
			return {
				authenticatorData: Uint8Array.from(assertion.authenticatorData),
				clientDataJSON: Uint8Array.from(assertion.clientDataJSON),
				signature: Uint8Array.from(assertion.signature),
			};
		}
		const root = await createPasskeyWalletClient({
			rpcUrl,
			programAddress,
			genesisHash,
			payer,
			wallet,
			domain,
			rpId: "localhost",
			origin,
			allowedOrigins: [origin],
			publicKey,
			algorithm: PasskeyWalletAlgorithm.Es256,
			transactionVersion: 1,
			requestAssertion: ({ challenge }) => requestNativeAssertion(credentialId, challenge),
		});
		await root.initialize();
		const rootActivationSignature = await root.activate();
		expect(rootActivationSignature).toBeTruthy();
		await fund(new PublicKey(root.vaultAddress), 2_000_000_000);
		const chainState = {
			version: 1,
			algorithm: PasskeyWalletAlgorithm.Es256,
			programAddress,
			genesisHash,
			rpcUrl,
			domain: Buffer.from(domain).toString("base64"),
			payerAddress: payer.publicKey.toBase58(),
			walletAddress: root.walletStateAddress,
			vaultAddress: root.vaultAddress,
			walletSecretBase64: Buffer.from(wallet.secretKey).toString("base64"),
			rawPublicKeyBase64: Buffer.from(publicKey).toString("base64"),
			rpId: "localhost",
			origins: [origin],
			transactions: [],
		} satisfies AccountWalletChainState;
		const readAccountGrants = () =>
			readAccountWalletPermissions(connection, chainState, 15_000, { rpcUrl, genesisHash });
		const publicWallet = {
			accountId: identity.id,
			passkeyId: "native-root",
			credentialId,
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
		let authenticated = false;
		let authenticationChallenge = "",
			connectChallenge = "";
		let authenticationVerifications = 0,
			connectionVerifications = 0;
		const accountCalls: string[] = [];
		function checkAssertion(response: NativeAssertionJSON, challenge: string) {
			expect(response.id).toBe(credentialId);
			expect(response.type).toBe("public-key");
			const data = Buffer.from(response.response.clientDataJSON, "base64url");
			expect(JSON.parse(data.toString())).toMatchObject({
				type: "webauthn.get",
				challenge,
				origin,
			});
			const auth = Buffer.from(response.response.authenticatorData, "base64url");
			expect(auth.subarray(0, 32)).toEqual(createHash("sha256").update("localhost").digest());
			expect(auth[32]! & 5).toBe(5);
			expect(
				verify(
					"sha256",
					Buffer.concat([auth, createHash("sha256").update(data).digest()]),
					publicKeyObject,
					Buffer.from(response.response.signature, "base64url"),
				),
			).toBe(true);
		}
		const options = (challenge: string) => ({
			challenge,
			rpId: "localhost",
			allowCredentials: [{ type: "public-key", id: credentialId }],
			userVerification: "required",
		});
		await context.route("**/api/v1/account/**", async (route) => {
			const url = new URL(route.request().url());
			const path = url.pathname.replace("/api/v1/account/", "");
			accountCalls.push(path);
			if (path === "session")
				return route.fulfill({
					json: {
						expiresAt: authenticated ? Date.UTC(2099, 0, 1) : null,
						user: authenticated ? identity : null,
					},
				});
			if (path === "passkey/authentication-options") {
				authenticationChallenge = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
					"base64url",
				);
				return route.fulfill({ json: options(authenticationChallenge) });
			}
			if (path === "passkey/authentication-verify") {
				checkAssertion(route.request().postDataJSON().response, authenticationChallenge);
				authenticationVerifications += 1;
				authenticated = true;
				return route.fulfill({ json: { verified: true } });
			}
			if (path === "passkeys")
				return route.fulfill({
					json: [
						{ id: publicWallet.passkeyId, credentialId, algorithm: PasskeyWalletAlgorithm.Es256 },
					],
				});
			if (path === "wallet")
				return route.fulfill({ json: { status: "ready", wallet: publicWallet } });
			if (path === "wallet/grants") {
				expect(authenticated).toBe(true);
				expect(url.searchParams.get("expectedAccountId")).toBe(identity.id);
				expect(url.searchParams.get("displayMetadata")).toBe("none");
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
				expect(route.request().postDataJSON().expectedAccountId).toBe(identity.id);
				connectChallenge = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
					"base64url",
				);
				return route.fulfill({
					json: { operationId: "native-connection", publicKey: options(connectChallenge) },
				});
			}
			if (path === "wallet/connect") {
				checkAssertion(route.request().postDataJSON().response, connectChallenge);
				connectionVerifications += 1;
				return route.fulfill({ json: { status: "ready", wallet: publicWallet } });
			}
			if (path === "wallet/balance")
				return route.fulfill({
					json: {
						address: root.vaultAddress,
						lamports: String(await connection.getBalance(new PublicKey(root.vaultAddress))),
						network: "localnet",
					},
				});
			if (path === "wallet/send") return route.fulfill({ json: { status: "none" } });
			throw new Error(`Unexpected account API fixture request: ${path}`);
		});
		const submittedTags: number[] = [];
		const submittedVersions: number[] = [];
		const liveSponsor = process.env.PROGRAM_GRANTS_LIVE_SPONSOR === "true";
		const sponsorAddress = liveSponsor
			? await fetch("http://127.0.0.1:8082/sponsorship", {
					method: "POST",
					headers: { "content-type": "application/json", "x-vegakey-network": "localnet" },
					body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getPayerSigner" }),
					signal: AbortSignal.timeout(5_000),
				})
					.then((response) => response.json())
					.then((response) => response.result.signer_address as string)
			: payer.publicKey.toBase58();
		// Represents the deployment's already funded private signer. Its key never reaches the page.
		const sponsorPolicy: SponsorPolicy = {
			programAddress,
			signerAddress: sponsorAddress,
			rent: Object.fromEntries(
				await Promise.all(
					[64, 128, 1440, 1536, 8208, 20928].map(async (size) => [
						size,
						Number(await connection.getMinimumBalanceForRentExemption(size)),
					]),
				),
			) as SponsorPolicy["rent"],
		};
		await context.route("**/__vegakey/localnet/sponsorship", async (route) => {
			if (liveSponsor) return route.continue();
			const request = route.request().postDataJSON();
			let result;
			if (request.method === "getPayerSigner") {
				result = {
					signer_address: payer.publicKey.toBase58(),
					payment_address: payer.publicKey.toBase58(),
				};
			} else {
				expect(request.method).toBe("signTransaction");
				validateSponsoredTransaction(request.params.transaction, sponsorPolicy);
				const transaction = VersionedTransaction.deserialize(
					Buffer.from(request.params.transaction, "base64"),
				);
				await transaction.sign([payer]);
				result = {
					signer_pubkey: payer.publicKey.toBase58(),
					signed_transaction: Buffer.from(transaction.serialize()).toString("base64"),
				};
			}
			await route.fulfill({ json: { jsonrpc: "2.0", id: request.id, result } });
		});
		let allowActivation!: () => void;
		const activationAllowed = new Promise<void>((resolve) => {
			allowActivation = resolve;
		});
		let activationWaiting = false;
		// Observe real signed wire and pause one broadcast to check the UI's ownership.
		// All RPC requests, simulations and broadcasts still reach the real validator.
		await context.route("**/__vegakey/localnet/rpc", async (route) => {
			const request = route.request().postDataJSON();
			// The separate sample wallet can fund its vault in the background.
			// The deployment's fee payer must never be funded by the browser.
			if (request.method === "requestAirdrop") expect(request.params[0]).not.toBe(sponsorAddress);
			if (request.method === "sendTransaction") {
				const wire = Buffer.from(request.params[0], "base64");
				expect(wire.length).toBeLessThanOrEqual(4096);
				const transaction = VersionedTransaction.deserialize(wire);
				expect(transaction.message.version).toBe(1);
				if (transaction.message.version !== 1) throw new Error("Expected a v1 transaction");
				expect(transaction.message.transactionConfig).toMatchObject({
					computeUnitLimit: 1_400_000,
					loadedAccountsDataSizeLimit: 64 * 1024 * 1024,
					priorityFeeLamports: 0n,
				});
				submittedVersions.push(transaction.message.version);
				for (const instruction of transaction.message.compiledInstructions) {
					if (
						transaction.message.staticAccountKeys[instruction.programIdIndex]!.toBase58() !==
						programAddress
					)
						continue;
					const tag = instruction.data[0]! & 0x7f;
					if (tag === 15) {
						expect(
							assertions -
								beforeApprove -
								(connectionVerifications - connectionsBeforeApprove) -
								(prfObservations.length - prfBeforeApprove),
							"ML-DSA key preparation must follow the grant's native root assertion",
						).toBeGreaterThanOrEqual(1);
					}
					submittedTags.push(tag);
					if (tag === 14) {
						activationWaiting = true;
						await activationAllowed;
					}
				}
			}
			await route.continue();
		});
		const beforeSignIn = assertions;
		await page.goto(
			`/?experience=sign-in-review&permission=sol-budget&signing=${algorithm}&keySource=burner&transactionLimit=1&emailEnabled=false`,
		);
		await page.getByRole("button", { name: "Open sign in in this page", exact: true }).click();
		const dialog = page.getByRole("dialog", { name: "Account preview", exact: true });
		async function reviewReady() {
			const alert = dialog.getByRole("alert");
			if (await alert.isVisible()) return alert.innerText();
			const signIn = dialog.getByRole("button", { name: "Continue with passkey", exact: true });
			return (await signIn.isEnabled().catch(() => false)) ? "ready" : "loading";
		}
		await expect.poll(reviewReady, { timeout: 20_000 }).not.toBe("loading");
		const review = await reviewReady();
		if (review !== "ready") {
			await attachApprovalSnapshot(review);
			throw new Error(`Grant review could not load: ${review}`);
		}
		const existingPasskey = dialog.getByRole("button", {
			name: "Use an existing passkey",
			exact: true,
		});
		await expect(existingPasskey).toHaveCount(0);
		await expect(
			dialog.getByRole("button", { name: "Create a new account", exact: true }),
		).toHaveCount(0);
		await dialog.getByRole("button", { name: "Continue with passkey", exact: true }).click();
		await expect(dialog).not.toBeVisible();
		expect(authenticationVerifications).toBe(1);
		expect(assertions).toBe(beforeSignIn + 1);
		expect(connectionVerifications).toBe(0);
		expect(submittedTags).not.toContain(18);
		await page.getByRole("button", { name: "Permissions", exact: true }).click();
		await page.getByRole("button", { name: "Create grant", exact: true }).click();
		await expect(dialog.getByRole("heading", { name: "Authorize this app" })).toBeVisible();
		let beforeApprove = assertions;
		let connectionsBeforeApprove = connectionVerifications;
		let prfBeforeApprove = prfObservations.length;
		let approvalStartedAt = 0;
		const nativePromptLatencyMs: number[] = [];
		cdp.on("WebAuthn.credentialAsserted", () => {
			if (approvalStartedAt) {
				nativePromptLatencyMs.push(Date.now() - approvalStartedAt);
				approvalStartedAt = 0;
			}
		});
		let chainTimeReviews = 0;
		const expectedGrantAssertions = 1;
		const expectedPrfAssertions = 0;
		async function attachApprovalSnapshot(reason: string) {
			const snapshot = await readAccountGrants().catch((error: unknown) => ({
				error: String(error),
			}));
			const path = info.outputPath("localnet-approval-snapshot.json");
			await writeFile(
				path,
				JSON.stringify({ reason, submittedTags, assertions, snapshot }, null, 2),
			);
			await info.attach("localnet-approval-snapshot", {
				contentType: "application/json",
				path,
			});
		}
		async function approvalOutcome() {
			if (!(await dialog.isVisible())) return "closed";
			const alert = dialog.getByRole("alert");
			if (await alert.isVisible()) return alert.innerText();
			return activationWaiting ? "activating" : "pending";
		}
		async function waitForApprovalOutcome() {
			try {
				await expect.poll(approvalOutcome, { timeout: 150_000 }).not.toBe("pending");
				return await approvalOutcome();
			} catch (error) {
				await attachApprovalSnapshot(String(error));
				throw error;
			}
		}
		approvalStartedAt = Date.now();
		await dialog.getByRole("button", { name: "Approve", exact: true }).click();
		try {
			let outcome = await waitForApprovalOutcome();
			if (
				outcome ===
				"The network clock differs from this review. Review the chain expiry and approve again."
			) {
				chainTimeReviews += 1;
				// A corrected expiry needs another explicit approval before any delegate exists.
				expect(connectionVerifications - connectionsBeforeApprove).toBeLessThanOrEqual(1);
				expect(assertions).toBe(beforeApprove + connectionVerifications - connectionsBeforeApprove);
				expect(submittedTags).not.toContain(18);
				expect(submittedTags).not.toContain(15);
				expect(credentialCreations).toBe(1);
				expect(await root.listPermissionGrants()).toEqual([]);
				expect((await readAccountGrants()).grants).toEqual([]);
				beforeApprove = assertions;
				connectionsBeforeApprove = connectionVerifications;
				prfBeforeApprove = prfObservations.length;
				approvalStartedAt = Date.now();
				await dialog.getByRole("button", { name: "Approve", exact: true }).click();
				outcome = await waitForApprovalOutcome();
			}
			if (outcome !== "activating") {
				await attachApprovalSnapshot(outcome);
				throw new Error(`Grant approval did not reach activation: ${outcome}`);
			}
			await expect(dialog).toBeVisible();
			await expect(dialog.locator('[data-vegakey-account-completion="loading"]')).toBeVisible();
			await expect(
				dialog.locator("[inert] button").filter({ hasText: "Approving…" }),
			).toBeDisabled();
			const connectionsOnApprove = connectionVerifications - connectionsBeforeApprove;
			expect(connectionsOnApprove).toBeLessThanOrEqual(1);
			// Every enrollment needs the immutable native root, even if connection is already known.
			expect(prfObservations.length - prfBeforeApprove).toBe(expectedPrfAssertions);
			expect(assertions - (prfObservations.length - prfBeforeApprove)).toBe(
				beforeApprove + connectionsOnApprove + expectedGrantAssertions,
			);
			expect(submittedTags.filter((tag) => tag === 18 || tag === 14)).toEqual([18, 14]);
			expect(new Set(submittedVersions)).toEqual(new Set([1]));
		} finally {
			allowActivation();
		}
		activationWaiting = false;
		const finalOutcome = await waitForApprovalOutcome();
		if (finalOutcome !== "closed") {
			await attachApprovalSnapshot(finalOutcome);
			throw new Error(`Grant approval did not finish: ${finalOutcome}`);
		}
		// Simulate a browser closing after activation confirms but before it archives the request.
		const retainedPolicy = await page.evaluate(async () => {
			const db = await new Promise<IDBDatabase>((resolve, reject) => {
				const request = indexedDB.open("vegakey-playground-account-grants", 1);
				request.addEventListener("success", () => resolve(request.result), { once: true });
				request.addEventListener("error", () => reject(request.error), { once: true });
			});
			try {
				return await new Promise<number[]>((resolve, reject) => {
					const tx = db.transaction("wallets", "readwrite");
					const store = tx.objectStore("wallets");
					const request = store.openCursor();
					let policy: number[];
					request.addEventListener(
						"success",
						() => {
							const cursor = request.result!;
							const record = cursor.value as AccountGrantRecord;
							const [address, delegate] = Object.entries(record.completed)[0]!;
							record.ongoing = delegate;
							delete record.completed[address];
							policy = [...delegate.policy];
							cursor.update(record);
						},
						{ once: true },
					);
					tx.addEventListener("complete", () => resolve(policy), { once: true });
					tx.addEventListener("abort", () => reject(tx.error), { once: true });
					tx.addEventListener("error", () => reject(tx.error), { once: true });
				});
			} finally {
				db.close();
			}
		});
		await page.reload();
		// Restore the verified wallet display through the production read-only adapter.
		// Cookie identity alone does not populate the wallet display after a cold reload.
		await page.evaluate(async () => {
			const path = "/src/account-email-auth.ts";
			const { playgroundEmailAuth } = (await import(
				path
			)) as typeof import("../src/account-email-auth");
			const display = await playgroundEmailAuth.loadWalletDisplay({
				expectedNetwork: "localnet",
				signal: new AbortController().signal,
				refreshBalance: false,
			});
			if (!display) throw new Error("Expected the verified account wallet display");
		});
		await page.getByRole("button", { name: "Permissions", exact: true }).click();
		await expect(page.getByRole("button", { name: "Create grant", exact: true })).toBeEnabled();
		await page.getByRole("button", { name: "Create grant", exact: true }).click();
		await expect(dialog.getByRole("heading", { name: "Authorize this app" })).toBeVisible();
		await expect(dialog.getByRole("alert")).toContainText(
			"Review your saved grant’s original permissions",
		);
		await dialog.getByRole("button", { name: /^Permissions \(/ }).click();
		const retainedReview = page.getByRole("dialog", { name: "Requested permissions" });
		const retainedExpiry = decodePasskeyWalletPermissionPolicy(
			Uint8Array.from(retainedPolicy),
		).validUntil;
		const expiryLabel = await page.evaluate(
			(seconds) =>
				new Intl.DateTimeFormat(undefined, {
					dateStyle: "medium",
					timeStyle: "short",
				}).format(Number(seconds) * 1000),
			String(retainedExpiry),
		);
		await expect(retainedReview.getByText(expiryLabel, { exact: true })).toBeVisible();
		await expect(retainedReview.getByText("Expires", { exact: true })).toHaveCount(1);
		await page.keyboard.press("Escape");
		const beforeRecoveryTags = [...submittedTags];
		const beforeRecoveryAssertions = assertions;
		const beforeRecoveryPrf = prfObservations.length;
		await dialog.getByRole("button", { name: "Approve", exact: true }).click();
		await expect(dialog).not.toBeVisible();
		expect(submittedTags).toEqual(beforeRecoveryTags);
		expect(assertions).toBe(beforeRecoveryAssertions);
		expect(prfObservations.length).toBe(beforeRecoveryPrf);
		await page.reload();
		const saved = await page.evaluate(async () => {
			const db = await new Promise<IDBDatabase>((resolve, reject) => {
				const request = indexedDB.open("vegakey-playground-account-grants", 1);
				request.addEventListener("success", () => resolve(request.result), { once: true });
				request.addEventListener("error", () => reject(request.error), { once: true });
			});
			let scope = "";
			const records = await new Promise<AccountGrantRecord[]>((resolve, reject) => {
				const tx = db.transaction("wallets", "readonly");
				const store = tx.objectStore("wallets");
				const request = store.getAll();
				const keys = store.getAllKeys();
				tx.addEventListener(
					"complete",
					() => {
						if (typeof keys.result[0] !== "string") return reject(new Error("Missing grant scope"));
						scope = keys.result[0];
						resolve(request.result);
					},
					{ once: true },
				);
				tx.addEventListener("abort", () => reject(tx.error), { once: true });
				tx.addEventListener("error", () => reject(tx.error), { once: true });
			});
			db.close();
			const record = records[0];
			if (records.length !== 1 || !record || record.ongoing || record.intent)
				throw new Error("Expected one completed and reconciled grant");
			const delegates = Object.values(record.completed);
			if (delegates.length !== 1) throw new Error("Expected one retained delegate");
			const delegate = delegates[0]!;
			if (record.payerSecret || record.funding)
				throw new Error("Grant approval must not retain a browser fee payer");
			if (
				delegate.options.keySource !== "burner" ||
				delegate.credentialId ||
				!delegate.secretKey ||
				delegate.protection ||
				delegate.encryptedSecretKey
			)
				throw new Error("Expected explicit burner software custody");
			return {
				signerSecret: [...delegate.signerSecret],
				publicKey: [...delegate.publicKey],
				secretKey: [...delegate.secretKey!],
				scope,
				binding: record.binding,
				options: delegate.options,
				protection: null,
				encryptedSecretKey: null,
				credentialId: delegate.credentialId,
				policy: [...delegate.policy],
				enrollmentSignature: delegate.enrollmentSignature,
				activationSignature: delegate.activationSignature,
			};
		});
		const signerAddress = (
			await Keypair.fromSecretKey(Uint8Array.from(saved.signerSecret))
		).publicKey.toBase58();
		let rootFallbacks = 0;
		const delegateClient = await createPasskeyWalletClient({
			rpcUrl,
			programAddress,
			genesisHash,
			payer,
			wallet: new PublicKey(root.walletStateAddress),
			domain,
			rpId: "localhost",
			origin,
			allowedOrigins: [origin],
			publicKey,
			algorithm: PasskeyWalletAlgorithm.Es256,
			transactionVersion: 1,
			requestAssertion: async () => {
				rootFallbacks += 1;
				throw new Error("Delegate execution must not request the root");
			},
		});
		const grant = await delegateClient.getPermissionGrant({ signerAddress });
		expect(grant?.signer.status).toBe("active");
		expect(grant?.signer.algorithm).toBe(algorithm);
		expect(grant?.permission.status).toBe("active");
		expect(grant?.executable).toBe(true);
		expect(grant?.permission.remainingTransactions).toBe(1n);
		expect(grant?.permission.remainingInstructions).toBeNull();
		expect(grant?.permission.remainingNative).toBe(1_000_000_000n);
		const policy = decodePasskeyWalletPermissionPolicy(Uint8Array.from(saved.policy));
		expect(policy.mode).toBe("direct-transfers");
		expect(policy).toMatchObject({
			nativeSol: { kind: "capped", total: 1_000_000_000n },
			tokens: { kind: "none" },
			recipients: { kind: "any" },
		});
		expect(policy.maxTransactions).toBe(1n);
		expect(policy.version).toBe(3);
		expect(policy).not.toHaveProperty("maxInstructions");
		expect(grant?.permission.policyHash).toEqual(
			(await compilePasskeyWalletPermissionPolicy(policy)).hash,
		);
		expect(
			(await delegateClient.listPermissionGrants()).map((item) => item.signer.signerAddress),
		).toEqual([signerAddress]);
		const controlAccount = await connection.getAccountInfo(new PublicKey(grant!.controlAddress));
		expect(controlAccount?.owner.toBase58()).toBe(programAddress);
		const control = decodePasskeyWalletPermissionControl(controlAccount!.data);
		expect(new PublicKey(control.walletAddress).toBase58()).toBe(root.walletStateAddress);
		expect(control.epoch).toBe(grant!.permission.enrollmentEpoch);
		const accountActive = await readAccountGrants();
		expect(accountActive.grants).toHaveLength(1);
		expect(accountActive.grants[0]).toMatchObject({
			signerAddress,
			algorithm,
			status: "active",
			signerStatus: "active",
			grantStatus: "active",
			remainingTransactions: "1",
			remainingInstructions: null,
			remainingNative: "1000000000",
			policyHash: Buffer.from(grant!.permission.policyHash).toString("hex"),
		});
		for (const [signature, tag] of [
			[saved.enrollmentSignature, 18],
			[saved.activationSignature, 14],
		] as const) {
			expect(signature).toBeTruthy();
			const tx = await connection.getTransaction(signature!, {
				commitment: "confirmed",
				maxSupportedTransactionVersion: 1,
			});
			expect(tx?.meta?.err).toBeNull();
			expect(tx?.version).toBe(1);
			expect(
				tx?.transaction.message.compiledInstructions.some(
					(ix) =>
						(ix.data[0]! & 0x7f) === tag &&
						tx.transaction.message.staticAccountKeys[ix.programIdIndex]!.toBase58() ===
							programAddress,
				),
			).toBe(true);
		}
		// A saved grant must remain an explicit choice; owner spending is the default.
		await page.getByRole("button", { name: "Create transaction", exact: true }).click();
		const transactionDialog = page.getByRole("dialog", { name: "Create transaction", exact: true });
		const signingAccount = transactionDialog.getByRole("combobox", { name: "Signing account" });
		await expect(signingAccount).toContainText("Current passkey account · Owner approval");
		await signingAccount.click();
		await expect(transactionDialog.getByRole("option", { name: /Grant saved/ })).toHaveCount(1);
		await page.keyboard.press("Escape");
		await transactionDialog.getByRole("button", { name: "Close transaction", exact: true }).click();

		const signer: PasskeyWalletSignerConfiguration = {
			signerAddress,
			algorithm,
			publicKey: Uint8Array.from(saved.publicKey),
			...(saved.credentialId
				? {
						requestAssertion: ({ challenge }: { challenge: Uint8Array }) =>
							requestNativeAssertion(saved.credentialId!, challenge),
					}
				: {
						signAssertion: async (message: Uint8Array) =>
							Uint8Array.from(
								await page.evaluate(
									async ({
										saved: retainedDelegate,
										signerAddress: delegateAddress,
										rootCredentialId,
										origin: expectedOrigin,
										message: approvalBytes,
									}) => {
										const protectionPath = "/src/account-delegate-protection.ts";
										const credentialPath = "/src/account-program-grant-credential.ts";
										const { createDelegateUnlock } = (await import(
											protectionPath
										)) as typeof import("../src/account-delegate-protection");
										const { accountDelegateConfiguration } = (await import(
											credentialPath
										)) as typeof import("../src/account-program-grant-credential");
										const check = async () => {
											if (location.origin !== expectedOrigin)
												throw new Error("The execution origin changed");
										};
										const configuration = accountDelegateConfiguration({
											signerAddress: delegateAddress,
											saved: {
												options: retainedDelegate.options,
												signerSecret: Uint8Array.from(retainedDelegate.signerSecret),
												publicKey: Uint8Array.from(retainedDelegate.publicKey),
												policy: Uint8Array.from(retainedDelegate.policy),
												secretKey: Uint8Array.from(retainedDelegate.secretKey),
											},
											rpId: "localhost",
											origin: expectedOrigin,
											credentials: navigator.credentials,
											check,
											unlock: createDelegateUnlock({
												credentialId: rootCredentialId,
												rpId: "localhost",
												origin: expectedOrigin,
												scope: JSON.stringify([retainedDelegate.scope, retainedDelegate.binding]),
												credentials: navigator.credentials,
												check,
											}),
										});
										const signature = await configuration.signAssertion!(
											Uint8Array.from(approvalBytes),
										);
										if (!(signature instanceof Uint8Array))
											throw new Error("Expected a software signature");
										return [...signature];
									},
									{
										saved,
										signerAddress,
										rootCredentialId: credentialId,
										origin,
										message: [...message],
									},
								),
							),
					}),
		};
		const assertionsAfterApproval = assertions;
		const prfAfterApproval = prfObservations.length;
		const transfer = SystemProgram.transfer({
			fromPubkey: new PublicKey(root.vaultAddress),
			toPubkey: recipient.publicKey,
			lamports: 1n,
		});
		const recipientBefore = await connection.getBalance(recipient.publicKey);
		const executionSignature = await delegateClient.execute({
			authorization: { kind: "grant", proof: { kind: "signature", signer } },
			authority: root.vaultAddress,
			instructions: [transfer],
		});
		expect(await connection.getBalance(recipient.publicKey)).toBe(recipientBefore + 1n);
		const exhausted = await delegateClient.getPermissionGrant({ signerAddress });
		expect(exhausted?.permission.remainingTransactions).toBe(0n);
		expect(exhausted?.permission.remainingInstructions).toBeNull();
		expect(exhausted?.permission.remainingNative).toBe(999_999_999n);
		expect(exhausted?.executable).toBe(false);
		const accountExhausted = await readAccountGrants();
		expect(accountExhausted.grants).toHaveLength(1);
		expect(accountExhausted.grants[0]).toMatchObject({
			signerAddress,
			algorithm,
			status: "exhausted",
			remainingTransactions: "0",
			remainingInstructions: null,
			remainingNative: "999999999",
			policyHash: accountActive.grants[0]!.policyHash,
		});
		await expect(
			delegateClient.execute({
				authorization: { kind: "grant", proof: { kind: "signature", signer } },
				authority: root.vaultAddress,
				instructions: [transfer],
			}),
		).rejects.toThrow(/exhausted/i);
		expect(await connection.getBalance(recipient.publicKey)).toBe(recipientBefore + 1n);
		expect(rootFallbacks).toBe(0);
		expect(assertions).toBe(assertionsAfterApproval);
		expect(prfObservations.length - prfAfterApproval).toBe(0);
		expect(credentialCreations).toBe(1);
		for (const observation of prfObservations)
			expect(observation).toEqual({ credentialId, bytes: 32 });
		expect(accountCalls.filter((path) => path === "wallet/connect")).toHaveLength(
			connectionVerifications,
		);
		expect(accountCalls.filter((path) => path === "wallet/connect-options")).toHaveLength(
			connectionVerifications,
		);
		const evidence = JSON.stringify(
			{
				algorithm,
				genesisHash,
				programAddress,
				programSha256,
				walletAddress: root.walletStateAddress,
				vault: root.vaultAddress,
				signerAddress,
				policyAddress: grant!.policyAddress,
				controlAddress: grant!.controlAddress,
				rootActivationSignature,
				enrollmentSignature: saved.enrollmentSignature,
				activationSignature: saved.activationSignature,
				executionSignature,
				nativeAssertionsOnApprove: assertionsAfterApproval - beforeApprove,
				grantAssertionsOnApprove:
					assertionsAfterApproval -
					beforeApprove -
					(prfAfterApproval - prfBeforeApprove) -
					(connectionVerifications - connectionsBeforeApprove),
				prfUnlocksOnApprove: prfAfterApproval - prfBeforeApprove,
				prfUnlocksOnExecution: prfObservations.length - prfAfterApproval,
				prfEnabled: rootCredential.prfEnabled,
				burnerSoftwareStorage: true,
				nativePromptLatencyMs,
				chainTimeReviews,
				submittedVersions,
				connectionVerifications,
				nativeAssertionsOnExecution: assertions - assertionsAfterApproval,
				remainingTransactions: "0",
				remainingNative: "999999999",
				recipientDelta: "1",
				rootFallbacks,
				activeAccountSnapshot: accountActive,
				exhaustedAccountSnapshot: accountExhausted,
			},
			null,
			2,
		);
		const evidencePath = info.outputPath("localnet-grant-evidence.json");
		await writeFile(evidencePath, evidence);
		await info.attach("localnet-grant-evidence", {
			contentType: "application/json",
			path: evidencePath,
		});

		// Exercise the portal's concrete server revoker with the real root and program.
		// The route tests separately prove cookie identity and durable database boundaries.
		const revokeState = { ...chainState };
		const revokeConfig = {
			rpcUrl,
			programAddress,
			genesisHash,
			domain: chainState.domain,
			payer,
			rpcTimeoutMs: 15_000,
		};
		const revoker = createAccountWalletSend(revokeConfig);
		const target = accountExhausted.grants[0]!;
		const preparedRevoke = await revoker.prepareRevoke!(revokeState, {
			origin,
			signerAddress: target.signerAddress,
			policyAddress: target.policyAddress,
			grantId: target.grantId,
			policyHash: target.policyHash,
		});
		const beforeRevoke = assertions;
		const revokeProof = await requestNativeAssertion(
			credentialId,
			Buffer.from(preparedRevoke.challenge, "base64url"),
		);
		let retained = structuredClone(preparedRevoke.intent);
		const revokeResult = await revoker.executeRevoke!(
			revokeState,
			retained,
			{
				id: credentialId,
				rawId: credentialId,
				type: "public-key",
				clientExtensionResults: {},
				response: {
					authenticatorData: Buffer.from(revokeProof.authenticatorData).toString("base64url"),
					clientDataJSON: Buffer.from(revokeProof.clientDataJSON).toString("base64url"),
					signature: Buffer.from(revokeProof.signature).toString("base64url"),
				},
			},
			async (next) => {
				retained = structuredClone(next) as typeof retained;
			},
		);
		expect(retained.journal).toHaveLength(1);
		// Reconstruct the driver from the retained wire instead of relying on in-memory finality.
		const recovered = createAccountWalletSend(revokeConfig);
		let finalized = revokeResult;
		await expect
			.poll(async () => {
				finalized = await recovered.reconcileRevoke!(revokeState, retained);
				return finalized.status;
			})
			.toBe("confirmed");
		expect(finalized.signature).toBe(retained.journal[0]!.transaction.signature);
		expect(BigInt(finalized.snapshot!.observedSlot)).toBeGreaterThanOrEqual(
			BigInt(finalized.finalizedSlot!),
		);
		expect(
			finalized.snapshot!.grants.find((row) => row.signerAddress === signerAddress),
		).toMatchObject({
			signerStatus: "revoked",
			grantStatus: "revoked",
			status: "revoked",
		});
		expect(assertions - beforeRevoke).toBe(1);
		await info.attach("native-grant-revocation", {
			contentType: "application/json",
			body: JSON.stringify({
				algorithm,
				signerAddress,
				signature: finalized.signature,
				finalizedSlot: finalized.finalizedSlot,
				nativeAssertions: assertions - beforeRevoke,
			}),
		});
	});
}
