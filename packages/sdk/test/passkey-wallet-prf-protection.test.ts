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
} from "../src/passkey-wallet/prf-protection";
import type {
	PasskeyPrfHint,
	PasskeyPrfPublicKeyCredential,
} from "../src/passkey-wallet/prf-passkey";
import { SecretKey } from "@blueshift-gg/solana-winternitz/hazmat";
import {
	createProtectedWinternitzStore,
	encryptedWinternitzStore,
	type ProtectedWinternitzStore,
} from "../src/passkey-wallet/prf-winternitz";
import {
	createWinternitzDelegateCredential,
	createWinternitzDelegateSigner,
	type WinternitzDelegateLock,
} from "../src/passkey-wallet/winternitz";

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
		hint?: PasskeyPrfHint;
		knownLocalPrf?: boolean;
		publicKeyCredential?: PasskeyPrfPublicKeyCredential;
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
		...(options.hint ? { hint: options.hint } : {}),
		...(options.knownLocalPrf !== undefined ? { knownLocalPrf: options.knownLocalPrf } : {}),
		...(options.publicKeyCredential ? { publicKeyCredential: options.publicKeyCredential } : {}),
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

	it.each([
		[{ knownLocalPrf: true }, "client-device"],
		[{ knownLocalPrf: false }, "hybrid"],
		[{ hint: "client-device" }, "client-device"],
		[{ knownLocalPrf: true, hint: "hybrid" }, "hybrid"],
	] as const)(
		"allows caller-selected unlock hints %j while preserving the saved credential ID",
		async (options, hint) => {
			const f = fixture(options);
			await f.unlock(createDelegateProtection());
			expect(f.get.mock.calls[0]![0]!.publicKey).toMatchObject({
				hints: [hint],
				allowCredentials: [{ id: Uint8Array.of(1, 2, 3, 4) }],
			});
		},
	);

	it("fails browser PRF preflight before the prompt or prompt hooks", async () => {
		const beforePrompt = vi.fn(async () => {});
		const derive = vi.spyOn(crypto.subtle, "deriveKey");
		const f = fixture({
			beforePrompt,
			publicKeyCredential: { getClientCapabilities: async () => ({ "extension:prf": false }) },
		});
		await expect(f.unlock(createDelegateProtection())).rejects.toThrow(/browser.*PRF.*QR code/);
		expect(beforePrompt).not.toHaveBeenCalled();
		expect(f.get).not.toHaveBeenCalled();
		expect(derive).not.toHaveBeenCalled();
	});

	it.each([
		{},
		{ getClientCapabilities: async () => ({}) },
		{
			getClientCapabilities: async () => {
				throw new Error("Unavailable");
			},
		},
	])(
		"uses a real unlock probe if capability discovery is unknown (%j)",
		async (publicKeyCredential) => {
			const f = fixture({ publicKeyCredential });
			await expect(f.unlock(createDelegateProtection())).resolves.toHaveProperty(
				"extractable",
				false,
			);
			expect(f.get).toHaveBeenCalledOnce();
		},
	);

	it.each(["success", "invalid assertion", "guard failure", "hook failure", "crypto failure"])(
		"clears unexpected second PRF output after %s",
		async (path) => {
			const second = new Uint8Array(47).fill(99);
			let prompted = false;
			const f = fixture({
				mutate: (a) => {
					prompted = true;
					const extensions = a.getClientExtensionResults() as {
						prf: { results: { first: unknown; second?: unknown } };
					};
					extensions.prf.results.second = new DataView(second.buffer);
					a.getClientExtensionResults = () => extensions;
					if (path === "invalid assertion") a.id = "other";
				},
				check: async () => {
					if (path === "guard failure" && prompted) throw new Error("Account changed");
				},
				afterPrompt: async () => {
					if (path === "hook failure") throw new Error("Binding changed");
				},
			});
			if (path === "crypto failure")
				vi.spyOn(crypto.subtle, "deriveKey").mockRejectedValueOnce(new Error("Crypto failed"));
			const result = f.unlock(createDelegateProtection());
			if (path === "success") await result;
			else await expect(result).rejects.toThrow();
			expect(f.outputs[0]).toEqual(new Uint8Array(32));
			expect(second).toEqual(new Uint8Array(47));
		},
	);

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

