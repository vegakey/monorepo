import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { emailOTP } from "better-auth/plugins";
import { describe, expect, it } from "vitest";
import type { VegakeyAuth } from "../../src/api/auth/auth";
import type { AccountPasskeyRevocation } from "../../src/api/auth/passkey-removal";
import type {
	AccountPasskeyAuthorityStore,
	AuthorityKey,
	AuthoritySession,
	AuthoritySnapshot,
	RegistrationAuthorization,
} from "../../src/api/auth/passkey-authority-store";
import {
	accountPasskeyConfig,
	createAccountPasskeyHandler,
	createAccountPasskeyPlugin,
} from "../../src/api/auth/passkeys";
import { createApiServer } from "../../src/api/server";
import { createNativePasskeyFixture, NATIVE_ORIGIN, NATIVE_RP } from "./native-passkey-fixture";

const API = "https://api.example.test";
const OTHER = "https://playground.example.test";
const ROOT = "/api/v1/account";
const FRESH_MS = 300_000;
type Data = Record<string, Record<string, unknown>[]>;
type Proof = AuthoritySession & AuthorityKey & { verifiedAt: number };

function sameKey(a: AuthorityKey, b: AuthorityKey) {
	return (
		a.id === b.id &&
		a.userId === b.userId &&
		a.credentialID === b.credentialID &&
		a.publicKey === b.publicKey
	);
}

/** This fake owns live authority decisions, while Better Auth owns sessions and ceremonies. */
function memoryAuthority(data: Data) {
	const state = {
		main: null as AuthorityKey | null,
		proofs: new Map<string, Proof>(),
		beforeRegister: undefined as (() => void) | undefined,
		beforeVerify: undefined as (() => void) | undefined,
		beforeRemove: undefined as ((expiresAt: Date) => void) | undefined,
	};
	function live(session: AuthoritySession) {
		if (
			!session.origin ||
			!data.session!.some(
				(row) =>
					row.id === session.sessionId &&
					row.userId === session.accountId &&
					(row.expiresAt as Date).getTime() > Date.now(),
			)
		)
			throw new Error("Session changed or expired");
	}
	function owned(session: AuthoritySession, key: AuthorityKey) {
		live(session);
		const row = data.passkey!.find(
			(candidate) =>
				sameKey(candidate as unknown as AuthorityKey, key) &&
				candidate.userId === session.accountId,
		);
		if (!row) throw new Error("Key changed");
		return row;
	}
	function snapshot(session: AuthoritySession): AuthoritySnapshot {
		live(session);
		const main =
			state.main &&
			data.passkey!.find(
				(row) =>
					sameKey(row as unknown as AuthorityKey, state.main!) && row.userId === session.accountId,
			);
		const proof = state.proofs.get(session.sessionId);
		const current =
			proof &&
			proof.accountId === session.accountId &&
			proof.origin === session.origin &&
			proof.verifiedAt <= Date.now() &&
			proof.verifiedAt > Date.now() - FRESH_MS &&
			data.passkey!.some((row) => sameKey(row as unknown as AuthorityKey, proof))
				? proof
				: null;
		return {
			main: main ? ({ ...main } as unknown as AuthorityKey) : null,
			current: current
				? {
						id: current.id,
						credentialID: current.credentialID,
						publicKey: current.publicKey,
						verifiedAt: current.verifiedAt,
					}
				: null,
			canManage: !!(main && current && sameKey(main as unknown as AuthorityKey, current)),
		};
	}
	function authorization(session: AuthoritySession): RegistrationAuthorization {
		const result = snapshot(session);
		if (!data.passkey!.some((row) => row.userId === session.accountId) && !state.main)
			return { kind: "bootstrap" };
		if (!result.canManage || !result.main || !result.current)
			throw new Error("Main verification required");
		return {
			kind: "main",
			passkeyId: result.main.id,
			credentialId: result.main.credentialID,
			publicKey: result.main.publicKey,
			verifiedAt: result.current.verifiedAt,
		};
	}
	function advance(session: AuthoritySession, key: AuthorityKey, counter: number, expiresAt: Date) {
		const row = owned(session, key);
		if (
			row.counter !== key.counter ||
			expiresAt.getTime() <= Date.now() ||
			!Number.isSafeInteger(counter) ||
			counter < 0 ||
			((counter !== 0 || key.counter !== 0) && counter <= key.counter)
		)
			throw new Error("Counter or challenge changed");
		row.counter = counter;
		state.proofs.set(session.sessionId, { ...session, ...key, counter, verifiedAt: Date.now() });
	}
	function removal(session: AuthoritySession, id: string) {
		const result = snapshot(session);
		const target = data.passkey!.find((row) => row.id === id && row.userId === session.accountId);
		if (!result.main || !target || result.main.id === id) return null;
		return { main: result.main, target: { ...target } as unknown as AuthorityKey };
	}
	const store: AccountPasskeyAuthorityStore = {
		async snapshot(session) {
			return snapshot(session);
		},
		async authorizeRegistration(session) {
			return authorization(session);
		},
		async register(session, approved, record) {
			state.beforeRegister?.();
			if (
				JSON.stringify(approved) !== JSON.stringify(authorization(session)) ||
				record.userId !== session.accountId ||
				data.passkey!.some((row) => row.credentialID === record.credentialID)
			)
				throw new Error("Registration authority changed");
			data.passkey!.push({ ...record });
		},
		async recordAuthentication(session, key) {
			owned(session, key);
			state.proofs.set(session.sessionId, { ...session, ...key, verifiedAt: Date.now() });
		},
		async verify(session, key, counter, expiresAt) {
			state.beforeVerify?.();
			advance(session, key, counter, expiresAt);
		},
		async signInRemovalTarget(session, id) {
			return removal(session, id);
		},
		async removeSignIn(session, target, main, counter, expiresAt) {
			state.beforeRemove?.(expiresAt);
			const current = removal(session, target.id);
			if (
				!current ||
				!sameKey(current.main, main) ||
				!sameKey(current.target, target) ||
				current.target.counter !== target.counter
			)
				throw new Error("Removal authority changed");
			advance(session, main, counter, expiresAt);
			data.passkey!.splice(
				data.passkey!.findIndex((row) => row.id === target.id),
				1,
			);
		},
	};
	return { store, state };
}

