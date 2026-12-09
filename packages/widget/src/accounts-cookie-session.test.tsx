import { VegakeyAccountPermission } from "./accounts-permissions";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VegakeyAccountClient, VegakeyAccountState } from "@vegakey/sdk";
import type { EmailAuthAdapter, VegakeyEmailUser } from "./accounts-email";
import { VegakeyAccountSurface } from "./accounts";

vi.mock("skullet/react", () => ({
	SkulletProvider: ({ children }: { children: ReactNode }) => children,
	Skeleton: ({ children }: { children: ReactNode }) => children,
}));

const account = { id: "account-a", email: "person@example.test", name: "Person" };
const permissions = [VegakeyAccountPermission.UserId];
function setup() {
	let state: VegakeyAccountState = { status: "signed-out", session: null };
	const listeners = new Set<() => void>();
	const publish = (next: VegakeyAccountState) => {
		state = next;
		for (const listener of listeners) listener();
	};
	const client: VegakeyAccountClient = {
		getState: () => state,
		resetError: vi.fn(),
		restore: vi.fn(async () => state.session),
		subscribe: (listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		signIn: vi.fn(),
		createAccount: vi.fn(),
		signOut: vi.fn(),
		close: vi.fn(),
		listAgentGrants: vi.fn(),
		grantAgentAccess: vi.fn(),
		revokeAgentAccess: vi.fn(),
	};
	const auth: EmailAuthAdapter = {
		start: vi.fn(async () => ({ next: "verification" as const })),
		verify: vi.fn(),
		password: vi.fn(),
		getSession: vi.fn(async () => account),
		signInWithPasskey: vi.fn(async () => account),
		createAccountWithPasskey: vi.fn(async () => account),
		tryImmediateSignIn: vi.fn(async () => ({ status: "not-completed" as const })),
	};
	const approve = vi.fn();
	return { client, publish, auth, approve };
}
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}
afterEach(() => vi.unstubAllGlobals());

