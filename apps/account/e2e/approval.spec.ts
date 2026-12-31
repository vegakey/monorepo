import { expect, test, type Page } from "@playwright/test";
import {
	createVegakeyApprovalServer,
	type VegakeyApprovalBridgeState,
	type VegakeyApprovalFlowNavigation,
} from "../../../packages/sdk/src/approval-bridge";
import type {
	VegakeyApprovalReceipt,
	VegakeyApprovalSession,
} from "../../../packages/sdk/src/approvals/protocol";
import { createVegakeyHostedApprovalRuntime } from "../../../packages/server-runtime/src/approvals/runtime";
import { createMemoryApprovalStore } from "../../../packages/server-runtime/src/approvals/store";

const hostOrigin = "https://accounts.example.test";
const appOrigin = "https://app.example.test";
const returnUri = `${appOrigin}/callback`;
const localOrigin = `http://127.0.0.1:${process.env.ACCOUNT_E2E_PORT ?? "4299"}`;
const action = {
	type: "deployment.release",
	schemaVersion: 1,
	resource: "project:production",
	parameters: { release: "a83f2c", rollback: false },
};
const requestContext = { wallet: "production-treasury", network: "Solana Devnet" };

// Chromium supplies the actual credential ceremony and signatures. Only the HTTP
// transport is in-process so the test needs neither a database nor TLS fixtures.
async function setup(page: Page) {
	const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
		"sign",
		"verify",
	]);
	const runtime = createVegakeyHostedApprovalRuntime({
		origin: hostOrigin,
		rpId: "accounts.example.test",
		store: createMemoryApprovalStore({ records: {} as Record<string, unknown> }),
		apps: [
			{
				id: "browser-e2e",
				name: "Northline Deployments",
				origins: [appOrigin],
				redirectUris: [returnUri],
				secret: "test-server-secret",
			},
		],
		service: {
			issuer: hostOrigin,
			keyId: "browser-e2e",
			signingKey: keys.privateKey,
			verificationKey: keys.publicKey,
			schemas: [
				{
					type: action.type,
					version: 1,
					validate: (parameters) =>
						Object.keys(parameters).length === 2 &&
						typeof parameters.release === "string" &&
						typeof parameters.rollback === "boolean",
					describe: (value) => `Release ${value.parameters.release}`,
				},
			],
		},
	});
	const bridge = createVegakeyApprovalServer({
		appId: "browser-e2e",
		credential: "test-server-secret",
		providerOrigin: hostOrigin,
		appOrigin,
		store: createMemoryApprovalStore<VegakeyApprovalBridgeState>({ browsers: {}, flows: {} }),
		fetch: (async (input, init) => runtime.handle(new Request(input, init))) as typeof fetch,
	});
	const browserContext = { session: { id: "first-party-browser-session" }, csrf: true };
	await page.route(`${hostOrigin}/**`, async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		if (url.pathname.startsWith("/api/v1/approvals/")) {
			const response = await runtime.handle(
				new Request(url, {
					method: request.method(),
					headers: await request.allHeaders(),
					...(request.postData() === null ? {} : { body: request.postData()! }),
				}),
			);
			await route.fulfill({
				status: response.status,
				headers: Object.fromEntries(response.headers),
				body: Buffer.from(await response.arrayBuffer()),
			});
			return;
		}
		const response = await route.fetch({ url: `${localOrigin}${url.pathname}${url.search}` });
		await route.fulfill({ response });
	});
	await page.route(`${returnUri}**`, (route) =>
		route.fulfill({
			body: "Returned to the requesting app",
			contentType: "text/plain",
		}),
	);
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
	async function begin(kind: string, operationId: string, requestId?: string) {
		return bridge.flows.begin(
			{
				kind,
				operationId,
				returnUri,
				presentation: "redirect",
				...(requestId ? { requestId } : {}),
			},
			browserContext,
		);
	}
	async function returned(flow: VegakeyApprovalFlowNavigation) {
		await expect(page).toHaveURL(new RegExp(`^${returnUri.replaceAll(".", "\\.")}\\?`));
		const params = new URL(page.url()).searchParams;
		expect(params.get("flowId")).toBe(flow.flowId);
		expect(params.get("state")).toBe(flow.state);
		expect(params.get("code")).toBeTruthy();
		return { code: params.get("code"), state: params.get("state") };
	}
	async function enroll() {
		const flow = await begin("createAccount", "create-account");
		await page.goto(flow.url);
		expect(await page.evaluate(() => window.isSecureContext)).toBe(true);
		await expect(
			page.getByRole("heading", { name: "Sign in to Northline Deployments" }),
		).toBeVisible();
		await page.getByRole("button", { name: "Create account with passkey" }).click();
		const result = await bridge.flows.exchange(flow.flowId, await returned(flow), browserContext);
		const session = result.session as VegakeyApprovalSession;
		expect(session.subject).toBeTruthy();
		expect(result.sessionToken).toBeUndefined();
		const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
		expect(credentials).toHaveLength(1);
		expect(credentials[0]).toMatchObject({
			rpId: "accounts.example.test",
			isResidentCredential: true,
		});
		const cookies = await page.context().cookies(hostOrigin);
		expect(cookies.some((cookie) => cookie.secure && cookie.httpOnly)).toBe(true);
		return session;
	}
	return { bridge, browserContext, begin, returned, enroll, cdp, authenticatorId };
}