function setup(
	data: Data = { user: [], session: [], account: [], verification: [], passkey: [] },
	authority = memoryAuthority(data),
	revocation?: AccountPasskeyRevocation,
) {
	const codes = new Map<string, string>();
	const config = accountPasskeyConfig(NATIVE_RP, [NATIVE_ORIGIN, OTHER]);
	const raw = betterAuth({
		baseURL: API,
		secret: "management-test-secret-at-least-32-bytes",
		database: memoryAdapter(data),
		trustedOrigins: [API, NATIVE_ORIGIN, OTHER],
		plugins: [
			createAccountPasskeyPlugin(config, revocation, undefined, authority.store),
			emailOTP({
				otpLength: 6,
				storeOTP: "hashed",
				sendVerificationOTP: async ({ email, otp }) => {
					codes.set(email, otp);
				},
			}),
		],
		telemetry: { enabled: false },
		logger: { disabled: true },
		rateLimit: { enabled: false },
	});
	const original = raw.handler.bind(raw);
	const wrapped = createAccountPasskeyHandler(
		config,
		"/api/auth",
		raw.api.getSession.bind(raw.api),
		original,
		revocation,
		authority.store,
	);
	const auth = Object.assign(raw, {
		handler: (request: Request) =>
			new URL(request.url).pathname.startsWith("/api/auth/passkey/")
				? wrapped(request)
				: original(request),
		lookupEmailAccount: async () => ({ exists: true, hasPassword: true }),
	}) as unknown as VegakeyAuth;
	const app = createApiServer({
		apiOrigin: API,
		auth,
		allowedOrigins: [API, NATIVE_ORIGIN, OTHER],
	});
	const cookies = new Map<string, string>();
	function headers(extra: Record<string, string> = {}) {
		return new Headers({
			origin: NATIVE_ORIGIN,
			referer: `${NATIVE_ORIGIN}/`,
			cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join("; "),
			...extra,
		});
	}
	async function call(path: string, body?: unknown, extra: Record<string, string> = {}) {
		const requestHeaders = headers(extra);
		if (body !== undefined) requestHeaders.set("content-type", "application/json");
		const response = await app.handle(
			new Request(`${API}${path}`, {
				method: body === undefined ? "GET" : "POST",
				headers: requestHeaders,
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
	async function signIn(email = "person@example.test") {
		expect((await call(`${ROOT}/start`, { email, method: "email-code" })).status).toBe(200);
		expect((await call(`${ROOT}/verify`, { email, otp: codes.get(email) })).status).toBe(200);
	}
	return { data, authority, raw, original, cookies, headers, call, signIn };
}
const surfaces = [
	{
		name: "account facade",
		options: `${ROOT}/passkey/verification-options`,
		verify: `${ROOT}/passkey/verification-verify`,
		list: `${ROOT}/passkeys`,
		registerOptions: `${ROOT}/passkey/registration-options`,
		register: `${ROOT}/passkey/registration-verify`,
		removalOptions: `${ROOT}/passkey/removal-options`,
		remove: `${ROOT}/passkey/remove`,
	},
	{
		name: "mounted auth",
		options: "/api/auth/passkey/verification-options",
		verify: "/api/auth/passkey/verification-verify",
		list: "/api/auth/passkey/list-user-passkeys",
		registerOptions: "/api/auth/passkey/generate-register-options",
		register: "/api/auth/passkey/verify-registration",
		removalOptions: "/api/auth/passkey/removal-options",
		remove: "/api/auth/passkey/delete-passkey",
	},
] as const;
type Surface = (typeof surfaces)[number];

async function enrolled(algorithm: "es256" | "ml-dsa-44" = "es256") {
	const h = setup();
	await h.signIn();
	const main = createNativePasskeyFixture(algorithm);
	const secondary = createNativePasskeyFixture(algorithm);
	for (const [id, fixture] of [
		["main", main],
		["secondary", secondary],
	] as const) {
		h.data.passkey!.push({
			id,
			userId: h.data.user![0]!.id,
			name: id,
			credentialID: fixture.id,
			publicKey: Buffer.from(fixture.credentialPublicKey).toString("base64"),
			counter: 0,
			deviceType: "singleDevice",
			backedUp: false,
			transports: "internal",
			aaguid: "00000000-0000-0000-0000-000000000000",
			createdAt: new Date(),
		});
	}
	h.authority.state.main = { ...h.data.passkey![0] } as unknown as AuthorityKey;
	return {
		...h,
		main,
		secondary,
		accountId: h.data.user![0]!.id as string,
		sessionId: h.data.session![0]!.id as string,
	};
}
type Enrolled = Awaited<ReturnType<typeof enrolled>>;

async function options(h: Enrolled, surface: Surface, id = "main") {
	const response = await h.call(surface.options, { id, expectedAccountId: h.accountId });
	expect(response.status).toBe(200);
	const result = (await response.json()) as {
		challenge: string;
		allowCredentials: { id: string; type: string }[];
	};
	expect(result).toMatchObject({
		rpId: NATIVE_RP,
		userVerification: "required",
		allowCredentials: [{ id: id === "main" ? h.main.id : h.secondary.id, type: "public-key" }],
	});
	expect(result.allowCredentials).toHaveLength(1);
	return result;
}

async function verify(h: Enrolled, surface: Surface, id = "main") {
	const pending = await options(h, surface, id);
	const fixture = id === "main" ? h.main : h.secondary;
	const counter = Number(h.data.passkey!.find((row) => row.id === id)!.counter) + 1;
	const response = await h.call(surface.verify, {
		id,
		expectedAccountId: h.accountId,
		response: fixture.authentication(pending.challenge, { counter }),
	});
	expect(response.status).toBe(200);
	await expect(response.json()).resolves.toEqual({ verified: true, id });
}

describe.each(surfaces)("passkey management through $name", (surface) => {
	it.each(["es256", "ml-dsa-44"] as const)(
		"verifies %s on the same session and derives management only from the exact main key",
		async (algorithm) => {
			const h = await enrolled(algorithm);
			const before = await (await h.call(`${ROOT}/session`)).json();
			expect(await (await h.call(surface.list)).json()).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						id: "main",
						isMain: true,
						isCurrent: false,
						canManage: false,
						removable: false,
					}),
					expect.objectContaining({
						id: "secondary",
						isMain: false,
						isCurrent: false,
						canManage: false,
					}),
				]),
			);
			await verify(h, surface, "secondary");
			expect(await (await h.call(surface.list)).json()).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						id: "secondary",
						isCurrent: true,
						canManage: false,
						lastVerifiedAt: expect.any(Number),
					}),
					expect.objectContaining({ id: "main", isCurrent: false, canManage: false }),
				]),
			);
			await verify(h, surface);
			expect(await (await h.call(surface.list)).json()).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						id: "main",
						isMain: true,
						isCurrent: true,
						canManage: true,
						removable: false,
					}),
					expect.objectContaining({
						id: "secondary",
						isMain: false,
						isCurrent: false,
						canManage: true,
					}),
				]),
			);
			expect(h.data.session).toHaveLength(1);
			expect(h.data.session![0]!.id).toBe(h.sessionId);
			expect(await (await h.call(`${ROOT}/session`)).json()).toEqual(before);
		},
	);

	it.each([
		"expected-account",
		"session",
		"account",
		"origin",
		"client-origin",
		"uv",
		"credential",
		"challenge",
		"expired",
		"session-expired",
		"public-key",
		"counter",
	] as const)("consumes and rejects a verification with changed %s", async (mode) => {
		const h = await enrolled();
		const pending = await options(h, surface);
		const savedSession = { ...h.data.session![0] };
		const savedKey = { ...h.data.passkey![0] };
		const response =
			mode === "credential"
				? h.secondary.authentication(pending.challenge)
				: h.main.authentication(mode === "challenge" ? "d3Jvbmc" : pending.challenge, {
						flags: mode === "uv" ? 1 : 5,
						origin: mode === "client-origin" ? OTHER : NATIVE_ORIGIN,
					});
		if (mode === "session") h.data.session![0]!.id = "changed-session";
		if (mode === "account") {
			h.data.user!.push({ ...h.data.user![0], id: "other-account", email: "other@example.test" });
			h.data.session![0]!.userId = "other-account";
		}
		if (mode === "expired")
			h.data.verification!.find((row) =>
				String(row.identifier).startsWith("passkey-verification:"),
			)!.expiresAt = new Date(0);
		if (mode === "session-expired") h.data.session![0]!.expiresAt = new Date(0);
		if (mode === "public-key") h.data.passkey![0]!.publicKey = h.data.passkey![1]!.publicKey;
		if (mode === "counter") h.data.passkey![0]!.counter = 10;
		const body = {
			id: "main",
			expectedAccountId: mode === "expected-account" ? "other-account" : h.accountId,
			response,
			isMain: true,
			canManage: true,
		};
		expect(
			(await h.call(surface.verify, body, mode === "origin" ? { origin: OTHER } : {})).ok,
		).toBe(false);
		expect(h.authority.state.proofs.size).toBe(0);
		expect(h.data.session).toHaveLength(mode === "session-expired" ? 0 : 1);
		expect(
			h.data.verification!.filter((row) =>
				String(row.identifier).startsWith("passkey-verification:"),
			),
		).toHaveLength(0);
		// Restore the legitimate context: the failed assertion still cannot be retried.
		if (!h.data.session!.length) h.data.session!.push(savedSession);
		else Object.assign(h.data.session![0]!, savedSession);
		Object.assign(h.data.passkey![0]!, savedKey);
		expect(
			(
				await h.call(surface.verify, {
					id: "main",
					expectedAccountId: h.accountId,
					response: h.main.authentication(pending.challenge),
				})
			).ok,
		).toBe(false);
	});

	it("does not issue verification challenges without the exact live account", async () => {
		const h = await enrolled();
		for (const [body, headers] of [
			[{ id: "main", expectedAccountId: "wrong" }, {}],
			[{ id: "main" }, {}],
			[{ id: "main", expectedAccountId: h.accountId }, { cookie: "" }],
		] as const)
			expect((await h.call(surface.options, body, headers)).ok).toBe(false);
		expect(
			h.data.verification!.filter((row) =>
				String(row.identifier).startsWith("passkey-verification:"),
			),
		).toHaveLength(0);
		expect(h.authority.state.proofs.size).toBe(0);
	});

	it("allows only one concurrent use and rejects replay", async () => {
		const h = await enrolled();
		const pending = await options(h, surface);
		const body = {
			id: "main",
			expectedAccountId: h.accountId,
			response: h.main.authentication(pending.challenge),
		};
		const outcomes = await Promise.all([
			h.call(surface.verify, body),
			h.call(surface.verify, body),
		]);
		expect(outcomes.filter((response) => response.ok)).toHaveLength(1);
		expect((await h.call(surface.verify, body)).ok).toBe(false);
		expect(h.data.passkey![0]!.counter).toBe(1);
	});

	it("requires main verification for secondary enrollment despite client role flags", async () => {
		const h = await enrolled();
		await verify(h, surface, "secondary");
		const denied = await h.call(
			`${surface.registerOptions}?isMain=true&canManage=true&context=${encodeURIComponent(JSON.stringify({ authorization: { kind: "bootstrap" } }))}`,
		);
		expect(denied.status).toBe(403);
		expect(await denied.json()).toMatchObject({ error: { code: "main_verification_required" } });
		await verify(h, surface);
		const offered = await h.call(surface.registerOptions);
		expect(offered.status).toBe(200);
		const challenge = ((await offered.json()) as { challenge: string }).challenge;
		const added = createNativePasskeyFixture("es256");
		expect(
			(
				await h.call(surface.register, {
					response: added.registration(challenge),
					name: "New device",
					isMain: true,
				})
			).status,
		).toBe(200);
		expect(h.data.passkey).toHaveLength(3);
		expect(h.authority.state.main!.id).toBe("main");
	});

	it.each(["proof-expired", "proof-changed", "main-changed", "session-expired"] as const)(
		"rechecks %s at registration commit",
		async (mode) => {
			const h = await enrolled();
			await verify(h, surface);
			const offered = await h.call(surface.registerOptions);
			expect(offered.status).toBe(200);
			const { challenge } = (await offered.json()) as { challenge: string };
			h.authority.state.beforeRegister = () => {
				if (mode === "proof-expired")
					h.authority.state.proofs.get(h.sessionId)!.verifiedAt -= FRESH_MS + 1;
				if (mode === "proof-changed")
					h.authority.state.proofs.set(h.sessionId, {
						...h.authority.state.proofs.get(h.sessionId)!,
						...(h.data.passkey![1] as unknown as AuthorityKey),
					});
				if (mode === "main-changed")
					h.authority.state.main = { ...h.data.passkey![1] } as unknown as AuthorityKey;
				if (mode === "session-expired") h.data.session![0]!.expiresAt = new Date(0);
			};
			const response = await h.call(surface.register, {
				response: createNativePasskeyFixture("es256").registration(challenge),
			});
			expect(response.ok).toBe(false);
			expect(await response.json()).toMatchObject({ code: "main_verification_required" });
			expect(h.data.passkey).toHaveLength(2);
		},
	);

	it.each(["es256", "ml-dsa-44"] as const)(
		"removes a sign-in %s key only with a fresh main assertion",
		async (algorithm) => {
			const h = await enrolled(algorithm);
			const body = { id: "secondary", expectedAccountId: h.accountId };
			const first = await h.call(surface.removalOptions, body);
			expect(first.status).toBe(200);
			const pending = (await first.json()) as {
				challenge: string;
				allowCredentials: { id: string; type: string }[];
			};
			expect(pending).toMatchObject({
				userVerification: "required",
				allowCredentials: [{ id: h.main.id, type: "public-key" }],
			});
			expect(pending.allowCredentials).toHaveLength(1);
			expect(
				(
					await h.call(surface.remove, {
						...body,
						response: h.secondary.authentication(pending.challenge),
					})
				).ok,
			).toBe(false);
			expect(h.data.passkey).toHaveLength(2);
			const retry = await h.call(surface.removalOptions, body);
			const { challenge } = (await retry.json()) as { challenge: string };
			const removed = await h.call(surface.remove, {
				...body,
				response: h.main.authentication(challenge),
			});
			expect(removed.status).toBe(200);
			await expect(removed.json()).resolves.toEqual({
				status: true,
				removal: { confirmed: true, kind: "sign-in", passkeyId: "secondary" },
			});
			expect(h.data.passkey!.map((row) => row.id)).toEqual(["main"]);
			expect(h.data.passkey![0]!.counter).toBe(1);
			expect(
				(await h.call(surface.removalOptions, { id: "main", expectedAccountId: h.accountId })).ok,
			).toBe(false);
			expect(h.data.passkey).toHaveLength(1);
		},
	);

	it.each(["session", "target", "main", "expiry"] as const)(
		"denies sign-in removal when %s changes at commit",
		async (mode) => {
			const h = await enrolled();
			const body = { id: "secondary", expectedAccountId: h.accountId };
			const offered = await h.call(surface.removalOptions, body);
			expect(offered.status).toBe(200);
			const { challenge } = (await offered.json()) as { challenge: string };
			h.authority.state.beforeRemove = (expiresAt) => {
				if (mode === "session") h.data.session![0]!.expiresAt = new Date(0);
				if (mode === "target") h.data.passkey![1]!.counter = 10;
				if (mode === "main") h.authority.state.main = null;
				if (mode === "expiry") expiresAt.setTime(0);
			};
			expect(
				(await h.call(surface.remove, { ...body, response: h.main.authentication(challenge) })).ok,
			).toBe(false);
			expect(h.data.passkey).toHaveLength(2);
		},
	);
});

