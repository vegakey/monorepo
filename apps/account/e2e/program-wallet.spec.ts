import { enrollFixturePasskey } from "./passkey-fixture";
import { createHash, ECDH } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { stopProcess } from "./stop-process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type APIResponse, type Page } from "@playwright/test";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { decodePasskeyWalletState } from "../../../packages/sdk/src/passkey-wallet";
import type { createAuthPool } from "../../../packages/server-runtime/src/api/auth/auth";
import { createNativePasskeyFixture } from "../../../packages/server-runtime/test/api/native-passkey-fixture";

const requireServer = createRequire(
	new URL("../../../packages/server-runtime/package.json", import.meta.url),
);
const { Pool } = requireServer("pg") as {
	Pool: new (config: {
		connectionString: string;
		options?: string;
	}) => ReturnType<typeof createAuthPool>;
};
const { isoCBOR } = requireServer("@simplewebauthn/server/helpers") as {
	isoCBOR: { decodeFirst<T>(bytes: Uint8Array): T };
};
const artifacts = process.env.PROGRAM_WALLET_E2E_ARTIFACT_DIR!;
interface Services {
	accountOrigin: string;
	playgroundOrigin: string;
	apiOrigin: string;
	databaseUrl: string;
	databaseName: string;
}
let services: Services;
let child: ChildProcess;
let pool: InstanceType<typeof Pool>;
let harnessLog = "";

test.beforeAll(async () => {
	await mkdir(artifacts, { recursive: true });
	child = spawn("just", ["account-program-wallet-harness"], {
		cwd: fileURLToPath(new URL("../../../", import.meta.url)),
		detached: true,
		env: process.env,
		stdio: ["ignore", "pipe", "pipe"],
	});
	for (const stream of [child.stdout!, child.stderr!])
		stream.on("data", (chunk: Buffer) => {
			harnessLog += chunk.toString();
		});
	await expect
		.poll(
			() => {
				if (child.exitCode !== null) throw new Error(`Isolated harness exited. ${harnessLog}`);
				return harnessLog.includes("PROGRAM_WALLET_E2E_READY");
			},
			{ timeout: 90_000 },
		)
		.toBe(true);
	services = JSON.parse(await readFile(resolve(artifacts, "services.json"), "utf8"));
	expect(services.databaseName).toMatch(/^vegakey_program_wallet_e2e_\d+_[a-f0-9]{8}$/);
	pool = new Pool({ connectionString: services.databaseUrl, options: "-c search_path=auth" });
});

test.afterAll(async () => {
	await pool?.end();
	if (child) await stopProcess(child);
	await writeFile(resolve(artifacts, "harness.log"), harnessLog, { mode: 0o600 });
});

/** Synthetic test authenticator, NOT a Chromium or 1Password ML-DSA implementation.
 * Only the private-key operation is injected. HTTP, cookies, API verification,
 * PostgreSQL journals and program execution use their real production paths.
 */
