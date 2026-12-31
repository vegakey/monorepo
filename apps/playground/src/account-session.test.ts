import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getAccountWalletDisplaySnapshot } from "@vegakey/widget";
import * as widget from "@vegakey/widget";
import { createPlaygroundEmailAuth } from "./account-email-auth";
import {
	getPlaygroundSignIn,
	setPlaygroundSignIn,
	subscribePlaygroundSignIn,
} from "./playground-sign-in";

const sessionExpiresAt = Date.UTC(2099, 0, 1);
const user = { id: "account", email: null, name: "Your account", sessionExpiresAt };
const binding = {
	accountId: user.id,
	passkeyId: "root",
	credentialId: "credential",
	programAddress: "program",
	walletAddress: "state",
	address: "vault",
	genesisHash: "genesis",
	network: "localnet",
	rpId: "vegakey.localhost",
	origins: ["https://playground.vegakey.localhost"],
};
const json = (value: unknown) =>
	new Response(
		JSON.stringify(
			typeof value === "object" && value !== null && "user" in value && !("expiresAt" in value)
				? { ...value, expiresAt: value.user === null ? null : sessionExpiresAt }
				: value,
		),
	);
const input = () => ({ expectedNetwork: "localnet", signal: new AbortController().signal });

afterEach(() => vi.restoreAllMocks());

function fixture(walletResponse: unknown = { status: "ready", wallet: binding }) {
	const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
		expect(init?.method).toBe("GET");
		expect(init?.credentials).toBe("include");
		if (url.endsWith("/session")) return json({ user });
		if (url.includes("/wallet?expectedAccountId=account")) return json(walletResponse);
		if (url.includes("/wallet/balance?"))
			return json({ address: binding.address, network: binding.network, lamports: "2000000000" });
		throw new Error(`Unexpected request ${url}`);
	});
	return { fetcher, auth: createPlaygroundEmailAuth(fetcher, false, "localnet") };
}

beforeEach(() => setPlaygroundSignIn(null));

it.each([null, "alex@example.test"])(
	"shares cookie-only restoration while revalidating each later mount (email: %s)",
	async (email) => {
		const f = fixture();
		const identity = { ...user, email };
		f.fetcher.mockImplementation(async (url) => {
			expect(url).toBe("/api/v1/account/session");
			return json({ user: identity });
		});
		await Promise.all([f.auth.restoreSignIn(input()), f.auth.restoreSession!()]);
		expect(f.fetcher).toHaveBeenCalledTimes(1);
		await expect(f.auth.restoreSession!()).resolves.toEqual(identity);
		expect(f.fetcher).toHaveBeenCalledTimes(2);
		await expect(f.auth.getSession()).resolves.toEqual(identity);
		expect(f.fetcher).toHaveBeenCalledTimes(3);
	},
);

it("revalidates an absent session on later mounts without fetching wallet information", async () => {
	const f = fixture();
	f.fetcher.mockImplementation(async () => json({ user: null }));
	await expect(f.auth.restoreSession!()).resolves.toBeNull();
	await expect(f.auth.restoreSession!()).resolves.toBeNull();
	expect(f.fetcher).toHaveBeenCalledTimes(2);
});

it("keeps explicit session validation independent of an older pending mount read", async () => {
	const f = fixture();
	let finish!: (response: Response) => void;
	f.fetcher.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				finish = resolve;
			}),
	);
	const mounted = f.auth.restoreSession!();
	f.fetcher.mockResolvedValueOnce(json({ user: null }));
	await expect(f.auth.getSession()).resolves.toBeNull();
	finish(json({ user }));
	await expect(mounted).resolves.toBeNull();
	expect(f.auth.getSessionSnapshot?.()).toBeNull();
	expect(f.fetcher).toHaveBeenCalledTimes(2);
});

it("does not restore an older cookie after explicit validation observes sign-out", async () => {
	const f = fixture();
	let finish!: (response: Response) => void;
	f.fetcher.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				finish = resolve;
			}),
	);
	const restoring = f.auth.restoreSignIn(input());
	f.fetcher.mockResolvedValueOnce(json({ user: null }));
	await expect(f.auth.getSession()).resolves.toBeNull();
	finish(json({ user }));
	await expect(restoring).resolves.toBe(false);
	expect(getPlaygroundSignIn()).toBeNull();
	expect(f.auth.getSessionSnapshot?.()).toBeNull();
	expect(f.fetcher).toHaveBeenCalledTimes(2);
});

