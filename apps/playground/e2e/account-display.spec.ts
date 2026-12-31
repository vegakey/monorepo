import { expect, test } from "@playwright/test";

for (const { status, width } of [
	{ status: "ready", width: 1280 },
	{ status: "pending", width: 320 },
]) {
	test(`shows the saved ${status} Devnet Solana Pay QR with RPC unavailable at ${width}px`, async ({
		page,
	}, info) => {
		const user = { id: "receiving-account", email: "person@example.test", name: "Person" };
		const address = "4jUQdA6XQ65xDdgfyUyqz9bNXBfXm7nQ3XuJ5makaYkV";
		const requests: string[] = [];
		await page.setViewportSize({ width, height: 800 });
		await page.emulateMedia({ reducedMotion: "reduce" });
		await page.route("**/api/v1/account/**", async (route) => {
			const request = route.request();
			const url = new URL(request.url());
			const path = url.pathname.replace("/api/v1/account/", "");
			requests.push(`${request.method()} ${path}`);
			if (path === "session")
				return route.fulfill({ json: { expiresAt: Date.UTC(2099, 0, 1), user } });
			if (path === "wallet/receive") {
				expect(url.searchParams.get("network")).toBe("devnet");
				expect(url.searchParams.get("expectedAccountId")).toBe(user.id);
				return route.fulfill({
					json: {
						status,
						wallet: {
							accountId: user.id,
							passkeyId: "root",
							credentialId: "credential",
							programAddress: "program",
							walletAddress: "state",
							address,
							genesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
							network: "devnet",
							rpId: "localhost",
							origins: ["http://localhost"],
						},
					},
				});
			}
			return route.fulfill({ status: 503, json: { error: { message: "RPC unavailable" } } });
		});
		const rpcRequests: string[] = [];
		await page.route(/(?:api\.devnet\.solana\.com|__vegakey\/devnet\/rpc)/, (route) => {
			rpcRequests.push(route.request().url());
			return route.abort("failed");
		});
		await page.goto("/popup?mode=receive&network=devnet&appearance=light");
		const surface = page.locator("[data-vegakey-account-surface]");
		const qr = surface.getByRole("img", { name: "SOL receiving address QR code" });
		await expect(qr).toBeVisible();
		await expect(qr).toHaveAttribute("data-value", `solana:${address}`);
		await expect(qr.locator("path")).not.toHaveCount(0);
		await expect(surface.getByLabel("Receiving address", { exact: true })).toHaveText(address);
		await expect(
			surface.getByText(
				/Set up your wallet|Connect an account provider|alex@example.test|Preview account management/,
			),
		).toHaveCount(0);
		expect(requests).toContain("GET wallet/receive");
		expect(
			requests.filter((request) => request !== "GET session" && request !== "GET wallet/receive"),
		).toEqual([]);
		expect(rpcRequests).toEqual([]);
		await surface.screenshot({ path: info.outputPath("receive.png") });
		await qr.locator("..").screenshot({ path: info.outputPath("solana-pay-qr.png") });
	});
}

const launcherCases = [
	{ session: "restored", query: "radius=pill", reduced: false, iconOnly: false },
	{ session: "signed-out", query: "radius=md", reduced: false, iconOnly: false },
	{ session: "unavailable", query: "radius=sm", reduced: false, iconOnly: false },
	{ session: "restored", query: "radius=none", reduced: false, iconOnly: false },
	{ session: "restored", query: "radius=lg", reduced: true, iconOnly: false },
	{ session: "restored", query: "radius=xl&showMark=false", reduced: false, iconOnly: false },
	{ session: "restored", query: "radius=md&iconOnly=true", reduced: false, iconOnly: true },
] as const;

