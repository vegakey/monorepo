import { enrollFixturePasskey } from "./passkey-fixture";
import { createRequire } from "node:module";
import { expect, test, type Page } from "@playwright/test";
import type { VegakeyAuth } from "../../../packages/server-runtime/src/api/auth/auth";
import {
	accountPasskeyConfig,
	createAccountPasskeyHandler,
	createAccountPasskeyPlugin,
} from "../../../packages/server-runtime/src/api/auth/passkeys";
import { createAccountPasskeySignupPlugin } from "../../../packages/server-runtime/src/api/auth/passkey-signup";
import { createMemoryAccountPasskeySignupStore } from "../../../packages/server-runtime/test/api/passkey-fixture";
import { createApiServer } from "../../../packages/server-runtime/src/api/server";

const origin = "https://account.example.test";
const sourcePath = (path: string) => JSON.stringify(new URL(path, import.meta.url).pathname);
const localOrigin = `http://127.0.0.1:${process.env.ACCOUNT_E2E_PORT ?? "4299"}`;
const root = "/api/v1/account";
const runtimeRequire = createRequire(
	new URL("../../../packages/server-runtime/package.json", import.meta.url),
);

// Only HTTP transport and database storage are in-process. Better Auth, the account
// handler, browser cookie jar and native WebAuthn verification are the real paths.
async function setup(page: Page, walletReady = true) {
	const { betterAuth } = await import(runtimeRequire.resolve("better-auth"));
	const { memoryAdapter } = await import(runtimeRequire.resolve("better-auth/adapters/memory"));
	const data: Record<string, Record<string, unknown>[]> = {
		user: [],
		session: [],
		account: [],
		verification: [],
		passkey: [],
	};
	const config = accountPasskeyConfig("account.example.test", [origin]);
	const raw = betterAuth({
		baseURL: origin,
		secret: "browser-passkey-integration-secret-at-least-32-bytes",
		database: memoryAdapter(data),
		trustedOrigins: [origin],
		plugins: [
			createAccountPasskeyPlugin(config),
			createAccountPasskeySignupPlugin(config, createMemoryAccountPasskeySignupStore(data)),
		],
		telemetry: { enabled: false },
		logger: { disabled: true },
		rateLimit: { enabled: false },
	});
	const original = raw.handler.bind(raw);
	const passkeys = createAccountPasskeyHandler(
		config,
		"/api/auth",
		raw.api.getSession.bind(raw.api),
		original,
	);
	const auth = Object.assign(raw, {
		handler: (request: Request) =>
			new URL(request.url).pathname.startsWith("/api/auth/passkey/")
				? passkeys(request)
				: original(request),
	}) as unknown as VegakeyAuth;
	const app = createApiServer({ apiOrigin: origin, auth, allowedOrigins: [origin] });
	const requests: {
		path: string;
		body: unknown;
		status: number;
		headers: Record<string, string>;
	}[] = [];
	await page.route(`${origin}/**`, async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		// This suite verifies native identity ceremonies without an on-chain runtime.
		// Supply an already-ready wallet so explicit signup can finish its host step.
		if (url.pathname === `${root}/wallet`) {
			if (!walletReady) {
				await route.fulfill({
					status: 503,
					json: { error: { message: "Fixture wallet unavailable" } },
				});
				return;
			}
			const key = data.passkey![0];
			await route.fulfill({
				json: key
					? {
							status: "ready",
							wallet: {
								accountId: key.userId,
								passkeyId: key.id,
								credentialId: key.credentialID,
								programAddress: "fixture-program",
								walletAddress: "fixture-wallet",
								address: "fixture-vault",
								genesisHash: "fixture-genesis",
								network: "devnet",
								origins: [origin],
								rpId: "account.example.test",
							},
						}
					: { status: "unbound" },
			});
			return;
		}
		if (url.pathname.startsWith("/api/")) {
			const response = await app.handle(
				new Request(url, {
					method: request.method(),
					headers: await request.allHeaders(),
					...(request.postData() === null ? {} : { body: request.postData()! }),
				}),
			);
			requests.push({
				path: url.pathname,
				body: request.postDataJSON(),
				status: response.status,
				headers: await request.allHeaders(),
			});
			const headers = Object.fromEntries(response.headers);
			const cookies = response.headers.getSetCookie();
			if (cookies.length) headers["set-cookie"] = cookies.join("\n");
			await route.fulfill({
				status: response.status,
				headers,
				body: Buffer.from(await response.arrayBuffer()),
			});
			return;
		}
		await route.fulfill({
			response: await route.fetch({ url: `${localOrigin}${url.pathname}${url.search}` }),
		});
	});
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("WebAuthn.enable");
	const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
		options: {
			protocol: "ctap2",
			transport: "internal",
			hasResidentKey: true,
			hasUserVerification: true,
			isUserVerified: true,
			automaticPresenceSimulation: true,
		},
	});
	async function session() {
		return page.evaluate(
			async (path) => (await fetch(path, { credentials: "include" })).json(),
			`${root}/session`,
		);
	}
	async function call(endpoint: string, payload?: unknown) {
		return page.evaluate(
			async ({ path, body }) => {
				const response = await fetch(path, {
					credentials: "include",
					method: body === undefined ? "GET" : "POST",
					...(body === undefined
						? {}
						: { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
				});
				return { status: response.status, body: await response.json() };
			},
			{ path: `${root}/${endpoint}`, body: payload },
		);
	}
	return { data, requests, cdp, authenticatorId, session, call, app };
}

test("existing native passkey authenticates a cookie account that survives reload and returning sign-in", async ({
	page,
	browserName,
}) => {
	test.skip(browserName !== "chromium", "CDP virtual authenticators require Chromium");
	const h = await setup(page);
	await page.goto(origin);
	// Let the initial mount effects finish without Playwright's JavaScript
	// evaluation granting transient activation to this direct-navigation case.
	const entry = await h.cdp.send("Runtime.evaluate", {
		expression: `new Promise(resolve => {
			const ready = () => [...document.querySelectorAll('button')].some(button => button.textContent?.trim() === 'Sign in')
				? requestAnimationFrame(() => requestAnimationFrame(() => resolve(navigator.userActivation.isActive)))
				: requestAnimationFrame(ready);
			ready();
		})`,
		awaitPromise: true,
		userGesture: false,
		returnByValue: true,
	});
	expect(entry.result.value).toBe(false);
	expect(h.data.user).toHaveLength(0);
	expect(h.data.session).toHaveLength(0);
	const launcher = page.getByRole("button", { name: "Sign in", exact: true });
	await expect(launcher).toBeVisible();
	await expect(page.locator("[data-vegakey-account-surface]")).toHaveCount(0);
	await launcher.click();
	const namedDialog = page.getByRole("dialog", { name: "Sign in to Vegakey Account", exact: true });
	await expect(namedDialog).toBeVisible();
	const dialog = page.getByRole("dialog");
	const continueButton = dialog.getByRole("button", { name: "Continue with passkey", exact: true });
	await expect(continueButton).toHaveCount(1);
	await expect(
		page.getByRole("button", { name: "Create account with passkey", exact: true }),
	).toHaveCount(0);
	await expect(
		dialog.getByRole("button", { name: "Use an existing passkey", exact: true }),
	).toHaveCount(0);
	await expect(
		dialog.getByRole("button", { name: "Create a new account", exact: true }),
	).toHaveCount(0);
	await continueButton.click();
	// The empty authenticator rejects get(). Retrying Continue never enrolls a credential.
	const setupButton = page.getByRole("button", { name: "Create a new account", exact: true });
	await expect(setupButton).toHaveCount(0);
	await expect(continueButton).toHaveCount(1);
	await expect(page.getByText("Set up a passkey", { exact: true })).toHaveCount(0);
	expect(await page.evaluate(() => window.isSecureContext)).toBe(true);
	expect((await h.session()).user).toBeNull();
	expect(
		h.requests.some((request) => request.path === `${root}/passkey/authentication-options`),
	).toBe(true);
	expect(h.requests.some((request) => request.path.includes("signup"))).toBe(false);
	expect(h.data.user).toHaveLength(0);
	expect(h.data.session).toHaveLength(0);
	expect(h.data.passkey).toHaveLength(0);
	const emptyDevice = await h.cdp.send("WebAuthn.getCredentials", {
		authenticatorId: h.authenticatorId,
	});
	expect(emptyDevice.credentials).toHaveLength(0);
	await continueButton.click();
	await expect(setupButton).toHaveCount(0);
	expect(h.requests.filter((request) => request.path.includes("signup"))).toHaveLength(0);
	expect(h.data.passkey).toHaveLength(0);
	await enrollFixturePasskey(page);
	await page.reload();
	await expect(page.getByRole("heading", { name: "Your account", exact: true })).toBeVisible();
	const first = await h.session();
	expect(first.user).toMatchObject({ id: expect.any(String), email: null, emailVerified: false });
	expect(h.data.user).toHaveLength(1);
	expect(h.data.passkey).toHaveLength(1);
	expect(h.data.passkey![0]!.userId).toBe(first.user.id);
	expect(
		h.requests.filter((r) =>
			["start", "verify", "password"].some((p) => r.path === `${root}/${p}`),
		),
	).toEqual([]);
	const cookies = await page.context().cookies(origin);
	const cookie = cookies.find((item) => item.name.endsWith("session_token"));
	expect(cookie).toMatchObject({ secure: true, httpOnly: true });
	expect(decodeURIComponent(cookie!.value)).not.toBe(h.data.session![0]!.token);
	const signup = h.requests.find((r) => r.path === `${root}/passkey/signup-verify`)!;
	expect(signup.status).toBe(200);
	expect(signup.body).toMatchObject({
		response: {
			type: "public-key",
			response: { clientDataJSON: expect.any(String), attestationObject: expect.any(String) },
		},
	});
	await page.reload();
	await expect(page.getByRole("heading", { name: "Your account", exact: true })).toBeVisible();
	expect((await h.session()).user).toEqual(first.user);
	await page.getByRole("button", { name: "Sign out", exact: true }).click();
	await page
		.getByRole("dialog", { name: "Are you sure you want to sign out?" })
		.getByRole("button", { name: "Sign out", exact: true })
		.click();
	await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	const returningDialog = page.getByRole("dialog", {
		name: "Sign in to Vegakey Account",
		exact: true,
	});
	await expect(
		returningDialog.getByRole("button", { name: "Continue with passkey", exact: true }),
	).toBeEnabled();
	await expect(
		returningDialog.getByRole("button", { name: "Use an existing passkey", exact: true }),
	).toHaveCount(0);
	await expect(
		returningDialog.getByRole("button", { name: "Create a new account", exact: true }),
	).toHaveCount(0);
	expect((await h.session()).user).toBeNull();
	expect(h.data.session).toHaveLength(0);
	await page.reload();
	const accountHeading = page.getByRole("heading", { name: "Your account", exact: true });
	await expect
		.poll(async () => (await accountHeading.isVisible()) || (await launcher.isVisible()))
		.toBe(true);
	if (!(await accountHeading.isVisible())) {
		await launcher.click();
		const restoredDialog = page.getByRole("dialog", {
			name: "Sign in to Vegakey Account",
			exact: true,
		});
		await expect(
			restoredDialog.getByRole("button", { name: "Continue with passkey" }),
		).toBeEnabled();
		await page
			.getByRole("dialog")
			.getByRole("button", { name: "Continue with passkey", exact: true })
			.click();
	}
	await expect(accountHeading).toBeVisible();
	expect((await h.session()).user).toEqual(first.user);
	expect(h.data.user).toHaveLength(1);
	const assertion = h.requests.find((r) => r.path === `${root}/passkey/authentication-verify`)!;
	expect(assertion.status).toBe(200);
	expect(assertion.body).toMatchObject({
		response: {
			response: { signature: expect.any(String), authenticatorData: expect.any(String) },
		},
	});
	const sessionCount = h.data.session!.length;
	const assertionReplay = await h.app.handle(
		new Request(`${origin}${assertion.path}`, {
			method: "POST",
			headers: assertion.headers,
			body: JSON.stringify(assertion.body),
		}),
	);
	expect(assertionReplay.status).toBeGreaterThanOrEqual(400);
	expect(h.data.session).toHaveLength(sessionCount);
	const credentials = await h.cdp.send("WebAuthn.getCredentials", {
		authenticatorId: h.authenticatorId,
	});
	const createdDate = new Date(String(h.data.user![0]!.createdAt)).toISOString().slice(0, 10);
	expect(first.user.name).toMatch(/^([A-Z][a-z]+){3}$/);
	expect(credentials.credentials[0]).toMatchObject({
		rpId: "account.example.test",
		isResidentCredential: true,
		userName: `Vegakey · ${first.user.name} · ${createdDate}`,
		userDisplayName: `Vegakey · ${first.user.name} · ${createdDate}`,
	});
	expect(credentials.credentials[0]!.signCount).toBeGreaterThan(0);
	await page.getByRole("button", { name: "Manage passkeys" }).click();
	await expect(page).toHaveURL(`${origin}/wallets`);
	await expect(page.getByRole("heading", { name: "Wallets", exact: true })).toBeVisible();
	// A second device avoids the first credential's excludeCredentials entry.
	await h.cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: h.authenticatorId });
	await h.cdp.send("WebAuthn.addVirtualAuthenticator", {
		options: {
			protocol: "ctap2",
			transport: "internal",
			hasResidentKey: true,
			hasUserVerification: true,
			isUserVerified: true,
			automaticPresenceSimulation: true,
		},
	});
	await page.getByRole("button", { name: "Add passkey", exact: true }).click();
	await expect.poll(() => h.data.passkey!.length).toBe(2);
	expect(h.data.passkey!.every((key) => key.userId === first.user.id)).toBe(true);
	const listed = await h.call("passkeys");
	expect(listed.status).toBe(200);
	expect(listed.body).toHaveLength(2);
	await page.reload();
	await expect(page.getByRole("heading", { name: "Wallets", exact: true })).toBeVisible();
	await expect(page.getByRole("button", { name: /^Remove / })).toHaveCount(0);
	// No on-chain credential binding exists in this fixture. Neither UI nor a
	// direct cookie-only request may delete account credentials.
	expect(listed.body.every((key: { removable?: boolean }) => key.removable === false)).toBe(true);
	const removal = await h.call("passkey/remove", { id: h.data.passkey![0]!.id });
	expect(removal.status).toBeGreaterThanOrEqual(400);
	expect(h.data.passkey).toHaveLength(2);
	expect((await h.session()).user).toEqual(first.user);
	// Reusing the original native attestation cannot create another user or session.
	const finalSessionCount = h.data.session!.length;
	const replay = await h.app.handle(
		new Request(`${origin}${root}/passkey/signup-verify`, {
			method: "POST",
			headers: signup.headers,
			body: JSON.stringify(signup.body),
		}),
	);
	expect(replay.status).toBeGreaterThanOrEqual(400);
	const wrongOrigin = await h.app.handle(
		new Request(`${origin}${root}/passkey/signup-verify`, {
			method: "POST",
			headers: { ...signup.headers, origin: "https://attacker.example.test" },
			body: JSON.stringify(signup.body),
		}),
	);
	expect(wrongOrigin.status).toBe(403);
	expect(h.data.user).toHaveLength(1);
	expect(h.data.session).toHaveLength(finalSessionCount);
});

