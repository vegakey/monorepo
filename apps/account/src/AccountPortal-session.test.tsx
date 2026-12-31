import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AccountPortal } from "./AccountPortal";
import type { AccountService } from "./account-service";
import * as grantsCache from "./program-grants-cache";
import * as agentsCache from "./agent-list-cache";
import * as walletCache from "./account-wallet-cache";

// Identity expiry must work without any wallet service or chain read.
vi.mock("./AccountWallet", () => ({ AccountWallet: () => null }));

const identity = { id: "account", email: "person@example.test", name: "Person" };
function service(user = { ...identity, sessionExpiresAt: Date.now() + 1_000 }) {
	return {
		start: vi.fn<AccountService["start"]>(),
		verify: vi.fn<AccountService["verify"]>(),
		password: vi.fn<AccountService["password"]>(),
		getSession: vi.fn<AccountService["getSession"]>().mockResolvedValue(user),
		signOut: vi.fn<AccountService["signOut"]>(),
		updateProfile: vi.fn<AccountService["updateProfile"]>(),
		changePassword: vi.fn<AccountService["changePassword"]>(),
	} satisfies AccountService;
}
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((accept) => {
		resolve = accept;
	});
	return { promise, resolve };
}
async function mount(account: AccountService) {
	let view!: ReturnType<typeof render>;
	await act(async () => {
		view = render(<AccountPortal service={account} />);
	});
	return view;
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
	vi.setSystemTime(Date.UTC(2026, 11, 6));
	window.history.replaceState({}, "", "/");
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

it("returns an idle portal to sign-in exactly at the identity deadline and clears display caches", async () => {
	const account = service();
	const grants = vi.spyOn(grantsCache, "clearProgramGrantsSnapshots");
	const agents = vi.spyOn(agentsCache, "clearAgentListSnapshots");
	const wallets = vi.spyOn(walletCache, "clearAccountWalletSnapshots");
	await mount(account);
	expect(screen.getByRole("button", { name: "Sign out" })).toBeVisible();
	await act(async () => {
		await vi.advanceTimersByTimeAsync(999);
	});
	expect(screen.getByRole("button", { name: "Sign out" })).toBeVisible();
	await act(async () => {
		await vi.advanceTimersByTimeAsync(1);
	});
	expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
	expect(screen.queryByText(identity.email)).not.toBeInTheDocument();
	expect(grants).toHaveBeenCalledOnce();
	expect(agents).toHaveBeenCalledOnce();
	expect(wallets).toHaveBeenCalledOnce();
	expect(account.signOut).not.toHaveBeenCalled();
	expect(account.getSession).toHaveBeenCalledOnce();
});

it.each(["focus", "pageshow", "visibilitychange"])(
	"withdraws known identity on %s after suspended timers even while offline",
	async (event) => {
		const account = service();
		await mount(account);
		account.getSession.mockRejectedValue(new Error("Offline"));
		vi.setSystemTime(Date.now() + 1_000);
		await act(async () => {
			(event === "visibilitychange" ? document : window).dispatchEvent(new Event(event));
		});
		expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
		expect(screen.queryByRole("button", { name: "Sign out" })).not.toBeInTheDocument();
		expect(account.signOut).not.toHaveBeenCalled();
	},
);

it("revalidates on wake and keeps a replacement deadline past the original timer", async () => {
	const account = service();
	await mount(account);
	account.getSession.mockResolvedValue({ ...identity, sessionExpiresAt: Date.now() + 3_000 });
	await act(async () => {
		window.dispatchEvent(new Event("focus"));
	});
	await act(async () => {
		await vi.advanceTimersByTimeAsync(1_000);
	});
	expect(screen.getByRole("button", { name: "Sign out" })).toBeVisible();
	await act(async () => {
		await vi.advanceTimersByTimeAsync(2_000);
	});
	expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
	expect(account.signOut).not.toHaveBeenCalled();
});

it("rejects a pre-expiry read after expiry instead of restoring its old identity", async () => {
	const account = service();
	await mount(account);
	const oldRead = deferred<Awaited<ReturnType<AccountService["getSession"]>>>();
	account.getSession.mockReturnValueOnce(oldRead.promise);
	await act(async () => {
		window.dispatchEvent(new Event("focus"));
	});
	await act(async () => {
		await vi.advanceTimersByTimeAsync(1_000);
	});
	expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
	await act(async () => {
		oldRead.resolve({ ...identity, sessionExpiresAt: Date.now() + 5_000 });
	});
	expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
	expect(account.signOut).not.toHaveBeenCalled();
});

it("ignores an older focus read after a newer response changes owner", async () => {
	const account = service();
	await mount(account);
	const oldRead = deferred<Awaited<ReturnType<AccountService["getSession"]>>>();
	account.getSession.mockReturnValueOnce(oldRead.promise);
	await act(async () => {
		window.dispatchEvent(new Event("focus"));
	});
	const replacement = {
		id: "replacement",
		email: "next@example.test",
		name: "Next",
		sessionExpiresAt: Date.now() + 3_000,
	};
	account.getSession.mockResolvedValue(replacement);
	await act(async () => {
		window.dispatchEvent(new Event("pageshow"));
	});
	await act(async () => {
		oldRead.resolve({ ...identity, sessionExpiresAt: Date.now() + 1_000 });
	});
	await act(async () => {
		await vi.advanceTimersByTimeAsync(1_000);
	});
	expect(screen.getByRole("region", { name: "Profile" })).toHaveTextContent(replacement.email);
	expect(screen.queryByText(identity.email)).not.toBeInTheDocument();
	expect(account.signOut).not.toHaveBeenCalled();
});

it("hands a password replacement session to the portal before the previous deadline", async () => {
	const account = service();
	account.changePassword.mockResolvedValue({ ...identity, sessionExpiresAt: Date.now() + 3_000 });
	await mount(account);
	fireEvent.click(screen.getByRole("button", { name: "Change password" }));
	fireEvent.change(screen.getByLabelText("Current password"), {
		target: { value: "old-password" },
	});
	fireEvent.change(screen.getByLabelText("New password"), { target: { value: "new-password" } });
	fireEvent.change(screen.getByLabelText("Confirm new password"), {
		target: { value: "new-password" },
	});
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: "Save password" }));
	});
	expect(account.changePassword).toHaveBeenCalledOnce();
	await act(async () => {
		await vi.advanceTimersByTimeAsync(1_000);
	});
	expect(screen.getByRole("button", { name: "Sign out" })).toBeVisible();
	await act(async () => {
		await vi.advanceTimersByTimeAsync(2_000);
	});
	expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
	expect(account.signOut).not.toHaveBeenCalled();
});
