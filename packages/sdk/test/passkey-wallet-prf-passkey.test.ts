// @vitest-environment node
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	assertPasskeyPrfBinding,
	createPasskeyPrfBinding,
	selectPasskeyPrfBinding,
	getPasskeyPrfCapabilities,
	createDelegateProtection,
	createDelegateUnlock,
	decryptDelegateSecret,
	encryptDelegateSecret,
	type PasskeyPrfBinding,
} from "../src/passkey-wallet-keys";

const rpId = "vegakey.test";
const origin = "https://playground.vegakey.test";
const encoder = new TextEncoder();
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const id = Uint8Array.of(8, 7, 6, 5);
type Registration = {
	id: string;
	type: string;
	rawId: ArrayBuffer;
	response: {
		clientDataJSON: ArrayBuffer;
		getAuthenticatorData(): ArrayBuffer;
		getPublicKeyAlgorithm(): number;
		getTransports(): string[];
	};
	getClientExtensionResults(): unknown;
};

function fixture(mutate?: (registration: Registration) => void) {
	const first = new Uint8Array(32).fill(17);
	const second = new Uint8Array(32).fill(29);
	let returned: Registration;
	const create = vi.fn(async (request?: CredentialCreationOptions) => {
		const publicKey = request!.publicKey!;
		const auth = new Uint8Array(55 + id.length + 1);
		auth.set(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(rpId))));
		auth[32] = 0x45;
		new DataView(auth.buffer).setUint16(53, id.length);
		auth.set(id, 55);
		auth[55 + id.length] = 0xa0;
		returned = {
			id: b64(id),
			type: "public-key",
			rawId: id.slice().buffer,
			response: {
				clientDataJSON: encoder.encode(
					JSON.stringify({
						type: "webauthn.create",
						challenge: b64(new Uint8Array(publicKey.challenge as ArrayBuffer)),
						origin,
						crossOrigin: false,
					}),
				).buffer,
				getAuthenticatorData: () => auth.buffer,
				getPublicKeyAlgorithm: () => -7,
				getTransports: () => ["internal", "hybrid"],
			},
			getClientExtensionResults: () => ({
				prf: {
					enabled: true,
					results: { first: first.buffer, second: new DataView(second.buffer) },
				},
			}),
		};
		mutate?.(returned);
		return returned as unknown as PublicKeyCredential;
	});
	return {
		create,
		first,
		second,
		result: () => returned!,
		enroll: (options: { check?(): Promise<void>; signal?: AbortSignal } = {}) =>
			createPasskeyPrfBinding({ rpId, origin, credentials: { create }, ...options }),
	};
}

function client(registration: Registration, changes: Record<string, unknown>) {
	const previous = JSON.parse(new TextDecoder().decode(registration.response.clientDataJSON));
	registration.response.clientDataJSON = encoder.encode(
		JSON.stringify({ ...previous, ...changes }),
	).buffer;
}

beforeEach(() => vi.stubGlobal("crypto", webcrypto));
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("browser PRF capability preflight", () => {
	it.each([
		[
			{ "extension:prf": true, hybridTransport: true, passkeyPlatformAuthenticator: false },
			"supported",
			"supported",
			"unsupported",
		],
		[{ "extension:prf": false }, "unsupported", "unknown", "unknown"],
		[{}, "unknown", "unknown", "unknown"],
		[{ prf: true }, "unknown", "unknown", "unknown"],
	] as const)(
		"reports the exact browser facts from %j",
		async (capabilities, prf, hybridTransport, passkeyPlatformAuthenticator) => {
			expect(
				await getPasskeyPrfCapabilities({
					publicKeyCredential: {
						getClientCapabilities: async () => capabilities,
					},
				}),
			).toEqual({ prf, hybridTransport, passkeyPlatformAuthenticator });
		},
	);

	it("keeps missing APIs and rejected capability queries unknown", async () => {
		for (const publicKeyCredential of [
			null,
			{},
			{
				getClientCapabilities: async () => {
					throw new Error("Policy blocked");
				},
			},
		])
			expect(await getPasskeyPrfCapabilities({ publicKeyCredential })).toEqual({
				prf: "unknown",
				hybridTransport: "unknown",
				passkeyPlatformAuthenticator: "unknown",
			});
	});

	it("uses the browser static API with its receiver when no API is injected", async () => {
		const api = {
			getClientCapabilities: vi.fn(async function (this: unknown) {
				expect(this).toBe(api);
				return { "extension:prf": true };
			}),
		};
		vi.stubGlobal("PublicKeyCredential", api);
		expect((await getPasskeyPrfCapabilities()).prf).toBe("supported");
		expect(api.getClientCapabilities).toHaveBeenCalledOnce();
	});
});

