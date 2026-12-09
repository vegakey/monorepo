import { copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { createServer } from "vite";

// Export the real MD glass launcher at 4×, preserving its type, mark and spacing.
const appRoot = fileURLToPath(new URL("..", import.meta.url));
const outputPath = fileURLToPath(new URL("../../docs/public/open-graph.png", import.meta.url));
const playgroundOutputPath = fileURLToPath(new URL("../public/open-graph.png", import.meta.url));
const accountOutputPath = fileURLToPath(
	new URL("../../account/public/open-graph.png", import.meta.url),
);
const server = await createServer({
	root: appRoot,
	configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
	server: { host: "127.0.0.1", port: 5196, strictPort: true },
});
let browser;
try {
	await server.listen();
	browser = await chromium.launch({ headless: true });
	const page = await browser.newPage({
		viewport: { width: 600, height: 315 },
		deviceScaleFactor: 2,
		reducedMotion: "reduce",
	});
	await page.goto("http://127.0.0.1:5196/?color=glass&radius=pill&size=md");
	await page.locator("[data-vegakey-liquid-glass]").waitFor();
	await page.evaluate(() => document.fonts.ready);
	await page.evaluate(() => {
		const main = document.querySelector("#renderer");
		const section = document.querySelector("#account-preview");
		const frame = document.querySelector('[data-testid="account-preview-frame"]');
		const stage = frame.parentElement;
		// Retain the mounted component, its theme owner and Glisse's live backdrop.
		main.replaceChildren(section);
		section.replaceChildren(stage);
		Object.assign(main.style, {
			display: "block",
			zoom: "2",
			width: "300px",
			height: "157.5px",
			minHeight: "0",
			overflow: "hidden",
		});
		Object.assign(section.style, { display: "block", width: "100%", height: "100%" });
		Object.assign(stage.style, {
			width: "100%",
			height: "100%",
			padding: "0",
			boxSizing: "border-box",
		});
		Object.assign(frame.style, { width: "100%", height: "100%", maxWidth: "none" });
		document.documentElement.style.overflow = "hidden";
		document.body.style.margin = "0";
	});
	await page.waitForFunction(() =>
		document.querySelector("[data-vegakey-liquid-glass]").style.getPropertyValue("--lg-filter"),
	);
	await page.evaluate(
		() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
	);
	const layout = await page.locator("[data-vegakey-account-launcher]").evaluate((element) => {
		const mark = element.querySelector("[data-vegakey-world-mark]");
		const rect = element.getBoundingClientRect();
		const style = getComputedStyle(element);
		return {
			x: rect.x * 2,
			y: rect.y * 2,
			width: rect.width * 2,
			height: rect.height * 2,
			nativeFontSize: style.fontSize,
			nativeIconSize: Number.parseFloat(getComputedStyle(mark).width),
			nativegakeyp: getComputedStyle(mark.parentElement).marginInlineEnd,
			nativeHeight: Number.parseFloat(style.height),
		};
	});
	if (
		layout.nativeFontSize !== "16px" ||
		layout.nativeIconSize !== 24 ||
		layout.nativegakeyp !== "8px" ||
		layout.nativeHeight !== 48
	)
		throw new Error(`Unexpected launcher proportions: ${JSON.stringify(layout)}`);
	await page.screenshot({ path: outputPath });
	await copyFile(outputPath, playgroundOutputPath);
	await copyFile(outputPath, accountOutputPath);
	console.log(JSON.stringify({ poster: outputPath, ...layout }));
} finally {
	await browser?.close();
	await server.close();
}
