import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PortalPasskey, PortalPasskeyService } from "./AccountPortal";

const service = vi.hoisted(() => ({ getWallet: vi.fn(), connect: vi.fn() }));
vi.mock("./portal-wallet-service", () => ({ portalAccountWalletService: service }));
import { AccountWallet } from "./AccountWallet";
import {
	accountWalletCacheGeneration,
	cacheAccountWalletSnapshot,
	clearAccountWalletSnapshots,
	getAccountWalletSnapshot,
} from "./account-wallet-cache";

const user = { id: "account-1", email: "person@example.test", name: "Person" };
const binding = {
	accountId: user.id,
	passkeyId: "wallet-owner",
	credentialId: "wallet-credential",
	address: "native-program-wallet-address",
	network: "localnet",
};

function passkeyService(keys: readonly PortalPasskey[] = []) {
	return {
		list: vi.fn<PortalPasskeyService["list"]>().mockResolvedValue(keys),
		signIn: vi.fn<PortalPasskeyService["signIn"]>(),
		create: vi.fn<PortalPasskeyService["create"]>(),
		remove: vi.fn<PortalPasskeyService["remove"]>(),
		verify: vi.fn<NonNullable<PortalPasskeyService["verify"]>>(),
	} satisfies PortalPasskeyService;
}
beforeEach(() => {
	vi.resetAllMocks();
	clearAccountWalletSnapshots();
	service.getWallet.mockResolvedValue(null);
	service.connect.mockResolvedValue(binding);
});
afterEach(cleanup);

