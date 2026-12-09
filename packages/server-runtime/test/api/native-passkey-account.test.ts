import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { describe, expect, it } from "vitest";
import type { VegakeyAuth } from "../../src/api/auth/auth";
import { createAccountPasskeySignupPlugin } from "../../src/api/auth/passkey-signup";
import {
	accountPasskeyConfig,
	createAccountPasskeyHandler,
	createAccountPasskeyPlugin,
} from "../../src/api/auth/passkeys";
import {
	extractNativeMlDsa44PublicKey,
	extractNativePasskeyPublicKey,
} from "../../src/api/auth/native-passkey";
import { createApiServer } from "../../src/api/server";
import { createMemoryAccountPasskeySignupStore, createPasskeyFixture } from "./passkey-fixture";
import { createNativePasskeyFixture, NATIVE_ORIGIN, NATIVE_RP } from "./native-passkey-fixture";

const API = "https://api.example.test";
const ROOT = "/api/v1/account/passkey";
const OTHER = "https://playground.example.test";

function setup() {
	const data: Record<string, Record<string, unknown>[]> = {
		user: [],
		session: [],
		account: [],
		verification: [],
		passkey: [],
	};
	const config = accountPasskeyConfig(NATIVE_RP, [NATIVE_ORIGIN, OTHER]);
	const raw = betterAuth({
		baseURL: API,
		secret: "native-passkey-test-secret-at-least-32-bytes",
		database: memoryAdapter(data),
		trustedOrigins: [API, NATIVE_ORIGIN, OTHER],
		plugins: [
			createAccountPasskeyPlugin(config),
			createAccountPasskeySignupPlugin(config, createMemoryAccountPasskeySignupStore(data)),
		],
		telemetry: { enabled: false },
		logger: { disabled: true },
		rateLimit: { enabled: false },
	});
	const original = raw.handler.bind(raw);
	const handler = createAccountPasskeyHandler(
		config,
		"/api/auth",
		raw.api.getSession.bind(raw.api),
		original,
	);
	const auth = Object.assign(raw, {
		handler: (request: Request) =>
			new URL(request.url).pathname.startsWith("/api/auth/passkey/")
				? handler(request)
				: original(request),
	}) as unknown as VegakeyAuth;
	const app = createApiServer({
		apiOrigin: API,
		auth,
		allowedOrigins: [API, NATIVE_ORIGIN, OTHER],
	});
	const cookies = new Map<string, string>();
	async function call(path: string, body?: unknown, origin = NATIVE_ORIGIN) {
		const response = await app.handle(
			new Request(`${API}${path}`, {
				method: body === undefined ? "GET" : "POST",
				headers: {
					origin,
					cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
					"content-type": "application/json",
				},
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
			}),
		);
		for (const cookie of response.headers.getSetCookie()) {
			const pair = cookie.split(";", 1)[0]!;
			const index = pair.indexOf("=");
			cookies.set(pair.slice(0, index), pair.slice(index + 1));
		}
		return response;
	}
	async function classicalAccount() {
		const options = await (await call(`${ROOT}/signup-options`)).json();
		expect(options.pubKeyCredParams.map((item: { alg: number }) => item.alg)).toContain(-7);
		const key = createPasskeyFixture();
		expect(
			(await call(`${ROOT}/signup-verify`, { response: key.registration(options.challenge) }))
				.status,
		).toBe(200);
		return key;
	}
	return { data, cookies, call, classicalAccount };
}

