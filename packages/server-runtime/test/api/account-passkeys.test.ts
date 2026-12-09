import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuthMiddleware } from "better-auth/api";
import { emailOTP } from "better-auth/plugins";
import { describe, expect, it, vi } from "vitest";
import type { VegakeyAuth } from "../../src/api/auth/auth";
import {
	accountPasskeyConfig,
	createAccountPasskeyHandler,
	createAccountPasskeyPlugin,
} from "../../src/api/auth/passkeys";
import { createApiServer } from "../../src/api/server";
import {
	createMemoryAccountPasskeySignupStore,
	createPasskeyFixture,
	registration,
} from "./passkey-fixture";

import { createAccountPasskeySignupPlugin } from "../../src/api/auth/passkey-signup";
import type {
	AccountPasskeyRevocation,
	AccountPasskeyRemovalStore,
} from "../../src/api/auth/passkey-removal";

const API = "https://api.example.test";
const ORIGIN = "https://account.example.test";
const OTHER = "https://playground.example.test";
const RP = "example.test";
const root = "/api/v1/account";

type InterleaveHook = (path: string, origin: string) => Promise<void>;

function setup(
	apiOrigin = API,
	interleave?: InterleaveHook,
	beforeMetadataWrite?: (time: Date) => Promise<void>,
	removal?: { adapter: AccountPasskeyRevocation; beforeDelete?: () => Promise<void> },
) {
	const failures = { session: false, metadata: false };
	const data: Record<string, Record<string, unknown>[]> = {
		user: [],
		session: [],
		account: [],
		verification: [],
		passkey: [],
	};
	const codes = new Map<string, string>();
	const config = accountPasskeyConfig(RP, [ORIGIN, OTHER]);
	const mutate: (
		input: Parameters<AccountPasskeyRemovalStore["remove"]>[0],
		newCounter?: number,
	) => void = ({ target, sessionId, expectedCounter, expiresAt }, newCounter) => {
		const session = data.session!.find((s) => s.id === sessionId && s.userId === target.accountId);
		const index = data.passkey!.findIndex(
			(k) =>
				k.id === target.passkeyId &&
				k.userId === target.accountId &&
				k.credentialID === target.credentialId &&
				k.publicKey === target.publicKey &&
				k.counter === expectedCounter,
		);
		if (
			!session ||
			(session.expiresAt as Date).getTime() <= Date.now() ||
			expiresAt.getTime() <= Date.now() ||
			index < 0
		)
			throw new Error("Changed removal binding");
		if (newCounter === undefined) data.passkey!.splice(index, 1);
		else data.passkey![index]!.counter = newCounter;
	};
	const removalStore: AccountPasskeyRemovalStore = {
		async recordApproval(input) {
			mutate(input, input.newCounter);
		},
		async remove(input) {
			await removal?.beforeDelete?.();
			mutate(input);
		},
	};
	const raw = betterAuth({
		baseURL: apiOrigin,
		secret: "passkey-integration-secret-at-least-32-bytes",
		database: (adapterOptions) => {
			const adapter = memoryAdapter(data)(adapterOptions);
			return {
				...adapter,
				update: async (input) => {
					if (input.model === "passkey" && "lastUsedAt" in input.update) {
						await beforeMetadataWrite?.(input.update.lastUsedAt as Date);
						if (failures.metadata) throw new Error("Injected metadata write failure");
					}
					return adapter.update(input);
				},
			};
		},
		trustedOrigins: [API, ORIGIN, OTHER],
		databaseHooks: {
			session: { create: { before: async () => (failures.session ? false : undefined) } },
		},
		plugins: [
			createAccountPasskeyPlugin(config, removal?.adapter, removalStore),
			createAccountPasskeySignupPlugin(config, createMemoryAccountPasskeySignupStore(data)),
			emailOTP({
				otpLength: 6,
				storeOTP: "hashed",
				sendVerificationOTP: async ({ email, otp }) => {
					codes.set(email, otp);
				},
			}),
			{
				id: "test-authentication-interleaving",
				hooks: {
					before: [
						{
							matcher: (ctx) =>
								ctx.path === "/passkey/generate-authenticate-options" ||
								ctx.path === "/passkey/verify-authentication",
							handler: createAuthMiddleware(async (ctx) => {
								await interleave?.(ctx.path!, ctx.headers?.get("origin") ?? "");
							}),
						},
					],
				},
			},
		],
		telemetry: { enabled: false },
		logger: { disabled: true },
		rateLimit: { enabled: false },
	});
	const originalHandler = raw.handler.bind(raw);
	const handlePasskey = createAccountPasskeyHandler(
		config,
		"/api/auth",
		raw.api.getSession.bind(raw.api),
		originalHandler,
		removal?.adapter,
	);
	const auth = Object.assign(raw, {
		handler: (request: Request) =>
			new URL(request.url).pathname.startsWith("/api/auth/passkey/")
				? handlePasskey(request)
				: originalHandler(request),
		lookupEmailAccount: async () => ({ exists: true, hasPassword: true }),
	}) as unknown as VegakeyAuth;
	const app = createApiServer({ apiOrigin, auth, allowedOrigins: [API, ORIGIN, OTHER] });
	const cookies = new Map<string, string>();
	async function call(path: string, body?: unknown, headers: Record<string, string> = {}) {
		const requestHeaders = new Headers({
			origin: ORIGIN,
			referer: `${ORIGIN}/`,
			cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
			...(body === undefined ? {} : { "content-type": "application/json" }),
			...headers,
		});
		if (headers.origin === "") requestHeaders.delete("origin");
		const response = await app.handle(
			new Request(`${apiOrigin}${path}`, {
				method: body === undefined ? "GET" : "POST",
				headers: requestHeaders,
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
			}),
		);
		for (const cookie of response.headers.getSetCookie()) {
			const value = cookie.split(";", 1)[0]!;
			const index = value.indexOf("=");
			cookies.set(value.slice(0, index), value.slice(index + 1));
		}
		return response;
	}
	async function signIn(email = "person@example.test") {
		expect((await call(`${root}/start`, { email, method: "email-code" })).status).toBe(200);
		const otp = codes.get(email);
		expect(otp).toMatch(/^\d{6}$/);
		expect((await call(`${root}/verify`, { email, otp })).status).toBe(200);
		expect((await call(`${root}/session`)).status).toBe(200);
	}
	async function options(headers: Record<string, string> = {}) {
		const response = await call(`${root}/passkey/registration-options`, undefined, headers);
		expect(response.status).toBe(200);
		return response.json() as Promise<{
			challenge: string;
			user: { id: string; name: string; displayName: string };
			rp: { id: string };
			authenticatorSelection: { userVerification: string; residentKey: string };
		}>;
	}
	return {
		auth,
		rawHandler: originalHandler,
		data,
		codes,
		cookies,
		call,
		signIn,
		options,
		failures,
	};
}

