import { createHash, ECDH, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const hash = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest();
export const NATIVE_ORIGIN = "https://account.example.test";
export const NATIVE_RP = "example.test";

/** Real native crypto signatures over the exact WebAuthn signature base, never canned signatures. */
export function createNativePasskeyFixture(algorithm: "es256" | "ml-dsa-44" = "ml-dsa-44") {
	const pair =
		algorithm === "es256"
			? generateKeyPairSync("ec", { namedCurve: "prime256v1" })
			: generateKeyPairSync("ml-dsa-44");
	const jwk = pair.publicKey.export({ format: "jwk" }) as { pub: string; x: string; y: string };
	const x = algorithm === "es256" ? Buffer.from(jwk.x, "base64url") : undefined;
	const y = algorithm === "es256" ? Buffer.from(jwk.y, "base64url") : undefined;
	const publicKey =
		algorithm === "es256"
			? ECDH.convertKey(
					Buffer.concat([Buffer.from([4]), x!, y!]),
					"prime256v1",
					undefined,
					undefined,
					"compressed",
				)
			: Buffer.from(jwk.pub, "base64url");
	if (typeof publicKey === "string") throw new Error("Expected binary public key.");
	const id = b64(randomBytes(32));
	const cose =
		algorithm === "es256"
			? new Map<number, number | Uint8Array>([
					[1, 2],
					[3, -7],
					[-1, 1],
					[-2, x!],
					[-3, y!],
				])
			: new Map<number, number | Uint8Array>([
					[1, 7],
					[3, -48],
					[-1, publicKey],
				]);
	const credentialPublicKey = isoCBOR.encode(cose);
	function data(
		type: string,
		challenge: string,
		options: {
			origin?: string;
			rp?: string;
			flags?: number;
			counter?: number;
			crossOrigin?: unknown;
			topOrigin?: string;
		},
	) {
		const clientData = Buffer.from(
			JSON.stringify({
				type,
				challenge,
				origin: options.origin ?? NATIVE_ORIGIN,
				crossOrigin: options.crossOrigin ?? false,
				...(options.topOrigin ? { topOrigin: options.topOrigin } : {}),
			}),
		);
		const counter = Buffer.alloc(4);
		counter.writeUInt32BE(options.counter ?? 0);
		return {
			clientData,
			authData: Buffer.concat([
				hash(options.rp ?? NATIVE_RP),
				Buffer.from([options.flags ?? 5]),
				counter,
			]),
		};
	}
	return {
		id,
		algorithm,
		publicKey,
		credentialPublicKey,
		cose,
		registration(
			challenge: string,
			options: {
				origin?: string;
				rp?: string;
				flags?: number;
				counter?: number;
				crossOrigin?: unknown;
				topOrigin?: string;
				publicKey?: Uint8Array;
				fmt?: "none" | "packed";
				corruptSignature?: boolean;
			} = {},
		): RegistrationResponseJSON {
			const { clientData, authData: header } = data("webauthn.create", challenge, {
				...options,
				flags: options.flags ?? 0x45,
			});
			const length = Buffer.alloc(2);
			length.writeUInt16BE(Buffer.from(id, "base64url").length);
			const authData = Buffer.concat([
				header,
				Buffer.alloc(16),
				length,
				Buffer.from(id, "base64url"),
				options.publicKey ?? credentialPublicKey,
			]);
			const signature = sign(
				algorithm === "es256" ? "sha256" : null,
				Buffer.concat([authData, hash(clientData)]),
				pair.privateKey,
			);
			if (options.corruptSignature)
				signature[signature.length - 1] = signature[signature.length - 1]! ^ 1;
			const fmt = options.fmt ?? "packed";
			return {
				id,
				rawId: id,
				type: "public-key",
				clientExtensionResults: {},
				response: {
					clientDataJSON: b64(clientData),
					transports: ["internal"],
					attestationObject: b64(
						isoCBOR.encode(
							new Map<string, string | Uint8Array | Map<string, number | Uint8Array>>([
								["fmt", fmt],
								["authData", authData],
								[
									"attStmt",
									fmt === "none"
										? new Map()
										: new Map<string, number | Uint8Array>([
												["alg", algorithm === "es256" ? -7 : -48],
												["sig", signature],
											]),
								],
							]),
						),
					),
				},
			};
		},
		authentication(
			challenge: string,
			options: {
				origin?: string;
				rp?: string;
				flags?: number;
				counter?: number;
				crossOrigin?: unknown;
				topOrigin?: string;
			} = {},
		): AuthenticationResponseJSON {
			const { clientData, authData } = data("webauthn.get", challenge, {
				...options,
				counter: options.counter ?? 1,
			});
			return {
				id,
				rawId: id,
				type: "public-key",
				clientExtensionResults: {},
				response: {
					clientDataJSON: b64(clientData),
					authenticatorData: b64(authData),
					signature: b64(
						sign(
							algorithm === "es256" ? "sha256" : null,
							Buffer.concat([authData, hash(clientData)]),
							pair.privateKey,
						),
					),
				},
			};
		},
	};
}
