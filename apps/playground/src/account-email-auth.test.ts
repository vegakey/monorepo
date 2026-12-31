import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAccountWalletDisplaySnapshot } from "@vegakey/widget";
import { createPlaygroundEmailAuth } from "./account-email-auth";
import {
	getPlaygroundSignIn,
	setPlaygroundSignIn,
	usePlaygroundSignIn,
} from "./playground-sign-in";

const json = (value: unknown, status = 200) =>
	new Response(
		JSON.stringify(
			value && typeof value === "object" && "user" in value
				? { expiresAt: value.user === null ? null : Date.UTC(2099, 0, 1), ...value }
				: value,
		),
		{ status },
	);

describe("read-only receiving destinations", () => {
	beforeEach(() => setPlaygroundSignIn(null));
	const user = { id: "receiving-account", email: "person@example.test", name: "Person" };
	const binding = {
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
	};
	it.each(["ready", "pending", "approval_required"])(
		"reads a %s address without publishing spend readiness",
		async (status) => {
			const fetcher = vi.fn(async (url: string) => {
				if (url.endsWith("/session")) return json({ user });
				if (url.includes("/wallet/receive?")) return json({ status, wallet: binding });
				throw new Error(`Unexpected wallet action: ${url}`);
			});
			const auth = createPlaygroundEmailAuth(fetcher, false, "devnet");
			await expect(
				auth.loadWalletReceiveAddress({
					expectedNetwork: "devnet",
					signal: new AbortController().signal,
				}),
			).resolves.toBe(binding.address);
			expect(auth.getWalletDisplay("devnet")).toBeNull();
			expect(getPlaygroundSignIn()).toBeNull();
			expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
				"/api/v1/account/session",
				`/api/v1/account/wallet/receive?expectedAccountId=${user.id}&network=devnet`,
			]);
		},
	);
	it("returns null only for a confirmed missing cookie", async () => {
		const fetcher = vi.fn(async () => json({ user: null }));
		const auth = createPlaygroundEmailAuth(fetcher, false, "devnet");
		await expect(
			auth.loadWalletReceiveAddress({
				expectedNetwork: "devnet",
				signal: new AbortController().signal,
			}),
		).resolves.toBeNull();
		expect(fetcher).toHaveBeenCalledOnce();
	});
	it.each(["unbound", "wrong-network"])(
		"rejects %s without falling back to a sample address",
		async (kind) => {
			const fetcher = vi.fn(async (url: string) =>
				json(
					url.endsWith("/session")
						? { user }
						: kind === "unbound"
							? { status: "unbound" }
							: { status: "ready", wallet: { ...binding, network: "localnet" } },
				),
			);
			const auth = createPlaygroundEmailAuth(fetcher, false, "devnet");
			await expect(
				auth.loadWalletReceiveAddress({
					expectedNetwork: "devnet",
					signal: new AbortController().signal,
				}),
			).rejects.toThrow(
				kind === "unbound" ? "Your wallet is unavailable" : "Select your account wallet’s network",
			);
			expect(auth.getWalletDisplay("devnet")).toBeNull();
		},
	);
	it("discards a destination if identity changes while it loads", async () => {
		let release!: (value: Response) => void;
		const fetcher = vi.fn(async (url: string) =>
			url.endsWith("/session")
				? json({ user })
				: new Promise<Response>((resolve) => {
						release = resolve;
					}),
		);
		const auth = createPlaygroundEmailAuth(fetcher, false, "devnet");
		const pending = auth.loadWalletReceiveAddress({
			expectedNetwork: "devnet",
			signal: new AbortController().signal,
		});
		await vi.waitFor(() => expect(release).toBeTypeOf("function"));
		setPlaygroundSignIn("passkey");
		release(json({ status: "pending", wallet: binding }));
		await expect(pending).rejects.toThrow("Your account changed");
	});
});

