import { randomBytes } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { describe, expect, it } from "vitest";
import {
	extractNativeMlDsa44PublicKey,
	extractNativePasskeyPublicKey,
	verifyNativePasskeyAuthentication,
	verifyNativePasskeyRegistration,
} from "../../src/api/auth/native-passkey";
import { createNativePasskeyFixture, NATIVE_ORIGIN, NATIVE_RP } from "./native-passkey-fixture";

const challenge = randomBytes(32).toString("base64url");
const expected = {
	expectedChallenge: challenge,
	expectedOrigin: NATIVE_ORIGIN,
	expectedRPID: NATIVE_RP,
};

describe("native ES256 WebAuthn verification", () => {
	it("verifies real packed ES256 registration and assertion and extracts the exact compressed P-256 key", async () => {
		const key = createNativePasskeyFixture("es256");
		const enrolled = await verifyNativePasskeyRegistration({
			...expected,
			algorithm: "es256",
			response: key.registration(challenge),
		});
		const credential = enrolled.registrationInfo!.credential;
		expect(extractNativePasskeyPublicKey(credential.publicKey)).toEqual({
			algorithm: "es256",
			publicKey: new Uint8Array(key.publicKey),
		});
		expect(key.publicKey).toHaveLength(33);
		expect([2, 3]).toContain(key.publicKey[0]);
		const x = key.cose.get(-2) as Uint8Array;
		const y = key.cose.get(-3) as Uint8Array;
		expect(key.publicKey).toEqual(Buffer.concat([Buffer.from([2 | (y[31]! & 1)]), x]));
		expect(() => extractNativeMlDsa44PublicKey(credential.publicKey)).toThrow();
		expect(
			(
				await verifyNativePasskeyAuthentication({
					...expected,
					credential,
					response: key.authentication(challenge),
				})
			).verified,
		).toBe(true);
	});

	it("keeps ML-DSA extraction compatible and forbids changing an explicit ES256 ceremony to ML-DSA", async () => {
		const key = createNativePasskeyFixture();
		expect(extractNativePasskeyPublicKey(key.credentialPublicKey)).toEqual({
			algorithm: "ml-dsa-44",
			publicKey: new Uint8Array(key.publicKey),
		});
		await expect(
			verifyNativePasskeyRegistration({
				...expected,
				algorithm: "es256",
				response: key.registration(challenge),
			}),
		).rejects.toThrow();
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
	])("rejects genuinely signed registration violation %j", async (options) => {
		const key = createNativePasskeyFixture("es256");
		await expect(
			verifyNativePasskeyRegistration({
				...expected,
				algorithm: "es256",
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
	])("rejects genuinely signed assertion violation %j", async (options) => {
		const key = createNativePasskeyFixture("es256");
		await expect(
			verifyNativePasskeyAuthentication({
				...expected,
				response: key.authentication(challenge, { counter: 2, ...options }),
				credential: { id: key.id, publicKey: key.credentialPublicKey, counter: 1 },
			}),
		).rejects.toThrow();
	});

	it("rejects altered IDs, challenge, signature and malformed DER widths", async () => {
		const key = createNativePasskeyFixture("es256");
		const credential = { id: key.id, publicKey: key.credentialPublicKey, counter: 0 };
		for (const mutation of [
			"id",
			"rawId",
			"challenge",
			"signature",
			"trailing",
			"oversized",
			"p1363",
		] as const) {
			const response = key.authentication(
				mutation === "challenge" ? randomBytes(32).toString("base64url") : challenge,
			);
			if (mutation === "id") response.id = response.rawId = randomBytes(32).toString("base64url");
			if (mutation === "rawId") response.rawId = randomBytes(32).toString("base64url");
			let signature = Buffer.from(response.response.signature, "base64url");
			if (mutation === "signature")
				signature[signature.length - 1] = signature[signature.length - 1]! ^ 1;
			if (mutation === "trailing") signature = Buffer.concat([signature, Buffer.from([0])]);
			if (mutation === "oversized") signature = Buffer.alloc(73);
			if (mutation === "p1363") signature = Buffer.alloc(64);
			response.response.signature = signature.toString("base64url");
			await expect(
				verifyNativePasskeyAuthentication({ ...expected, response, credential }),
			).rejects.toThrow();
		}
	});

	it("rejects malformed EC2 COSE, private material, off-curve coordinates and duplicate labels", async () => {
		const key = createNativePasskeyFixture("es256");
		const mutations: [number, number | Uint8Array][] = [
			[1, 7],
			[3, -48],
			[-1, 2],
			[-2, new Uint8Array(31)],
			[-3, new Uint8Array(31)],
			[-4, new Uint8Array(32)],
		];
		const bad = mutations.map(([label, value]) => {
			const map = new Map(key.cose);
			map.set(label, value);
			return isoCBOR.encode(map);
		});
		const offCurve = new Map(key.cose);
		offCurve.set(-2, new Uint8Array(32));
		offCurve.set(-3, new Uint8Array(32));
		bad.push(isoCBOR.encode(offCurve));
		bad.push(
			Buffer.concat([Buffer.from([0xa6, 1, 2]), Buffer.from(key.credentialPublicKey).subarray(1)]),
		);
		for (const publicKey of bad) {
			expect(() => extractNativePasskeyPublicKey(publicKey)).toThrow();
			await expect(
				verifyNativePasskeyRegistration({
					...expected,
					algorithm: "es256",
					response: key.registration(challenge, { fmt: "none", publicKey }),
				}),
			).rejects.toThrow();
		}
	});
});
