// @vitest-environment node
import { createElement, StrictMode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createVegakeyAccountClient,
	VegakeyAccountsProvider,
	useCreateAccount,
	useCreateVegakeyAccountClient,
	useSignIn,
	useSignOut,
	useVegakeyAccounts,
	type VegakeyAccountClient,
	type VegakeyAccountClientOptions,
	type VegakeyAccountSession,
} from "../src/native";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (cause: unknown) => void;
	const promise = new Promise<T>((done, fail) => {
		resolve = done;
		reject = fail;
	});
	return { promise, resolve, reject };
}
function session(id = "native-account"): VegakeyAccountSession {
	return {
		id: `session-${id}`,
		account: { id, address: "11111111111111111111111111111111", chain: "solana:devnet" },
		expiresAt: Date.now() + 60_000,
	};
}
function adapters() {
	// Stand-ins for host RPC/storage and the platform passkey module. No SDK browser defaults.
	let durable: VegakeyAccountSession | null = null;
	const provider = {
		beginPasskey: vi.fn(async ({ mode }: { mode: "create" | "sign-in" }) => ({
			id: "challenge",
			mode,
			expiresAt: Date.now() + 60_000,
			options: { nativeChallenge: "host-options" },
		})),
		completePasskey: vi.fn(async (_input: { challengeId: string; credential: unknown }) => {
			durable = session();
			return durable;
		}),
		restoreSession: vi.fn(async (): Promise<VegakeyAccountSession | null> => durable),
		signOut: vi.fn(async (_input: { session: VegakeyAccountSession }) => {
			durable = null;
		}),
	};
	const passkeys = {
		create: vi.fn(
			async (_challenge: unknown): Promise<unknown> => ({ credential: "native-create" }),
		),
		get: vi.fn(async (_challenge: unknown): Promise<unknown> => ({ credential: "native-get" })),
	};
	return { provider, passkeys };
}
function useAccounts() {
	return {
		state: useVegakeyAccounts(),
		signIn: useSignIn(),
		createAccount: useCreateAccount(),
		signOut: useSignOut(),
	};
}
const views: ReactTestRenderer[] = [];
const clients: VegakeyAccountClient[] = [];
afterEach(async () => {
	await act(async () => views.splice(0).forEach((view) => view.unmount()));
	clients.splice(0).forEach((client) => client.close());
});
function makeClient(options = adapters()) {
	const client = createVegakeyAccountClient(options);
	clients.push(client);
	return client;
}
async function mount(client: VegakeyAccountClient, restoreOnMount = false) {
	let current!: ReturnType<typeof useAccounts>;
	function Probe() {
		current = useAccounts();
		return null;
	}
	const tree = (next: VegakeyAccountClient) =>
		createElement(
			StrictMode,
			null,
			createElement(VegakeyAccountsProvider, {
				client: next,
				restoreOnMount,
				children: createElement(Probe),
			}),
		);
	let view!: ReactTestRenderer;
	await act(async () => {
		view = create(tree(client));
	});
	views.push(view);
	return {
		get current() {
			return current;
		},
		view,
		async replace(next: VegakeyAccountClient) {
			await act(async () => view.update(tree(next)));
		},
	};
}

