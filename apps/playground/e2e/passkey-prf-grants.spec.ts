import { falcon512padded } from "@noble/post-quantum/falcon.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { createPublicKey, ECDH, verify } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
	PasskeyWalletAlgorithm,
	normalizePasskeyWalletEs256Signature,
} from "@vegakey/sdk/passkey-wallet";

const sdkKeysPath = `/@fs${fileURLToPath(
	new URL("../../../packages/sdk/src/passkey-wallet-keys.ts", import.meta.url),
)}`;
type GrantInput = { algorithm: PasskeyWalletAlgorithm; scope: string; sdkKeysPath: string };

type NativeObservation = { credentialId: string; prf: boolean; bytes: number };
type NativeRegistration = { credentialId: string; prf: boolean; enabled: boolean | null };

async function nativeRoot(page: Page, context: BrowserContext) {
	const observations: NativeObservation[] = [];
	const registrations: NativeRegistration[] = [];
	await page.exposeFunction("recordGrantPrf", (value: NativeObservation) => {
		observations.push(value);
	});
	await page.exposeFunction("recordGrantRegistration", (value: NativeRegistration) => {
		registrations.push(value);
	});
	// Observe native results without replacing credentials, extension results or PRF bytes.
	// Both observers survive reload, so a root fallback cannot escape the evidence.
	await page.addInitScript(() => {
		const get = navigator.credentials.get.bind(navigator.credentials);
		const create = navigator.credentials.create.bind(navigator.credentials);
		navigator.credentials.get = async (options) => {
			const result = await get(options);
			const credential = result as PublicKeyCredential | null;
			const output = credential?.getClientExtensionResults() as
				| { prf?: { results?: { first?: ArrayBuffer } } }
				| undefined;
			await (
				window as unknown as { recordGrantPrf(value: NativeObservation): Promise<void> }
			).recordGrantPrf({
				credentialId: credential?.id ?? "",
				prf: !!options?.publicKey?.extensions && "prf" in options.publicKey.extensions,
				bytes: output?.prf?.results?.first?.byteLength ?? 0,
			});
			return result;
		};
		navigator.credentials.create = async (options) => {
			const result = await create(options);
			const credential = result as PublicKeyCredential | null;
			const output = credential?.getClientExtensionResults() as
				| { prf?: { enabled?: boolean } }
				| undefined;
			await (
				window as unknown as {
					recordGrantRegistration(value: NativeRegistration): Promise<void>;
				}
			).recordGrantRegistration({
				credentialId: credential?.id ?? "",
				prf: !!options?.publicKey?.extensions && "prf" in options.publicKey.extensions,
				enabled: output?.prf?.enabled ?? null,
			});
			return result;
		};
	});
	await page.goto("/");
	const cdp = await context.newCDPSession(page);
	await cdp.send("WebAuthn.enable");
	const addAuthenticator = async (hasPrf: boolean, transport: "internal" | "usb" = "usb") => {
		const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
			options: {
				protocol: "ctap2",
				ctap2Version: "ctap2_1",
				transport,
				hasPrf,
				hasResidentKey: true,
				hasUserVerification: true,
				isUserVerified: true,
				automaticPresenceSimulation: true,
			},
		});
		return authenticatorId;
	};
	const rootAuthenticatorId = await addAuthenticator(false, "internal");
	const nativeEvents: {
		operation: "create" | "get";
		authenticatorId: string;
		credentialId: string;
	}[] = [];
	for (const [event, operation] of [
		["WebAuthn.credentialAdded", "create"],
		["WebAuthn.credentialAsserted", "get"],
	] as const) {
		cdp.on(event, ({ authenticatorId, credential }) => {
			nativeEvents.push({
				operation,
				authenticatorId,
				credentialId: Buffer.from(credential.credentialId, "base64").toString("base64url"),
			});
		});
	}
	const credential = await page.evaluate(async () => {
		const result = (await navigator.credentials.create({
			publicKey: {
				challenge: crypto.getRandomValues(new Uint8Array(32)),
				rp: { id: "localhost", name: "SDK grant PRF integration" },
				user: {
					id: crypto.getRandomValues(new Uint8Array(32)),
					name: "sdk-prf-wallet-root",
					displayName: "SDK wallet root without PRF",
				},
				pubKeyCredParams: [{ type: "public-key", alg: -7 }],
				authenticatorSelection: { residentKey: "required", userVerification: "required" },
				extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
			},
		})) as PublicKeyCredential;
		// Prove the root cannot return PRF output, rather than infer it from CDP options.
		await navigator.credentials.get({
			publicKey: {
				challenge: crypto.getRandomValues(new Uint8Array(32)),
				rpId: "localhost",
				allowCredentials: [{ type: "public-key", id: result.rawId }],
				userVerification: "required",
				extensions: {
					prf: { eval: { first: new Uint8Array(32).fill(7) } },
				} as AuthenticationExtensionsClientInputs,
			},
		});
		return { id: result.id };
	});
	expect(registrations).toEqual([{ credentialId: credential.id, prf: true, enabled: false }]);
	expect(observations).toEqual([{ credentialId: credential.id, prf: true, bytes: 0 }]);
	expect(nativeEvents).toEqual([
		{ operation: "create", authenticatorId: rootAuthenticatorId, credentialId: credential.id },
		{ operation: "get", authenticatorId: rootAuthenticatorId, credentialId: credential.id },
	]);
	// Only the root is present until this point. Disable it before adding the protector,
	// because Chromium routes registration to an available authenticator without an allow-list.
	await cdp.send("WebAuthn.setAutomaticPresenceSimulation", {
		authenticatorId: rootAuthenticatorId,
		enabled: false,
	});
	return {
		credential,
		observations,
		registrations,
		nativeEvents,
		rootAuthenticatorId,
		addAuthenticator,
	};
}

