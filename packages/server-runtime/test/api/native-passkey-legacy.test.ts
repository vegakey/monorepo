import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { describe, expect, it } from "vitest";
import {
	accountPasskeyAlgorithms,
	nativePasskeyAlgorithm,
	verifyNativePasskeyAuthentication,
} from "../../src/api/auth/native-passkey";
import { createNativePasskeyFixture, NATIVE_ORIGIN, NATIVE_RP } from "./native-passkey-fixture";

describe("legacy account passkey authentication", () => {
	it("offers only supported wallet algorithms for new credentials", () => {
		expect(accountPasskeyAlgorithms()).toEqual([-48, -7]);
		expect(accountPasskeyAlgorithms("es256")).toEqual([-7]);
		expect(accountPasskeyAlgorithms("ml-dsa-44")).toEqual([-48]);
	});

	it.each(["ed25519", "rsa"] as const)(
		"retains real %s assertions without classifying them as native wallet keys",
		async (algorithm) => {
			const pair =
				algorithm === "ed25519"
					? generateKeyPairSync("ed25519")
					: generateKeyPairSync("rsa", { modulusLength: 2048 });
			const jwk = pair.publicKey.export({ format: "jwk" });
			const cose =
				algorithm === "ed25519"
					? new Map<number, number | Uint8Array>([
							[1, 1],
							[3, -8],
							[-1, 6],
							[-2, Buffer.from(jwk.x!, "base64url")],
						])
					: new Map<number, number | Uint8Array>([
							[1, 3],
							[3, -257],
							[-1, Buffer.from(jwk.n!, "base64url")],
							[-2, Buffer.from(jwk.e!, "base64url")],
						]);
			const publicKey = isoCBOR.encode(cose);
			const challenge = randomBytes(32).toString("base64url");
			const response = createNativePasskeyFixture("es256").authentication(challenge);
			const signed = Buffer.concat([
				Buffer.from(response.response.authenticatorData, "base64url"),
				createHash("sha256")
					.update(Buffer.from(response.response.clientDataJSON, "base64url"))
					.digest(),
			]);
			const signature = sign(algorithm === "ed25519" ? null : "sha256", signed, pair.privateKey);
			response.response.signature = signature.toString("base64url");
			const input = {
				response,
				expectedChallenge: challenge,
				expectedOrigin: NATIVE_ORIGIN,
				expectedRPID: NATIVE_RP,
				credential: { id: response.id, publicKey, counter: 0 },
			};
			expect(nativePasskeyAlgorithm(publicKey)).toBe("other");
			expect((await verifyNativePasskeyAuthentication(input)).verified).toBe(true);
			signature[0] = signature[0]! ^ 1;
			response.response.signature = signature.toString("base64url");
			await expect(verifyNativePasskeyAuthentication(input)).rejects.toThrow();
		},
	);
});
