import { renderHook, act, waitFor, cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
	restoreSession: vi.fn(),
	revokeSession: vi.fn(),
	restoreSignIn: vi.fn(async (_input: { expectedNetwork: string; signal: AbortSignal }) => false),
	method: null as null | "email" | "passkey",
	set: vi.fn(),
	external: undefined as (() => void) | undefined,
}));
vi.mock("./localnet-config", () => ({ playgroundNetwork: "localnet" }));
vi.mock("./localnet-wallet", () => ({ getPlaygroundLocalnetWallet: async () => mock }));
vi.mock("./account-email-auth", () => ({ playgroundEmailAuth: mock }));
vi.mock("./playground-wallet", () => ({ getPlaygroundWallet: async () => mock }));
vi.mock("@vegakey/widget", () => ({
	preloadAccountReceive: vi.fn(),
	preloadAccountWalletDisplay: vi.fn(async () => {}),
}));
vi.mock("./playground-sign-in", () => ({
	getPlaygroundSignIn: () => mock.method,
	subscribeExternalPlaygroundSignIn: (listener: () => void) => {
		mock.external = listener;
		return () => {
			mock.external = undefined;
		};
	},
	setPlaygroundSignIn: (value: typeof mock.method) => {
		mock.method = value;
		mock.set(value);
	},
}));
import {
	markLocalnetApproval,
	revokeLocalnetSession,
	useLocalnetSession,
} from "./localnet-session";

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
	mock.method = null;
});

it("keeps the initial check pending through cookie and Localnet grant restoration", async () => {
	let finishCookie!: (value: boolean) => void;
	let finishGrant!: (value: boolean) => void;
	mock.restoreSignIn.mockImplementationOnce(
		() =>
			new Promise<boolean>((resolve) => {
				finishCookie = resolve;
			}),
	);
	mock.restoreSession.mockImplementationOnce(
		() =>
			new Promise<boolean>((resolve) => {
				finishGrant = resolve;
			}),
	);
	const { result } = renderHook(() => useLocalnetSession());
	expect(result.current).toBe(true);
	await act(async () => finishCookie(false));
	await waitFor(() => expect(finishGrant).toBeTypeOf("function"));
	expect(result.current).toBe(true);
	await act(async () => finishGrant(true));
	expect(result.current).toBe(false);
	expect(mock.method).toBe("passkey");
});

it("ignores an old restoration when the wallet preload setting changes", async () => {
	let finishOld!: (value: boolean) => void;
	let finishCurrent!: (value: boolean) => void;
	mock.restoreSignIn
		.mockImplementationOnce(
			() =>
				new Promise<boolean>((resolve) => {
					finishOld = resolve;
				}),
		)
		.mockImplementationOnce(
			() =>
				new Promise<boolean>((resolve) => {
					finishCurrent = resolve;
				}),
		);
	const { result, rerender } = renderHook(
		({ preloadWallet }) => useLocalnetSession({ preloadWallet }),
		{ initialProps: { preloadWallet: true } },
	);
	const oldSignal = mock.restoreSignIn.mock.calls[0]![0].signal;
	rerender({ preloadWallet: false });
	expect(oldSignal.aborted).toBe(true);
	await act(async () => finishOld(false));
	expect(result.current).toBe(true);
	expect(mock.restoreSession).not.toHaveBeenCalled();
	expect(mock.set).not.toHaveBeenCalled();
	await act(async () => finishCurrent(true));
	expect(result.current).toBe(false);
});

it("finishes the initial check after a failed read and keeps focus refreshes in the background", async () => {
	mock.restoreSignIn.mockRejectedValueOnce(new Error("Service unavailable"));
	mock.restoreSession.mockRejectedValueOnce(new Error("RPC unavailable"));
	const { result } = renderHook(() => useLocalnetSession());
	await waitFor(() => expect(result.current).toBe(false));
	let finish!: (value: boolean) => void;
	mock.restoreSignIn.mockImplementationOnce(
		() =>
			new Promise<boolean>((resolve) => {
				finish = resolve;
			}),
	);
	act(() => window.dispatchEvent(new Event("focus")));
	expect(result.current).toBe(false);
	await act(async () => finish(true));
	expect(result.current).toBe(false);
});

