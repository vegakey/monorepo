import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { createPlaygroundEmailAuth as createAuth } from "./account-email-auth";

const mock = vi.hoisted(() => ({ auth: undefined as ReturnType<typeof createAuth> | undefined }));
vi.mock("./account-email-auth", async (original) => ({
	...(await original<typeof import("./account-email-auth")>()),
	get playgroundEmailAuth() {
		return mock.auth;
	},
}));
vi.mock("./localnet-config", () => ({ playgroundNetwork: "devnet" }));
import { createPlaygroundEmailAuth } from "./account-email-auth";
import { useLocalnetSession } from "./localnet-session";
import { getPlaygroundSignIn, setPlaygroundSignIn } from "./playground-sign-in";

const user = { id: "account", email: "person@example.test", name: "Person" };
const json = (value: unknown) => new Response(JSON.stringify(value));
let channel: EventTarget;
beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
	vi.setSystemTime(Date.UTC(2026, 11, 6));
	channel = new EventTarget();
	vi.stubGlobal(
		"BroadcastChannel",
		class {
			addEventListener = channel.addEventListener.bind(channel);
			removeEventListener = channel.removeEventListener.bind(channel);
			postMessage() {}
			close() {}
		},
	);
	setPlaygroundSignIn(null);
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it.each([false, true])(
	"installs another window's same-account deadline without focus (read pending: %s)",
	async (duringRead) => {
		const firstDeadline = Date.now() + 1_000;
		const nextDeadline = Date.now() + 3_000;
		let cookie = { user, expiresAt: firstDeadline };
		const fetcher = vi.fn(async () => json(cookie));
		mock.auth = createPlaygroundEmailAuth(fetcher);
		await act(async () => {
			renderHook(() => useLocalnetSession({ preloadWallet: false }));
		});
		expect(getPlaygroundSignIn()).toBe("email");
		let finish!: (response: Response) => void;
		if (duringRead) {
			fetcher.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						finish = resolve;
					}),
			);
			await act(async () => {
				window.dispatchEvent(new Event("focus"));
			});
			expect(finish).toBeTypeOf("function");
		}
		cookie = { user, expiresAt: nextDeadline };
		await act(async () => {
			channel.dispatchEvent(new MessageEvent("message", { data: "email" }));
			if (duringRead) finish(json({ user, expiresAt: firstDeadline }));
		});
		expect(fetcher).toHaveBeenCalledTimes(duringRead ? 3 : 2);
		expect(mock.auth.getSessionSnapshot?.()?.sessionExpiresAt).toBe(nextDeadline);
		await act(async () => {
			await vi.advanceTimersByTimeAsync(1_000);
		});
		expect(getPlaygroundSignIn()).toBe("email");
		expect(mock.auth.getSessionSnapshot?.()?.sessionExpiresAt).toBe(nextDeadline);
		await act(async () => {
			await vi.advanceTimersByTimeAsync(2_000);
		});
		expect(getPlaygroundSignIn()).toBeNull();
		expect(mock.auth.getSessionSnapshot?.()).toBeNull();
		expect(fetcher).toHaveBeenCalledTimes(duringRead ? 3 : 2);
	},
);
