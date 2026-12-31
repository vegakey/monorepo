import { randomBytes } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { describe, expect, it } from "vitest";
import {
	extractNativeMlDsa44PublicKey,
	verifyNativePasskeyAuthentication,
	verifyNativePasskeyRegistration,
} from "../../src/api/auth/native-passkey";
import { createPasskeyFixture } from "./passkey-fixture";
import { createNativePasskeyFixture, NATIVE_ORIGIN, NATIVE_RP } from "./native-passkey-fixture";

const challenge = randomBytes(32).toString("base64url");
const expected = {
	expectedChallenge: challenge,
	expectedOrigin: NATIVE_ORIGIN,
	expectedRPID: NATIVE_RP,
};

describe("native ML-DSA-44 WebAuthn verification", () => {
	it("verifies a real packed self-attestation and signed assertion with RFC9964 COSE encoding", async () => {
		const key = createNativePasskeyFixture();
		const result = await verifyNativePasskeyRegistration({
			...expected,
			algorithm: "ml-dsa-44",
			response: key.registration(challenge),
		});
		expect(result.verified).toBe(true);
		expect(extractNativeMlDsa44PublicKey(result.registrationInfo!.credential.publicKey)).toEqual(
			new Uint8Array(key.publicKey),
		);
		const assertion = await verifyNativePasskeyAuthentication({
			...expected,
			response: key.authentication(challenge),
			credential: {
				id: key.id,
				publicKey: result.registrationInfo!.credential.publicKey,
				counter: 0,
			},
		});
		expect(assertion.verified).toBe(true);
		expect(assertion.authenticationInfo.newCounter).toBe(1);
	});

	it("retains standard none attestation without inventing proof of possession", async () => {
		const key = createNativePasskeyFixture();
		expect(
			(
				await verifyNativePasskeyRegistration({
					...expected,
					algorithm: "ml-dsa-44",
					response: key.registration(challenge, { fmt: "none" }),
				})
			).verified,
		).toBe(true);
	});

	it.each([
		{ flags: 0x41 },
		{ flags: 0x44 },
		{ origin: "https://wrong.example.test" },
		{ rp: "wrong.test" },
		{ crossOrigin: true },
		{ crossOrigin: "false" },
		{ topOrigin: NATIVE_ORIGIN },
		{ corruptSignature: true },
	])("rejects registration security violation %j", async (options) => {
		const key = createNativePasskeyFixture();
		await expect(
			verifyNativePasskeyRegistration({
				...expected,
				algorithm: "ml-dsa-44",
				response: key.registration(challenge, options),
			}),
		).rejects.toThrow();
	});

	it.each([
		{ flags: 1 },
		{ flags: 4 },
		{ origin: "https://wrong.example.test" },
		{ rp: "wrong.test" },
		{ crossOrigin: true },
		{ crossOrigin: "false" },
		{ topOrigin: NATIVE_ORIGIN },
		{ counter: 0 },
	])("rejects genuinely signed assertion security violation %j", async (options) => {
		const key = createNativePasskeyFixture();
		await expect(
			verifyNativePasskeyAuthentication({
				...expected,
				response: key.authentication(challenge, { counter: 2, ...options }),
				credential: {
					id: key.id,
					publicKey: key.credentialPublicKey,
					counter: 1,
				},
			}),
		).rejects.toThrow();
	});

	it("rejects changed challenge, credential ID, rawId, signature bytes and signature width", async () => {
		const key = createNativePasskeyFixture();
		const credential = { id: key.id, publicKey: key.credentialPublicKey, counter: 0 };
		for (const mutation of ["challenge", "credential", "rawId", "signature", "width"] as const) {
			const response = key.authentication(
				mutation === "challenge" ? randomBytes(32).toString("base64url") : challenge,
			);
			if (mutation === "credential")
				response.id = response.rawId = randomBytes(32).toString("base64url");
			if (mutation === "rawId") response.rawId = randomBytes(32).toString("base64url");
			if (mutation === "signature") {
				const sig = Buffer.from(response.response.signature, "base64url");
				sig[100] = sig[100]! ^ 1;
				response.response.signature = sig.toString("base64url");
			}
			if (mutation === "width")
				response.response.signature = Buffer.alloc(2419).toString("base64url");
			await expect(
				verifyNativePasskeyAuthentication({ ...expected, response, credential }),
			).rejects.toThrow();
		}
	});

	it("rejects malformed public COSE keys including private material, wrong widths and duplicate labels", async () => {
		const key = createNativePasskeyFixture();
		const bad = [
			new Map<number, number | Uint8Array>([
				[1, 2],
				[3, -48],
				[-1, key.publicKey],
			]),
			new Map<number, number | Uint8Array>([
				[1, 7],
				[3, -7],
				[-1, key.publicKey],
			]),
			new Map<number, number | Uint8Array>([
				[1, 7],
				[3, -48],
				[-1, new Uint8Array(1311)],
			]),
			new Map<number, number | Uint8Array>([
				[1, 7],
				[3, -48],
				[-1, key.publicKey],
				[-2, new Uint8Array(32)],
			]),
		];
		for (const map of bad) {
			const bytes = isoCBOR.encode(map);
			expect(() => extractNativeMlDsa44PublicKey(bytes)).toThrow();
			await expect(
				verifyNativePasskeyRegistration({
					...expected,
					algorithm: "ml-dsa-44",
					response: key.registration(challenge, { fmt: "none", publicKey: bytes }),
				}),
			).rejects.toThrow();
		}
		const duplicate = Buffer.concat([
			Buffer.from([0xa4, 0x01, 0x07]),
			Buffer.from(key.credentialPublicKey).subarray(1),
		]);
		expect(() => extractNativeMlDsa44PublicKey(duplicate)).toThrow();
		expect(() =>
			extractNativeMlDsa44PublicKey(Buffer.concat([key.credentialPublicKey, Buffer.from([0])])),
		).toThrow();
		await expect(
			verifyNativePasskeyRegistration({
				...expected,
				algorithm: "ml-dsa-44",
				response: key.registration(challenge, { fmt: "none", publicKey: duplicate }),
			}),
		).rejects.toThrow();
	});

	it("keeps ES256 sign-in legitimate while forbidding classical keys as ML-DSA roots or opt-in enrollment", async () => {
		const key = createPasskeyFixture();
		const response = key.registration(challenge);
		const enrolled = await verifyNativePasskeyRegistration({
			...expected,
			response: {
				...response,
				type: "public-key",
				response: { ...response.response, transports: ["internal"] },
			},
		});
		const credential = enrolled.registrationInfo!.credential;
		expect(() => extractNativeMlDsa44PublicKey(credential.publicKey)).toThrow();
		await expect(
			verifyNativePasskeyRegistration({
				...expected,
				algorithm: "ml-dsa-44",
				response: {
					...response,
					type: "public-key",
					response: { ...response.response, transports: ["internal"] },
				},
			}),
		).rejects.toThrow();
		const assertion = key.authentication(challenge);
		expect(
			(
				await verifyNativePasskeyAuthentication({
					...expected,
					credential,
					response: { ...assertion, type: "public-key" },
				})
			).verified,
		).toBe(true);
		const mlDsa = createNativePasskeyFixture();
		expect(
			(
				await verifyNativePasskeyRegistration({
					...expected,
					response: mlDsa.registration(challenge),
				})
			).verified,
		).toBe(true);
	});
});
