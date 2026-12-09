// Resolve the verifier from the SDK dependency that owns the Winternitz implementation.
import {
	Signature,
	VerifyingKey,
} from "../../../packages/sdk/node_modules/@blueshift-gg/solana-winternitz/dist/src/index.js";
import { createHash, createPublicKey, verify } from "node:crypto";
import { falcon512padded } from "@noble/post-quantum/falcon.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { PasskeyWalletAlgorithm } from "../../../packages/sdk/src/passkey-wallet";

// The historical filename is retained by the program-grants runner. These cases
// recover historical encrypted delegates with Chromium PRF; new grants use SDK custody.
type NativePrfAssertion = {
	credentialId: string;
	prfBytes: number;
	authenticatorData: number[];
	clientDataJSON: number[];
	signature: number[];
};

async function nativePrfRoot(page: Page, context: BrowserContext) {
	const assertions: NativePrfAssertion[] = [];
	const creations: string[] = [];
	await page.exposeFunction("recordPrfAssertion", (value: NativePrfAssertion) =>
		assertions.push(value),
	);
	await page.exposeFunction("recordCredentialCreation", () => creations.push("create"));
	await page.addInitScript(() => {
		const observer = window as unknown as {
			recordPrfAssertion(value: NativePrfAssertion): Promise<void>;
			recordCredentialCreation(): Promise<void>;
		};
		const create = navigator.credentials.create.bind(navigator.credentials);
		navigator.credentials.create = async (options) => {
			await observer.recordCredentialCreation();
			return create(options);
		};
		const get = navigator.credentials.get.bind(navigator.credentials);
		navigator.credentials.get = async (options) => {
			const result = await get(options);
			if (options?.publicKey?.extensions && "prf" in options.publicKey.extensions && result) {
				const credential = result as PublicKeyCredential;
				const response = credential.response as AuthenticatorAssertionResponse;
				const output = credential.getClientExtensionResults() as {
					prf?: { results?: { first?: ArrayBuffer } };
				};
				await observer.recordPrfAssertion({
					credentialId: credential.id,
					prfBytes: output.prf?.results?.first?.byteLength ?? 0,
					authenticatorData: [...new Uint8Array(response.authenticatorData)],
					clientDataJSON: [...new Uint8Array(response.clientDataJSON)],
					signature: [...new Uint8Array(response.signature)],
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
	const added: string[] = [];
	cdp.on("WebAuthn.credentialAdded", ({ credential }) => added.push(credential.credentialId));
	const root = await page.evaluate(async () => {
		const credential = (await navigator.credentials.create({
			publicKey: {
				challenge: crypto.getRandomValues(new Uint8Array(32)),
				rp: { id: "localhost", name: "PRF delegate lifecycle" },
				user: { id: crypto.getRandomValues(new Uint8Array(32)), name: "root", displayName: "Root" },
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
	expect(root.prfEnabled).toBe(true);
	expect(creations).toEqual(["create"]);
	expect(added).toHaveLength(1);
	return { assertions, creations, added, root, cdp, authenticatorId };
}

function verifyWinternitz(proof: Uint8Array, message: Uint8Array, publicKey: Uint8Array) {
	const domain = new TextEncoder().encode("vegakey-winternitz-delegate-v1");
	const preimage = new Uint8Array(domain.length + message.length + 41);
	preimage.set(domain);
	preimage.set(message, domain.length);
	preimage.set(proof.subarray(0, 41), domain.length + message.length);
	VerifyingKey.fromBytes(publicKey).verify(
		new Uint8Array(createHash("sha256").update(preimage).digest()),
		Signature.fromBytes(proof.subarray(41)),
	);
}

test("PRF-enabled ES256 root requires a trusted grant scope before creating software keys", async ({
	page,
	context,
}) => {
	const native = await nativePrfRoot(page, context);
	const failures = await page.evaluate(async () => {
		const path = "/src/account-program-grant-credential.ts";
		const { createAccountDelegate } = (await import(
			path
		)) as typeof import("../src/account-program-grant-credential");
		const errors: string[] = [];
		for (const algorithm of [
			"ml-dsa-44",
			"falcon-512",
			"winternitz",
			"es256",
		] as PasskeyWalletAlgorithm[]) {
			try {
				await createAccountDelegate(
					algorithm,
					"localhost",
					new AbortController().signal,
					navigator.credentials,
					undefined,
					async () => {
						throw new Error("Unexpected PRF unlock");
					},
					"prf",
				);
				errors.push("Unexpected delegate");
			} catch (error) {
				errors.push(error instanceof Error ? error.message : String(error));
			}
		}
		return errors;
	});
	for (const error of failures) expect(error).toMatch(/unlock and grant scope/);
	expect(native.assertions).toEqual([]);
	expect(native.creations).toEqual(["create"]);
	expect(native.added).toHaveLength(1);
});

for (const algorithm of ["ml-dsa-44", "falcon-512", "winternitz"] as const) {
	test(`legacy encrypted ${algorithm} recovers after reload and verifies signing with the root credential`, async ({
		page,
		context,
	}, info) => {
		const native = await nativePrfRoot(page, context);
		const created = await page.evaluate(
			async ({ algorithm: signingAlgorithm, credentialId }) => {
				const credentialPath = "/src/account-program-grant-credential.ts";
				const storagePath = "/src/account-program-grant-storage.ts";
				const protectionPath = "/src/account-delegate-protection.ts";
				const { createAccountDelegate } = (await import(
					credentialPath
				)) as typeof import("../src/account-program-grant-credential");
				const { createAccountGrantStore, createProtectedWinternitzStore } = (await import(
					storagePath
				)) as typeof import("../src/account-program-grant-storage");
				const { createDelegateUnlock, createDelegateProtection, encryptDelegateSecret } =
					(await import(protectionPath)) as typeof import("../src/account-delegate-protection");
				const winternitzPath = "/src/account-delegate-winternitz.ts";
				const { encryptedWinternitzStore } = (await import(
					winternitzPath
				)) as typeof import("../src/account-delegate-winternitz");
				// Seed historical storage directly to verify the original custody format.
				const protection = createDelegateProtection();
				const wrappingKey = await createDelegateUnlock({
					credentialId,
					rpId: "localhost",
					origin: location.origin,
					scope: "prf-lifecycle",
					credentials: navigator.credentials,
					check: async () => {},
				})(protection);
				const records = new Map<
					string,
					import("@vegakey/sdk/passkey-wallet").WinternitzDelegateRecord
				>();
				const generated = await createAccountDelegate(
					signingAlgorithm as PasskeyWalletAlgorithm,
					"localhost",
					new AbortController().signal,
					navigator.credentials,
					{
						burnerStore: {
							read: async (handle) => records.get(handle) ?? null,
							create: async (handle, record) => {
								records.set(handle, record);
							},
							write: async (handle, record) => {
								records.set(handle, record);
							},
						},
					},
					undefined,
					"burner",
				);
				const key: Pick<
					import("../src/account-program-grant-storage").SavedAccountDelegate,
					"publicKey" | "protection" | "winternitzKeyHandle" | "encryptedSecretKey"
				> = {
					publicKey: generated.publicKey,
					protection,
				};
				if (generated.winternitzKeyHandle) {
					key.winternitzKeyHandle = generated.winternitzKeyHandle;
					await encryptedWinternitzStore(wrappingKey, async () => {}).create(
						generated.winternitzKeyHandle,
						records.get(generated.winternitzKeyHandle)!,
					);
				} else {
					key.encryptedSecretKey = await encryptDelegateSecret(
						wrappingKey,
						generated.secretKey!,
						JSON.stringify([
							"delegate-secret-v1",
							signingAlgorithm,
							btoa(String.fromCharCode(...generated.publicKey)),
						]),
					);
					generated.secretKey!.fill(0);
				}
				await createAccountGrantStore().write("prf-lifecycle", {
					version: 1,
					binding: "prf-lifecycle",
					completed: {
						delegate: {
							...key,
							options: {
								signing: signingAlgorithm as PasskeyWalletAlgorithm,
								keySource: "prf",
								permission: "identity",
								duration: "1h",
								transactionLimit: "10",
							},
							policy: new Uint8Array(),
							signerSecret: new Uint8Array(64),
						},
					},
				});
				const journal = key.winternitzKeyHandle
					? await createProtectedWinternitzStore().read(key.winternitzKeyHandle)
					: undefined;
				return {
					publicKey: [...key.publicKey],
					fields: Object.keys(key).toSorted(),
					journalFields: journal && Object.keys(journal).toSorted(),
					ciphertextBytes: (key.encryptedSecretKey ?? journal)?.ciphertext.length,
				};
			},
			{ algorithm, credentialId: native.root.id },
		);
		expect(created.fields).toEqual(
			algorithm === "winternitz"
				? ["protection", "publicKey", "winternitzKeyHandle"]
				: ["encryptedSecretKey", "protection", "publicKey"],
		);
		expect(created.ciphertextBytes).toBeGreaterThan(16);
		if (algorithm === "winternitz")
			expect(created.journalFields).toEqual(["ciphertext", "iv", "version"]);
		expect(native.assertions).toHaveLength(1);
		await page.reload();
		const restored = await page.evaluate(
			async ({ credentialId, algorithm: signingAlgorithm }) => {
				const credentialPath = "/src/account-program-grant-credential.ts";
				const storagePath = "/src/account-program-grant-storage.ts";
				const protectionPath = "/src/account-delegate-protection.ts";
				const { accountDelegateConfiguration } = (await import(
					credentialPath
				)) as typeof import("../src/account-program-grant-credential");
				const { createAccountGrantStore, createProtectedWinternitzStore } = (await import(
					storagePath
				)) as typeof import("../src/account-program-grant-storage");
				const { createDelegateUnlock } = (await import(
					protectionPath
				)) as typeof import("../src/account-delegate-protection");
				const saved = (await createAccountGrantStore().read("prf-lifecycle"))!.completed.delegate!;
				const configuration = accountDelegateConfiguration({
					saved,
					signerAddress: "11111111111111111111111111111111",
					rpId: "localhost",
					origin: location.origin,
					credentials: navigator.credentials,
					check: async () => {},
					getCurrentPublicKey: async () => saved.publicKey,
					unlock: createDelegateUnlock({
						credentialId,
						rpId: "localhost",
						origin: location.origin,
						scope: "prf-lifecycle",
						credentials: navigator.credentials,
						check: async () => {},
					}),
				});
				if (!configuration.signAssertion || configuration.requestAssertion)
					throw new Error("Encrypted delegates must use software signing");
				const message = new Uint8Array(69).fill(7);
				const proof = await configuration.signAssertion(message, new AbortController().signal);
				if (!(proof instanceof Uint8Array)) throw new Error("Expected software proof");
				const journal = saved.winternitzKeyHandle
					? await createProtectedWinternitzStore().read(saved.winternitzKeyHandle)
					: undefined;
				return {
					publicKey: [...saved.publicKey],
					fields: Object.keys(saved).toSorted(),
					proof: [...proof],
					message: [...message],
					journalFields: journal && Object.keys(journal).toSorted(),
					signingAlgorithm,
				};
			},
			{ credentialId: native.root.id, algorithm },
		);
		expect(restored.publicKey).toEqual(created.publicKey);
		expect(restored.fields).not.toContain("secretKey");
		expect(restored.fields).not.toContain("credentialId");
		const message = Uint8Array.from(restored.message);
		const proof = Uint8Array.from(restored.proof);
		const publicKey = Uint8Array.from(restored.publicKey);
		if (algorithm === "winternitz") {
			expect(proof).toHaveLength(890);
			expect(() => verifyWinternitz(proof, message, publicKey)).not.toThrow();
			message[0] = message[0]! ^ 1;
			expect(() => verifyWinternitz(proof, message, publicKey)).toThrow();
			// Reload the pending journal, retry exactly, and refuse a different approval.
			await page.reload();
			const resumeWinternitz = (chainKeyBytes: number[], approvalByte: number, advance: boolean) =>
				page.evaluate(
					async ({ credentialId, currentPublicKey, messageByte, rotate }) => {
						const credentialPath = "/src/account-program-grant-credential.ts";
						const storagePath = "/src/account-program-grant-storage.ts";
						const protectionPath = "/src/account-delegate-protection.ts";
						const { accountDelegateConfiguration } = (await import(
							credentialPath
						)) as typeof import("../src/account-program-grant-credential");
						const { createAccountGrantStore } = (await import(
							storagePath
						)) as typeof import("../src/account-program-grant-storage");
						const { createDelegateUnlock } = (await import(
							protectionPath
						)) as typeof import("../src/account-delegate-protection");
						const saved = (await createAccountGrantStore().read("prf-lifecycle"))!.completed
							.delegate!;
						let chainPublicKey = Uint8Array.from(currentPublicKey);
						const configuration = accountDelegateConfiguration({
							saved,
							signerAddress: "11111111111111111111111111111111",
							rpId: "localhost",
							origin: location.origin,
							credentials: navigator.credentials,
							check: async () => {},
							getCurrentPublicKey: async () => chainPublicKey,
							unlock: createDelegateUnlock({
								credentialId,
								rpId: "localhost",
								origin: location.origin,
								scope: "prf-lifecycle",
								credentials: navigator.credentials,
								check: async () => {},
							}),
						});
						const repeated = await configuration.signAssertion!(
							new Uint8Array(69).fill(messageByte),
						);
						if (!(repeated instanceof Uint8Array)) throw new Error("Expected software proof");
						let refusal = "unexpected signature";
						try {
							await configuration.signAssertion!(new Uint8Array(69).fill(8));
						} catch (error) {
							refusal = String(error);
						}
						let advanced: number[] | undefined;
						if (rotate) {
							// This fixture models the validated chain accepting the first proof.
							// The SDK must promote the durable pending key before signing again.
							chainPublicKey = repeated.slice(0, 41);
							const next = await configuration.signAssertion!(new Uint8Array(69).fill(9));
							if (!(next instanceof Uint8Array)) throw new Error("Expected software proof");
							advanced = [...next];
						}
						return { repeated: [...repeated], refusal, advanced };
					},
					{
						credentialId: native.root.id,
						currentPublicKey: chainKeyBytes,
						messageByte: approvalByte,
						rotate: advance,
					},
				);
			const retry = await resumeWinternitz(created.publicKey, 7, true);
			expect(retry.repeated).toEqual(restored.proof);
			expect(retry.refusal).toMatch(/already approved a different message/);
			const advanced = Uint8Array.from(retry.advanced!);
			const rotatedKey = proof.slice(0, 41);
			expect(() =>
				verifyWinternitz(advanced, new Uint8Array(69).fill(9), rotatedKey),
			).not.toThrow();
			expect(() => verifyWinternitz(advanced, new Uint8Array(69).fill(9), publicKey)).toThrow();
			await page.reload();
			const rotatedRetry = await resumeWinternitz([...rotatedKey], 9, false);
			expect(rotatedRetry.repeated).toEqual(retry.advanced);
			expect(rotatedRetry.refusal).toMatch(/already approved a different message/);
		} else {
			const verifier = algorithm === "ml-dsa-44" ? ml_dsa44 : falcon512padded;
			expect(verifier.verify(proof, message, publicKey)).toBe(true);
			message[0] = message[0]! ^ 1;
			expect(verifier.verify(proof, message, publicKey)).toBe(false);
		}
		// Verify every genuine native root assertion using only registration's public SPKI.
		const rootPublicKey = createPublicKey({
			key: Buffer.from(native.root.spki),
			format: "der",
			type: "spki",
		});
		for (const assertion of native.assertions) {
			expect(assertion.credentialId).toBe(native.root.id);
			expect(assertion.prfBytes).toBe(32);
			const clientData = Buffer.from(assertion.clientDataJSON);
			expect(JSON.parse(clientData.toString()).origin).toBe(new URL(page.url()).origin);
			expect(
				verify(
					"sha256",
					Buffer.concat([
						Buffer.from(assertion.authenticatorData),
						createHash("sha256").update(clientData).digest(),
					]),
					rootPublicKey,
					Buffer.from(assertion.signature),
				),
			).toBe(true);
		}
		expect(native.creations).toEqual(["create"]);
		expect(native.added).toHaveLength(1);
		expect(native.assertions).toHaveLength(algorithm === "winternitz" ? 7 : 2);
		await info.attach("native-prf-lifecycle", {
			contentType: "application/json",
			body: JSON.stringify({
				algorithm,
				browser: context.browser()!.version(),
				credentialCreations: native.creations.length,
				authenticatorCredentialsAdded: native.added.length,
				rootAssertionSignaturesVerified: native.assertions.length,
				encryptedIndexedDbReload: true,
				delegateSignatureVerified: true,
				tamperedMessageRejected: true,
				boundary:
					"No on-chain enrollment or execution; Winternitz chain-key advancement is an explicit local fixture. Durable proofs are verified before and after rotation/reload.",
			}),
		});
	});
}

for (const algorithm of ["falcon-512", "ml-dsa-44", "winternitz"] as const) {
	test(`${algorithm} burner restores local software custody after reload and signs without WebAuthn or PRF`, async ({
		page,
	}, info) => {
		const credentialCalls: string[] = [];
		await page.exposeFunction("recordUnexpectedCredential", (operation: string) =>
			credentialCalls.push(operation),
		);
		await page.addInitScript(() => {
			for (const operation of ["create", "get"] as const) {
				navigator.credentials[operation] = async () => {
					await (
						window as unknown as { recordUnexpectedCredential(operation: string): Promise<void> }
					).recordUnexpectedCredential(operation);
					throw new Error("Burner custody must not request a browser credential or PRF");
				};
			}
		});
		await page.goto("/");
		const created = await page.evaluate(async (selectedAlgorithm) => {
			const credentialPath = "/src/account-program-grant-credential.ts";
			const storagePath = "/src/account-program-grant-storage.ts";
			const { createAccountDelegate } = (await import(
				credentialPath
			)) as typeof import("../src/account-program-grant-credential");
			const { createAccountGrantStore } = (await import(
				storagePath
			)) as typeof import("../src/account-program-grant-storage");
			const signing = selectedAlgorithm as PasskeyWalletAlgorithm;
			const key = await createAccountDelegate(
				signing,
				"localhost",
				new AbortController().signal,
				navigator.credentials,
				undefined,
				undefined,
				"burner",
			);
			await createAccountGrantStore().write("burner-custody-e2e", {
				version: 1,
				binding: "burner-custody-e2e",
				completed: {
					burner: {
						...key,
						options: {
							signing,
							keySource: "burner",
							permission: "identity",
							duration: "1h",
							transactionLimit: "10",
						},
						policy: new Uint8Array(),
						signerSecret: new Uint8Array(64),
					},
				},
			});
			return { publicKey: [...key.publicKey], fields: Object.keys(key).toSorted() };
		}, algorithm);
		expect(credentialCalls).toEqual([]);
		expect(created.fields).toEqual(
			algorithm === "winternitz"
				? ["publicKey", "winternitzKeyHandle"]
				: ["publicKey", "secretKey"],
		);
		await page.reload();
		const restored = await page.evaluate(async () => {
			const credentialPath = "/src/account-program-grant-credential.ts";
			const storagePath = "/src/account-program-grant-storage.ts";
			const { accountDelegateConfiguration } = (await import(
				credentialPath
			)) as typeof import("../src/account-program-grant-credential");
			const { createAccountGrantStore } = (await import(
				storagePath
			)) as typeof import("../src/account-program-grant-storage");
			const saved = (await createAccountGrantStore().read("burner-custody-e2e"))!.completed.burner!;
			let checks = 0;
			const configuration = accountDelegateConfiguration({
				saved,
				signerAddress: "11111111111111111111111111111111",
				rpId: "localhost",
				origin: location.origin,
				credentials: navigator.credentials,
				check: async () => {
					checks++;
				},
				getCurrentPublicKey: async () => saved.publicKey,
			});
			if (!configuration.signAssertion || configuration.requestAssertion)
				throw new Error("Burner must use software signAssertion");
			const message = new Uint8Array(69).fill(7);
			const signature = await configuration.signAssertion(message, new AbortController().signal);
			return {
				publicKey: [...saved.publicKey],
				signature: [...signature],
				message: [...message],
				checks,
				keySource: saved.options.keySource,
				credentialId: saved.credentialId,
				protection: saved.protection,
				encrypted: saved.encryptedSecretKey,
			};
		});
		expect(restored.publicKey).toEqual(created.publicKey);
		expect(restored.keySource).toBe("burner");
		expect(restored.credentialId).toBeUndefined();
		expect(restored.protection).toBeUndefined();
		expect(restored.encrypted).toBeUndefined();
		expect(restored.checks).toBeGreaterThanOrEqual(2);
		expect(credentialCalls).toEqual([]);
		const signature = Uint8Array.from(restored.signature);
		const message = Uint8Array.from(restored.message);
		if (algorithm === "winternitz") {
			expect(signature).toHaveLength(890);
		} else {
			const verifier = algorithm === "falcon-512" ? falcon512padded : ml_dsa44;
			expect(verifier.verify(signature, message, Uint8Array.from(restored.publicKey))).toBe(true);
			message[0] = message[0]! ^ 1;
			expect(verifier.verify(signature, message, Uint8Array.from(restored.publicKey))).toBe(false);
		}
		await info.attach("burner-custody-evidence", {
			contentType: "application/json",
			body: JSON.stringify({
				algorithm,
				publicKeyBytes: restored.publicKey.length,
				signatureBytes: signature.length,
				restoredAfterReload: true,
				credentialCalls,
				boundary:
					"Credential creation and durable restoration only; no owner enrollment or on-chain transaction in this test",
			}),
		});
	});
}