it("restores only an adapter-validated session and clears a revoked grant on focus", async () => {
	mock.restoreSession.mockResolvedValue(true);
	renderHook(() => useLocalnetSession());
	await waitFor(() => expect(mock.set).toHaveBeenCalledWith("passkey"));
	mock.restoreSession.mockResolvedValue(false);
	act(() => window.dispatchEvent(new Event("focus")));
	await waitFor(() => expect(mock.set).toHaveBeenCalledWith(null));
});

it("does not replace a confirmed email display with Localnet delegation", async () => {
	mock.method = "email";
	mock.restoreSession.mockResolvedValue(true);
	renderHook(() => useLocalnetSession());
	await waitFor(() => expect(mock.restoreSession).toHaveBeenCalled());
	expect(mock.set).not.toHaveBeenCalled();
});

it("restores a cookie account before checking the separate Localnet delegate", async () => {
	mock.restoreSignIn.mockResolvedValueOnce(true);
	renderHook(() => useLocalnetSession());
	await waitFor(() => expect(mock.restoreSignIn).toHaveBeenCalled());
	expect(mock.restoreSignIn.mock.calls[0]?.[0]).toMatchObject({ expectedNetwork: "localnet" });
	expect(mock.restoreSession).not.toHaveBeenCalled();
});

it("does not poll an idle session", async () => {
	mock.restoreSignIn.mockResolvedValueOnce(true);
	const interval = vi.spyOn(window, "setInterval");
	try {
		const { result } = renderHook(() => useLocalnetSession());
		await waitFor(() => expect(result.current).toBe(false));
		expect(mock.restoreSignIn).toHaveBeenCalledOnce();
		expect(interval.mock.calls.filter(([, delay]) => delay === 15_000)).toHaveLength(0);
	} finally {
		interval.mockRestore();
	}
});

it("retains the cookie display when the account service is temporarily unavailable", async () => {
	mock.method = "email";
	mock.restoreSignIn.mockRejectedValueOnce(new Error("Service unavailable"));
	renderHook(() => useLocalnetSession());
	await waitFor(() => expect(mock.restoreSignIn).toHaveBeenCalled());
	expect(mock.restoreSession).not.toHaveBeenCalled();
	expect(mock.set).not.toHaveBeenCalled();
});

it("keeps cookie revocation as the signout owner after a local approval", () => {
	mock.method = "email";
	markLocalnetApproval();
	expect(mock.method).toBe("email");
	expect(mock.set).not.toHaveBeenCalled();
});

it("ignores an old restoration that completes after explicit revocation", async () => {
	let finish!: (value: boolean) => void;
	mock.restoreSession.mockImplementationOnce(
		() =>
			new Promise<boolean>((resolve) => {
				finish = resolve;
			}),
	);
	mock.revokeSession.mockResolvedValue(undefined);
	renderHook(() => useLocalnetSession());
	await waitFor(() => expect(mock.restoreSession).toHaveBeenCalled());
	await revokeLocalnetSession();
	await act(async () => finish(true));
	expect(mock.set).not.toHaveBeenCalled();
});

it("surfaces failed revocation and retains the current display", async () => {
	mock.method = "passkey";
	mock.revokeSession.mockRejectedValueOnce(new Error("confirmation unknown"));
	await expect(revokeLocalnetSession()).rejects.toThrow("confirmation unknown");
	expect(mock.method).toBe("passkey");
});

it("queues a fresh cookie check when another window changes identity during restoration", async () => {
	let finish!: (value: boolean) => void;
	mock.restoreSignIn.mockImplementationOnce(
		() =>
			new Promise<boolean>((resolve) => {
				finish = resolve;
			}),
	);
	mock.restoreSignIn.mockResolvedValueOnce(true);
	renderHook(() => useLocalnetSession());
	mock.method = "email";
	act(() => mock.external!());
	await act(async () => finish(false));
	await waitFor(() => expect(mock.restoreSignIn).toHaveBeenCalledTimes(2));
	expect(mock.restoreSession).not.toHaveBeenCalled();
});