async function syntheticAuthenticator(page: Page) {
	const native = createNativePasskeyFixture();
	let registered = false;
	let counter = 0;
	let cancel = false;
	const calls: {
		kind: string;
		origin: string;
		rp: string;
		challenge: string;
		credentialId: string;
	}[] = [];
	await page.exposeFunction(
		"programWalletTestAuthenticator",
		(request: {
			kind: "create" | "get";
			challenge: string;
			origin: string;
			rp: string;
			allowed: string[];
			algorithms?: number[];
		}) => {
			calls.push({ ...request, credentialId: native.id });
			if (cancel || (request.kind === "get" && !registered)) {
				cancel = false;
				return { cancelled: true };
			}
			expect(request.rp).toBe("localhost");
			expect([services.accountOrigin, services.playgroundOrigin]).toContain(request.origin);
			if (request.kind === "create") {
				expect(registered).toBe(false);
				expect(request.algorithms).toContain(-48);
				registered = true;
				return native.registration(request.challenge, { origin: request.origin, rp: request.rp });
			}
			if (request.allowed.length) expect(request.allowed).toContain(native.id);
			return native.authentication(request.challenge, {
				origin: request.origin,
				rp: request.rp,
				counter: ++counter,
			});
		},
	);
	await page.addInitScript(() => {
		// Browser init scripts cannot capture helpers from the Node scope.
		// oxlint-disable-next-line unicorn/consistent-function-scoping
		const encode = (value: BufferSource) => {
			const bytes = ArrayBuffer.isView(value)
				? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
				: new Uint8Array(value);
			return btoa(String.fromCharCode(...bytes))
				.replaceAll("+", "-")
				.replaceAll("/", "_")
				.replaceAll("=", "");
		};
		// oxlint-disable-next-line unicorn/consistent-function-scoping
		const decode = (value: string) =>
			Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (character) =>
				character.charCodeAt(0),
			);
		class SyntheticPublicKeyCredential {
			constructor(private json: Record<string, unknown>) {}
			toJSON() {
				return this.json;
			}
			static getClientCapabilities() {
				return Promise.resolve({ immediateGet: false });
			}
			static isConditionalMediationAvailable() {
				return Promise.resolve(false);
			}
			static isUserVerifyingPlatformAuthenticatorAvailable() {
				return Promise.resolve(true);
			}
			static parseCreationOptionsFromJSON(options: PublicKeyCredentialCreationOptionsJSON) {
				return {
					...options,
					challenge: decode(options.challenge),
					user: { ...options.user, id: decode(options.user.id) },
					excludeCredentials: options.excludeCredentials?.map((key) => ({
						...key,
						id: decode(key.id),
					})),
				};
			}
			static parseRequestOptionsFromJSON(options: PublicKeyCredentialRequestOptionsJSON) {
				return {
					...options,
					challenge: decode(options.challenge),
					allowCredentials: options.allowCredentials?.map((key) => ({
						...key,
						id: decode(key.id),
					})),
				};
			}
		}
		Object.defineProperty(window, "PublicKeyCredential", {
			configurable: true,
			value: SyntheticPublicKeyCredential,
		});
		for (const kind of ["create", "get"] as const)
			Object.defineProperty(navigator.credentials, kind, {
				configurable: true,
				value: async (options: CredentialCreationOptions & CredentialRequestOptions) => {
					options.signal?.throwIfAborted();
					const publicKey = options.publicKey as PublicKeyCredentialCreationOptions &
						PublicKeyCredentialRequestOptions;
					const response = await (
						window as unknown as {
							programWalletTestAuthenticator: (
								request: unknown,
							) => Promise<Record<string, unknown>>;
						}
					).programWalletTestAuthenticator({
						kind,
						challenge: encode(publicKey.challenge),
						origin: location.origin,
						rp: kind === "create" ? publicKey.rp.id : publicKey.rpId,
						allowed: publicKey.allowCredentials?.map((key) => encode(key.id)) ?? [],
						algorithms: publicKey.pubKeyCredParams?.map((key) => key.alg),
					});
					options.signal?.throwIfAborted();
					if (response.cancelled)
						throw new DOMException("Synthetic authenticator cancelled", "NotAllowedError");
					return new SyntheticPublicKeyCredential(response);
				},
			});
	});
	return {
		native,
		calls,
		cancelNext: () => {
			cancel = true;
		},
	};
}

