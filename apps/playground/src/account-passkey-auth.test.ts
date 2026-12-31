import { beforeEach, describe, expect, it, vi } from "vitest";

const helper = vi.hoisted(() => ({ signIn: vi.fn(), immediate: vi.fn(), connect: vi.fn() }));
vi.mock("@vegakey/widget", async (importOriginal) => ({
	...(await importOriginal<typeof import("@vegakey/widget")>()),
	signInEmailAccountPasskey: helper.signIn,
	tryImmediateAccountPasskeySignIn: helper.immediate,
	createAccountWalletService: vi.fn(() => ({
		connect: helper.connect,
		asWallet: () => ({ getBalance: async () => 0n }),
	})),
}));
import { createPlaygroundEmailAuth } from "./account-email-auth";
import { getPlaygroundSignIn, setPlaygroundSignIn } from "./playground-sign-in";

const user = { id: "account-person", email: "person@example.test", name: "Person" };
const json = (value: unknown) =>
	new Response(
		JSON.stringify(
			value && typeof value === "object" && "user" in value
				? { expiresAt: value.user === null ? null : Date.UTC(2099, 0, 1), ...value }
				: value,
		),
	);
beforeEach(() => {
	vi.resetAllMocks();
	setPlaygroundSignIn(null);
});

describe.each(["signInWithPasskey", "signInWithPhone"] as const)(
	"playground server account passkey %s",
	(method) => {
		it("delegates to the shared service and uses cookie account display and signout", async () => {
			helper.signIn.mockResolvedValue(user);
			const fetcher = vi
				.fn<typeof fetch>()
				.mockResolvedValueOnce(json({ status: true }))
				.mockResolvedValueOnce(json({ user: null }));
			const auth = createPlaygroundEmailAuth(fetcher);
			const signal = new AbortController().signal;
			expect(await auth[method]!({ signal })).toEqual(user);
			expect(helper.signIn).toHaveBeenCalledWith(
				{
					signal: expect.any(AbortSignal),
					...(method === "signInWithPhone" ? { authenticator: "hybrid" } : {}),
				},
				fetcher,
			);
			expect(getPlaygroundSignIn()).toBeNull();
			expect(helper.connect).not.toHaveBeenCalled();
			await auth.signOut();
			expect(getPlaygroundSignIn()).toBeNull();
			expect(fetcher).toHaveBeenCalledWith(
				"/api/v1/account/sign-out",
				expect.objectContaining({ credentials: "include", method: "POST" }),
			);
		});
		it("preserves account display when cookie revocation fails", async () => {
			helper.signIn.mockResolvedValue(user);
			const auth = createPlaygroundEmailAuth(vi.fn().mockRejectedValue(new Error("offline")));
			await auth[method]!({ signal: new AbortController().signal });
			setPlaygroundSignIn("email");
			await expect(auth.signOut()).rejects.toThrow();
			expect(getPlaygroundSignIn()).toBe("email");
		});
		it("aborts and drains a pending assertion before cookie revocation and ignores its late identity", async () => {
			let finish!: (value: typeof user) => void;
			helper.signIn.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						finish = resolve;
					}),
			);
			const fetcher = vi
				.fn<typeof fetch>()
				.mockResolvedValueOnce(json({ status: true }))
				.mockResolvedValueOnce(json({ user: null }));
			const auth = createPlaygroundEmailAuth(fetcher);
			const signingIn = auth[method]!({ signal: new AbortController().signal });
			const rejected = expect(signingIn).rejects.toThrow();
			const otherMethod = method === "signInWithPhone" ? "signInWithPasskey" : "signInWithPhone";
			await expect(auth[otherMethod]!({ signal: new AbortController().signal })).rejects.toThrow(
				"A passkey request is already open",
			);
			expect(helper.signIn).toHaveBeenCalledOnce();
			const signingOut = auth.signOut();
			expect(helper.signIn.mock.calls[0]![0].signal.aborted).toBe(true);
			expect(fetcher).not.toHaveBeenCalled();
			await expect(auth[method]!({ signal: new AbortController().signal })).rejects.toThrow(
				"Wait for sign-out",
			);
			finish(user);
			await rejected;
			await signingOut;
			expect(getPlaygroundSignIn()).toBeNull();
		});
		it("forwards surface cancellation without setting account display", async () => {
			let finish!: (value: typeof user) => void;
			helper.signIn.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						finish = resolve;
					}),
			);
			const controller = new AbortController();
			const auth = createPlaygroundEmailAuth(vi.fn());
			const signingIn = auth[method]!({ signal: controller.signal });
			const rejected = expect(signingIn).rejects.toThrow();
			controller.abort();
			expect(helper.signIn.mock.calls[0]![0].signal.aborted).toBe(true);
			finish(user);
			await rejected;
			expect(getPlaygroundSignIn()).toBeNull();
		});
	},
);