it("invalidates display identity when another window changes sign-in", async () => {
	const f = displayFixture();
	await expect(f.auth.restoreSession!()).resolves.toEqual(user);
	f.setCookie(null);
	setPlaygroundSignIn(null);
	await expect(f.auth.restoreSession!()).resolves.toBeNull();
	expect(f.fetcher.mock.calls.filter(([url]) => url.endsWith("/session"))).toHaveLength(2);
});

it("keeps a confirmed signed-out snapshot while revalidating the next mount", async () => {
	const f = displayFixture();
	await f.auth.restoreSession!();
	await f.auth.signOut();
	const requests = f.fetcher.mock.calls.length;
	await expect(f.auth.restoreSession!()).resolves.toBeNull();
	expect(f.auth.getSessionSnapshot?.()).toBeNull();
	expect(f.fetcher).toHaveBeenCalledTimes(requests + 1);
});

it("does not let an aborted mount reader cancel another surface's session restoration", async () => {
	const f = fixture();
	let finish!: (response: Response) => void;
	f.fetcher.mockImplementation(
		() =>
			new Promise((resolve) => {
				finish = resolve;
			}),
	);
	const controller = new AbortController();
	const restoring = f.auth.restoreSignIn({ ...input(), signal: controller.signal });
	const mounted = f.auth.restoreSession!();
	controller.abort();
	await expect(restoring).rejects.toThrow();
	finish(json({ user }));
	await expect(mounted).resolves.toEqual(user);
	expect(f.fetcher).toHaveBeenCalledOnce();
});

it.each([null, "alex@example.test"])(
	"restores the cookie account after a reload (email: %s) without reading a wallet",
	async (email) => {
		const f = fixture();
		f.fetcher.mockImplementation(async (url) =>
			json(
				url.endsWith("/session")
					? { user: { ...user, email } }
					: { status: "ready", wallet: binding },
			),
		);
		await expect(f.auth.restoreSignIn(input())).resolves.toBe(true);
		expect(getPlaygroundSignIn()).toBe("email");
		expect(f.auth.getSessionSnapshot?.()).toEqual({ ...user, email });
		expect(f.auth.getWalletDisplay("localnet")).toBeNull();
		// A fresh document loses its in-memory display while the cookie remains valid.
		setPlaygroundSignIn(null);
		await expect(
			createPlaygroundEmailAuth(f.fetcher, false, "localnet").restoreSignIn(input()),
		).resolves.toBe(true);
		expect(getPlaygroundSignIn()).toBe("email");
		expect(f.fetcher.mock.calls.map(([url]) => url)).toEqual([
			"/api/v1/account/session",
			"/api/v1/account/session",
		]);
	},
);

it("clears an expired cookie display without reading a wallet", async () => {
	setPlaygroundSignIn("email");
	const f = fixture();
	f.fetcher.mockResolvedValue(json({ user: null }));
	await expect(f.auth.restoreSignIn(input())).resolves.toBe(false);
	expect(getPlaygroundSignIn()).toBeNull();
	expect(f.fetcher).toHaveBeenCalledOnce();
});

it("rejects an invalid cookie identity without reading a wallet", async () => {
	const f = fixture();
	f.fetcher.mockResolvedValue(json({ user: { email: null } }));
	await expect(f.auth.restoreSignIn(input())).rejects.toThrow("could not be confirmed");
	expect(getPlaygroundSignIn()).toBeNull();
	expect(f.fetcher).toHaveBeenCalledOnce();
});

it.each(["unbound", "pending", "approval_required"])(
	"restores cookie identity independently of a %s wallet",
	async (status) => {
		const f = fixture({ status, ...(status === "unbound" ? {} : { wallet: binding }) });
		await expect(f.auth.restoreSignIn(input())).resolves.toBe(true);
		expect(getPlaygroundSignIn()).toBe("email");
		expect(f.auth.getSessionSnapshot?.()).toEqual(user);
		expect(f.auth.getWalletDisplay("localnet")).toBeNull();
		expect(f.fetcher).toHaveBeenCalledExactlyOnceWith(
			"/api/v1/account/session",
			expect.any(Object),
		);
	},
);