// Test setup only: make an existing discoverable credential available on the protector.
// The grant flow below must select it with get(), without registering a new passkey.
async function provisionProtector(page: Page) {
	return page.evaluate(async () => {
		const result = (await navigator.credentials.create({
			publicKey: {
				challenge: crypto.getRandomValues(new Uint8Array(32)),
				rp: { id: "localhost", name: "Existing protection passkey" },
				user: {
					id: crypto.getRandomValues(new Uint8Array(32)),
					name: "existing-protector",
					displayName: "Existing protection passkey",
				},
				pubKeyCredParams: [{ type: "public-key", alg: -7 }],
				authenticatorSelection: { residentKey: "required", userVerification: "required" },
				extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
			},
		})) as PublicKeyCredential;
		return result.id;
	});
}

// All runtime imports execute through Vite in Chromium; no Node crypto enters the browser.
async function createGrant(input: GrantInput) {
	const credentialPath = "/src/account-program-grant-credential.ts";
	const protectionPath = "/src/account-delegate-protection.ts";
	const storagePath = "/src/account-program-grant-storage.ts";
	const { createAccountDelegate, assertAccountDelegateCustody } = (await import(
		credentialPath
	)) as typeof import("../src/account-program-grant-credential");
	const { createDelegateUnlock } = (await import(
		protectionPath
	)) as typeof import("../src/account-delegate-protection");
	const { createAccountGrantStore, createProtectedWinternitzStore } = (await import(
		storagePath
	)) as typeof import("../src/account-program-grant-storage");
	const check = async () => {
		if (!input.scope) throw new Error("Expected a trusted grant scope");
	};
	const { selectPasskeyPrfBinding } = (await import(
		input.sdkKeysPath
	)) as typeof import("@vegakey/sdk/passkey-wallet/keys");
	const prfBinding = await selectPasskeyPrfBinding({
		rpId: "localhost",
		origin: location.origin,
		credentials: navigator.credentials,
		check,
	});
	const unlock = createDelegateUnlock({
		...prfBinding,
		scope: input.scope,
		credentials: navigator.credentials,
		check,
	});
	const keys = await createAccountDelegate(
		input.algorithm,
		"localhost",
		new AbortController().signal,
		navigator.credentials,
		{ store: createProtectedWinternitzStore() },
		unlock,
		"prf",
		{ scope: input.scope, check },
	);
	const saved: import("../src/account-program-grant-storage").SavedAccountDelegate = {
		options: {
			signing: input.algorithm,
			keySource: "prf",
			permission: "sol-recipient-budget",
			duration: "1h",
			transactionLimit: "10",
		},
		policy: new Uint8Array(),
		// Account allocation metadata, separate from the encrypted delegate signing key.
		signerSecret: new Uint8Array(64),
		...keys,
		prfBinding,
	};
	assertAccountDelegateCustody(saved);
	const store = createAccountGrantStore();
	await store.write(input.scope, {
		version: 1,
		binding: input.scope,
		completed: { grant: saved },
	});
	const persisted = (await store.read(input.scope))!.completed.grant!;
	const credential = persisted.prfCredential!;
	const journal = credential.winternitzKeyHandle
		? await createProtectedWinternitzStore().read(credential.winternitzKeyHandle)
		: undefined;
	return {
		prfBinding: persisted.prfBinding!,
		publicKey: Array.from(persisted.publicKey),
		savedFields: Object.keys(persisted).toSorted(),
		credentialFields: Object.keys(credential).toSorted(),
		version: credential.version,
		custody: credential.custody,
		algorithm: credential.algorithm,
		scope: credential.scope,
		publicKeysMatch: credential.publicKey.every(
			(byte, index) => byte === persisted.publicKey[index],
		),
		protectionFields: Object.keys(credential.protection).toSorted(),
		saltBytes: credential.protection.salt.length,
		envelopeFields: Object.keys(journal ?? credential.encryptedSecretKey ?? {}).toSorted(),
		ivBytes: (journal ?? credential.encryptedSecretKey)?.iv.length,
		ciphertextBytes: (journal ?? credential.encryptedSecretKey)?.ciphertext.length,
	};
}

