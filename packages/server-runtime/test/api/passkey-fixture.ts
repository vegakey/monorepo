import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";
const b64 = (value: Uint8Array) => Buffer.from(value).toString("base64url");

export function registration(challenge: string, options = {}) {
	return createPasskeyFixture().registration(challenge, options);
}

export function createPasskeyFixture() {
	const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
	const jwk = pair.publicKey.export({
		format: "jwk",
	});
	const id = randomBytes(32);
	return {
		registration(
			challenge: string,
			{ uv = true, origin = "https://account.example.test", rp = "example.test" } = {},
		) {
			const cose = isoCBOR.encode(
				new Map<number, number | Uint8Array>([
					[1, 2],
					[3, -7],
					[-1, 1],
					[-2, new Uint8Array(Buffer.from(jwk.x!, "base64url"))],
					[-3, new Uint8Array(Buffer.from(jwk.y!, "base64url"))],
				]),
			);
			const length = Buffer.alloc(2);
			length.writeUInt16BE(id.length);
			const authData = Buffer.concat([
				createHash("sha256").update(rp).digest(),
				Buffer.from([uv ? 0x45 : 0x41]),
				Buffer.alloc(4),
				Buffer.alloc(16),
				length,
				id,
				cose,
			]);
			return {
				id: b64(id),
				rawId: b64(id),
				type: "public-key",
				response: {
					clientDataJSON: b64(
						Buffer.from(
							JSON.stringify({ type: "webauthn.create", challenge, origin, crossOrigin: false }),
						),
					),
					attestationObject: b64(
						isoCBOR.encode(
							new Map<string, string | Map<string, never> | Uint8Array>([
								["fmt", "none"],
								["attStmt", new Map<string, never>()],
								["authData", new Uint8Array(authData)],
							]),
						),
					),
					transports: ["internal"],
				},
				clientExtensionResults: {},
			};
		},
		authentication(
			challenge: string,
			{ uv = true, origin = "https://account.example.test", rp = "example.test", counter = 1 } = {},
		) {
			const clientData = Buffer.from(
				JSON.stringify({ type: "webauthn.get", challenge, origin, crossOrigin: false }),
			);
			const count = Buffer.alloc(4);
			count.writeUInt32BE(counter);
			const authData = Buffer.concat([
				createHash("sha256").update(rp).digest(),
				Buffer.from([uv ? 0x05 : 0x01]),
				count,
			]);
			return {
				id: b64(id),
				rawId: b64(id),
				type: "public-key",
				response: {
					clientDataJSON: b64(clientData),
					authenticatorData: b64(authData),
					signature: b64(
						sign(
							"sha256",
							Buffer.concat([authData, createHash("sha256").update(clientData).digest()]),
							pair.privateKey,
						),
					),
				},
				clientExtensionResults: {},
			};
		},
	};
}

/** Test-only persistence for the real signup verifier and cookie/session handler. */
export function createMemoryAccountPasskeySignupStore(
	data: Record<string, Record<string, unknown>[]>,
): import("../../src/api/auth/passkey-signup").PasskeySignupStore {
	return {
		async create(input) {
			if (data.passkey?.some((key) => key.credentialID === input.credential.id)) {
				throw new Error("Duplicate credential");
			}
			const now = new Date();
			const user = {
				id: input.userId,
				name: input.accountName,
				email: null,
				emailVerified: false,
				createdAt: input.createdAt,
				updatedAt: now,
			};
			const session = {
				id: crypto.randomUUID(),
				userId: input.userId,
				token: input.sessionToken,
				expiresAt: input.expiresAt,
				createdAt: now,
				updatedAt: now,
				userAgent: input.userAgent,
				ipAddress: "",
			};
			const key = input.credential;
			const passkey = {
				id: input.passkeyId,
				userId: input.userId,
				name: input.name,
				credentialID: key.id,
				publicKey: key.publicKey,
				counter: key.counter,
				deviceType: key.deviceType,
				backedUp: key.backedUp,
				transports: key.transports,
				aaguid: key.aaguid,
				createdAt: input.createdAt,
			};
			data.user!.push(user);
			data.passkey!.push(passkey);
			data.session!.push(session);
			// Pinned Better Auth types require string email even though the plugin
			// schema and PostgreSQL now permit NULL. Preserve NULL at runtime.
			return { user: user as unknown as import("better-auth").User, session };
		},
	};
}