type SelectionAssertion = {
	id: string;
	type: string;
	rawId: ArrayBuffer;
	response: { authenticatorData: ArrayBuffer; clientDataJSON: ArrayBuffer };
	getClientExtensionResults(): unknown;
};

function selectionFixture(mutate?: (assertion: SelectionAssertion) => void) {
	const first = new Uint8Array(32).fill(13);
	const second = new Uint8Array(32).fill(23);
	const create = vi.fn();
	const get = vi.fn(async (request?: CredentialRequestOptions) => {
		const auth = new Uint8Array(37);
		auth.set(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(rpId))));
		auth[32] = 5;
		const assertion: SelectionAssertion = {
			id: b64(id),
			type: "public-key",
			rawId: id.slice().buffer,
			response: {
				authenticatorData: auth.buffer,
				clientDataJSON: encoder.encode(
					JSON.stringify({
						type: "webauthn.get",
						challenge: b64(new Uint8Array(request!.publicKey!.challenge as ArrayBuffer)),
						origin,
					}),
				).buffer,
			},
			getClientExtensionResults: () => ({
				prf: { results: { first: new DataView(first.buffer), second: second.buffer } },
			}),
		};
		mutate?.(assertion);
		return assertion as unknown as PublicKeyCredential;
	});
	return {
		get,
		create,
		first,
		second,
		select: (
			options: Omit<
				Parameters<typeof selectPasskeyPrfBinding>[0],
				"rpId" | "origin" | "credentials"
			> = {},
		) =>
			selectPasskeyPrfBinding({
				rpId,
				origin,
				credentials: { get, create } as Pick<CredentialsContainer, "get" | "create">,
				...options,
			}),
	};
}