test("a rejected saved credential reports its error and retries sign-in without creating an account", async ({
	page,
	browserName,
}) => {
	test.skip(browserName !== "chromium", "CDP virtual authenticators require Chromium");
	const h = await setup(page);
	await page.goto(origin);
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	const namedDialog = page.getByRole("dialog", { name: "Sign in to Vegakey Account", exact: true });
	await expect(namedDialog).toBeVisible();
	const dialog = page.getByRole("dialog");
	const returning = dialog.getByRole("button", { name: "Continue with passkey", exact: true });
	const create = dialog.getByRole("button", { name: "Create a new account", exact: true });
	await expect(returning).toBeEnabled();
	await expect(create).toHaveCount(0);
	await expect(
		dialog.getByRole("button", { name: "Use an existing passkey", exact: true }),
	).toHaveCount(0);
	await enrollFixturePasskey(page);
	await page.reload();
	await expect(page.getByRole("heading", { name: "Your account", exact: true })).toBeVisible();
	const identity = (await h.session()).user;
	await page.getByRole("button", { name: "Sign out", exact: true }).click();
	await page
		.getByRole("dialog", { name: "Are you sure you want to sign out?" })
		.getByRole("button", { name: "Sign out", exact: true })
		.click();
	await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	await expect(returning).toBeEnabled();
	// Keep the saved credential in the real authenticator while its server row is
	// unavailable, reproducing a chooser selection the server cannot authenticate.
	const credential = h.data.passkey!.pop()!;
	const before = h.requests.length;
	for (let attempt = 0; attempt < 2; attempt += 1) {
		await returning.click();
		await expect(page.getByRole("alert")).toHaveText(
			"The account service could not complete your passkey request. Try again.",
		);
		await expect(returning).toBeEnabled();
		await expect(create).toHaveCount(0);
	}
	expect(h.requests.slice(before).some((request) => request.path.includes("signup"))).toBe(false);
	expect(h.data.user).toHaveLength(1);
	expect(h.data.passkey).toHaveLength(0);
	const saved = await h.cdp.send("WebAuthn.getCredentials", {
		authenticatorId: h.authenticatorId,
	});
	expect(saved.credentials).toHaveLength(1);
	h.data.passkey!.push(credential);
	await returning.click();
	await expect(page.getByRole("heading", { name: "Your account", exact: true })).toBeVisible();
	expect((await h.session()).user).toEqual(identity);
	expect(h.data.user).toHaveLength(1);
	expect(h.data.passkey).toHaveLength(1);
});

