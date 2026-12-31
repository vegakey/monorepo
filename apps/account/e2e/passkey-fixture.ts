import type { Page } from "@playwright/test";
import { build } from "vite";

// Enrollment is fixture setup. Shared sign-in only authenticates existing keys.
let bundle: Promise<string> | undefined;
async function fixtureBundle() {
	bundle ??= (async () => {
		const result = await build({
			configFile: false,
			logLevel: "silent",
			build: {
				write: false,
				lib: {
					entry: new URL("../../../packages/widget/src/passkey-account.ts", import.meta.url)
						.pathname,
					formats: ["iife"],
					name: "PasskeyFixture",
				},
			},
		});
		const output = Array.isArray(result) ? result[0]! : result;
		if (!("output" in output)) throw new Error("Expected passkey fixture output");
		const script = output.output.find((item) => item.type === "chunk");
		if (!script || !("code" in script)) throw new Error("Expected passkey fixture script");
		return script.code;
	})();
	return bundle;
}

export async function enrollFixturePasskey(page: Page, wait = true) {
	const code = await fixtureBundle();
	const url = new URL("/e2e-passkey-fixture.js", page.url()).href;
	await page.route(url, (route) => route.fulfill({ contentType: "text/javascript", body: code }));
	await page.addScriptTag({ url });
	await page.evaluate(async (waitForWallet) => {
		const fixture = (
			window as unknown as {
				PasskeyFixture: { createPasskeyAccount(input: { signal: AbortSignal }): Promise<unknown> };
			}
		).PasskeyFixture;
		const enrollment = (async () => {
			let operation = () => fixture.createPasskeyAccount({ signal: new AbortController().signal });
			for (let attempt = 0; ; attempt++) {
				try {
					return await operation();
				} catch (error) {
					if (attempt >= 120 || !(error instanceof Error) || !("resume" in error)) throw error;
					const pending = error as Error & {
						resume(input: { signal: AbortSignal }): Promise<unknown>;
					};
					operation = () => pending.resume({ signal: new AbortController().signal });
					await new Promise((resolve) => setTimeout(resolve, 500));
				}
			}
		})();
		if (waitForWallet) await enrollment;
		else void enrollment.catch(() => {}); // The interruption test deliberately destroys this document.
	}, wait);
}
