import { StrictMode } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createVegakeyAccountClient, type VegakeyAccountProvider } from "@vegakey/sdk";
import { VegakeyAccountsProvider, useVegakeyAccounts } from "../src/accounts";

function createClient(
	accountId = "account-1",
	restoreSession?: VegakeyAccountProvider["restoreSession"],
) {
	const provider: VegakeyAccountProvider = {
		...(restoreSession ? { restoreSession } : {}),
		async beginPasskey({ mode }) {
			return { id: "challenge", mode, expiresAt: Date.now() + 60_000, options: {} };
		},
		async completePasskey() {
			return {
				id: "session",
				account: {
					id: accountId,
					address: "11111111111111111111111111111111",
					chain: "solana:devnet",
				},
				expiresAt: Date.now() + 60_000,
			};
		},
		async signOut() {},
		async grantAgentAccess() {
			throw new Error("unused");
		},
		async listAgentGrants() {
			return [];
		},
		async revokeAgentAccess() {
			throw new Error("unused");
		},
	};
	return createVegakeyAccountClient({
		provider,
		passkeys: {
			async create() {
				return {};
			},
			async get() {
				return {};
			},
		},
	});
}

function Consumer() {
	const { session, status, isRestoring } = useVegakeyAccounts();
	return <output>{isRestoring ? "restoring" : (session?.account.id ?? status)}</output>;
}

describe("Vegakey accounts React integration", () => {
	it("restores the live provider session on mount and coalesces Strict Mode reads", async () => {
		let resolve!: (
			value: Awaited<ReturnType<NonNullable<VegakeyAccountProvider["restoreSession"]>>>,
		) => void;
		const restoreSession = vi.fn(
			() =>
				new Promise<Awaited<ReturnType<NonNullable<VegakeyAccountProvider["restoreSession"]>>>>(
					(done) => {
						resolve = done;
					},
				),
		);
		const client = createClient("restored", restoreSession);
		render(
			<StrictMode>
				<VegakeyAccountsProvider client={client}>
					<Consumer />
				</VegakeyAccountsProvider>
			</StrictMode>,
		);
		await waitFor(() => expect(restoreSession).toHaveBeenCalledOnce());
		expect(screen.getByRole("status")).toHaveTextContent("restoring");
		await act(async () =>
			resolve({
				id: "restored-session",
				account: {
					id: "restored",
					address: "11111111111111111111111111111111",
					chain: "solana:devnet",
				},
				expiresAt: Date.now() + 60_000,
			}),
		);
		expect(screen.getByRole("status")).toHaveTextContent("restored");
		act(() => client.close());
	});
	it("can leave restoration under the host’s control", () => {
		const restoreSession = vi.fn(async () => null);
		const client = createClient("account-1", restoreSession);
		render(
			<VegakeyAccountsProvider client={client} restoreOnMount={false}>
				<Consumer />
			</VegakeyAccountsProvider>,
		);
		expect(restoreSession).not.toHaveBeenCalled();
		expect(screen.getByRole("status")).toHaveTextContent("signed-out");
		act(() => client.close());
	});
	it.each(["missing", "failed"])(
		"leaves sign-in available after %s restoration",
		async (outcome) => {
			const restoreSession = vi.fn(async () => {
				if (outcome === "failed") throw new Error("offline");
				return null;
			});
			const client = createClient("account-1", restoreSession);
			render(
				<VegakeyAccountsProvider client={client}>
					<Consumer />
				</VegakeyAccountsProvider>,
			);
			await waitFor(() => expect(restoreSession).toHaveBeenCalledOnce());
			await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("signed-out"));
			expect(client.getState().session).toBeNull();
			act(() => client.close());
		},
	);
	it("tracks the supplied client in Strict Mode without taking its ownership", async () => {
		const client = createClient();
		const { unmount } = render(
			<StrictMode>
				<VegakeyAccountsProvider client={client}>
					<Consumer />
				</VegakeyAccountsProvider>
			</StrictMode>,
		);
		expect(screen.getByRole("status")).toHaveTextContent("signed-out");
		await act(async () => {
			await client.signIn();
		});
		expect(screen.getByRole("status")).toHaveTextContent("account-1");
		unmount();
		expect(client.getState().status).toBe("signed-in");
		act(() => client.close());
	});

	it("follows replacement clients and observes close", async () => {
		const first = createClient("first");
		const second = createClient("second");
		await second.signIn();
		const { rerender } = render(
			<VegakeyAccountsProvider client={first}>
				<Consumer />
			</VegakeyAccountsProvider>,
		);
		rerender(
			<VegakeyAccountsProvider client={second}>
				<Consumer />
			</VegakeyAccountsProvider>,
		);
		expect(screen.getByRole("status")).toHaveTextContent("second");
		act(() => second.close());
		expect(screen.getByRole("status")).toHaveTextContent("closed");
		first.close();
	});
});