describe("verified email-account passkey enrollment", () => {
	it.each([`${root}/passkey/registration-options`, "/api/auth/passkey/generate-register-options"])(
		"offers phone enrollment through %s without weakening verification",
		async (path) => {
			const h = setup();
			await h.signIn();
			const response = await h.call(`${path}?authenticator=hybrid&context=untrusted`);
			expect(response.status).toBe(200);
			const options = (await response.json()) as {
				challenge: string;
				user: { id: string; name: string; displayName: string };
			};
			expect(options).toMatchObject({
				rp: { id: RP },
				hints: ["hybrid"],
				authenticatorSelection: {
					authenticatorAttachment: "cross-platform",
					residentKey: "required",
					userVerification: "required",
				},
			});
			expect(options.user.name).toMatch(/^Vegakey · person@example\.test · \d{4}-\d{2}-\d{2}$/);
			expect(options.user.displayName).toBe(options.user.name);
			const fixture = createPasskeyFixture();
			expect(
				(
					await h.call(`${root}/passkey/registration-verify`, {
						response: fixture.registration(options.challenge),
					})
				).status,
			).toBe(200);
			expect(h.data.passkey![0]!.userId).toBe(h.data.user![0]!.id);
			const invalid = await h.call(`${path}?authenticator=hybrid`);
			const challenge = ((await invalid.json()) as { challenge: string }).challenge;
			expect(
				(
					await h.call(`${root}/passkey/registration-verify`, {
						response: createPasskeyFixture().registration(challenge, { uv: false }),
					})
				).ok,
			).toBe(false);
		},
	);

	it("signs in by six-digit email code and persists a native passkey on the verified identity", async () => {
		const h = setup();
		await h.signIn();
		const options = await h.options({ origin: "", referer: `${ORIGIN}/account` });
		expect(options.rp.id).toBe(RP);
		expect(options.authenticatorSelection).toMatchObject({
			authenticatorAttachment: "platform",
			userVerification: "required",
			residentKey: "required",
		});
		expect(options).toHaveProperty("hints", ["client-device"]);
		const result = await h.call(`${root}/passkey/registration-verify`, {
			response: registration(options.challenge),
			name: "Laptop",
		});
		expect(result.status).toBe(200);
		await expect(result.json()).resolves.toMatchObject({ verified: true });
		expect(h.data.passkey).toHaveLength(1);
		expect(h.data.passkey?.[0]).toMatchObject({ userId: h.data.user?.[0]?.id, name: "Laptop" });
		const second = await h.options();
		expect(second).toHaveProperty("excludeCredentials.0.id", h.data.passkey?.[0]?.credentialID);
	});

	it("requires verified cookies on both account aliases and mounted plugin routes", async () => {
		const h = setup();
		for (const path of [
			`${root}/passkey/registration-options`,
			"/api/auth/passkey/generate-register-options",
		]) {
			expect((await h.call(path)).status).toBe(401);
		}
		expect((await h.call("/api/auth/passkey/verify-registration", { response: {} })).status).toBe(
			401,
		);
		await h.signIn();
		h.data.user![0]!.emailVerified = false;
		expect((await h.call(`${root}/passkey/registration-options`)).status).toBe(401);
		expect((await h.call("/api/auth/passkey/generate-register-options")).status).toBe(401);
		expect((await h.call("/api/auth/passkey/verify-registration", { response: {} })).status).toBe(
			401,
		);
		expect((await h.call(`${root}/passkey/registration-verify`, { response: {} })).status).toBe(
			401,
		);
		expect((await h.call("/api/auth/passkey/generate-authenticate-options")).status).toBe(200);
	});

	it("enforces UV and ignores client binding context on directly mounted registration routes", async () => {
		const h = setup();
		await h.signIn();
		const response = await h.call("/api/auth/passkey/generate-register-options?context=untrusted");
		expect(response.status).toBe(200);
		const options = (await response.json()) as { challenge: string };
		const verification = await h.call("/api/auth/passkey/verify-registration", {
			response: registration(options.challenge, { uv: false }),
		});
		expect(verification.status).toBe(401);
		expect(h.data.passkey ?? []).toHaveLength(0);
		const validOptions = await h.call(
			"/api/auth/passkey/generate-register-options?context=untrusted",
		);
		const valid = (await validOptions.json()) as { challenge: string };
		expect(
			(
				await h.call("/api/auth/passkey/verify-registration", {
					response: registration(valid.challenge),
				})
			).status,
		).toBe(200);
		expect(h.data.passkey).toHaveLength(1);
	});

	it.each([
		{ uv: false },
		{ origin: "https://attacker.example.test" },
		{ rp: "attacker.example.test" },
	])("rejects verified WebAuthn results with invalid security properties: %j", async (override) => {
		const h = setup();
		await h.signIn();
		const options = await h.options();
		const result = await h.call(`${root}/passkey/registration-verify`, {
			response: registration(options.challenge, override),
		});
		expect(result.ok).toBe(false);
		expect(h.data.passkey ?? []).toHaveLength(0);
		// An invalid attempt still consumes the challenge.
		expect(
			(
				await h.call(`${root}/passkey/registration-verify`, {
					response: registration(options.challenge),
				})
			).ok,
		).toBe(false);
	});

	it("binds enrollment to the exact session even for the same verified user", async () => {
		const h = setup();
		await h.signIn();
		const options = await h.options();
		const originalSession = h.data.session![0]!.id;
		// Complete another genuine OTP sign-in without replacing the challenge cookie.
		expect(
			(
				await h.call("/api/auth/email-otp/send-verification-otp", {
					email: "person@example.test",
					type: "sign-in",
				})
			).status,
		).toBe(200);
		expect(
			(
				await h.call("/api/auth/sign-in/email-otp", {
					email: "person@example.test",
					otp: h.codes.get("person@example.test"),
				})
			).status,
		).toBe(200);
		const current = await h.auth.api.getSession({
			headers: new Headers({ cookie: [...h.cookies].map(([k, v]) => `${k}=${v}`).join("; ") }),
		});
		expect(current?.user.emailVerified).toBe(true);
		expect(current?.session.id).not.toBe(originalSession);
		expect(h.data.session).toHaveLength(2);
		expect(
			(
				await h.call(`${root}/passkey/registration-verify`, {
					response: registration(options.challenge),
				})
			).status,
		).toBe(401);
		expect(h.data.passkey ?? []).toHaveLength(0);
	});

	it("rejects a changed authenticated account even with the original challenge cookie", async () => {
		const h = setup();
		await h.signIn();
		const options = await h.options();
		h.data.user!.push({ ...h.data.user![0], id: "other-user", email: "other@example.test" });
		h.data.session![0]!.userId = "other-user";
		expect(
			(
				await h.call(`${root}/passkey/registration-verify`, {
					response: registration(options.challenge),
				})
			).status,
		).toBe(401);
		expect(h.data.passkey ?? []).toHaveLength(0);
	});

	it("binds enrollment to the original browser origin and rejects session loss", async () => {
		const h = setup();
		await h.signIn();
		const options = await h.options();
		expect(
			(
				await h.call(
					`${root}/passkey/registration-verify`,
					{ response: registration(options.challenge, { origin: OTHER }) },
					{ origin: OTHER },
				)
			).status,
		).toBe(401);
		const next = await h.options();
		expect(
			(
				await h.call(
					`${root}/passkey/registration-verify`,
					{ response: registration(next.challenge) },
					{ cookie: "" },
				)
			).status,
		).toBe(401);
		expect(h.data.passkey ?? []).toHaveLength(0);
	});

	it("consumes a challenge once under concurrent verification and rejects expiry", async () => {
		const h = setup();
		await h.signIn();
		const options = await h.options();
		const body = { response: registration(options.challenge) };
		const attempts = await Promise.all([
			h.call(`${root}/passkey/registration-verify`, body),
			h.call(`${root}/passkey/registration-verify`, body),
		]);
		expect(attempts.filter((r) => r.ok)).toHaveLength(1);
		expect(h.data.passkey).toHaveLength(1);
		const expired = await h.options();
		for (const value of h.data.verification ?? []) value.expiresAt = new Date(0);
		expect(
			(
				await h.call(`${root}/passkey/registration-verify`, {
					response: registration(expired.challenge),
				})
			).ok,
		).toBe(false);
		expect(h.data.passkey).toHaveLength(1);
	});

	it("rejects origins outside the configured RP boundary", () => {
		expect(() => accountPasskeyConfig("other.test", [ORIGIN])).toThrow();
		expect(() => accountPasskeyConfig("example.test/path", [ORIGIN])).toThrow();
		expect(() => accountPasskeyConfig(RP, ["https://account.example.test/path"])).toThrow();
	});
});

async function enrolled(
	interleave?: InterleaveHook,
	beforeMetadataWrite?: (time: Date) => Promise<void>,
	removal?: { adapter: AccountPasskeyRevocation; beforeDelete?: () => Promise<void> },
) {
	const h = setup(API, interleave, beforeMetadataWrite, removal);
	await h.signIn();
	const key = createPasskeyFixture();
	const options = await h.options();
	expect(
		(
			await h.call(`${root}/passkey/registration-verify`, {
				response: key.registration(options.challenge),
				name: "Laptop",
			})
		).status,
	).toBe(200);
	return { ...h, key };
}

