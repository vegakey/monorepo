import { StrictMode, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createVegakeyAccountClient, type VegakeyAccountClientOptions } from "@vegakey/sdk";
import {
	VegakeyAccountsProvider,
	useCreateVegakeyAccountClient,
	useSignIn,
	useVegakeyAccounts,
} from "../src/accounts";
import {
	VegakeyWalletSessionProvider,
	useWalletSession,
	useAuthorize,
	useActivate,
	useTransfer,
	useWalletOperation,
	type VegakeyWalletSessionClient,
} from "../src/wallet-session";

function options(): VegakeyAccountClientOptions {
	return {
		provider: {
			beginPasskey: vi.fn(async ({ mode }) => ({
				id: "challenge",
				mode,
				expiresAt: Date.now() + 60000,
				options: {},
			})),
			completePasskey: vi.fn(async () => {
				throw new Error("offline");
			}),
			signOut: vi.fn(async () => {}),
		},
		passkeys: { create: vi.fn(async () => ({})), get: vi.fn(async () => ({})) },
	};
}
function StrictWrapper({ children }: { children: ReactNode }) {
	return <StrictMode>{children}</StrictMode>;
}
function AccountSnapshot() {
	return <output>{useVegakeyAccounts().status}</output>;
}
describe("account lifecycle actions", () => {
	it("exposes pending, errors and reset without retrying", async () => {
		const config = options();
		let reject!: (cause: unknown) => void;
		config.provider.beginPasskey = vi.fn(
			() =>
				new Promise<Awaited<ReturnType<VegakeyAccountClientOptions["provider"]["beginPasskey"]>>>(
					(_resolve, fail) => {
						reject = fail;
					},
				),
		);
		const client = createVegakeyAccountClient(config);
		const wrapper = ({ children }: { children: ReactNode }) => (
			<StrictMode>
				<VegakeyAccountsProvider client={client} restoreOnMount={false}>
					{children}
				</VegakeyAccountsProvider>
			</StrictMode>
		);
		const { result } = renderHook(() => ({ action: useSignIn(), state: useVegakeyAccounts() }), {
			wrapper,
		});
		let pending!: Promise<unknown>;
		act(() => {
			pending = result.current.action.signIn();
		});
		expect(result.current.action.isPending).toBe(true);
		expect(result.current.state.pendingOperations).toEqual(["signIn"]);
		await act(async () => {
			reject(new Error("cancelled"));
			await expect(pending).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
		});
		expect(result.current.action.error).toMatchObject({ code: "PROVIDER_ERROR" });
		expect(result.current.state.error).toBe(result.current.action.error);
		act(() => {
			result.current.action.reset();
			client.resetError();
		});
		expect(result.current.action.error).toBeUndefined();
		expect(client.getState().error).toBeUndefined();
		expect(config.provider.beginPasskey).toHaveBeenCalledTimes(1);
		act(() => client.close());
	});
	it("creates owned clients after commit and survives StrictMode replay", async () => {
		const config = options();
		const { result, unmount, rerender } = renderHook(
			({ config: currentConfig }) => useCreateVegakeyAccountClient(currentConfig),
			{ initialProps: { config }, wrapper: StrictWrapper },
		);
		await waitFor(() => expect(result.current?.getState().status).toBe("signed-out"));
		const first = result.current!;
		rerender({ config: options() });
		expect(first.getState().status).toBe("closed");
		const second = result.current!;
		expect(second).not.toBe(first);
		unmount();
		expect(second.getState().status).toBe("closed");
	});
	it("keeps a fixed signed-out server snapshot and creates no owned client during SSR", () => {
		const client = createVegakeyAccountClient(options());
		function Owned() {
			return (
				<output>
					{useCreateVegakeyAccountClient(options()) === null ? "deferred" : "created"}
				</output>
			);
		}
		expect(
			renderToString(
				<VegakeyAccountsProvider client={client}>
					<AccountSnapshot />
				</VegakeyAccountsProvider>,
			),
		).toContain("signed-out");
		expect(renderToString(<Owned />)).toContain("deferred");
		client.close();
	});
});

