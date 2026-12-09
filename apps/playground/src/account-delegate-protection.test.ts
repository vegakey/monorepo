// @vitest-environment node
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createDelegateProtection,
	createDelegateUnlock,
	decryptDelegateSecret,
	encryptDelegateSecret,
	type DelegateProtection,
	type EncryptedDelegateSecret,
} from "./account-delegate-protection";

const encoder = new TextEncoder();
const origin = "https://playground.vegakey.test";
const rpId = "vegakey.test";
const credentialId = "AQIDBA";
const scope = `${origin}/account-1/program/wallet/vault/root`;
const context = `${scope}/delegate-1/secret`;
const secret = Uint8Array.of(8, 16, 24, 32);
const b64 = (value: Uint8Array) => Buffer.from(value).toString("base64url");

type MockAssertion = {
	id: string;
	type: string;
	rawId: ArrayBuffer;
	response: { authenticatorData: ArrayBuffer; clientDataJSON: ArrayBuffer };
	getClientExtensionResults(): unknown;
};

function fixture(
	options: {
		rootSecret?: number;
		credentialId?: string;
		rpId?: string;
		origin?: string;
		scope?: string;
		mutate?: (result: MockAssertion) => void;
		check?: () => Promise<void>;
		beforePrompt?: () => Promise<void>;
		afterPrompt?: () => Promise<void>;
	} = {},
) {
	const outputs: Uint8Array[] = [];
	const get = vi.fn(async (request?: CredentialRequestOptions) => {
		const publicKey = request!.publicKey!;
		const extension = publicKey.extensions as unknown as { prf: { eval: { first: Uint8Array } } };
		const prfKey = await crypto.subtle.importKey(
			"raw",
			new Uint8Array(32).fill(options.rootSecret ?? 7),
			{ name: "HMAC", hash: "SHA-256" },
			false,
			["sign"],
		);
		const output = new Uint8Array(
			await crypto.subtle.sign("HMAC", prfKey, new Uint8Array(extension.prf.eval.first)),
		);
		outputs.push(output);
		const auth = new Uint8Array(37);
		auth.set(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(publicKey.rpId))));
		auth[32] = 5;
		const id = publicKey.allowCredentials![0]!.id;
		const assertion: MockAssertion = {
			id: b64(new Uint8Array(id as ArrayBuffer)),
			type: "public-key",
			rawId: new Uint8Array(id as ArrayBuffer).buffer,
			response: {
				authenticatorData: auth.buffer,
				clientDataJSON: encoder.encode(
					JSON.stringify({
						type: "webauthn.get",
						challenge: b64(new Uint8Array(publicKey.challenge as ArrayBuffer)),
						origin: options.origin ?? origin,
						crossOrigin: false,
					}),
				).buffer,
			},
			getClientExtensionResults: () => ({ prf: { results: { first: output.buffer } } }),
		};
		options.mutate?.(assertion);
		return assertion as unknown as PublicKeyCredential;
	});
	const check = vi.fn(options.check ?? (async () => {}));
	const unlock = createDelegateUnlock({
		credentialId: options.credentialId ?? credentialId,
		rpId: options.rpId ?? rpId,
		origin: options.origin ?? origin,
		scope: options.scope ?? scope,
		credentials: { get },
		credentialTransports: ["internal", "hybrid"],
		check,
		...(options.beforePrompt ? { beforePrompt: options.beforePrompt } : {}),
		...(options.afterPrompt ? { afterPrompt: options.afterPrompt } : {}),
	});
	return { unlock, get, check, outputs };
}

function changeClient(assertion: MockAssertion, fields: Record<string, unknown>) {
	const client = JSON.parse(new TextDecoder().decode(assertion.response.clientDataJSON));
	assertion.response.clientDataJSON = encoder.encode(
		JSON.stringify({ ...client, ...fields }),
	).buffer;
}