describe("native account passkey ceremonies", () => {
	it("prefers ML-DSA during default account creation with ES256 fallback available", async () => {
		const h = setup();
		const options = await (await h.call(`${ROOT}/signup-options`)).json();
		expect(options.pubKeyCredParams.map((item: { alg: number }) => item.alg)).toEqual([-48, -7]);
		const key = createNativePasskeyFixture("es256");
		const response = await h.call(`${ROOT}/signup-verify`, {
			response: key.registration(options.challenge),
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			verified: true,
			passkeyId: h.data.passkey![0]!.id,
			credentialId: key.id,
			algorithm: "es256",
		});
		expect(
			extractNativePasskeyPublicKey(Buffer.from(h.data.passkey![0]!.publicKey as string, "base64"))
				.publicKey,
		).toEqual(new Uint8Array(key.publicKey));
	});

	it.each([`${ROOT}/registration-options`, "/api/auth/passkey/generate-register-options"])(
		"explicitly enrolls ES256 through %s and reports the exact new credential",
		async (path) => {
			const h = setup();
			await h.classicalAccount();
			const options = await (await h.call(`${path}?algorithm=es256`)).json();
			expect(options.pubKeyCredParams).toEqual([{ type: "public-key", alg: -7 }]);
			expect(options.authenticatorSelection.authenticatorAttachment).toBe("platform");
			expect(options.hints).toEqual(["client-device"]);
			const key = createNativePasskeyFixture("es256");
			const response = await h.call(`${ROOT}/registration-verify`, {
				response: key.registration(options.challenge),
			});
			expect(response.status).toBe(200);
			const row = h.data.passkey!.find((candidate) => candidate.credentialID === key.id)!;
			expect(await response.json()).toEqual({
				verified: true,
				passkeyId: row.id,
				credentialId: key.id,
				algorithm: "es256",
			});
			const list = await (await h.call("/api/v1/account/passkeys")).json();
			expect(list.find((item: { id: string }) => item.id === row.id)).toMatchObject({
				credentialId: key.id,
				algorithm: "es256",
			});
			h.cookies.clear();
			const authentication = await (await h.call(`${ROOT}/authentication-options`)).json();
			expect(
				(
					await h.call(`${ROOT}/authentication-verify`, {
						response: key.authentication(authentication.challenge),
					})
				).status,
			).toBe(200);
		},
	);

	it.each([`${ROOT}/registration-options`, "/api/auth/passkey/generate-register-options"])(
		"adds an explicit native credential through %s, selects metadata and signs back in",
		async (path) => {
			const h = setup();
			await h.classicalAccount();
			const initialAccount = h.data.user![0]!.id;
			const optionsResponse = await h.call(`${path}?algorithm=ml-dsa-44`);
			expect(optionsResponse.status).toBe(200);
			const options = await optionsResponse.json();
			expect(options.pubKeyCredParams).toEqual([{ type: "public-key", alg: -48 }]);
			expect(options.authenticatorSelection.authenticatorAttachment).toBeUndefined();
			expect(options.authenticatorSelection.userVerification).toBe("required");
			expect(options.hints).toEqual([]);
			expect(options.excludeCredentials).toEqual([]);
			const key = createNativePasskeyFixture();
			expect(
				(
					await h.call(`${ROOT}/registration-verify`, {
						response: key.registration(options.challenge),
						name: "Wallet passkey",
					})
				).status,
			).toBe(200);
			expect(h.data.passkey).toHaveLength(2);
			const row = h.data.passkey!.find((candidate) => candidate.credentialID === key.id)!;
			expect(row.userId).toBe(initialAccount);
			expect(extractNativeMlDsa44PublicKey(Buffer.from(row.publicKey as string, "base64"))).toEqual(
				new Uint8Array(key.publicKey),
			);
			const list = await (await h.call("/api/v1/account/passkeys")).json();
			expect(list.map((item: { algorithm: string }) => item.algorithm)).toEqual([
				"es256",
				"ml-dsa-44",
			]);
			expect(list.every((item: Record<string, unknown>) => item.publicKey === undefined)).toBe(
				true,
			);
			const nextOptions = await (await h.call(`${path}?algorithm=ml-dsa-44`)).json();
			expect(nextOptions.excludeCredentials.map((item: { id: string }) => item.id)).toEqual([
				key.id,
			]);
			const ordinary = await (await h.call(path)).json();
			expect(ordinary.excludeCredentials).toHaveLength(2);
			expect(ordinary.pubKeyCredParams.map((item: { alg: number }) => item.alg)).toEqual([-48, -7]);
			h.cookies.clear();
			const signIn = await (await h.call(`${ROOT}/authentication-options`)).json();
			expect(
				(
					await h.call(`${ROOT}/authentication-verify`, {
						response: key.authentication(signIn.challenge),
					})
				).status,
			).toBe(200);
			expect(row.counter).toBe(1);
			const session = await (await h.call("/api/v1/account/session")).json();
			expect(session.user.id).toBe(initialAccount);
		},
	);

	it.each([`${ROOT}/signup-options`, "/api/auth/passkey/signup-options"])(
		"creates a native passkey-only account through explicit opt-in %s",
		async (path) => {
			const h = setup();
			const response = await h.call(`${path}?algorithm=ml-dsa-44`);
			expect(response.status).toBe(200);
			const options = await response.json();
			expect(options.pubKeyCredParams).toEqual([{ type: "public-key", alg: -48 }]);
			expect(options.authenticatorSelection.authenticatorAttachment).toBeUndefined();
			const key = createNativePasskeyFixture();
			expect(
				(await h.call(`${ROOT}/signup-verify`, { response: key.registration(options.challenge) }))
					.status,
			).toBe(200);
			expect(h.data.user).toHaveLength(1);
			expect(h.data.user![0]!.email).toBeNull();
			h.cookies.clear();
			const auth = await (await h.call(`${ROOT}/authentication-options`)).json();
			expect(
				(
					await h.call(`${ROOT}/authentication-verify`, {
						response: key.authentication(auth.challenge),
					})
				).status,
			).toBe(200);
		},
	);

	it("cannot downgrade an opted-in ceremony or reuse the consumed failure", async () => {
		const h = setup();
		await h.classicalAccount();
		const options = await (await h.call(`${ROOT}/registration-options?algorithm=ml-dsa-44`)).json();
		const key = createPasskeyFixture();
		expect(
			(
				await h.call(`${ROOT}/registration-verify`, {
					response: key.registration(options.challenge),
				})
			).status,
		).toBe(401);
		const native = createNativePasskeyFixture();
		expect(
			(
				await h.call(`${ROOT}/registration-verify`, {
					response: native.registration(options.challenge),
				})
			).status,
		).toBe(401);
		expect(h.data.passkey).toHaveLength(1);
	});

	it.each(["null", '"unexpected"', "[]", "{", "{}"])(
		"rejects malformed stored ceremony %s before reading its fields",
		async (serialized) => {
			for (const ceremony of ["registration", "authentication"] as const) {
				const h = setup();
				const key = await h.classicalAccount();
				if (ceremony === "authentication") h.cookies.clear();
				const options = await (await h.call(`${ROOT}/${ceremony}-options`)).json();
				const pending = h.data.verification!.find(
					(row) => typeof row.value === "string" && row.value.includes(options.challenge),
				)!;
				pending.value = serialized;
				const response =
					ceremony === "registration"
						? key.registration(options.challenge)
						: key.authentication(options.challenge);
				const verify = () => h.call(`${ROOT}/${ceremony}-verify`, { response });
				expect((await verify()).status).toBe(401);
				expect((await verify()).status).toBe(401);
				expect(h.data.passkey).toHaveLength(1);
				expect(h.data.session).toHaveLength(1);
			}
		},
	);

	it.each([null, "unexpected", {}])(
		"rejects malformed client-data shape %j without issuing a session",
		async (client) => {
			const h = setup();
			const key = await h.classicalAccount();
			h.cookies.clear();
			const options = await (await h.call(`${ROOT}/authentication-options`)).json();
			const response = key.authentication(options.challenge);
			response.response.clientDataJSON = Buffer.from(JSON.stringify(client)).toString("base64url");
			expect((await h.call(`${ROOT}/authentication-verify`, { response })).status).toBe(401);
			expect(h.data.session).toHaveLength(1);
		},
	);

	it.each(["origin", "session", "uv", "signature", "replay"] as const)(
		"binds real ML-DSA enrollment and assertions against %s",
		async (violation) => {
			const h = setup();
			const options = await (await h.call(`${ROOT}/signup-options?algorithm=ml-dsa-44`)).json();
			const key = createNativePasskeyFixture();
			expect(
				(await h.call(`${ROOT}/signup-verify`, { response: key.registration(options.challenge) }))
					.status,
			).toBe(200);
			if (violation === "session") {
				const addition = await (
					await h.call(`${ROOT}/registration-options?algorithm=ml-dsa-44`)
				).json();
				h.data.session![0]!.id = crypto.randomUUID();
				expect(
					(
						await h.call(`${ROOT}/registration-verify`, {
							response: createNativePasskeyFixture().registration(addition.challenge),
						})
					).status,
				).toBe(401);
				expect(h.data.passkey).toHaveLength(1);
				return;
			}
			h.cookies.clear();
			const auth = await (await h.call(`${ROOT}/authentication-options`)).json();
			const assertion = key.authentication(auth.challenge, violation === "uv" ? { flags: 1 } : {});
			if (violation === "signature") {
				const sig = Buffer.from(assertion.response.signature, "base64url");
				sig[100] = sig[100]! ^ 1;
				assertion.response.signature = sig.toString("base64url");
			}
			const original = new Map(h.cookies);
			const requestOrigin = violation === "origin" ? OTHER : NATIVE_ORIGIN;
			const results =
				violation === "replay"
					? await Promise.all([
							h.call(`${ROOT}/authentication-verify`, { response: assertion }),
							h.call(`${ROOT}/authentication-verify`, { response: assertion }),
						])
					: [await h.call(`${ROOT}/authentication-verify`, { response: assertion }, requestOrigin)];
			if (violation === "replay")
				expect(results.filter((result) => result.status === 200)).toHaveLength(1);
			else {
				expect(results[0]!.status).toBe(401);
				expect(h.data.session).toHaveLength(1);
			}
			h.cookies.clear();
			for (const [name, value] of original) h.cookies.set(name, value);
			expect((await h.call(`${ROOT}/authentication-verify`, { response: assertion })).status).toBe(
				401,
			);
		},
	);
});