async function journalFixture() {
	const key = await fixture().unlock(createDelegateProtection());
	const records = new Map<string, EncryptedDelegateSecret>();
	const commits: EncryptedDelegateSecret[] = [];
	let writes = 0;
	let failWrite = 0;
	let lostAcknowledgement = 0;
	let allowed = true;
	let beforeWrite: (() => Promise<void>) | undefined;
	let afterWrite: (() => void) | undefined;
	const check = async () => {
		if (!allowed) throw new Error("Authority changed");
	};
	const backing: ProtectedWinternitzStore = {
		read: async (handle) => structuredClone(records.get(handle) ?? null),
		create: async (handle, envelope) => {
			if (records.has(handle)) throw new Error("duplicate");
			records.set(handle, structuredClone(envelope));
		},
		write: async (handle, envelope) => {
			writes++;
			await beforeWrite?.();
			if (writes === failWrite) throw new Error("disk failed");
			records.set(handle, structuredClone(envelope));
			commits.push(structuredClone(envelope));
			afterWrite?.();
			if (writes === lostAcknowledgement) throw new Error("commit acknowledgement lost");
		},
	};
	let queue = Promise.resolve();
	const lock: WinternitzDelegateLock = async (_name, signal, action) => {
		const previous = queue;
		let release!: () => void;
		queue = new Promise<void>((resolve) => {
			release = resolve;
		});
		await previous;
		try {
			signal?.throwIfAborted();
			return await action();
		} finally {
			release();
		}
	};
	const store = () => encryptedWinternitzStore(key, check, backing);
	const credential = await createWinternitzDelegateCredential({ store: store(), lock });
	let chain: Uint8Array = credential.publicKey;
	const signer = () =>
		createWinternitzDelegateSigner({
			...credential,
			store: store(),
			lock,
			getCurrentPublicKey: async () => chain.slice(),
		});
	return {
		key,
		records,
		commits,
		backing,
		store,
		credential,
		signer,
		setChain: (value: Uint8Array) => {
			chain = value;
		},
		setAllowed: (value: boolean) => {
			allowed = value;
		},
		fail: (write: number) => {
			failWrite = write;
		},
		loseAcknowledgement: (write: number) => {
			lostAcknowledgement = write;
		},
		beforeWrite: (action: () => Promise<void>) => {
			beforeWrite = action;
		},
		afterWrite: (action: () => void) => {
			afterWrite = action;
		},
	};
}

const message = (byte: number) => new Uint8Array(69).fill(byte);