async function signGrant(
	input: GrantInput & {
		message: number;
		chain?: number[];
		foreignScope?: boolean;
		corruptCiphertext?: boolean;
		foreignRp?: boolean;
		foreignOrigin?: boolean;
	},
) {
	const credentialPath = "/src/account-program-grant-credential.ts";
	const protectionPath = "/src/account-delegate-protection.ts";
	const storagePath = "/src/account-program-grant-storage.ts";
	const { accountDelegateConfiguration } = (await import(
		credentialPath
	)) as typeof import("../src/account-program-grant-credential");
	const { createDelegateUnlock } = (await import(
		protectionPath
	)) as typeof import("../src/account-delegate-protection");
	const { createAccountGrantStore, createProtectedWinternitzStore } = (await import(
		storagePath
	)) as typeof import("../src/account-program-grant-storage");
	const saved = (await createAccountGrantStore().read(input.scope))!.completed.grant!;
	const journalStore = createProtectedWinternitzStore();
	if (input.corruptCiphertext) saved.prfCredential!.encryptedSecretKey!.ciphertext[0]! ^= 1;
	if (input.foreignRp) saved.prfBinding = { ...saved.prfBinding!, rpId: "foreign.localhost" };
	if (input.foreignOrigin)
		saved.prfBinding = { ...saved.prfBinding!, origin: "https://foreign.localhost" };
	let checks = 0;
	const check = async () => {
		checks++;
	};
	const unlock = createDelegateUnlock({
		...saved.prfBinding!,
		scope: input.scope,
		credentials: navigator.credentials,
		check,
	});
	try {
		const configuration = accountDelegateConfiguration({
			saved,
			signerAddress: "sdk-prf-grant-record",
			rpId: "localhost",
			origin: location.origin,
			credentials: navigator.credentials,
			check,
			unlock,
			scope: input.foreignScope ? `${input.scope}:foreign` : input.scope,
			getCurrentPublicKey: async () => Uint8Array.from(input.chain ?? saved.publicKey),
			winternitz: { store: journalStore },
		});
		if (!configuration.signAssertion || configuration.requestAssertion)
			throw new Error("Expected SDK delegate signing without a native root assertion callback");
		const signature = await configuration.signAssertion(new Uint8Array(69).fill(input.message));
		const journal = saved.prfCredential!.winternitzKeyHandle
			? await journalStore.read(saved.prfCredential!.winternitzKeyHandle)
			: undefined;
		return {
			error: "",
			publicKey: Array.from(configuration.publicKey),
			signature: Array.from(signature),
			checks,
			journalFields: Object.keys(journal ?? {}).toSorted(),
			journalCiphertext: Array.from(journal?.ciphertext ?? []),
		};
	} catch (error) {
		return { error: error instanceof Error ? error.message || error.name : String(error) };
	}
}

function verifyStateless(
	algorithm: PasskeyWalletAlgorithm,
	key: number[],
	proof: number[],
	value: number,
) {
	const publicKey = Uint8Array.from(key);
	const signature = Uint8Array.from(proof);
	const message = new Uint8Array(69).fill(value);
	if (algorithm === PasskeyWalletAlgorithm.Falcon512) {
		expect(signature).toHaveLength(666);
		expect(falcon512padded.verify(signature, message, publicKey)).toBe(true);
	} else if (algorithm === PasskeyWalletAlgorithm.MlDsa44) {
		expect(signature).toHaveLength(2420);
		expect(ml_dsa44.verify(signature, message, publicKey)).toBe(true);
	} else {
		expect(normalizePasskeyWalletEs256Signature(signature)).toHaveLength(64);
		const uncompressed = ECDH.convertKey(
			publicKey,
			"prime256v1",
			undefined,
			undefined,
			"uncompressed",
		);
		const spki = Buffer.concat([
			Buffer.from("3059301306072a8648ce3d020106082a8648ce3d030107034200", "hex"),
			Buffer.from(uncompressed),
		]);
		expect(
			verify(
				"sha256",
				message,
				createPublicKey({ key: spki, format: "der", type: "spki" }),
				signature,
			),
		).toBe(true);
	}
}