test("native passkey registration and exact action approval verify and consume once", async ({
	page,
	browserName,
}) => {
	test.skip(browserName !== "chromium", "CDP virtual authenticators require Chromium");
	const t = await setup(page);
	const session = await t.enroll();
	const request = await t.bridge.requests.createApproval({
		subject: session.subject,
		action,
		context: requestContext,
		idempotencyKey: "release",
	});
	const flow = await t.begin("approveAction", "approve-release", request.id);
	// Display facts in the query cannot override the authenticated service response.
	await page.goto(`${flow.url}&appName=Impostor&subject=wrong-account&resource=wrong-resource`);
	const review = page.getByRole("region", { name: "Approve this action" });
	await expect(review).toBeVisible();
	for (const text of [
		"Northline Deployments",
		appOrigin,
		session.subject,
		action.resource,
		`${action.type}@1`,
		requestContext.wallet,
		requestContext.network,
	]) {
		await expect(review.getByText(text, { exact: true })).toBeVisible();
	}
	await expect(review.getByText("Release a83f2c", { exact: true })).toBeVisible();
	await expect(review.locator("pre").first()).toHaveText(
		JSON.stringify(action.parameters, null, 2),
	);
	await review.getByText("Full signed request").click();
	await expect(review.locator("details pre")).toContainText(request.id);
	await expect(review.locator("details pre")).toContainText(requestContext.wallet);
	const expiry = await page.evaluate(
		(timestamp) =>
			new Intl.DateTimeFormat(undefined, {
				dateStyle: "medium",
				timeStyle: "long",
			}).format(timestamp),
		request.expiresAt,
	);
	await expect(review.getByText("Expires", { exact: true }).locator("..").locator("dd")).toHaveText(
		expiry,
	);
	await expect(review.getByText("Impostor", { exact: true })).toHaveCount(0);
	await page.getByRole("button", { name: "Approve", exact: true }).click();
	const exchanged = await t.bridge.flows.exchange(
		flow.flowId,
		await t.returned(flow),
		t.browserContext,
	);
	const receipt = exchanged.receipt as VegakeyApprovalReceipt;
	expect(receipt).toBeTruthy();
	const expected = { subject: session.subject, action, context: requestContext };
	await expect(t.bridge.approvals.verify({ receipt, expected })).resolves.toBeTruthy();
	await expect(
		t.bridge.approvals.verify({
			receipt,
			expected: {
				...expected,
				action: { ...action, parameters: { ...action.parameters, rollback: true } },
			},
		}),
	).rejects.toThrow();
	const consume = { requestId: request.id, receipt, expected, idempotencyKey: "execute-release" };
	const permit = await t.bridge.approvals.consume(consume);
	expect(permit).toMatchObject({
		requestId: request.id,
		subject: session.subject,
		audience: "browser-e2e",
	});
	await expect(t.bridge.approvals.consume(consume)).resolves.toEqual(permit);
	await expect(
		t.bridge.approvals.consume({ ...consume, idempotencyKey: "execute-again" }),
	).rejects.toThrow();
	const { credentials } = await t.cdp.send("WebAuthn.getCredentials", {
		authenticatorId: t.authenticatorId,
	});
	expect(credentials[0]!.signCount).toBeGreaterThan(0);
});

test("mobile review denies the exact request without a passkey assertion", async ({
	page,
	browserName,
}) => {
	test.skip(browserName !== "chromium", "CDP virtual authenticators require Chromium");
	await page.setViewportSize({ width: 375, height: 640 });
	const t = await setup(page);
	const session = await t.enroll();
	const request = await t.bridge.requests.createApproval({
		subject: session.subject,
		action,
		idempotencyKey: "denied-release",
	});
	const flow = await t.begin("approveAction", "deny-release", request.id);
	// Removing the authenticator makes an accidental native assertion fail.
	await t.cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: t.authenticatorId });
	await page.goto(flow.url);
	await expect(page.getByRole("heading", { name: "Approve this action" })).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
		true,
	);
	await page.getByRole("button", { name: "Deny", exact: true }).click();
	await expect(
		t.bridge.flows.exchange(flow.flowId, await t.returned(flow), t.browserContext),
	).rejects.toThrow();
	const view = await t.bridge.requests.get({ requestId: request.id, subject: session.subject });
	expect(view.status).toBe("denied");
});