describe("playground completion cancellation", () => {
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
	it("aborts and drains completion before revoking the cookie and ignores a late binding", async () => {
		let finish!: (value: typeof bound) => void;
		helper.connect.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		const fetcher = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(json({ status: true }))
			.mockResolvedValueOnce(json({ user: null }));
		const auth = createPlaygroundEmailAuth(fetcher, false, "localnet");
		const completing = auth.completeSignIn({
			expectedIdentity: user,
			expectedNetwork: "localnet",
			signal: new AbortController().signal,
		});
		const rejected = expect(completing).rejects.toThrow();
		expect(helper.connect).toHaveBeenCalledWith({
			expectedIdentity: user,
			signal: expect.any(AbortSignal),
		});
		expect(getPlaygroundSignIn()).toBeNull();
		const signingOut = auth.signOut();
		expect(helper.connect.mock.calls[0]![0].signal.aborted).toBe(true);
		expect(fetcher).not.toHaveBeenCalled();
		await expect(
			auth.completeSignIn({
				expectedIdentity: user,
				expectedNetwork: "localnet",
				signal: new AbortController().signal,
			}),
		).rejects.toThrow("Wait for sign-out");
		finish(bound);
		await rejected;
		await signingOut;
		expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
			"/api/v1/account/sign-out",
			"/api/v1/account/session",
		]);
		expect(getPlaygroundSignIn()).toBeNull();
	});
	it("forwards cancellation during completion and never publishes its late binding", async () => {
		let finish!: (value: typeof bound) => void;
		helper.connect.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		const controller = new AbortController();
		const auth = createPlaygroundEmailAuth(vi.fn(), false, "localnet");
		const completing = auth.completeSignIn({
			expectedIdentity: user,
			expectedNetwork: "localnet",
			signal: controller.signal,
		});
		const rejected = expect(completing).rejects.toThrow();
		await expect(auth.signInWithPasskey!({ signal: new AbortController().signal })).rejects.toThrow(
			"A passkey request is already open",
		);
		controller.abort();
		expect(helper.connect.mock.calls[0]![0].signal.aborted).toBe(true);
		finish(bound);
		await rejected;
		expect(getPlaygroundSignIn()).toBeNull();
	});
});

it("keeps successful immediate authentication provisional without opening a wallet", async () => {
	helper.immediate.mockResolvedValue({ status: "authenticated", user });
	const fetcher = vi.fn();
	const auth = createPlaygroundEmailAuth(fetcher);
	await expect(auth.tryImmediateSignIn!({ signal: new AbortController().signal })).resolves.toEqual(
		{ status: "authenticated", user },
	);
	expect(helper.immediate).toHaveBeenCalledWith({ signal: expect.any(AbortSignal) }, fetcher);
	expect(helper.connect).not.toHaveBeenCalled();
	expect(getPlaygroundSignIn()).toBeNull();
});

it("rejects a superseded empty session read without clearing successful wallet completion", async () => {
	const identity = { ...user, sessionExpiresAt: Date.UTC(2099, 0, 1) };
	let finishOldRead!: (response: Response) => void;
	const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				finishOldRead = resolve;
			}),
	);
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
	helper.connect.mockResolvedValueOnce(bound);
	const auth = createPlaygroundEmailAuth(fetcher, false, "localnet");
	const oldRead = auth.getSession();
	await expect(
		auth.completeSignIn({
			expectedIdentity: identity,
			expectedNetwork: "localnet",
			signal: new AbortController().signal,
		}),
	).resolves.toEqual(bound);
	expect(getPlaygroundSignIn()).toBe("email");
	finishOldRead(json({ user: null }));
	await expect(oldRead).rejects.toThrow("Your account changed. Sign in again.");
	expect(getPlaygroundSignIn()).toBe("email");
	expect(auth.getSessionSnapshot?.()).toEqual(identity);
	expect(auth.getWalletDisplay("localnet")).toMatchObject({ binding: bound, identity });
});