for (const [algorithm, publicBytes, ciphertextBytes] of [
	[PasskeyWalletAlgorithm.Falcon512, 897, 1297],
	[PasskeyWalletAlgorithm.MlDsa44, 1312, 2576],
	[PasskeyWalletAlgorithm.Es256, 33, 48],
	[PasskeyWalletAlgorithm.Winternitz, 41, undefined],
] as const) {
	test(`native Chromium selects an existing PRF passkey for ${algorithm} with a non-PRF root`, async ({
		page,
		context,
	}, info) => {
		const native = await nativeRoot(page, context);
		const protectionAuthenticatorId = await native.addAuthenticator(true);
		const existingProtectorId = await provisionProtector(page);
		const input = {
			algorithm,
			sdkKeysPath,
			scope: `devnet:wallet:sdk-prf:${algorithm}`,
		};
		const persisted = await page.evaluate(createGrant, input);
		expect(persisted).toMatchObject({
			version: 1,
			custody: "passkey-prf",
			algorithm,
			scope: input.scope,
			publicKeysMatch: true,
			saltBytes: 32,
			ivBytes: 12,
			protectionFields: ["salt", "version"],
			envelopeFields: ["ciphertext", "iv", "version"],
			savedFields: [
				"options",
				"policy",
				"prfBinding",
				"prfCredential",
				"publicKey",
				"signerSecret",
			],
			credentialFields: [
				"algorithm",
				"custody",
				algorithm === PasskeyWalletAlgorithm.Winternitz
					? "winternitzKeyHandle"
					: "encryptedSecretKey",
				"protection",
				"publicKey",
				"scope",
				"version",
			].toSorted(),
		});
		expect(persisted.prfBinding).toMatchObject({
			version: 1,
			rpId: "localhost",
			origin: new URL(page.url()).origin,
		});
		expect(persisted.prfBinding.credentialId).not.toBe(native.credential.id);
		expect(persisted.prfBinding.credentialId).toBe(existingProtectorId);
		expect(native.registrations).toEqual([
			{ credentialId: native.credential.id, prf: true, enabled: false },
			{ credentialId: persisted.prfBinding.credentialId, prf: true, enabled: true },
		]);
		expect(persisted.publicKey).toHaveLength(publicBytes);
		if (ciphertextBytes) expect(persisted.ciphertextBytes).toBe(ciphertextBytes);
		else expect(persisted.ciphertextBytes).toBeGreaterThan(16);
		expect(native.observations).toHaveLength(3);
		const first = await page.evaluate(signGrant, { ...input, message: 1 });
		expect(first.error).toBe("");
		expect(first.publicKey).toEqual(persisted.publicKey);
		expect(first.checks).toBeGreaterThan(0);
		await page.reload();
		// Fresh module instances, unlock callback and IndexedDB connection; no in-memory key survives.
		const recovered = await page.evaluate(signGrant, { ...input, message: 1 });
		expect(recovered.error).toBe("");
		expect(recovered.publicKey).toEqual(persisted.publicKey);
		if (algorithm === PasskeyWalletAlgorithm.Winternitz) {
			expect(first.signature).toHaveLength(890);
			expect(recovered.signature).toEqual(first.signature);
			expect(recovered.journalFields).toEqual(["ciphertext", "iv", "version"]);
			expect(recovered.journalCiphertext).toEqual(first.journalCiphertext);
			const conflict = await page.evaluate(signGrant, { ...input, message: 2 });
			expect(conflict.error).toMatch(/different message/);
			// Simulate the chain confirming the first rotation, without needing a validator.
			const next = await page.evaluate(signGrant, {
				...input,
				message: 2,
				chain: first.signature!.slice(0, 41),
			});
			expect(next.error).toBe("");
			expect(next.signature).toHaveLength(890);
			expect(next.signature).not.toEqual(first.signature);
			await page.reload();
			const retry = await page.evaluate(signGrant, {
				...input,
				message: 2,
				chain: first.signature!.slice(0, 41),
			});
			expect(retry.error).toBe("");
			expect(retry.signature).toEqual(next.signature);
			expect(retry.journalCiphertext).toEqual(next.journalCiphertext);
		} else {
			verifyStateless(algorithm, persisted.publicKey, first.signature!, 1);
			verifyStateless(algorithm, persisted.publicKey, recovered.signature!, 1);
			const second = await page.evaluate(signGrant, { ...input, message: 2 });
			expect(second.error).toBe("");
			verifyStateless(algorithm, persisted.publicKey, second.signature!, 2);
			const corrupt = await page.evaluate(signGrant, {
				...input,
				message: 3,
				corruptCiphertext: true,
			});
			expect(corrupt.error).not.toBe("");
		}
		const prompts = native.observations.length - 1;
		for (const invalid of [{ foreignScope: true }, { foreignRp: true }, { foreignOrigin: true }]) {
			const rejected = await page.evaluate(signGrant, { ...input, message: 3, ...invalid });
			expect(rejected.error).toMatch(/scope|binding|relying party|origin/i);
			expect(native.observations).toHaveLength(prompts + 1);
		}
		expect(prompts).toBe(algorithm === PasskeyWalletAlgorithm.Winternitz ? 7 : 6);
		expect(native.observations.slice(1)).toEqual(
			Array.from({ length: prompts }, () => ({
				credentialId: persisted.prfBinding.credentialId,
				prf: true,
				bytes: 32,
			})),
		);
		expect(native.nativeEvents.slice(2)).toEqual([
			{
				operation: "create",
				authenticatorId: protectionAuthenticatorId,
				credentialId: persisted.prfBinding.credentialId,
			},
			...Array.from({ length: prompts }, () => ({
				operation: "get",
				authenticatorId: protectionAuthenticatorId,
				credentialId: persisted.prfBinding.credentialId,
			})),
		]);
		await info.attach("native-sdk-prf-grant-evidence", {
			contentType: "application/json",
			body: JSON.stringify({
				browser: await context.browser()!.version(),
				ctap2Version: "ctap2_1",
				root: { authenticatorId: native.rootAuthenticatorId, hasPrf: false },
				protector: { authenticatorId: protectionAuthenticatorId, hasPrf: true },
				registrations: native.registrations,
				nativeEvents: native.nativeEvents,
				algorithm,
				persisted,
				observations: native.observations,
				recoveredSignatureBytes: recovered.signature!.length,
			}),
		});
	});
}