function nativeClient() {
	const state: { status: "disconnected"; closed: boolean; operation?: typeof operation } = {
		status: "disconnected",
		closed: false,
	};
	const listeners = new Set<() => void>();
	const operation = {
		operationId: "send-1",
		kind: "execute",
		stage: "signed",
		outcome: "pending",
		signature: "signature",
	};
	const handle = {
		operationId: "send-1",
		getState: vi.fn(() => operation),
		reconcile: vi.fn(async () => ({ ...operation, stage: "confirmed", outcome: "confirmed" })),
		wait: vi.fn(async () => operation),
	};
	return {
		publish(stage: string, outcome: string) {
			operation.stage = stage;
			operation.outcome = outcome;
			state.operation = { ...operation };
			for (const listener of listeners) listener();
		},
		getState: vi.fn(() => ({ ...state })),
		subscribe: vi.fn((listener: () => void) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		}),
		restore: vi.fn(async () => null),
		authorize: vi.fn(async () => "approved"),
		close: vi.fn(),
		operations: {
			activate: vi.fn(async () => handle),
			transfer: vi.fn(async () => handle),
			get: vi.fn(async () => handle),
		},
	};
}
describe("native wallet hooks", () => {
	it("never writes on mount and returns durable handles from explicit actions", async () => {
		const mock = nativeClient();
		const client = mock as unknown as VegakeyWalletSessionClient;
		const wrapper = ({ children }: { children: ReactNode }) => (
			<StrictMode>
				<VegakeyWalletSessionProvider client={client}>{children}</VegakeyWalletSessionProvider>
			</StrictMode>
		);
		const { result, unmount } = renderHook(
			() => ({
				session: useWalletSession(),
				auth: useAuthorize(),
				activation: useActivate(),
				transfer: useTransfer(),
				operation: useWalletOperation("send-1"),
			}),
			{ wrapper },
		);
		expect(result.current.session.status).toBe("disconnected");
		expect(mock.restore).not.toHaveBeenCalled();
		expect(mock.authorize).not.toHaveBeenCalled();
		await waitFor(() => expect(mock.operations.get).toHaveBeenCalled());
		await act(async () => {
			await result.current.auth.authorize();
			await result.current.activation.activate({ operationId: "activate-1" });
			await result.current.transfer.transfer({
				operationId: "send-1",
				recipient: "address",
				lamports: 1n,
			});
		});
		expect(result.current.transfer.data?.operationId).toBe("send-1");
		await act(async () => {
			await result.current.operation.read({ reconcile: true });
		});
		expect(result.current.operation.data?.outcome).toBe("confirmed");
		expect(mock.operations.transfer).toHaveBeenCalledTimes(1);
		unmount();
		expect(mock.close).not.toHaveBeenCalled();
	});
	it("coalesces optional restore reads in StrictMode and exposes restoration failures", async () => {
		const mock = nativeClient();
		let reject!: (cause: unknown) => void;
		mock.restore.mockImplementation(
			() =>
				new Promise<null>((_resolve, fail) => {
					reject = fail;
				}),
		);
		const client = mock as unknown as VegakeyWalletSessionClient;
		const wrapper = ({ children }: { children: ReactNode }) => (
			<StrictMode>
				<VegakeyWalletSessionProvider client={client} restoreOnMount>
					{children}
				</VegakeyWalletSessionProvider>
			</StrictMode>
		);
		const view = renderHook(() => useWalletSession(), { wrapper });
		await waitFor(() => expect(view.result.current.isPending).toBe(true));
		expect(mock.restore).toHaveBeenCalledTimes(1);
		expect(mock.restore).toHaveBeenCalledWith({ readOnly: true });
		const failure = new Error("RPC unavailable");
		await act(async () => {
			reject(failure);
		});
		await waitFor(() => expect(view.result.current.error).toBe(failure));
		act(() => view.result.current.reset());
		expect(view.result.current.error).toBeUndefined();
		expect(mock.restore).toHaveBeenCalledTimes(1);
		expect(mock.restore).toHaveBeenCalledWith({ readOnly: true });
		expect(mock.operations.activate).not.toHaveBeenCalled();
	});
	it("keeps native action failures available for explicit recovery without retry", async () => {
		const mock = nativeClient();
		const failure = Object.assign(new Error("Read retained operation"), {
			operationId: "send-1",
			recoveryAction: "reconcile",
		});
		mock.operations.transfer.mockRejectedValueOnce(failure);
		const client = mock as unknown as VegakeyWalletSessionClient;
		const wrapper = ({ children }: { children: ReactNode }) => (
			<VegakeyWalletSessionProvider client={client}>{children}</VegakeyWalletSessionProvider>
		);
		const view = renderHook(() => useTransfer(), { wrapper });
		await act(async () => {
			await expect(
				view.result.current.transfer({ operationId: "send-1", recipient: "address", lamports: 1n }),
			).rejects.toBe(failure);
		});
		expect(view.result.current.error).toBe(failure);
		expect(view.result.current.isPending).toBe(false);
		act(() => view.result.current.reset());
		expect(view.result.current.error).toBeUndefined();
		expect(mock.operations.transfer).toHaveBeenCalledTimes(1);
	});

	it("loads retained state and follows operation publications without submissions", async () => {
		const mock = nativeClient();
		const client = mock as unknown as VegakeyWalletSessionClient;
		const wrapper = ({ children }: { children: ReactNode }) => (
			<StrictMode>
				<VegakeyWalletSessionProvider client={client}>{children}</VegakeyWalletSessionProvider>
			</StrictMode>
		);
		const view = renderHook(() => useWalletOperation("send-1"), { wrapper });
		await waitFor(() => expect(view.result.current.data?.stage).toBe("signed"));
		expect(view.result.current.isOperationPending).toBe(true);
		act(() => mock.publish("confirmed", "confirmed"));
		await waitFor(() => expect(view.result.current.data?.outcome).toBe("confirmed"));
		expect(view.result.current.isOperationPending).toBe(false);
		expect(mock.operations.transfer).not.toHaveBeenCalled();
		expect(mock.operations.activate).not.toHaveBeenCalled();
		view.unmount();
		act(() => mock.publish("failed", "failed"));
	});

	it("ignores completion after client replacement and unmount while preserving the caller promise", async () => {
		const first = nativeClient(),
			second = nativeClient();
		let finish!: (value: string) => void;
		first.authorize.mockImplementation(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		let current = first as unknown as VegakeyWalletSessionClient;
		const wrapper = ({ children }: { children: ReactNode }) => (
			<VegakeyWalletSessionProvider client={current}>{children}</VegakeyWalletSessionProvider>
		);
		const view = renderHook(() => useAuthorize(), { wrapper });
		let pending!: Promise<unknown>;
		act(() => {
			pending = view.result.current.authorize();
		});
		expect(view.result.current.isPending).toBe(true);
		current = second as unknown as VegakeyWalletSessionClient;
		view.rerender();
		expect(view.result.current.isPending).toBe(false);
		await act(async () => {
			finish("late");
			await expect(pending).resolves.toBe("late");
		});
		expect(view.result.current.data).toBeUndefined();
		act(() => {
			pending = view.result.current.authorize();
		});
		view.unmount();
		await expect(pending).resolves.toBe("approved");
	});
});