describe("direct internal auth API enrollment boundary", () => {
	it("cannot mint an enrollment challenge by bypassing the HTTP wrapper", async () => {
		const h = await enrolled();
		const api = h.raw.api as unknown as {
			generatePasskeyRegistrationOptions(input: {
				headers: Headers;
				query?: Record<string, string>;
				asResponse: true;
			}): Promise<Response>;
		};
		await expect(
			api.generatePasskeyRegistrationOptions({
				headers: h.headers(),
				query: {
					context: JSON.stringify({ authorization: { kind: "bootstrap" }, canManage: true }),
				},
				asResponse: true,
			}),
		).rejects.toMatchObject({ status: "FORBIDDEN", body: { code: "main_verification_required" } });
		expect(
			h.data.verification!.filter((row) => String(row.value).includes("registration")),
		).toHaveLength(0);
		await verify(h, surfaces[0]);
		const response = await api.generatePasskeyRegistrationOptions({
			headers: h.headers(),
			query: {
				context: JSON.stringify({ authorization: { kind: "bootstrap" }, userId: "other-account" }),
			},
			asResponse: true,
		});
		expect(response.status).toBe(200);
		const record = h.data.verification!.find((row) => String(row.value).includes("registration"))!;
		const pending = JSON.parse(record.value as string);
		expect(JSON.parse(pending.context)).toMatchObject({
			sessionId: h.sessionId,
			userId: h.accountId,
			origin: NATIVE_ORIGIN,
			authorization: { kind: "main", passkeyId: "main", credentialId: h.main.id },
		});
	});

	it("rejects a native removal challenge when verification runs with a revocation integration", async () => {
		const h = await enrolled();
		const body = { id: "secondary", expectedAccountId: h.accountId };
		const offered = await h.call(surfaces[0].removalOptions, body);
		expect(offered.status).toBe(200);
		const { challenge } = (await offered.json()) as { challenge: string };
		let bindingReads = 0;
		const revocation: AccountPasskeyRevocation = {
			async getBinding() {
				bindingReads++;
				return null;
			},
			async prepare() {
				throw new Error("Unexpected linked preparation");
			},
			async revokeAndConfirm() {
				throw new Error("Unexpected linked revocation");
			},
		};
		const linked = setup(h.data, h.authority, revocation);
		for (const [key, value] of h.cookies) linked.cookies.set(key, value);
		const response = await linked.call(surfaces[1].remove, {
			...body,
			response: h.main.authentication(challenge),
		});
		expect(response.ok).toBe(false);
		expect(h.data.passkey).toHaveLength(2);
		expect(h.data.passkey![0]!.counter).toBe(0);
		expect(bindingReads).toBe(0);
		expect(
			h.data.verification!.filter((row) => String(row.identifier).startsWith("passkey-removal:")),
		).toHaveLength(0);
	});
});
