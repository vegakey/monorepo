import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { createServer } from "vite";

// Real, signed-out UI only. No auth fixtures, credentials, or transaction actions.
process.env.VEGAKEY_PLAYGROUND_NETWORK = "devnet";
const root = fileURLToPath(new URL("..", import.meta.url));
const output = fileURLToPath(new URL("../../docs/public/screenshots/pq-grants", import.meta.url));
const port = Number(process.env.VEGAKEY_PQ_CAPTURE_PORT ?? 5198);
const origin = `http://127.0.0.1:${port}`;
const viewport = { width: 1440, height: 2200 };
const server = await createServer({
	root,
	configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
	mode: "devnet",
	server: { host: "127.0.0.1", port, strictPort: true, hmr: false, watch: null },
});
let browser;
const errors = [];
const consoleErrors = [];
const mutations = [];
const rpcReads = [];
const captures = [];
try {
	await mkdir(output, { recursive: true });
	await server.listen();
	browser = await chromium.launch({ headless: true });
	const page = await browser.newPage({ viewport, deviceScaleFactor: 1, reducedMotion: "reduce" });
	page.setDefaultTimeout(15_000);
	page.on("pageerror", (error) => errors.push(error.message));
	page.on("console", (message) => {
		if (message.type() === "error") consoleErrors.push(message.text());
	});
	page.on("request", (request) => {
		if (["GET", "HEAD", "OPTIONS"].includes(request.method())) return;
		// Solana JSON-RPC uses POST even for public balance/metadata reads.
		if (request.method() === "POST" && request.url() === "https://api.devnet.solana.com/") {
			const body = request.postDataJSON();
			const methods = (Array.isArray(body) ? body : [body]).map((entry) => entry?.method);
			if (
				methods.every((method) =>
					["getBalance", "getGenesisHash", "getVersion", "getHealth"].includes(method),
				)
			) {
				rpcReads.push(...methods);
				return;
			}
		}
		mutations.push({ method: request.method(), url: request.url(), body: request.postData() });
	});
	const sidebar = page.locator("#configuration-panel");
	async function open(signing) {
		const query = `surface=inline&experience=sign-in-review&permission=sol-budget&keySource=burner&signing=${signing}`;
		await page.goto(`${origin}/?${query}`, { waitUntil: "networkidle" });
		await page.locator("[data-vegakey-account-launcher]").waitFor();
		await page.evaluate(() => document.fonts.ready);
		for (const name of ["Experiences", "Pages", "Surface"]) {
			const button = page.getByRole("button", { name, exact: true });
			if ((await button.getAttribute("aria-expanded")) === "true") await button.click();
		}
		await page.getByRole("button", { name: "Permissions", exact: true }).click();
		await page.getByRole("combobox", { name: "Delegate algorithm", exact: true }).waitFor();
		await page.getByText("Sign in to create a grant.", { exact: true }).waitFor();
		if (await page.getByRole("alert").count()) throw new Error("Unexpected visible alert");
		return query;
	}
	async function capture(
		file,
		query,
		topLocator,
		bottomLocator,
		caption,
		extraLocator,
		pane = sidebar,
	) {
		await page.mouse.move(1100, 60);
		if (await page.locator("vite-error-overlay").count())
			throw new Error("Vite error overlay is visible");
		const side = await pane.boundingBox();
		const top = await topLocator.boundingBox();
		const bottom = await bottomLocator.boundingBox();
		if (!side || !top || !bottom) throw new Error(`Missing crop bounds for ${file}`);
		const extra = extraLocator ? await extraLocator.boundingBox() : null;
		const x = Math.max(0, Math.floor(side.x + 12));
		const y = Math.max(0, Math.floor(top.y - 12));
		const right = Math.max(side.x + side.width - 12, extra ? extra.x + extra.width + 12 : 0);
		const end = Math.max(bottom.y + bottom.height, extra ? extra.y + extra.height : 0);
		const clip = { x, y, width: Math.ceil(right - x), height: Math.ceil(end + 12 - y) };
		if (clip.y + clip.height > viewport.height || clip.x + clip.width > viewport.width)
			throw new Error(
				`Crop exceeds the visible viewport for ${file}; increase viewport dimensions.`,
			);
		await page.screenshot({ path: `${output}/${file}`, clip, animations: "disabled" });
		captures.push({ file, query, dimensions: { width: clip.width, height: clip.height }, caption });
	}
	const permissions = page.getByRole("button", { name: "Permissions", exact: true });
	let query = await open("ml-dsa-44");
	await page.getByRole("combobox", { name: "Delegate algorithm", exact: true }).click();
	await page.getByRole("option", { name: "Winternitz", exact: true }).waitFor();
	await capture(
		"signing-options.png",
		query,
		permissions,
		page.getByRole("option", { name: "Winternitz", exact: true }),
		"Burner keypair selected under Grant signer and the software Delegate algorithm menu; no grant has been created.",
		page.getByRole("listbox"),
	);
	await page.keyboard.press("Escape");
	for (const [signing, file] of [
		["ml-dsa-44", "ml-dsa-settings.png"],
		["falcon-512", "falcon-settings.png"],
		["winternitz", "winternitz-settings.png"],
	]) {
		query = await open(signing);
		await capture(
			file,
			query,
			permissions,
			page.getByText("Sign in to create a grant.", { exact: true }),
			`${signing} configuration with SOL budget, expiry and transaction limit. Signed out; creation is disabled.`,
		);
	}
	const createTransaction = page.getByRole("button", { name: "Create transaction", exact: true });
	const transactionDialog = page.getByRole("dialog", { name: "Create transaction", exact: true });
	if (await transactionDialog.count()) throw new Error("Transaction dialog must start closed");
	await page.getByRole("heading", { name: "Test transaction", exact: true }).waitFor();
	await createTransaction.click();
	await transactionDialog.waitFor();
	await transactionDialog.getByRole("region", { name: "Grant execution", exact: true }).waitFor();
	await transactionDialog.screenshot({
		path: `${output}/execution-controls.png`,
		animations: "disabled",
	});
	const dialogBounds = await transactionDialog.boundingBox();
	if (!dialogBounds) throw new Error("Missing transaction dialog bounds");
	captures.push({
		file: "execution-controls.png",
		query,
		dimensions: {
			width: Math.round(dialogBounds.width),
			height: Math.round(dialogBounds.height),
		},
		caption:
			"Create transaction dialog with Grant execution controls while signed out. No grant state, transaction, receipt, or CPI result is shown.",
	});
	await page.keyboard.press("Escape");
	await transactionDialog.waitFor({ state: "hidden" });
	await page.setViewportSize({ width: 1720, height: 1480 });
	query = await open("falcon-512");
	if (await transactionDialog.count()) throw new Error("Workbench dialog must remain closed");
	const triggerBounds = await createTransaction.boundingBox();
	if (!triggerBounds || triggerBounds.y + triggerBounds.height > 1480)
		throw new Error("Create transaction button must fit in the workbench capture");
	await page.mouse.move(1000, 60);
	await page.screenshot({ path: `${output}/burner-workbench.png`, animations: "disabled" });
	captures.push({
		file: "burner-workbench.png",
		query,
		dimensions: { width: 1720, height: 1480 },
		caption:
			"Signed-out burner configuration and Create transaction button in Permissions on the left, closed transaction dialog, and SDK/React integration examples on the right.",
	});
	if (errors.length || consoleErrors.length)
		throw new Error(`Browser errors: ${JSON.stringify({ errors, consoleErrors })}`);
	if (mutations.length)
		throw new Error(`Unexpected non-read requests: ${JSON.stringify(mutations)}`);
	await writeFile(
		`${output}/manifest.json`,
		JSON.stringify(
			{
				source: "apps/playground/scripts/capture-pq-guides.mjs",
				network: "devnet",
				origin: "http://127.0.0.1:<VEGAKEY_PQ_CAPTURE_PORT or 5198>",
				command: "node apps/playground/scripts/capture-pq-guides.mjs",
				viewport,
				deviceScaleFactor: 1,
				browser: "Playwright Chromium (headless)",
				state:
					"Fresh signed-out browser context; actual current playground UI, no route or identity fixtures.",
				omissions: [
					"Configuration illustrations, not completed transactions or proof of PQ verification before CPI.",
					"No sign-in, passkey prompts, key generation, grant enrollment, signing, simulation, broadcast, revocation or deployment.",
					"No wallet state, account identity, credential, transaction receipt, RPC logs or CPI outcome is fabricated.",
					"Surrounding workbench cropped for readable controls; execution controls retain the real signed-out disabled state.",
				],
				browserErrors: errors,
				consoleErrors,
				nonReadRequests: mutations,
				rpcReads,
				captures,
			},
			null,
			"\t",
		) + "\n",
	);
	console.log(
		JSON.stringify(
			{ captures, browserErrors: errors, consoleErrors, nonReadRequests: mutations },
			null,
			2,
		),
	);
} finally {
	await browser?.close();
	await server.close();
}