async function authenticationOptions(h: ReturnType<typeof setup>, direct = false) {
	const response = await h.call(
		direct
			? "/api/auth/passkey/generate-authenticate-options?context=attacker"
			: `${root}/passkey/authentication-options`,
		undefined,
		{ origin: "", referer: `${ORIGIN}/passkeys` },
	);
	expect(response.status).toBe(200);
	expect(response.headers.get("cache-control")).toBe("no-store");
	const options = (await response.json()) as {
		challenge: string;
		rpId: string;
		userVerification: string;
	};
	expect(options.rpId).toBe(RP);
	expect(options.userVerification).toBe("required");
	expect(options).not.toHaveProperty("hints");
	expect((options as { allowCredentials?: unknown[] }).allowCredentials ?? []).toEqual([]);
	return options;
}

function gate() {
	let resolve!: () => void;
	const promise = new Promise<void>((release) => {
		resolve = release;
	});
	return { promise, resolve };
}

async function interleaved<T>(
	start: (index: number) => Promise<T>,
	gates: { entered: ReturnType<typeof gate>; release: ReturnType<typeof gate> }[],
) {
	const first = start(0);
	await gates[0]!.entered.promise;
	const second = start(1);
	await gates[1]!.entered.promise;
	gates[1]!.release.resolve();
	const secondResponse = await second;
	gates[0]!.release.resolve();
	return [await first, secondResponse];
}

