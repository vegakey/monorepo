import { normalizePermissionAddress } from "@vegakey/sdk/passkey-wallet";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import * as accountReact from "@vegakey/react";
import * as accountWidget from "@vegakey/widget";
import { createVegakeyAccountClient, type VegakeyAccountProvider } from "@vegakey/sdk";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createAccountExample, createAccountExamples } from "./account-code";
import { accountButtonColor, accountButtonColors } from "./account-colors";
import { accountPages } from "./account-pages";
import { VEGAKEY_NEUTRALS } from "@vegakey/design-system";

// jsdom cannot measure Skullet or parse its @scope stylesheet.
vi.mock("skullet/react", () => ({
	SkulletProvider: ({ children }: { children: React.ReactNode }) => children,
	Skeleton: ({ children }: { children: React.ReactNode }) => children,
}));

const modes = ["sign-in", "account", "agent-access"] as const;
const allModes = [
	...modes,
	"sign-in-review",
	"email-review",
	"deposit",
	"receive",
	"payment-request",
	"payment-ready",
] as const;

function loadExample(example: string, dependencies: Record<string, unknown>) {
	const modules = {
		"@vegakey/design-system/styles.css": {},
		"@vegakey/widget/styles.css": {},
		"@vegakey/widget": {
			VegakeyAccountPermission: accountWidget.VegakeyAccountPermission,
			getVegakeyAccountRounding: () => ({ shellRadius: 24 }),
		},
		"@vegakey/widget/vanilla": {},
		...dependencies,
	};
	const { outputText } = ts.transpileModule(example, {
		fileName: "example.tsx",
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
			jsx: ts.JsxEmit.ReactJSX,
		},
	});
	return new Function("require", "exports", `${outputText}\nreturn exports;`)((name: string) => {
		if (!(name in modules)) throw new Error(`Unexpected example import: ${name}`);
		if (name === "./account-provider")
			return {
				emailAuth: { getSession: async () => null },
				signOutCookieAccount: async () => {},
				...(modules[name as keyof typeof modules] as object),
			};
		return modules[name as keyof typeof modules];
	}, {}) as Record<string, (...args: unknown[]) => Promise<unknown>>;
}

