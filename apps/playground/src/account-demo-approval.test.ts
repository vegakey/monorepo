import { createElement } from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { createPlaygroundEmailAuth as createAuth } from "./account-email-auth";

const mock = vi.hoisted(() => ({
	props: {} as Record<string, unknown>,
	auth: undefined as ReturnType<typeof createAuth> | undefined,
	getSample: vi.fn(),
	getCachedSample: vi.fn(),
	connect: vi.fn(),
	verifySample: vi.fn(),
}));
vi.mock("@vegakey/widget", async (original) => ({
	...(await original<typeof import("@vegakey/widget")>()),
	VegakeyAccountSurface: (props: Record<string, unknown>) => {
		mock.props = props;
		return null;
	},
}));
vi.mock("./localnet-config", () => ({
	playgroundNetwork: "localnet",
	playgroundNetworkLabel: "Solana Localnet",
	playgroundTestWalletEnabled: true,
}));
vi.mock("./account-client", () => ({ demonstratorAccountClient: {} }));
vi.mock("./account-email-auth", async (original) => ({
	...(await original<typeof import("./account-email-auth")>()),
	playgroundAccountWalletService: { connect: mock.connect },
	get playgroundEmailAuth() {
		return mock.auth;
	},
}));
vi.mock("./playground-wallet", () => ({
	getPlaygroundWallet: mock.getSample,
	getCachedPlaygroundWallet: mock.getCachedSample,
}));
vi.mock("./passkey-demo", () => ({ verifyPlaygroundPasskey: mock.verifySample }));
import { AccountDemo } from "./account-demo";
import { createPlaygroundEmailAuth } from "./account-email-auth";
import { getPlaygroundSignIn, setPlaygroundSignIn } from "./playground-sign-in";
import { getAccountWalletDisplaySnapshot } from "@vegakey/widget";

const user = { id: "account-1", email: "person@example.test", name: "Person" };
const binding = {
	accountId: user.id,
	passkeyId: "root",
	credentialId: "credential",
	programAddress: "program",
	walletAddress: "state",
	address: "native-wallet",
	genesisHash: "genesis",
	network: "localnet" as const,
	rpId: "vegakey.localhost",
	origins: ["https://playground.vegakey.localhost"],
};
const json = (value: unknown) =>
	new Response(
		JSON.stringify(
			value && typeof value === "object" && "user" in value
				? { expiresAt: value.user === null ? null : Date.UTC(2099, 0, 1), ...value }
				: value,
		),
	);
