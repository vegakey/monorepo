import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { createServer } from "vite";

// Capture the real workbench. Devnet avoids requiring a running Surfpool instance.
process.env.VEGAKEY_PLAYGROUND_NETWORK = "devnet";
const root = fileURLToPath(new URL("..", import.meta.url));
const output = fileURLToPath(new URL("../../docs/public/screenshots", import.meta.url));
const port = Number(process.env.VEGAKEY_DOCS_CAPTURE_PORT ?? 5197);
const server = await createServer({
	root,
	configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
	mode: "devnet",
	server: { host: "127.0.0.1", port, strictPort: true },
});
const origin = `http://127.0.0.1:${port}`;
const captures = [
	{
		file: "playground-glass.png",
		query: "color=glass&radius=pill&size=md",
		label: "Glass, medium, XXL corners",
	},
	{
		file: "playground-white-square.png",
		query: "color=white&radius=none&size=md&fontWeight=600",
		label: "White, medium, square corners, semibold",
	},
	{
		file: "playground-blue.png",
		query: "color=blue&radius=md&size=lg&fontWeight=500",
		label: "Vegakey blue, large, medium corners",
	},
	{
		file: "playground-icon-only.png",
		query: "color=glass&radius=pill&size=md&iconOnly=true",
		label: "Glass, icon only",
	},
];
let browser;
try {
	await mkdir(output, { recursive: true });
	await server.listen();
	browser = await chromium.launch({ headless: true });
	const page = await browser.newPage({
		viewport: { width: 1440, height: 1080 },
		deviceScaleFactor: 1,
		reducedMotion: "reduce",
	});
	page.setDefaultTimeout(15_000);
	const errors = [];
	page.on("pageerror", (error) => errors.push(error.message));
	for (const capture of captures) {
		await page.goto(`${origin}/?surface=inline&${capture.query}`, {
			waitUntil: "domcontentloaded",
		});
		await page.locator("[data-vegakey-account-launcher]").waitFor();
		await page.evaluate(() => document.fonts.ready);
		for (const name of ["Experiences", "Pages", "Surface"]) {
			const section = page.getByRole("button", { name, exact: true });
			if ((await section.getAttribute("aria-expanded")) === "true") await section.click();
		}
		const buttonSettings = page.getByRole("button", { name: "Button", exact: true });
		if ((await buttonSettings.getAttribute("aria-expanded")) === "false")
			await buttonSettings.click();
		if (capture.query.includes("color=glass")) {
			await page.waitForFunction(() =>
				document
					.querySelector("[data-vegakey-liquid-glass]")
					?.style.getPropertyValue("--lg-filter"),
			);
		}
		await page.screenshot({ path: `${output}/${capture.file}`, timeout: 15_000 });
		const bounds = await page.locator("[data-vegakey-account-launcher]").boundingBox();
		if (!bounds) throw new Error("The launcher has no visible bounds.");
		await page.screenshot({
			path: `${output}/${capture.file.replace("playground-", "button-")}`,
			clip: {
				x: Math.round(bounds.x + bounds.width / 2 - 180),
				y: Math.round(bounds.y + bounds.height / 2 - 80),
				width: 360,
				height: 160,
			},
			timeout: 15_000,
		});
	}
	await page.goto(`${origin}/?surface=inline&color=glass&radius=pill&size=md`, {
		waitUntil: "domcontentloaded",
	});
	await page.locator("[data-vegakey-account-launcher]").click();
	const dialog = page.getByRole("dialog", { name: "Account preview" });
	await dialog.getByRole("heading", { name: "Sign in to Vegakey Playground" }).waitFor();
	await dialog.screenshot({ path: `${output}/sign-in.png`, timeout: 15_000 });
	await page.keyboard.press("Escape");
	await page.goto(`${origin}/popup?mode=sign-in-review&radius=md&size=md`, {
		waitUntil: "domcontentloaded",
	});
	await page.getByRole("heading", { name: "Authorize this app" }).waitFor();
	await page
		.locator("[data-vegakey-account-surface]")
		.screenshot({ path: `${output}/sign-in-review.png`, timeout: 15_000 });
	if (errors.length) throw new Error(`Browser errors: ${errors.join("; ")}`);
	await writeFile(
		`${output}/manifest.json`,
		JSON.stringify(
			{
				source: "apps/playground/scripts/capture-docs.mjs",
				network: "devnet",
				viewport: { width: 1440, height: 1080 },
				captures: captures.map(({ file, query, label }) => ({ file, query, label })),
				pages: ["sign-in.png", "sign-in-review.png"],
			},
			null,
			"\t",
		) + "\n",
	);
	console.log(`Captured ${captures.length * 2 + 2} playground screenshots in ${output}`);
} finally {
	await browser?.close();
	await server.close();
}