test("native Chromium rejects an existing protector without PRF and never registers a replacement", async ({
	page,
	context,
}, info) => {
	const native = await nativeRoot(page, context);
	const protectionAuthenticatorId = await native.addAuthenticator(false);
	const existingProtectorId = await provisionProtector(page);
	const input = {
		algorithm: PasskeyWalletAlgorithm.Es256,
		scope: "devnet:wallet:sdk-prf:unsupported-protector",
		sdkKeysPath,
	};
	const error = await page.evaluate(createGrant, input).then(
		() => "unexpected grant",
		(cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
	);
	expect(error).toMatch(/PRF/i);
	const retained = await page.evaluate(async (scope) => {
		const storagePath = "/src/account-program-grant-storage.ts";
		const { createAccountGrantStore } = (await import(
			storagePath
		)) as typeof import("../src/account-program-grant-storage");
		return !!(await createAccountGrantStore().read(scope));
	}, input.scope);
	expect(retained).toBe(false);
	expect(native.registrations).toHaveLength(2);
	const protectionCredentialId = native.registrations[1]!.credentialId;
	expect(protectionCredentialId).not.toBe(native.credential.id);
	expect(protectionCredentialId).toBe(existingProtectorId);
	expect(native.registrations[1]).toEqual({
		credentialId: protectionCredentialId,
		prf: true,
		enabled: false,
	});
	// The real PRF probe fails before key generation or persistence; no replacement is created.
	expect(native.observations).toEqual([
		{ credentialId: native.credential.id, prf: true, bytes: 0 },
		{ credentialId: protectionCredentialId, prf: true, bytes: 0 },
	]);
	expect(native.nativeEvents.slice(2)).toEqual([
		{
			operation: "create",
			authenticatorId: protectionAuthenticatorId,
			credentialId: protectionCredentialId,
		},
		{
			operation: "get",
			authenticatorId: protectionAuthenticatorId,
			credentialId: protectionCredentialId,
		},
	]);
	await info.attach("native-unsupported-prf-protector-evidence", {
		contentType: "application/json",
		body: JSON.stringify({
			browser: await context.browser()!.version(),
			error,
			retained,
			registrations: native.registrations,
			nativeEvents: native.nativeEvents,
			observations: native.observations,
		}),
	});
});