it("restores cookie identity independently of a wallet on another network", async () => {
	const f = fixture({ status: "ready", wallet: { ...binding, network: "devnet" } });
	await expect(f.auth.restoreSignIn(input())).resolves.toBe(true);
	expect(getPlaygroundSignIn()).toBe("email");
	expect(f.auth.getWalletDisplay("devnet")).toBeNull();
	expect(f.fetcher).toHaveBeenCalledExactlyOnceWith("/api/v1/account/session", expect.any(Object));
});

it.each([409, 503])(
	"restores cookie identity without touching an unavailable wallet route (%s)",
	async (status) => {
		const f = fixture();
		f.fetcher.mockImplementation(async (url) => {
			if (url.endsWith("/session")) return json({ user });
			return new Response(JSON.stringify({ error: { message: "Your account changed" } }), {
				status,
			});
		});
		await expect(f.auth.restoreSignIn(input())).resolves.toBe(true);
		expect(getPlaygroundSignIn()).toBe("email");
		expect(f.auth.getWalletDisplay("localnet")).toBeNull();
		expect(f.fetcher).toHaveBeenCalledExactlyOnceWith(
			"/api/v1/account/session",
			expect.any(Object),
		);
	},
);

it.each(["display", "revocation", "abort", "sign-out", "account-operation"])(
	"ignores a stale cookie read after %s changes",
	async (change) => {
		const f = fixture();
		let finish!: (response: Response) => void;
		f.fetcher.mockImplementationOnce(async () => {
			return new Promise<Response>((resolve) => {
				finish = resolve;
			});
		});
		const controller = new AbortController();
		let current = true;
		const restoring = f.auth.restoreSignIn({
			...input(),
			signal: controller.signal,
			isCurrent: () => current,
		});
		await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
		if (change === "display") setPlaygroundSignIn(null);
		if (change === "revocation") current = false;
		if (change === "abort") controller.abort();
		if (change === "sign-out") {
			f.fetcher.mockResolvedValueOnce(json({ status: true }));
			f.fetcher.mockResolvedValueOnce(json({ user: null }));
			await f.auth.signOut();
		}
		if (change === "account-operation") {
			f.fetcher.mockResolvedValueOnce(json({ status: true }));
			await f.auth.password({ email: "alex@example.test", password: "password", mode: "sign-in" });
		}
		finish(json({ user }));
		if (change === "abort") await expect(restoring).rejects.toThrow();
		else await expect(restoring).resolves.toBe(false);
		expect(getPlaygroundSignIn()).toBeNull();
		expect(f.auth.getWalletDisplay("localnet")).toBeNull();
		expect(f.fetcher.mock.calls.some(([url]) => url.includes("/wallet"))).toBe(false);
		if (change === "sign-out") expect(f.auth.getSessionSnapshot?.()).toBeNull();
		if (change === "display" || change === "account-operation")
			expect(f.auth.getSessionSnapshot?.()).toBeUndefined();
	},
);

it.each(["sign-out", "account-operation"])(
	"does not start restoration while %s is pending",
	async (operation) => {
		const f = fixture();
		let finish!: (response: Response) => void;
		f.fetcher.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		const pending =
			operation === "sign-out"
				? f.auth.signOut()
				: f.auth.password({ email: "alex@example.test", password: "password", mode: "sign-in" });
		await expect(f.auth.restoreSignIn(input())).resolves.toBe(false);
		expect(f.fetcher).toHaveBeenCalledOnce();
		expect(getPlaygroundSignIn()).toBeNull();
		if (operation === "sign-out") f.fetcher.mockResolvedValueOnce(json({ user: null }));
		finish(json({ status: true }));
		await pending;
	},
);

it("preserves another window's sign-in when an older cookie read finishes", async () => {
	const channel = new EventTarget();
	vi.stubGlobal(
		"BroadcastChannel",
		class {
			addEventListener = channel.addEventListener.bind(channel);
			removeEventListener = channel.removeEventListener.bind(channel);
			postMessage() {}
			close() {}
		},
	);
	const unsubscribe = subscribePlaygroundSignIn(() => {});
	try {
		const f = fixture();
		let finish!: (response: Response) => void;
		f.fetcher.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		const restoring = f.auth.restoreSignIn(input());
		channel.dispatchEvent(new MessageEvent("message", { data: "passkey" }));
		finish(json({ user }));
		await expect(restoring).resolves.toBe(false);
		expect(getPlaygroundSignIn()).toBe("passkey");
		expect(f.auth.getSessionSnapshot?.()).toBeUndefined();
		expect(f.auth.getWalletDisplay("localnet")).toBeNull();
		expect(f.fetcher).toHaveBeenCalledOnce();
	} finally {
		unsubscribe();
		vi.unstubAllGlobals();
	}
});