describe("existing protection passkey selection", () => {
	it("probes a discoverable credential with get, returns public metadata, and never creates or derives a key", async () => {
		const f = selectionFixture();
		const generate = vi.spyOn(crypto.subtle, "generateKey");
		const derive = vi.spyOn(crypto.subtle, "deriveKey");
		const importKey = vi.spyOn(crypto.subtle, "importKey");
		const binding = await f.select();
		expect(binding).toEqual({ version: 1, credentialId: b64(id), rpId, origin });
		const request = f.get.mock.calls[0]![0]!.publicKey!;
		expect(request).toMatchObject({ rpId, userVerification: "required", hints: ["hybrid"] });
		expect(request).not.toHaveProperty("allowCredentials");
		const probe = (request.extensions as unknown as { prf: { eval: { first: Uint8Array } } }).prf
			.eval.first;
		expect(probe).toHaveLength(32);
		expect(new Uint8Array(request.challenge as ArrayBuffer)).toHaveLength(32);
		expect(probe).not.toEqual(request.challenge);
		expect(f.first).toEqual(new Uint8Array(32));
		expect(f.second).toEqual(new Uint8Array(32));
		expect(f.create).not.toHaveBeenCalled();
		expect(generate).not.toHaveBeenCalled();
		expect(derive).not.toHaveBeenCalled();
		expect(importKey).not.toHaveBeenCalled();
		await f.select();
		expect(f.get.mock.calls[1]![0]!.publicKey!.challenge).not.toEqual(request.challenge);
	});

	it.each([
		[{}, "hybrid"],
		[{ knownLocalPrf: true }, "client-device"],
		[{ knownLocalPrf: false }, "hybrid"],
		[{ hint: "client-device" }, "client-device"],
		[{ knownLocalPrf: true, hint: "hybrid" }, "hybrid"],
	] as const)(
		"uses caller knowledge/preferences %j without inferring local PRF from browser support",
		async (options, hint) => {
			const f = selectionFixture();
			await f.select({
				...options,
				publicKeyCredential: {
					getClientCapabilities: async () => ({
						"extension:prf": true,
						passkeyPlatformAuthenticator: true,
					}),
				},
			});
			expect(f.get.mock.calls[0]![0]!.publicKey).toHaveProperty("hints", [hint]);
		},
	);

	it("fails before prompting when the browser explicitly lacks PRF, including explicit new enrollment", async () => {
		const publicKeyCredential = { getClientCapabilities: async () => ({ "extension:prf": false }) };
		const f = selectionFixture();
		await expect(f.select({ publicKeyCredential })).rejects.toThrow(/browser.*PRF.*QR code/);
		await expect(
			createPasskeyPrfBinding({
				rpId,
				origin,
				credentials: { create: f.create },
				publicKeyCredential,
			}),
		).rejects.toThrow("browser");
		expect(f.get).not.toHaveBeenCalled();
		expect(f.create).not.toHaveBeenCalled();
	});

	it.each([
		{},
		{ getClientCapabilities: async () => ({}) },
		{
			getClientCapabilities: async () => {
				throw new Error("Unavailable");
			},
		},
	])("probes when browser PRF support is unknown (%j)", async (publicKeyCredential) => {
		const f = selectionFixture();
		await expect(f.select({ publicKeyCredential })).resolves.toHaveProperty(
			"credentialId",
			b64(id),
		);
		expect(f.get).toHaveBeenCalledOnce();
	});

	it.each([
		"rpHash",
		"UP",
		"UV",
		"truncated",
		"origin",
		"challenge",
		"type",
		"crossOrigin",
		"rawId",
		"id",
		"JSON",
		"response",
		"credential type",
	])("rejects invalid %s and clears every PRF output", async (field) => {
		const f = selectionFixture((a) => {
			const auth = new Uint8Array(a.response.authenticatorData);
			if (field === "rpHash") auth[0] = auth[0]! ^ 1;
			else if (field === "UP") auth[32] = 4;
			else if (field === "UV") auth[32] = 1;
			else if (field === "truncated") a.response.authenticatorData = auth.slice(0, 36).buffer;
			else if (field === "rawId") a.rawId = Uint8Array.of(1).buffer;
			else if (field === "id") a.id += "=";
			else if (field === "JSON") a.response.clientDataJSON = encoder.encode("invalid").buffer;
			else if (field === "response") a.response.authenticatorData = null as unknown as ArrayBuffer;
			else if (field === "credential type") a.type = "password";
			else {
				const clientData = JSON.parse(new TextDecoder().decode(a.response.clientDataJSON));
				clientData[field] =
					field === "origin"
						? "https://evil.test"
						: field === "challenge"
							? "AAAA"
							: field === "type"
								? "webauthn.create"
								: true;
				a.response.clientDataJSON = encoder.encode(JSON.stringify(clientData)).buffer;
			}
		});
		await expect(f.select()).rejects.toThrow();
		expect(f.first).toEqual(new Uint8Array(32));
		expect(f.second).toEqual(new Uint8Array(32));
		expect(f.create).not.toHaveBeenCalled();
	});

	it.each([
		undefined,
		{},
		{ enabled: true },
		{ results: { first: new Uint8Array(31) } },
		{ results: { first: "not bytes" } },
	])("requires actual 32-byte PRF output rather than enabled alone (%j)", async (prf) => {
		const returned = new Uint8Array(19).fill(1);
		const f = selectionFixture((a) => {
			a.getClientExtensionResults = () => ({
				prf: { ...prf, results: { ...prf?.results, second: returned } },
			});
		});
		await expect(f.select()).rejects.toThrow("32-byte PRF");
		expect(returned).toEqual(new Uint8Array(19));
		const first = prf?.results?.first;
		if (first instanceof Uint8Array) expect(first).toEqual(new Uint8Array(first.length));
		expect(f.create).not.toHaveBeenCalled();
	});

	it.each([1, 2, 3, 4])(
		"fails closed at account checkpoint %i and clears returned output",
		async (failure) => {
			const f = selectionFixture();
			let checks = 0;
			await expect(
				f.select({
					check: async () => {
						if (++checks === failure) throw new Error("Account changed");
					},
				}),
			).rejects.toThrow("Account changed");
			expect(f.get).toHaveBeenCalledTimes(failure < 3 ? 0 : 1);
			if (failure >= 3) {
				expect(f.first).toEqual(new Uint8Array(32));
				expect(f.second).toEqual(new Uint8Array(32));
			}
		},
	);

	it("forwards aborts and clears PRF outputs after cancellation", async () => {
		const before = new AbortController();
		before.abort();
		const f = selectionFixture();
		await expect(f.select({ signal: before.signal })).rejects.toMatchObject({ name: "AbortError" });
		expect(f.get).not.toHaveBeenCalled();
		const after = new AbortController();
		const g = selectionFixture(() => after.abort());
		await expect(g.select({ signal: after.signal })).rejects.toMatchObject({ name: "AbortError" });
		expect(g.get.mock.calls[0]![0]!.signal).toBe(after.signal);
		expect(g.first).toEqual(new Uint8Array(32));
		expect(g.second).toEqual(new Uint8Array(32));
	});

	it("rechecks authority and cancellation after asynchronous browser discovery", async () => {
		const f = selectionFixture();
		let allowed = true;
		await expect(
			f.select({
				publicKeyCredential: {
					getClientCapabilities: async () => {
						allowed = false;
						return { "extension:prf": true };
					},
				},
				check: async () => {
					if (!allowed) throw new Error("Account changed");
				},
			}),
		).rejects.toThrow("Account changed");
		expect(f.get).not.toHaveBeenCalled();
		const controller = new AbortController();
		await expect(
			f.select({
				signal: controller.signal,
				publicKeyCredential: {
					getClientCapabilities: async () => {
						controller.abort();
						return { "extension:prf": true };
					},
				},
			}),
		).rejects.toMatchObject({ name: "AbortError" });
		expect(f.get).not.toHaveBeenCalled();
	});

	it("clears an already captured PRF result if a later extension property throws", async () => {
		const f = selectionFixture((a) => {
			const output = a.getClientExtensionResults() as { prf: { results: { second: unknown } } };
			Object.defineProperty(output.prf.results, "second", {
				get: () => {
					throw new Error("Broken extension");
				},
			});
			a.getClientExtensionResults = () => output;
		});
		await expect(f.select()).rejects.toThrow("Broken extension");
		expect(f.first).toEqual(new Uint8Array(32));
	});

	it("does not fall back to create when get is cancelled or returns no credential", async () => {
		const f = selectionFixture();
		f.get.mockResolvedValueOnce(null as unknown as PublicKeyCredential);
		await expect(f.select()).rejects.toThrow("existing protection passkey");
		f.get.mockRejectedValueOnce(new DOMException("Cancelled", "NotAllowedError"));
		await expect(f.select()).rejects.toMatchObject({ name: "NotAllowedError" });
		expect(f.create).not.toHaveBeenCalled();
	});
});