beforeEach(() => vi.stubGlobal("crypto", webcrypto));
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("passkey protected delegate secrets", () => {
	it("unlocks after reload with the exact root and never caches a key or PRF output", async () => {
		const protection = createDelegateProtection();
		expect(protection).toEqual({ version: 1, salt: expect.any(Uint8Array) });
		expect(protection.salt).toHaveLength(32);
		expect(createDelegateProtection().salt).not.toEqual(protection.salt);
		const first = fixture();
		const key = await first.unlock(protection);
		expect(key.extractable).toBe(false);
		expect(key.algorithm).toEqual({ name: "AES-GCM", length: 256 });
		await expect(crypto.subtle.exportKey("raw", key)).rejects.toThrow();
		const envelope = await encryptDelegateSecret(key, secret, context);
		const reloaded = fixture();
		const restoredKey = await reloaded.unlock(structuredClone(protection));
		expect(await decryptDelegateSecret(restoredKey, structuredClone(envelope), context)).toEqual(
			secret,
		);
		expect(await first.unlock(protection)).not.toBe(key);
		expect(first.get).toHaveBeenCalledTimes(2);
		const request = first.get.mock.calls[0]![0]!;
		expect(request.publicKey).toMatchObject({
			rpId,
			userVerification: "required",
			hints: ["hybrid"],
			allowCredentials: [
				{ type: "public-key", id: Uint8Array.of(1, 2, 3, 4), transports: ["internal", "hybrid"] },
			],
		});
		expect(new Uint8Array(request.publicKey!.challenge as ArrayBuffer)).toHaveLength(32);
		expect(request.publicKey!.challenge).not.toEqual(
			first.get.mock.calls[1]![0]!.publicKey!.challenge,
		);
		for (const output of [...first.outputs, ...reloaded.outputs])
			expect(output).toEqual(new Uint8Array(32));
		expect(secret).toEqual(Uint8Array.of(8, 16, 24, 32));
	});

	it("binds signing challenges to the exact message and forwards cancellation", async () => {
		const f = fixture();
		const protection = createDelegateProtection();
		const signal = new AbortController().signal;
		await f.unlock(protection, signal, secret);
		await f.unlock(protection, signal, secret);
		await f.unlock(protection, signal, Uint8Array.of(9));
		const requests = f.get.mock.calls.map(([request]) => request!);
		expect(requests[0]!.signal).toBe(signal);
		expect(requests[0]!.publicKey!.challenge).toEqual(requests[1]!.publicKey!.challenge);
		expect(requests[0]!.publicKey!.challenge).not.toEqual(requests[2]!.publicKey!.challenge);
	});

	it("binds the complete large native ML-DSA context within HKDF info limits", async () => {
		const longScope = JSON.stringify([scope, b64(new Uint8Array(1312).fill(7))]);
		expect(encoder.encode(longScope).length).toBeGreaterThan(1024);
		const protection = createDelegateProtection();
		const key = await fixture({ scope: longScope }).unlock(protection);
		const encrypted = await encryptDelegateSecret(key, secret, context);
		const restored = await fixture({ scope: longScope }).unlock(structuredClone(protection));
		expect(await decryptDelegateSecret(restored, encrypted, context)).toEqual(secret);
		const changed = await fixture({ scope: `${longScope}/changed` }).unlock(protection);
		await expect(decryptDelegateSecret(changed, encrypted, context)).rejects.toThrow();
	});

	it.each([
		["PRF output", { rootSecret: 9 }],
		["scope", { scope: `${scope}/other` }],
		["root credential", { credentialId: "BQYHCA" }],
		["relying party", { rpId: "playground.vegakey.test" }],
		["origin", { origin: "https://account.vegakey.test" }],
	] as const)("rejects decrypting under a different %s", async (_label, options) => {
		const protection = createDelegateProtection();
		const envelope = await encryptDelegateSecret(
			await fixture().unlock(protection),
			secret,
			context,
		);
		await expect(
			decryptDelegateSecret(await fixture(options).unlock(protection), envelope, context),
		).rejects.toThrow();
	});

	it("binds the salt and context and uses fresh authenticated IVs", async () => {
		const f = fixture();
		const key = await f.unlock(createDelegateProtection());
		const a = await encryptDelegateSecret(key, secret, context);
		const b = await encryptDelegateSecret(key, secret, context);
		expect(a.iv).toHaveLength(12);
		expect(a.iv).not.toEqual(b.iv);
		expect(a.ciphertext).not.toEqual(b.ciphertext);
		expect(a.ciphertext).toHaveLength(secret.length + 16);
		await expect(decryptDelegateSecret(key, a, `${context}/other`)).rejects.toThrow();
		await expect(
			decryptDelegateSecret(await f.unlock(createDelegateProtection()), a, context),
		).rejects.toThrow();
		for (const field of ["iv", "ciphertext"] as const) {
			const modified = structuredClone(a);
			modified[field][0] = modified[field][0]! ^ 1;
			await expect(decryptDelegateSecret(key, modified, context)).rejects.toThrow();
		}
	});

	it.each([
		[
			"credential ID",
			(a: MockAssertion) => {
				a.id = "BQYHCA";
			},
		],
		[
			"raw credential ID",
			(a: MockAssertion) => {
				a.rawId = Uint8Array.of(5, 6, 7, 8).buffer;
			},
		],
		[
			"credential type",
			(a: MockAssertion) => {
				a.type = "password";
			},
		],
		[
			"UV",
			(a: MockAssertion) => {
				new Uint8Array(a.response.authenticatorData)[32] = 1;
			},
		],
		[
			"UP",
			(a: MockAssertion) => {
				new Uint8Array(a.response.authenticatorData)[32] = 4;
			},
		],
		[
			"RP hash",
			(a: MockAssertion) => {
				const auth = new Uint8Array(a.response.authenticatorData);
				auth[0] = auth[0]! ^ 1;
			},
		],
		[
			"short authenticator data",
			(a: MockAssertion) => {
				a.response.authenticatorData = new ArrayBuffer(36);
			},
		],
		["origin", (a: MockAssertion) => changeClient(a, { origin: "https://attacker.test" })],
		["challenge", (a: MockAssertion) => changeClient(a, { challenge: b64(new Uint8Array(32)) })],
		["client type", (a: MockAssertion) => changeClient(a, { type: "webauthn.create" })],
		["cross-origin", (a: MockAssertion) => changeClient(a, { crossOrigin: true })],
		["invalid cross-origin", (a: MockAssertion) => changeClient(a, { crossOrigin: null })],
	] as const)("rejects mismatched %s and clears the PRF output", async (_label, mutate) => {
		const f = fixture({ mutate });
		await expect(f.unlock(createDelegateProtection())).rejects.toThrow();
		expect(f.outputs[0]).toEqual(new Uint8Array(32));
	});

	it("accepts appended signed extension data and an absent crossOrigin field", async () => {
		const f = fixture({
			mutate: (a) => {
				const auth = new Uint8Array(40);
				auth.set(new Uint8Array(a.response.authenticatorData));
				auth[32] = 0x85;
				auth.set([0xa1, 0x01, 0xf5], 37);
				a.response.authenticatorData = auth.buffer;
				changeClient(a, { crossOrigin: undefined });
			},
		});
		await expect(f.unlock(createDelegateProtection())).resolves.toHaveProperty(
			"extractable",
			false,
		);
	});

	it.each([
		[undefined, "no PRF extension"],
		[{}, "no PRF extension"],
		[{ prf: { enabled: false } }, "the PRF extension without a result"],
		[{ prf: { results: { first: new ArrayBuffer(31) } } }, "a 31-byte PRF result"],
		[{ prf: { results: { first: "plaintext" } } }, "a PRF result in an unexpected format"],
	] as const)(
		"reports the PRF response without exposing key material: %j",
		async (output, detail) => {
			const f = fixture({
				mutate: (a) => {
					a.getClientExtensionResults = () => output;
				},
			});
			await expect(f.unlock(createDelegateProtection())).rejects.toThrow(
				`Passkey approval completed, but the browser returned ${detail}. A 32-byte PRF result is required to protect this grant key.`,
			);
		},
	);

	it.each([
		"success",
		"short first",
		"missing first",
		"invalid first",
		"wrong origin",
		"cancelled",
	] as const)(
		"clears both returned PRF results on %s, including a sliced second buffer",
		async (scenario) => {
			const first = new Uint8Array(scenario === "short first" ? 31 : 32).fill(7);
			const backing = new Uint8Array(40).fill(9);
			const second = new DataView(backing.buffer, 4, 32);
			const controller = new AbortController();
			const extensions = vi.fn(() => ({
				prf: {
					results: {
						first:
							scenario === "missing first"
								? undefined
								: scenario === "invalid first"
									? "invalid"
									: first.buffer,
						second,
					},
				},
			}));
			const f = fixture({
				mutate: (assertion) => {
					assertion.getClientExtensionResults = extensions;
					if (scenario === "wrong origin")
						changeClient(assertion, { origin: "https://attacker.test" });
					if (scenario === "cancelled") controller.abort();
				},
			});
			const result = f.unlock(createDelegateProtection(), controller.signal);
			if (scenario === "success")
				await expect(result).resolves.toHaveProperty("extractable", false);
			else if (scenario === "cancelled")
				await expect(result).rejects.toMatchObject({ name: "AbortError" });
			else await expect(result).rejects.toThrow();
			expect(extensions).toHaveBeenCalledOnce();
			if (scenario !== "missing first" && scenario !== "invalid first")
				expect(first).toEqual(new Uint8Array(first.length));
			expect(backing.subarray(4, 36)).toEqual(new Uint8Array(32));
			expect(backing.subarray(0, 4)).toEqual(new Uint8Array(4).fill(9));
			expect(backing.subarray(36)).toEqual(new Uint8Array(4).fill(9));
		},
	);

	it("rejects cancellation before and after the native prompt", async () => {
		const before = new AbortController();
		before.abort();
		const untouched = fixture();
		await expect(untouched.unlock(createDelegateProtection(), before.signal)).rejects.toMatchObject(
			{ name: "AbortError" },
		);
		expect(untouched.get).not.toHaveBeenCalled();
		const after = new AbortController();
		const f = fixture({ mutate: () => after.abort() });
		await expect(f.unlock(createDelegateProtection(), after.signal)).rejects.toMatchObject({
			name: "AbortError",
		});
		expect(f.outputs[0]).toEqual(new Uint8Array(32));
	});

	it("rechecks account authority after the prompt and after key derivation", async () => {
		let changed = false;
		const f = fixture({
			mutate: () => {
				changed = true;
			},
			check: async () => {
				if (changed) throw new Error("Account changed");
			},
		});
		const original = crypto.subtle.deriveKey.bind(crypto.subtle);
		const derive = vi.spyOn(crypto.subtle, "deriveKey");
		await expect(f.unlock(createDelegateProtection())).rejects.toThrow("Account changed");
		expect(derive).not.toHaveBeenCalled();
		expect(f.outputs[0]).toEqual(new Uint8Array(32));
		let finished = false;
		derive.mockImplementation(async (...args) => {
			const key = await original(...args);
			finished = true;
			return key;
		});
		const later = fixture({
			check: async () => {
				if (finished) throw new Error("Grant revoked");
			},
		});
		await expect(later.unlock(createDelegateProtection())).rejects.toThrow("Grant revoked");
		expect(later.outputs[0]).toEqual(new Uint8Array(32));
	});

	it("runs external checks once at each native prompt boundary", async () => {
		const events: string[] = [];
		const f = fixture({
			beforePrompt: async () => {
				events.push("before");
			},
			mutate: () => {
				events.push("prompt");
			},
			afterPrompt: async () => {
				events.push("after");
			},
			check: async () => {
				events.push("local");
			},
		});
		await f.unlock(createDelegateProtection());
		expect(events).toEqual([
			"local",
			"before",
			"local",
			"prompt",
			"after",
			"local",
			"local",
			"local",
			"local",
		]);
	});

	it("rejects hook failures before prompting or deriving and clears returned PRF bytes", async () => {
		const before = fixture({
			beforePrompt: async () => {
				throw new Error("Identity changed");
			},
		});
		await expect(before.unlock(createDelegateProtection())).rejects.toThrow("Identity changed");
		expect(before.get).not.toHaveBeenCalled();
		const derive = vi.spyOn(crypto.subtle, "deriveKey");
		const after = fixture({
			afterPrompt: async () => {
				throw new Error("Binding changed");
			},
		});
		await expect(after.unlock(createDelegateProtection())).rejects.toThrow("Binding changed");
		expect(derive).not.toHaveBeenCalled();
		expect(after.outputs[0]).toEqual(new Uint8Array(32));
	});

	it("checks cancellation after external prompt hooks", async () => {
		const beforeController = new AbortController();
		const before = fixture({ beforePrompt: async () => beforeController.abort() });
		await expect(
			before.unlock(createDelegateProtection(), beforeController.signal),
		).rejects.toMatchObject({ name: "AbortError" });
		expect(before.get).not.toHaveBeenCalled();
		const afterController = new AbortController();
		const after = fixture({ afterPrompt: async () => afterController.abort() });
		await expect(
			after.unlock(createDelegateProtection(), afterController.signal),
		).rejects.toMatchObject({ name: "AbortError" });
		expect(after.outputs[0]).toEqual(new Uint8Array(32));
	});

	it("rejects cancellation during key derivation and clears PRF bytes on crypto errors", async () => {
		const controller = new AbortController();
		const original = crypto.subtle.deriveKey.bind(crypto.subtle);
		const derive = vi.spyOn(crypto.subtle, "deriveKey").mockImplementation(async (...args) => {
			const key = await original(...args);
			controller.abort();
			return key;
		});
		const cancelled = fixture();
		await expect(
			cancelled.unlock(createDelegateProtection(), controller.signal),
		).rejects.toMatchObject({ name: "AbortError" });
		expect(cancelled.outputs[0]).toEqual(new Uint8Array(32));
		derive.mockRejectedValueOnce(new Error("crypto failed"));
		const failed = fixture();
		await expect(failed.unlock(createDelegateProtection())).rejects.toThrow("crypto failed");
		expect(failed.outputs[0]).toEqual(new Uint8Array(32));
	});

	it("validates protection and envelope versions and lengths before use", async () => {
		const f = fixture();
		for (const value of [
			{ version: 2, salt: new Uint8Array(32) },
			{ version: 1, salt: new Uint8Array(31) },
		]) {
			await expect(f.unlock(value as DelegateProtection)).rejects.toThrow();
		}
		expect(f.get).not.toHaveBeenCalled();
		const key = await f.unlock(createDelegateProtection());
		const envelope = await encryptDelegateSecret(key, secret, context);
		for (const value of [
			{ ...envelope, version: 2 },
			{ ...envelope, iv: new Uint8Array(11) },
			{ ...envelope, ciphertext: new Uint8Array(15) },
		]) {
			await expect(
				decryptDelegateSecret(key, value as EncryptedDelegateSecret, context),
			).rejects.toThrow();
		}
	});
});