test("native Immediate UI helper preserves unknown entry and authenticates an enrolled cookie account", async ({
	page,
	browserName,
}) => {
	test.skip(browserName !== "chromium", "CDP virtual authenticators require Chromium");
	const h = await setup(page);
	const { build } = await import("vite");
	const bundle = await build({
		configFile: false,
		logLevel: "silent",
		plugins: [
			{
				name: "native-account-immediate-fixture",
				resolveId: (id) =>
					id.endsWith("native-account-immediate-fixture")
						? "\0native-account-immediate-fixture"
						: null,
				load: (id) =>
					id === "\0native-account-immediate-fixture"
						? `
				export { tryImmediateAccountPasskeySignIn } from ${JSON.stringify(new URL("../../../packages/widget/src/email-passkey-sign-in.ts", import.meta.url).pathname)};
				export { createPasskeyAccount } from ${JSON.stringify(new URL("../../../packages/widget/src/passkey-account.ts", import.meta.url).pathname)};
				export { restoreRememberedAccount } from ${sourcePath("../../../packages/widget/src/account-hint.ts")};
			`
						: null,
			},
		],
		build: {
			write: false,
			minify: false,
			lib: {
				entry: "native-account-immediate-fixture",
				formats: ["iife"],
				name: "NativeAccountProbe",
			},
		},
	});
	const output = Array.isArray(bundle) ? bundle[0]! : bundle;
	if (!("output" in output)) throw new Error("Expected the native helper fixture bundle.");
	const script = output.output.find((chunk) => chunk.type === "chunk");
	if (!script || !("code" in script)) throw new Error("Expected native helper fixture JavaScript.");
	await page.route(`${origin}/native-immediate-fixture`, (route) =>
		route.fulfill({
			contentType: "text/html",
			body: `<html><button id="immediate">Try native immediate sign-in</button>
			<button id="enroll">Create native fixture account</button><button id="history">Read remembered account</button><output></output>
			<script>${script.code}</script><script>
			async function run(kind) {
				const output = document.querySelector('output');
				output.textContent = 'pending';
				try {
					const options = { signal: new AbortController().signal };
					const result = kind === 'enroll'
						? { status: 'created', user: await NativeAccountProbe.createPasskeyAccount(options) }
						: await NativeAccountProbe.tryImmediateAccountPasskeySignIn(options);
					output.textContent = JSON.stringify(result);
				} catch (error) { output.textContent = JSON.stringify({status:'error',name:error.name,message:error.message}); }
			}
			document.querySelector('#immediate').onclick = () => run('immediate');
			document.querySelector('#enroll').onclick = () => run('enroll');
			document.querySelector('#history').onclick = async () => { document.querySelector('output').textContent = JSON.stringify({ remembered: await NativeAccountProbe.restoreRememberedAccount() }); };
			// This fresh document has no transient activation. It must stay unknown
			// without obtaining a challenge or opening a native credential request.
			void run('immediate');
			</script></html>`,
		}),
	);
	await page.goto(`${origin}/native-immediate-fixture`);
	const result = page.locator("output");
	await expect(result).toHaveText(JSON.stringify({ status: "unsupported" }));
	expect(h.requests).toHaveLength(0);
	const capabilities = await page.evaluate(() => PublicKeyCredential.getClientCapabilities());
	test.skip(
		capabilities.immediateGet !== true,
		"Installed browser does not support native Immediate UI",
	);
	await page.getByRole("button", { name: "Try native immediate sign-in" }).click();
	await expect(result).toHaveText(JSON.stringify({ status: "not-completed" }));
	expect(
		h.requests.some((request) => request.path === `${root}/passkey/authentication-options`),
	).toBe(true);
	expect(h.requests.some((request) => request.path.includes("signup"))).toBe(false);
	expect(h.data.user).toHaveLength(0);
	expect(h.data.session).toHaveLength(0);
	await page.getByRole("button", { name: "Create native fixture account" }).click();
	await expect(result).toContainText('"status":"created"');
	const identity = (await h.session()).user;
	expect(identity).toMatchObject({ id: expect.any(String), email: null });
	expect((await h.call("sign-out", {})).status).toBe(200);
	expect((await h.session()).user).toBeNull();
	// Clear the legacy passkey hint. Reload must recover history from IndexedDB
	// while the cookie account stays signed out and no ceremony runs on entry.
	await page.evaluate(() => localStorage.clear());
	const beforeReload = h.requests.length;
	await page.reload();
	await expect(result).toHaveText(JSON.stringify({ status: "unsupported" }));
	await page.getByRole("button", { name: "Read remembered account" }).click();
	await expect(result).toHaveText(JSON.stringify({ remembered: true }));
	expect(h.requests).toHaveLength(beforeReload);
	expect((await h.session()).user).toBeNull();
	await page.getByRole("button", { name: "Try native immediate sign-in" }).click();
	await expect(result).toHaveText(
		JSON.stringify({
			status: "authenticated",
			user: { ...identity, sessionExpiresAt: (await h.session()).expiresAt },
		}),
	);
	expect((await h.session()).user).toEqual(identity);
	expect(h.data.user).toHaveLength(1);
	const assertion = h.requests.find(
		(request) => request.path === `${root}/passkey/authentication-verify`,
	);
	expect(assertion?.status).toBe(200);
	const device = await h.cdp.send("WebAuthn.getCredentials", {
		authenticatorId: h.authenticatorId,
	});
	expect(device.credentials[0]!.signCount).toBeGreaterThan(0);
});