describe("encrypted durable Winternitz journal", () => {
	it("stores only authenticated ciphertext and binds every envelope to the handle and key", async () => {
		const f = await journalFixture();
		const handle = f.credential.keyHandle;
		const envelope = f.records.get(handle)!;
		expect(Object.keys(envelope).toSorted()).toEqual(["ciphertext", "iv", "version"]);
		const state = (await f.store().read(handle))!;
		expect(state.secret?.secrets).toBeInstanceOf(Uint8Array);
		expect(state.initialPublicKey).toEqual(f.credential.publicKey);
		expect(Buffer.from(envelope.ciphertext).includes(Buffer.from(state.secret!.secrets))).toBe(
			false,
		);
		await expect(f.store().create(handle, state)).rejects.toThrow("duplicate");
		const wrongKey = await fixture({ rootSecret: 99 }).unlock(createDelegateProtection());
		await expect(
			encryptedWinternitzStore(wrongKey, async () => {}, f.backing).read(handle),
		).rejects.toThrow();
		f.records.set("other-handle", structuredClone(envelope));
		await expect(f.store().read("other-handle")).rejects.toThrow();
		for (const field of ["iv", "ciphertext"] as const) {
			const corrupt = structuredClone(envelope);
			corrupt[field][0] = corrupt[field][0]! ^ 1;
			f.records.set(handle, corrupt);
			await expect(f.store().read(handle)).rejects.toThrow();
		}
		f.records.set(handle, envelope);
		expect(await f.store().read(handle)).toEqual(state);
	});

	it.each(["keyHandle", "initialPublicKey"] as const)(
		"rejects an authenticated journal with a foreign %s before signing",
		async (field) => {
			const f = await journalFixture();
			const handle = f.credential.keyHandle;
			const state = (await f.store().read(handle))!;
			if (field === "keyHandle") state.keyHandle = "foreign-handle";
			else state.initialPublicKey = new Uint8Array(41).fill(9);
			// Even a valid envelope must match the signer's independently retained binding.
			await f.store().write(handle, state);
			const spy = vi.spyOn(SecretKey.prototype, "signAt");
			await expect(f.signer()(message(1))).rejects.toThrow("Revoke this grant");
			expect(spy).not.toHaveBeenCalled();
		},
	);

	it("waits for the encrypted burn commit before signing and encrypts the completed proof", async () => {
		const f = await journalFixture();
		let release!: () => void;
		let entered!: () => void;
		const reached = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const blocked = new Promise<void>((resolve) => {
			release = resolve;
		});
		f.beforeWrite(async () => {
			entered();
			await blocked;
		});
		const rawSign = SecretKey.prototype.signAt;
		const spy = vi.spyOn(SecretKey.prototype, "signAt").mockImplementation(function (
			this: SecretKey,
			...args
		) {
			expect(f.commits).toHaveLength(1);
			return rawSign.apply(this, args);
		});
		const signing = f.signer()(message(1));
		await reached;
		expect(spy).not.toHaveBeenCalled();
		expect(f.commits).toHaveLength(0);
		release();
		const proof = await signing;
		expect(spy).toHaveBeenCalledOnce();
		expect(f.commits).toHaveLength(2);
		const journalContext = JSON.stringify(["winternitz-journal-v1", f.credential.keyHandle]);
		const burn = JSON.parse(
			new TextDecoder().decode(await decryptDelegateSecret(f.key, f.commits[0]!, journalContext)),
		);
		expect(burn.secret).toBeUndefined();
		expect(burn.pending.proof).toBeUndefined();
		expect(burn.pending.nextSecret.secrets.bytes.length).toBeGreaterThan(0);
		expect(f.commits[0]!.iv).not.toEqual(f.commits[1]!.iv);
		expect((await f.store().read(f.credential.keyHandle))!.pending!.proof).toEqual(proof);
		expect(Buffer.from(f.commits[1]!.ciphertext).includes(Buffer.from(proof))).toBe(false);
	});

	it("serializes reloaded signers, retries the saved proof and advances only to the committed successor", async () => {
		const f = await journalFixture();
		const spy = vi.spyOn(SecretKey.prototype, "signAt");
		const [proof, retry] = await Promise.all([f.signer()(message(1)), f.signer()(message(1))]);
		expect(retry).toEqual(proof);
		expect(spy).toHaveBeenCalledOnce();
		await expect(f.signer()(message(2))).rejects.toThrow("different message");
		f.setChain(proof.slice(0, 41));
		const next = await f.signer()(message(2));
		expect(next).not.toEqual(proof);
		expect((await f.store().read(f.credential.keyHandle))!.history).toHaveLength(1);
		f.setChain(f.credential.publicKey);
		await expect(f.signer()(message(3))).rejects.toThrow("Revoke this grant");
		expect(spy).toHaveBeenCalledTimes(2);
	});

	it.each([
		["failed reservation", 1, false, 0, false],
		["failed proof", 2, false, 1, false],
		["lost reservation acknowledgement", 1, true, 0, false],
		["lost proof acknowledgement", 2, true, 1, true],
	] as const)(
		"preserves one-time recovery after %s",
		async (_label, write, lost, signatures, recoverable) => {
			const f = await journalFixture();
			if (lost) f.loseAcknowledgement(write);
			else f.fail(write);
			const spy = vi.spyOn(SecretKey.prototype, "signAt");
			await expect(f.signer()(message(1))).rejects.toThrow(
				lost ? "acknowledgement lost" : "disk failed",
			);
			expect(spy).toHaveBeenCalledTimes(signatures);
			if (!lost && write === 1) {
				// No burn committed: a later attempt may safely spend the retained key once.
				expect((await f.signer()(message(1))).length).toBe(890);
				expect(spy).toHaveBeenCalledOnce();
			} else if (recoverable) {
				const saved = (await f.store().read(f.credential.keyHandle))!.pending!.proof;
				expect(await f.signer()(message(1))).toEqual(saved);
				await expect(f.signer()(message(2))).rejects.toThrow("different message");
				expect(spy).toHaveBeenCalledTimes(signatures);
			} else {
				await expect(f.signer()(message(1))).rejects.toThrow("Revoke this grant");
				await expect(f.signer()(message(2))).rejects.toThrow("Revoke this grant");
				expect(spy).toHaveBeenCalledTimes(signatures);
			}
		},
	);

	it("fails closed on authority changes during encryption or after a durable burn", async () => {
		const f = await journalFixture();
		const rawSign = vi.spyOn(SecretKey.prototype, "signAt");
		const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
		const spy = vi.spyOn(crypto.subtle, "encrypt").mockImplementation(async (...args) => {
			const result = await encrypt(...args);
			f.setAllowed(false);
			return result;
		});
		await expect(f.signer()(message(1))).rejects.toThrow("Authority changed");
		expect(f.commits).toHaveLength(0);
		expect(rawSign).not.toHaveBeenCalled();
		spy.mockRestore();
		f.setAllowed(true);
		f.afterWrite(() => f.setAllowed(false));
		await expect(f.signer()(message(1))).rejects.toThrow("Authority changed");
		expect(f.commits).toHaveLength(1);
		expect(rawSign).not.toHaveBeenCalled();
		f.setAllowed(true);
		await expect(f.signer()(message(1))).rejects.toThrow("Revoke this grant");
	});

	it("preserves the committed burn when cancellation occurs during storage", async () => {
		const f = await journalFixture();
		const controller = new AbortController();
		f.afterWrite(() => controller.abort());
		const spy = vi.spyOn(SecretKey.prototype, "signAt");
		await expect(f.signer()(message(1), controller.signal)).rejects.toMatchObject({
			name: "AbortError",
		});
		await expect(f.signer()(message(1))).rejects.toThrow("Revoke this grant");
		expect(spy).not.toHaveBeenCalled();
	});

	it("rejects malformed byte records even with a valid encryption envelope", async () => {
		const f = await journalFixture();
		const handle = f.credential.keyHandle;
		const plaintext = encoder.encode(JSON.stringify({ version: 1, secret: { bytes: [256] } }));
		f.records.set(
			handle,
			await encryptDelegateSecret(
				f.key,
				plaintext,
				JSON.stringify(["winternitz-journal-v1", handle]),
			),
		);
		await expect(f.store().read(handle)).rejects.toThrow("journal is invalid");
	});

	it("fails when durable browser storage is unavailable", async () => {
		vi.stubGlobal("indexedDB", undefined);
		await expect(createProtectedWinternitzStore().read("handle")).rejects.toThrow(
			"storage is unavailable",
		);
	});
});

