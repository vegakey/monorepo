import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { stopProcess } from "./stop-process";
import { createServer, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { expect, test, type CDPSession, type Page } from "@playwright/test";
import type { VegakeyAuth } from "../../../packages/server-runtime/src/api/auth/auth";
import {
	accountPasskeyConfig,
	createAccountPasskeyHandler,
	createAccountPasskeyPlugin,
} from "../../../packages/server-runtime/src/api/auth/passkeys";
import { createApiServer } from "../../../packages/server-runtime/src/api/server";

// Resolve the server's pinned dependencies from their owning workspace.
const serverRequire = createRequire(
	new URL("../../../packages/server-runtime/package.json", import.meta.url),
);
const { betterAuth } = serverRequire("better-auth");
const { memoryAdapter } = serverRequire("better-auth/adapters/memory");
const { emailOTP } = serverRequire("better-auth/plugins");

const origin = "https://account.example.test";
const siblingOrigin = "https://playground.example.test";
const browserOrigins = [origin, siblingOrigin];
const apiOrigin = "http://127.0.0.1:8788";
const rpID = "example.test";
const localOrigin = `http://127.0.0.1:${process.env.ACCOUNT_E2E_PORT ?? "4299"}`;
const email = "native-passkey@example.test";

interface NativePasskeyCall {
	kind: "create" | "get";
	hints?: readonly string[];
	rpId?: string;
	authenticatorSelection?: AuthenticatorSelectionCriteria;
}

async function observeNativeOptions(page: Page) {
	await page.addInitScript(() => {
		// These cases exercise the ordinary chooser. Immediate UI has its own
		// native coverage in passkey-first.spec.ts and can complete before the
		// explicit click observed here on supporting Chromium versions.
		const capabilities = PublicKeyCredential.getClientCapabilities?.bind(PublicKeyCredential);
		if (capabilities)
			PublicKeyCredential.getClientCapabilities = async () => ({
				...(await capabilities()),
				immediateGet: false,
			});
		const calls: NativePasskeyCall[] = [];
		Object.assign(window, { nativePasskeyCalls: calls });
		const create = navigator.credentials.create.bind(navigator.credentials);
		const get = navigator.credentials.get.bind(navigator.credentials);
		// Observe the effective options, then call the original native APIs with
		// their unchanged arguments. Chromium still creates and signs every key.
		navigator.credentials.create = (options) => {
			if (options?.publicKey) {
				const publicKey = options.publicKey as PublicKeyCredentialCreationOptions & {
					hints?: string[];
				};
				calls.push({
					kind: "create",
					...(publicKey.hints === undefined ? {} : { hints: publicKey.hints }),
					...(publicKey.rp.id === undefined ? {} : { rpId: publicKey.rp.id }),
					...(publicKey.authenticatorSelection === undefined
						? {}
						: { authenticatorSelection: publicKey.authenticatorSelection }),
				});
			}
			return create(options);
		};
		navigator.credentials.get = (options) => {
			if (options?.publicKey) {
				const publicKey = options.publicKey as PublicKeyCredentialRequestOptions & {
					hints?: string[];
				};
				calls.push({
					kind: "get",
					...(publicKey.hints === undefined ? {} : { hints: publicKey.hints }),
					...(publicKey.rpId === undefined ? {} : { rpId: publicKey.rpId }),
				});
			}
			return get(options);
		};
	});
}

async function nativeOptions(page: Page) {
	return page.evaluate(
		() =>
			(window as typeof window & { nativePasskeyCalls: NativePasskeyCall[] }).nativePasskeyCalls,
	);
}

async function virtualAuthenticator(cdp: CDPSession) {
	return cdp.send("WebAuthn.addVirtualAuthenticator", {
		options: {
			protocol: "ctap2",
			transport: "internal",
			hasResidentKey: true,
			hasUserVerification: true,
			isUserVerified: true,
			automaticPresenceSimulation: true,
		},
	});
}

async function startPlayground() {
	const probe = createServer();
	await new Promise<void>((resolve, reject) => {
		probe.once("error", reject);
		probe.listen(0, "127.0.0.1", resolve);
	});
	const port = (probe.address() as AddressInfo).port;
	await new Promise<void>((resolve, reject) =>
		probe.close((error) => (error ? reject(error) : resolve())),
	);
	const assetOrigin = `http://127.0.0.1:${port}`;
	const child = spawn(
		"just",
		["playground-serve", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
		{
			cwd: fileURLToPath(new URL("../../playground", import.meta.url)),
			detached: true,
			env: {
				...process.env,
				VEGAKEY_PLAYGROUND_NETWORK: "devnet",
				VEGAKEY_API_ORIGIN: "http://127.0.0.1:1",
			},
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	let output = "";
	let spawnError: Error | undefined;
	child.on("error", (error) => {
		spawnError = error;
	});
	for (const stream of [child.stdout, child.stderr])
		stream.on("data", (chunk: Buffer) => {
			output = `${output}${chunk.toString()}`.slice(-20_000);
		});
	async function stop() {
		await stopProcess(child);
	}
	try {
		await expect
			.poll(
				async () => {
					if (spawnError) throw spawnError;
					if (child.exitCode !== null) throw new Error(`Playground fixture exited: ${output}`);
					try {
						return (await fetch(assetOrigin, { signal: AbortSignal.timeout(1_000) })).ok;
					} catch {
						return false;
					}
				},
				{ timeout: 60_000, message: "Isolated playground Vite server should start" },
			)
			.toBe(true);
		return { assetOrigin, stop };
	} catch (error) {
		await stop();
		throw new Error(`Could not start playground fixture. ${output}`, { cause: error });
	}
}

function setup(siblingAssetsOrigin = localOrigin) {
	const data: Record<string, Record<string, unknown>[]> = {
		user: [],
		session: [],
		account: [],
		verification: [],
		passkey: [],
	};
	const codes = new Map<string, string>();
	let emailsSent = 0;
	const config = accountPasskeyConfig(rpID, browserOrigins);
	const raw = betterAuth({
		baseURL: origin,
		secret: "native-browser-passkey-test-secret-at-least-32-bytes",
		database: memoryAdapter(data),
		trustedOrigins: browserOrigins,
		plugins: [
			createAccountPasskeyPlugin(config),
			emailOTP({
				otpLength: 6,
				storeOTP: "hashed",
				sendVerificationOTP: async ({ email: address, otp }: { email: string; otp: string }) => {
					emailsSent += 1;
					codes.set(address, otp);
				},
			}),
		],
		telemetry: { enabled: false },
		logger: { disabled: true },
		rateLimit: { enabled: false },
	});
	const originalHandler = raw.handler.bind(raw);
	const passkeyHandler = createAccountPasskeyHandler(
		config,
		"/api/auth",
		raw.api.getSession.bind(raw.api),
		originalHandler,
	);
	const auth = Object.assign(raw, {
		handler: (request: Request) =>
			new URL(request.url).pathname.startsWith("/api/auth/passkey/")
				? passkeyHandler(request)
				: originalHandler(request),
		lookupEmailAccount: async (address: string) => ({
			exists: data.user!.some((user) => user.email === address),
			hasPassword: false,
		}),
	}) as unknown as VegakeyAuth;
	const dependencies = { apiOrigin, auth, allowedOrigins: browserOrigins };
	let app = createApiServer(dependencies);

	async function routePage(page: Page) {
		await page.route(
			(url) => browserOrigins.includes(url.origin),
			async (route) => {
				const request = route.request();
				const url = new URL(request.url());
				if (!url.pathname.startsWith("/api/")) {
					const assetOrigin = url.origin === siblingOrigin ? siblingAssetsOrigin : localOrigin;
					const response = await route.fetch({ url: `${assetOrigin}${url.pathname}${url.search}` });
					await route.fulfill({ response });
					return;
				}
				// Match the deployed reverse proxy: the API sees its internal URL and
				// receives only the Origin or Referer actually sent by Chromium.
				const requestHeaders = new Headers(await request.allHeaders());
				requestHeaders.delete("host");
				const response = await app.handle(
					new Request(new URL(`${url.pathname}${url.search}`, apiOrigin), {
						method: request.method(),
						headers: requestHeaders,
						...(request.postData() === null ? {} : { body: request.postData()! }),
					}),
				);
				// fulfill's headers object cannot represent repeated Set-Cookie fields.
				// Apply each cookie to Chromium's jar before releasing the response. Keep
				// the wire value encoded and retain scope, expiry and security attributes.
				for (const value of response.headers.getSetCookie()) {
					const [pair, ...parts] = value.split(";").map((part) => part.trim());
					const separator = pair!.indexOf("=");
					const name = pair!.slice(0, separator);
					const attributes = new Map(
						parts.map((part) => {
							const index = part.indexOf("=");
							return index < 0
								? [part.toLowerCase(), ""]
								: [part.slice(0, index).toLowerCase(), part.slice(index + 1)];
						}),
					);
					const domain = attributes.get("domain") ?? url.hostname;
					const path = attributes.get("path") ?? "/";
					const maxAge = attributes.get("max-age");
					const expires =
						maxAge === undefined
							? attributes.has("expires")
								? Date.parse(attributes.get("expires")!) / 1_000
								: -1
							: Date.now() / 1_000 + Number(maxAge);
					if (expires !== -1 && expires <= Date.now() / 1_000) {
						await page.context().clearCookies({ name, domain, path });
						continue;
					}
					const sameSite = attributes.get("samesite")?.toLowerCase();
					await page.context().addCookies([
						{
							name,
							value: pair!.slice(separator + 1),
							domain,
							path,
							expires,
							httpOnly: attributes.has("httponly"),
							secure: attributes.has("secure"),
							sameSite: sameSite === "strict" ? "Strict" : sameSite === "none" ? "None" : "Lax",
						},
					]);
				}
				const headers = new Headers(response.headers);
				headers.delete("set-cookie");
				await route.fulfill({
					status: response.status,
					headers: Object.fromEntries(headers),
					body: Buffer.from(await response.arrayBuffer()),
				});
			},
		);
	}
	return {
		data,
		codes,
		routePage,
		emailsSent: () => emailsSent,
		restartApi: () => {
			app = createApiServer(dependencies);
		},
	};
}

async function accountRequest(
	page: Page,
	requestPath: string,
	payload?: unknown,
	referrerPolicy: ReferrerPolicy = "same-origin",
) {
	return page.evaluate(
		async ({ path, body, policy }) => {
			const response = await fetch(`/api/v1/account/${path}`, {
				credentials: "include",
				referrerPolicy: policy,
				method: body === undefined ? "GET" : "POST",
				...(body === undefined
					? {}
					: {
							headers: { "content-type": "application/json" },
							body: JSON.stringify(body),
						}),
			});
			return { status: response.status, body: await response.json().catch(() => null) };
		},
		{ path: requestPath, body: payload, policy: referrerPolicy },
	);
}

test("Playground email verification enrolls a native passkey and waits for its wallet before completion", async ({
	page,
	browserName,
}) => {
	test.skip(browserName !== "chromium", "CDP virtual authenticators require Chromium");
	test.setTimeout(120_000);
	const playground = await startPlayground();
	let releaseWallet!: () => void;
	const walletReply = new Promise<void>((resolve) => {
		releaseWallet = resolve;
	});
	try {
		const h = setup(playground.assetOrigin);
		await h.routePage(page);
		await observeNativeOptions(page);
		const cdp = await page.context().newCDPSession(page);
		await cdp.send("WebAuthn.enable");
		const authenticator = await virtualAuthenticator(cdp);
		let connected = false;
		let approval: { id: string; challenge: string; origin: string } | undefined;
		const challenge = Buffer.from("first-email-wallet-activation").toString("base64url");
		await page.route(`${siblingOrigin}/api/v1/account/wallet**`, async (route) => {
			const path = new URL(route.request().url()).pathname;
			const key = h.data.passkey![0]!;
			const wallet = key && {
				accountId: key.userId,
				passkeyId: key.id,
				credentialId: key.credentialID,
				programAddress: "fixture-program",
				walletAddress: "fixture-state",
				address: "fixture-vault",
				genesisHash: "fixture-genesis",
				network: "devnet",
				rpId: rpID,
				origins: browserOrigins,
			};
			if (path.endsWith("/connect-options")) {
				expect(route.request().postDataJSON()).toEqual({
					expectedAccountId: key.userId,
					passkeyId: key.id,
				});
				await route.fulfill({
					json: {
						operationId: "first-wallet",
						publicKey: {
							challenge,
							rpId: rpID,
							userVerification: "required",
							allowCredentials: [{ id: key.credentialID, type: "public-key" }],
						},
					},
				});
			} else if (path.endsWith("/connect")) {
				const body = route.request().postDataJSON();
				const client = JSON.parse(
					Buffer.from(body.response.response.clientDataJSON, "base64url").toString(),
				);
				approval = { id: body.response.id, challenge: client.challenge, origin: client.origin };
				expect(approval).toEqual({ id: key.credentialID, challenge, origin: siblingOrigin });
				await walletReply;
				connected = true;
				await route.fulfill({ json: { status: "ready", wallet } });
			} else {
				await route.fulfill({
					json: connected ? { status: "ready", wallet } : { status: "unbound" },
				});
			}
		});
		await page.route("https://api.devnet.solana.com/", async (route) => {
			const request = route.request().postDataJSON();
			expect(["getGenesisHash", "getBalance"]).toContain(request.method);
			await route.fulfill({
				json: {
					jsonrpc: "2.0",
					id: request.id,
					result:
						request.method === "getGenesisHash"
							? "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"
							: { context: { slot: 1 }, value: 0 },
				},
			});
		});
		await page.goto(
			`${siblingOrigin}/?surface=inline&experience=sign-in-review&permission=sol-budget&signing=es256`,
		);
		const launcher = page.locator("[data-vegakey-account-launcher]");
		await launcher.click();
		const surface = page.locator("[data-vegakey-account-surface]");
		const address = "fresh-wallet@example.test";
		await surface.getByRole("textbox", { name: "Email address" }).fill(address);
		await surface.getByRole("button", { name: "Continue with email" }).click();
		await expect(surface.getByLabel("Digit 1", { exact: true })).toBeVisible();
		const otp = h.codes.get(address)!;
		expect(otp).toMatch(/^\d{6}$/);
		for (const [index, digit] of [...otp].entries())
			await surface.getByLabel(`Digit ${index + 1}`, { exact: true }).fill(digit);
		await expect.poll(() => approval).toBeDefined();
		expect(h.emailsSent()).toBe(1);
		expect(h.data.passkey).toHaveLength(1);
		expect((await nativeOptions(page)).map((call) => call.kind)).toEqual(["create", "get"]);
		await expect(surface).toBeVisible();
		await expect(launcher).not.toHaveText("Sign out");
		expect(connected).toBe(false);
		releaseWallet();
		await expect(launcher).toHaveText("Sign out");
		await expect(surface).toHaveCount(0);
		expect(connected).toBe(true);
		expect((await cdp.send("WebAuthn.getCredentials", authenticator)).credentials).toHaveLength(1);
	} finally {
		releaseWallet();
		await playground.stop();
	}
});

test("native email enrollment and passkey sign-in restore the same cookie identity and manage owned credentials", async ({
	page,
	browser,
	browserName,
}) => {
	test.skip(browserName !== "chromium", "CDP virtual authenticators require Chromium");
	const h = setup();
	await h.routePage(page);
	await observeNativeOptions(page);
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("WebAuthn.enable");
	const firstAuthenticator = await virtualAuthenticator(cdp);
	await page.goto(origin);
	expect(await page.evaluate(() => window.isSecureContext)).toBe(true);
	await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
	const noReferrerAuthentication = await accountRequest(
		page,
		"passkey/authentication-options",
		undefined,
		"no-referrer",
	);
	expect(noReferrerAuthentication).toMatchObject({
		status: 403,
		body: { error: { code: "passkey_origin_not_allowed" } },
	});
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	const accountSurface = page.locator("[data-vegakey-account-surface]");
	await accountSurface.getByLabel("Email address", { exact: true }).fill(email);
	await accountSurface.getByRole("button", { name: "Continue with email" }).click();
	await expect(accountSurface.getByRole("heading", { name: "Check your email" })).toBeVisible();
	const otp = h.codes.get(email);
	expect(otp).toMatch(/^\d{6}$/);
	const registrationOptions = page.waitForRequest(
		`${origin}/api/v1/account/passkey/registration-options`,
	);
	for (const [index, digit] of [...otp!].entries())
		await accountSurface.getByLabel(`Digit ${index + 1}`, { exact: true }).fill(digit);
	await expect(page.getByRole("region", { name: "Profile", exact: true })).toContainText(email);
	expect((await nativeOptions(page)).find((call) => call.kind === "create")).toMatchObject({
		rpId: rpID,
		hints: ["client-device"],
		authenticatorSelection: {
			authenticatorAttachment: "platform",
			residentKey: "required",
			userVerification: "required",
		},
	});
	const registrationHeaders = await (await registrationOptions).allHeaders();
	expect(registrationHeaders.origin).toBeUndefined();
	expect(registrationHeaders.referer).toBe(`${origin}/`);
	expect(
		await accountRequest(page, "passkey/registration-options", undefined, "no-referrer"),
	).toMatchObject({ status: 403, body: { error: { code: "passkey_origin_not_allowed" } } });
	expect(h.emailsSent()).toBe(1);
	expect(h.data.user).toHaveLength(1);
	const userId = h.data.user![0]!.id;
	expect(h.data.user![0]).toMatchObject({ email, emailVerified: true });
	expect(h.data.passkey).toHaveLength(1);
	const firstKey = { ...h.data.passkey![0]! };
	expect(firstKey.userId).toBe(userId);
	expect(firstKey.publicKey).toBeTruthy();
	const { credentials } = await cdp.send("WebAuthn.getCredentials", firstAuthenticator);
	expect(credentials).toHaveLength(1);
	expect(credentials[0]).toMatchObject({ rpId: rpID, isResidentCredential: true });
	expect(Buffer.from(credentials[0]!.credentialId, "base64").toString("base64url")).toBe(
		firstKey.credentialID,
	);
	expect(
		(await page.context().cookies(origin)).some((cookie) => cookie.httpOnly && cookie.secure),
	).toBe(true);
	await page.getByRole("button", { name: "Manage passkeys" }).click();
	await expect(page).toHaveURL(`${origin}/wallets`);
	await expect(page.getByRole("region", { name: "Your passkeys" })).toContainText(
		String(firstKey.name ?? "Passkey"),
	);
	expect(await accountRequest(page, "passkeys")).toMatchObject({
		status: 200,
		body: [
			{
				id: firstKey.id,
				name: firstKey.name ?? "Passkey",
				createdAt: (firstKey.createdAt as Date).getTime(),
				lastUsedAt: null,
			},
		],
	});
	await expect(page.getByText("Last use not recorded")).toBeVisible();
	await page
		.getByRole("navigation", { name: "Account", exact: true })
		.getByRole("link", { name: "Account", exact: true })
		.click();

	await page.getByRole("button", { name: "Sign out", exact: true }).click();
	await page
		.getByRole("dialog", { name: "Are you sure you want to sign out?" })
		.getByRole("button", { name: "Sign out", exact: true })
		.click();
	await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
	expect(await accountRequest(page, "session")).toEqual({
		status: 200,
		body: { user: null, expiresAt: null },
	});
	expect(h.data.session).toHaveLength(0);
	expect((await accountRequest(page, "passkeys")).status).toBe(401);
	expect((await accountRequest(page, "passkey/remove", { id: firstKey.id })).status).toBe(401);
	// Serve account portal assets at the trusted sibling as a protocol fixture,
	// not as a substitute for testing the actual playground interface. Reuse the
	// same native credential at both origins without registering another key.
	let previousCounter = credentials[0]!.signCount;
	for (const currentOrigin of [siblingOrigin, origin]) {
		const authenticationStartedAt = Date.now();
		await page.goto(currentOrigin);
		await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
		await page.getByRole("button", { name: "Sign in", exact: true }).click();
		expect(await accountRequest(page, "session")).toEqual({
			status: 200,
			body: { user: null, expiresAt: null },
		});
		const authentication = page.waitForResponse(
			`${currentOrigin}/api/v1/account/passkey/authentication-verify`,
		);
		const authenticationOptions = page.waitForRequest(
			`${currentOrigin}/api/v1/account/passkey/authentication-options`,
		);
		await page
			.getByRole("dialog", { name: "Sign in to Vegakey Account", exact: true })
			.getByRole("button", { name: "Continue with passkey" })
			.click();
		const authenticationHeaders = await (await authenticationOptions).allHeaders();
		expect(authenticationHeaders.origin).toBeUndefined();
		expect(authenticationHeaders.referer).toBe(`${currentOrigin}/`);
		const verified = await authentication;
		expect(verified.status()).toBe(200);
		expect(await verified.json()).toEqual({ verified: true });
		const assertion = verified.request().postDataJSON().response;
		expect(assertion.authenticatorAttachment).toBe("platform");
		expect((await nativeOptions(page)).find((call) => call.kind === "get")).toMatchObject({
			rpId: rpID,
			hints: ["client-device"],
		});
		expect(assertion.id).toBe(firstKey.credentialID);
		expect(assertion.response.signature).toBeTruthy();
		expect(
			JSON.parse(Buffer.from(assertion.response.clientDataJSON, "base64url").toString()),
		).toMatchObject({ type: "webauthn.get", origin: currentOrigin });
		await expect(page.getByRole("region", { name: "Profile", exact: true })).toContainText(email);
		expect(h.emailsSent()).toBe(1);
		expect(h.data.user).toHaveLength(1);
		expect(h.data.passkey).toHaveLength(1);
		const lastUsedAt = (h.data.passkey![0]!.lastUsedAt as Date).getTime();
		expect(lastUsedAt).toBeGreaterThanOrEqual(authenticationStartedAt);
		expect(lastUsedAt).toBeLessThanOrEqual(Date.now());
		expect(await accountRequest(page, "passkeys")).toMatchObject({
			status: 200,
			body: [
				{
					id: firstKey.id,
					lastUsedAt,
					deviceType: "singleDevice",
					backedUp: false,
					transports: ["internal"],
				},
			],
		});
		expect(h.data.session).toHaveLength(1);
		expect(h.data.session![0]!.userId).toBe(userId);
		expect(await accountRequest(page, "session")).toEqual({
			status: 200,
			body: {
				user: { id: userId, email, emailVerified: true, name: "native-passkey" },
				expiresAt: expect.any(Number),
			},
		});
		const signed = await cdp.send("WebAuthn.getCredentials", firstAuthenticator);
		expect(signed.credentials).toHaveLength(1);
		expect(signed.credentials[0]!.signCount).toBeGreaterThan(previousCounter);
		expect(h.data.passkey![0]!.counter).toBe(signed.credentials[0]!.signCount);
		previousCounter = signed.credentials[0]!.signCount;
		if (currentOrigin === siblingOrigin) {
			await page.getByRole("button", { name: "Sign out", exact: true }).click();
			await page
				.getByRole("dialog", { name: "Are you sure you want to sign out?" })
				.getByRole("button", { name: "Sign out", exact: true })
				.click();
			await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
			expect(await accountRequest(page, "session")).toEqual({
				status: 200,
				body: { user: null, expiresAt: null },
			});
			expect(h.data.session).toHaveLength(0);
		}
	}

	// A second genuine OTP session cannot list or remove this user's credential.
	const otherContext = await browser.newContext();
	try {
		const otherPage = await otherContext.newPage();
		await h.routePage(otherPage);
		await otherPage.goto(origin);
		const otherEmail = "other-owner@example.test";
		expect(
			(await accountRequest(otherPage, "start", { email: otherEmail, method: "email-code" }))
				.status,
		).toBe(200);
		expect(
			(
				await accountRequest(otherPage, "verify", {
					email: otherEmail,
					otp: h.codes.get(otherEmail),
				})
			).status,
		).toBe(200);
		expect(await accountRequest(otherPage, "passkeys")).toEqual({ status: 200, body: [] });
		expect(
			(await accountRequest(otherPage, "passkey/remove", { id: firstKey.id })).status,
		).toBeGreaterThanOrEqual(400);
		expect(h.data.passkey).toHaveLength(1);
		expect(h.data.passkey![0]!.userId).toBe(userId);
	} finally {
		await otherContext.close();
	}

	// Use a fresh device for Add passkey so the existing credential's exclusion
	// list does not correctly reject another registration on the first device.
	await cdp.send("WebAuthn.removeVirtualAuthenticator", firstAuthenticator);
	const secondAuthenticator = await virtualAuthenticator(cdp);
	await page.getByRole("button", { name: "Manage passkeys" }).click();
	await expect(page).toHaveURL(`${origin}/wallets`);
	await page.getByRole("button", { name: "Add passkey", exact: true }).click();
	await expect(
		page.getByRole("region", { name: "Your passkeys" }).getByRole("listitem"),
	).toHaveCount(2);
	expect(h.data.passkey).toHaveLength(2);
	expect(h.data.passkey!.every((key) => key.userId === userId)).toBe(true);
	const secondKey = h.data.passkey!.find((key) => key.id !== firstKey.id)!;
	const added = await cdp.send("WebAuthn.getCredentials", secondAuthenticator);
	expect(added.credentials).toHaveLength(1);
	expect(Buffer.from(added.credentials[0]!.credentialId, "base64").toString("base64url")).toBe(
		secondKey.credentialID,
	);
	const settings = page.getByRole("region", { name: "Your passkeys" });
	await expect(settings.getByRole("listitem")).toHaveCount(2);
	for (const remaining of [1, 0]) {
		await settings
			.getByRole("button", { name: /^Remove / })
			.first()
			.click();
		await settings.getByRole("button", { name: "Confirm removal", exact: true }).click();
		await expect(settings.getByRole("listitem")).toHaveCount(remaining);
		expect(h.data.passkey).toHaveLength(remaining);
	}
	await expect(page.getByRole("heading", { name: "No passkeys yet" })).toBeVisible();
	expect(await accountRequest(page, "passkeys")).toMatchObject({ status: 200, body: [] });
	await page
		.getByRole("navigation", { name: "Account", exact: true })
		.getByRole("link", { name: "Account", exact: true })
		.click();
	await page.getByRole("button", { name: "Sign out", exact: true }).click();
	await page
		.getByRole("dialog", { name: "Are you sure you want to sign out?" })
		.getByRole("button", { name: "Sign out", exact: true })
		.click();
	await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	const rejectedSignIn = page.waitForResponse(
		`${origin}/api/v1/account/passkey/authentication-verify`,
	);
	await expect(
		page.getByRole("dialog", { name: "Sign in to Vegakey Account", exact: true }),
	).toBeVisible();
	const signInDialog = page.getByRole("dialog");
	await signInDialog.getByRole("button", { name: "Continue with passkey" }).click();
	expect((await rejectedSignIn).status()).toBeGreaterThanOrEqual(400);
	await expect(signInDialog.getByRole("button", { name: "Continue with passkey" })).toBeEnabled();
	expect(h.data.passkey).toHaveLength(0);
	expect(await accountRequest(page, "session")).toEqual({
		status: 200,
		body: { user: null, expiresAt: null },
	});
});

test("the real playground and account portal reuse one native email credential across their origins", async ({
	page,
	browserName,
}) => {
	test.skip(browserName !== "chromium", "CDP virtual authenticators require Chromium");
	test.setTimeout(120_000);
	const playground = await startPlayground();
	try {
		const h = setup(playground.assetOrigin);
		await h.routePage(page);
		await observeNativeOptions(page);
		// Only the unrelated devnet wallet display is stubbed. Account sessions,
		// registration and signed assertions run through the actual server plugins.
		await page.route("https://api.devnet.solana.com/", async (route) => {
			const request = route.request().postDataJSON();
			expect(["getGenesisHash", "getBalance"]).toContain(request.method);
			await route.fulfill({
				json: {
					jsonrpc: "2.0",
					id: request.id,
					result:
						request.method === "getGenesisHash"
							? "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"
							: { context: { slot: 1 }, value: 0 },
				},
			});
		});
		const cdp = await page.context().newCDPSession(page);
		await cdp.send("WebAuthn.enable");
		const authenticator = await virtualAuthenticator(cdp);
		const playgroundEmail = "playground-native@example.test";
		await page.goto(`${siblingOrigin}/?surface=inline`);
		await expect(page.getByTestId("account-preview-frame")).toBeVisible();
		const launcher = page.locator("[data-vegakey-account-launcher]");
		await launcher.click();
		const dialog = page.getByRole("dialog");
		await dialog.getByRole("textbox", { name: "Email address" }).fill(playgroundEmail);
		await dialog.getByRole("button", { name: "Continue with email" }).click();
		await expect(dialog.getByRole("heading", { name: "Check your email" })).toBeVisible();
		const otp = h.codes.get(playgroundEmail);
		expect(otp).toMatch(/^\d{6}$/);
		for (const [index, digit] of [...otp!].entries())
			await dialog.getByLabel(`Digit ${index + 1}`, { exact: true }).fill(digit);
		await expect(dialog.getByRole("heading", { name: "Authorize this app" })).toBeVisible();
		await expect(dialog.getByText(playgroundEmail, { exact: true })).toBeVisible();
		await expect(dialog.getByLabel("Requested access")).toBeVisible();
		expect((await nativeOptions(page)).filter((call) => call.kind === "create")).toEqual([
			expect.objectContaining({
				rpId: rpID,
				hints: ["client-device"],
				authenticatorSelection: expect.objectContaining({ authenticatorAttachment: "platform" }),
			}),
		]);
		expect(h.data.user).toHaveLength(1);
		expect(h.data.user![0]).toMatchObject({ email: playgroundEmail, emailVerified: true });
		expect(h.data.passkey).toHaveLength(1);
		const key = { ...h.data.passkey![0]! };
		const userId = h.data.user![0]!.id;
		expect(key.userId).toBe(userId);
		const enrolled = await cdp.send("WebAuthn.getCredentials", authenticator);
		expect(enrolled.credentials).toHaveLength(1);
		expect(enrolled.credentials[0]!.rpId).toBe(rpID);
		expect(Buffer.from(enrolled.credentials[0]!.credentialId, "base64").toString("base64url")).toBe(
			key.credentialID,
		);
		await dialog.getByRole("button", { name: "Approve", exact: true }).click();
		await expect(dialog).not.toBeVisible();
		await expect(launcher).toHaveText("Sign out");
		await launcher.click();
		await expect(launcher).toHaveText("Sign in");
		expect(await accountRequest(page, "session")).toEqual({
			status: 200,
			body: { user: null, expiresAt: null },
		});
		expect(h.data.session).toHaveLength(0);

		let previousCounter = enrolled.credentials[0]!.signCount;
		for (const currentOrigin of [origin, siblingOrigin]) {
			await page.goto(
				currentOrigin === siblingOrigin ? `${siblingOrigin}/?surface=inline` : origin,
			);
			if (currentOrigin === siblingOrigin) {
				await expect(page.getByTestId("account-preview-frame")).toBeVisible();
				await launcher.click();
			}
			let passkeyButton = page.getByRole("button", {
				name: "Continue with passkey",
				exact: true,
			});
			if (currentOrigin === origin) {
				await page.getByRole("button", { name: "Sign in", exact: true }).click();
				await expect(
					page.getByRole("dialog", { name: "Sign in to Vegakey Account", exact: true }),
				).toBeVisible();
				passkeyButton = page
					.getByRole("dialog")
					.getByRole("button", { name: "Continue with passkey", exact: true });
			}
			const authentication = page.waitForResponse(
				`${currentOrigin}/api/v1/account/passkey/authentication-verify`,
			);
			await passkeyButton.click();
			const verified = await authentication;
			expect(verified.status()).toBe(200);
			expect(await verified.json()).toEqual({ verified: true });
			const assertion = verified.request().postDataJSON().response;
			expect(assertion.id).toBe(key.credentialID);
			expect(assertion.authenticatorAttachment).toBe("platform");
			expect(
				JSON.parse(Buffer.from(assertion.response.clientDataJSON, "base64url").toString()),
			).toMatchObject({ type: "webauthn.get", origin: currentOrigin });
			expect(await nativeOptions(page)).toEqual([
				expect.objectContaining({ kind: "get", rpId: rpID, hints: ["client-device"] }),
			]);
			expect(h.data.passkey).toHaveLength(1);
			expect(h.data.user).toHaveLength(1);
			expect(h.emailsSent()).toBe(1);
			expect(h.data.session).toHaveLength(1);
			expect(h.data.session![0]!.userId).toBe(userId);
			expect((await accountRequest(page, "session")).body).toMatchObject({
				user: { email: playgroundEmail },
			});
			const signed = await cdp.send("WebAuthn.getCredentials", authenticator);
			expect(signed.credentials).toHaveLength(1);
			expect(signed.credentials[0]!.signCount).toBeGreaterThan(previousCounter);
			expect(h.data.passkey![0]!.counter).toBe(signed.credentials[0]!.signCount);
			previousCounter = signed.credentials[0]!.signCount;
			if (currentOrigin === origin) {
				await expect(page.getByRole("region", { name: "Profile", exact: true })).toContainText(
					playgroundEmail,
				);
				await page.getByRole("button", { name: "Sign out", exact: true }).click();
				await page
					.getByRole("dialog", { name: "Are you sure you want to sign out?" })
					.getByRole("button", { name: "Sign out", exact: true })
					.click();
				await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
			} else {
				await expect(dialog.getByRole("heading", { name: "Authorize this app" })).toBeVisible();
				await expect(dialog.getByText(playgroundEmail, { exact: true })).toBeVisible();
				await expect(dialog.getByLabel("Requested access")).toBeVisible();
				expect(
					await page.evaluate(() => localStorage.getItem("vegakey.playground.passkey-demo.v1")),
				).toBeNull();
				await dialog.getByRole("button", { name: "Approve", exact: true }).click();
				await expect(dialog).not.toBeVisible();
				await expect(launcher).toHaveText("Sign out");
				await launcher.click();
				await expect(launcher).toHaveText("Sign in");
			}
			expect(await accountRequest(page, "session")).toEqual({
				status: 200,
				body: { user: null, expiresAt: null },
			});
			expect(h.data.session).toHaveLength(0);
			// Review approval must not fall through to the playground's local demo
			// ceremony or create a second key after cookie identity is confirmed.
			expect(await nativeOptions(page)).toHaveLength(1);
			const afterApproval = await cdp.send("WebAuthn.getCredentials", authenticator);
			expect(afterApproval.credentials).toHaveLength(1);
			expect(afterApproval.credentials[0]!.signCount).toBe(previousCounter);
			expect(h.data.passkey).toHaveLength(1);
		}

		// Returning email sign-in must use its verified cookie identity without
		// offering registration of the credential already held by this device.
		for (const currentOrigin of [origin, siblingOrigin]) {
			// Preserve auth records across an API restart while resetting its
			// in-memory resend cooldown, so this test need not wait 30 seconds.
			h.restartApi();
			await page.goto(
				currentOrigin === siblingOrigin ? `${siblingOrigin}/?surface=inline` : origin,
			);
			if (currentOrigin === siblingOrigin) {
				await expect(page.getByTestId("account-preview-frame")).toBeVisible();
				await launcher.click();
			}
			await page.getByRole("textbox", { name: "Email address" }).fill(playgroundEmail);
			await page.getByRole("button", { name: "Continue with email" }).click();
			await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
			const returningCode = h.codes.get(playgroundEmail)!;
			for (const [index, digit] of [...returningCode].entries())
				await page.getByLabel(`Digit ${index + 1}`, { exact: true }).fill(digit);
			if (currentOrigin === origin) {
				await expect(page.getByRole("region", { name: "Profile", exact: true })).toContainText(
					playgroundEmail,
				);
			} else {
				await expect(dialog.getByRole("heading", { name: "Authorize this app" })).toBeVisible();
				await expect(dialog.getByText(playgroundEmail, { exact: true })).toBeVisible();
				await expect(dialog.getByRole("button", { name: "Approve", exact: true })).toBeEnabled();
				await expect(dialog.getByRole("button", { name: "Deny", exact: true })).toBeEnabled();
			}
			expect(await nativeOptions(page)).toEqual([]);
			expect(h.data.user).toHaveLength(1);
			expect(h.data.passkey).toHaveLength(1);
			expect((await cdp.send("WebAuthn.getCredentials", authenticator)).credentials).toHaveLength(
				1,
			);
			expect((await accountRequest(page, "session")).body).toMatchObject({
				user: { id: userId, email: playgroundEmail },
			});
			if (currentOrigin === origin) {
				// Confirm the native failure that the old unconditional enrollment
				// caused, using the real server exclusion list and authenticator.
				const duplicateOptions = await accountRequest(page, "passkey/registration-options");
				expect(duplicateOptions.status).toBe(200);
				const duplicateError = await page.evaluate(async (options) => {
					try {
						await navigator.credentials.create({
							publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(
								options as PublicKeyCredentialCreationOptionsJSON,
							),
						});
						return null;
					} catch (error) {
						return (error as DOMException).name;
					}
				}, duplicateOptions.body);
				expect(duplicateError).toBe("InvalidStateError");
				await page.getByRole("button", { name: "Sign out", exact: true }).click();
				await page
					.getByRole("dialog", { name: "Are you sure you want to sign out?" })
					.getByRole("button", { name: "Sign out", exact: true })
					.click();
				await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
			} else {
				await dialog.getByRole("button", { name: "Approve", exact: true }).click();
				await expect(dialog).not.toBeVisible();
				await launcher.click();
				await expect(launcher).toHaveText("Sign in");
			}
			expect(h.data.passkey).toHaveLength(1);
		}
	} finally {
		await playground.stop();
	}
});
