import { randomUUID } from "node:crypto";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { APIError } from "better-auth/api";
import { emailOTP } from "better-auth/plugins";
import { describe, expect, it } from "vitest";
import type { VegakeyAuth } from "../../src/api/auth/auth";
import {
	createAccountEmailLinkPlugin,
	EMAIL_LINK_FRESH_AGE_MS,
} from "../../src/api/auth/email-link";
import { createAccountPasskeySignupPlugin } from "../../src/api/auth/passkey-signup";
import { accountPasskeyConfig } from "../../src/api/auth/passkeys";
import { createApiServer } from "../../src/api/server";
import { createMemoryAccountPasskeySignupStore } from "./passkey-fixture";

const API = "https://api.example.test";
const ORIGIN = "https://account.example.test";
const OTHER = "https://playground.example.test";
const ROOT = "/api/v1/account";
const EMAIL = "person@example.test";

function setup(failDelivery = false) {
	const data: Record<string, Record<string, unknown>[]> = {
		user: [],
		session: [],
		verification: [],
		account: [],
		passkey: [],
	};
	const codes = new Map<string, string>();
	const config = accountPasskeyConfig("example.test", [ORIGIN, OTHER]);
	const raw = betterAuth({
		baseURL: API,
		secret: "email-link-test-secret-at-least-thirty-two-bytes",
		database: memoryAdapter(data),
		trustedOrigins: [API, ORIGIN, OTHER],
		plugins: [
			createAccountPasskeySignupPlugin(config, createMemoryAccountPasskeySignupStore(data)),
			createAccountEmailLinkPlugin({
				origins: [ORIGIN, OTHER],
				send: async ({ email, otp }) => {
					if (failDelivery) throw new Error("Offline");
					codes.set(email, otp);
				},
				store: {
					async link({ userId, email, sessionId }) {
						const user = data.user!.find((candidate) => candidate.id === userId)!;
						if (!data.session!.some((session) => session.id === sessionId) || user.email !== null)
							throw new APIError("UNAUTHORIZED");
						if (
							data.user!.some(
								(candidate) =>
									typeof candidate.email === "string" && candidate.email.toLowerCase() === email,
							)
						)
							throw new APIError("CONFLICT");
						user.email = email;
						user.emailVerified = true;
					},
				},
			}),
			emailOTP({
				sendVerificationOTP: async ({ email, otp }) => {
					codes.set(`signin:${email}`, otp);
				},
			}),
		],
		telemetry: { enabled: false },
		logger: { disabled: true },
		rateLimit: { enabled: false },
	});
	const app = createApiServer({
		apiOrigin: API,
		auth: raw as unknown as VegakeyAuth,
		allowedOrigins: [ORIGIN, OTHER],
	});
	const userId = randomUUID();
	const now = new Date();
	data.user!.push({
		id: userId,
		name: "Passkey account",
		email: null,
		emailVerified: false,
		createdAt: now,
		updatedAt: now,
	});
	data.session!.push({
		id: randomUUID(),
		userId,
		token: randomUUID(),
		createdAt: now,
		updatedAt: now,
		expiresAt: new Date(Date.now() + 86_400_000),
	});
	const jar = new Map<string, string>();
	// Use the auth cookie signer, rather than constructing trusted request state.
	async function authenticate() {
		const { makeSignature } = await import("better-auth/crypto");
		const token = data.session![0]!.token as string;
		jar.set(
			"__Secure-better-auth.session_token",
			encodeURIComponent(
				`${token}.${await makeSignature(token, "email-link-test-secret-at-least-thirty-two-bytes")}`,
			),
		);
	}
	const header = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
	async function call(path: string, body?: unknown, headers: Record<string, string> = {}) {
		const response = await app.handle(
			new Request(`${API}${path}`, {
				method: body === undefined ? "GET" : "POST",
				headers: {
					origin: ORIGIN,
					cookie: header(),
					...(body === undefined ? {} : { "content-type": "application/json" }),
					...headers,
				},
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
			}),
		);
		for (const cookie of response.headers.getSetCookie()) {
			const value = cookie.split(";", 1)[0]!;
			const split = value.indexOf("=");
			jar.set(value.slice(0, split), value.slice(split + 1));
		}
		return response;
	}
	const start = () => call(`${ROOT}/email/start`, { email: EMAIL });
	const verify = (headers?: Record<string, string>) =>
		call(`${ROOT}/email/verify`, { email: EMAIL, otp: codes.get(EMAIL) }, headers);
	return { data, codes, jar, userId, header, authenticate, call, start, verify };
}