it("preserves the confirmed display when the account service fails", async () => {
	const f = fixture();
	setPlaygroundSignIn("email");
	f.fetcher.mockRejectedValue(new Error("Service unavailable"));
	await expect(f.auth.restoreSignIn(input())).rejects.toThrow();
	expect(getPlaygroundSignIn()).toBe("email");
});

function displayFixture() {
	let cookie: typeof user | null = user;
	let failure = false;
	let balanceFailure = false;
	let wallet: unknown = { status: "ready", wallet: binding };
	const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
		if (failure) throw new Error("Service unavailable");
		if (url.endsWith("/sign-out")) {
			cookie = null;
			return json({ status: true });
		}
		expect(init?.method).toBe("GET");
		if (url.endsWith("/session")) return json({ user: cookie });
		if (url.includes("/wallet/balance?")) {
			if (balanceFailure) throw new Error("Balance service unavailable");
			return json({ address: binding.address, network: binding.network, lamports: "2000000000" });
		}
		if (url.includes("/wallet?")) return json(wallet);
		throw new Error(`Unexpected URL ${url}`);
	});
	return {
		auth: createPlaygroundEmailAuth(fetcher, false, "localnet"),
		fetcher,
		setCookie(value: typeof user | null) {
			cookie = value;
		},
		setFailure() {
			failure = true;
		},
		setBalanceFailure() {
			balanceFailure = true;
		},
		setWallet(value: unknown) {
			wallet = value;
		},
	};
}

it("loads address and read-only balance explicitly after restoring cookie identity", async () => {
	const f = displayFixture();
	await expect(f.auth.restoreSignIn(input())).resolves.toBe(true);
	expect(f.auth.getWalletDisplay("localnet")).toBeNull();
	await f.auth.loadWalletDisplay(input());
	const display = f.auth.getWalletDisplay("localnet")!;
	expect(display.binding.address).toBe(binding.address);
	expect(display.wallet.address).toBe(binding.address);
	await vi.waitFor(() =>
		expect(getAccountWalletDisplaySnapshot(display.wallet).balance).toBe(2_000_000_000n),
	);
	expect(f.auth.getWalletDisplay("devnet")).toBeNull();
	expect(await f.auth.loadWalletDisplay(input())).toBe(display);
	expect(f.auth.getWalletDisplay("localnet")!.wallet).toBe(display.wallet);
	expect(f.fetcher.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
	expect(f.fetcher.mock.calls.some(([url]) => url.includes("connect"))).toBe(false);
});

it("restores an existing Devnet wallet without setup or another approval", async () => {
	const devnetBinding = { ...binding, network: "devnet" };
	const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
		expect(init?.method).toBe("GET");
		if (url.endsWith("/session")) return json({ user });
		expect(url).toBe("/api/v1/account/wallet?expectedAccountId=account&network=devnet");
		return json({ status: "ready", wallet: devnetBinding });
	});
	const auth = createPlaygroundEmailAuth(fetcher, false, "devnet");
	const selected = { expectedNetwork: "devnet", signal: new AbortController().signal };
	await expect(auth.restoreSignIn(selected)).resolves.toBe(true);
	const display = await auth.loadWalletDisplay({ ...selected, refreshBalance: false });
	expect(display?.binding).toEqual(devnetBinding);
	expect(display?.wallet.address).toBe(binding.address);
	expect(auth.getWalletDisplay("devnet")).toBe(display);
	expect(auth.getWalletDisplay("localnet")).toBeNull();
	expect(fetcher.mock.calls).toHaveLength(3);
});

