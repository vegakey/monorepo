import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { VegakeyDevnetWallet, VegakeyProgramWallet } from "@vegakey/widget";

const mock = vi.hoisted(() => ({ receive: vi.fn() }));
vi.mock("@vegakey/widget", async (original) => {
	const widget = await original<typeof import("@vegakey/widget")>();
	return {
		...widget,
		preloadAccountReceive: (address: string) => {
			mock.receive(address);
			widget.preloadAccountReceive(address);
		},
	};
});
import {
	getAccountWalletDisplaySnapshot,
	preloadAccountWalletDisplay,
	seedAccountWalletDisplay,
	subscribeAccountWalletDisplay,
} from "@vegakey/widget";
import { connectWalletDisplayWindow, createAccountWalletDisplay } from "./account-wallet-display";
import { setPlaygroundSignIn } from "./playground-sign-in";

const identity = { id: "account", email: null, name: "Your account" };
const binding: VegakeyProgramWallet = {
	accountId: identity.id,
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
function fixture() {
	const asWallet = vi.fn(
		(bound: VegakeyProgramWallet): VegakeyDevnetWallet => ({
			address: bound.address,
			network: bound.network,
			getBalance: vi.fn(async () => 2_000_000_000n),
			requestAirdrop: vi.fn(),
			sendSol: vi.fn(),
		}),
	);
	return { asWallet, store: createAccountWalletDisplay(asWallet) };
}
beforeEach(() => {
	setPlaygroundSignIn(null);
	mock.receive.mockClear();
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it("prepares the receive address and balance before a surface opens and reuses that adapter", async () => {
	const { store, asWallet } = fixture();
	const display = store.remember(binding, identity);
	expect(mock.receive).toHaveBeenCalledExactlyOnceWith(binding.address);
	store.refresh();
	await vi.waitFor(() =>
		expect(getAccountWalletDisplaySnapshot(display.wallet).balance).toBe(2_000_000_000n),
	);
	expect(store.remember({ ...binding, origins: [...binding.origins] }, { ...identity })).toBe(
		display,
	);
	expect(asWallet).toHaveBeenCalledOnce();
	expect(display.wallet.getBalance).toHaveBeenCalledOnce();
	store.refresh();
	await Promise.resolve();
	expect(display.wallet.getBalance).toHaveBeenCalledOnce();
	expect(display.wallet.sendSol).not.toHaveBeenCalled();
	expect(display.wallet.requestAirdrop).not.toHaveBeenCalled();
});

it.each([
	["account", { ...binding, accountId: "another-account" }, { ...identity, id: "another-account" }],
	["credential", { ...binding, credentialId: "replacement" }, identity],
	["passkey", { ...binding, passkeyId: "replacement" }, identity],
	["address", { ...binding, address: "replacement" }, identity],
	["network", { ...binding, network: "devnet" }, identity],
	["relying party", { ...binding, rpId: "replacement" }, identity],
	["identity", binding, { ...identity, id: "another-account" }],
	["program", { ...binding, programAddress: "replacement" }, identity],
	["state", { ...binding, walletAddress: "replacement" }, identity],
	["genesis", { ...binding, genesisHash: "replacement" }, identity],
	["origin policy", { ...binding, origins: ["https://account.vegakey.localhost"] }, identity],
] as const)(
	"isolates a replacement %s without inheriting the previous balance",
	async (_field, replacement, user) => {
		const { store, asWallet } = fixture();
		const previous = store.remember(binding, identity);
		await preloadAccountWalletDisplay(previous.wallet);
		const current = store.remember(replacement, user);
		expect(current.wallet).not.toBe(previous.wallet);
		expect(getAccountWalletDisplaySnapshot(current.wallet).balance).toBeNull();
		expect(getAccountWalletDisplaySnapshot(previous.wallet).balance).toBeNull();
		expect(asWallet).toHaveBeenCalledTimes(2);
	},
);

it("retains its last balance after a background read fails", async () => {
	const { store } = fixture();
	const display = store.remember(binding, identity);
	await preloadAccountWalletDisplay(display.wallet);
	vi.spyOn(Date, "now").mockReturnValue(Date.now() + 15_001);
	vi.mocked(display.wallet.getBalance).mockRejectedValue(new Error("Service unavailable"));
	store.refresh();
	await vi.waitFor(() =>
		expect(getAccountWalletDisplaySnapshot(display.wallet)).toMatchObject({
			balance: 2_000_000_000n,
			error: "Service unavailable",
			refreshing: false,
		}),
	);
	expect(store.get()).toBe(display);
});

it.each(["clear", "replacement"])(
	"retires ownership before synchronous wallet listeners observe %s",
	(action) => {
		const { store } = fixture();
		const previous = store.remember(binding, identity);
		seedAccountWalletDisplay(previous.wallet, 2_000_000_000n);
		const listener = vi.fn(() => {
			expect(store.get()).toBeNull();
			expect(store.handoff()).toBeNull();
		});
		const unsubscribe = subscribeAccountWalletDisplay(previous.wallet, listener);
		if (action === "clear") store.clear();
		else store.remember({ ...binding, credentialId: "replacement" }, identity);
		expect(listener).toHaveBeenCalledOnce();
		unsubscribe();
	},
);

it.each([null, "email", "passkey"] as const)(
	"invalidates on a sign-in revision even when the method becomes %s",
	(method) => {
		setPlaygroundSignIn(method);
		const { store } = fixture();
		store.remember(binding, identity);
		setPlaygroundSignIn(method);
		expect(store.get()).toBeNull();
		expect(store.handoff()).toBeNull();
	},
);

it("keeps metadata in memory and does not restore it into a new store", async () => {
	const persist = vi.spyOn(Storage.prototype, "setItem");
	const { store } = fixture();
	await preloadAccountWalletDisplay(store.remember(binding, identity).wallet);
	expect(fixture().store.get()).toBeNull();
	expect(persist).not.toHaveBeenCalled();
});

it("copies only metadata and the last balance from a same-origin opener into its own adapter", async () => {
	const opener = fixture();
	const parentDisplay = opener.store.remember(binding, identity);
	await preloadAccountWalletDisplay(parentDisplay.wallet);
	const handoff = opener.store.handoff()!;
	expect(Object.keys(handoff).toSorted()).toEqual(["balance", "binding", "identity", "observedAt"]);
	expect(handoff).not.toHaveProperty("wallet");
	const popup = fixture();
	vi.stubGlobal("window", {
		location: { origin: "https://playground.vegakey.localhost" },
		opener: {
			location: { origin: "https://playground.vegakey.localhost" },
			vegakeyWalletDisplay: opener.store.handoff,
		},
	});
	connectWalletDisplayWindow(popup.store);
	const inherited = popup.store.get()!;
	expect(inherited.binding).toEqual(binding);
	expect(inherited.identity).toEqual(identity);
	expect(inherited.wallet).not.toBe(parentDisplay.wallet);
	expect(inherited.wallet.sendSol).not.toBe(parentDisplay.wallet.sendSol);
	expect(inherited.wallet.getBalance).not.toHaveBeenCalled();
	expect(getAccountWalletDisplaySnapshot(inherited.wallet).balance).toBe(2_000_000_000n);
	popup.store.clear();
	expect(opener.store.get()).toBe(parentDisplay);
});

it.each(["cross-origin", "inaccessible"])("ignores a %s opener", (kind) => {
	const handoff = vi.fn();
	const opener =
		kind === "cross-origin"
			? { location: { origin: "https://another.example" }, vegakeyWalletDisplay: handoff }
			: {
					get location() {
						throw new DOMException("Blocked", "SecurityError");
					},
					vegakeyWalletDisplay: handoff,
				};
	vi.stubGlobal("window", { location: { origin: "https://playground.vegakey.localhost" }, opener });
	const { store, asWallet } = fixture();
	connectWalletDisplayWindow(store);
	expect(store.get()).toBeNull();
	expect(asWallet).not.toHaveBeenCalled();
	expect(handoff).not.toHaveBeenCalled();
});

it("publishes authoritative display changes to subscribers and releases subscriptions", () => {
	const { store } = fixture();
	const listener = vi.fn();
	const unsubscribe = store.subscribe(listener);
	store.remember(binding, identity);
	expect(listener).toHaveBeenCalledOnce();
	store.remember({ ...binding }, { ...identity });
	expect(listener).toHaveBeenCalledOnce();
	store.clear();
	expect(listener).toHaveBeenCalledTimes(2);
	unsubscribe();
	store.remember(binding, identity);
	expect(listener).toHaveBeenCalledTimes(2);
});

it("cannot expose a late background balance after the display is signed out", async () => {
	const { store } = fixture();
	const display = store.remember(binding, identity);
	let finish!: (balance: bigint) => void;
	vi.mocked(display.wallet.getBalance).mockReturnValue(
		new Promise((resolve) => {
			finish = resolve;
		}),
	);
	store.refresh();
	setPlaygroundSignIn(null);
	expect(store.get()).toBeNull();
	finish(9_000_000_000n);
	await vi.waitFor(() =>
		expect(getAccountWalletDisplaySnapshot(display.wallet).refreshing).toBe(false),
	);
	expect(store.get()).toBeNull();
	expect(store.handoff()).toBeNull();
	expect(getAccountWalletDisplaySnapshot(display.wallet).balance).toBeNull();
});

it("adopts newer popup balance feedback on the existing matching adapter", () => {
	const { store, asWallet } = fixture();
	const display = store.remember(binding, identity);
	seedAccountWalletDisplay(display.wallet, 1_000_000_000n, 1000);
	store.accept({ identity, binding, balance: 2_500_000_000n, observedAt: 2000 });
	expect(store.get()).toBe(display);
	expect(asWallet).toHaveBeenCalledOnce();
	expect(display.wallet.getBalance).not.toHaveBeenCalled();
	expect(display.wallet.sendSol).not.toHaveBeenCalled();
	expect(getAccountWalletDisplaySnapshot(display.wallet)).toMatchObject({
		balance: 2_500_000_000n,
		observedAt: 2000,
	});
});

it.each([
	["older", { identity, binding, balance: 9_000_000_000n, observedAt: 1999 }],
	["same timestamp", { identity, binding, balance: 9_000_000_000n, observedAt: 2000 }],
	["without timestamp", { identity, binding, balance: 9_000_000_000n }],
	["unknown balance", { identity, binding, balance: null, observedAt: 3000 }],
	[
		"another identity",
		{
			identity: { ...identity, id: "another-account" },
			binding,
			balance: 9_000_000_000n,
			observedAt: 3000,
		},
	],
	[
		"another account binding",
		{
			identity,
			binding: { ...binding, accountId: "another-account" },
			balance: 9_000_000_000n,
			observedAt: 3000,
		},
	],
	[
		"another credential",
		{
			identity,
			binding: { ...binding, credentialId: "replacement" },
			balance: 9_000_000_000n,
			observedAt: 3000,
		},
	],
	[
		"another network",
		{
			identity,
			binding: { ...binding, network: "devnet" },
			balance: 9_000_000_000n,
			observedAt: 3000,
		},
	],
] as const)(
	"ignores %s popup feedback without replacing the current adapter",
	(_kind, feedback) => {
		const { store, asWallet } = fixture();
		const display = store.remember(binding, identity);
		seedAccountWalletDisplay(display.wallet, 2_500_000_000n, 2000);
		store.accept(feedback);
		expect(store.get()).toBe(display);
		expect(asWallet).toHaveBeenCalledOnce();
		expect(getAccountWalletDisplaySnapshot(display.wallet)).toMatchObject({
			balance: 2_500_000_000n,
			observedAt: 2000,
		});
	},
);

it("cannot restore a cleared account display through popup feedback", () => {
	const { store, asWallet } = fixture();
	store.remember(binding, identity);
	store.clear();
	store.accept({ identity, binding, balance: 2_500_000_000n, observedAt: 2000 });
	expect(store.get()).toBeNull();
	expect(asWallet).toHaveBeenCalledOnce();
});

it("updates a matching opener after popup refresh so a later popup inherits the newest balance", () => {
	const opener = fixture();
	const parentDisplay = opener.store.remember(binding, identity);
	seedAccountWalletDisplay(parentDisplay.wallet, 1_000_000_000n, 1000);
	const fakeWindow = {
		location: { origin: "https://playground.vegakey.localhost" },
		opener: {
			location: { origin: "https://playground.vegakey.localhost" },
			vegakeyWalletDisplay: opener.store.handoff,
			vegakeyWalletDisplayUpdate: opener.store.accept,
		},
	};
	vi.stubGlobal("window", fakeWindow);
	const popup = fixture();
	connectWalletDisplayWindow(popup.store);
	const popupDisplay = popup.store.get()!;
	expect(getAccountWalletDisplaySnapshot(popupDisplay.wallet).balance).toBe(1_000_000_000n);
	seedAccountWalletDisplay(popupDisplay.wallet, 2_500_000_000n, 2000);
	expect(opener.store.get()).toBe(parentDisplay);
	expect(getAccountWalletDisplaySnapshot(parentDisplay.wallet)).toMatchObject({
		balance: 2_500_000_000n,
		observedAt: 2000,
	});
	popup.store.clear();
	const reopened = fixture();
	connectWalletDisplayWindow(reopened.store);
	const reopenedDisplay = reopened.store.get()!;
	expect(getAccountWalletDisplaySnapshot(reopenedDisplay.wallet)).toMatchObject({
		balance: 2_500_000_000n,
		observedAt: 2000,
	});
	expect(reopenedDisplay.wallet).not.toBe(parentDisplay.wallet);
	expect(reopenedDisplay.wallet).not.toBe(popupDisplay.wallet);
	expect(parentDisplay.wallet.getBalance).not.toHaveBeenCalled();
	expect(reopenedDisplay.wallet.getBalance).not.toHaveBeenCalled();
	reopened.store.clear();
});

it("does not apply an open popup's feedback after the opener changes accounts", () => {
	const opener = fixture();
	opener.store.remember(binding, identity);
	vi.stubGlobal("window", {
		location: { origin: "https://playground.vegakey.localhost" },
		opener: {
			location: { origin: "https://playground.vegakey.localhost" },
			vegakeyWalletDisplay: opener.store.handoff,
			vegakeyWalletDisplayUpdate: opener.store.accept,
		},
	});
	const popup = fixture();
	connectWalletDisplayWindow(popup.store);
	const another = opener.store.remember(
		{ ...binding, accountId: "another-account" },
		{ ...identity, id: "another-account" },
	);
	seedAccountWalletDisplay(another.wallet, 7_000_000_000n, 3000);
	seedAccountWalletDisplay(popup.store.get()!.wallet, 9_000_000_000n, 4000);
	expect(opener.store.get()).toBe(another);
	expect(getAccountWalletDisplaySnapshot(another.wallet)).toMatchObject({
		balance: 7_000_000_000n,
		observedAt: 3000,
	});
	popup.store.clear();
});