describe("same-account email linking", () => {
	it.each([`${ROOT}/email/start`, "/api/auth/email-link/start"])(
		"rejects a cookie account switch before delivering a code through %s",
		async (path) => {
			const h = setup();
			await h.authenticate();
			const successorId = randomUUID();
			h.data.user!.push({ ...h.data.user![0], id: successorId });
			h.data.session!.unshift({
				...h.data.session![0],
				id: randomUUID(),
				userId: successorId,
				token: randomUUID(),
			});
			await h.authenticate();
			expect((await h.call(path, { email: EMAIL, expectedAccountId: h.userId })).status).toBe(401);
			expect(h.codes.size).toBe(0);
			expect(h.data.verification).toHaveLength(0);
			expect(h.data.user!.map((user) => [user.email, user.emailVerified])).toEqual([
				[null, false],
				[null, false],
			]);
		},
	);

	it.each([`${ROOT}/email/verify`, "/api/auth/email-link/verify"])(
		"rejects the wrong expected ID before consuming the code through %s",
		async (path) => {
			const h = setup();
			await h.authenticate();
			expect(
				(await h.call(`${ROOT}/email/start`, { email: EMAIL, expectedAccountId: h.userId })).status,
			).toBe(200);
			const body = { email: EMAIL, otp: h.codes.get(EMAIL), expectedAccountId: randomUUID() };
			expect((await h.call(path, body)).status).toBe(401);
			expect(h.data.user![0]).toMatchObject({ id: h.userId, email: null, emailVerified: false });
			expect(h.data.verification).toHaveLength(1);
			expect((await h.call(path, { ...body, expectedAccountId: h.userId })).status).toBe(200);
			expect(h.data.user![0]).toMatchObject({ id: h.userId, email: EMAIL, emailVerified: true });
		},
	);

	it("verifies email without switching identity or replacing the account cookie and supports later email sign-in", async () => {
		const h = setup();
		await h.authenticate();
		const cookie = h.header();
		const start = await h.call(`${ROOT}/email/start`, { email: " Person@Example.Test " });
		expect(start.status).toBe(200);
		await expect(start.json()).resolves.toEqual({ status: true });
		expect(h.codes.get(EMAIL)).toMatch(/^\d{6}$/);
		expect(h.data.verification![0]!.value).not.toContain(`"${h.codes.get(EMAIL)}"`);
		expect(start.headers.get("set-cookie")).toContain("HttpOnly");
		expect(h.data.user![0]).toMatchObject({ email: null, emailVerified: false });
		const verified = await h.verify();
		expect(verified.status).toBe(200);
		await expect(verified.json()).resolves.toEqual({ status: true });
		expect(h.header()).toContain(cookie);
		const session = await h.call(`${ROOT}/session`);
		await expect(session.json()).resolves.toMatchObject({
			user: { id: h.userId, email: EMAIL, emailVerified: true },
		});
		expect(h.data.user).toHaveLength(1);
		expect(h.data.session).toHaveLength(1);
		h.jar.clear();
		expect(
			(await h.call("/api/auth/email-otp/send-verification-otp", { email: EMAIL, type: "sign-in" }))
				.ok,
		).toBe(true);
		expect(
			(await h.call(`${ROOT}/verify`, { email: EMAIL, otp: h.codes.get(`signin:${EMAIL}`) })).ok,
		).toBe(true);
		await expect((await h.call(`${ROOT}/session`)).json()).resolves.toMatchObject({
			user: { id: h.userId },
		});
	});

	it("requires a recent cookie account with no existing email on aliases and mounted routes", async () => {
		const h = setup();
		for (const path of [`${ROOT}/email/start`, "/api/auth/email-link/start"])
			expect((await h.call(path, { email: EMAIL })).status).toBe(401);
		await h.authenticate();
		h.data.session![0]!.createdAt = new Date(Date.now() - EMAIL_LINK_FRESH_AGE_MS - 1000);
		expect((await h.start()).status).toBe(401);
		h.data.session![0]!.createdAt = new Date();
		h.data.user![0]!.email = "existing@example.test";
		h.data.user![0]!.emailVerified = true;
		expect((await h.start()).status).toBe(401);
		expect(h.codes.size).toBe(0);
	});

	it("rejects an email already owned by another identity", async () => {
		const h = setup();
		await h.authenticate();
		h.data.user!.push({ ...h.data.user![0], id: randomUUID(), email: EMAIL, emailVerified: true });
		expect((await h.start()).status).toBe(409);
		expect(h.codes.size).toBe(0);
		expect(h.data.user![0]!.email).toBeNull();
	});

	it.each([
		"cookie",
		"session",
		"account",
		"origin",
		"email",
		"otp",
		"expiry",
		"freshness",
		"revocation",
	])("rejects changed %s and consumes the code after a verification attempt", async (kind) => {
		const h = setup();
		await h.authenticate();
		expect((await h.start()).status).toBe(200);
		const cookie = h.header();
		const originalSession = { ...h.data.session![0] };
		const originalUser = { ...h.data.user![0] };
		const otp = h.codes.get(EMAIL)!;
		const headers: Record<string, string> = {};
		let email = EMAIL;
		let submittedOtp = otp;
		if (kind === "cookie")
			headers.cookie = cookie
				.split("; ")
				.filter((part) => !part.includes("email_link="))
				.join("; ");
		if (kind === "session") h.data.session![0]!.id = randomUUID();
		if (kind === "account") {
			h.data.user![0]!.id = randomUUID();
			h.data.session![0]!.userId = h.data.user![0]!.id;
		}
		if (kind === "origin") headers.origin = OTHER;
		if (kind === "email") email = "other@example.test";
		if (kind === "otp") submittedOtp = otp === "000000" ? "111111" : "000000";
		if (kind === "expiry") h.data.verification![0]!.expiresAt = new Date(Date.now() - 1000);
		if (kind === "freshness")
			h.data.session![0]!.createdAt = new Date(Date.now() - EMAIL_LINK_FRESH_AGE_MS - 1000);
		if (kind === "revocation") h.data.session = [];
		expect((await h.call(`${ROOT}/email/verify`, { email, otp: submittedOtp }, headers)).ok).toBe(
			false,
		);
		expect(h.data.user![0]!.email).toBeNull();
		h.data.session = [originalSession];
		h.data.user = [originalUser];
		if (kind !== "cookie") expect((await h.verify({ cookie })).ok).toBe(false);
	});

	it("rejects missing and foreign origins on both route forms", async () => {
		const h = setup();
		await h.authenticate();
		for (const origin of ["", "https://attacker.example.test"])
			for (const path of [`${ROOT}/email/start`, "/api/auth/email-link/start"])
				expect((await h.call(path, { email: EMAIL }, { origin })).status).toBe(403);
	});

	it("does not accept an email sign-in code as a link code", async () => {
		const h = setup();
		await h.authenticate();
		expect((await h.start()).ok).toBe(true);
		await h.call("/api/auth/email-otp/send-verification-otp", { email: EMAIL, type: "sign-in" });
		if (h.codes.get(`signin:${EMAIL}`) === h.codes.get(EMAIL))
			await h.call("/api/auth/email-otp/send-verification-otp", { email: EMAIL, type: "sign-in" });
		expect(h.codes.get(`signin:${EMAIL}`)).not.toBe(h.codes.get(EMAIL));
		expect((await h.call(`${ROOT}/verify`, { email: EMAIL, otp: h.codes.get(EMAIL) })).ok).toBe(
			false,
		);
		expect(
			(await h.call(`${ROOT}/email/verify`, { email: EMAIL, otp: h.codes.get(`signin:${EMAIL}`) }))
				.ok,
		).toBe(false);
		expect(h.data.user![0]!.email).toBeNull();
	});

	it("allows only one successful concurrent verification", async () => {
		const h = setup();
		await h.authenticate();
		expect((await h.start()).ok).toBe(true);
		const cookie = h.header();
		const attempts = await Promise.all([h.verify({ cookie }), h.verify({ cookie })]);
		expect(attempts.filter((result) => result.ok)).toHaveLength(1);
		expect((await h.verify({ cookie })).ok).toBe(false);
		expect(h.data.user).toHaveLength(1);
	});

	it("cleans up pending verification when delivery fails", async () => {
		const h = setup(true);
		await h.authenticate();
		expect((await h.start()).status).toBe(503);
		expect(h.data.verification).toHaveLength(0);
		expect(h.header()).not.toContain("email_link=");
	});
});