describe("playground email account service", () => {
	beforeEach(() => setPlaygroundSignIn(null));
	it("uses a confirmed cookie identity for routing without another request", async () => {
		const user = { id: "returning-account", email: null, name: "Account" };
		const fetcher = vi.fn(async () => json({ user }));
		const auth = createPlaygroundEmailAuth(fetcher);
		await expect(auth.getSession()).resolves.toEqual({
			...user,
			sessionExpiresAt: Date.UTC(2099, 0, 1),
		});
		expect(auth.hasRememberedAccount?.()).toBe(true);
		expect(auth.hasRememberedPasskey?.()).toBeUndefined();
		expect(fetcher).toHaveBeenCalledOnce();
		expect(getPlaygroundSignIn()).toBeNull();
	});
	it("keeps a failed session check unknown instead of treating it as a missing cookie", async () => {
		const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("offline"));
		const auth = createPlaygroundEmailAuth(fetcher);
		await expect(auth.getSession()).rejects.toThrow();
		expect(auth.hasRememberedPasskey?.()).toBeUndefined();
	});
	it("keeps returning-passkey routing when the cookie expires or is signed out", async () => {
		const user = { id: "returning-account", email: null, name: "Account" };
		vi.stubGlobal("localStorage", {
			getItem: (key: string) => (key === "vegakey:account-passkey-known:v1" ? "1" : null),
		});
		try {
			const fetcher = vi
				.fn<typeof fetch>()
				.mockResolvedValueOnce(json({ user }))
				.mockResolvedValueOnce(json({ user: null }))
				.mockResolvedValueOnce(json({ status: true }))
				.mockResolvedValueOnce(json({ user: null }));
			const auth = createPlaygroundEmailAuth(fetcher);
			await auth.getSession();
			expect(auth.hasRememberedPasskey?.()).toBe(true);
			await expect(auth.getSession()).resolves.toBeNull();
			expect(auth.hasRememberedPasskey?.()).toBe(true);
			await auth.signOut();
			expect(auth.hasRememberedPasskey?.()).toBe(true);
			expect(getPlaygroundSignIn()).toBeNull();
		} finally {
			vi.unstubAllGlobals();
		}
	});
	for (const allowUnbound of [false, true]) {
		it(`keeps a missing wallet read-only with grant setup ${allowUnbound ? "enabled" : "disabled"}`, async () => {
			const user = { id: "unbound-account", email: null, name: "Account" };
			const fetcher = vi.fn(async (url: string) =>
				json(url.includes("/wallet?") ? { status: "unbound" } : { user }),
			);
			const auth = createPlaygroundEmailAuth(fetcher, false, "localnet");
			const result = auth.loadWalletDisplay({
				expectedNetwork: "localnet",
				signal: new AbortController().signal,
				allowUnbound,
			});
			if (allowUnbound) await expect(result).resolves.toBeNull();
			else
				await expect(result).rejects.toThrow("Your wallet is unavailable on the selected network");
			expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
				"/api/v1/account/session",
				"/api/v1/account/wallet?expectedAccountId=unbound-account&network=localnet",
			]);
		});
	}
	it("checks saved enrollment through the injected cookie service", async () => {
		const user = { id: "account-person", email: "person@example.test", name: "Person" };
		const fetcher = vi.fn(async (url: string) =>
			json(url.endsWith("/passkeys") ? [{ id: "key" }] : { user }),
		);
		const signal = new AbortController().signal;
		await expect(
			createPlaygroundEmailAuth(fetcher).hasPasskey?.({
				signal,
				expectedIdentity: user,
			}),
		).resolves.toBe(true);
		expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
			"/api/v1/account/session",
			"/api/v1/account/passkeys",
			"/api/v1/account/session",
		]);
	});
	it("requests email-code sign-in and delegates enrollment to the injected service", async () => {
		const fetcher = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(json({ next: "verification" }))
			.mockResolvedValueOnce(json({}, 401));
		const auth = createPlaygroundEmailAuth(fetcher);
		expect(auth.verificationMode).toBe("sign-in");
		await auth.start({ email: "person@example.test" });
		expect(fetcher).toHaveBeenNthCalledWith(
			1,
			"/api/v1/account/start",
			expect.objectContaining({
				credentials: "include",
				method: "POST",
				body: JSON.stringify({ email: "person@example.test", method: "email-code" }),
			}),
		);
		class FakePublicKeyCredential {
			static parseCreationOptionsFromJSON() {}
			toJSON() {}
		}
		vi.stubGlobal("isSecureContext", true);
		vi.stubGlobal("PublicKeyCredential", FakePublicKeyCredential);
		vi.stubGlobal("navigator", { credentials: { create: vi.fn() } });
		try {
			const signal = new AbortController().signal;
			await expect(auth.createPasskey?.({ signal })).rejects.toThrow("Your account changed");
			expect(fetcher).toHaveBeenNthCalledWith(
				2,
				"/api/v1/account/session",
				expect.objectContaining({ credentials: "include", method: "GET", signal }),
			);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("uses cookie credentials and validates account steps and sessions", async () => {
		const fetcher = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(json({ next: "password" }))
			.mockResolvedValueOnce(json({ token: "server-token", user: {} }))
			.mockResolvedValueOnce(
				json({ user: { id: "account-person", email: "person@example.test", name: "Person" } }),
			);
		const auth = createPlaygroundEmailAuth(fetcher);
		expect(await auth.start({ email: "person@example.test" })).toEqual({ next: "password" });
		await auth.password({
			email: "person@example.test",
			password: "correct-password",
			mode: "sign-in",
		});
		expect(await auth.getSession()).toEqual({
			sessionExpiresAt: Date.UTC(2099, 0, 1),
			id: "account-person",
			email: "person@example.test",
			name: "Person",
		});
		expect(getPlaygroundSignIn()).toBeNull();
		expect(fetcher).toHaveBeenNthCalledWith(
			1,
			"/api/v1/account/start",
			expect.objectContaining({
				credentials: "include",
				method: "POST",
				body: JSON.stringify({ email: "person@example.test", method: "email-code" }),
			}),
		);
		expect(fetcher).toHaveBeenNthCalledWith(
			3,
			"/api/v1/account/session",
			expect.objectContaining({ credentials: "include", method: "GET", cache: "no-store" }),
		);
	});

	it("retries cancelled phone sign-in with discoverable server options and confirms the cookie", async () => {
		const user = { id: "phone-account", email: null, name: "Your account" };
		const options = {
			challenge: "server-challenge",
			rpId: "vegakey.localhost",
			allowCredentials: [],
			hints: ["client-device"],
			userVerification: "required",
		};
		class BrowserCredential {
			static parseRequestOptionsFromJSON(value: PublicKeyCredentialRequestOptionsJSON) {
				return { ...value, challenge: new Uint8Array([1, 2, 3]) };
			}
			toJSON() {
				return { id: "phone-passkey", type: "public-key", response: { signature: "signed" } };
			}
		}
		const cancelled = new DOMException("User cancelled", "NotAllowedError");
		const get = vi
			.fn()
			.mockRejectedValueOnce(cancelled)
			.mockResolvedValueOnce(new BrowserCredential());
		const create = vi.fn();
		vi.stubGlobal("isSecureContext", true);
		vi.stubGlobal("PublicKeyCredential", BrowserCredential);
		vi.stubGlobal("navigator", { credentials: { get, create } });
		const fetcher = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(json({ user: null }))
			.mockResolvedValueOnce(json(options))
			.mockResolvedValueOnce(json({ user: null }))
			.mockResolvedValueOnce(json({ user: null }))
			.mockResolvedValueOnce(json(options))
			.mockResolvedValueOnce(json({ verified: true }))
			.mockResolvedValueOnce(json({ user }));
		try {
			const auth = createPlaygroundEmailAuth(fetcher);
			await expect(auth.signInWithPhone!({ signal: new AbortController().signal })).rejects.toBe(
				cancelled,
			);
			expect(getPlaygroundSignIn()).toBeNull();
			expect(fetcher).toHaveBeenCalledTimes(3);
			await expect(
				auth.signInWithPhone!({ signal: new AbortController().signal }),
			).resolves.toEqual({ ...user, sessionExpiresAt: Date.UTC(2099, 0, 1) });
			expect(get).toHaveBeenCalledTimes(2);
			for (const [request] of get.mock.calls)
				expect(request).toEqual({
					mediation: "required",
					publicKey: { ...options, challenge: new Uint8Array([1, 2, 3]), hints: ["hybrid"] },
					signal: expect.any(AbortSignal),
				});
			expect(create).not.toHaveBeenCalled();
			expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
				"/api/v1/account/session",
				"/api/v1/account/passkey/authentication-options",
				"/api/v1/account/session",
				"/api/v1/account/session",
				"/api/v1/account/passkey/authentication-options",
				"/api/v1/account/passkey/authentication-verify",
				"/api/v1/account/session",
			]);
			expect(getPlaygroundSignIn()).toBeNull();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it.each(["ordinary", "immediate"] as const)(
		"waits for a posted %s native verification response before revoking its cookie",
		async (mode) => {
			const user = { id: "account-person", email: "person@example.test", name: "Person" };
			class BrowserCredential {
				static getClientCapabilities = vi.fn(async () => ({ immediateGet: true }));
				static parseRequestOptionsFromJSON() {
					return { challenge: new Uint8Array([1, 2, 3]), rpId: "example.test" };
				}
				toJSON() {
					return { id: "account-passkey", type: "public-key", response: { signature: "signed" } };
				}
			}
			vi.stubGlobal("isSecureContext", true);
			vi.stubGlobal("PublicKeyCredential", BrowserCredential);
			vi.stubGlobal("navigator", {
				userActivation: { isActive: true },
				credentials: { get: vi.fn(async () => new BrowserCredential()) },
			});
			let cookieUser: typeof user | null = null;
			let finishVerification!: () => void;
			const verification = new Promise<Response>((resolve) => {
				finishVerification = () => {
					cookieUser = user;
					resolve(json({ verified: true }));
				};
			});
			const paths: string[] = [];
			const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
				paths.push(url);
				if (url.endsWith("authentication-options")) return json({ challenge: "AQID" });
				if (url.endsWith("authentication-verify")) {
					expect(init).not.toHaveProperty("signal");
					return verification;
				}
				if (url.endsWith("sign-out")) {
					expect(cookieUser).toEqual(user);
					cookieUser = null;
					return json({ status: true });
				}
				return json({ user: cookieUser });
			});
			try {
				const auth = createPlaygroundEmailAuth(fetcher);
				const signingIn = (
					mode === "immediate" ? auth.tryImmediateSignIn! : auth.signInWithPasskey!
				)({ signal: new AbortController().signal });
				const cancelled = expect(signingIn).rejects.toThrow();
				await vi.waitFor(() =>
					expect(paths).toContain("/api/v1/account/passkey/authentication-verify"),
				);
				const signingOut = auth.signOut();
				expect(paths).not.toContain("/api/v1/account/sign-out");
				finishVerification();
				await cancelled;
				await signingOut;
				expect(paths.slice(-2)).toEqual(["/api/v1/account/sign-out", "/api/v1/account/session"]);
				expect(cookieUser).toBeNull();
				expect(getPlaygroundSignIn()).toBeNull();
			} finally {
				vi.unstubAllGlobals();
			}
		},
	);
	it("rejects non-JSON, malformed success and missing identity", async () => {
		const fetcher = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(new Response("<html>unavailable</html>"))
			.mockResolvedValueOnce(json({ next: "pretend-success" }))
			.mockResolvedValueOnce(json({ user: { email: 1, name: "Invalid" } }))
			.mockResolvedValueOnce(json({ user: null }));
		const auth = createPlaygroundEmailAuth(fetcher);
		await expect(auth.start({ email: "a@b.test" })).rejects.toThrow("invalid response");
		await expect(auth.start({ email: "a@b.test" })).rejects.toThrow("invalid sign-in step");
		await expect(auth.getSession()).rejects.toThrow("could not be confirmed");
		expect(await auth.getSession()).toBeNull();
	});
	it("reports service failures and permits a fresh retry", async () => {
		const fetcher = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(json({ error: { code: "verification_resend_cooldown" } }, 429))
			.mockRejectedValueOnce(new TypeError("offline"))
			.mockResolvedValueOnce(json({ next: "verification" }));
		const auth = createPlaygroundEmailAuth(fetcher);
		await expect(auth.start({ email: "a@b.test" })).rejects.toThrow("Wait 30 seconds");
		await expect(auth.start({ email: "a@b.test" })).rejects.toThrow("Check the account service");
		expect(await auth.start({ email: "a@b.test" })).toEqual({ next: "verification" });
	});

	it("clears email state only after cookie revocation is confirmed", async () => {
		let confirmSession!: (response: Response) => void;
		const fetcher = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(json({ status: true }))
			.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						confirmSession = resolve;
					}),
			);
		setPlaygroundSignIn("email");
		const signingOut = createPlaygroundEmailAuth(fetcher).signOut();
		await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
		expect(getPlaygroundSignIn()).toBe("email");
		expect(fetcher).toHaveBeenNthCalledWith(
			1,
			"/api/v1/account/sign-out",
			expect.objectContaining({ credentials: "include", method: "POST", body: "{}" }),
		);
		expect(fetcher).toHaveBeenNthCalledWith(
			2,
			"/api/v1/account/session",
			expect.objectContaining({ credentials: "include", method: "GET", cache: "no-store" }),
		);
		confirmSession(json({ user: null }));
		await signingOut;
		expect(getPlaygroundSignIn()).toBeNull();
	});

	it.each([
		["network rejection", () => Promise.reject(new TypeError("offline"))],
		["provider rejection", () => Promise.resolve(json({}, 503))],
		["unconfirmed success", () => Promise.resolve(json({ status: false }))],
		["token without status", () => Promise.resolve(json({ token: "not-confirmation" }))],
	])("preserves sign-in state after sign-out %s", async (_name, response) => {
		setPlaygroundSignIn("email");
		const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(response);
		await expect(createPlaygroundEmailAuth(fetcher).signOut()).rejects.toThrow();
		expect(getPlaygroundSignIn()).toBe("email");
		expect(fetcher).toHaveBeenCalledTimes(1);
	});

	it("ignores an older signed-in read after confirmed sign-out", async () => {
		let resolveOldRead!: (response: Response) => void;
		const fetcher = vi
			.fn<typeof fetch>()
			.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						resolveOldRead = resolve;
					}),
			)
			.mockResolvedValueOnce(json({ status: true }))
			.mockResolvedValueOnce(json({ user: null }));
		const auth = createPlaygroundEmailAuth(fetcher);
		setPlaygroundSignIn("email");
		const oldRead = auth.getSession();
		await auth.signOut();
		expect(getPlaygroundSignIn()).toBeNull();
		const user = { id: "account-person", email: "person@example.test", name: "Person" };
		resolveOldRead(json({ user }));
		await expect(oldRead).rejects.toThrow("Your account changed");
		expect(getPlaygroundSignIn()).toBeNull();
	});

	it("ignores an older empty read after failed sign-out and allows fresh reads", async () => {
		let resolveOldRead!: (response: Response) => void;
		const fetcher = vi
			.fn<typeof fetch>()
			.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						resolveOldRead = resolve;
					}),
			)
			.mockRejectedValueOnce(new TypeError("offline"))
			.mockResolvedValueOnce(json({ user: null }));
		const auth = createPlaygroundEmailAuth(fetcher);
		setPlaygroundSignIn("email");
		const oldRead = auth.getSession();
		await expect(auth.signOut()).rejects.toThrow();
		resolveOldRead(json({ user: null }));
		await expect(oldRead).rejects.toThrow("Your account changed");
		expect(getPlaygroundSignIn()).toBe("email");
		await auth.getSession();
		expect(getPlaygroundSignIn()).toBeNull();
	});

	it.each([
		["remaining session", () => Promise.resolve(json({ user: { email: "a@b.test", name: "A" } }))],
		["malformed session", () => Promise.resolve(json({ user: {} }))],
		["failed session check", () => Promise.reject(new TypeError("offline"))],
		["provider session failure", () => Promise.resolve(json({}, 503))],
	])("preserves sign-in state after %s", async (_name, response) => {
		setPlaygroundSignIn("email");
		const fetcher = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(json({ status: true }))
			.mockImplementationOnce(response);
		await expect(createPlaygroundEmailAuth(fetcher).signOut()).rejects.toThrow();
		expect(getPlaygroundSignIn()).toBe("email");
	});

	it("does not clear local passkey state when email has no session", async () => {
		setPlaygroundSignIn("passkey");
		const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({ user: null }));
		expect(await createPlaygroundEmailAuth(fetcher).getSession()).toBeNull();
		expect(getPlaygroundSignIn()).toBe("passkey");
	});
});