it("displays and copies an existing binding without creating or opening a wallet", async () => {
	service.getWallet.mockResolvedValue(binding);
	const writeText = vi.fn().mockResolvedValue(undefined);
	Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
	render(<AccountWallet user={user} />);
	await screen.findByText(binding.address);
	expect(screen.getByRole("table", { name: "Wallet passkey address" })).toBeVisible();
	expect(screen.getByRole("columnheader", { name: "Passkey" })).toBeVisible();
	expect(screen.getByRole("columnheader", { name: "Wallet address" })).toBeVisible();
	expect(screen.getByRole("rowheader", { name: "Wallet passkey" })).toBeVisible();
	expect(screen.queryByText("Solana Localnet")).toBeNull();
	expect(screen.queryByText("Your wallet passkey approves each transfer.")).toBeNull();
	expect(service.getWallet).toHaveBeenCalledExactlyOnceWith({
		expectedIdentity: user,
		signal: expect.any(AbortSignal),
	});
	expect(service.connect).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "Copy wallet address" }));
	await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith(binding.address));
	expect(screen.queryByRole("button", { name: "Verify wallet passkey" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Finish wallet setup" })).toBeNull();
	expect(service.connect).not.toHaveBeenCalled();
});

it("associates the address only with the exact retained wallet passkey ID", async () => {
	service.getWallet.mockResolvedValue(binding);
	const passkeys = passkeyService([
		{
			id: binding.credentialId,
			name: "Current sign-in key",
			createdAt: 1,
			isMain: true,
			isCurrent: true,
		},
		{ id: binding.passkeyId, name: "Wallet on this device", createdAt: 2 },
	]);
	render(<AccountWallet user={user} passkeys={passkeys} />);
	const owner = await screen.findByRole("rowheader", { name: "Wallet on this device" });
	expect(within(owner.closest("tr")!).getByText(binding.address)).toBeVisible();
	expect(screen.queryByText("Current sign-in key")).toBeNull();
	expect(passkeys.list).toHaveBeenCalledExactlyOnceWith({
		expectedIdentity: user,
		signal: expect.any(AbortSignal),
	});
	fireEvent.click(screen.getByRole("button", { name: "Copy wallet address" }));
	expect(passkeys.verify).not.toHaveBeenCalled();
	expect(service.connect).not.toHaveBeenCalled();
});

it.each(["failed", "unmatched"])("retains the address when passkey labels are %s", async (mode) => {
	service.getWallet.mockResolvedValue(binding);
	const passkeys = passkeyService([
		{ id: "secondary", name: "Other key", createdAt: 1, isMain: true },
	]);
	if (mode === "failed") passkeys.list.mockRejectedValue(new Error("Passkey list unavailable"));
	render(<AccountWallet user={user} passkeys={passkeys} />);
	await screen.findByText(binding.address);
	expect(screen.getByRole("rowheader", { name: "Wallet passkey" })).toBeVisible();
	expect(screen.getByRole("button", { name: "Copy wallet address" })).toBeEnabled();
	expect(screen.queryByText("Other key")).toBeNull();
	expect(screen.queryByRole("button", { name: "Finish wallet setup" })).toBeNull();
	expect(service.connect).not.toHaveBeenCalled();
});

it.each(["unmount", "account change"])(
	"aborts the passkey lookup on %s and discards its late label",
	async (change) => {
		service.getWallet.mockResolvedValue(binding);
		let finish!: (keys: readonly PortalPasskey[]) => void;
		const passkeys = passkeyService();
		passkeys.list.mockReturnValueOnce(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		const view = render(<AccountWallet user={user} passkeys={passkeys} />);
		await screen.findByText(binding.address);
		await waitFor(() => expect(passkeys.list).toHaveBeenCalledTimes(1));
		const signal = passkeys.list.mock.calls[0]![0]!.signal!;
		if (change === "unmount") view.unmount();
		else {
			service.getWallet.mockResolvedValue(null);
			view.rerender(<AccountWallet user={{ ...user, id: "other-account" }} passkeys={passkeys} />);
			await screen.findByRole("button", { name: "Finish wallet setup" });
		}
		expect(signal.aborted).toBe(true);
		await act(async () =>
			finish([{ id: binding.passkeyId, name: "Old account key", createdAt: 1 }]),
		);
		expect(screen.queryByText("Old account key")).toBeNull();
		expect(screen.queryByText(binding.address)).toBeNull();
	},
);

it("requires explicit setup and waits for the API binding before displaying a wallet", async () => {
	let finish!: (value: object) => void;
	service.connect.mockReturnValue(
		new Promise((resolve) => {
			finish = resolve;
		}),
	);
	render(<AccountWallet user={user} />);
	fireEvent.click(await screen.findByRole("button", { name: "Finish wallet setup" }));
	expect(screen.getByRole("button", { name: "Finishing wallet setup…" })).toBeDisabled();
	expect(screen.queryByText(binding.address)).toBeNull();
	expect(service.connect).toHaveBeenCalledOnce();
	expect(service.connect).toHaveBeenCalledWith({
		expectedIdentity: user,
		signal: expect.any(AbortSignal),
	});
	await act(async () => finish(binding));
	expect(screen.getByText(binding.address)).toBeVisible();
	expect(screen.queryByRole("button", { name: "Finish wallet setup" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Verify wallet passkey" })).toBeNull();
});

it("keeps failed setup retryable without inventing a ready wallet", async () => {
	service.connect.mockRejectedValueOnce(new Error("Setup cancelled"));
	render(<AccountWallet user={user} />);
	fireEvent.click(await screen.findByRole("button", { name: "Finish wallet setup" }));
	expect(await screen.findByRole("alert")).toHaveTextContent("Setup cancelled");
	expect(screen.queryByText(binding.address)).toBeNull();
	expect(screen.queryByRole("button", { name: "Verify wallet passkey" })).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Finish wallet setup" }));
	await screen.findByText(binding.address);
	expect(service.connect).toHaveBeenCalledTimes(2);
});

it("shows a failed binding read and checks again without starting setup", async () => {
	let finish!: (value: object) => void;
	service.getWallet.mockRejectedValueOnce(new Error("Wallet API unavailable")).mockReturnValueOnce(
		new Promise((resolve) => {
			finish = resolve;
		}),
	);
	render(<AccountWallet user={user} />);
	expect(await screen.findByRole("alert")).toHaveTextContent("Wallet API unavailable");
	expect(screen.queryByText(binding.address)).toBeNull();
	expect(screen.queryByRole("button", { name: "Finish wallet setup" })).toBeNull();
	expect(screen.queryByText(/Your wallet is created/)).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Try again" }));
	expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Finish wallet setup" })).toBeNull();
	await act(async () => finish(binding));
	await screen.findByText(binding.address);
	expect(service.getWallet).toHaveBeenCalledTimes(2);
	expect(service.connect).not.toHaveBeenCalled();
	expect(screen.queryByRole("alert")).toBeNull();
});

it.each(["unbound", "read error"])(
	"does not request passkey labels for a wallet %s",
	async (state) => {
		const passkeys = passkeyService();
		if (state === "read error") service.getWallet.mockRejectedValue(new Error("Offline"));
		render(<AccountWallet user={user} passkeys={passkeys} />);
		if (state === "unbound") await screen.findByRole("button", { name: "Finish wallet setup" });
		else await screen.findByRole("alert");
		expect(passkeys.list).not.toHaveBeenCalled();
	},
);

it.each(["read", "setup"])(
	"aborts a pending %s on unmount and ignores a late result",
	async (operation) => {
		let finish!: (value: object) => void;
		const pending = new Promise((resolve) => {
			finish = resolve;
		});
		if (operation === "read") service.getWallet.mockReturnValue(pending);
		else service.connect.mockReturnValue(pending);
		const view = render(<AccountWallet user={user} />);
		if (operation === "setup")
			fireEvent.click(await screen.findByRole("button", { name: "Finish wallet setup" }));
		const target = operation === "read" ? service.getWallet : service.connect;
		await waitFor(() => expect(target).toHaveBeenCalledOnce());
		const signal = target.mock.calls[0]![0].signal;
		view.unmount();
		expect(signal.aborted).toBe(true);
		await act(async () => finish(binding));
		expect(screen.queryByText(binding.address)).toBeNull();
	},
);

it("shows the cached wallet immediately on return and retains it when background refresh fails", async () => {
	service.getWallet.mockResolvedValueOnce(binding);
	const first = render(<AccountWallet user={user} />);
	await screen.findByText(binding.address);
	first.unmount();
	let fail!: (cause: Error) => void;
	service.getWallet.mockReturnValueOnce(
		new Promise((_, reject) => {
			fail = reject;
		}),
	);
	render(<AccountWallet user={{ ...user, name: "Renamed" }} />);
	expect(screen.getByText(binding.address)).toBeVisible();
	expect(service.getWallet).toHaveBeenCalledTimes(2);
	await act(async () => fail(new Error("Offline")));
	expect(screen.getByText(binding.address)).toBeVisible();
	expect(screen.getByRole("alert")).toHaveTextContent("Offline");
	expect(service.connect).not.toHaveBeenCalled();
});

it("retains a confirmed unbound result and replaces it after explicit setup", async () => {
	const first = render(<AccountWallet user={user} />);
	await screen.findByRole("button", { name: "Finish wallet setup" });
	first.unmount();
	service.getWallet.mockReturnValueOnce(new Promise(() => {}));
	const second = render(<AccountWallet user={user} />);
	expect(screen.getByRole("button", { name: "Finish wallet setup" })).toBeVisible();
	fireEvent.click(screen.getByRole("button", { name: "Finish wallet setup" }));
	await screen.findByText(binding.address);
	second.unmount();
	render(<AccountWallet user={user} />);
	expect(screen.getByText(binding.address)).toBeVisible();
});

it("does not let a background read overwrite a newer successful setup", async () => {
	const first = render(<AccountWallet user={user} />);
	await screen.findByRole("button", { name: "Finish wallet setup" });
	first.unmount();
	let finish!: (value: null) => void;
	service.getWallet.mockReturnValueOnce(
		new Promise((resolve) => {
			finish = resolve;
		}),
	);
	render(<AccountWallet user={user} />);
	fireEvent.click(screen.getByRole("button", { name: "Finish wallet setup" }));
	await screen.findByText(binding.address);
	await act(async () => finish(null));
	expect(screen.getByText(binding.address)).toBeVisible();
	expect(getAccountWalletSnapshot(user)?.wallet?.address).toBe(binding.address);
});

it("isolates cached display by account and email and retains ready bindings across refreshes", async () => {
	const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
	service.getWallet.mockResolvedValueOnce(binding);
	const view = render(<AccountWallet user={user} />);
	await screen.findByText(binding.address);
	expect(getAccountWalletSnapshot(user)?.wallet?.address).toBe(binding.address);
	expect(getAccountWalletSnapshot({ ...user, id: "other" })).toBeUndefined();
	expect(getAccountWalletSnapshot({ ...user, email: null })).toBeUndefined();
	service.getWallet.mockReturnValue(new Promise(() => {}));
	view.rerender(<AccountWallet user={{ ...user, id: "other" }} />);
	expect(screen.queryByText(binding.address)).toBeNull();
	clock.mockReturnValue(301_000);
	expect(getAccountWalletSnapshot(user)?.wallet?.address).toBe(binding.address);
	clock.mockRestore();
});

it("clears cached display and rejects writes from reads started before sign-out", async () => {
	const generation = accountWalletCacheGeneration();
	service.getWallet.mockResolvedValueOnce(binding);
	const view = render(<AccountWallet user={user} />);
	await screen.findByText(binding.address);
	view.unmount();
	clearAccountWalletSnapshots();
	expect(getAccountWalletSnapshot(user)).toBeUndefined();
	cacheAccountWalletSnapshot(user, null, generation);
	expect(getAccountWalletSnapshot(user)).toBeUndefined();
	service.getWallet.mockReturnValue(new Promise(() => {}));
	render(<AccountWallet user={user} />);
	expect(screen.queryByText(binding.address)).toBeNull();
});