it("retains its adapter and last balance across account-service and background balance failures", async () => {
	const f = displayFixture();
	await f.auth.restoreSignIn(input());
	await f.auth.loadWalletDisplay(input());
	const display = f.auth.getWalletDisplay("localnet")!;
	await vi.waitFor(() =>
		expect(getAccountWalletDisplaySnapshot(display.wallet).balance).toBe(2_000_000_000n),
	);
	f.setBalanceFailure();
	// Passive warming reuses a successful balance until its 15-second window expires.
	vi.spyOn(Date, "now").mockReturnValue(Date.now() + 15_001);
	await expect(f.auth.loadWalletDisplay(input())).resolves.toBe(display);
	await vi.waitFor(() =>
		expect(getAccountWalletDisplaySnapshot(display.wallet).error).toContain(
			"Balance service unavailable",
		),
	);
	expect(getAccountWalletDisplaySnapshot(display.wallet).balance).toBe(2_000_000_000n);
	f.setFailure();
	await expect(f.auth.loadWalletDisplay(input())).rejects.toThrow();
	expect(f.auth.getWalletDisplay("localnet")).toBe(display);
	expect(getPlaygroundSignIn()).toBe("email");
});

it.each([null, { ...user, id: "another-account" }])(
	"invalidates a warm snapshot after observing cookie identity %s",
	async (next) => {
		const f = displayFixture();
		await f.auth.restoreSignIn(input());
		await f.auth.loadWalletDisplay(input());
		expect(f.auth.getWalletDisplay("localnet")).not.toBeNull();
		f.setCookie(next);
		await expect(f.auth.getSession()).resolves.toEqual(next);
		expect(f.auth.getWalletDisplay("localnet")).toBeNull();
	},
);

it.each([{ status: "unbound" }, { status: "ready", wallet: { ...binding, network: "devnet" } }])(
	"discards a warm display when its authoritative binding becomes unavailable: %s",
	async (next) => {
		const f = displayFixture();
		await f.auth.restoreSignIn(input());
		await f.auth.loadWalletDisplay(input());
		f.setWallet(next);
		await expect(f.auth.loadWalletDisplay(input())).rejects.toThrow(
			next?.status === "ready"
				? "Select your account wallet’s network"
				: "Your wallet is unavailable on the selected network",
		);
		expect(f.auth.getWalletDisplay("localnet")).toBeNull();
	},
);

it.each(["abort", "sign-out"])(
	"prevents a late display read from publishing after %s",
	async (change) => {
		const f = displayFixture();
		let finish!: (response: Response) => void;
		let revoked = false;
		f.fetcher.mockImplementation(async (url) => {
			if (url.endsWith("/sign-out")) {
				revoked = true;
				return json({ status: true });
			}
			if (url.endsWith("/session")) return json({ user: revoked ? null : user });
			return new Promise((resolve) => {
				finish = resolve;
			});
		});
		setPlaygroundSignIn("email");
		const controller = new AbortController();
		const loading = f.auth.loadWalletDisplay({ ...input(), signal: controller.signal });
		const rejected = expect(loading).rejects.toThrow();
		await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
		if (change === "abort") controller.abort();
		else await f.auth.signOut();
		finish(json({ status: "ready", wallet: binding }));
		await rejected;
		expect(f.auth.getWalletDisplay("localnet")).toBeNull();
	},
);

it("withdraws a cached identity when a later mount observes an expired cookie", async () => {
	const f = displayFixture();
	await f.auth.restoreSession!();
	expect(f.auth.getSessionSnapshot?.()).toEqual(user);
	f.setCookie(null);
	await expect(f.auth.restoreSession!()).resolves.toBeNull();
	expect(f.auth.getSessionSnapshot?.()).toBeNull();
	expect(f.fetcher.mock.calls.filter(([url]) => url.endsWith("/session"))).toHaveLength(2);
});

it("loads fresh and cached receiving addresses without fetching a balance until management opens", async () => {
	const f = displayFixture();
	const current = await f.auth.loadWalletDisplay({ ...input(), refreshBalance: false });
	expect(current?.wallet.address).toBe(binding.address);
	await expect(
		f.auth.loadWalletDisplay({ ...input(), reuseDisplay: true, refreshBalance: false }),
	).resolves.toBe(current);
	expect(f.fetcher.mock.calls.some(([url]) => url.includes("/wallet/balance?"))).toBe(false);
	await f.auth.loadWalletDisplay({ ...input(), reuseDisplay: true });
	await vi.waitFor(() =>
		expect(f.fetcher.mock.calls.filter(([url]) => url.includes("/wallet/balance?"))).toHaveLength(
			1,
		),
	);
});