describe("production example execution", () => {
	it.each(["inline", "popup"] as const)(
		"closes generated React %s sign-in after one cookie passkey authentication",
		async (surface) => {
			const user = { id: "cookie-user", email: null, name: "Person" };
			let identity: typeof user | null = null;
			const signOutCookieAccount = vi.fn(async () => {
				identity = null;
			});
			const emailAuth = {
				start: vi.fn(),
				verify: vi.fn(),
				password: vi.fn(),
				getSession: vi.fn(async () => identity),
				signInWithPasskey: vi.fn(async () => {
					identity = user;
					return user;
				}),
			};
			const state = { session: null };
			const accounts = {
				getState: () => state,
				subscribe: () => () => {},
				signIn: vi.fn(),
				grantAgentAccess: vi.fn(),
			};
			const exports = loadExample(
				createAccountExamples("sign-in", surface, accountButtonColor("black")).react,
				{
					react: React,
					"react/jsx-runtime": jsxRuntime,
					"@vegakey/react": accountReact,
					"@vegakey/widget": accountWidget,
					"@vegakey/sdk": {
						createVegakeyAccountClient: () => accounts,
						createBrowserPasskeyAdapter: () => ({}),
					},
					"./account-provider": { emailAuth, signOutCookieAccount, accountProvider: {} },
				},
			);
			const previousPath = window.location.pathname;
			window.history.replaceState(null, "", surface === "popup" ? "/account" : "/");
			const closeWindow = vi.spyOn(window, "close").mockImplementation(() => undefined);
			const view = render(React.createElement(exports.App as unknown as React.ComponentType));
			try {
				const dialog = view.container.querySelector("dialog");
				if (dialog) {
					dialog.showModal = () => dialog.setAttribute("open", "");
					dialog.close = () => dialog.removeAttribute("open");
					await waitFor(() => expect(view.getByRole("button", { name: "Sign in" })).toBeEnabled());
					fireEvent.click(view.getByRole("button", { name: "Sign in" }));
				}
				expect(view.getByText("User ID")).toBeVisible();
				expect(view.getByText("Email address")).toBeVisible();
				expect(view.getByText("Name", { exact: true })).toBeVisible();
				expect(view.queryByText("Wallet address")).toBeNull();
				fireEvent.click(view.getByRole("button", { name: "Continue with passkey" }));
				await waitFor(() => {
					if (dialog) expect(dialog.open).toBe(false);
					else expect(closeWindow).toHaveBeenCalledOnce();
				});
				expect(emailAuth.signInWithPasskey).toHaveBeenCalledOnce();
				expect(view.queryByRole("button", { name: "Approve" })).toBeNull();
				expect(accounts.signIn).not.toHaveBeenCalled();
				expect(accounts.grantAgentAccess).not.toHaveBeenCalled();
				expect(accounts.getState().session).toBeNull();
				if (dialog) {
					fireEvent.click(view.getByRole("button", { name: "Sign out" }));
					await waitFor(() => expect(signOutCookieAccount).toHaveBeenCalledOnce());
					await waitFor(() => expect(view.getByRole("button", { name: "Sign in" })).toBeEnabled());
				}
			} finally {
				view.unmount();
				closeWindow.mockRestore();
				window.history.replaceState(null, "", previousPath);
			}
		},
	);

	it.each(["inline", "popup"] as const)(
		"closes the generated vanilla %s panel through its authentication callback",
		async (surface) => {
			let authenticate!: (user: unknown) => void;
			let launch!: () => void;
			let label = "";
			const signOutCookieAccount = vi.fn(async () => {});
			const destroy = vi.fn();
			const accounts = { getState: () => ({ session: null }), subscribe: () => () => {} };
			const exports = loadExample(createAccountExamples("sign-in", surface).sdk, {
				"@vegakey/sdk": {
					createVegakeyAccountClient: () => accounts,
					createBrowserPasskeyAdapter: () => ({}),
				},
				"@vegakey/widget/vanilla": {
					mountVegakeyAccountButton: (
						_target: unknown,
						options: { onClick(): void; label: string },
					) => {
						launch = options.onClick;
						label = options.label;
						return {
							destroy() {},
							update(next: { label: string }) {
								label = next.label;
							},
						};
					},
					mountVegakeyAccountSurface: (_target: unknown, options: Record<string, unknown>) => {
						expect(options.requestedPermissions).toEqual([
							accountWidget.VegakeyAccountPermission.UserId,
							accountWidget.VegakeyAccountPermission.Email,
							accountWidget.VegakeyAccountPermission.Name,
						]);
						expect(options.onApproveSignIn).toBeUndefined();
						authenticate = options.onAuthenticated as (user: unknown) => void;
						return { destroy, update() {} };
					},
				},
				"./account-provider": {
					emailAuth: { getSession: async () => null },
					signOutCookieAccount,
					accountProvider: {},
				},
			});
			const previousPath = window.location.pathname;
			window.history.replaceState(null, "", surface === "popup" ? "/account" : "/");
			const closeWindow = vi.spyOn(window, "close").mockImplementation(() => undefined);
			const target = document.createElement("main");
			const mount = exports.mountAccount as unknown as (target: HTMLElement) => { destroy(): void };
			const instance = mount(target);
			try {
				const dialog = target.querySelector("dialog");
				if (dialog) {
					dialog.showModal = () => dialog.setAttribute("open", "");
					dialog.close = () => dialog.removeAttribute("open");
					await Promise.resolve();
					launch();
					expect(dialog.open).toBe(true);
				}
				authenticate({ id: "cookie-user", email: null, name: "Person" });
				if (dialog) {
					expect(dialog.open).toBe(false);
					expect(destroy).toHaveBeenCalledOnce();
					expect(label).toBe("Sign out");
					launch();
					await waitFor(() => expect(signOutCookieAccount).toHaveBeenCalledOnce());
					await waitFor(() => expect(label).toBe("Sign in"));
				} else expect(closeWindow).toHaveBeenCalledOnce();
				expect(accounts.getState().session).toBeNull();
			} finally {
				instance.destroy();
				closeWindow.mockRestore();
				window.history.replaceState(null, "", previousPath);
			}
		},
	);

	it.each(["inline", "popup"] as const)(
		"authenticates generated React %s reviews through the provider before explicit approval",
		async (surface) => {
			for (const network of ["devnet", "localnet", "testnet", "mainnet"] as const) {
				for (const mode of ["sign-in-review", "email-review"] as const) {
					const session = {
						id: "provider-session",
						account: {
							id: "account",
							address: "11111111111111111111111111111111",
							chain: `solana:${network === "localnet" ? "devnet" : network}`,
						},
						expiresAt: Date.now() + 60_000,
					};
					const provider = {
						beginPasskey: vi.fn(async () => ({
							id: "challenge",
							mode: "sign-in",
							expiresAt: Date.now() + 30_000,
							options: {},
						})),
						completePasskey: vi.fn(async () => session),
						signOut: vi.fn(),
						grantAgentAccess: vi.fn(),
						listAgentGrants: vi.fn(async () => []),
						revokeAgentAccess: vi.fn(),
					};
					const passkeys = {
						get: vi.fn(async () => ({ assertion: "credential" })),
						create: vi.fn(),
					};
					let finishApproval!: () => void;
					const approveSignIn = vi.fn(
						() =>
							new Promise<void>((complete) => {
								finishApproval = complete;
							}),
					);
					const createClient = vi.fn((options: Parameters<typeof createVegakeyAccountClient>[0]) =>
						createVegakeyAccountClient(options),
					);
					const exports = loadExample(
						createAccountExamples(
							mode,
							surface,
							accountButtonColor("black"),
							undefined,
							undefined,
							network,
						).react,
						{
							"@vegakey/react": accountReact,
							"@vegakey/widget": accountWidget,
							react: React,
							"react/jsx-runtime": jsxRuntime,
							"@vegakey/sdk": {
								createVegakeyAccountClient: createClient,
								createBrowserPasskeyAdapter: () => passkeys,
							},
							"./account-provider": {
								accountProvider: provider as unknown as VegakeyAccountProvider,
								emailAuth: undefined,
								signInExpiresAt: session.expiresAt,
								approveSignIn,
							},
						},
					);
					const previousPath = window.location.pathname;
					window.history.replaceState(null, "", surface === "popup" ? "/account" : "/");
					const closeWindow = vi.spyOn(window, "close").mockImplementation(() => undefined);
					const view = render(React.createElement(exports.App as unknown as React.ComponentType));
					try {
						const dialog = view.container.querySelector("dialog");
						if (dialog) {
							dialog.showModal = () => dialog.setAttribute("open", "");
							dialog.close = () => dialog.removeAttribute("open");
							fireEvent.click(view.getByRole("button", { name: "Sign in" }));
						}
						expect(view.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
						expect(provider.beginPasskey).not.toHaveBeenCalled();
						fireEvent.click(view.getByRole("button", { name: "Continue with passkey" }));
						const approve = await view.findByRole("button", { name: "Approve" });
						expect(createClient).toHaveBeenCalledExactlyOnceWith({ provider, passkeys });
						expect(provider.beginPasskey).toHaveBeenCalledExactlyOnceWith({ mode: "sign-in" });
						expect(passkeys.get).toHaveBeenCalledOnce();
						expect(provider.completePasskey).toHaveBeenCalledExactlyOnceWith({
							challengeId: "challenge",
							credential: { assertion: "credential" },
						});
						expect(approveSignIn).not.toHaveBeenCalled();
						fireEvent.click(approve);
						await waitFor(() =>
							expect(approveSignIn).toHaveBeenCalledExactlyOnceWith(
								{ method: "passkey", session },
								expect.any(AbortSignal),
							),
						);
						expect(closeWindow).not.toHaveBeenCalled();
						if (dialog) expect(dialog.open).toBe(true);
						finishApproval();
						await waitFor(() => {
							if (dialog) expect(dialog.open).toBe(false);
							else expect(closeWindow).toHaveBeenCalledOnce();
						});
						expect(provider.grantAgentAccess).not.toHaveBeenCalled();
					} finally {
						view.unmount();
						createClient.mock.results[0]!.value.close();
						closeWindow.mockRestore();
						window.history.replaceState(null, "", previousPath);
					}
				}
			}
		},
		30_000,
	);

	it("initializes the Localnet Solana wallet and sends through its root method", async () => {
		const wallet = {
			initialize: vi.fn(async () => undefined),
			sendSol: vi.fn(async () => "signature"),
		};
		const createClient = vi.fn(async () => wallet);
		const example = createAccountExamples(
			"account",
			"inline",
			undefined,
			undefined,
			undefined,
			"localnet",
		).solana;
		const exports = loadExample(example, {
			"@vegakey/sdk/passkey-wallet/client": { createPasskeyWalletClient: createClient },
		});
		const options = { rpcUrl: "host-rpc", programAddress: "host-program" };
		await expect(exports.connectLocalWallet!(options)).resolves.toBe(wallet);
		expect(createClient).toHaveBeenCalledExactlyOnceWith(options);
		expect(wallet.initialize).toHaveBeenCalledOnce();
		const signal = new AbortController().signal;
		await expect(exports.sendLocalSol!(wallet, "recipient", signal)).resolves.toBe("signature");
		expect(wallet.sendSol).toHaveBeenCalledExactlyOnceWith({
			recipient: "recipient",
			amount: "0.1",
			signal,
		});
		wallet.initialize.mockRejectedValueOnce(new Error("Wrong deployment"));
		await expect(exports.connectLocalWallet!(options)).rejects.toThrow("Wrong deployment");
		wallet.sendSol.mockRejectedValueOnce(new Error("RPC unavailable"));
		await expect(exports.sendLocalSol!(wallet, "recipient", signal)).rejects.toThrow(
			"RPC unavailable",
		);
	});
});

describe("account setup examples", () => {
	it.each(["inline", "popup"] as const)(
		"uses one sign-in entry in both %s UI examples",
		(surface) => {
			for (const mode of ["sign-in"] as const) {
				const examples = createAccountExamples(mode, surface);
				const label = "Sign in";
				expect(examples.react).not.toContain("initialAuthMode");
				expect(examples.sdk).not.toContain("initialAuthMode");
				expect(examples.react).toContain(`label={user ? "Sign out" : "${label}"}`);
				expect(examples.sdk).toContain(`label: user ? "Sign out" : "${label}"`);
				for (const code of [examples.react, examples.sdk]) {
					expect(code).toContain("mode" + (code === examples.react ? '="sign-in"' : ': "sign-in"'));
					expect(code).toContain("emailAuth");
					expect(code).toContain("onAuthenticated");
					expect(code).toContain("requestedPermissions");
					expect(code).toContain("VegakeyAccountPermission.UserId");
					expect(code).toContain("VegakeyAccountPermission.Email");
					expect(code).toContain("VegakeyAccountPermission.Name");
					expect(code).not.toMatch(
						/approveSignIn|grantDetails|VegakeyAccountPermission.WalletAddress/,
					);
					expect(code).not.toContain('title: "Wallet address"');
				}
			}
		},
	);

	it("applies every sidebar setting to both UI examples on every network and page", () => {
		for (const network of ["devnet", "localnet", "testnet", "mainnet"] as const) {
			for (const mode of allModes) {
				for (const surface of ["inline", "popup"] as const) {
					const color = accountButtonColor("blue");
					const examples = createAccountExamples(
						mode,
						surface,
						color,
						{ radius: "none", size: "xs", variant: "solid", fontWeight: 700 },
						{ showMark: true, iconOnly: true },
						network,
						{ showSubdomains: true },
						false,
						"dark",
					);
					for (const method of ["react", "sdk"] as const) {
						const code = examples[method];
						expect(code).toContain('radius: "none", size: "xs"');
						expect(code).toContain("fontWeight: 700");
						expect(code).toContain(`ctaColor: "${color.color}"`);
						expect(code).toContain(`ctaForegroundColor: "${color.foreground}"`);
						expect(code).toContain('material: "flat"');
						expect(code).toContain("showSubdomains: true");
						expect(code).toContain(surface === "inline" ? "showModal()" : "window.open(");
						expect(code).toContain(method === "react" ? 'appearance="dark"' : 'appearance: "dark"');
						expect(code).toContain(
							method === "react" ? "emailEnabled={false}" : "emailEnabled: false",
						);
						if (network === "localnet" && mode !== "sign-in")
							expect(code).not.toMatch(/network[=:]/);
						else
							expect(code).toContain(
								method === "react" ? `network="${network}"` : `network: "${network}"`,
							);
						expect(code).toContain(
							method === "react"
								? "showMark={true} iconOnly={true}"
								: "showMark: true, iconOnly: true",
						);
					}
				}
			}
		}
	});

	it.each(
		(["devnet", "localnet", "testnet", "mainnet"] as const).flatMap((network) =>
			(["inline", "popup"] as const).map((surface) => [surface, network] as const),
		),
	)(
		"runs the SDK %s launcher on %s with the selected surface options and cleans up",
		(surface, network) => {
			const listeners = new Set<() => void>();
			let session: object | null = null;
			const accounts = {
				getState: () => ({ session }),
				subscribe: (listener: () => void) => {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
				signOut: vi.fn(),
				close: vi.fn(),
			};
			const button = { update: vi.fn(), destroy: vi.fn() };
			const panel = { update: vi.fn(), destroy: vi.fn() };
			const mountButton = vi.fn(() => button);
			const mountPanel = vi.fn(() => panel);
			const emailAuth = {};
			const accountProvider = {};
			const passkeys = {};
			const createClient = vi.fn(() => accounts);
			const example = createAccountExamples(
				"sign-in-review",
				surface,
				accountButtonColor("blue"),
				{ radius: "none", size: "xs", variant: "solid", fontWeight: 700 },
				{ showMark: false },
				network,
				{ showSubdomains: true },
				false,
				"dark",
			).sdk;
			const exports = loadExample(example, {
				"@vegakey/sdk": {
					createVegakeyAccountClient: createClient,
					createBrowserPasskeyAdapter: () => passkeys,
				},
				"@vegakey/widget/vanilla": {
					mountVegakeyAccountButton: mountButton,
					mountVegakeyAccountSurface: mountPanel,
				},
				"./account-provider": { accountProvider, emailAuth },
			});
			const target = document.createElement("main");
			document.body.append(target);
			const mount = exports.mountAccount as unknown as (target: HTMLElement) => { destroy(): void };
			const mounted = mount(target);
			expect(createClient).toHaveBeenCalledExactlyOnceWith({ provider: accountProvider, passkeys });
			const options = (
				mountButton.mock.calls as unknown as [Element, { onClick(): void }][]
			)[0]![1];
			const popup = vi.spyOn(window, "open").mockReturnValue(null);
			const dialog = target.querySelector("dialog");
			if (dialog) {
				dialog.showModal = () => dialog.setAttribute("open", "");
				dialog.close = () => {
					dialog.removeAttribute("open");
					dialog.dispatchEvent(new Event("close"));
				};
			}
			options.onClick();
			if (surface === "inline") {
				expect(mountPanel).toHaveBeenCalledWith(
					dialog,
					expect.objectContaining({
						client: accounts,
						appearance: "dark",
						...(network === "localnet" ? {} : { network }),
						mode: "sign-in",
						emailAuth,
						emailEnabled: false,
						security: { showSubdomains: true },
						buttonStyle: expect.objectContaining({ radius: "none", size: "xs", fontWeight: 700 }),
					}),
				);
				expect(dialog!.open).toBe(true);
			} else {
				expect(popup).toHaveBeenCalledWith(
					"/account",
					"vegakey-account",
					"popup,width=416,height=704",
				);
			}
			session = {};
			for (const listener of listeners) listener();
			expect(button.update).toHaveBeenCalledWith(
				expect.objectContaining({ label: "Sign out", showMark: false, iconOnly: false }),
			);
			options.onClick();
			expect(accounts.signOut).toHaveBeenCalledOnce();
			mounted.destroy();
			expect(listeners.size).toBe(0);
			expect(target).toBeEmptyDOMElement();
			expect(button.destroy).toHaveBeenCalledOnce();
			expect(panel.destroy).toHaveBeenCalledTimes(surface === "inline" ? 1 : 0);
			expect(accounts.close).not.toHaveBeenCalled();
			popup.mockRestore();
			target.remove();
		},
	);

	it("carries the email sign-in option into modal and popup React examples", () => {
		for (const surface of ["inline", "popup"] as const) {
			expect(createAccountExamples("sign-in", surface).react).toContain("emailEnabled={true}");
			const example = createAccountExamples(
				"sign-in",
				surface,
				undefined,
				undefined,
				undefined,
				"devnet",
				{},
				false,
			).react;
			expect(example).toContain("emailEnabled={false}");
			expect(example).toContain("onAuthenticated={authenticated}");
			expect(example).toContain(
				"const authenticated = useCallback((next: VegakeyEmailUser) => { acceptUser(next); close(); }, [acceptUser, close]);",
			);
		}
	});

	it("carries the selected subdomain display policy into both React presentations", () => {
		for (const surface of ["popup", "inline"] as const) {
			expect(createAccountExamples("sign-in", surface).react).toContain(
				"security={{ showSubdomains: false }}",
			);
			for (const network of ["devnet", "localnet"] as const) {
				for (const showSubdomains of [false, true]) {
					const example = createAccountExamples(
						"sign-in",
						surface,
						undefined,
						undefined,
						undefined,
						network,
						{ showSubdomains },
					).react;
					expect(example).toContain(`security={{ showSubdomains: ${showSubdomains} }}`);
				}
			}
		}
	});

	it("omits Swap from playground pages and generated examples", () => {
		expect(accountPages).not.toContain("swap");
		for (const mode of accountPages) {
			for (const surface of ["popup", "inline"] as const) {
				const examples = createAccountExamples(mode, surface);
				for (const example of Object.values(examples)) {
					expect(example).not.toContain("@vegakey/sdk/swap");
					expect(example).not.toContain('mode="swap"');
				}
			}
		}
	});

	it("generates comment-free SDK, React and Solana examples for every page and surface", () => {
		const printer = ts.createPrinter();
		const withoutComments = ts.createPrinter({ removeComments: true });
		for (const mode of allModes) {
			for (const surface of ["popup", "inline"] as const) {
				const { sdk, react, solana } = createAccountExamples(mode, surface);
				for (const example of [createAccountExample(mode), sdk, react, solana]) {
					const source = ts.createSourceFile("example.tsx", example, ts.ScriptTarget.Latest, true);
					expect(printer.printFile(source)).toBe(withoutComments.printFile(source));
				}
			}
		}
	});

	it("generates the selected glass material and keeps other colors flat", () => {
		expect(accountButtonColor("gray")).toMatchObject({
			label: "Grey",
			color: VEGAKEY_NEUTRALS[600],
			material: "flat",
		});
		expect(accountButtonColor("glass")).toMatchObject({
			label: "Glass",
			foreground: "#ffffff",
			material: "glass",
		});
		for (const color of accountButtonColors) {
			const example = createAccountExamples("sign-in", "popup", color).react;
			expect(example).toContain(`material: "${color.id === "glass" ? "glass" : "flat"}"`);
			expect(example).toContain(`ctaColor: "${color.color}"`);
		}
	});

	it("generates current account integrations without inventing endpoints", () => {
		for (const mode of modes) {
			const examples = createAccountExamples(mode);
			expect(Object.keys(examples).toSorted()).toEqual(["react", "sdk", "solana"]);
			for (const [method, example] of Object.entries(examples)) {
				expect(example).not.toContain("mcpServers");
				if (mode === "agent-access" && method !== "solana") {
					expect(example).toContain("https://account.vegakey.org");
					expect(example).not.toContain("accountProvider");
				} else {
					expect(example).not.toMatch(/https?:\/\//);
					expect(example).toContain(
						mode === "sign-in" && example !== examples.solana ? "emailAuth" : "accountProvider",
					);
				}
			}
		}
	});

	it("runs each TypeScript account action through the supplied provider client", async () => {
		for (const mode of ["sign-in-review", "account"] as const) {
			const session = { expiresAt: Date.now() + 1000 };
			const accounts = {
				signIn: vi.fn(async () => session),
				getState: vi.fn(() => ({ session })),
				listAgentGrants: vi.fn(async () => []),
				grantAgentAccess: vi.fn(async (input: unknown) => input),
			};
			const accountProvider = {};
			const passkeys = {};
			const createClient = vi.fn(() => accounts);
			const example = createAccountExamples(mode).sdk;
			const exports = loadExample(example, {
				"@vegakey/sdk": {
					createVegakeyAccountClient: createClient,
					createBrowserPasskeyAdapter: () => passkeys,
				},
				"./account-provider": { accountProvider },
			});
			expect(accounts.signIn).not.toHaveBeenCalled();
			await exports.runAccountAction!();
			expect(createClient).toHaveBeenCalledWith({ provider: accountProvider, passkeys });
			expect(accounts.signIn).toHaveBeenCalledOnce();
			expect(accounts.listAgentGrants).toHaveBeenCalledTimes(mode === "account" ? 1 : 0);
			expect(accounts.grantAgentAccess).not.toHaveBeenCalled();
			expect(example).toContain("accountProvider");
		}
	});

	it.each([false, true])(
		"previews Solana transactions and closes the adapter (RPC failure: %s)",
		async (fail) => {
			const session = { account: { chain: "solana:devnet" } };
			const accounts = { signIn: vi.fn(async () => session) };
			const prepared = { transaction: {} };
			const address = {};
			const simulation = {};
			const rpcError = new Error("RPC unavailable");
			const solana = {
				getPublicKey: vi.fn(() => address),
				getBalance: vi.fn(async () => {
					if (fail) throw rpcError;
					return 42n;
				}),
				prepareTransaction: vi.fn(async () => prepared),
				simulateTransaction: vi.fn(async () => simulation),
				close: vi.fn(),
			};
			const createSolana = vi.fn(() => solana);
			const example = createAccountExamples("sign-in").solana;
			const exports = loadExample(example, {
				"@vegakey/sdk": {
					createVegakeyAccountClient: () => accounts,
					createBrowserPasskeyAdapter: () => ({}),
				},
				"@vegakey/sdk/solana": { createVegakeySolanaClient: createSolana },
				"./account-provider": { accountProvider: {} },
			});
			const connection = {};
			const feePayer = {};
			const instructions: unknown[] = [];
			expect(accounts.signIn).not.toHaveBeenCalled();
			const result = exports.previewSolanaTransaction!(connection, feePayer, instructions);
			if (fail) {
				await expect(result).rejects.toBe(rpcError);
				expect(solana.prepareTransaction).not.toHaveBeenCalled();
			} else {
				await expect(result).resolves.toEqual({ address, balance: 42n, prepared, simulation });
				expect(solana.prepareTransaction).toHaveBeenCalledWith({ feePayer, instructions });
				expect(solana.simulateTransaction).toHaveBeenCalledWith(prepared.transaction);
			}
			expect(createSolana).toHaveBeenCalledWith({
				accounts,
				chain: session.account.chain,
				connection,
			});
			expect(accounts.signIn.mock.invocationCallOrder[0]).toBeLessThan(
				createSolana.mock.invocationCallOrder[0]!,
			);
			expect(solana.close).toHaveBeenCalledOnce();
			expect(example).toContain('from "@solana/web3.js"');
			expect(example).not.toContain("solana.signTransaction(");
			expect(example).not.toContain("solana.sendTransaction(");
		},
	);

	it("passes host-supplied sign-in expiry as display metadata in both React presentations", () => {
		for (const surface of ["popup", "inline"] as const) {
			const example = createAccountExamples("sign-in-review", surface).react;
			expect(example).toContain(
				'import { accountProvider, emailAuth, signInExpiresAt, approveSignIn } from "./account-provider";',
			);
			expect(example).toContain("signInExpiresAt={signInExpiresAt}");
			expect(example).toContain('signInRequestKind="grant"');
			expect(createAccountExamples("sign-in-review", surface).sdk).toContain(
				'signInRequestKind: "grant"',
			);
			expect(example).toContain("onApproveSignIn={approveSignIn}");
			expect(example).not.toContain("approveSignIn(");
			expect(createAccountExamples("agent-access", surface).react).not.toContain("signInExpiresAt");
		}
	});

	it("includes numeric launcher text weights with a Medium default", () => {
		expect(createAccountExamples("sign-in").react).toContain("fontWeight: 500,");
		for (const fontWeight of [400, 500, 600, 700] as const) {
			for (const surface of ["popup", "inline"] as const) {
				const example = createAccountExamples("sign-in", surface, undefined, {
					radius: "pill",
					size: "md",
					variant: "solid",
					fontWeight,
				}).react;
				expect(example).toContain(`fontWeight: ${fontWeight},`);
			}
		}
	});

	it("shares one button appearance with account controls and shell rounding", () => {
		for (const surface of ["popup", "inline"] as const) {
			const example = createAccountExamples("sign-in", surface, undefined, {
				radius: "xl",
				size: "lg",
				variant: "solid",
			}).react;
			expect(example).toContain('radius: "xl", size: "lg"');
			expect(example).toContain("getVegakeyAccountRounding(buttonAppearance)");
			expect(example).toContain("appearance={buttonAppearance}");
			expect(example).toContain("buttonStyle={buttonAppearance}");
			expect(example).toContain("style={accountRounding.style}");
		}
	});

	it("keeps square corners and always generates solid launchers", () => {
		for (const variant of ["solid", "outline", "soft"] as const) {
			const example = createAccountExamples("sign-in", "inline", undefined, {
				radius: "none",
				size: "md",
				variant,
			}).react;
			expect(example).toContain('radius: "none", size: "md", variant: "solid",');
		}
	});

	it("generates launcher mark and icon-only settings for popup and inline surfaces", () => {
		for (const surface of ["popup", "inline"] as const) {
			const withoutMark = createAccountExamples("sign-in", surface, undefined, undefined, {
				showMark: false,
				iconOnly: true,
			}).react;
			expect(withoutMark).toContain("showMark={false} iconOnly={false}");

			const restored = createAccountExamples("sign-in", surface, undefined, undefined, {
				showMark: true,
				iconOnly: false,
			}).react;
			expect(restored).toContain("showMark={true} iconOnly={false}");
		}
	});

	it("starts deposit and receive at the account surface and authenticates review pages", () => {
		for (const mode of ["sign-in-review", "email-review", "deposit", "receive"] as const) {
			for (const surface of ["popup", "inline"] as const) {
				const examples = createAccountExamples(mode, surface);
				const widgetMode = mode.endsWith("review") ? "sign-in" : "account";
				expect(examples.react).toContain(`mode="${widgetMode}"`);
				expect(examples.sdk).toContain(`mode: "${widgetMode}"`);
			}
		}
	});

	it("keeps preview and software-wallet options out of UI snippets on every network, page and presentation", () => {
		for (const network of ["devnet", "localnet", "testnet", "mainnet"] as const) {
			for (const mode of allModes) {
				for (const surface of ["inline", "popup"] as const) {
					const examples = createAccountExamples(
						mode,
						surface,
						undefined,
						undefined,
						undefined,
						network,
					);
					for (const method of ["react", "sdk"] as const) {
						expect(examples[method]).not.toMatch(
							/demonstrator|onPasskeyDemo|onApproveDemoSignIn|localnetWallet|LocalnetSignInOptions|connectLocalWallet|passkey-wallet\/client/,
						);
						if (mode === "agent-access" || mode === "sign-in") {
							expect(examples[method]).not.toContain("createVegakeyAccountClient");
							expect(examples[method]).not.toContain("accountProvider");
						} else {
							expect(examples[method]).toContain("provider: accountProvider");
							expect(examples[method]).toContain("passkeys: createBrowserPasskeyAdapter()");
						}
						expect(examples[method]).toContain(
							method === "react"
								? "export function App()"
								: "export function mountAccount(target: HTMLElement)",
						);
					}
				}
			}
		}
	});

	it("uses the trusted payment handler with the exact request and abort signal", async () => {
		for (const mode of ["payment-request", "payment-ready"] as const) {
			const request = {
				id: mode,
				funding: { status: mode === "payment-ready" ? "ready" : "required" },
			};
			const approvePayment = vi.fn(async () => undefined);
			const openDeposit = vi.fn();
			const signal = new AbortController().signal;
			const example = createAccountExamples(mode);
			const exports = loadExample(example.sdk, {
				"@vegakey/sdk": {
					createVegakeyAccountClient: () => ({}),
					createBrowserPasskeyAdapter: () => ({}),
				},
				"./account-provider": { accountProvider: {} },
				"./payment-provider": {
					paymentRequest: request,
					fundedPaymentRequest: request,
					approvePayment,
					openDeposit,
				},
			});
			expect(approvePayment).not.toHaveBeenCalled();
			await exports.runAccountAction!(signal);
			if (mode === "payment-ready") {
				expect(approvePayment).toHaveBeenCalledExactlyOnceWith(request, signal);
				expect(openDeposit).not.toHaveBeenCalled();
			} else {
				expect(approvePayment).not.toHaveBeenCalled();
				expect(openDeposit).toHaveBeenCalledOnce();
			}
			expect(example.react).toContain('mode="payment-request"');
			expect(example.react).toContain("paymentRequest={paymentRequest}");
			expect(example.react).toContain("onApprovePayment={approvePayment}");
			expect(example.react).toContain("onDeposit={openDeposit}");
			for (const code of [example.react, example.sdk]) {
				expect(code).toContain("./payment-provider");
				expect(code).toContain("approvePayment, openDeposit");
				expect(code).not.toContain("sendPayment");
			}
			expect(example.react.includes("fundedPaymentRequest as paymentRequest")).toBe(
				mode === "payment-ready",
			);
		}
	});

	it("returns only a provider-issued deposit destination and rejects missing sessions", async () => {
		for (const mode of ["deposit", "receive"] as const) {
			let session: { account: { address: string; chain: string } } | null = {
				account: { address: "provider-address", chain: "solana:devnet" },
			};
			const accounts = { signIn: vi.fn(async () => session), getState: () => ({ session }) };
			const exports = loadExample(createAccountExamples(mode).sdk, {
				"@vegakey/sdk": {
					createVegakeyAccountClient: () => accounts,
					createBrowserPasskeyAdapter: () => ({}),
				},
				"./account-provider": { accountProvider: {} },
			});
			await expect(exports.runAccountAction!()).resolves.toEqual({
				...session.account,
				asset: "SOL",
			});
			session = null;
			await expect(exports.runAccountAction!()).rejects.toThrow("provider-issued wallet session");
		}
	});

	it("uses real local SDK, React and surface types for every mode", () => {
		const root = resolve(import.meta.dirname, "../../..");
		const config = ts.readConfigFile(resolve(root, "tsconfig.base.json"), ts.sys.readFile);
		const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
		// The playground renders source text. Resolve web3.js from its SDK workspace owner.
		options.paths = {
			...options.paths,
			"@solana/web3.js": [
				resolve(root, "packages/sdk/node_modules/@solana/web3.js/lib/index.d.ts"),
			],
		};
		const files = new Map<string, string>();
		const folder = resolve(import.meta.dirname, "__account_examples__");
		files.set(
			resolve(folder, "account-provider.ts"),
			'declare const accountProvider: import("@vegakey/sdk").VegakeyAccountProvider; declare const emailAuth: import("@vegakey/widget").EmailAuthAdapter; declare const signInExpiresAt: number | undefined; declare const approveSignIn: import("@vegakey/widget").VegakeySignInApprovalHandler; declare const signOutCookieAccount: () => Promise<void>; export { accountProvider, emailAuth, signInExpiresAt, approveSignIn, signOutCookieAccount };',
		);
		files.set(
			resolve(folder, "payment-provider.ts"),
			`
import type { VegakeyPaymentRequestDetails } from "@vegakey/widget";
declare const paymentRequest: VegakeyPaymentRequestDetails;
declare const fundedPaymentRequest: VegakeyPaymentRequestDetails;
declare const approvePayment: (request: VegakeyPaymentRequestDetails, signal: AbortSignal) => Promise<void>;
declare const openDeposit: () => void;
export { paymentRequest, fundedPaymentRequest, approvePayment, openDeposit };
`,
		);
		for (const mode of allModes) {
			for (const surface of ["popup", "inline"] as const) {
				for (const network of ["devnet", "localnet", "testnet", "mainnet"] as const) {
					for (const detail of ["page", "app"] as const) {
						for (const [method, example] of Object.entries(
							createAccountExamples(
								mode,
								surface,
								undefined,
								{
									radius: "pill",
									size: "md",
									variant: "solid",
									fontWeight: 700,
								},
								{ showMark: false },
								network,
								{ showSubdomains: true },
								false,
								"dark",
								detail,
							),
						)) {
							files.set(
								resolve(folder, `${mode}-${surface}-${network}-${detail}-${method}.tsx`),
								example,
							);
						}
					}
				}
			}
		}
		const host = ts.createCompilerHost(options);
		const originalGetSourceFile = host.getSourceFile.bind(host);
		const originalFileExists = host.fileExists.bind(host);
		const originalDirectoryExists = host.directoryExists?.bind(host);
		host.fileExists = (file) => files.has(file) || originalFileExists(file);
		host.directoryExists = (directory) =>
			directory === folder || !!originalDirectoryExists?.(directory);
		host.getSourceFile = (file, languageVersion, onError, shouldCreateNewSourceFile) => {
			const source = files.get(file);
			return source === undefined
				? originalGetSourceFile(file, languageVersion, onError, shouldCreateNewSourceFile)
				: ts.createSourceFile(file, source, languageVersion, true);
		};
		const program = ts.createProgram([...files.keys()], options, host);
		const diagnostics = ts
			.getPreEmitDiagnostics(program)
			.filter((entry) => entry.file && files.has(entry.file.fileName));
		expect(
			diagnostics.map((entry) => ts.flattenDiagnosticMessageText(entry.messageText, "\n")),
		).toEqual([]);
	}, 30_000);

	it("uses CLI device login and client-free agent surfaces", () => {
		const action = createAccountExample("agent-access");
		expect(action).toContain(
			'export const installCommand = "curl -fsSL https://vegakey.org/install.sh | sh";',
		);
		expect(action).toContain("vega agent login --agent claude --account-url ");
		expect(action).toContain("device code");
		expect(action).toContain("Review permissions and approve with your main passkey");
		for (const surface of ["inline", "popup"] as const) {
			const examples = createAccountExamples("agent-access", surface);
			expect(examples.react).toContain(
				'agentConnection={{ accountUrl: "https://account.vegakey.org" }}',
			);
			expect(examples.sdk).toContain(
				'agentConnection: { accountUrl: "https://account.vegakey.org" }',
			);
			for (const code of [action, examples.react, examples.sdk]) {
				expect(code).not.toMatch(
					/accountProvider|createVegakeyAccountClient|useVegakeyAccounts|VegakeyAccountsProvider|grantAgentAccess|agentAccess:|accounts\./,
				);
			}
		}
	});

	it("keeps generated React integrations on the selected public environment", () => {
		for (const network of ["devnet", "testnet", "mainnet"] as const) {
			const example = createAccountExamples(
				"account",
				"inline",
				undefined,
				undefined,
				undefined,
				network,
			).react;
			expect(example).toContain(`network="${network}"`);
			expect(example).not.toContain("localnetWallet=");
			expect(example).not.toContain("devnetWallet=");
			expect(example).not.toContain("testnetWallet=");
		}
	});
});

describe("generated browser boundaries", () => {
	it.each(["react", "sdk"] as const)(
		"restores the %s cookie launcher, reconfirms validated popup updates and signs out the cookie",
		async (method) => {
			const user = { id: "cookie-user", email: null, name: "Person" };
			let identity: typeof user | null = user;
			const getSession = vi.fn(async () => identity);
			const signOutCookieAccount = vi.fn(async () => {
				identity = null;
			});
			const popup = { closed: false };
			const open = vi.spyOn(window, "open").mockReturnValue(popup as Window);
			const exports = loadExample(
				createAccountExamples("sign-in", "popup", accountButtonColor("black"))[method],
				{
					react: React,
					"react/jsx-runtime": jsxRuntime,
					"@vegakey/widget": accountWidget,
					"@vegakey/widget/vanilla": {
						mountVegakeyAccountButton: (
							target: HTMLElement,
							initial: { label: string; disabled: boolean; onClick(): void },
						) => {
							const button = document.createElement("button");
							let options = initial;
							button.addEventListener("click", () => options.onClick());
							const update = (next: typeof initial) => {
								options = next;
								button.textContent = next.label;
								button.disabled = next.disabled;
							};
							update(initial);
							target.append(button);
							return {
								update,
								destroy() {
									button.remove();
								},
							};
						},
					},
					"./account-provider": { emailAuth: { getSession }, signOutCookieAccount },
				},
			);
			const target = document.createElement("main");
			document.body.append(target);
			let destroy!: () => void;
			if (method === "react") {
				const view = render(React.createElement(exports.App as unknown as React.ComponentType), {
					container: target,
				});
				destroy = () => view.unmount();
			} else {
				const mount = exports.mountAccount as unknown as (target: HTMLElement) => {
					destroy(): void;
				};
				const instance = mount(target);
				destroy = () => instance.destroy();
			}
			const button = () => target.querySelector("button")!;
			try {
				await waitFor(() => expect(button()).toHaveTextContent("Sign out"));
				fireEvent.click(button());
				await waitFor(() => expect(signOutCookieAccount).toHaveBeenCalledOnce());
				await waitFor(() => expect(button()).toHaveTextContent("Sign in"));
				fireEvent.click(button());
				expect(open).toHaveBeenCalledOnce();
				const calls = getSession.mock.calls.length;
				identity = user;
				const update = (origin: string) =>
					window.dispatchEvent(
						new MessageEvent("message", {
							origin,
							source: popup as Window,
							data: "vegakey-account-updated",
						}),
					);
				update("https://attacker.test");
				expect(getSession).toHaveBeenCalledTimes(calls);
				update(window.location.origin);
				await waitFor(() => expect(button()).toHaveTextContent("Sign out"));
				expect(getSession).toHaveBeenCalledTimes(calls + 1);
			} finally {
				destroy();
				target.remove();
				open.mockRestore();
			}
		},
	);
	it.each(["inline", "popup"] as const)(
		"renders %s safely before browser effects",
		async (surface) => {
			const { renderToString } = await import("react-dom/server");
			const exports = loadExample(createAccountExamples("sign-in", surface).react, {
				react: React,
				"react/jsx-runtime": jsxRuntime,
				"@vegakey/react": accountReact,
				"@vegakey/widget": accountWidget,
				"@vegakey/sdk": {
					createVegakeyAccountClient: () => ({}),
					createBrowserPasskeyAdapter: () => ({}),
				},
				"./account-provider": {},
			});
			expect(
				renderToString(React.createElement(exports.App as unknown as React.ComponentType)),
			).toBe("");
		},
	);
	it("bounds popup monitoring and restores only after a validated message", async () => {
		vi.useFakeTimers();
		const restore = vi.fn(async () => null);
		const accounts = { getState: () => ({ session: null }), subscribe: () => () => {}, restore };
		let onClick!: () => void;
		const popup = { closed: false };
		const open = vi.spyOn(window, "open").mockReturnValue(popup as Window);
		const exports = loadExample(createAccountExamples("sign-in-review", "popup").sdk, {
			"@vegakey/sdk": {
				createVegakeyAccountClient: () => accounts,
				createBrowserPasskeyAdapter: () => ({}),
			},
			"@vegakey/widget/vanilla": {
				mountVegakeyAccountButton: (_target: unknown, options: { onClick: () => void }) => {
					onClick = options.onClick;
					return { destroy() {}, update() {} };
				},
			},
			"./account-provider": {},
		});
		const target = document.createElement("main");
		const mount = exports.mountAccount as unknown as (target: HTMLElement) => { destroy(): void };
		const instance = mount(target);
		try {
			onClick();
			window.dispatchEvent(
				new MessageEvent("message", {
					origin: "https://attacker.test",
					source: popup as Window,
					data: "vegakey-account-updated",
				}),
			);
			expect(restore).not.toHaveBeenCalled();
			window.dispatchEvent(
				new MessageEvent("message", {
					origin: window.location.origin,
					source: popup as Window,
					data: "vegakey-account-updated",
				}),
			);
			expect(restore).toHaveBeenCalledOnce();
			onClick();
			await vi.advanceTimersByTimeAsync(120_000);
			expect(target.querySelector('[role="alert"]')).toHaveTextContent("timed out");
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			instance.destroy();
			open.mockRestore();
			vi.useRealTimers();
		}
	});
});

describe("generated modal lifecycle", () => {
	it.each(
		["sign-in", "agent-access"].flatMap((mode) =>
			["close", "cancel", "dismiss"].map((action) => ({
				mode: mode as "sign-in" | "agent-access",
				action,
			})),
		),
	)("unmounts $mode local pending work on $action and returns focus", async ({ mode, action }) => {
		const cancel = vi.fn();
		function Surface({ onClose }: { onClose: () => void }) {
			React.useEffect(() => cancel, []);
			return React.createElement("button", { onClick: onClose }, "Close local panel");
		}
		const state = { session: null };
		const accounts = { getState: () => state, subscribe: () => () => {} };
		const exports = loadExample(createAccountExamples(mode).react, {
			react: React,
			"react/jsx-runtime": jsxRuntime,
			"@vegakey/react": accountReact,
			"@vegakey/widget": {
				...accountWidget,
				VegakeyAccountSurface: Surface,
				VegakeyAccountButton: ({ label, onClick }: { label: string; onClick: () => void }) =>
					React.createElement("button", { onClick }, label),
			},
			"@vegakey/sdk": {
				createVegakeyAccountClient: () => accounts,
				createBrowserPasskeyAdapter: () => ({}),
			},
			"./account-provider": {},
		});
		const view = render(React.createElement(exports.App as unknown as React.ComponentType));
		try {
			const dialog = view.container.querySelector("dialog")!;
			dialog.showModal = () => dialog.setAttribute("open", "");
			dialog.close = () => dialog.removeAttribute("open");
			expect(view.queryByText("Close local panel")).toBeNull();
			const launcher = view.getByRole("button", {
				name: mode === "agent-access" ? "Connect agent" : "Sign in",
			});
			await waitFor(() => expect(launcher).toBeEnabled());
			launcher.focus();
			fireEvent.click(launcher);
			expect(view.getByText("Close local panel")).toBeInTheDocument();
			if (action === "close") fireEvent.click(view.getByText("Close local panel"));
			else if (action === "cancel")
				fireEvent(dialog, new Event("cancel", { bubbles: false, cancelable: true }));
			else fireEvent.click(dialog);
			expect(view.queryByText("Close local panel")).toBeNull();
			expect(cancel).toHaveBeenCalledOnce();
			expect(launcher).toHaveFocus();
		} finally {
			view.unmount();
		}
	});
});

describe("starter operation recovery", () => {
	it("retains unknown transfers across reload and clears only terminal recovery", async () => {
		const storage = new Map<string, string>();
		const localStorage = {
			getItem: (key: string) => storage.get(key) ?? null,
			setItem: (key: string, value: string) => storage.set(key, value),
			removeItem: (key: string) => storage.delete(key),
		};
		vi.stubGlobal("localStorage", localStorage);
		const example = readFileSync(
			resolve(import.meta.dirname, "../../../examples/shared/wallet.ts"),
			"utf8",
		);
		const exports = loadExample(example, {
			"@vegakey/sdk/passkey-wallet": { normalizePermissionAddress },
			"@vegakey/sdk/wallet-session": {},
			"@vegakey/sdk/passkey-wallet/sponsorship": {},
		});
		const wait = vi.fn(async () => {
			throw new Error("Connection lost after signing");
		});
		const reconcile = vi.fn(async () => ({ outcome: "confirmed" }));
		const get = vi.fn(async () => ({ reconcile }));
		const transfer = vi.fn(async () => ({ wait }));
		const wallet = {
			getState: () => ({ status: "active", binding: {}, closed: false }),
			restore: vi.fn(async () => null),
			operations: { transfer, get },
		};
		localStorage.removeItem("wallet-pending-operation");
		try {
			await expect(
				exports.transfer!(wallet, "11111111111111111111111111111111", 1n),
			).rejects.toThrow("Connection lost");
			const id = localStorage.getItem("wallet-pending-operation");
			expect(id).toBeTruthy();
			await expect(
				exports.transfer!(wallet, "11111111111111111111111111111111", 1n),
			).rejects.toThrow("Recover");
			expect(transfer).toHaveBeenCalledOnce();
			await exports.recover!(wallet);
			expect(wallet.restore).toHaveBeenCalledWith({ readOnly: true });
			expect(get).toHaveBeenCalledWith(id);
			expect(reconcile).toHaveBeenCalledOnce();
			expect(localStorage.getItem("wallet-pending-operation")).toBeNull();
			expect(transfer).toHaveBeenCalledOnce();
		} finally {
			localStorage.removeItem("wallet-pending-operation");
			vi.unstubAllGlobals();
		}
	});
	it.each([
		{
			name: "disconnected",
			status: "disconnected",
			approved: false,
			recipient: "11111111111111111111111111111111",
			amount: "1",
		},
		{
			name: "awaiting approval",
			status: "pending",
			approved: false,
			recipient: "11111111111111111111111111111111",
			amount: "1",
		},
		{
			name: "awaiting activation",
			status: "pending",
			approved: true,
			recipient: "11111111111111111111111111111111",
			amount: "1",
		},
		{
			name: "fractional amount",
			status: "active",
			approved: true,
			recipient: "11111111111111111111111111111111",
			amount: "1.5",
		},
		{
			name: "zero amount",
			status: "active",
			approved: true,
			recipient: "11111111111111111111111111111111",
			amount: "0",
		},
		{
			name: "negative amount",
			status: "active",
			approved: true,
			recipient: "11111111111111111111111111111111",
			amount: "-1",
		},
		{
			name: "overflow amount",
			status: "active",
			approved: true,
			recipient: "11111111111111111111111111111111",
			amount: "18446744073709551616",
		},
		{
			name: "invalid recipient",
			status: "active",
			approved: true,
			recipient: "invalid",
			amount: "1",
		},
	])("does not retain an operation ID for $name", async (input) => {
		const values = new Map<string, string>();
		const setItem = vi.fn((key: string, value: string) => values.set(key, value));
		vi.stubGlobal("localStorage", {
			getItem: (key: string) => values.get(key) ?? null,
			setItem,
			removeItem: (key: string) => values.delete(key),
		});
		try {
			const exports = loadExample(
				readFileSync(resolve(import.meta.dirname, "../../../examples/shared/wallet.ts"), "utf8"),
				{
					"@vegakey/sdk/passkey-wallet": { normalizePermissionAddress },
					"@vegakey/sdk/wallet-session": {},
					"@vegakey/sdk/passkey-wallet/sponsorship": {},
				},
			);
			const submit = vi.fn();
			const wallet = {
				getState: () => ({
					status: input.status,
					closed: false,
					...(input.approved ? { binding: {} } : {}),
				}),
				operations: { transfer: submit },
			};
			await expect(exports.transfer!(wallet, input.recipient, input.amount)).rejects.toThrow();
			expect(setItem).not.toHaveBeenCalled();
			expect(submit).not.toHaveBeenCalled();
			expect(values.size).toBe(0);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});
