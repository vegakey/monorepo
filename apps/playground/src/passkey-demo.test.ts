// @vitest-environment node
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	PLAYGROUND_PASSKEY_DEMO_STORAGE_KEY,
	resetPlaygroundPasskeyDemo,
	runPlaygroundPasskeyDemo,
	verifyPlaygroundPasskey,
} from "./passkey-demo";

const crypto = webcrypto as unknown as Crypto;
const origin = "https://playground.example.test";
const rpId = "playground.example.test";
const storageKey = PLAYGROUND_PASSKEY_DEMO_STORAGE_KEY;
const rawId = new Uint8Array([17, 42, 90, 12]);
const encode = (value: Uint8Array) => Buffer.from(value).toString("base64url");
const buffer = (value: Uint8Array) => Uint8Array.from(value).buffer;
const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

function memoryStorage(): Storage {
	const values = new Map<string, string>();
	return {
		get length() {
			return values.size;
		},
		clear: () => values.clear(),
		getItem: (key) => values.get(key) ?? null,
		key: (index) => [...values.keys()][index] ?? null,
		removeItem: (key) => {
			values.delete(key);
		},
		setItem: (key, value) => {
			values.set(key, value);
		},
	};
}

// A test authenticator signs with a real P-256 private key. Its DER encoding is the
// wire format browsers return, independent of the helper's signature parser.
function derInteger(part: Uint8Array): Buffer {
	let value = Buffer.from(part);
	while (value.length > 1 && value[0] === 0) value = value.subarray(1);
	if (value[0]! >= 128) value = Buffer.concat([Buffer.from([0]), value]);
	return Buffer.concat([Buffer.from([2, value.length]), value]);
}

function toDer(raw: Uint8Array): ArrayBuffer {
	const sequence = Buffer.concat([derInteger(raw.subarray(0, 32)), derInteger(raw.subarray(32))]);
	return buffer(Buffer.concat([Buffer.from([0x30, sequence.length]), sequence]));
}

type AssertionChanges = {
	client?: Record<string, unknown>;
	flags?: number;
	hash?: Uint8Array;
	id?: Uint8Array;
	corruptSignature?: boolean;
	signature?: ArrayBuffer;
	privateKey?: CryptoKey;
};