it("expires a live idle identity at its exact deadline without a wallet read or sign-out RPC", async () => {
	vi.useFakeTimers();
	vi.setSystemTime(Date.UTC(2026, 11, 6));
	try {
		const expiresAt = Date.now() + 1_000;
		const f = fixture();
		f.fetcher.mockResolvedValue(json({ user, expiresAt }));
		const identity = await f.auth.getSession();
		f.auth.completeIdentitySignIn(identity!);
		expect(getPlaygroundSignIn()).toBe("email");
		await vi.advanceTimersByTimeAsync(999);
		expect(f.auth.getSessionSnapshot?.()).toEqual({ ...user, sessionExpiresAt: expiresAt });
		await vi.advanceTimersByTimeAsync(1);
		expect(getPlaygroundSignIn()).toBeNull();
		expect(f.auth.getSessionSnapshot?.()).toBeNull();
		expect(f.auth.getWalletDisplay("localnet")).toBeNull();
		expect(f.fetcher.mock.calls.map(([url]) => url)).toEqual(["/api/v1/account/session"]);
	} finally {
		vi.useRealTimers();
	}
});

it.each(["focus", "pageshow", "visibilitychange"])(
	"expires known identity on %s after a suspended timer while offline",
	async (event) => {
		vi.useFakeTimers();
		vi.setSystemTime(Date.UTC(2026, 11, 6));
		try {
			const expiresAt = Date.now() + 1_000;
			const f = fixture();
			f.fetcher.mockResolvedValue(json({ user, expiresAt }));
			await f.auth.restoreSignIn(input());
			f.fetcher.mockRejectedValue(new Error("Offline"));
			vi.setSystemTime(expiresAt);
			(event === "visibilitychange" ? document : window).dispatchEvent(new Event(event));
			expect(getPlaygroundSignIn()).toBeNull();
			expect(f.auth.getSessionSnapshot?.()).toBeNull();
			expect(f.fetcher).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	},
);

it("keeps a replacement session alive past the previous session deadline", async () => {
	vi.useFakeTimers();
	vi.setSystemTime(Date.UTC(2026, 11, 6));
	try {
		const firstDeadline = Date.now() + 1_000;
		const replacementDeadline = Date.now() + 3_000;
		const f = fixture();
		f.fetcher.mockResolvedValue(json({ user, expiresAt: firstDeadline }));
		await f.auth.restoreSignIn(input());
		f.fetcher.mockResolvedValue(json({ user, expiresAt: replacementDeadline }));
		await f.auth.getSession();
		await vi.advanceTimersByTimeAsync(1_000);
		expect(getPlaygroundSignIn()).toBe("email");
		expect(f.auth.getSessionSnapshot?.()?.sessionExpiresAt).toBe(replacementDeadline);
		await vi.advanceTimersByTimeAsync(2_000);
		expect(getPlaygroundSignIn()).toBeNull();
		expect(f.fetcher.mock.calls.map(([url]) => url)).toEqual([
			"/api/v1/account/session",
			"/api/v1/account/session",
		]);
	} finally {
		vi.useRealTimers();
	}
});

it("rejects a pre-expiry identity read after a successor login instead of returning stale identity", async () => {
	vi.useFakeTimers();
	vi.setSystemTime(Date.UTC(2026, 11, 6));
	try {
		const expiresAt = Date.now() + 1_000;
		const f = fixture();
		f.fetcher.mockResolvedValue(json({ user, expiresAt }));
		await f.auth.restoreSignIn(input());
		let finish!: (response: Response) => void;
		f.fetcher.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		const oldRead = f.auth.getSession();
		const rejected = expect(oldRead).rejects.toThrow("account changed");
		await vi.advanceTimersByTimeAsync(1_000);
		const replacement = { ...user, id: "replacement", sessionExpiresAt: Date.now() + 5_000 };
		f.fetcher.mockResolvedValue(
			json({ user: replacement, expiresAt: replacement.sessionExpiresAt }),
		);
		await f.auth.restoreSignIn(input());
		finish(json({ user, expiresAt }));
		await rejected;
		expect(getPlaygroundSignIn()).toBe("email");
		expect(f.auth.getSessionSnapshot?.()).toEqual(replacement);
		await vi.advanceTimersByTimeAsync(5_000);
	} finally {
		vi.useRealTimers();
	}
});

it("does not let the identity timer clear a newer native-grant display owner", async () => {
	vi.useFakeTimers();
	vi.setSystemTime(Date.UTC(2026, 11, 6));
	try {
		const f = fixture();
		f.fetcher.mockResolvedValue(json({ user, expiresAt: Date.now() + 1_000 }));
		await f.auth.restoreSignIn(input());
		setPlaygroundSignIn("passkey");
		await vi.advanceTimersByTimeAsync(1_000);
		expect(getPlaygroundSignIn()).toBe("passkey");
		expect(f.fetcher).toHaveBeenCalledOnce();
	} finally {
		vi.useRealTimers();
	}
});

it("invalidates a wallet response still in flight when identity expires without revoking its grant", async () => {
	vi.useFakeTimers();
	vi.setSystemTime(Date.UTC(2026, 11, 6));
	try {
		const expiresAt = Date.now() + 1_000;
		const f = fixture();
		let finish!: (response: Response) => void;
		f.fetcher.mockImplementation(async (url) => {
			if (url.endsWith("/session")) return json({ user, expiresAt });
			return new Promise((resolve) => {
				finish = resolve;
			});
		});
		await f.auth.restoreSignIn(input());
		const loading = f.auth.loadWalletDisplay({ ...input(), refreshBalance: false });
		const rejected = expect(loading).rejects.toThrow();
		// Flush the session read, leaving only the wallet response unresolved.
		await vi.advanceTimersByTimeAsync(0);
		expect(finish).toBeTypeOf("function");
		await vi.advanceTimersByTimeAsync(1_000);
		finish(json({ status: "ready", wallet: binding }));
		await rejected;
		expect(getPlaygroundSignIn()).toBeNull();
		expect(f.auth.getWalletDisplay("localnet")).toBeNull();
		expect(f.fetcher.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
	} finally {
		vi.useRealTimers();
	}
});

it.each(["pending", "cancelled"])(
	"retains the known deadline while a reauthentication prompt is %s",
	async (state) => {
		vi.useFakeTimers();
		vi.setSystemTime(Date.UTC(2026, 11, 6));
		try {
			const f = fixture();
			const expiresAt = Date.now() + 1_000;
			f.fetcher.mockResolvedValue(json({ user, expiresAt }));
			await f.auth.restoreSignIn(input());
			let ownedSignal!: AbortSignal;
			vi.spyOn(widget, "signInEmailAccountPasskey").mockImplementation(
				({ signal }) =>
					new Promise((_resolve, reject) => {
						ownedSignal = signal;
						signal.addEventListener("abort", () => reject(signal.reason), { once: true });
					}),
			);
			const controller = new AbortController();
			const pending = f.auth.signInWithPasskey!({ signal: controller.signal });
			const rejected = expect(pending).rejects.toThrow();
			if (state === "cancelled") controller.abort();
			await vi.advanceTimersByTimeAsync(1_000);
			await rejected;
			expect(ownedSignal.aborted).toBe(true);
			expect(getPlaygroundSignIn()).toBeNull();
			expect(f.auth.getSessionSnapshot?.()).toBeNull();
			expect(f.fetcher.mock.calls.map(([url]) => url)).toEqual(["/api/v1/account/session"]);
		} finally {
			vi.useRealTimers();
		}
	},
);

it("transfers wallet display metadata to a same-account successor without an old timer clearing it", async () => {
	vi.useFakeTimers();
	vi.setSystemTime(Date.UTC(2026, 11, 6));
	try {
		let expiresAt = Date.now() + 1_000;
		const f = fixture();
		f.fetcher.mockImplementation(async (url) =>
			url.endsWith("/session")
				? json({ user, expiresAt })
				: json({ status: "ready", wallet: binding }),
		);
		await f.auth.restoreSignIn(input());
		await f.auth.loadWalletDisplay({ ...input(), refreshBalance: false });
		expect(f.auth.getWalletDisplay("localnet")?.identity.sessionExpiresAt).toBe(expiresAt);
		expiresAt = Date.now() + 3_000;
		await f.auth.getSession();
		await vi.advanceTimersByTimeAsync(1_000);
		expect(getPlaygroundSignIn()).toBe("email");
		expect(f.auth.getWalletDisplay("localnet")?.identity.sessionExpiresAt).toBe(expiresAt);
		await vi.advanceTimersByTimeAsync(2_000);
		expect(getPlaygroundSignIn()).toBeNull();
		expect(f.auth.getWalletDisplay("localnet")).toBeNull();
		expect(f.fetcher.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
	} finally {
		vi.useRealTimers();
	}
});