describe("native accounts without DOM", () => {
	it("uses injected passkeys/provider for sign-in, creation, sign-out and restored hook state", async () => {
		expect(typeof window).toBe("undefined");
		expect(typeof document).toBe("undefined");
		const host = adapters();
		const first = makeClient(host);
		const probe = await mount(first);
		await act(async () => {
			await probe.current.signIn.signIn();
		});
		expect(probe.current.state.status).toBe("signed-in");
		expect(host.passkeys.get).toHaveBeenCalledWith(
			expect.objectContaining({ mode: "sign-in", options: { nativeChallenge: "host-options" } }),
		);
		expect(host.provider.completePasskey).toHaveBeenCalledWith({
			challengeId: "challenge",
			credential: { credential: "native-get" },
		});
		await act(async () => probe.view.unmount());
		expect(first.getState().status).toBe("signed-in");
		expect(host.provider.signOut).not.toHaveBeenCalled();
		const restored = makeClient(host);
		const next = await mount(restored, true);
		expect(next.current.state.session?.account.id).toBe("native-account");
		expect(host.provider.restoreSession).toHaveBeenCalledTimes(1);
		await act(async () => {
			await next.current.signOut.signOut();
		});
		expect(next.current.state.status).toBe("signed-out");
		expect(host.provider.signOut).toHaveBeenCalledWith({
			session: expect.objectContaining({ id: "session-native-account" }),
		});
		await act(async () => {
			await next.current.createAccount.createAccount();
		});
		expect(host.passkeys.create).toHaveBeenCalledOnce();
		expect(host.provider.beginPasskey).toHaveBeenLastCalledWith({ mode: "create" });
		expect(next.current.createAccount.data?.account.id).toBe("native-account");
	});

	it("reports pending restoration and failures without prompting or retrying", async () => {
		const host = adapters();
		const restore = deferred<VegakeyAccountSession | null>();
		host.provider.restoreSession.mockReturnValue(restore.promise);
		const probe = await mount(makeClient(host), true);
		expect(probe.current.state.isRestoring).toBe(true);
		expect(host.provider.restoreSession).toHaveBeenCalledTimes(1);
		await act(async () => restore.reject(new Error("native transport offline")));
		expect(probe.current.state.status).toBe("signed-out");
		expect(probe.current.state.error).toMatchObject({ code: "PROVIDER_ERROR" });
		expect(host.passkeys.get).not.toHaveBeenCalled();
		await act(async () => {
			await probe.current.signIn.signIn();
		});
		expect(probe.current.state.status).toBe("signed-in");
	});

	it("surfaces native passkey cancellation and clears presentation without retry", async () => {
		const host = adapters();
		const passkey = deferred<unknown>();
		host.passkeys.get.mockReturnValue(passkey.promise);
		const client = makeClient(host);
		const probe = await mount(client);
		let pending!: Promise<unknown>;
		await act(async () => {
			pending = probe.current.signIn.signIn();
		});
		expect(probe.current.signIn.isPending).toBe(true);
		expect(probe.current.state.pendingOperations).toEqual(["signIn"]);
		await act(async () => {
			passkey.reject(new Error("User canceled native prompt"));
			await expect(pending).rejects.toMatchObject({ code: "PASSKEY_ERROR" });
		});
		expect(probe.current.signIn.error).toBe(probe.current.state.error);
		expect(host.provider.completePasskey).not.toHaveBeenCalled();
		await act(async () => {
			probe.current.signIn.reset();
			client.resetError();
		});
		expect(probe.current.signIn.error).toBeUndefined();
		expect(host.passkeys.get).toHaveBeenCalledTimes(1);
	});

	it("invalidates pending native authentication on sign-out before provider completion", async () => {
		const host = adapters();
		const passkey = deferred<unknown>();
		host.passkeys.get.mockReturnValue(passkey.promise);
		const probe = await mount(makeClient(host));
		let pending!: Promise<unknown>;
		await act(async () => {
			pending = probe.current.signIn.signIn();
		});
		await act(async () => {
			await probe.current.signOut.signOut();
		});
		await act(async () => {
			passkey.resolve({ credential: "late" });
			await expect(pending).rejects.toMatchObject({ code: "STALE_OPERATION" });
		});
		expect(probe.current.state.status).toBe("signed-out");
		expect(host.provider.completePasskey).not.toHaveBeenCalled();
	});

	it("keeps local authority cleared even if native provider revocation fails", async () => {
		const host = adapters();
		host.provider.signOut.mockRejectedValue(new Error("offline"));
		const probe = await mount(makeClient(host));
		await act(async () => {
			await probe.current.signIn.signIn();
		});
		await act(async () => {
			await expect(probe.current.signOut.signOut()).rejects.toMatchObject({
				code: "PROVIDER_ERROR",
			});
		});
		expect(probe.current.state.session).toBeNull();
		expect(probe.current.signOut.error).toMatchObject({ code: "PROVIDER_ERROR" });
	});

	it("isolates replacement clients and suppresses late hook results without canceling caller promises", async () => {
		const host = adapters();
		const completion = deferred<VegakeyAccountSession>();
		host.provider.completePasskey.mockReturnValue(completion.promise);
		const first = makeClient(host);
		const second = makeClient();
		const probe = await mount(first);
		let pending!: Promise<unknown>;
		await act(async () => {
			pending = probe.current.signIn.signIn();
		});
		await probe.replace(second);
		expect(probe.current.signIn.isPending).toBe(false);
		await act(async () => {
			completion.resolve(session("old-client"));
			await pending;
		});
		expect(first.getState().status).toBe("signed-in");
		expect(probe.current.state.status).toBe("signed-out");
		expect(probe.current.signIn.data).toBeUndefined();
	});

	it("closes only hook-owned clients and invalidates pending work on their replacement", async () => {
		let owned: VegakeyAccountClient | null = null;
		function Owned({ options }: { options: VegakeyAccountClientOptions }) {
			owned = useCreateVegakeyAccountClient(options);
			return null;
		}
		const host = adapters();
		const restoration = deferred<VegakeyAccountSession | null>();
		host.provider.restoreSession.mockReturnValue(restoration.promise);
		let view!: ReactTestRenderer;
		await act(async () => {
			view = create(createElement(Owned, { options: host }));
		});
		views.push(view);
		const first = owned! as VegakeyAccountClient;
		const pending = first.restore();
		await act(async () => {
			view.update(createElement(Owned, { options: adapters() }));
		});
		expect(first.getState().status).toBe("closed");
		restoration.resolve(session());
		await expect(pending).rejects.toMatchObject({ code: "CLIENT_CLOSED" });
		const second = owned! as VegakeyAccountClient;
		await act(async () => view.unmount());
		expect(second.getState().status).toBe("closed");
		expect(host.provider.signOut).not.toHaveBeenCalled();
	});

	it("requires explicit host adapters instead of choosing browser defaults", () => {
		expect(() => createVegakeyAccountClient({} as VegakeyAccountClientOptions)).toThrow(
			"trusted account provider and a passkey adapter",
		);
		const host = adapters();
		expect(() =>
			createVegakeyAccountClient({
				provider: host.provider,
			} as unknown as VegakeyAccountClientOptions),
		).toThrow("trusted account provider and a passkey adapter");
		expect(() =>
			createVegakeyAccountClient({
				passkeys: host.passkeys,
			} as unknown as VegakeyAccountClientOptions),
		).toThrow("trusted account provider and a passkey adapter");
		expect(() =>
			createVegakeyAccountClient({
				...host,
				passkeys: {},
			} as unknown as VegakeyAccountClientOptions),
		).toThrow("passkey adapter must implement create and get");
	});
});