describe("separate protection passkey registration", () => {
	it("requests a fresh discoverable ES256 PRF credential without restricting the provider", async () => {
		const f = fixture();
		const binding = await f.enroll();
		expect(binding).toEqual({
			version: 1,
			credentialId: b64(id),
			rpId,
			origin,
			credentialTransports: ["internal", "hybrid"],
		});
		expect(f.create.mock.calls[0]![0]!.publicKey).toMatchObject({
			rp: { id: rpId },
			user: { id: expect.any(Uint8Array), displayName: "Grant protection" },
			pubKeyCredParams: [{ type: "public-key", alg: -7 }],
			authenticatorSelection: { residentKey: "required", userVerification: "required" },
			extensions: { prf: {} },
		});
		const firstRequest = f.create.mock.calls[0]![0]!.publicKey!;
		expect(firstRequest.authenticatorSelection).not.toHaveProperty("authenticatorAttachment");
		expect(firstRequest).not.toHaveProperty("hints");
		expect(new Uint8Array(firstRequest.challenge as ArrayBuffer)).toHaveLength(32);
		expect(new Uint8Array(firstRequest.user.id as ArrayBuffer)).toHaveLength(32);
		expect(firstRequest.challenge).not.toEqual(firstRequest.user.id);
		await f.enroll();
		const nextRequest = f.create.mock.calls[1]![0]!.publicKey!;
		expect(nextRequest.challenge).not.toEqual(firstRequest.challenge);
		expect(nextRequest.user.id).not.toEqual(firstRequest.user.id);
		expect(f.first).toEqual(new Uint8Array(32));
		expect(f.second).toEqual(new Uint8Array(32));
		expect(JSON.stringify(binding)).not.toContain("results");
	});

	it.each([
		["wrong origin", (r: Registration) => client(r, { origin: "https://evil.test" })],
		["wrong challenge", (r: Registration) => client(r, { challenge: "AAAA" })],
		["assertion instead of registration", (r: Registration) => client(r, { type: "webauthn.get" })],
		["cross origin", (r: Registration) => client(r, { crossOrigin: true })],
		["invalid cross origin", (r: Registration) => client(r, { crossOrigin: null })],
		[
			"noncanonical ID",
			(r: Registration) => {
				r.id += "=";
			},
		],
		[
			"different raw ID",
			(r: Registration) => {
				r.rawId = Uint8Array.of(1).buffer;
			},
		],
		[
			"not public key",
			(r: Registration) => {
				r.type = "password";
			},
		],
		[
			"wrong algorithm",
			(r: Registration) => {
				r.response.getPublicKeyAlgorithm = () => -257;
			},
		],
		[
			"unknown transports",
			(r: Registration) => {
				r.response.getTransports = () => ["smart-card"];
			},
		],
	] as const)("rejects %s and clears both PRF outputs", async (_label, mutate) => {
		const f = fixture(mutate);
		await expect(f.enroll()).rejects.toThrow();
		expect(f.first).toEqual(new Uint8Array(32));
		expect(f.second).toEqual(new Uint8Array(32));
	});

	it.each(["RP hash", "UP", "UV", "AT", "attested ID", "truncated"])(
		"rejects corrupt authenticator %s instead of returning saveable metadata",
		async (field) => {
			const f = fixture((r) => {
				const data = new Uint8Array(r.response.getAuthenticatorData());
				if (field === "RP hash") data[0] = data[0]! ^ 1;
				else if (field === "UP") data[32] = data[32]! & ~1;
				else if (field === "UV") data[32] = data[32]! & ~4;
				else if (field === "AT") data[32] = data[32]! & ~0x40;
				else if (field === "attested ID") data[55] = data[55]! ^ 1;
				else r.response.getAuthenticatorData = () => data.slice(0, 54).buffer;
			});
			await expect(f.enroll()).rejects.toThrow("relying party, user and attested credential");
			expect(f.first).toEqual(new Uint8Array(32));
		},
	);

	it.each([undefined, {}, { enabled: false }, { enabled: "true" }])(
		"requires explicit PRF support and gives actionable provider guidance (%j)",
		async (prf) => {
			const f = fixture((r) => {
				r.getClientExtensionResults = () => ({ prf });
			});
			await expect(f.enroll()).rejects.toThrow(
				/Google Password Manager.*security key.*cannot force/,
			);
		},
	);

	it("does not require registration result bytes and accepts omitted crossOrigin/transports", async () => {
		const f = fixture((r) => {
			client(r, { crossOrigin: undefined });
			r.getClientExtensionResults = () => ({ prf: { enabled: true } });
			delete (r.response as Partial<Registration["response"]>).getTransports;
		});
		expect(await f.enroll()).toEqual({ version: 1, credentialId: b64(id), rpId, origin });
	});

	it("clears unexpected result bytes when PRF was not enabled", async () => {
		const f = fixture((r) => {
			const extensions = r.getClientExtensionResults() as { prf: { enabled: boolean } };
			extensions.prf.enabled = false;
			r.getClientExtensionResults = () => extensions;
		});
		await expect(f.enroll()).rejects.toThrow("did not enable PRF");
		expect(f.first).toEqual(new Uint8Array(32));
		expect(f.second).toEqual(new Uint8Array(32));
	});

	it.each(["client JSON", "missing authenticator data", "invalid authenticator data"])(
		"rejects malformed %s and clears output bytes",
		async (field) => {
			const f = fixture((r) => {
				if (field === "client JSON") r.response.clientDataJSON = encoder.encode("not JSON").buffer;
				else if (field === "missing authenticator data")
					delete (r.response as Partial<Registration["response"]>).getAuthenticatorData;
				else r.response.getAuthenticatorData = () => null as unknown as ArrayBuffer;
			});
			await expect(f.enroll()).rejects.toThrow();
			expect(f.first).toEqual(new Uint8Array(32));
			expect(f.second).toEqual(new Uint8Array(32));
		},
	);

	it("rejects aborts before and after the prompt and clears a returned secret", async () => {
		const before = new AbortController();
		before.abort();
		const f = fixture();
		await expect(f.enroll({ signal: before.signal })).rejects.toMatchObject({ name: "AbortError" });
		expect(f.create).not.toHaveBeenCalled();
		const after = new AbortController();
		const g = fixture(() => after.abort());
		await expect(g.enroll({ signal: after.signal })).rejects.toMatchObject({ name: "AbortError" });
		expect(g.first).toEqual(new Uint8Array(32));
		expect(g.second).toEqual(new Uint8Array(32));
	});

	it.each([1, 2, 3, 4])(
		"fails closed when the account guard rejects checkpoint %i",
		async (failure) => {
			const f = fixture();
			let checks = 0;
			await expect(
				f.enroll({
					check: async () => {
						if (++checks === failure) throw new Error("Account changed");
					},
				}),
			).rejects.toThrow("Account changed");
			expect(f.create).toHaveBeenCalledTimes(failure < 3 ? 0 : 1);
			if (failure >= 3) {
				expect(f.first).toEqual(new Uint8Array(32));
				expect(f.second).toEqual(new Uint8Array(32));
			}
		},
	);

	it("checks an account change during digest before prompting", async () => {
		let allowed = true;
		const digest = crypto.subtle.digest.bind(crypto.subtle);
		vi.spyOn(crypto.subtle, "digest").mockImplementation(async (...args) => {
			const result = await digest(...args);
			allowed = false;
			return result;
		});
		const f = fixture();
		await expect(
			f.enroll({
				check: async () => {
					if (!allowed) throw new Error("Account changed");
				},
			}),
		).rejects.toThrow("Account changed");
		expect(f.create).not.toHaveBeenCalled();
	});

	it("uses the new credential independently of the root and binds unlocks to each grant scope", async () => {
		const root = Object.freeze({ credentialId: "AQIDBA", publicKey: "retained root" });
		const binding = await fixture().enroll();
		expect(binding.credentialId).not.toBe(root.credentialId);
		const get = vi.fn(async (request?: CredentialRequestOptions) => {
			const key = request!.publicKey!;
			const allowedId = new Uint8Array(key.allowCredentials![0]!.id as ArrayBuffer);
			expect(b64(allowedId)).toBe(binding.credentialId);
			const auth = new Uint8Array(37);
			auth.set(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(rpId))));
			auth[32] = 5;
			const first = (key.extensions as unknown as { prf: { eval: { first: Uint8Array } } }).prf.eval
				.first;
			const output = await crypto.subtle.digest("SHA-256", new Uint8Array(first));
			return {
				id: binding.credentialId,
				type: "public-key",
				rawId: allowedId.buffer,
				response: {
					authenticatorData: auth.buffer,
					clientDataJSON: encoder.encode(
						JSON.stringify({
							type: "webauthn.get",
							challenge: b64(new Uint8Array(key.challenge as ArrayBuffer)),
							origin,
						}),
					).buffer,
				},
				getClientExtensionResults: () => ({ prf: { results: { first: output } } }),
			} as unknown as PublicKeyCredential;
		});
		const unlock = (scope: string) =>
			createDelegateUnlock({ ...binding, scope, credentials: { get }, check: async () => {} });
		const protection = createDelegateProtection();
		const key = await unlock("grant-1")(protection);
		const envelope = await encryptDelegateSecret(key, Uint8Array.of(1, 2), "grant-1");
		const restored = await unlock("grant-1")(protection);
		expect(await decryptDelegateSecret(restored, envelope, "grant-1")).toEqual(Uint8Array.of(1, 2));
		const other = await unlock("grant-2")(protection);
		await expect(decryptDelegateSecret(other, envelope, "grant-1")).rejects.toThrow();
		expect(root).toEqual({ credentialId: "AQIDBA", publicKey: "retained root" });
	});
});