let cookieUser: typeof user | null;
let walletResult: unknown;
let fetcher: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;
beforeEach(() => {
	vi.resetAllMocks();
	setPlaygroundSignIn(null);
	cookieUser = user;
	walletResult = { status: "ready", wallet: binding };
	class Credential {
		static parseRequestOptionsFromJSON(value: unknown) {
			return value;
		}
		toJSON() {
			return {
				id: binding.credentialId,
				type: "public-key",
				response: { signature: "signed", authenticatorData: "data", clientDataJSON: "json" },
			};
		}
	}
	vi.stubGlobal("isSecureContext", true);
	vi.stubGlobal("PublicKeyCredential", Credential);
	vi.stubGlobal("navigator", { credentials: { get: vi.fn(async () => new Credential()) } });
	fetcher = vi.fn(async (url) => {
		if (url.endsWith("/session")) return json({ user: cookieUser });
		if (url.includes("/wallet?")) return json(walletResult);
		if (url.includes("/wallet/balance?"))
			return json({ address: binding.address, network: binding.network, lamports: "2000000000" });
		if (url.split("?")[0]!.endsWith("/connect-options"))
			return json({
				operationId: "approve",
				publicKey: {
					challenge: "challenge",
					rpId: binding.rpId,
					allowCredentials: [{ type: "public-key", id: binding.credentialId }],
				},
			});
		if (url.split("?")[0]!.endsWith("/connect")) return json(walletResult);
		throw new Error(`Unexpected URL ${url}`);
	});
	mock.auth = createPlaygroundEmailAuth(fetcher);
	mock.getSample.mockResolvedValue({ address: "sample-wallet", getBalance: async () => 0n });
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

it("loads the cookie account display and verifies that exact account without a sample wallet", async () => {
	render(createElement(AccountDemo, { mode: "account", appearance: "light" }));
	await waitFor(() => {
		expect(mock.auth!.getWalletDisplay("localnet")).not.toBeNull();
		expect(mock.props.localnetWallet).toBe(mock.auth!.getWalletDisplay("localnet")!.wallet);
	});
	const display = mock.auth!.getWalletDisplay("localnet")!;
	expect(display.identity).toEqual({ ...user, sessionExpiresAt: Date.UTC(2099, 0, 1) });
	expect(display.binding).toEqual(binding);
	expect(mock.props.sendRecipient).toBeUndefined();
	expect(mock.getSample).not.toHaveBeenCalled();
	expect(fetcher.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
	const signal = new AbortController().signal;
	await (mock.props.onVerifyPasskey as (signal: AbortSignal) => Promise<void>)(signal);
	expect(mock.connect).toHaveBeenCalledExactlyOnceWith({
		expectedIdentity: { ...user, sessionExpiresAt: Date.UTC(2099, 0, 1) },
		signal,
	});
	expect(mock.verifySample).not.toHaveBeenCalled();
});

it.each(["unbound", "service failure", "another network"])(
	"does not fall back to a sample wallet with a cookie account and %s",
	async (kind) => {
		walletResult =
			kind === "unbound"
				? { status: "unbound" }
				: { status: "ready", wallet: { ...binding, network: "devnet" } };
		if (kind === "service failure") fetcher.mockRejectedValue(new Error("Binding API unavailable"));
		render(createElement(AccountDemo, { mode: "account", appearance: "light" }));
		await waitFor(() => expect(mock.props.localnetWalletError).toBeTypeOf("string"));
		expect(mock.props.demoWalletLoading).toBe(false);
		expect(mock.props.localnetWallet).toBeUndefined();
		expect(mock.getSample).not.toHaveBeenCalled();
		expect(mock.connect).not.toHaveBeenCalled();
	},
);

it.each(["ready", "unbound", "service failure", "another network"])(
	"withholds a cached sample wallet while restoring a cookie account that is %s",
	async (kind) => {
		mock.getCachedSample.mockReturnValue({ address: "cached-sample-wallet" });
		let finishSession!: (value: Response) => void;
		let finishWallet!: (value: Response) => void;
		let failWallet!: (reason: Error) => void;
		const fetchNormally = fetcher.getMockImplementation()!;
		fetcher.mockImplementation((url, init) => {
			if (url.endsWith("/session"))
				return new Promise((resolve) => {
					finishSession = resolve;
				});
			if (url.includes("/wallet?"))
				return new Promise((resolve, reject) => {
					finishWallet = resolve;
					failWallet = reject;
				});
			return fetchNormally(url, init);
		});
		render(createElement(AccountDemo, { mode: "account", appearance: "light" }));
		expect(mock.props.localnetWallet).toBeUndefined();
		expect(mock.props.onVerifyPasskey).toBeUndefined();
		expect(mock.props.demoWalletLoading).toBe(true);
		await act(async () => finishSession(json({ user })));
		await waitFor(() => expect(finishWallet).toBeTypeOf("function"));
		expect(mock.props.localnetWallet).toBeUndefined();
		expect(mock.props.onVerifyPasskey).toBeUndefined();
		expect(mock.props.demoWalletLoading).toBe(true);
		await act(async () => {
			if (kind === "service failure") failWallet(new Error("Binding API unavailable"));
			else
				finishWallet(
					json(
						kind === "unbound"
							? { status: "unbound" }
							: {
									status: "ready",
									wallet: kind === "ready" ? binding : { ...binding, network: "devnet" },
								},
					),
				);
		});
		expect(mock.props.demoWalletLoading).toBe(false);
		expect(mock.auth!.getSessionSnapshot?.()).toEqual({
			...user,
			sessionExpiresAt: Date.UTC(2099, 0, 1),
		});
		if (kind === "ready") {
			expect(mock.props.localnetWallet).toMatchObject({ address: binding.address });
			expect(mock.props.localnetWalletError).toBeUndefined();
		} else {
			expect(mock.props.localnetWallet).toBeUndefined();
			expect(mock.props.onVerifyPasskey).toBeUndefined();
			expect(mock.props.localnetWalletError).toBeTypeOf("string");
			if (kind === "unbound")
				expect(mock.props.localnetWalletError).toContain("Your wallet is unavailable");
			if (kind === "another network")
				expect(mock.props.localnetWalletError).toContain("Select your account wallet’s network");
		}
		expect(mock.getSample).not.toHaveBeenCalled();
		expect(mock.connect).not.toHaveBeenCalled();
		expect(mock.verifySample).not.toHaveBeenCalled();
	},
);

it.each(["account", "payment-request"] as const)(
	"keeps signed-out sample wallets on the %s preview",
	async (mode) => {
		cookieUser = null;
		render(createElement(AccountDemo, { mode, appearance: "light" }));
		await waitFor(() =>
			expect(mock.props.localnetWallet).toMatchObject({ address: "sample-wallet" }),
		);
		expect(mock.getSample).toHaveBeenCalledWith("localnet");
		expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["/api/v1/account/session"]);
		expect(mock.connect).not.toHaveBeenCalled();
	},
);

it("aborts a binding read on unmount and does not publish its late result", async () => {
	let finish!: (value: Response) => void;
	fetcher.mockImplementation(async (url) => {
		if (url.endsWith("/session")) return json({ user });
		return new Promise((resolve) => {
			finish = resolve;
		});
	});
	const view = render(createElement(AccountDemo, { mode: "account", appearance: "light" }));
	await waitFor(() => expect(finish).toBeTypeOf("function"));
	const signal = fetcher.mock.calls.find(([url]) => url.includes("/wallet?"))![1]!.signal!;
	view.unmount();
	expect(signal.aborted).toBe(true);
	await act(async () => finish(json({ status: "ready", wallet: binding })));
	expect(mock.props.localnetWallet).toBeUndefined();
	expect(mock.auth!.getWalletDisplay("localnet")).toBeNull();
});

it.each([true, false])(
	"completes authenticated identity without wallet setup with a closing host=%s",
	async (closingHost) => {
		const onClose = vi.fn();
		render(
			createElement(AccountDemo, {
				mode: "sign-in",
				appearance: "light",
				...(closingHost ? { onClose } : {}),
			}),
		);
		expect(fetcher).not.toHaveBeenCalled();
		expect(mock.props.onApproveDemoSignIn).toBeUndefined();
		expect(mock.props.onPasskeyDemo).toBeUndefined();
		expect(mock.props.client).toBeUndefined();
		expect(mock.props.requestedPermissions).toEqual(["user-id", "email", "name"]);
		expect(mock.props.grantDetails).toBeUndefined();
		expect(mock.props.onApproveSignIn).toBeUndefined();
		expect(getPlaygroundSignIn()).toBeNull();
		const identity = await mock.auth!.getSession();
		await act(async () => (mock.props.onAuthenticated as (identity: object) => void)(identity!));
		expect(onClose).toHaveBeenCalledTimes(closingHost ? 1 : 0);
		expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["/api/v1/account/session"]);
		expect(getPlaygroundSignIn()).toBe("email");
		expect(mock.props.mode).toBe("sign-in");
		expect(mock.getSample).not.toHaveBeenCalled();
		expect(mock.auth!.getWalletDisplay("localnet")).toBeNull();
		expect(mock.connect).not.toHaveBeenCalled();
	},
);

it("reopens a prewarmed adapter without repeating session or wallet reads", async () => {
	await mock.auth!.loadWalletDisplay({
		expectedNetwork: "localnet",
		signal: new AbortController().signal,
	});
	const display = mock.auth!.getWalletDisplay("localnet")!;
	await waitFor(() =>
		expect(getAccountWalletDisplaySnapshot(display.wallet).balance).toBe(2_000_000_000n),
	);
	fetcher.mockRejectedValue(new Error("Account service unavailable"));
	fetcher.mockClear();
	await act(async () => {
		render(createElement(AccountDemo, { mode: "account", appearance: "light" }));
	});
	expect(mock.props.localnetWallet).toBe(display.wallet);
	expect(mock.props.demoWalletLoading).toBe(false);
	expect(mock.props.localnetWalletError).toBeUndefined();
	expect(fetcher).not.toHaveBeenCalled();
	expect(mock.props.localnetWallet).toBe(display.wallet);
	expect(getAccountWalletDisplaySnapshot(display.wallet).balance).toBe(2_000_000_000n);
	expect(mock.getSample).not.toHaveBeenCalled();
});

it("removes an account adapter from a mounted surface after cookie invalidation", async () => {
	await mock.auth!.loadWalletDisplay({
		expectedNetwork: "localnet",
		signal: new AbortController().signal,
	});
	const display = mock.auth!.getWalletDisplay("localnet")!;
	await act(async () => {
		render(createElement(AccountDemo, { mode: "account", appearance: "light" }));
	});
	expect(mock.props.localnetWallet).toBe(display.wallet);
	await act(async () => {
		cookieUser = null;
		await mock.auth!.getSession();
	});
	await waitFor(() => expect(mock.props.localnetWallet).not.toBe(display.wallet));
	expect(mock.auth!.getWalletDisplay("localnet")).toBeNull();
});

it("expires the launcher while idle after the successful identity surface is dismissed", async () => {
	vi.useFakeTimers();
	vi.setSystemTime(Date.UTC(2026, 11, 6));
	try {
		const expiresAt = Date.now() + 1_000;
		fetcher.mockResolvedValue(json({ user, expiresAt }));
		const onClose = vi.fn();
		const view = render(
			createElement(AccountDemo, { mode: "sign-in", appearance: "light", onClose }),
		);
		const identity = await mock.auth!.getSession();
		await act(async () => (mock.props.onAuthenticated as (identity: object) => void)(identity!));
		expect(onClose).toHaveBeenCalledOnce();
		expect(getPlaygroundSignIn()).toBe("email");
		view.unmount();
		await vi.advanceTimersByTimeAsync(999);
		expect(getPlaygroundSignIn()).toBe("email");
		await vi.advanceTimersByTimeAsync(1);
		expect(getPlaygroundSignIn()).toBeNull();
		expect(mock.auth!.getSessionSnapshot?.()).toBeNull();
		expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["/api/v1/account/session"]);
		expect(mock.connect).not.toHaveBeenCalled();
	} finally {
		vi.useRealTimers();
	}
});