for (const { session, query, reduced, iconOnly } of launcherCases) {
	test(`reveals the initial launcher from its flower: ${session}, ${query}, reduced=${reduced}`, async ({
		page,
	}, testInfo) => {
		await page.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
		const user = { id: "restored-account", email: "restored@example.test", name: "Restored" };
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let releaseWallet!: () => void;
		const walletGate = new Promise<void>((resolve) => {
			releaseWallet = resolve;
		});
		let walletRequested = false;
		await page.route("**/api/v1/account/**", async (route) => {
			const path = new URL(route.request().url()).pathname.replace("/api/v1/account/", "");
			if (path === "session") {
				await gate;
				return route.fulfill(
					session === "unavailable"
						? { status: 503, json: { error: { code: "auth_unavailable" } } }
						: {
								json: {
									expiresAt: session === "restored" ? Date.UTC(2099, 0, 1) : null,
									user: session === "restored" ? user : null,
								},
							},
				);
			}
			if (path === "wallet") {
				walletRequested = true;
				await walletGate;
				return route.fulfill({
					json: {
						status: "ready",
						wallet: {
							accountId: user.id,
							passkeyId: "root",
							credentialId: "credential",
							programAddress: "program",
							walletAddress: "state",
							address: "4jUQdA6XQ65xDdgfyUyqz9bNXBfXm7nQ3XuJ5makaYkV",
							genesisHash: "genesis",
							network: "devnet",
							rpId: "localhost",
							origins: ["http://localhost"],
						},
					},
				});
			}
			return route.fulfill({ json: { lamports: "0", status: "none" } });
		});
		await page.addInitScript(() => {
			const labels: string[] = [];
			Object.assign(window, { launcherLabels: labels });
			new MutationObserver(() => {
				const button = document.querySelector("[data-vegakey-account-launcher]");
				if (button) labels.push(button.textContent ?? "");
			}).observe(document, { childList: true, subtree: true, characterData: true });
		});
		try {
			await page.goto(`/?${query}`);
			const launcher = page.locator("[data-vegakey-account-launcher]");
			await expect(launcher).toHaveText("");
			await expect(launcher.locator("svg")).toBeVisible();
			await expect(launcher).toHaveAccessibleName("Checking your account…");
			await expect(launcher).toHaveAttribute("data-icon-only", "true");
			await expect(launcher).toBeDisabled();
			await expect(launcher).toHaveAttribute("aria-busy", "true");
			const initial = await launcher.evaluate((button) => {
				const box = button.getBoundingClientRect();
				return {
					width: box.width,
					height: box.height,
					radius: getComputedStyle(button).borderRadius,
				};
			});
			expect(initial.width).toBeCloseTo(initial.height, 0);
			const sampling = launcher.evaluate(async (button) => {
				const viewport = button.ownerDocument.defaultView!;
				// Range rectangles include layout projection. Walk every ancestor because the
				// label's own opacity misses both its reveal wrapper and the stage entrance.
				function painted(element: Element | null, rectangles: DOMRect[]) {
					let opacity = element ? 1 : 0;
					let left = 0;
					let top = 0;
					let right = viewport.innerWidth;
					let bottom = viewport.innerHeight;
					for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
						const style = getComputedStyle(ancestor);
						opacity *= Number(style.opacity);
						if (style.visibility !== "visible" || style.display === "none") opacity = 0;
						const box = ancestor.getBoundingClientRect();
						if (/(hidden|clip|scroll|auto)/.test(style.overflowX)) {
							left = Math.max(left, box.left);
							right = Math.min(right, box.right);
						}
						if (/(hidden|clip|scroll|auto)/.test(style.overflowY)) {
							top = Math.max(top, box.top);
							bottom = Math.min(bottom, box.bottom);
						}
						if (style.clipPath !== "none") {
							// The launcher uses inset clips. Resolve percentages against its
							// projected rectangle rather than its untransformed layout width.
							const inset = /^inset\(([^)]+)\)$/.exec(style.clipPath);
							if (!inset) throw new Error(`Unsupported launcher clip: ${style.clipPath}`);
							const values = inset[1]!.split(" round ")[0]!.trim().split(/\s+/);
							const [a, b = a, c = a, d = b] = values;
							function distance(value: string, vertical: boolean) {
								const size = vertical ? box.height : box.width;
								const scale =
									size /
									((ancestor as HTMLElement)[vertical ? "offsetHeight" : "offsetWidth"] || size);
								return Number.parseFloat(value) * (value.endsWith("%") ? size / 100 : scale);
							}
							left = Math.max(left, box.left + distance(d!, false));
							right = Math.min(right, box.right - distance(b!, false));
							top = Math.max(top, box.top + distance(a!, true));
							bottom = Math.min(bottom, box.bottom - distance(c!, true));
						}
					}
					let area = 0;
					let visibleArea = 0;
					for (const box of rectangles) {
						area += box.width * box.height;
						visibleArea +=
							Math.max(0, Math.min(right, box.right) - Math.max(left, box.left)) *
							Math.max(0, Math.min(bottom, box.bottom) - Math.max(top, box.top));
					}
					const fraction = area ? visibleArea / area : 0;
					return { opacity, fraction, visibility: opacity * fraction };
				}
				function geometry(element: Element | null) {
					if (!element) return null;
					const box = element.getBoundingClientRect();
					return {
						x: box.x,
						y: box.y,
						width: box.width,
						height: box.height,
						transform: viewport.getComputedStyle(element).transform,
					};
				}
				function snapshot() {
					const box = button.getBoundingClientRect();
					const label = button.querySelector("[data-vegakey-launcher-label-state]");
					const glyphs: DOMRect[] = [];
					if (label) {
						const nodes = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
						for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
							for (let index = 0; index < (node.textContent?.length ?? 0); index++) {
								if (!node.textContent![index]!.trim()) continue;
								const range = document.createRange();
								range.setStart(node, index);
								range.setEnd(node, index + 1);
								glyphs.push(...range.getClientRects());
							}
						}
					}
					const icon = button.querySelector("svg");
					const iconBox = icon?.getBoundingClientRect();
					return {
						time: performance.now(),
						styles: {
							width: (button as HTMLElement).style.width,
							paddingInline: (button as HTMLElement).style.paddingInline,
							computedPadding: getComputedStyle(button).paddingInline,
							justifyContent: getComputedStyle(button).justifyContent,
							minWidth: getComputedStyle(button).minWidth,
						},
						geometry: {
							root: geometry(button),
							content: geometry(
								icon?.parentElement?.parentElement ??
									label?.parentElement?.parentElement?.parentElement ??
									null,
							),
							icon: geometry(icon),
							label: geometry(label),
						},
						width: box.width,
						height: box.height,
						transform: getComputedStyle(button).transform,
						pending: button.getAttribute("aria-busy") === "true",
						label: painted(label, glyphs),
						icon: {
							...painted(icon, iconBox ? [iconBox] : []),
							x: iconBox ? iconBox.x + iconBox.width / 2 : null,
							y: iconBox ? iconBox.y + iconBox.height / 2 : null,
						},
					};
				}
				return new Promise<Array<ReturnType<typeof snapshot>>>((resolve) => {
					const frames = [snapshot()];
					const start = performance.now();
					function sample() {
						frames.push(snapshot());
						if (performance.now() - start < 1000) requestAnimationFrame(sample);
						else resolve(frames);
					}
					requestAnimationFrame(sample);
				});
			});
			// Begin sampling before either request resolves, including the first resolved paint.
			await page.evaluate(
				() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
			);
			release();
			if (session === "restored") {
				await expect.poll(() => walletRequested).toBe(true);
				await expect(launcher).toHaveText("");
				await expect(launcher).toBeDisabled();
			}
			releaseWallet();
			await expect(launcher).toHaveText(
				iconOnly ? "" : session === "restored" ? "Sign out" : "Sign in",
			);
			await expect(launcher).toBeEnabled();
			await expect(launcher).toHaveAttribute("aria-busy", "false");
			const frames = await sampling;
			await testInfo.attach("launcher-reveal-frames", {
				body: JSON.stringify(frames, null, 2),
				contentType: "application/json",
			});
			const final = await launcher.evaluate((button) => {
				const box = button.getBoundingClientRect();
				return {
					width: box.width,
					height: box.height,
					radius: getComputedStyle(button).borderRadius,
				};
			});
			expect(final.radius).toBe(initial.radius);
			expect(final.height).toBeCloseTo(initial.height, 0);
			if (iconOnly) expect(final.width).toBeCloseTo(initial.width, 0);
			else expect(final.width).toBeGreaterThan(initial.width + 16);
			if (session === "restored" && !iconOnly && !reduced) {
				expect(
					frames.some((frame) => frame.width > initial.width + 1 && frame.width < final.width - 1),
				).toBe(true);
				expect(frames.every((frame) => Math.abs(frame.height - initial.height) < 1)).toBe(true);
			}
			if (reduced) expect(frames.every((frame) => frame.transform === "none")).toBe(true);
			if (!reduced && !iconOnly) {
				// Check the slow final pixel separately from the broad continuity gate.
				// Compare with recent velocity so legitimate smooth movement and delayed
				// RAF callbacks pass. An isolated cleanup snap cannot borrow that budget.
				let settlingFrames = 0;
				for (let index = 2; index < frames.length; index++) {
					const before = frames[index - 2]!;
					const previous = frames[index - 1]!;
					const current = frames[index]!;
					if (
						previous.pending ||
						Math.abs(previous.width - final.width) > 1 ||
						Math.abs(current.width - final.width) > 1
					)
						continue;
					settlingFrames++;
					const elapsedRatio =
						(current.time - previous.time) / Math.max(1, previous.time - before.time);
					for (const part of ["root", "content", "icon", "label"] as const) {
						const a = before.geometry[part];
						const b = previous.geometry[part];
						const c = current.geometry[part];
						if (!a || !b || !c) continue;
						for (const axis of ["x", "y", "width", "height"] as const) {
							const movement = Math.abs(c[axis] - b[axis]);
							const smoothBudget = Math.abs(b[axis] - a[axis]) * elapsedRatio * 1.5;
							expect(
								movement,
								`${part}.${axis} settles without an abrupt final snap at frame ${index}`,
							).toBeLessThanOrEqual(0.1 + smoothBudget);
						}
					}
				}
				expect(settlingFrames, "captures the settled tail of the reveal").toBeGreaterThanOrEqual(3);
			}

			expect(frames[0]!.pending).toBe(true);
			expect(
				frames.filter((frame) => frame.pending).every((frame) => frame.label.visibility === 0),
			).toBe(true);
			if (iconOnly) {
				expect(frames.every((frame) => frame.label.visibility === 0)).toBe(true);
			} else {
				const firstVisible = frames.findIndex((frame) => frame.label.visibility >= 0.2);
				expect(firstVisible, "the resolved label becomes visibly painted").toBeGreaterThanOrEqual(
					0,
				);
				// Small spring/antialiasing changes are harmless. Once text is substantial,
				// a new clip or fade must never make it disappear before the morph finishes.
				expect(
					Math.min(...frames.slice(firstVisible).map((frame) => frame.label.visibility)),
					"visible label must not disappear during the initial reveal",
				).toBeGreaterThanOrEqual(0.1);
				expect(frames.at(-1)!.label.visibility).toBeGreaterThan(0.9);
				if (reduced) {
					expect(
						frames.filter((frame) => !frame.pending).every((frame) => frame.label.visibility > 0.9),
					).toBe(true);
				}
			}
			if (!query.includes("showMark=false")) {
				expect(
					frames.every((frame) => frame.icon.fraction > 0.85),
					"flower stays inside every clip",
				).toBe(true);
				const firstVisible = frames.findIndex((frame) => frame.icon.visibility >= 0.2);
				expect(firstVisible, "the flower becomes visibly painted").toBeGreaterThanOrEqual(0);
				expect(frames.slice(firstVisible).every((frame) => frame.icon.visibility >= 0.1)).toBe(
					true,
				);
				if (!reduced) {
					for (let index = 1; index < frames.length; index++) {
						const previous = frames[index - 1]!;
						const current = frames[index]!;
						const movement = Math.hypot(
							current.icon.x! - previous.icon.x!,
							current.icon.y! - previous.icon.y!,
						);
						expect(
							movement,
							"flower moves continuously through projection and stage entrance",
						).toBeLessThan(4 + (current.time - previous.time) * 0.75);
					}
				}
			}
			if (session === "restored") {
				expect(
					await page.evaluate(
						() => (window as Window & { launcherLabels?: string[] }).launcherLabels,
					),
				).not.toContain("Sign in");
				await page.evaluate(() => window.dispatchEvent(new Event("focus")));
				await expect(launcher).toHaveText(iconOnly ? "" : "Sign out");
				await expect(launcher).toBeEnabled();
			}
		} finally {
			release();
			releaseWallet();
		}
	});
}
for (const presentation of ["inline", "popup"] as const) {
	for (const appearance of ["light", "dark"] as const) {
		test(`keeps cached wallet and receive data while refreshing ${presentation} ${appearance}`, async ({
			page,
			context,
		}) => {
			const user = { id: "cached-account", email: "cached@example.test", name: "Cached" };
			const address = "4jUQdA6XQ65xDdgfyUyqz9bNXBfXm7nQ3XuJ5makaYkV";
			const binding = {
				accountId: user.id,
				passkeyId: "root",
				credentialId: "credential",
				programAddress: "program",
				walletAddress: "state",
				address,
				genesisHash: "genesis",
				network: "devnet",
				rpId: "localhost",
				origins: ["http://localhost"],
			};
			let hold = false;
			let amount = "1000000000";
			let release!: () => void;
			const gate = new Promise<void>((resolve) => {
				release = resolve;
			});
			let waiting = 0;
			let activityUnavailable = false;
			await context.route("**/api/v1/account/**", async (route) => {
				const path = new URL(route.request().url()).pathname.replace("/api/v1/account/", "");
				if (path === "session")
					return route.fulfill({ json: { expiresAt: user ? Date.UTC(2099, 0, 1) : null, user } });
				if (path === "wallet" || path === "wallet/balance") {
					if (hold) {
						waiting++;
						await gate;
					}
					return route.fulfill({
						json:
							path === "wallet"
								? { status: "ready", wallet: binding }
								: { address, network: "devnet", lamports: amount },
					});
				}
				if (path === "wallet/send")
					return route.fulfill(
						activityUnavailable
							? {
									status: 503,
									json: { error: { message: "Account activity temporarily unavailable." } },
								}
							: { json: { status: "none" } },
					);
				throw new Error(`Unexpected account request ${path}`);
			});
			await page.goto(`/?surface=${presentation}&appearance=${appearance}`);
			await expect
				.poll(() =>
					page.evaluate(() =>
						(window as Window & { vegakeyWalletDisplay?: () => { balance: bigint | null } | null })
							.vegakeyWalletDisplay?.()
							?.balance?.toString(),
					),
				)
				.toBe("1000000000");
			hold = true;
			const open = async () => {
				const opened = presentation === "popup" ? page.waitForEvent("popup") : null;
				await page
					.getByRole("complementary", { name: "Account configuration" })
					.getByRole("button", { name: "Manage account", exact: true })
					.click();
				return opened ? await opened : page;
			};
			try {
				const account = await open();
				await account.emulateMedia({
					reducedMotion: appearance === "dark" ? "reduce" : "no-preference",
				});
				const surface = account.locator("[data-vegakey-account-surface]");
				await expect(surface.getByLabel("1 SOL", { exact: true })).toBeVisible();
				await expect(surface.getByText("Loading balance…", { exact: true })).toHaveCount(0);
				await expect(surface.getByRole("button", { name: "Deposit", exact: true })).toBeEnabled();
				// Reopening uses the warm display. Focus explicitly refreshes live balance data.
				await account.evaluate(() => window.dispatchEvent(new Event("focus")));
				await expect.poll(() => waiting).toBeGreaterThan(0);
				await surface.getByRole("button", { name: "Deposit", exact: true }).click();
				await surface.getByRole("button", { name: /Solana/ }).click();
				const qr = surface.getByRole("img", { name: "SOL receiving address QR code" });
				await expect(qr).toBeVisible();
				await expect(qr).toHaveAttribute("data-value", `solana:${address}`);
				await expect(qr.locator("svg").or(qr.locator("path"))).not.toHaveCount(0);
				await expect(surface.getByLabel("Receiving address", { exact: true })).toHaveText(address);
				await surface.getByRole("button", { name: "Done", exact: true }).click();
				await expect(surface.getByLabel("1 SOL", { exact: true })).toBeVisible();
				amount = "2500000000";
				release();
				await expect(surface.getByLabel("2.5 SOL", { exact: true })).toBeVisible();
				if (appearance === "dark")
					expect(
						await surface
							.getByLabel("2.5 SOL", { exact: true })
							.evaluate((element) => element.getAnimations({ subtree: true }).length),
					).toBe(0);
				await expect(surface.getByText("Loading balance…", { exact: true })).toHaveCount(0);
				activityUnavailable = true;
				await account.evaluate(() => window.dispatchEvent(new Event("focus")));
				await expect(surface.getByRole("alert")).toHaveText(
					"Account activity temporarily unavailable.",
				);
				await expect(surface.getByLabel("2.5 SOL", { exact: true })).toBeVisible();
				await expect(surface.getByRole("button", { name: "Deposit", exact: true })).toBeEnabled();
				await expect(surface.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
				activityUnavailable = false;
				await expect(surface.getByRole("alert")).toHaveCount(0);
				await expect(surface.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
				await surface.getByRole("button", { name: "Close account", exact: true }).click();
				if (presentation === "popup") await expect.poll(() => account.isClosed()).toBe(true);
				const reopened = await open();
				await expect(
					reopened.locator("[data-vegakey-account-surface]").getByLabel("2.5 SOL", { exact: true }),
				).toBeVisible();
				await expect(reopened.getByText("Loading balance…", { exact: true })).toHaveCount(0);
				if (presentation === "popup") await reopened.close();
			} finally {
				release();
			}
		});
	}
}
