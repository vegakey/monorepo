import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { renderToString } from "react-dom/server";
import {
	createVegakeyAccounts,
	createVegakeyHostedSession,
	type VegakeyHostedOptions,
	type VegakeyHostedSession,
	type VegakeyHostedTransport,
} from "@vegakey/sdk/hosted";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VegakeyHostedAccountsProvider, useVegakeyHostedAccounts } from "../src/hosted-accounts";
afterEach(cleanup);

function setup(
	factory: (options: VegakeyHostedOptions) => VegakeyHostedSession = createVegakeyAccounts,
) {
	const session = {
		id: "session-1",
		subject: "person-1",
		audience: "app-1",
		createdAt: Date.now(),
		expiresAt: Date.now() + 60_000,
	};
	const transport: VegakeyHostedTransport = {
		interactive: vi.fn().mockResolvedValue({ session }),
		restore: vi.fn().mockResolvedValue(session),
		signOut: vi.fn().mockResolvedValue(undefined),
		getCapabilities: vi
			.fn()
			.mockResolvedValue({ messages: true, grants: true, wallet: false, actionSchemas: [] }),
		getRequest: vi.fn().mockResolvedValue({}),
		listGrants: vi.fn().mockResolvedValue([]),
	};
	const client = factory({
		appId: "app-1",
		accountOrigin: "https://account.example",
		backendUrl: "/api/vegakey",
		presentation: "popup",
		transport,
	});
	return { client, transport };
}

function Identity() {
	const { session, isRestoring } = useVegakeyHostedAccounts();
	return <p>{session?.subject ?? (isRestoring ? "Checking session" : "Signed out")}</p>;
}

describe("hosted account bindings", () => {
	it("accepts the composable session core without feature namespaces", async () => {
		const { client } = setup(createVegakeyHostedSession);
		const view = render(
			<VegakeyHostedAccountsProvider client={client} restoreOnMount={false}>
				<Identity />
			</VegakeyHostedAccountsProvider>,
		);
		await act(() => client.restore());
		expect(screen.getByText("person-1")).toBeInTheDocument();
		expect(client).not.toHaveProperty("grants");
		view.unmount();
		client.close();
	});
	it("updates from the client without owning its lifetime", async () => {
		const { client, transport } = setup();
		const view = render(
			<VegakeyHostedAccountsProvider client={client} restoreOnMount={false}>
				<Identity />
			</VegakeyHostedAccountsProvider>,
		);
		expect(screen.getByText("Signed out")).toBeInTheDocument();
		expect(transport.restore).not.toHaveBeenCalled();
		await act(() => client.restore());
		expect(screen.getByText("person-1")).toBeInTheDocument();
		view.unmount();
		expect(client.getState().closed).toBe(false);
		expect(transport.signOut).not.toHaveBeenCalled();
		client.close();
	});

	it("restores on mount once through StrictMode replay and preserves caller ownership", async () => {
		const { client, transport } = setup(createVegakeyHostedSession);
		let resolve!: (value: null) => void;
		vi.mocked(transport.restore).mockImplementation(
			() =>
				new Promise((done) => {
					resolve = done;
				}),
		);
		const view = render(
			<StrictMode>
				<VegakeyHostedAccountsProvider client={client}>
					<Identity />
				</VegakeyHostedAccountsProvider>
			</StrictMode>,
		);
		expect(screen.getByText("Checking session")).toBeInTheDocument();
		await waitFor(() => expect(transport.restore).toHaveBeenCalledTimes(1));
		view.unmount();
		expect(client.getState().closed).toBe(false);
		await act(async () => {
			resolve(null);
			await client.restore();
		});
		expect(client.getState()).not.toHaveProperty("isRestoring");
		expect(transport.signOut).not.toHaveBeenCalled();
		client.close();
	});

	it("publishes identity restored automatically on mount", async () => {
		const { client, transport } = setup();
		const view = render(
			<VegakeyHostedAccountsProvider client={client}>
				<Identity />
			</VegakeyHostedAccountsProvider>,
		);
		expect(await screen.findByText("person-1")).toBeInTheDocument();
		expect(transport.restore).toHaveBeenCalledTimes(1);
		view.unmount();
		client.close();
	});

	it("handles a rejected mount restore and leaves manual sign-in available", async () => {
		const { client, transport } = setup();
		vi.mocked(transport.restore).mockRejectedValueOnce(Error("offline"));
		const view = render(
			<VegakeyHostedAccountsProvider client={client}>
				<Identity />
			</VegakeyHostedAccountsProvider>,
		);
		await waitFor(() => expect(client.getState().isRestoring).toBeUndefined());
		expect(screen.getByText("Signed out")).toBeInTheDocument();
		await act(() => client.signIn());
		expect(screen.getByText("person-1")).toBeInTheDocument();
		view.unmount();
		client.close();
	});

	it.each(["signed-in", "interactive", "closed"] as const)(
		"skips mount restoration for a %s client",
		async (state) => {
			const { client, transport } = setup();
			let interaction: ReturnType<typeof client.signIn> | undefined;
			if (state === "signed-in") await client.signIn();
			if (state === "interactive") interaction = client.signIn();
			if (state === "closed") client.close();
			const view = render(
				<VegakeyHostedAccountsProvider client={client}>
					<Identity />
				</VegakeyHostedAccountsProvider>,
			);
			await act(async () => {
				await interaction;
			});
			expect(transport.restore).not.toHaveBeenCalled();
			view.unmount();
			client.close();
		},
	);

	it("restores an idle successor client when the provider client changes", async () => {
		const first = setup();
		const second = setup();
		const view = render(
			<VegakeyHostedAccountsProvider client={first.client} restoreOnMount={false}>
				<Identity />
			</VegakeyHostedAccountsProvider>,
		);
		view.rerender(
			<VegakeyHostedAccountsProvider client={second.client}>
				<Identity />
			</VegakeyHostedAccountsProvider>,
		);
		expect(await screen.findByText("person-1")).toBeInTheDocument();
		expect(first.transport.restore).not.toHaveBeenCalled();
		expect(second.transport.restore).toHaveBeenCalledTimes(1);
		view.unmount();
		first.client.close();
		second.client.close();
	});

	it("omits restored account identity from server rendering", async () => {
		const { client } = setup();
		await client.restore();
		const markup = renderToString(
			<VegakeyHostedAccountsProvider client={client}>
				<Identity />
			</VegakeyHostedAccountsProvider>,
		);
		expect(markup).toContain("Signed out");
		expect(markup).not.toContain("person-1");
		client.close();
	});
});