describe("local playground sign-in notifications", () => {
	it("broadcasts without subscribers and validates remote changes without rebroadcasting", () => {
		class FakeChannel {
			static instances: FakeChannel[] = [];
			postMessage = vi.fn();
			close = vi.fn();
			listener?: (event: MessageEvent<unknown>) => void;
			constructor(readonly name: string) {
				FakeChannel.instances.push(this);
			}
			addEventListener(_type: string, listener: (event: MessageEvent<unknown>) => void) {
				this.listener = listener;
			}
			removeEventListener = vi.fn();
		}
		vi.stubGlobal("BroadcastChannel", FakeChannel);
		try {
			setPlaygroundSignIn(null);
			expect(FakeChannel.instances).toHaveLength(1);
			expect(FakeChannel.instances[0]?.postMessage).toHaveBeenCalledWith(null);
			expect(FakeChannel.instances[0]?.close).toHaveBeenCalledOnce();
			const first = renderHook(usePlaygroundSignIn);
			const second = renderHook(usePlaygroundSignIn);
			const receiver = FakeChannel.instances[1]!;
			expect(FakeChannel.instances).toHaveLength(2);
			act(() => receiver.listener?.(new MessageEvent("message", { data: "passkey" })));
			expect(first.result.current).toBe("passkey");
			expect(second.result.current).toBe("passkey");
			act(() => receiver.listener?.(new MessageEvent("message", { data: { method: "email" } })));
			expect(first.result.current).toBe("passkey");
			expect(receiver.postMessage).not.toHaveBeenCalled();
			first.unmount();
			expect(receiver.close).not.toHaveBeenCalled();
			second.unmount();
			expect(receiver.removeEventListener).toHaveBeenCalledWith("message", receiver.listener);
			expect(receiver.close).toHaveBeenCalledOnce();
		} finally {
			vi.unstubAllGlobals();
			setPlaygroundSignIn(null);
		}
	});
});
import { act, renderHook } from "@testing-library/react";