describe("cookie session restoration for permission review", () => {
	it("restores through the display reader but rejects a changed account on explicit approval", async () => {
		const { client, auth, approve } = setup();
		auth.restoreSession = vi.fn(async () => account);
		vi.mocked(auth.getSession).mockResolvedValue({ ...account, id: "another-account" });
		render(
			<VegakeyAccountSurface
				signInRequestKind="grant"
				client={client}
				emailAuth={auth}
				requestedPermissions={permissions}
				onApproveSignIn={approve}
			/>,
		);
		fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("Your account session changed");
		expect(auth.restoreSession).toHaveBeenCalledOnce();
		expect(auth.getSession).toHaveBeenCalledOnce();
		expect(approve).not.toHaveBeenCalled();
	});
	it.each([
		{ user: account, emailEnabled: true, method: "email" },
		{ user: account, emailEnabled: false, method: "email" },
		{
			user: { id: "account-a", email: null, name: "Your account" },
			emailEnabled: false,
			method: "account",
		},
	])(
		"restores $method identity with emailEnabled=$emailEnabled before native authentication",
		async ({ user, emailEnabled, method }) => {
			vi.stubGlobal("navigator", { userActivation: { isActive: true } });
			const { client, auth, approve } = setup();
			vi.mocked(auth.getSession).mockResolvedValue(user);
			const view = render(
				<StrictMode>
					<VegakeyAccountSurface
						signInRequestKind="grant"
						client={client}
						emailAuth={auth}
						emailEnabled={emailEnabled}
						requestedPermissions={permissions}
						onApproveSignIn={approve}
					/>
				</StrictMode>,
			);
			await screen.findByRole("heading", { name: "Authorize this app" });
			expect(auth.tryImmediateSignIn).not.toHaveBeenCalled();
			expect(auth.signInWithPasskey).not.toHaveBeenCalled();
			expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
			expect(client.signIn).not.toHaveBeenCalled();
			expect(client.grantAgentAccess).not.toHaveBeenCalled();
			expect(client.getState().session).toBeNull();
			expect(approve).not.toHaveBeenCalled();
			expect(auth.getSession).toHaveBeenCalledOnce();
			fireEvent.click(screen.getByRole("button", { name: "Approve" }));
			await waitFor(() =>
				expect(approve).toHaveBeenCalledWith({ method, user }, expect.any(AbortSignal)),
			);
			expect(auth.getSession).toHaveBeenCalledTimes(2);
			view.unmount();
		},
	);

	it("restores an email-only adapter without a passkey authentication API", async () => {
		const { client, auth } = setup();
		delete auth.signInWithPasskey;
		delete auth.createAccountWithPasskey;
		delete auth.tryImmediateSignIn;
		render(
			<VegakeyAccountSurface
				signInRequestKind="grant"
				client={client}
				emailAuth={auth}
				requestedPermissions={permissions}
			/>,
		);
		await screen.findByRole("heading", { name: "Authorize this app" });
		expect(screen.getByText(account.email)).toBeVisible();
		expect(client.signIn).not.toHaveBeenCalled();
	});

	it.each(["missing", "failure", "malformed"])(
		"does not restore a %s session and waits for an explicit gesture",
		async (outcome) => {
			vi.stubGlobal("navigator", { userActivation: { isActive: true } });
			const { client, auth, approve } = setup();
			const read = deferred<VegakeyEmailUser | null>();
			vi.mocked(auth.getSession).mockImplementationOnce(() =>
				read.promise.then((value) => {
					if (outcome === "failure") throw new Error("Offline");
					return value;
				}),
			);
			render(
				<VegakeyAccountSurface
					signInRequestKind="grant"
					client={client}
					emailAuth={auth}
					requestedPermissions={permissions}
					onApproveSignIn={approve}
				/>,
			);
			await waitFor(() => expect(auth.getSession).toHaveBeenCalledOnce());
			expect(screen.getByRole("status")).toHaveTextContent("Checking your account");
			expect(screen.queryByRole("textbox", { name: "Email address" })).toBeNull();
			expect(screen.queryByRole("button", { name: "Continue with passkey" })).toBeNull();
			expect(auth.tryImmediateSignIn).not.toHaveBeenCalled();
			await act(async () =>
				read.resolve(outcome === "malformed" ? ({ email: null } as VegakeyEmailUser) : null),
			);
			expect(await screen.findByRole("button", { name: "Continue with passkey" })).toBeEnabled();
			expect(screen.queryByRole("button", { name: "Create a new account" })).toBeNull();
			expect(screen.queryByRole("button", { name: "Use an existing passkey" })).toBeNull();
			expect(auth.tryImmediateSignIn).not.toHaveBeenCalled();
			expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
			expect(screen.queryByRole("heading", { name: "Authorize this app" })).toBeNull();
			expect(approve).not.toHaveBeenCalled();
			expect(client.getState().session).toBeNull();
		},
	);

	it.each([null, { ...account, id: "another-account" }])(
		"reconfirms a restored identity before approval: %j",
		async (confirmed) => {
			const { client, auth, approve } = setup();
			vi.mocked(auth.getSession).mockResolvedValueOnce(account).mockResolvedValueOnce(confirmed);
			render(
				<VegakeyAccountSurface
					signInRequestKind="grant"
					client={client}
					emailAuth={auth}
					requestedPermissions={permissions}
					onApproveSignIn={approve}
				/>,
			);
			fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
			expect(await screen.findByRole("alert")).toHaveTextContent("Your account session changed");
			expect(approve).not.toHaveBeenCalled();
		},
	);

	it.each(["unmount", "closed", "client", "adapter", "method", "mode"] as const)(
		"discards a delayed identity after %s changes",
		async (change) => {
			const { client, publish, auth, approve } = setup();
			const read = deferred<VegakeyEmailUser | null>();
			vi.mocked(auth.getSession)
				.mockImplementationOnce(() => read.promise)
				.mockResolvedValue(null);
			const props = {
				client,
				emailAuth: auth,
				requestedPermissions: permissions,
				onApproveSignIn: approve,
			};
			const view = render(<VegakeyAccountSurface signInRequestKind="grant" {...props} />);
			await waitFor(() => expect(auth.getSession).toHaveBeenCalledOnce());
			if (change === "unmount") view.unmount();
			else if (change === "closed") act(() => publish({ status: "closed", session: null }));
			else {
				if (change === "method") auth.getSession = vi.fn(async () => null);
				view.rerender(
					<VegakeyAccountSurface
						signInRequestKind="grant"
						{...props}
						client={change === "client" ? setup().client : client}
						emailAuth={change === "adapter" ? { ...auth } : auth}
						mode={change === "mode" ? "account" : "sign-in"}
					/>,
				);
			}
			await act(async () => read.resolve(account));
			expect(screen.queryByRole("heading", { name: "Authorize this app" })).toBeNull();
			expect(screen.queryByText(account.email)).toBeNull();
			expect(approve).not.toHaveBeenCalled();
		},
	);

	it.each(["passkey", "email"])(
		"never replaces a newer %s authentication with an old cookie read",
		async (method) => {
			const { client, auth, approve } = setup();
			const read = deferred<VegakeyEmailUser | null>();
			const newer = { ...account, id: "account-b", email: "new@example.test" };
			auth.getSessionSnapshot = vi.fn(() => null);
			vi.mocked(auth.getSession)
				.mockImplementationOnce(() => read.promise)
				.mockResolvedValue(newer);
			vi.mocked(auth.signInWithPasskey!).mockResolvedValue(newer);
			vi.mocked(auth.tryImmediateSignIn!).mockResolvedValue({
				status: "authenticated",
				user: newer,
			});
			render(
				<VegakeyAccountSurface
					signInRequestKind="grant"
					client={client}
					emailAuth={auth}
					requestedPermissions={permissions}
					onApproveSignIn={approve}
				/>,
			);
			await waitFor(() => expect(auth.getSession).toHaveBeenCalledOnce());
			if (method === "passkey") {
				fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
				await screen.findByRole("heading", { name: "Authorize this app" });
			} else {
				fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
					target: { value: newer.email },
				});
				fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
				await screen.findByLabelText("Digit 1");
			}
			await act(async () => read.resolve(account));
			expect(screen.queryByText(account.email)).toBeNull();
			if (method === "passkey") expect(screen.getByText(newer.email)).toBeVisible();
			else expect(screen.getByLabelText("Digit 1")).toBeVisible();
			expect(auth.tryImmediateSignIn).toHaveBeenCalledTimes(method === "passkey" ? 1 : 0);
			expect(approve).not.toHaveBeenCalled();
		},
	);

	it.each([account, { id: "passkey-account", email: null, name: "Your account" }])(
		"shows a known cookie snapshot immediately while confirmation is pending: %j",
		(user) => {
			const { client, auth, approve } = setup();
			const read = deferred<VegakeyEmailUser | null>();
			auth.getSessionSnapshot = vi.fn(() => user);
			vi.mocked(auth.getSession).mockImplementationOnce(() => read.promise);
			render(
				<VegakeyAccountSurface
					signInRequestKind="grant"
					client={client}
					emailAuth={auth}
					requestedPermissions={permissions}
					onApproveSignIn={approve}
				/>,
			);
			expect(screen.getByRole("heading", { name: "Authorize this app" })).toBeVisible();
			expect(screen.getByText(user.email ?? user.name)).toBeVisible();
			expect(screen.queryByText(/Checking your account/)).toBeNull();
			expect(screen.queryByRole("button", { name: "Continue with passkey" })).toBeNull();
			expect(auth.tryImmediateSignIn).not.toHaveBeenCalled();
			expect(approve).not.toHaveBeenCalled();
			expect(client.getState().session).toBeNull();
		},
	);

	it("withdraws a known snapshot when background confirmation reports an expired cookie", async () => {
		const { client, auth, approve } = setup();
		const read = deferred<VegakeyEmailUser | null>();
		auth.getSessionSnapshot = vi.fn(() => account);
		vi.mocked(auth.getSession).mockImplementationOnce(() => read.promise);
		render(
			<VegakeyAccountSurface
				signInRequestKind="grant"
				client={client}
				emailAuth={auth}
				requestedPermissions={permissions}
				onApproveSignIn={approve}
			/>,
		);
		expect(screen.getByRole("button", { name: "Approve" })).toBeVisible();
		await waitFor(() => expect(auth.getSession).toHaveBeenCalledOnce());
		await act(async () => read.resolve(null));
		expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
		expect(screen.queryByText(account.email)).toBeNull();
		expect(screen.getByRole("button", { name: "Continue with passkey" })).toBeVisible();
		expect(screen.queryByRole("button", { name: "Create a new account" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Use an existing passkey" })).toBeNull();
		expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
		expect(approve).not.toHaveBeenCalled();
	});

	it("withdraws an old snapshot review and aborts its approval when background identity changes", async () => {
		const { client, auth, approve } = setup();
		const read = deferred<VegakeyEmailUser | null>();
		const approval = deferred<void>();
		const changed = { ...account, id: "another-account", email: "other@example.test" };
		auth.getSessionSnapshot = vi.fn(() => account);
		vi.mocked(auth.getSession)
			.mockImplementationOnce(() => read.promise)
			.mockResolvedValue(account);
		approve.mockImplementation(() => approval.promise);
		const onClose = vi.fn();
		render(
			<VegakeyAccountSurface
				signInRequestKind="grant"
				client={client}
				emailAuth={auth}
				requestedPermissions={permissions}
				onApproveSignIn={approve}
				onClose={onClose}
			/>,
		);
		await waitFor(() => expect(auth.getSession).toHaveBeenCalledOnce());
		fireEvent.click(screen.getByRole("button", { name: "Approve" }));
		await waitFor(() => expect(approve).toHaveBeenCalledOnce());
		const signal = approve.mock.calls[0]![1] as AbortSignal;
		await act(async () => read.resolve(changed));
		expect(signal.aborted).toBe(true);
		expect(screen.queryByText(account.email)).toBeNull();
		expect(screen.getByText(changed.email)).toBeVisible();
		await act(async () => approval.resolve());
		expect(screen.queryByText("Request approved.")).toBeNull();
		expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
		expect(onClose).not.toHaveBeenCalled();
		expect(approve).toHaveBeenCalledOnce();
	});
});