describe("cookie-backed email-account passkey sign-in and management", () => {
	it.each([false, true])(
		"offers all discoverable credentials without a mechanism preference on direct route %s",
		async (direct) => {
			const h = await enrolled();
			// An existing cookie must not narrow returning sign-in to that account's keys.
			const options = await authenticationOptions(h, direct);
			const stored = h.data
				.verification!.map((value) => JSON.parse(value.value as string))
				.find((value) => value.expectedChallenge === options.challenge);
			expect(stored).toMatchObject({
				expectedChallenge: options.challenge,
				accountPasskeyOrigin: ORIGIN,
			});
			expect(options.challenge).toEqual(expect.any(String));
			expect(options.challenge.length).toBeGreaterThan(0);
		},
	);

	it("rejects missing and null Origin on every POST alias even when API and account origins coincide", async () => {
		const h = setup(ORIGIN);
		await h.signIn();
		for (const path of ["registration-verify", "authentication-verify", "remove"]) {
			for (const origin of ["", "null"]) {
				const result = await h.call(
					`${root}/passkey/${path}`,
					{ response: {}, id: "key" },
					{ origin },
				);
				expect(result.status).toBe(403);
			}
		}
		expect(h.data.passkey).toHaveLength(0);
		expect(h.data.session).toHaveLength(1);
	});

	it("scopes simultaneous origin bindings to each browser's challenge without shared context mutation", async () => {
		const optionsGates = [0, 1].map(() => ({ entered: gate(), release: gate() }));
		const verifyGates = [0, 1].map(() => ({ entered: gate(), release: gate() }));
		const origins = [ORIGIN, OTHER];
		const h = await enrolled(async (path, origin) => {
			const gates = path.endsWith("generate-authenticate-options") ? optionsGates : verifyGates;
			const current = gates[origins.indexOf(origin)]!;
			// This hook follows the account policy hook and pauses before the
			// endpoint uses its adapter. A shared adapter mutation from the
			// second origin would therefore affect the paused first request.
			current.entered.resolve();
			await current.release.promise;
		});
		const secondKey = createPasskeyFixture();
		const registrationOptions = await h.options();
		expect(
			(
				await h.call(`${root}/passkey/registration-verify`, {
					response: secondKey.registration(registrationOptions.challenge),
					name: "Second",
				})
			).status,
		).toBe(200);
		await h.call(`${root}/sign-out`, {});
		const responses = await interleaved(
			(index) =>
				h.call(`${root}/passkey/authentication-options`, undefined, {
					origin: origins[index]!,
					cookie: "",
				}),
			optionsGates,
		);
		const requests = await Promise.all(
			responses.map(async (response, index) => {
				expect(response.status).toBe(200);
				const options = (await response.json()) as { challenge: string };
				const origin = origins[index]!;
				const cookie = response.headers
					.getSetCookie()
					.map((value) => value.split(";", 1)[0])
					.join("; ");
				const key = index === 0 ? h.key : secondKey;
				return { options, origin, cookie, key };
			}),
		);
		for (const request of requests) {
			const stored = h.data
				.verification!.map((value) => JSON.parse(value.value as string))
				.find((value) => value.expectedChallenge === request.options.challenge);
			expect(stored.accountPasskeyOrigin).toBe(request.origin);
		}
		const verified = await interleaved((index) => {
			const { options, origin, cookie, key } = requests[index]!;
			return h.call(
				`${root}/passkey/authentication-verify`,
				{
					response: key.authentication(options.challenge, { origin }),
				},
				{ origin, cookie },
			);
		}, verifyGates);
		expect(verified.map((response) => response.status)).toEqual([200, 200]);
		expect(h.data.session).toHaveLength(2);
		expect(h.data.passkey!.map((key) => key.lastUsedAt)).toEqual([
			expect.any(Date),
			expect.any(Date),
		]);
	});
	it("signs in from a signed-out browser with a signed assertion and normal session cookie", async () => {
		const h = await enrolled();
		const signedOut = await h.call(`${root}/sign-out`, {});
		expect(signedOut.status).toBe(200);
		await expect(signedOut.json()).resolves.toEqual({ status: true });
		expect(signedOut.headers.get("content-length")).toBeNull();
		expect(
			signedOut.headers
				.getSetCookie()
				.some((cookie) => cookie.includes("session_token=") && cookie.includes("Max-Age=0")),
		).toBe(true);
		expect(h.data.session).toHaveLength(0);
		const options = await authenticationOptions(h);
		const response = await h.call(`${root}/passkey/authentication-verify`, {
			response: h.key.authentication(options.challenge),
		});
		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toMatchObject({ verified: true });
		expect(
			response.headers
				.getSetCookie()
				.some((cookie) => cookie.includes("session_token=") && cookie.includes("HttpOnly")),
		).toBe(true);
		expect(h.data.session).toHaveLength(1);
		await expect((await h.call(`${root}/session`)).json()).resolves.toMatchObject({
			user: { email: "person@example.test" },
		});
		expect(h.data.passkey![0]!.counter).toBe(1);
	});

	it.each([
		{ uv: false },
		{ origin: OTHER },
		{ origin: "https://attacker.example.test" },
		{ rp: "attacker.example.test" },
	])("denies signed assertion policy violations before issuing sessions: %j", async (override) => {
		for (const direct of [false, true]) {
			const h = await enrolled();
			await h.call(`${root}/sign-out`, {});
			const options = await authenticationOptions(h, direct);
			const path = direct
				? "/api/auth/passkey/verify-authentication"
				: `${root}/passkey/authentication-verify`;
			const result = await h.call(path, {
				response: h.key.authentication(options.challenge, override),
			});
			expect(result.ok).toBe(false);
			expect(
				result.headers.getSetCookie().some((cookie) => cookie.includes("session_token=")),
			).toBe(false);
			expect(h.data.session).toHaveLength(0);
			expect(h.data.passkey![0]!.counter).toBe(0);
			expect(h.data.passkey![0]!.lastUsedAt ?? null).toBeNull();
			// A policy failure consumes the challenge even if the next assertion is valid.
			expect((await h.call(path, { response: h.key.authentication(options.challenge) })).ok).toBe(
				false,
			);
			expect(h.data.session).toHaveLength(0);
		}
	});

	it("binds authentication to its initiating exact origin even across configured RP siblings", async () => {
		const h = await enrolled();
		await h.call(`${root}/sign-out`, {});
		const response = await h.call(`${root}/passkey/authentication-options`, undefined, {
			origin: OTHER,
		});
		expect(response.status).toBe(200);
		const options = (await response.json()) as { challenge: string };
		expect(
			(
				await h.call(`${root}/passkey/authentication-verify`, {
					response: h.key.authentication(options.challenge),
				})
			).status,
		).toBe(401);
		expect(h.data.session).toHaveLength(0);
		expect(
			(
				await h.call(
					`${root}/passkey/authentication-verify`,
					{
						response: h.key.authentication(options.challenge, { origin: OTHER }),
					},
					{ origin: OTHER },
				)
			).ok,
		).toBe(false);
	});

	it("allows a fresh sign-in on a configured RP sibling through directly mounted routes", async () => {
		const h = await enrolled();
		await h.call(`${root}/sign-out`, {});
		const response = await h.call("/api/auth/passkey/generate-authenticate-options", undefined, {
			origin: OTHER,
		});
		const options = (await response.json()) as { challenge: string };
		const verified = await h.call(
			"/api/auth/passkey/verify-authentication",
			{
				response: h.key.authentication(options.challenge, { origin: OTHER }),
			},
			{ origin: OTHER },
		);
		expect(verified.status).toBe(200);
		expect(h.data.session).toHaveLength(1);
	});

	it("verifies the actual signature and counter and consumes invalid attempts", async () => {
		const h = await enrolled();
		await h.call(`${root}/sign-out`, {});
		const options = await authenticationOptions(h);
		const assertion = h.key.authentication(options.challenge);
		const signature = Buffer.from(assertion.response.signature, "base64url");
		signature[signature.length - 1] = signature[signature.length - 1]! ^ 1;
		assertion.response.signature = signature.toString("base64url");
		expect(
			(await h.call(`${root}/passkey/authentication-verify`, { response: assertion })).ok,
		).toBe(false);
		expect(
			(
				await h.call(`${root}/passkey/authentication-verify`, {
					response: h.key.authentication(options.challenge),
				})
			).ok,
		).toBe(false);
		expect(h.data.session).toHaveLength(0);
		const valid = await authenticationOptions(h);
		expect(h.data.passkey![0]!.lastUsedAt ?? null).toBeNull();
		expect(
			(
				await h.call(`${root}/passkey/authentication-verify`, {
					response: h.key.authentication(valid.challenge),
				})
			).ok,
		).toBe(true);
		await h.call(`${root}/sign-out`, {});
		const lastUsedAt = h.data.passkey![0]!.lastUsedAt;
		const rollback = await authenticationOptions(h);
		expect(
			(
				await h.call(`${root}/passkey/authentication-verify`, {
					response: h.key.authentication(rollback.challenge),
				})
			).ok,
		).toBe(false);
		expect(h.data.session).toHaveLength(0);
		expect(h.data.passkey![0]!.lastUsedAt).toEqual(lastUsedAt);
		const next = await authenticationOptions(h);
		expect(
			(
				await h.call(`${root}/passkey/authentication-verify`, {
					response: h.key.authentication(next.challenge, { counter: 2 }),
				})
			).ok,
		).toBe(true);
	});

	it("rejects an unverified credential owner before any session is created", async () => {
		const h = await enrolled();
		await h.call(`${root}/sign-out`, {});
		h.data.user![0]!.emailVerified = false;
		const options = await authenticationOptions(h);
		expect(
			(
				await h.call(`${root}/passkey/authentication-verify`, {
					response: h.key.authentication(options.challenge),
				})
			).status,
		).toBe(401);
		expect(h.data.session).toHaveLength(0);
		expect(h.data.passkey![0]!.counter).toBe(0);
		expect(h.data.passkey![0]!.lastUsedAt ?? null).toBeNull();
	});

	it("requires the signed browser challenge cookie and rejects expiry and challenge replacement", async () => {
		const h = await enrolled();
		await h.call(`${root}/sign-out`, {});
		const first = await authenticationOptions(h);
		const body = { response: h.key.authentication(first.challenge) };
		expect((await h.call(`${root}/passkey/authentication-verify`, body, { cookie: "" })).ok).toBe(
			false,
		);
		expect(
			(
				await h.call(`${root}/passkey/authentication-verify`, body, {
					cookie: "better-auth-passkey=forged",
				})
			).ok,
		).toBe(false);
		const second = await authenticationOptions(h);
		// The first assertion cannot answer a replacement challenge in this browser.
		expect((await h.call(`${root}/passkey/authentication-verify`, body)).ok).toBe(false);
		expect(
			(
				await h.call(`${root}/passkey/authentication-verify`, {
					response: h.key.authentication(second.challenge),
				})
			).ok,
		).toBe(false);
		const expired = await authenticationOptions(h);
		for (const value of h.data.verification!) value.expiresAt = new Date(0);
		expect(
			(
				await h.call(`${root}/passkey/authentication-verify`, {
					response: h.key.authentication(expired.challenge),
				})
			).ok,
		).toBe(false);
		expect(h.data.session).toHaveLength(0);
	});

	it("consumes authentication only once under concurrent verification and rejects replay", async () => {
		const h = await enrolled();
		await h.call(`${root}/sign-out`, {});
		const options = await authenticationOptions(h);
		const body = { response: h.key.authentication(options.challenge) };
		const responses = await Promise.all([
			h.call(`${root}/passkey/authentication-verify`, body),
			h.call(`${root}/passkey/authentication-verify`, body),
		]);
		expect(responses.filter((r) => r.ok)).toHaveLength(1);
		expect(h.data.session).toHaveLength(1);
		expect((await h.call(`${root}/passkey/authentication-verify`, body)).ok).toBe(false);
		expect(h.data.session).toHaveLength(1);
	});

	it("lists only public management metadata and disables removal without an on-chain adapter", async () => {
		const h = await enrolled();
		const owned = h.data.passkey![0]!;
		h.data.passkey!.push({
			...owned,
			id: "foreign-key",
			credentialID: "foreign-credential",
			userId: "other-user",
		});
		for (const path of [`${root}/passkeys`, "/api/auth/passkey/list-user-passkeys"]) {
			const listed = await h.call(path);
			expect(listed.status).toBe(200);
			await expect(listed.json()).resolves.toEqual([
				{
					id: owned.id,
					credentialId: owned.credentialID,
					algorithm: "es256",
					removable: false,
					name: "Laptop",
					createdAt: (owned.createdAt as Date).getTime(),
					lastUsedAt: null,
					aaguid: "00000000-0000-0000-0000-000000000000",
					authenticatorName: null,
					deviceType: "singleDevice",
					backedUp: false,
					transports: ["internal"],
				},
			]);
		}
		for (const path of [`${root}/passkey/remove`, "/api/auth/passkey/delete-passkey"]) {
			expect((await h.call(path, { id: "foreign-key" })).status).toBe(503);
			expect((await h.call(path, { id: owned.id }, { origin: "" })).ok).toBe(false);
			expect((await h.call(path, { id: owned.id }, { origin: "null" })).ok).toBe(false);
			expect((await h.call(path, { id: owned.id }, { origin: API })).ok).toBe(false);
			expect((await h.call(path, { id: owned.id }, { cookie: "" })).ok).toBe(false);
		}
		expect(h.data.passkey).toHaveLength(2);
		const removed = await h.call(`${root}/passkey/remove`, { id: owned.id });
		expect(removed.status).toBe(503);
		await expect(removed.json()).resolves.toMatchObject({ code: "passkey_removal_unavailable" });
		expect(h.data.passkey).toHaveLength(2);
		await h.call(`${root}/sign-out`, {});
		expect((await h.call(`${root}/passkeys`)).status).toBe(401);
	});

	it("enforces the origin and verified-cookie boundary on direct and aliased management routes", async () => {
		const h = await enrolled();
		for (const path of [
			`${root}/passkey/authentication-options`,
			"/api/auth/passkey/generate-authenticate-options",
			`${root}/passkeys`,
			"/api/auth/passkey/list-user-passkeys",
		]) {
			expect(
				(await h.call(path, undefined, { origin: "https://attacker.example.test" })).status,
			).toBe(403);
		}
		h.data.user![0]!.emailVerified = false;
		for (const path of [`${root}/passkeys`, "/api/auth/passkey/list-user-passkeys"]) {
			expect((await h.call(path)).status).toBe(401);
		}
		for (const path of [`${root}/passkey/remove`, "/api/auth/passkey/delete-passkey"]) {
			expect((await h.call(path, { id: h.data.passkey![0]!.id })).status).toBe(503);
		}
		expect(
			(
				await h.call("/api/auth/passkey/update-passkey", {
					id: h.data.passkey![0]!.id,
					name: "Changed",
				})
			).status,
		).toBe(404);
	});
});

