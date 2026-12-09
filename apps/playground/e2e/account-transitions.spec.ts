import { expect, test } from "@playwright/test";

for (const scenario of [
	{ name: "desktop", viewport: { width: 1280, height: 900 }, reducedMotion: "no-preference" },
	{
		name: "desktop reduced motion",
		viewport: { width: 1280, height: 900 },
		reducedMotion: "reduce",
	},
	{ name: "compact", viewport: { width: 390, height: 668 }, reducedMotion: "no-preference" },
] as const) {
	test(`email page transitions: ${scenario.name}`, async ({ page, context }, testInfo) => {
		await page.setViewportSize(scenario.viewport);
		await page.emulateMedia({ reducedMotion: scenario.reducedMotion });
		await page.clock.install();
		const unexpectedRequests: string[] = [];
		const starts: (() => void)[] = [];
		await context.route(/^https?:\/\/(?!127\.0\.0\.1:)/, (route) => {
			unexpectedRequests.push(route.request().url());
			return route.abort();
		});
		await context.route("**/src/localnet-config.ts*", (route) =>
			route.fulfill({
				contentType: "text/javascript",
				body: 'export const playgroundNetwork="localnet", playgroundNetworkLabel="Solana Localnet", playgroundLocalnetEnabled=true, playgroundTestWalletEnabled=true, playgroundRpcUrl="/unused-rpc";',
			}),
		);
		await context.route("**/unused-rpc", (route) => route.abort());
		await context.route("**/__vegakey/localnet/**", (route) => route.abort());
		await context.route("**/api/v1/account/**", async (route) => {
			const path = new URL(route.request().url()).pathname.replace("/api/v1/account/", "");
			if (path === "session") return route.fulfill({ json: { expiresAt: null, user: null } });
			if (path === "start") {
				expect(route.request().postDataJSON()).toMatchObject({
					email: "person@example.test",
					method: "email-code",
				});
				await new Promise<void>((resolve) => starts.push(resolve));
				return route.fulfill({ json: { next: "verification" } });
			}
			unexpectedRequests.push(path);
			return route.fulfill({ status: 500, json: { error: { message: `Unexpected: ${path}` } } });
		});
		await page.goto("/?surface=inline&emailEnabled=true");
		const launcher = page.locator("[data-vegakey-account-launcher]");
		await expect(launcher).toBeEnabled();
		await launcher.click();
		const surface = page.locator("[data-vegakey-account-surface]");
		const email = surface.getByRole("textbox", { name: "Email address" });
		await expect(email).toBeVisible();
		await expect(page.locator("[data-vegakey-account-dialog]")).toHaveAttribute(
			"data-presentation",
			scenario.name === "compact" ? "drawer" : "modal",
		);
		// Finish the modal/drawer entrance before measuring internal page changes.
		await expect
			.poll(() =>
				page
					.locator("[data-vegakey-account-dialog-shell]")
					.evaluate(
						(element) =>
							element.getAnimations().filter((animation) => animation.playState === "running")
								.length,
					),
			)
			.toBe(0);
		// Watch the real page node and every animation frame, including interrupted reveals.
		const monitor = await surface.evaluateHandle((element) => {
			const pageNode = element.querySelector<HTMLElement>("[data-vegakey-account-page]")!;
			const fixed = [
				element.closest("[data-vegakey-account-dialog-shell]")!,
				element,
				element.querySelector("header")!,
				element.querySelector("[data-vegakey-account-footer]")!,
			];
			// This helper must live in the browser-serialized callback.
			// eslint-disable-next-line unicorn/consistent-function-scoping
			const bounds = (node: Element) => {
				const { x, y, width, height } = node.getBoundingClientRect();
				return [x, y, width, height];
			};
			const initial = fixed.map(bounds);
			const state = {
				animations: [] as { frames: ComputedKeyframe[]; duration: number }[],
				maxMovement: 0,
				worst: {} as unknown,
				transforms: [] as string[],
				remounted: false,
				watchIdentifier: false,
				idleIdentifierFrames: 0,
				running: true,
			};
			const original = Element.prototype.animate;
			Element.prototype.animate = function (...args) {
				const animation = original.apply(this, args);
				if (this === pageNode && animation.effect instanceof KeyframeEffect)
					state.animations.push({
						frames: animation.effect.getKeyframes(),
						duration: Number(animation.effect.getTiming().duration),
					});
				return animation;
			};
			const sample = () => {
				if (!state.running) return;
				state.remounted ||= element.querySelector("[data-vegakey-account-page]") !== pageNode;
				// Only watch the API handoff: returning to this form via Back is intentional.
				if (state.watchIdentifier) {
					const identifier = element.querySelector<HTMLInputElement>(
						'[aria-label="Email address"]',
					);
					if (identifier && !identifier.disabled) state.idleIdentifierFrames += 1;
				}
				fixed.forEach((node, index) => {
					bounds(node).forEach((value, axis) => {
						const movement = Math.abs(value - initial[index]![axis]!);
						if (movement > state.maxMovement)
							state.worst = {
								index,
								axis,
								initial,
								current: fixed.map(bounds),
								heading: element.querySelector("h2")?.textContent,
							};
						state.maxMovement = Math.max(state.maxMovement, movement);
					});
				});
				const style = getComputedStyle(pageNode);
				if (style.transform !== "none" || style.translate !== "none" || style.scale !== "none")
					state.transforms.push(`${style.transform}/${style.translate}/${style.scale}`);
				requestAnimationFrame(sample);
			};
			requestAnimationFrame(sample);
			return state;
		});
		const animationCount = () => monitor.evaluate((state) => state.animations.length);
		const expectedReveals = (count: number) => (scenario.reducedMotion === "reduce" ? 0 : count);
		if (scenario.name === "desktop")
			await surface.screenshot({ path: testInfo.outputPath("email-entry.png") });
		await email.fill("person@example.test");
		await surface.getByRole("button", { name: "Continue with email", exact: true }).click();
		await expect.poll(() => starts.length).toBe(1);
		await expect(surface.getByRole("button", { name: "Checking…", exact: true })).toBeDisabled();
		expect(await animationCount()).toBe(0);
		await monitor.evaluate((state) => {
			state.watchIdentifier = true;
		});
		starts[0]!();
		const firstDigit = surface.getByLabel("Digit 1", { exact: true });
		await expect(firstDigit).toBeFocused();
		await expect.poll(animationCount).toBe(expectedReveals(1));
		await page.keyboard.type("123");
		await expect(surface.getByLabel("Digit 3", { exact: true })).toHaveValue("3");
		await expect(surface.getByLabel("Digit 4", { exact: true })).toBeFocused();
		await monitor.evaluate((state) => {
			state.watchIdentifier = false;
		});
		// Dispatch immediately so the back/retry can interrupt an active 150ms reveal.
		await surface
			.getByRole("button", { name: "Use a different email", exact: true })
			.dispatchEvent("click");
		await expect(email).toHaveValue("person@example.test");
		await expect(email).toBeFocused();
		await surface
			.getByRole("button", { name: "Continue with email", exact: true })
			.dispatchEvent("click");
		await expect.poll(() => starts.length).toBe(2);
		await expect.poll(animationCount).toBe(expectedReveals(2));
		await monitor.evaluate((state) => {
			state.watchIdentifier = true;
		});
		starts[1]!();
		await expect(firstDigit).toBeFocused();
		await page.keyboard.type("456");
		await expect(surface.getByLabel("Digit 3", { exact: true })).toHaveValue("6");
		await expect(surface.getByLabel("Digit 4", { exact: true })).toBeFocused();
		await expect.poll(animationCount).toBe(expectedReveals(3));
		await expect(surface.getByRole("button", { name: /Resend in 2\ds/ })).toBeDisabled();
		expect(await animationCount()).toBe(expectedReveals(3));
		if (scenario.name === "desktop")
			await surface.screenshot({ path: testInfo.outputPath("email-code.png") });
		for (let second = 0; second < 30; second += 1) await page.clock.fastForward(1000);
		await surface.getByRole("button", { name: "Resend code", exact: true }).click();
		await expect.poll(() => starts.length).toBe(3);
		await expect(firstDigit).toBeDisabled();
		expect(await animationCount()).toBe(expectedReveals(3));
		starts[2]!();
		await expect(firstDigit).toBeEnabled();
		await expect(surface.getByRole("button", { name: "Resend in 30s" })).toBeDisabled();
		await page.clock.runFor(200);
		const result = await monitor.evaluate((state) => {
			state.running = false;
			return state;
		});
		expect(result.animations).toHaveLength(expectedReveals(3));
		for (const animation of result.animations) {
			expect(animation.duration).toBe(150);
			expect(animation.frames.map((frame) => Number(frame.opacity))).toEqual([0, 1]);
			for (const frame of animation.frames)
				expect(
					Object.keys(frame).filter(
						(key) => !["offset", "computedOffset", "easing", "composite", "opacity"].includes(key),
					),
				).toEqual([]);
		}
		expect(result.remounted).toBe(false);
		expect(result.idleIdentifierFrames).toBe(0);
		expect(result.transforms).toEqual([]);
		expect(result.maxMovement, JSON.stringify(result.worst)).toBeLessThanOrEqual(1);
		expect(unexpectedRequests).toEqual([]);
	});
}