async function accountRequest(page: Page, endpoint: string, payload?: unknown) {
	return page.evaluate(
		async ({ path, body }) => {
			const response = await fetch(`/api/v1/account/${path}`, {
				credentials: "include",
				referrerPolicy: "same-origin",
				method: body === undefined ? "GET" : "POST",
				...(body === undefined
					? {}
					: { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
			});
			return { status: response.status, body: await response.json() };
		},
		{ path: endpoint, body: payload },
	);
}

async function openPortalSignIn(page: Page) {
	await page.getByRole("button", { name: "Sign in", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "Sign in to Vegakey Account", exact: true });
	await expect(dialog).toBeVisible();
	return page.getByRole("dialog");
}

async function finishSignup(page: Page) {
	await expect
		.poll(
			async () => {
				if (await page.getByRole("region", { name: "Profile", exact: true }).isVisible())
					return true;
				const finish = page.getByRole("button", { name: "Finish wallet setup", exact: true });
				if ((await finish.isVisible()) && (await finish.isEnabled())) await finish.click();
				await writeFile(
					resolve(artifacts, "signup-state.txt"),
					await page.locator("body").innerText(),
				);
				const errors = await page.getByRole("alert").allTextContents();
				if (
					errors.some(
						(error) =>
							!error.includes("Finish setting up") && !error.includes("Finish wallet setup"),
					)
				)
					throw new Error(`Signup UI: ${errors.join("; ")}`);
				return false;
			},
			{ timeout: 140_000, intervals: [500, 1000] },
		)
		.toBe(true);
}

async function finishSend(
	page: Page,
	initial: { status: string; operationId: string; signature?: string },
	accountId: string,
) {
	if (initial.status === "confirmed") {
		await expect(page.getByLabel("Confirmed transaction signature", { exact: true })).toHaveText(
			initial.signature!,
		);
		return { ...initial, signature: initial.signature! };
	}
	expect(initial.status).toBe("pending");
	// Return from the form so the real account activity controls can resume the
	// durable transfer. This leaves the existing operation intact.
	await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
	await expect(page.getByRole("region", { name: "Account activity", exact: true })).toContainText(
		/Awaiting confirmation|Transfer confirmed/,
	);
	let result = initial;
	await expect
		.poll(
			async () => {
				const response = await accountRequest(
					page,
					`wallet/send?expectedAccountId=${encodeURIComponent(accountId)}`,
				);
				expect(response.status).toBe(200);
				result = response.body;
				expect(result.operationId).toBe(initial.operationId);
				if (result.status === "pending") {
					const resume = page.getByRole("button", { name: "Continue transfer", exact: true });
					if ((await resume.isVisible()) && (await resume.isEnabled())) await resume.click();
				}
				return result.status;
			},
			{ timeout: 120_000, intervals: [500, 1000] },
		)
		.toBe("confirmed");
	const check = page.getByRole("button", { name: "Check transaction", exact: true });
	if (await check.isVisible()) await check.click();
	await expect(page.getByRole("region", { name: "Account activity", exact: true })).toContainText(
		"Transfer confirmed",
	);
	return { ...result, signature: result.signature! };
}

async function assertActivationReceipt(
	rpc: Connection,
	record: {
		receipt: { signature: string };
		chain_state: { transactions: { step: string; status: string; signature: string }[] };
	},
	programAddress: string,
	algorithm: "es256" | "ml-dsa-44",
) {
	const journal = record.chain_state.transactions.find(
		(transaction) => transaction.signature === record.receipt.signature,
	);
	expect(journal).toMatchObject({
		status: "finalized",
		step: expect.stringMatching(/^activation:\d+:activate$/),
	});
	const transaction = await rpc.getTransaction(record.receipt.signature, {
		commitment: "finalized",
		maxSupportedTransactionVersion: 1,
	});
	expect(transaction?.meta?.err).toBeNull();
	expect(transaction?.version).toBe(1);
	const message = transaction!.transaction.message;
	const keys = message.getAccountKeys();
	const instructions = message.compiledInstructions;
	const index = instructions.findIndex(
		(instruction) =>
			keys.get(instruction.programIdIndex)!.toBase58() === programAddress &&
			(instruction.data[0]! & 0x7f) === 9,
	);
	expect(index).toBe(instructions.length - 1);
	if (algorithm === "es256")
		expect(keys.get(instructions[index - 1]!.programIdIndex)!.toBase58()).toBe(
			"Secp256r1SigVerify1111111111111111111111111",
		);
}

test("synthetic ML-DSA browser credential binds one durable program wallet and sends SOL once", async ({
	page,
}) => {
	const authenticator = await syntheticAuthenticator(page);
	const rpc = new Connection("http://127.0.0.1:8899", "finalized");
	const genesis = await rpc.getGenesisHash();
	await page.goto(services.accountOrigin);
	const signInDialog = await openPortalSignIn(page);
	await signInDialog.getByRole("button", { name: "Continue with passkey", exact: true }).click();
	await expect(
		signInDialog.getByRole("button", { name: "Create a new account", exact: true }),
	).toHaveCount(0);
	await enrollFixturePasskey(page);
	await page.reload();
	await finishSignup(page);
	const user = (await accountRequest(page, "session")).body.user;
	expect(user.id).toBeTruthy();
	expect(user.email).toBeNull();
	expect(
		(
			await pool.query('SELECT "credentialID", "publicKey" FROM "passkey" WHERE "userId"=$1', [
				user.id,
			])
		).rows,
	).toEqual([expect.objectContaining({ credentialID: authenticator.native.id })]);
	expect(authenticator.calls.filter((call) => call.kind === "create")).toHaveLength(1);
	const setup = page.getByRole("button", { name: "Set up wallet", exact: true });
	if (
		(await accountRequest(page, `wallet?expectedAccountId=${encodeURIComponent(user.id)}`)).body
			.status === "unbound"
	) {
		// Covers explicit setup on returning accounts as well as older portal entry points.
		authenticator.cancelNext();
		await setup.click();
		await expect(page.getByRole("alert")).toContainText("Wallet approval was cancelled");
		expect(
			(
				await pool.query(
					'SELECT count(*)::int AS count FROM "vegakey_account_wallet" WHERE "account_id"=$1',
					[user.id],
				)
			).rows[0].count,
		).toBe(0);
		await setup.click();
	}
	// Finalized initialization can outlast one HTTP invocation. The UI exposes a retry.
	await expect
		.poll(
			async () => {
				const value = await accountRequest(
					page,
					`wallet?expectedAccountId=${encodeURIComponent(user.id)}`,
				);
				return value.body.status;
			},
			{ timeout: 120_000, intervals: [500, 1000] },
		)
		.toBe("ready");
	await page.reload();
	await expect(
		page.getByRole("button", { name: "Verify wallet passkey", exact: true }),
	).toBeVisible();
	authenticator.cancelNext();
	await page.getByRole("button", { name: "Verify wallet passkey", exact: true }).click();
	await expect(page.getByRole("alert")).toContainText("Wallet approval was cancelled");
	const binding = (
		await accountRequest(page, `wallet?expectedAccountId=${encodeURIComponent(user.id)}`)
	).body.wallet;
	expect(binding).toMatchObject({
		accountId: user.id,
		credentialId: authenticator.native.id,
		network: "localnet",
		genesisHash: genesis,
		rpId: "localhost",
		origins: [services.accountOrigin, services.playgroundOrigin],
	});
	const chainAccount = await rpc.getAccountInfo(new PublicKey(binding.walletAddress), "finalized");
	expect(chainAccount!.owner.toBase58()).toBe(binding.programAddress);
	const chainState = decodePasskeyWalletState(chainAccount!.data);
	expect(chainAccount!.data[11]).toBe(1);
	expect(chainState.origins).toEqual(binding.origins);
	expect(Buffer.from(chainState.rpIdHash)).toEqual(
		createHash("sha256").update("localhost").digest(),
	);
	expect(chainState.activated).toBe(true);
	expect(chainState.nonce).toBe(1n);
	expect(Buffer.from(chainState.preparedVerifyingKey.slice(-64))).toEqual(
		createHash("shake256", { outputLength: 64 }).update(authenticator.native.publicKey).digest(),
	);
	const row = (
		await pool.query(
			'SELECT "status", "credential_id", "cose_public_key", "chain_state", "approval", "receipt" FROM "vegakey_account_wallet" WHERE "account_id"=$1',
			[user.id],
		)
	).rows[0];
	expect(row.status).toBe("ready");
	expect(row.credential_id).toBe(authenticator.native.id);
	expect(row.cose_public_key).toBe(
		Buffer.from(authenticator.native.credentialPublicKey).toString("base64"),
	);
	expect(row.chain_state.rawPublicKeyBase64).toBe(
		Buffer.from(authenticator.native.publicKey).toString("base64"),
	);
	expect(row.receipt.signature).toBeTruthy();
	expect(row.chain_state.activation.nonce).toBe("0");
	expect(
		authenticator.calls.some(
			(call) => call.kind === "get" && call.challenge === row.chain_state.activation.challenge,
		),
	).toBe(true);
	await assertActivationReceipt(rpc, row, binding.programAddress, "ml-dsa-44");
	expect(
		(await rpc.getSignatureStatuses([row.receipt.signature])).value[0]?.confirmationStatus,
	).toBe("finalized");
	await expect
		.poll(() => rpc.getBalance(new PublicKey(binding.address), "finalized"))
		.toBe(1_000_000_000n);
	const recipient = (await Keypair.generate()).publicKey;
	const recipientBefore = BigInt(await rpc.getBalance(recipient, "finalized"));
	// A second configured browser origin reads the same cookie identity and wallet.
	await page.goto(`${services.playgroundOrigin}/?surface=inline&experience=sign-in`);
	await page.locator("[data-vegakey-account-launcher]").click();
	await page.getByRole("button", { name: "Continue with passkey", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Authorize this app" })).toBeVisible();
	await page.getByRole("button", { name: "Approve", exact: true }).click();
	await expect(page.getByRole("dialog")).not.toBeVisible();
	expect(
		(await accountRequest(page, `wallet?expectedAccountId=${encodeURIComponent(user.id)}`)).body
			.wallet,
	).toEqual(binding);
	await page.reload();
	await page.getByRole("button", { name: "Manage account", exact: true }).click();
	await page.getByRole("button", { name: "Send", exact: true }).click();
	await page
		.getByRole("textbox", { name: "Recipient address", exact: true })
		.fill(recipient.toBase58());
	await page.getByRole("textbox", { name: "Amount in SOL", exact: true }).fill("0.001");
	const sendResponse = page.waitForResponse(
		(response) =>
			response.url().endsWith("/api/v1/account/wallet/send") &&
			response.request().method() === "POST",
	);
	await page.getByRole("dialog").getByRole("button", { name: "Send", exact: true }).click();
	const sent = await sendResponse;
	expect(sent.status()).toBe(200);
	const sentBody = await finishSend(page, await sent.json(), user.id);
	const approval = sent.request().postDataJSON();
	expect(approval.response.id).toBe(authenticator.native.id);
	expect(Buffer.from(approval.response.response.signature, "base64url")).toHaveLength(2420);
	expect(
		JSON.parse(Buffer.from(approval.response.response.clientDataJSON, "base64url").toString())
			.origin,
	).toBe(services.playgroundOrigin);
	expect(BigInt(await rpc.getBalance(recipient, "finalized"))).toBe(recipientBefore + 1_000_000n);
	expect((await rpc.getSignatureStatuses([sentBody.signature])).value[0]?.confirmationStatus).toBe(
		"finalized",
	);
	const repeated = await accountRequest(page, "wallet/send", approval);
	expect(repeated).toMatchObject({
		status: 200,
		body: { status: "confirmed", signature: sentBody.signature },
	});
	expect(BigInt(await rpc.getBalance(recipient, "finalized"))).toBe(recipientBefore + 1_000_000n);
	const after = decodePasskeyWalletState(
		(await rpc.getAccountInfo(new PublicKey(binding.walletAddress), "finalized"))!.data,
	);
	expect(after.nonce).toBe(2n);
	expect(after.activated).toBe(true);
	expect(authenticator.calls.filter((call) => call.kind === "create")).toHaveLength(1);
	expect(
		(await pool.query('SELECT count(*)::int AS count FROM "passkey" WHERE "userId"=$1', [user.id]))
			.rows[0].count,
	).toBe(1);
	expect(
		(
			await pool.query(
				'SELECT "status", "signature" FROM "vegakey_account_wallet_send" WHERE "account_id"=$1',
				[user.id],
			)
		).rows,
	).toEqual([{ status: "confirmed", signature: sentBody.signature }]);
	await page.reload();
	expect(
		(await accountRequest(page, `wallet?expectedAccountId=${encodeURIComponent(user.id)}`)).body
			.wallet,
	).toEqual(binding);
	await writeFile(
		resolve(artifacts, "evidence.json"),
		JSON.stringify(
			{
				authenticator:
					"synthetic test authenticator using real native ML-DSA-44 signatures; not browser or 1Password interoperability",
				accountId: user.id,
				database: services.databaseName,
				origins: binding.origins,
				genesis,
				program: binding.programAddress,
				wallet: binding.walletAddress,
				vault: binding.address,
				activationSignature: row.receipt.signature,
				sendSignature: sentBody.signature,
				recipient: recipient.toBase58(),
				recipientDelta: "1000000",
				nonce: after.nonce.toString(),
				createCalls: 1,
				calls: authenticator.calls,
			},
			null,
			2,
		),
	);
});

test("native ES256 interrupted setup resumes the same pending wallet after returning sign-in", async ({
	page,
}) => {
	test.skip(
		process.env.PROGRAM_WALLET_E2E_SINGLE_ROUND !== "true",
		"Run with PROGRAM_WALLET_E2E_SINGLE_ROUND=true to persist a real interrupted journal.",
	);
	// Chromium retains the actual private key across navigation. No credential API
	// or proof is replaced, and the service never receives a manufactured ready result.
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("WebAuthn.enable");
	const authenticator = await cdp.send("WebAuthn.addVirtualAuthenticator", {
		options: {
			protocol: "ctap2",
			transport: "internal",
			hasResidentKey: true,
			hasUserVerification: true,
			isUserVerified: true,
			automaticPresenceSimulation: true,
		},
	});
	const connections: {
		operationId: string;
		response: { id: string; response: { clientDataJSON: string } };
	}[] = [];
	page.on("request", (request) => {
		if (request.url().endsWith("/api/v1/account/wallet/connect") && request.method() === "POST")
			connections.push(request.postDataJSON());
	});
	let captured!: (response: APIResponse) => void;
	const interrupted = new Promise<APIResponse>((resolveResponse) => {
		captured = resolveResponse;
	});
	let release!: () => void;
	const leftPage = new Promise<void>((resolveLeft) => {
		release = resolveLeft;
	});
	await page.route("**/api/v1/account/wallet/connect", async (route) => {
		// Fetch completes the production handler and its durable writes. Keep its
		// response from the client until navigation has destroyed the setup flow.
		captured(await route.fetch());
		await leftPage;
		await route.abort("aborted").catch(() => {});
	});
	let outdatedDependency = false;
	page.on("response", (response) => {
		if (response.status() === 504 && response.url().includes("/deps/")) outdatedDependency = true;
	});
	async function openPage(url: string, visible: () => Promise<boolean>) {
		await page.goto(url);
		await expect
			.poll(async () => {
				if (await visible()) return true;
				// Vite can discover another dependency on the first load. With HMR
				// disabled, reload its obsolete imports before any passkey ceremony.
				if (outdatedDependency) {
					outdatedDependency = false;
					await page.reload();
				}
				return false;
			})
			.toBe(true);
	}
	await openPage(services.accountOrigin, () =>
		page.getByRole("button", { name: "Sign in", exact: true }).isVisible(),
	);
	const signInDialog = await openPortalSignIn(page);
	await signInDialog.getByRole("button", { name: "Continue with passkey", exact: true }).click();
	await expect(
		signInDialog.getByRole("button", { name: "Create a new account", exact: true }),
	).toHaveCount(0);
	await enrollFixturePasskey(page, false);
	const firstResponse = await interrupted;
	expect(firstResponse.status()).toBe(200);
	const initial = await firstResponse.json();
	expect(initial.status).toBe("pending");
	const binding = initial.wallet;
	const before = (
		await pool.query(
			'SELECT "status", "operation_id", "credential_id", "chain_state", "receipt" FROM "vegakey_account_wallet" WHERE "account_id"=$1',
			[binding.accountId],
		)
	).rows[0];
	expect(before.status).toBe("pending");
	expect(before.receipt).toBeNull();
	expect(before.chain_state.walletAddress).toBe(binding.walletAddress);
	expect(before.chain_state.activation.assertion).toBeTruthy();
	expect(before.chain_state.transactions.length).toBeGreaterThan(0);
	await page.goto("about:blank");
	release();
	await page.unroute("**/api/v1/account/wallet/connect");
	expect(connections).toHaveLength(1);
	const keys = (await cdp.send("WebAuthn.getCredentials", authenticator)).credentials;
	expect(keys).toHaveLength(1);
	const credentialId = Buffer.from(keys[0]!.credentialId, "base64").toString("base64url");
	expect(before.credential_id).toBe(credentialId);
	expect(connections[0]!.response.id).toBe(credentialId);
	const activationClientData = JSON.parse(
		Buffer.from(connections[0]!.response.response.clientDataJSON, "base64url").toString(),
	);
	expect(activationClientData).toMatchObject({
		type: "webauthn.get",
		origin: services.accountOrigin,
		challenge: before.chain_state.activation.challenge,
	});
	const signInCounter = keys[0]!.signCount;
	await openPage(`${services.playgroundOrigin}/?surface=inline`, () =>
		page.locator("[data-vegakey-account-launcher]").isVisible(),
	);
	await page.reload();
	await page.locator("[data-vegakey-account-launcher]").click();
	await page.getByRole("button", { name: "Continue with passkey", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Authorize this app" })).toBeVisible();
	expect((await accountRequest(page, "session")).body.user.id).toBe(binding.accountId);
	expect(
		(await cdp.send("WebAuthn.getCredentials", authenticator)).credentials[0]!.signCount,
	).toBeGreaterThan(signInCounter);
	const pendingRead = page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname === "/api/v1/account/wallet" &&
			response.request().method() === "GET",
	);
	const appOptions = page.waitForResponse(
		(response) =>
			response.url().endsWith("/api/v1/account/wallet/connect-options") &&
			response.request().method() === "POST",
		{ timeout: 140_000 },
	);
	const appConnection = page.waitForResponse(
		(response) =>
			response.url().endsWith("/api/v1/account/wallet/connect") &&
			response.request().method() === "POST",
		{ timeout: 140_000 },
	);
	await page.getByRole("button", { name: "Approve", exact: true }).click();
	const read = await pendingRead;
	expect(read.status()).toBe(200);
	const readBody = await read.json();
	expect(readBody).toMatchObject({ status: "pending", wallet: binding });
	const options = await appOptions;
	expect(options.status()).toBe(200);
	expect((await options.json()).publicKey.allowCredentials).toEqual([
		expect.objectContaining({ id: credentialId, type: "public-key" }),
	]);
	const approved = await appConnection;
	expect(approved.status()).toBe(200);
	expect(await approved.json()).toMatchObject({ status: "ready", wallet: binding });
	expect(connections).toHaveLength(2);
	expect(connections[1]!.response.id).toBe(credentialId);
	expect(
		JSON.parse(
			Buffer.from(connections[1]!.response.response.clientDataJSON, "base64url").toString(),
		),
	).toMatchObject({ type: "webauthn.get", origin: services.playgroundOrigin });
	await expect(page.getByRole("dialog")).not.toBeVisible({ timeout: 140_000 });
	const ready = await accountRequest(
		page,
		`wallet?expectedAccountId=${encodeURIComponent(binding.accountId)}`,
	);
	expect(ready).toMatchObject({ status: 200, body: { status: "ready", wallet: binding } });
	const durable = (
		await pool.query(
			'SELECT "status", "operation_id", "credential_id", "chain_state", "receipt" FROM "vegakey_account_wallet" WHERE "account_id"=$1',
			[binding.accountId],
		)
	).rows[0];
	expect(durable).toMatchObject({
		status: "ready",
		operation_id: before.operation_id,
		credential_id: credentialId,
	});
	expect(durable.chain_state.walletAddress).toBe(binding.walletAddress);
	const rpc = new Connection("http://127.0.0.1:8899", "finalized");
	const chainAccount = (await rpc.getAccountInfo(
		new PublicKey(binding.walletAddress),
		"finalized",
	))!;
	expect(chainAccount.owner.toBase58()).toBe(binding.programAddress);
	const state = decodePasskeyWalletState(chainAccount.data);
	expect(state).toMatchObject({ algorithm: "es256", activated: true, nonce: 1n, session: null });
	await assertActivationReceipt(rpc, durable, binding.programAddress, "es256");
	expect((await cdp.send("WebAuthn.getCredentials", authenticator)).credentials).toHaveLength(1);
	expect(
		(
			await pool.query('SELECT count(*)::int AS count FROM "passkey" WHERE "userId"=$1', [
				binding.accountId,
			])
		).rows[0].count,
	).toBe(1);
	await writeFile(
		resolve(artifacts, "native-es256-interrupted-evidence.json"),
		JSON.stringify(
			{
				authenticator: "Chromium CTAP2 virtual platform authenticator with native WebAuthn",
				accountId: binding.accountId,
				credentialId,
				wallet: binding.walletAddress,
				vault: binding.address,
				operationId: durable.operation_id,
				persistedBeforeNavigation: before.status,
				returningApproveRead: readBody.status,
				returningAppApproval: connections[1]!.operationId,
				finalStatus: durable.status,
				activationSignature: durable.receipt.signature,
				nonce: state.nonce.toString(),
				credentialCount: 1,
			},
			null,
			2,
		),
	);
});

test("native ES256 platform credential creates its program wallet and sends SOL once", async ({
	page,
}) => {
	// Chromium owns key creation and WebAuthn signing through its CTAP2 virtual
	// platform authenticator. No PublicKeyCredential or credentials API is replaced.
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("WebAuthn.enable");
	const authenticator = await cdp.send("WebAuthn.addVirtualAuthenticator", {
		options: {
			protocol: "ctap2",
			transport: "internal",
			hasResidentKey: true,
			hasUserVerification: true,
			isUserVerified: true,
			automaticPresenceSimulation: true,
		},
	});
	const rpc = new Connection("http://127.0.0.1:8899", "finalized");
	const genesis = await rpc.getGenesisHash();
	await page.goto(services.accountOrigin);
	const signInDialog = await openPortalSignIn(page);
	await signInDialog.getByRole("button", { name: "Continue with passkey", exact: true }).click();
	const automaticConnections: { response: { id: string; response: { clientDataJSON: string } } }[] =
		[];
	page.on("request", (request) => {
		if (request.url().endsWith("/api/v1/account/wallet/connect") && request.method() === "POST")
			automaticConnections.push(request.postDataJSON());
	});
	await expect(
		signInDialog.getByRole("button", { name: "Create a new account", exact: true }),
	).toHaveCount(0);
	await enrollFixturePasskey(page);
	await page.reload();
	await finishSignup(page);
	const user = (await accountRequest(page, "session")).body.user;
	expect(user.email).toBeNull();
	const keys = (await cdp.send("WebAuthn.getCredentials", authenticator)).credentials;
	expect(keys).toHaveLength(1);
	expect(keys[0]).toMatchObject({ rpId: "localhost", isResidentCredential: true });
	const credentialId = Buffer.from(keys[0]!.credentialId, "base64").toString("base64url");
	expect(automaticConnections.length).toBeGreaterThan(0);
	expect(automaticConnections[0]!.response.id).toBe(credentialId);
	// Fresh enrollment must automatically bind the same native device credential.
	await expect
		.poll(
			async () => {
				const response = await accountRequest(
					page,
					`wallet?expectedAccountId=${encodeURIComponent(user.id)}`,
				);
				return response.body.status;
			},
			{ timeout: 120_000, intervals: [500, 1000] },
		)
		.toBe("ready");
	await page.reload();
	await expect(
		page.getByRole("button", { name: "Verify wallet passkey", exact: true }),
	).toBeVisible();
	const binding = (
		await accountRequest(page, `wallet?expectedAccountId=${encodeURIComponent(user.id)}`)
	).body.wallet;
	expect(binding).toMatchObject({
		accountId: user.id,
		credentialId,
		algorithm: "es256",
		network: "localnet",
		genesisHash: genesis,
		origins: [services.accountOrigin, services.playgroundOrigin],
	});
	const stored = (
		await pool.query('SELECT "publicKey", "credentialID" FROM "passkey" WHERE "userId"=$1', [
			user.id,
		])
	).rows;
	expect(stored).toHaveLength(1);
	expect(stored[0].credentialID).toBe(credentialId);
	const cose = isoCBOR.decodeFirst<Map<number, number | Uint8Array>>(
		new Uint8Array(Buffer.from(stored[0].publicKey, "base64")),
	);
	expect(cose.get(3)).toBe(-7);
	const compressedKey = ECDH.convertKey(
		Buffer.concat([
			Buffer.from([4]),
			Buffer.from(cose.get(-2) as Uint8Array),
			Buffer.from(cose.get(-3) as Uint8Array),
		]),
		"prime256v1",
		undefined,
		undefined,
		"compressed",
	);
	const chainAccount = (await rpc.getAccountInfo(
		new PublicKey(binding.walletAddress),
		"finalized",
	))!;
	expect(chainAccount.owner.toBase58()).toBe(binding.programAddress);
	expect(chainAccount.data[12]).toBe(1);
	expect(Buffer.from(chainAccount.data.subarray(384, 417))).toEqual(compressedKey);
	const initialState = decodePasskeyWalletState(chainAccount.data);
	expect(initialState).toMatchObject({
		algorithm: "es256",
		nonce: 1n,
		activated: true,
		session: null,
		origins: binding.origins,
	});
	const durable = (
		await pool.query(
			'SELECT "status", "chain_state", "receipt" FROM "vegakey_account_wallet" WHERE "account_id"=$1',
			[user.id],
		)
	).rows[0];
	expect(durable.status).toBe("ready");
	expect(durable.chain_state.algorithm).toBe("es256");
	expect(durable.chain_state.activation.nonce).toBe("0");
	const activationClientData = JSON.parse(
		Buffer.from(
			automaticConnections.at(-1)!.response.response.clientDataJSON,
			"base64url",
		).toString(),
	);
	expect(activationClientData).toMatchObject({
		type: "webauthn.get",
		origin: services.accountOrigin,
		challenge: durable.chain_state.activation.challenge,
	});
	await assertActivationReceipt(rpc, durable, binding.programAddress, "es256");
	expect(
		(await rpc.getSignatureStatuses([durable.receipt.signature])).value[0]?.confirmationStatus,
	).toBe("finalized");
	await expect
		.poll(() => rpc.getBalance(new PublicKey(binding.address), "finalized"))
		.toBe(1_000_000_000n);
	const recipient = (await Keypair.generate()).publicKey;
	const before = BigInt(await rpc.getBalance(recipient, "finalized"));
	await page.goto(`${services.playgroundOrigin}/?surface=inline`);
	await page.locator("[data-vegakey-account-launcher]").click();
	await page.getByRole("button", { name: "Continue with passkey", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Authorize this app" })).toBeVisible();
	await page.getByRole("button", { name: "Approve", exact: true }).click();
	await expect(page.getByRole("dialog")).not.toBeVisible();
	expect(
		(await accountRequest(page, `wallet?expectedAccountId=${encodeURIComponent(user.id)}`)).body
			.wallet,
	).toEqual(binding);
	await page.reload();
	await page.getByRole("button", { name: "Manage account", exact: true }).click();
	await page.getByRole("button", { name: "Send", exact: true }).click();
	await page
		.getByRole("textbox", { name: "Recipient address", exact: true })
		.fill(recipient.toBase58());
	await page.getByRole("textbox", { name: "Amount in SOL", exact: true }).fill("0.001");
	const transfer = page.waitForResponse(
		(response) =>
			response.url().endsWith("/api/v1/account/wallet/send") &&
			response.request().method() === "POST",
	);
	await page.getByRole("dialog").getByRole("button", { name: "Send", exact: true }).click();
	const response = await transfer;
	expect(response.status()).toBe(200);
	const sent = await finishSend(page, await response.json(), user.id);
	const approval = response.request().postDataJSON();
	expect(approval.response.id).toBe(credentialId);
	expect(
		JSON.parse(Buffer.from(approval.response.response.clientDataJSON, "base64url").toString()),
	).toMatchObject({ origin: services.playgroundOrigin, type: "webauthn.get" });
	expect(BigInt(await rpc.getBalance(recipient, "finalized"))).toBe(before + 1_000_000n);
	expect((await rpc.getSignatureStatuses([sent.signature])).value[0]?.confirmationStatus).toBe(
		"finalized",
	);
	expect(await accountRequest(page, "wallet/send", approval)).toMatchObject({
		status: 200,
		body: { status: "confirmed", signature: sent.signature },
	});
	expect(BigInt(await rpc.getBalance(recipient, "finalized"))).toBe(before + 1_000_000n);
	const after = decodePasskeyWalletState(
		(await rpc.getAccountInfo(new PublicKey(binding.walletAddress), "finalized"))!.data,
	);
	expect(after.nonce).toBe(2n);
	expect(after.activated).toBe(true);
	expect((await cdp.send("WebAuthn.getCredentials", authenticator)).credentials).toHaveLength(1);
	expect(
		(await pool.query('SELECT count(*)::int AS count FROM "passkey" WHERE "userId"=$1', [user.id]))
			.rows[0].count,
	).toBe(1);
	expect(
		(
			await pool.query(
				'SELECT "status", "signature" FROM "vegakey_account_wallet_send" WHERE "account_id"=$1',
				[user.id],
			)
		).rows,
	).toEqual([{ status: "confirmed", signature: sent.signature }]);
	await page.reload();
	expect(
		(await accountRequest(page, `wallet?expectedAccountId=${encodeURIComponent(user.id)}`)).body
			.wallet,
	).toEqual(binding);
	await writeFile(
		resolve(artifacts, "native-es256-evidence.json"),
		JSON.stringify(
			{
				authenticator:
					"Chromium CTAP2 virtual platform authenticator using native WebAuthn APIs; no physical device claim",
				accountId: user.id,
				database: services.databaseName,
				credentialId,
				origins: binding.origins,
				genesis,
				program: binding.programAddress,
				wallet: binding.walletAddress,
				vault: binding.address,
				activationSignature: durable.receipt.signature,
				sendSignature: sent.signature,
				recipient: recipient.toBase58(),
				recipientDelta: "1000000",
				nonce: after.nonce.toString(),
				credentialCount: 1,
			},
			null,
			2,
		),
	);
});