describe("account passkey use metadata", () => {
	it.each([
		["ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4", "Google Password Manager"],
		[" BADA5566-A7AA-401F-BD96-45619A55120D ", "1Password"],
		["00000000-0000-0000-0000-000000000000", null],
		["unknown-provider", null],
		["", null],
		[" \t ", null],
	])("resolves provider metadata while retaining AAGUID %s", async (aaguid, authenticatorName) => {
		const h = await enrolled();
		h.data.passkey![0]!.aaguid = aaguid;
		for (const path of [`${root}/passkeys`, "/api/auth/passkey/list-user-passkeys"]) {
			await expect((await h.call(path)).json()).resolves.toMatchObject([
				{ aaguid: aaguid?.trim() ? aaguid : null, authenticatorName },
			]);
		}
	});

	it.each([null, new Date(1)])(
		"keeps the newest time when an older request writes last (initial=%s)",
		async (initial) => {
			const entered = gate();
			const release = gate();
			let delayed = false;
			const h = await enrolled(undefined, async () => {
				if (delayed) return;
				delayed = true;
				entered.resolve();
				await release.promise;
			});
			h.data.passkey![0]!.lastUsedAt = initial;
			const oldOptions = await authenticationOptions(h);
			vi.useFakeTimers({ toFake: ["Date"] });
			const oldTime = Date.now();
			vi.setSystemTime(oldTime);
			const first = h.call(`${root}/passkey/authentication-verify`, {
				response: h.key.authentication(oldOptions.challenge),
			});
			try {
				await entered.promise;
				vi.setSystemTime(oldTime + 1_000);
				const newerOptions = await authenticationOptions(h, true);
				const second = await h.call("/api/auth/passkey/verify-authentication", {
					response: h.key.authentication(newerOptions.challenge, { counter: 2 }),
				});
				expect(second.ok).toBe(true);
				release.resolve();
				expect((await first).ok).toBe(true);
				expect(h.data.passkey![0]!.lastUsedAt).toEqual(new Date(oldTime + 1_000));
				expect(h.data.passkey![0]!.counter).toBe(2);
			} finally {
				release.resolve();
				await first;
				vi.useRealTimers();
			}
		},
	);

	it.each([false, true])(
		"keeps a successful response and cookie when metadata persistence fails (direct=%s)",
		async (direct) => {
			const h = await enrolled();
			await h.call(`${root}/sign-out`, {});
			const options = await authenticationOptions(h, direct);
			h.failures.metadata = true;
			const response = await h.call(
				direct
					? "/api/auth/passkey/verify-authentication"
					: `${root}/passkey/authentication-verify`,
				{
					response: h.key.authentication(options.challenge),
				},
			);
			expect(response.ok).toBe(true);
			expect(
				response.headers.getSetCookie().some((cookie) => cookie.includes("session_token=")),
			).toBe(true);
			expect(h.data.passkey![0]!.counter).toBe(1);
			expect(h.data.passkey![0]!.lastUsedAt ?? null).toBeNull();
			await expect((await h.call(`${root}/session`)).json()).resolves.toMatchObject({
				user: { id: h.data.passkey![0]!.userId },
			});
		},
	);

	it.each([false, true])(
		"records only the verified credential after successful sign-in (direct=%s)",
		async (direct) => {
			const h = await enrolled();
			const usedId = h.data.passkey![0]!.id;
			const secondOptions = await h.options();
			expect(
				(
					await h.call(`${root}/passkey/registration-verify`, {
						response: createPasskeyFixture().registration(secondOptions.challenge),
					})
				).ok,
			).toBe(true);
			const unused = h.data.passkey![1]!;
			// Preserve an existing record on another credential and account.
			unused.lastUsedAt = new Date(1234);
			h.data.passkey!.push({
				...unused,
				id: "foreign",
				credentialID: "foreign",
				userId: "foreign",
			});
			await h.signIn("different@example.test");
			expect(h.data.passkey![0]!.lastUsedAt ?? null).toBeNull();
			const options = await authenticationOptions(h, direct);
			const started = Date.now();
			const response = await h.call(
				direct
					? "/api/auth/passkey/verify-authentication"
					: `${root}/passkey/authentication-verify`,
				{
					response: h.key.authentication(options.challenge),
					// Client metadata cannot set the recorded time or credential.
					lastUsedAt: 1,
					id: unused.id,
				},
			);
			expect(response.ok).toBe(true);
			const used = h.data.passkey!.find((key) => key.id === usedId)!;
			expect((used.lastUsedAt as Date).getTime()).toBeGreaterThanOrEqual(started);
			expect((used.lastUsedAt as Date).getTime()).toBeLessThanOrEqual(Date.now());
			expect(used.counter).toBe(1);
			expect(
				h.data.passkey!.filter((key) => key.id !== usedId).map((key) => key.lastUsedAt),
			).toEqual([new Date(1234), new Date(1234)]);
			for (const path of [`${root}/passkeys`, "/api/auth/passkey/list-user-passkeys"]) {
				const listed = (await (await h.call(path)).json()) as {
					id: string;
					lastUsedAt: number | null;
				}[];
				expect(listed.find((key) => key.id === usedId)?.lastUsedAt).toBe(
					(used.lastUsedAt as Date).getTime(),
				);
				expect(listed.map((key) => key.id)).not.toContain("foreign");
			}
			const retry = await authenticationOptions(h, direct);
			used.lastUsedAt = new Date(1);
			expect(
				(
					await h.call(
						direct
							? "/api/auth/passkey/verify-authentication"
							: `${root}/passkey/authentication-verify`,
						{
							response: h.key.authentication(retry.challenge, { counter: 2 }),
						},
					)
				).ok,
			).toBe(true);
			expect(
				(h.data.passkey!.find((key) => key.id === usedId)!.lastUsedAt as Date).getTime(),
			).toBeGreaterThan(1);
		},
	);

	it.each([false, true])(
		"does not record verified assertions when session creation fails (direct=%s)",
		async (direct) => {
			const h = await enrolled();
			await h.call(`${root}/sign-out`, {});
			const options = await authenticationOptions(h, direct);
			h.failures.session = true;
			expect(
				(
					await h.call(
						direct
							? "/api/auth/passkey/verify-authentication"
							: `${root}/passkey/authentication-verify`,
						{
							response: h.key.authentication(options.challenge),
						},
					)
				).ok,
			).toBe(false);
			// Keep the pinned plugin's counter update even when session creation fails.
			expect(h.data.passkey![0]!.counter).toBe(1);
			expect(h.data.passkey![0]!.lastUsedAt ?? null).toBeNull();
			expect(h.data.session).toHaveLength(0);
		},
	);

	it("preserves unknown provider and transport strings and returns honest legacy unknowns", async () => {
		const h = await enrolled();
		const owned = h.data.passkey![0]!;
		owned.aaguid = "unknown-provider-aaguid";
		owned.transports = "internal,future-transport";
		owned.deviceType = "multiDevice";
		owned.backedUp = true;
		for (const path of [`${root}/passkeys`, "/api/auth/passkey/list-user-passkeys"]) {
			await expect((await h.call(path)).json()).resolves.toEqual([
				{
					id: owned.id,
					credentialId: owned.credentialID,
					algorithm: "es256",
					removable: false,
					name: "Laptop",
					createdAt: (owned.createdAt as Date).getTime(),
					lastUsedAt: null,
					aaguid: "unknown-provider-aaguid",
					authenticatorName: null,
					deviceType: "multiDevice",
					backedUp: true,
					transports: ["internal", "future-transport"],
				},
			]);
		}
		delete owned.aaguid;
		delete owned.transports;
		delete owned.deviceType;
		delete owned.backedUp;
		await expect((await h.call(`${root}/passkeys`)).json()).resolves.toEqual([
			{
				id: owned.id,
				credentialId: owned.credentialID,
				algorithm: "es256",
				removable: false,
				name: "Laptop",
				createdAt: (owned.createdAt as Date).getTime(),
				lastUsedAt: null,
				aaguid: null,
				authenticatorName: null,
				deviceType: null,
				backedUp: null,
				transports: [],
			},
		]);
	});
});