describe("saved protection passkey binding validation", () => {
	const valid: PasskeyPrfBinding = {
		version: 1,
		credentialId: b64(id),
		rpId,
		origin,
		credentialTransports: ["usb", "nfc"],
	};
	it("accepts public metadata without prompting", () => {
		expect(() =>
			assertPasskeyPrfBinding(JSON.parse(JSON.stringify(valid)), { rpId, origin }),
		).not.toThrow();
	});
	it("rejects inherited fields and accessor properties", () => {
		expect(() => assertPasskeyPrfBinding(Object.create(valid), { rpId, origin })).toThrow();
		const accessor = { ...valid };
		Object.defineProperty(accessor, "credentialId", { get: () => valid.credentialId });
		expect(() => assertPasskeyPrfBinding(accessor, { rpId, origin })).toThrow();
	});
	it.each([
		null,
		[],
		{ ...valid, version: 2 },
		{ ...valid, credentialId: "" },
		{ ...valid, credentialId: "AB" },
		{ ...valid, credentialId: "AA==" },
		{ ...valid, credentialId: b64(new Uint8Array(1025)) },
		{ ...valid, origin: "https://evil.test" },
		{ ...valid, rpId: "evil.test" },
		{ ...valid, secret: new Uint8Array(32) },
		{ ...valid, credentialTransports: ["smart-card"] },
		{ ...valid, credentialTransports: ["usb", "usb"] },
		{ ...valid, credentialTransports: "usb" },
		{ ...valid, credentialTransports: undefined },
		{ ...valid, credentialTransports: [null] },
	])("rejects corrupt or foreign metadata (%j)", (value) => {
		expect(() => assertPasskeyPrfBinding(value, { rpId, origin })).toThrow();
	});
	it.each([
		{ rpId, origin: `${origin}/` },
		{ rpId, origin: "null" },
		{ rpId: "test/path", origin },
		{ rpId: "other.test", origin },
	])("rejects invalid expected context without prompting (%j)", async (expected) => {
		const create = vi.fn();
		expect(() => assertPasskeyPrfBinding(valid, expected)).toThrow();
		await expect(
			createPasskeyPrfBinding({ ...expected, credentials: { create } }),
		).rejects.toThrow();
		expect(create).not.toHaveBeenCalled();
	});
});