test("StrictMode account surface uses native Immediate UI only for explicit Continue", async ({
	page,
	browserName,
}) => {
	test.skip(browserName !== "chromium", "CDP virtual authenticators require Chromium");
	const pageErrors: string[] = [];
	page.on("pageerror", (error) => pageErrors.push(error.message));
	const h = await setup(page);
	const { build } = await import("vite");
	const bundle = await build({
		configFile: new URL("../vite.config.ts", import.meta.url).pathname,
		logLevel: "silent",
		// Effect replay is a development React behavior. The witness below proves
		// setup/cleanup/setup actually ran, rather than relying on StrictMode's name.
		define: { "process.env.NODE_ENV": JSON.stringify("development") },
		plugins: [
			{
				name: "native-strict-surface-fixture",
				resolveId: (id) =>
					id.endsWith("native-strict-surface-fixture") ? "\0native-strict-surface-fixture" : null,
				load: (id) =>
					id === "\0native-strict-surface-fixture"
						? `
				import React, { StrictMode, useEffect } from 'react';
				import { createRoot } from 'react-dom/client';
				import { VegakeyAccountSurface } from ${sourcePath("../../../packages/widget/src/accounts.tsx")};
				import { createPlaygroundEmailAuth } from ${sourcePath("../../playground/src/account-email-auth.ts")};
				import ${sourcePath("../../../packages/design-system/styles.css")};
				const signedOut = { status: 'signed-out', session: null };
				const forbidden = async () => { throw new Error('Cookie authentication must not invoke a wallet provider'); };
				const client = { getState: () => signedOut, subscribe: () => () => {},
					signIn: forbidden, createAccount: forbidden, signOut: forbidden,
					close() {}, listAgentGrants: forbidden, grantAgentAccess: forbidden, revokeAgentAccess: forbidden };
				const actual = createPlaygroundEmailAuth();
				let root;
				let metrics;
				function publish() { document.querySelector('#metrics').textContent = JSON.stringify(metrics); }
				const adapter = { ...actual,
					async tryImmediateSignIn(input) { metrics.immediate++; metrics.activation = navigator.userActivation.isActive; publish();
						const result = await actual.tryImmediateSignIn(input); metrics.result = result.status; publish(); return result; },
					signInWithPasskey(input) { metrics.ordinary++; publish(); return actual.signInWithPasskey(input); },
					createAccountWithPasskey(input) { metrics.create++; publish(); return actual.createAccountWithPasskey(input); }
				};
				function Witness() { useEffect(() => { metrics.setups++; publish(); return () => { metrics.cleanups++; publish(); }; }, []); return null; }
				document.querySelector('#launch').onclick = () => {
					if (root) throw new Error('Close the existing surface first');
					metrics = { setups: 0, cleanups: 0, immediate: 0, ordinary: 0, create: 0 };
					publish();
					root = createRoot(document.querySelector('#surface'));
					root.render(React.createElement(StrictMode, null,
						React.createElement(Witness), React.createElement(VegakeyAccountSurface, {
							client, emailAuth: adapter, emailEnabled: false, requestedPermissions: [],
							requestingOrigin: location.origin, requestingAppName: 'Native StrictMode application',
							onApproveSignIn: forbidden,
						})));
				};
				document.querySelector('#close').onclick = async () => {
					root.unmount(); root = undefined; await actual.signOut();
					document.querySelector('#closed').textContent = 'signed-out';
				};
			`
						: null,
			},
		],
		build: {
			write: false,
			minify: false,
			lib: {
				entry: "native-strict-surface-fixture",
				formats: ["iife"],
				name: "NativeStrictSurface",
			},
		},
	});
	const output = Array.isArray(bundle) ? bundle[0]! : bundle;
	if (!("output" in output)) throw new Error("Expected the StrictMode surface fixture bundle.");
	const script = output.output.find((chunk) => chunk.type === "chunk");
	if (!script || !("code" in script)) throw new Error("Expected StrictMode surface JavaScript.");
	const css = output.output
		.filter((chunk) => chunk.type === "asset" && chunk.fileName.endsWith(".css"))
		.map((chunk) => ("source" in chunk ? String(chunk.source) : ""))
		.join("\n");
	await page.route(`${origin}/native-strict-surface`, (route) =>
		route.fulfill({
			contentType: "text/html",
			body: `<html><head><style>${css}</style></head><body data-vegakey-design-system>
			<button id="launch">Launch account surface</button><button id="close">Close and sign out</button>
			<output id="closed"></output><pre id="metrics"></pre><div id="surface"></div>
			<script>window.process = { env: { NODE_ENV: "development" } };</script><script>${script.code}</script></body></html>`,
		}),
	);
	await page.goto(`${origin}/native-strict-surface`);
	const capabilities = await page.evaluate(() => PublicKeyCredential.getClientCapabilities());
	test.skip(
		capabilities.immediateGet !== true,
		"Installed browser does not support native Immediate UI",
	);
	const metrics = async () => JSON.parse(await page.locator("#metrics").innerText());
	await page.getByRole("button", { name: "Launch account surface" }).click();
	await expect(
		page.getByRole("button", { name: "Continue with passkey", exact: true }),
		pageErrors.join("; "),
	).toBeEnabled();
	await expect(
		page.getByRole("button", { name: "Use an existing passkey", exact: true }),
	).toHaveCount(0);
	await expect
		.poll(metrics)
		.toMatchObject({ setups: 2, cleanups: 1, immediate: 0, ordinary: 0, create: 0 });
	await expect(page.getByRole("button", { name: "Create a new account", exact: true })).toHaveCount(
		0,
	);
	expect(h.requests.some((request) => request.path.includes("authentication-options"))).toBe(false);
	await page.getByRole("button", { name: "Continue with passkey", exact: true }).click();
	await expect(
		page.getByRole("button", { name: "Continue with passkey", exact: true }),
	).toBeEnabled();
	await expect.poll(metrics).toMatchObject({
		setups: 2,
		cleanups: 1,
		immediate: 1,
		ordinary: 1,
		create: 0,
		activation: true,
		result: "not-completed",
	});
	expect(
		h.requests.filter((request) => request.path === `${root}/passkey/authentication-options`),
	).toHaveLength(2);
	expect(
		h.requests.some(
			(request) =>
				request.path.includes("signup") || request.path.endsWith("authentication-verify"),
		),
	).toBe(false);
	expect(h.data.user).toHaveLength(0);
	await enrollFixturePasskey(page);
	const identity = (await h.session()).user;
	expect(identity).toMatchObject({ id: expect.any(String), email: null });
	expect(await metrics()).toMatchObject({ immediate: 1, ordinary: 1, create: 0 });
	expect(h.data.user).toHaveLength(1);
	await page.getByRole("button", { name: "Close and sign out" }).click();
	await expect(page.locator("#closed")).toHaveText("signed-out");
	expect((await h.session()).user).toBeNull();
	expect(h.data.session).toHaveLength(0);
	const previousRequests = h.requests.length;
	await page.getByRole("button", { name: "Launch account surface" }).click();
	await expect(
		page.getByRole("button", { name: "Use an existing passkey", exact: true }),
	).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Create a new account", exact: true })).toHaveCount(
		0,
	);
	await page.getByRole("button", { name: "Continue with passkey", exact: true }).click();
	await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
	expect(await metrics()).toMatchObject({
		setups: 2,
		cleanups: 1,
		immediate: 1,
		ordinary: 0,
		create: 0,
		activation: true,
		result: "authenticated",
	});
	expect((await h.session()).user).toEqual(identity);
	expect(h.data.user).toHaveLength(1);
	const returning = h.requests.slice(previousRequests);
	expect(
		returning.filter((request) => request.path === `${root}/passkey/authentication-verify`),
	).toHaveLength(1);
	expect(returning.some((request) => request.path.includes("signup"))).toBe(false);
});

test("passkey authentication stays independent of unavailable wallet setup", async ({
	page,
	browserName,
}) => {
	test.skip(browserName !== "chromium", "CDP virtual authenticators require Chromium");
	const h = await setup(page);
	await page.goto(origin);
	await enrollFixturePasskey(page);
	const identity = (await h.session()).user;
	expect((await h.call("sign-out", {})).status).toBe(200);
	await page.route(`${origin}${root}/wallet**`, (route) =>
		route.fulfill({ status: 503, json: { error: { message: "Wallet unavailable" } } }),
	);
	await page.reload();
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	await expect(page.getByRole("button", { name: "Create a new account", exact: true })).toHaveCount(
		0,
	);
	const before = h.requests.length;
	await page.getByRole("button", { name: "Continue with passkey", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Your account", exact: true })).toBeVisible();
	expect((await h.session()).user).toEqual(identity);
	expect(h.requests.slice(before).some((request) => request.path.includes("signup"))).toBe(false);
	expect(h.data.user).toHaveLength(1);
	expect(h.data.passkey).toHaveLength(1);
	const credentials = await h.cdp.send("WebAuthn.getCredentials", {
		authenticatorId: h.authenticatorId,
	});
	expect(credentials.credentials).toHaveLength(1);
});