function removalAdapter() {
	const getBinding = vi.fn<AccountPasskeyRevocation["getBinding"]>(async (target) => ({
		...target,
		action: "revoke-account-passkey",
		programId: "test-program",
		genesisHash: "test-genesis",
		walletAddress: "test-wallet",
		credentialRecord: `record:${target.credentialId}`,
		operationId: `revocation:${target.accountId}:${target.passkeyId}:${target.credentialId}`,
		enrollmentVersion: "test-enrollment-v1",
	}));
	const prepare = vi.fn<AccountPasskeyRevocation["prepare"]>(async (binding) => ({
		binding,
		intent: `revoke:${binding.credentialRecord}:${binding.operationId}`,
	}));
	const revokeAndConfirm = vi.fn<AccountPasskeyRevocation["revokeAndConfirm"]>(
		async ({ binding, intent }) => ({
			binding,
			intent,
			status: "confirmed",
			commitment: "finalized",
			transactionId: "test-finalized-transaction",
		}),
	);
	return { getBinding, prepare, revokeAndConfirm };
}

async function removalOptions(
	h: Awaited<ReturnType<typeof enrolled>>,
	path = `${root}/passkey/removal-options`,
) {
	const response = await h.call(path, {
		id: h.data.passkey![0]!.id,
		expectedAccountId: h.data.user![0]!.id,
	});
	expect(response.status).toBe(200);
	expect(response.headers.get("cache-control")).toBe("no-store");
	expect(response.headers.getSetCookie().join(";")).toMatch(/HttpOnly/i);
	const options = (await response.json()) as { challenge: string };
	expect(options).toMatchObject({
		rpId: RP,
		userVerification: "required",
		allowCredentials: [{ id: h.data.passkey![0]!.credentialID }],
	});
	return options;
}