describe("playground passkey-first accounts", () => {
	beforeEach(() => setPlaygroundSignIn(null));
	it("reads provisional identity with its server id and null email", async () => {
		const user = { id: "no-email-account", email: null, name: "Your account" };
		const auth = createPlaygroundEmailAuth(vi.fn(async () => json({ user })));
		await expect(auth.getSession()).resolves.toEqual({
			...user,
			sessionExpiresAt: Date.UTC(2099, 0, 1),
		});
		expect(getPlaygroundSignIn()).toBeNull();
	});
	it("requires stable ids in cookie session responses", async () => {
		const auth = createPlaygroundEmailAuth(
			vi.fn(async () => json({ user: { email: null, name: "Your account" } })),
		);
		await expect(auth.getSession()).rejects.toThrow("could not be confirmed");
	});
	it("retains unsigned state when a created account lacks a confirmed wallet", async () => {
		setPlaygroundSignIn(null);
		const user = { id: "no-email-account", email: null, name: "Your account" };
		class BrowserCredential {
			static parseCreationOptionsFromJSON(value: unknown) {
				return value;
			}
			toJSON() {
				return { id: "new-key", type: "public-key", response: { attestationObject: "signed" } };
			}
		}
		const create = vi.fn(async () => new BrowserCredential());
		const get = vi.fn();
		vi.stubGlobal("isSecureContext", true);
		vi.stubGlobal("PublicKeyCredential", BrowserCredential);
		vi.stubGlobal("navigator", { credentials: { create, get } });
		try {
			const fetcher = vi
				.fn<typeof fetch>()
				.mockRejectedValue(new Error("Wallet unavailable"))
				.mockResolvedValueOnce(json({ challenge: "challenge", user: { id: btoa(user.id) } }))
				.mockResolvedValueOnce(json({ verified: true }))
				.mockResolvedValueOnce(json({ user }));
			const auth = createPlaygroundEmailAuth(fetcher, false, "localnet");
			await expect(
				auth.createAccountWithPasskey!({ signal: new AbortController().signal }),
			).resolves.toEqual({ ...user, sessionExpiresAt: Date.UTC(2099, 0, 1) });
			expect(create).toHaveBeenCalledOnce();
			expect(get).not.toHaveBeenCalled();
			expect(getPlaygroundSignIn()).toBeNull();
			await expect(
				auth.completeSignIn({
					expectedIdentity: user,
					expectedNetwork: "localnet",
					signal: new AbortController().signal,
				}),
			).rejects.toThrow();
			expect(getPlaygroundSignIn()).toBeNull();
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

describe("playground immediate account adapter", () => {
	it("leaves unsupported availability unknown without marking an account signed in", async () => {
		vi.stubGlobal("navigator", { userActivation: { isActive: false } });
		try {
			setPlaygroundSignIn(null);
			const fetcher = vi.fn<typeof fetch>();
			const auth = createPlaygroundEmailAuth(fetcher, false, "localnet");
			await expect(
				auth.tryImmediateSignIn!({ signal: new AbortController().signal }),
			).resolves.toEqual({ status: "unsupported" });
			expect(fetcher).not.toHaveBeenCalled();
			expect(getPlaygroundSignIn()).toBeNull();
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

describe("playground wallet sign-in completion", () => {
	const user = { id: "wallet-account", email: null, name: "Your account" };
	const bound = {
		accountId: user.id,
		passkeyId: "root-row",
		credentialId: "native-key",
		programAddress: "program",
		walletAddress: "state",
		address: "vault",
		genesisHash: "genesis",
		network: "localnet" as const,
		rpId: "vegakey.localhost",
		origins: ["https://playground.vegakey.localhost"],
	};
	function setup(
		overrides: {
			identity?: typeof user;
			binding?: typeof bound | (Omit<typeof bound, "network"> & { network: "devnet" });
			submit?: () => Promise<Response>;
		} = {},
	) {
		class Credential {
			static parseRequestOptionsFromJSON(value: unknown) {
				return value;
			}
			toJSON() {
				return {
					id: bound.credentialId,
					type: "public-key",
					response: { signature: "signed", authenticatorData: "data", clientDataJSON: "json" },
				};
			}
		}
		const get = vi.fn(async () => new Credential());
		vi.stubGlobal("isSecureContext", true);
		vi.stubGlobal("PublicKeyCredential", Credential);
		vi.stubGlobal("navigator", { credentials: { get } });
		const fetcher = vi.fn(async (url: string) => {
			if (url.endsWith("/session")) return json({ user: overrides.identity ?? user });
			if (url.includes("/wallet?") && overrides.identity && overrides.identity.id !== user.id)
				return json({ error: { message: "Your account changed" } }, 409);
			if (url.includes("/wallet?"))
				return json({ status: "ready", wallet: overrides.binding ?? bound });
			if (url.includes("/wallet/balance?"))
				return json({ address: bound.address, network: bound.network, lamports: "3000000000" });
			if (url.split("?")[0]!.endsWith("/connect-options"))
				return json({
					operationId: "approval",
					publicKey: {
						challenge: "approval",
						rpId: bound.rpId,
						allowCredentials: [{ type: "public-key", id: bound.credentialId }],
					},
				});
			if (url.split("?")[0]!.endsWith("/connect"))
				return overrides.submit
					? overrides.submit()
					: json({ status: "ready", wallet: overrides.binding ?? bound });
			throw new Error(`Unexpected URL ${url}`);
		});
		return { auth: createPlaygroundEmailAuth(fetcher, false, "localnet"), fetcher, get };
	}
	beforeEach(() => setPlaygroundSignIn(null));
	it("publishes only after native approval returns a ready binding", async () => {
		let finish!: (value: Response) => void;
		const { auth, fetcher, get } = setup({
			submit: () =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		});
		try {
			await expect(auth.getSession()).resolves.toEqual({
				...user,
				sessionExpiresAt: Date.UTC(2099, 0, 1),
			});
			expect(getPlaygroundSignIn()).toBeNull();
			const completing = auth.completeSignIn({
				expectedIdentity: user,
				expectedNetwork: "localnet",
				signal: new AbortController().signal,
			});
			await vi.waitFor(() =>
				expect(fetcher.mock.calls.some(([url]) => url.split("?")[0]!.endsWith("/connect"))).toBe(
					true,
				),
			);
			expect(get).toHaveBeenCalledOnce();
			expect(getPlaygroundSignIn()).toBeNull();
			finish(json({ status: "ready", wallet: bound }));
			await expect(completing).resolves.toEqual(bound);
			expect(getPlaygroundSignIn()).toBe("email");
			const display = auth.getWalletDisplay("localnet")!;
			expect(display.binding).toEqual(bound);
			await vi.waitFor(() =>
				expect(getAccountWalletDisplaySnapshot(display.wallet).balance).toBe(3_000_000_000n),
			);
			expect(get).toHaveBeenCalledOnce();
		} finally {
			vi.unstubAllGlobals();
		}
	});
	it.each(["identity", "account", "network", "failure"] as const)(
		"keeps sign-in unpublished after %s mismatch or failure",
		async (kind) => {
			const { auth, get } = setup({
				...(kind === "identity" ? { identity: { ...user, id: "other-account" } } : {}),
				...(kind === "account" ? { binding: { ...bound, accountId: "other-account" } } : {}),
				...(kind === "network" ? { binding: { ...bound, network: "devnet" as const } } : {}),
				...(kind === "failure"
					? { submit: async () => json({ error: { message: "Wallet unavailable" } }, 503) }
					: {}),
			});
			try {
				await expect(
					auth.completeSignIn({
						expectedIdentity: user,
						expectedNetwork: "localnet",
						signal: new AbortController().signal,
					}),
				).rejects.toThrow(
					kind === "identity"
						? "Your account changed"
						: kind === "account"
							? "invalid wallet"
							: kind === "network"
								? "network"
								: "Wallet unavailable",
				);
				expect(getPlaygroundSignIn()).toBeNull();
				if (kind === "identity") expect(get).not.toHaveBeenCalled();
			} finally {
				vi.unstubAllGlobals();
			}
		},
	);
});

describe("playground email mutation sign-out ordering", () => {
	beforeEach(() => setPlaygroundSignIn(null));
	it.each(["verify", "password"] as const)(
		"drains a posted %s response before revoking its cookie",
		async (method) => {
			const user = { id: "email-account", email: "person@example.test", name: "Person" };
			let cookieUser: typeof user | null = null;
			let finishMutation!: () => void;
			const mutation = new Promise<Response>((resolve) => {
				finishMutation = () => {
					cookieUser = user;
					resolve(json({ status: true }));
				};
			});
			const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
				if (url.endsWith(`/${method}`)) {
					expect(init).not.toHaveProperty("signal");
					return mutation;
				}
				if (url.endsWith("/sign-out")) {
					expect(cookieUser).toEqual(user);
					cookieUser = null;
					return json({ status: true });
				}
				if (url.endsWith("/session")) return json({ user: cookieUser });
				throw new Error(`Unexpected URL ${url}`);
			});
			const auth = createPlaygroundEmailAuth(fetcher);
			const signingIn =
				method === "verify"
					? auth.verify({ email: user.email, otp: "123456" })
					: auth.password({ email: user.email, password: "correct-password", mode: "sign-in" });
			const rejected = expect(signingIn).rejects.toThrow();
			expect(fetcher).toHaveBeenCalledTimes(1);
			const signingOut = auth.signOut();
			expect(fetcher).toHaveBeenCalledTimes(1);
			expect(cookieUser).toBeNull();
			expect(getPlaygroundSignIn()).toBeNull();
			finishMutation();
			await rejected;
			await signingOut;
			expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
				`/api/v1/account/${method}`,
				"/api/v1/account/sign-out",
				"/api/v1/account/session",
			]);
			expect(cookieUser).toBeNull();
			await expect(auth.getSession()).resolves.toBeNull();
			expect(getPlaygroundSignIn()).toBeNull();
		},
	);
});