describe("browser-local passkey demonstration", () => {
	let store: Storage;
	let keys: CryptoKeyPair;
	let publicKey: ArrayBuffer;
	let create: ReturnType<
		typeof vi.fn<(options: CredentialCreationOptions) => Promise<Credential | null>>
	>;
	let get: ReturnType<
		typeof vi.fn<(options: CredentialRequestOptions) => Promise<Credential | null>>
	>;
	let registrationChanges: {
		client?: Record<string, unknown>;
		flags?: number;
		hash?: Uint8Array;
		id?: Uint8Array;
		algorithm?: number;
		missingPublicKey?: boolean;
	};
	let assertionChanges: AssertionChanges;

	async function authenticatorData(flags: number, hash?: Uint8Array) {
		const data = new Uint8Array(37);
		data.set(
			hash ?? new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rpId))),
		);
		data[32] = flags;
		return data;
	}

	async function registration(options: CredentialCreationOptions): Promise<Credential> {
		const changes = registrationChanges;
		const header = await authenticatorData(changes.flags ?? 0x45, changes.hash);
		const credentialId = changes.id ?? rawId;
		const data = new Uint8Array(55 + credentialId.length + 1);
		data.set(header);
		new DataView(data.buffer).setUint16(53, credentialId.length);
		data.set(credentialId, 55);
		data[data.length - 1] = 0xa0; // COSE payload is obtained through the browser's SPKI accessor.
		return {
			type: "public-key",
			id: encode(rawId),
			rawId: buffer(rawId),
			response: {
				clientDataJSON: buffer(
					jsonBytes({
						type: "webauthn.create",
						challenge: encode(new Uint8Array(options.publicKey!.challenge as ArrayBuffer)),
						origin,
						crossOrigin: false,
						...changes.client,
					}),
				),
				getPublicKey: () => (changes.missingPublicKey ? null : publicKey),
				getPublicKeyAlgorithm: () => changes.algorithm ?? -7,
				getAuthenticatorData: () => data.buffer,
			},
		} as unknown as Credential;
	}

	async function assertion(options: CredentialRequestOptions): Promise<Credential> {
		const changes = assertionChanges;
		const clientData = jsonBytes({
			type: "webauthn.get",
			challenge: encode(new Uint8Array(options.publicKey!.challenge as ArrayBuffer)),
			origin,
			crossOrigin: false,
			...changes.client,
		});
		const data = await authenticatorData(changes.flags ?? 0x05, changes.hash);
		const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", clientData));
		const message = new Uint8Array(data.length + hash.length);
		message.set(data);
		message.set(hash, data.length);
		const signature = new Uint8Array(
			await crypto.subtle.sign(
				{ name: "ECDSA", hash: "SHA-256" },
				changes.privateKey ?? keys.privateKey,
				message,
			),
		);
		if (changes.corruptSignature) signature[31] = signature[31]! ^ 1;
		const id = changes.id ?? rawId;
		return {
			type: "public-key",
			id: encode(id),
			rawId: buffer(id),
			response: {
				clientDataJSON: buffer(clientData),
				authenticatorData: data.buffer,
				signature: changes.signature ?? toDer(signature),
				userHandle: null,
			},
		} as unknown as Credential;
	}

	beforeEach(async () => {
		keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
			"sign",
			"verify",
		]);
		publicKey = await crypto.subtle.exportKey("spki", keys.publicKey);
		store = memoryStorage();
		registrationChanges = {};
		assertionChanges = {};
		create = vi.fn(registration);
		get = vi.fn(assertion);
		vi.stubGlobal("crypto", crypto);
		vi.stubGlobal("PublicKeyCredential", vi.fn());
		vi.stubGlobal("window", {
			isSecureContext: true,
			location: { origin, hostname: rpId },
			localStorage: store,
		});
		vi.stubGlobal("navigator", { credentials: { create, get } });
	});
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("creates a real ES256 credential then verifies signed assertions after a module reload", async () => {
		expect(await runPlaygroundPasskeyDemo()).toBe("created");
		expect(create.mock.calls[0]![0].publicKey).toMatchObject({
			pubKeyCredParams: [{ type: "public-key", alg: -7 }],
			authenticatorSelection: { userVerification: "required" },
			attestation: "none",
		});
		expect(store.length).toBe(1);
		expect(JSON.parse(store.getItem(storageKey)!)).toEqual({
			version: 1,
			id: encode(rawId),
			publicKey: encode(new Uint8Array(publicKey)),
			origin,
			rpId,
		});
		vi.resetModules();
		const reloaded = await import("./passkey-demo");
		expect(await reloaded.runPlaygroundPasskeyDemo()).toBe("verified");
		expect(await reloaded.runPlaygroundPasskeyDemo()).toBe("verified");
		expect(create).toHaveBeenCalledTimes(1);
		expect(get).toHaveBeenCalledTimes(2);
		expect(get.mock.calls[0]![0].publicKey).toMatchObject({
			rpId,
			userVerification: "required",
			allowCredentials: [{ type: "public-key", id: rawId }],
		});
		const challenges = [
			create.mock.calls[0]![0].publicKey!.challenge,
			...get.mock.calls.map(([options]) => options.publicKey!.challenge),
		].map((value) => encode(new Uint8Array(value as ArrayBuffer)));
		expect(new Set(challenges).size).toBe(3);
	});

	it("signs a fresh approval challenge bound to the request context", async () => {
		await runPlaygroundPasskeyDemo();
		const context = JSON.stringify({
			origin,
			address: "devnet-wallet",
			permissions: ["balance:read"],
		});
		const digest = vi.spyOn(crypto.subtle, "digest");
		expect(await runPlaygroundPasskeyDemo(undefined, context)).toBe("verified");
		expect(
			digest.mock.calls.some(([, data]) => new TextDecoder().decode(data).endsWith(`:${context}`)),
		).toBe(true);
		expect(get).toHaveBeenCalledTimes(1);
	});

	it("requires an existing signed-in passkey before request approval", async () => {
		await expect(runPlaygroundPasskeyDemo(undefined, "approve-wallet")).rejects.toThrow(
			"Sign in with your Vegakey passkey",
		);
		expect(create).not.toHaveBeenCalled();
		expect(get).not.toHaveBeenCalled();
	});

	it("requires an existing credential for standalone verification, including with empty context", async () => {
		for (const context of [undefined, "", "  ", "wallet-verification"]) {
			await expect(verifyPlaygroundPasskey(undefined, context)).rejects.toThrow(
				"Sign in with your passkey before verifying it.",
			);
		}
		expect(create).not.toHaveBeenCalled();
		expect(get).not.toHaveBeenCalled();
		expect(store.length).toBe(0);
	});

	it("verifies the existing credential with a fresh context-bound assertion and leaves storage unchanged", async () => {
		await runPlaygroundPasskeyDemo();
		const saved = store.getItem(storageKey);
		const context = JSON.stringify({
			purpose: "verify-passkey",
			origin,
			network: "devnet",
			address: "wallet-a",
		});
		const digest = vi.spyOn(crypto.subtle, "digest");
		const controller = new AbortController();
		await expect(verifyPlaygroundPasskey(controller.signal, context)).resolves.toBeUndefined();
		expect(get.mock.calls[0]![0].signal).toBe(controller.signal);
		expect(
			digest.mock.calls.some(([, data]) => {
				const value = new TextDecoder().decode(data);
				return (
					value.includes("vegakey-playground-passkey-verification") && value.includes("wallet-a")
				);
			}),
		).toBe(true);
		await expect(verifyPlaygroundPasskey(undefined, "")).resolves.toBeUndefined();
		expect(get).toHaveBeenCalledTimes(2);
		expect(create).toHaveBeenCalledTimes(1);
		expect(store.getItem(storageKey)).toBe(saved);
		expect(get.mock.calls[0]![0].publicKey!.challenge).not.toEqual(
			get.mock.calls[1]![0].publicKey!.challenge,
		);
	});

	it("rejects an invalid standalone assertion and permits cancellation retry without registration", async () => {
		await runPlaygroundPasskeyDemo();
		const saved = store.getItem(storageKey);
		assertionChanges.corruptSignature = true;
		await expect(verifyPlaygroundPasskey()).rejects.toThrow("signature could not be verified");
		assertionChanges = {};
		get.mockRejectedValueOnce(new DOMException("Cancelled", "NotAllowedError"));
		await expect(verifyPlaygroundPasskey()).rejects.toThrow("cancelled or timed out");
		await expect(verifyPlaygroundPasskey()).resolves.toBeUndefined();
		expect(create).toHaveBeenCalledTimes(1);
		expect(store.getItem(storageKey)).toBe(saved);
	});

	it.each([
		["a wrong challenge", { client: { challenge: encode(new Uint8Array(32)) } }, /challenge/],
		["a wrong origin", { client: { origin: "https://attacker.example" } }, /origin/],
		["a wrong operation", { client: { type: "webauthn.create" } }, /operation/],
		["a cross-origin frame", { client: { crossOrigin: true } }, /origin/],
		["an unexpected top origin", { client: { topOrigin: origin } }, /origin/],
		["a wrong RP hash", { hash: new Uint8Array(32) }, /relying party/],
		["missing user presence", { flags: 0x04 }, /presence/],
		["missing user verification", { flags: 0x01 }, /verification/],
		["inconsistent backup flags", { flags: 0x15 }, /verification/],
		["a different credential", { id: new Uint8Array([99]) }, /different passkey/],
		["a corrupted signature", { corruptSignature: true }, /signature/],
		[
			"a truncated DER signature",
			{ signature: new Uint8Array([0x30, 6, 2, 1, 1, 2, 1]).buffer },
			/malformed/,
		],
		[
			"a negative DER integer",
			{ signature: new Uint8Array([0x30, 6, 2, 1, 0x80, 2, 1, 1]).buffer },
			/malformed/,
		],
	] satisfies [string, AssertionChanges, RegExp][])(
		"rejects %s even when other assertion fields are valid",
		async (_name, changes, error) => {
			await runPlaygroundPasskeyDemo();
			const saved = store.getItem(storageKey);
			assertionChanges = changes;
			await expect(runPlaygroundPasskeyDemo()).rejects.toThrow(error);
			expect(store.getItem(storageKey)).toBe(saved);
			expect(create).toHaveBeenCalledTimes(1);
		},
	);

	it("rejects a valid signature from a different private key", async () => {
		await runPlaygroundPasskeyDemo();
		const other = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
			"sign",
			"verify",
		]);
		assertionChanges.privateKey = other.privateKey;
		await expect(runPlaygroundPasskeyDemo()).rejects.toThrow("signature could not be verified");
	});

	it("rejects a replayed assertion using a fresh challenge", async () => {
		await runPlaygroundPasskeyDemo();
		let previous: Credential | undefined;
		get.mockImplementationOnce(async (options) => {
			previous = await assertion(options);
			return previous;
		});
		expect(await runPlaygroundPasskeyDemo()).toBe("verified");
		get.mockResolvedValueOnce(previous!);
		await expect(runPlaygroundPasskeyDemo()).rejects.toThrow("challenge");
	});

	it.each(["NotAllowedError", "AbortError"])(
		"keeps the saved credential after %s and permits retry without creating another",
		async (name) => {
			await runPlaygroundPasskeyDemo();
			const saved = store.getItem(storageKey);
			get.mockRejectedValueOnce(new DOMException("User cancelled", name));
			await expect(runPlaygroundPasskeyDemo()).rejects.toThrow("cancelled or timed out");
			expect(store.getItem(storageKey)).toBe(saved);
			expect(await runPlaygroundPasskeyDemo()).toBe("verified");
			expect(create).toHaveBeenCalledTimes(1);
		},
	);

	it("does not store a credential after registration cancellation", async () => {
		create.mockRejectedValueOnce(new DOMException("Cancelled", "NotAllowedError"));
		await expect(runPlaygroundPasskeyDemo()).rejects.toThrow("complete the browser prompt");
		expect(store.length).toBe(0);
	});

	it("forwards the optional signal to both native browser operations", async () => {
		const controller = new AbortController();
		expect(await runPlaygroundPasskeyDemo(controller.signal)).toBe("created");
		expect(create.mock.calls[0]![0].signal).toBe(controller.signal);
		expect(await runPlaygroundPasskeyDemo(controller.signal)).toBe("verified");
		expect(get.mock.calls[0]![0].signal).toBe(controller.signal);
	});

	it("rejects an already aborted action before reading storage or prompting", async () => {
		const controller = new AbortController();
		controller.abort();
		const read = vi.spyOn(store, "getItem");
		await expect(runPlaygroundPasskeyDemo(controller.signal)).rejects.toMatchObject({
			name: "AbortError",
		});
		expect(read).not.toHaveBeenCalled();
		expect(create).not.toHaveBeenCalled();
		expect(get).not.toHaveBeenCalled();
	});

	it("ignores a late registration result after the dialog closes", async () => {
		const controller = new AbortController();
		create.mockImplementationOnce(async (options) => {
			const result = await registration(options);
			controller.abort();
			return result;
		});
		await expect(runPlaygroundPasskeyDemo(controller.signal)).rejects.toMatchObject({
			name: "AbortError",
		});
		expect(store.length).toBe(0);
	});

	it("does not save registration metadata when aborted during public-key validation", async () => {
		const controller = new AbortController();
		vi.spyOn(crypto.subtle, "importKey").mockImplementationOnce(async () => {
			controller.abort();
			return keys.publicKey;
		});
		await expect(runPlaygroundPasskeyDemo(controller.signal)).rejects.toMatchObject({
			name: "AbortError",
		});
		expect(store.length).toBe(0);
	});

	it("aborts a pending native get without replacing the saved credential", async () => {
		await runPlaygroundPasskeyDemo();
		const saved = store.getItem(storageKey);
		const controller = new AbortController();
		let markEntered!: () => void;
		const entered = new Promise<void>((resolve) => {
			markEntered = resolve;
		});
		get.mockImplementationOnce(
			(options) =>
				new Promise((_resolve, reject) => {
					options.signal!.addEventListener(
						"abort",
						() => reject(new DOMException("Closed", "AbortError")),
						{ once: true },
					);
					markEntered();
				}),
		);
		const pending = runPlaygroundPasskeyDemo(controller.signal);
		await entered;
		controller.abort();
		await expect(pending).rejects.toThrow("cancelled or timed out");
		expect(store.getItem(storageKey)).toBe(saved);
		expect(create).toHaveBeenCalledTimes(1);
		expect(await runPlaygroundPasskeyDemo()).toBe("verified");
	});

	it("does not report success when aborted during signature verification", async () => {
		await runPlaygroundPasskeyDemo();
		const saved = store.getItem(storageKey);
		const controller = new AbortController();
		vi.spyOn(crypto.subtle, "verify").mockImplementationOnce(async () => {
			controller.abort();
			return true;
		});
		await expect(runPlaygroundPasskeyDemo(controller.signal)).rejects.toMatchObject({
			name: "AbortError",
		});
		expect(store.getItem(storageKey)).toBe(saved);
		expect(create).toHaveBeenCalledTimes(1);
	});

	it.each([
		{ client: { challenge: "wrong" } },
		{ client: { origin: "https://attacker.example" } },
		{ flags: 0x41 },
		{ flags: 0x05 },
		{ hash: new Uint8Array(32) },
		{ id: new Uint8Array([99]) },
		{ algorithm: -257 },
		{ missingPublicKey: true },
	])("rejects invalid registration metadata %j before saving", async (changes) => {
		registrationChanges = changes;
		await expect(runPlaygroundPasskeyDemo()).rejects.toThrow();
		expect(store.length).toBe(0);
	});

	it("rejects malformed storage and supports an explicit local reset", async () => {
		store.setItem(storageKey, "{broken");
		await expect(runPlaygroundPasskeyDemo()).rejects.toThrow(
			"Reset passkey demo in the Experience sidebar",
		);
		expect(create).not.toHaveBeenCalled();
		expect(get).not.toHaveBeenCalled();
		resetPlaygroundPasskeyDemo();
		expect(await runPlaygroundPasskeyDemo()).toBe("created");
	});

	it.each(["version", "origin", "publicKey", "id"])(
		"rejects corrupt saved %s without prompting",
		async (field) => {
			await runPlaygroundPasskeyDemo();
			const record = JSON.parse(store.getItem(storageKey)!);
			record[field] =
				field === "version"
					? 2
					: field === "publicKey"
						? encode(new Uint8Array([1, 2, 3]))
						: "invalid";
			store.setItem(storageKey, JSON.stringify(record));
			await expect(runPlaygroundPasskeyDemo()).rejects.toThrow("invalid");
			expect(get).not.toHaveBeenCalled();
			expect(create).toHaveBeenCalledTimes(1);
		},
	);

	it("reports storage read, write and reset failures without returning success", async () => {
		const read = vi.spyOn(store, "getItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		await expect(runPlaygroundPasskeyDemo()).rejects.toThrow("Allow local storage");
		expect(create).not.toHaveBeenCalled();
		read.mockRestore();
		vi.spyOn(store, "setItem").mockImplementation(() => {
			throw new Error("quota");
		});
		await expect(runPlaygroundPasskeyDemo()).rejects.toThrow(
			"created but its public details could not be saved",
		);
		vi.spyOn(store, "removeItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		expect(() => resetPlaygroundPasskeyDemo()).toThrow("could not be reset");
	});

	it("detects a storage implementation that silently discards writes", async () => {
		vi.spyOn(store, "setItem").mockImplementation(() => {});
		await expect(runPlaygroundPasskeyDemo()).rejects.toThrow("could not be saved");
	});

	it("rejects null browser responses for both operations", async () => {
		create.mockResolvedValueOnce(null);
		await expect(runPlaygroundPasskeyDemo()).rejects.toThrow("No passkey was returned");
		expect(store.length).toBe(0);
		await runPlaygroundPasskeyDemo();
		get.mockResolvedValueOnce(null);
		await expect(runPlaygroundPasskeyDemo()).rejects.toThrow("No passkey was returned");
		expect(create).toHaveBeenCalledTimes(2);
	});

	it("explains unsupported browsers and insecure contexts before prompting", async () => {
		window.isSecureContext = false;
		await expect(runPlaygroundPasskeyDemo()).rejects.toThrow("secure context");
		window.isSecureContext = true;
		vi.stubGlobal("PublicKeyCredential", undefined);
		await expect(runPlaygroundPasskeyDemo()).rejects.toThrow("does not support");
		expect(create).not.toHaveBeenCalled();
		expect(get).not.toHaveBeenCalled();
	});

	it.each(["127.0.0.1", "192.168.1.2", "[::1]"])(
		"explains why numeric IP %s cannot be used as an RP",
		async (hostname) => {
			vi.stubGlobal("window", {
				isSecureContext: true,
				location: { hostname, origin: `https://${hostname}` },
				localStorage: store,
			});
			await expect(runPlaygroundPasskeyDemo()).rejects.toThrow("localhost or a named HTTPS origin");
			expect(create).not.toHaveBeenCalled();
			expect(get).not.toHaveBeenCalled();
		},
	);
});