function browserJournalFixture(durability: string) {
	let entered!: () => void;
	const requested = new Promise<void>((resolve) => {
		entered = resolve;
	});
	const add = vi.fn(() => entered());
	const put = vi.fn(() => entered());
	const transaction = Object.assign(new EventTarget(), {
		durability,
		abort: vi.fn(),
		objectStore: vi.fn(() => ({ add, put })),
	});
	const db = { transaction: vi.fn(() => transaction) };
	const request = Object.assign(new EventTarget(), { result: db });
	const open = vi.fn(() => {
		queueMicrotask(() => request.dispatchEvent(new Event("success")));
		return request;
	});
	vi.stubGlobal("indexedDB", { open });
	return { add, put, transaction, db, open, requested };
}

describe("protected Winternitz browser storage", () => {
	it("uses its own namespace and resolves writes only on strict transaction completion", async () => {
		const f = browserJournalFixture("strict");
		const envelope = {
			version: 1 as const,
			iv: new Uint8Array(12),
			ciphertext: new Uint8Array(16),
		};
		let settled = false;
		const store = createProtectedWinternitzStore();
		const committed = store.create("handle", envelope).then(() => {
			settled = true;
		});
		await f.requested;
		expect(f.open).toHaveBeenCalledWith("vegakey-protected-winternitz-delegates", 1);
		expect(f.db.transaction).toHaveBeenCalledWith("keys", "readwrite", { durability: "strict" });
		expect(f.add).toHaveBeenCalledWith(envelope, "handle");
		expect(settled).toBe(false);
		f.transaction.dispatchEvent(new Event("complete"));
		await committed;
		expect(settled).toBe(true);
		const write = store.write("handle", envelope);
		await vi.waitFor(() => expect(f.put).toHaveBeenCalledWith(envelope, "handle"));
		f.transaction.dispatchEvent(new Event("abort"));
		await expect(write).rejects.toThrow("did not commit");
	});

	it("refuses a browser that does not provide strict transaction durability", async () => {
		const f = browserJournalFixture("relaxed");
		const envelope = {
			version: 1 as const,
			iv: new Uint8Array(12),
			ciphertext: new Uint8Array(16),
		};
		await expect(createProtectedWinternitzStore().create("handle", envelope)).rejects.toThrow(
			"Strict durable storage",
		);
		expect(f.transaction.abort).toHaveBeenCalledOnce();
		expect(f.add).not.toHaveBeenCalled();
		expect(f.put).not.toHaveBeenCalled();
	});
});