describe("fresh passkey removal and trusted revocation boundary", () => {
	it("issues no challenge or mutation without an adapter or exact binding", async () => {
		const h = await enrolled();
		for (const path of [`${root}/passkey/removal-options`, "/api/auth/passkey/removal-options"]) {
			const response = await h.call(path, { id: h.data.passkey![0]!.id });
			expect(response.status).toBe(503);
			await expect(response.json()).resolves.toMatchObject({ code: "passkey_removal_unavailable" });
		}
		expect(
			h.data.verification!.filter((v) => String(v.identifier).startsWith("passkey-removal:")),
		).toHaveLength(0);
		const adapter = removalAdapter();
		adapter.getBinding.mockResolvedValue(null);
		const configured = await enrolled(undefined, undefined, { adapter });
		expect(
			(
				await configured.call(`${root}/passkey/removal-options`, {
					id: configured.data.passkey![0]!.id,
				})
			).status,
		).toBe(503);
		expect(adapter.prepare).not.toHaveBeenCalled();
		expect(
			configured.data.verification!.filter((v) =>
				String(v.identifier).startsWith("passkey-removal:"),
			),
		).toHaveLength(0);
		await expect((await configured.call(`${root}/passkeys`)).json()).resolves.toMatchObject([
			{ removable: false },
		]);
	});

	it.each([`${root}/passkey/remove`, "/api/auth/passkey/delete-passkey"])(
		"requires actual target signatures and finalized confirmation on %s",
		async (path) => {
			const adapter = removalAdapter();
			const h = await enrolled(undefined, undefined, { adapter });
			await expect((await h.call(`${root}/passkeys`)).json()).resolves.toMatchObject([
				{ removable: true },
			]);
			const options = await removalOptions(
				h,
				path.startsWith("/api/auth") ? "/api/auth/passkey/removal-options" : undefined,
			);
			const id = h.data.passkey![0]!.id;
			const body = {
				id,
				expectedAccountId: h.data.user![0]!.id,
				response: h.key.authentication(options.challenge),
			};
			const result = await h.call(path, body);
			expect(result.status).toBe(200);
			await expect(result.json()).resolves.toMatchObject({
				status: true,
				revocation: {
					confirmed: true,
					commitment: "finalized",
					transactionId: "test-finalized-transaction",
				},
			});
			expect(adapter.revokeAndConfirm).toHaveBeenCalledTimes(1);
			expect(adapter.revokeAndConfirm.mock.calls[0]![0]).toMatchObject({
				approval: {
					response: body.response,
					challenge: options.challenge,
					origin: ORIGIN,
					rpID: RP,
					authenticationInfo: { userVerified: true },
				},
			});
			expect(h.data.passkey).toHaveLength(0);
			expect((await h.call(path, body)).ok).toBe(false);
			expect(adapter.revokeAndConfirm).toHaveBeenCalledTimes(1);
		},
	);

	it("replaces the raw Better Auth handler and exposed API cookie-only deletion", async () => {
		const adapter = removalAdapter();
		const h = await enrolled(undefined, undefined, { adapter });
		await removalOptions(h);
		const headers = new Headers({
			origin: ORIGIN,
			cookie: [...h.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
			"content-type": "application/json",
		});
		const result = await h.rawHandler(
			new Request(`${API}/api/auth/passkey/delete-passkey`, {
				method: "POST",
				headers,
				body: JSON.stringify({ id: h.data.passkey![0]!.id }),
			}),
		);
		expect(result.ok).toBe(false);
		await removalOptions(h);
		const api = h.auth.api as unknown as { deletePasskey(input: unknown): Promise<unknown> };
		await expect(
			api.deletePasskey({
				headers: new Headers({
					origin: ORIGIN,
					cookie: [...h.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
				}),
				body: { id: h.data.passkey![0]!.id },
			}),
		).rejects.toThrow();
		expect(adapter.revokeAndConfirm).not.toHaveBeenCalled();
		expect(h.data.passkey).toHaveLength(1);
		expect(
			h.data.verification!.filter((v) => String(v.identifier).startsWith("passkey-removal:")),
		).toHaveLength(0);
	});

	it.each([
		"uv",
		"origin",
		"rp",
		"challenge",
		"signature",
		"signer",
		"missing-response",
		"target",
		"expected-account",
		"owner",
		"public-key",
		"session",
		"account",
		"expired",
		"origin-header",
		"unknown-origin",
		"missing-cookie",
		"forged-cookie",
	])("consumes or rejects invalid removal %s without chain or deletion", async (mode) => {
		const adapter = removalAdapter();
		const h = await enrolled(undefined, undefined, { adapter });
		const options = await removalOptions(h);
		const owned = h.data.passkey![0]!;
		const original = { ...owned };
		let response = h.key.authentication(mode === "challenge" ? "wrong" : options.challenge, {
			uv: mode !== "uv",
			origin: mode === "origin" ? OTHER : ORIGIN,
			rp: mode === "rp" ? "attacker.test" : RP,
		});
		if (mode === "signature")
			response.response.signature = response.response.signature.slice(0, -4) + "AAAA";
		if (mode === "signer") response = createPasskeyFixture().authentication(options.challenge);
		if (mode === "owner") owned.userId = "other-account";
		if (mode === "public-key") owned.publicKey = "changed";
		if (mode === "session") h.data.session![0]!.id = "changed-session";
		if (mode === "account") {
			h.data.session![0]!.userId = "other-account";
			h.data.user!.push({ ...h.data.user![0], id: "other-account" });
		}
		if (mode === "expired")
			h.data.verification!.find((v) =>
				String(v.identifier).startsWith("passkey-removal:"),
			)!.expiresAt = new Date(0);
		const body = {
			id: mode === "target" ? "other-key" : owned.id,
			expectedAccountId: mode === "expected-account" ? "other-account" : h.data.user![0]!.id,
			...(mode === "missing-response" ? {} : { response }),
		};
		const headers =
			mode === "origin-header"
				? { origin: OTHER }
				: mode === "unknown-origin"
					? { origin: "https://attacker.test" }
					: mode === "missing-cookie"
						? { cookie: "" }
						: mode === "forged-cookie"
							? { cookie: "better-auth.passkey_removal=forged" }
							: {};
		expect((await h.call(`${root}/passkey/remove`, body, headers)).ok).toBe(false);
		expect(adapter.revokeAndConfirm).not.toHaveBeenCalled();
		expect(h.data.passkey).toHaveLength(1);
		Object.assign(owned, original);
		if (!["missing-cookie", "forged-cookie"].includes(mode)) {
			expect(
				h.data.verification!.filter((v) => String(v.identifier).startsWith("passkey-removal:")),
			).toHaveLength(0);
			expect(
				(
					await h.call(`${root}/passkey/remove`, {
						id: owned.id,
						response: h.key.authentication(options.challenge),
					})
				).ok,
			).toBe(false);
		}
	});

	it("rejects a different account before issuing a challenge", async () => {
		const adapter = removalAdapter();
		const h = await enrolled(undefined, undefined, { adapter });
		expect(
			(
				await h.call(`${root}/passkey/removal-options`, {
					id: h.data.passkey![0]!.id,
					expectedAccountId: "other",
				})
			).status,
		).toBe(401);
		expect(adapter.getBinding).not.toHaveBeenCalled();
		expect(
			h.data.verification!.filter((v) => String(v.identifier).startsWith("passkey-removal:")),
		).toHaveLength(0);
	});

	it.each([
		"chain-error",
		"programId",
		"genesisHash",
		"walletAddress",
		"credentialRecord",
		"enrollmentVersion",
		"operationId",
		"credentialId",
		"publicKey",
		"intent",
		"commitment",
		"status",
	])("retains credential after unaccepted revocation %s", async (mode) => {
		const adapter = removalAdapter();
		adapter.revokeAndConfirm.mockImplementation(async ({ binding, intent }) => {
			if (mode === "chain-error") throw new Error("Chain unavailable");
			return {
				binding: { ...binding, ...(mode in binding ? { [mode]: "mismatch" } : {}) },
				intent: mode === "intent" ? "mismatch" : intent,
				transactionId: "test-transaction",
				status: mode === "status" ? "submitted" : "confirmed",
				commitment: mode === "commitment" ? "confirmed" : "finalized",
			} as Awaited<ReturnType<AccountPasskeyRevocation["revokeAndConfirm"]>>;
		});
		const h = await enrolled(undefined, undefined, { adapter });
		const options = await removalOptions(h);
		const before = { ...h.data.passkey![0]! };
		expect(
			(
				await h.call(`${root}/passkey/remove`, {
					id: before.id,
					response: h.key.authentication(options.challenge),
				})
			).ok,
		).toBe(false);
		expect(h.data.passkey![0]).toEqual({ ...before, counter: 1 });
	});

	it.each(["session", "owner", "counter"])(
		"rechecks %s after asynchronous chain confirmation",
		async (mode) => {
			const adapter = removalAdapter();
			const h = await enrolled(undefined, undefined, { adapter });
			adapter.revokeAndConfirm.mockImplementation(async ({ binding, intent }) => {
				if (mode === "session") h.data.session!.splice(0);
				if (mode === "owner") h.data.passkey![0]!.userId = "other";
				if (mode === "counter") h.data.passkey![0]!.counter = 10;
				return {
					binding,
					intent,
					transactionId: "tx",
					status: "confirmed",
					commitment: "finalized",
				};
			});
			const options = await removalOptions(h);
			expect(
				(
					await h.call(`${root}/passkey/remove`, {
						id: h.data.passkey![0]!.id,
						response: h.key.authentication(options.challenge),
					})
				).ok,
			).toBe(false);
			expect(h.data.passkey).toHaveLength(1);
		},
	);

	it("persists verified signCount before chain failure and rejects rolled-back authenticator counters", async () => {
		const adapter = removalAdapter();
		const h = await enrolled(undefined, undefined, { adapter });
		adapter.revokeAndConfirm.mockImplementation(async () => {
			expect(h.data.passkey![0]!.counter).toBe(1);
			throw new Error("Chain unavailable after verified assertion");
		});
		const first = await removalOptions(h);
		expect(
			(
				await h.call(`${root}/passkey/remove`, {
					id: h.data.passkey![0]!.id,
					response: h.key.authentication(first.challenge),
				})
			).ok,
		).toBe(false);
		expect(h.data.passkey![0]!.counter).toBe(1);
		const rollback = await removalOptions(h);
		expect(
			(
				await h.call(`${root}/passkey/remove`, {
					id: h.data.passkey![0]!.id,
					response: h.key.authentication(rollback.challenge),
				})
			).ok,
		).toBe(false);
		expect(adapter.revokeAndConfirm).toHaveBeenCalledTimes(1);
		adapter.revokeAndConfirm.mockImplementation(async ({ binding, intent }) => ({
			binding,
			intent,
			status: "confirmed",
			commitment: "finalized",
			transactionId: "tx",
		}));
		const retry = await removalOptions(h);
		expect(
			(
				await h.call(`${root}/passkey/remove`, {
					id: h.data.passkey![0]!.id,
					response: h.key.authentication(retry.challenge, { counter: 2 }),
				})
			).status,
		).toBe(200);
	});

	it("isolates signed target bindings from retained mutable adapter inputs and preparation extras", async () => {
		const adapter = removalAdapter();
		const h = await enrolled(undefined, undefined, { adapter });
		const owned = h.data.passkey![0]!;
		h.data.passkey!.push({ ...owned, id: "other-key", credentialID: "other-credential" });
		const retained: Parameters<AccountPasskeyRevocation["getBinding"]>[0][] = [];
		const originalBinding = adapter.getBinding.getMockImplementation()!;
		adapter.getBinding.mockImplementation(async (target) => {
			retained.push(target);
			return originalBinding(target);
		});
		const originalPrepare = adapter.prepare.getMockImplementation()!;
		adapter.prepare.mockImplementation(async (binding) => ({
			...(await originalPrepare(binding)),
			target: { passkeyId: "other-key" },
			userId: "other-account",
			origin: OTHER,
			action: "wrong",
		}));
		adapter.revokeAndConfirm.mockImplementation(async ({ binding, intent }) => {
			for (const target of retained) {
				target.passkeyId = "other-key";
				target.credentialId = "other-credential";
			}
			return { binding, intent, status: "confirmed", commitment: "finalized", transactionId: "tx" };
		});
		const options = await removalOptions(h);
		expect(
			(
				await h.call(`${root}/passkey/remove`, {
					id: owned.id,
					response: h.key.authentication(options.challenge),
				})
			).status,
		).toBe(200);
		expect(h.data.passkey!.map((row) => row.id)).toEqual(["other-key"]);
	});

	it("permits one concurrent use and retries a finalized exact target after database failure", async () => {
		const adapter = removalAdapter();
		const finalized = new Set<string>();
		let chainMutations = 0;
		adapter.revokeAndConfirm.mockImplementation(async ({ binding, intent }) => {
			if (!finalized.has(binding.operationId)) {
				finalized.add(binding.operationId);
				chainMutations++;
			}
			return {
				binding,
				intent,
				transactionId: "same-finalized-tx",
				status: "confirmed",
				commitment: "finalized",
			};
		});
		let failDelete = true;
		const h = await enrolled(undefined, undefined, {
			adapter,
			beforeDelete: async () => {
				if (failDelete) throw new Error("Database offline");
			},
		});
		const options = await removalOptions(h);
		const body = { id: h.data.passkey![0]!.id, response: h.key.authentication(options.challenge) };
		const results = await Promise.all([
			h.call(`${root}/passkey/remove`, body),
			h.call(`${root}/passkey/remove`, body),
		]);
		expect(results.every((r) => !r.ok)).toBe(true);
		expect(adapter.revokeAndConfirm).toHaveBeenCalledTimes(1);
		expect(chainMutations).toBe(1);
		expect(h.data.passkey).toHaveLength(1);
		failDelete = false;
		const retry = await removalOptions(h);
		expect(retry.challenge).not.toBe(options.challenge);
		expect(
			(
				await h.call(`${root}/passkey/remove`, {
					id: body.id,
					response: h.key.authentication(retry.challenge, { counter: 2 }),
				})
			).status,
		).toBe(200);
		expect(adapter.revokeAndConfirm).toHaveBeenCalledTimes(2);
		expect(chainMutations).toBe(1);
		expect(h.data.passkey).toHaveLength(0);
	});
});

async function signupOptions(h: ReturnType<typeof setup>, path = `${root}/passkey/signup-options`) {
	const response = await h.call(path);
	expect(response.status).toBe(200);
	return response.json() as Promise<{
		challenge: string;
		user: { id: string; name: string; displayName: string };
	}>;
}

describe("passkey-first account creation", () => {
	it("creates only after verified UV and restores the same no-email identity on returning sign-in", async () => {
		const h = setup();
		const fixture = createPasskeyFixture();
		const options = await signupOptions(h);
		expect(h.data.user).toHaveLength(0);
		expect(h.data.session).toHaveLength(0);
		const id = Buffer.from(options.user.id, "base64url").toString();
		expect(id).toMatch(/^[0-9a-f-]{36}$/);
		const [walletLabel, accountName, date] = options.user.name.split(" · ");
		expect(walletLabel).toBe("Vegakey");
		expect(accountName).toMatch(/^([A-Z][a-z]+){3}$/);
		expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(options.user.displayName).toBe(options.user.name);
		expect(options.user.name).not.toContain(id);
		const verified = await h.call(`${root}/passkey/signup-verify`, {
			response: fixture.registration(options.challenge),
			name: "Laptop",
		});
		expect(verified.status).toBe(200);
		await expect(verified.json()).resolves.toMatchObject({ verified: true });
		expect(h.data.user).toHaveLength(1);
		expect(h.data.passkey).toHaveLength(1);
		expect(h.data.session).toHaveLength(1);
		expect((h.data.user![0]!.createdAt as Date).toISOString().slice(0, 10)).toBe(date);
		expect(h.data.passkey![0]).toMatchObject({
			name: `Vegakey · Laptop · ${date}`,
			createdAt: h.data.user![0]!.createdAt,
		});
		await expect((await h.call(`${root}/session`)).json()).resolves.toEqual({
			user: { id, email: null, emailVerified: false, name: accountName },
			expiresAt: (h.data.session![0]!.expiresAt as Date).getTime(),
		});
		expect((await h.call(`${root}/passkey/signup-options`)).status).toBe(400);
		const second = await h.options();
		expect(second.user.name).toMatch(
			new RegExp(`^Vegakey · ${accountName} · \\d{4}-\\d{2}-\\d{2}$`),
		);
		expect(second.user.displayName).toBe(second.user.name);
		expect(
			(
				await h.call(`${root}/passkey/registration-verify`, {
					response: registration(second.challenge),
				})
			).status,
		).toBe(200);
		expect(h.data.passkey).toHaveLength(2);
		expect((await h.call(`${root}/sign-out`, {})).status).toBe(200);
		const authOptions = await h.call(`${root}/passkey/authentication-options`);
		const { challenge } = (await authOptions.json()) as { challenge: string };
		expect(
			(
				await h.call(`${root}/passkey/authentication-verify`, {
					response: fixture.authentication(challenge),
				})
			).status,
		).toBe(200);
		await expect((await h.call(`${root}/session`)).json()).resolves.toMatchObject({
			user: { id, email: null, emailVerified: false, name: accountName },
		});
	});

	it.each([`${root}/passkey/signup-options`, "/api/auth/passkey/signup-options"])(
		"keeps the server name and stored creation date from %s when verification crosses midnight",
		async (path) => {
			vi.useFakeTimers({ toFake: ["Date"] });
			const createdAt = new Date("2026-12-03T23:59:59.000Z");
			vi.setSystemTime(createdAt);
			try {
				const h = setup();
				const options = await signupOptions(h, path);
				const id = Buffer.from(options.user.id, "base64url").toString();
				const accountName = options.user.name.split(" · ")[1];
				expect(options.user.name).toBe(`Vegakey · ${accountName} · 2026-12-03`);
				expect(options.user.displayName).toBe(options.user.name);
				vi.setSystemTime(new Date("2026-12-04T00:00:01.000Z"));
				const response = await h.call(`${root}/passkey/signup-verify`, {
					response: createPasskeyFixture().registration(options.challenge),
					accountName: "ClientOverrideDog",
					createdAt: "2000-01-01T00:00:00.000Z",
				});
				expect(response.status).toBe(200);
				expect(h.data.user![0]).toMatchObject({ id, name: accountName, createdAt });
				expect(h.data.passkey![0]).toMatchObject({
					userId: id,
					name: options.user.name,
					createdAt,
				});
				await expect((await h.call(`${root}/session`)).json()).resolves.toMatchObject({
					user: { id, name: accountName },
				});
			} finally {
				vi.useRealTimers();
			}
		},
	);

	it.each(["uv", "challenge", "origin", "rp", "cookies", "tampered-cookie", "expired"])(
		"rejects %s and never leaves an account or session",
		async (failure) => {
			const h = setup();
			const options = await signupOptions(h);
			const valid = registration(options.challenge);
			const response =
				failure === "uv"
					? registration(options.challenge, { uv: false })
					: failure === "challenge"
						? registration("wrong")
						: failure === "origin"
							? registration(options.challenge, { origin: OTHER })
							: failure === "rp"
								? registration(options.challenge, { rp: "wrong.test" })
								: valid;
			if (failure === "cookies") h.cookies.clear();
			if (failure === "tampered-cookie")
				for (const [key, value] of h.cookies) h.cookies.set(key, `${value}x`);
			if (failure === "expired") h.data.verification![0]!.expiresAt = new Date(0);
			expect((await h.call(`${root}/passkey/signup-verify`, { response })).ok).toBe(false);
			expect(h.data.user).toHaveLength(0);
			expect(h.data.passkey).toHaveLength(0);
			expect(h.data.session).toHaveLength(0);
			if (!["cookies", "tampered-cookie"].includes(failure)) {
				expect((await h.call(`${root}/passkey/signup-verify`, { response: valid })).ok).toBe(false);
			}
		},
	);

	it("consumes an origin-swapped or session-swapped challenge before rejecting", async () => {
		for (const swap of ["origin", "session"]) {
			const h = setup();
			const options = await signupOptions(h);
			if (swap === "session") await h.signIn();
			const result = await h.call(
				`${root}/passkey/signup-verify`,
				{ response: registration(options.challenge) },
				swap === "origin" ? { origin: OTHER } : {},
			);
			expect(result.ok).toBe(false);
			expect(h.data.passkey).toHaveLength(0);
			expect(h.data.user).toHaveLength(swap === "session" ? 1 : 0);
			expect(
				h.data.verification?.filter((v) => String(v.identifier).startsWith("passkey-signup:")),
			).toHaveLength(0);
		}
	});

	it("rejects concurrent challenge replay and duplicate credentials across accounts", async () => {
		const h = setup();
		const fixture = createPasskeyFixture();
		const options = await signupOptions(h);
		const body = { response: fixture.registration(options.challenge) };
		const outcomes = await Promise.all([
			h.call(`${root}/passkey/signup-verify`, body),
			h.call(`${root}/passkey/signup-verify`, body),
		]);
		expect(outcomes.filter((v) => v.ok)).toHaveLength(1);
		expect(h.data.user).toHaveLength(1);
		expect(h.data.session).toHaveLength(1);
		await h.call(`${root}/sign-out`, {});
		const other = await signupOptions(h);
		expect(
			(
				await h.call(`${root}/passkey/signup-verify`, {
					response: fixture.registration(other.challenge),
				})
			).ok,
		).toBe(false);
		expect(h.data.user).toHaveLength(1);
		expect(h.data.passkey).toHaveLength(1);
	});

	it("cannot reuse signup challenges on directly mounted authentication or add-passkey routes", async () => {
		const h = setup();
		const options = await signupOptions(h);
		expect(
			(
				await h.call("/api/auth/passkey/verify-registration", {
					response: registration(options.challenge),
				})
			).status,
		).toBe(401);
		expect((await h.call("/api/auth/passkey/verify-authentication", { response: {} })).ok).toBe(
			false,
		);
		expect(h.data.user).toHaveLength(0);
		// Direct signup aliases perform the identical verifier and browser binding.
		expect(
			(
				await h.call("/api/auth/passkey/signup-verify", {
					response: registration(options.challenge),
				})
			).status,
		).toBe(200);
	});
});

describe("nullable email mutation boundary", () => {
	it("does not make the core email field writable through profile updates", async () => {
		const h = setup();
		await h.signIn();
		const id = h.data.user![0]!.id;
		for (const email of [null, false, 0, ""]) {
			const update = await h.call("/api/auth/update-user", {
				name: "Same account",
				email,
				emailVerified: false,
			});
			expect(update.status).toBe(200);
			expect(h.data.user![0]).toMatchObject({
				id,
				email: "person@example.test",
				emailVerified: true,
			});
		}
		expect(
			(await h.call("/api/auth/update-user", { email: "victim@example.test", emailVerified: true }))
				.status,
		).toBe(400);
		expect(h.data.user![0]).toMatchObject({
			id,
			email: "person@example.test",
			emailVerified: true,
		});
	});
});
