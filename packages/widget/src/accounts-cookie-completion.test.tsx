import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { VegakeyAccountSurface } from "./accounts";
import { VegakeyAccountPermission, VegakeyGrantField } from "./accounts-permissions";
import type { EmailAuthAdapter } from "./accounts-email";

vi.mock("skullet/react", () => ({
	SkulletProvider: ({ children }: { children: ReactNode }) => children,
	Skeleton: ({ children }: { children: ReactNode }) => children,
}));

const user = { id: "cookie-account", email: "person@example.test", name: "Person" };
function adapter(): EmailAuthAdapter {
	return {
		verificationMode: "sign-in",
		start: vi.fn(async () => ({ next: "verification" as const })),
		verify: vi.fn(async () => {}),
		password: vi.fn(async () => {}),
		getSession: vi.fn(async () => user),
		signInWithPasskey: vi.fn(async () => user),
		createAccountWithPasskey: vi.fn(async () => user),
	};
}
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

describe("plain cookie authentication completion", () => {
	it("completes passkey sign-in with the configured network banner", async () => {
		const complete = vi.fn();
		const auth = adapter();
		const authentication = deferred<typeof user>();
		auth.signInWithPasskey = vi.fn(() => authentication.promise);
		render(
			<VegakeyAccountSurface
				emailAuth={auth}
				emailEnabled={false}
				network="devnet"
				onAuthenticated={complete}
			/>,
		);
		expect(screen.getByRole("group", { name: "Network: Solana Devnet" })).toBeVisible();
		expect(screen.queryByRole("button", { name: "Create a new account" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		expect(screen.getByRole("status")).toHaveTextContent("Signing in…");
		expect(complete).not.toHaveBeenCalled();
		await act(async () => authentication.resolve(user));
		expect(screen.getByRole("status")).toHaveTextContent("Success");
		expect(complete).not.toHaveBeenCalled();
		await waitFor(() => expect(complete).toHaveBeenCalledExactlyOnceWith(user));
		expect(auth.signInWithPasskey).toHaveBeenCalledOnce();
		expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
	});

	it.each(["onAuthenticated", "onClose"] as const)(
		"discards delayed completion when only %s changes during success feedback",
		async (owner) => {
			vi.useFakeTimers();
			try {
				const auth = adapter();
				const complete = vi.fn();
				const close = vi.fn();
				const replacement = vi.fn();
				const props = {
					emailAuth: auth,
					emailEnabled: false,
					onAuthenticated: complete,
					onClose: close,
				};
				const view = render(<VegakeyAccountSurface {...props} />);
				await act(async () =>
					fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" })),
				);
				expect(screen.getByRole("status")).toHaveTextContent("Success");
				view.rerender(<VegakeyAccountSurface {...props} {...{ [owner]: replacement }} />);
				await act(async () => vi.advanceTimersByTimeAsync(2_000));
				expect(complete).not.toHaveBeenCalled();
				expect(close).not.toHaveBeenCalled();
				expect(replacement).not.toHaveBeenCalled();
			} finally {
				vi.useRealTimers();
			}
		},
	);

	it("does not expose provider fallback methods without a passkey adapter", () => {
		const auth = adapter();
		delete auth.signInWithPasskey;
		render(<VegakeyAccountSurface emailAuth={auth} />);
		expect(screen.getByRole("button", { name: "Continue with passkey" })).toBeDisabled();
		expect(
			screen.getByText("Passkey sign-in isn’t available yet. Continue with email."),
		).toBeVisible();
		expect(screen.queryByRole("button", { name: "Create a new account" })).toBeNull();
	});

	it.each(["explicit grant", "grant details"] as const)(
		"leaves %s review to explicit approval",
		async (kind) => {
			const complete = vi.fn();
			const auth = adapter();
			auth.getSession = vi.fn(async () => null);
			render(
				<VegakeyAccountSurface
					emailAuth={auth}
					emailEnabled={false}
					{...(kind === "explicit grant"
						? { signInRequestKind: "grant" as const, requestedPermissions: [] }
						: {
								grantDetails: [{ field: VegakeyGrantField.SpendingLimit, value: 1_000_000_000n }],
							})}
					onAuthenticated={complete}
				/>,
			);
			fireEvent.click(await screen.findByRole("button", { name: "Continue with passkey" }));
			await screen.findByRole("button", { name: "Approve" });
			expect(complete).not.toHaveBeenCalled();
		},
	);

	it.each(["permissions", "grant details"] as const)(
		"completes identity with empty %s without approval",
		async (kind) => {
			const auth = adapter();
			const complete = vi.fn();
			const approve = vi.fn();
			render(
				<VegakeyAccountSurface
					emailAuth={auth}
					emailEnabled={false}
					{...(kind === "permissions" ? { requestedPermissions: [] } : { grantDetails: [] })}
					onAuthenticated={complete}
					onApproveSignIn={approve}
				/>,
			);
			fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
			await waitFor(() => expect(complete).toHaveBeenCalledExactlyOnceWith(user));
			expect(approve).not.toHaveBeenCalled();
			expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
		},
	);

	it("keeps identity permissions and code delivery inline and completes without approval", async () => {
		const complete = vi.fn();
		const approve = vi.fn();
		const auth = adapter();
		const started = deferred<{ next: "verification" }>();
		const verified = deferred<void>();
		auth.start = vi.fn(() => started.promise);
		auth.verify = vi.fn(() => verified.promise);
		auth.hasPasskey = vi.fn(async () => true);
		render(
			<VegakeyAccountSurface
				emailAuth={auth}
				requestedPermissions={[VegakeyAccountPermission.UserId, VegakeyAccountPermission.Email]}
				onAuthenticated={complete}
				onApproveSignIn={approve}
			/>,
		);
		expect(screen.getByLabelText("Requested access")).toHaveTextContent("User ID");
		expect(screen.getByLabelText("Requested access")).toHaveTextContent("Email address");
		expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: user.email },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		expect(screen.getByRole("textbox", { name: "Email address" })).toBeVisible();
		expect(screen.queryByText("Signing in…")).toBeNull();
		expect(complete).not.toHaveBeenCalled();
		await act(async () => started.resolve({ next: "verification" }));
		expect(await screen.findByLabelText("Digit 1")).toBeVisible();
		expect(screen.queryByText("Signing in…")).toBeNull();
		fireEvent.change(await screen.findByLabelText("Digit 1"), { target: { value: "123456" } });
		expect(screen.getByRole("status")).toHaveTextContent("Signing in…");
		expect(complete).not.toHaveBeenCalled();
		await act(async () => verified.resolve());
		await waitFor(() => expect(complete).toHaveBeenCalledExactlyOnceWith(user));
		expect(approve).not.toHaveBeenCalled();
		expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
	});

	it("waits for optional email passkey enrollment before completing", async () => {
		const enrollment = deferred<void>();
		const complete = vi.fn();
		const auth = adapter();
		auth.hasPasskey = vi.fn(async () => false);
		auth.createPasskey = vi.fn(() => enrollment.promise);
		render(<VegakeyAccountSurface emailAuth={auth} onAuthenticated={complete} />);
		expect(auth.createPasskey).not.toHaveBeenCalled();
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: user.email },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		const code = await screen.findByLabelText("Digit 1");
		expect(auth.verify).not.toHaveBeenCalled();
		expect(auth.hasPasskey).not.toHaveBeenCalled();
		expect(auth.createPasskey).not.toHaveBeenCalled();
		fireEvent.change(code, { target: { value: "123456" } });
		await waitFor(() => expect(auth.createPasskey).toHaveBeenCalledOnce());
		expect(complete).not.toHaveBeenCalled();
		await act(async () => enrollment.resolve());
		await waitFor(() => expect(complete).toHaveBeenCalledExactlyOnceWith(user));
	});

	it("completes verified email without enrolling when the account already has a passkey", async () => {
		const complete = vi.fn();
		const auth = adapter();
		auth.hasPasskey = vi.fn(async () => true);
		auth.createPasskey = vi.fn(async () => {});
		render(<VegakeyAccountSurface emailAuth={auth} onAuthenticated={complete} />);
		expect(screen.queryByRole("button", { name: "Create a new account" })).toBeNull();
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: user.email },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		fireEvent.change(await screen.findByLabelText("Digit 1"), { target: { value: "123456" } });
		await waitFor(() => expect(complete).toHaveBeenCalledExactlyOnceWith(user));
		expect(auth.verify).toHaveBeenCalledOnce();
		expect(auth.hasPasskey).toHaveBeenCalledOnce();
		expect(auth.createPasskey).not.toHaveBeenCalled();
		expect(auth.createAccountWithPasskey).not.toHaveBeenCalled();
	});
	it("waits for host wallet readiness for an already enrolled email account", async () => {
		const complete = vi.fn();
		const auth = { ...adapter(), passkeyRequired: true };
		const readiness = deferred<void>();
		auth.hasPasskey = vi.fn(async () => true);
		auth.createPasskey = vi.fn(async () => {});
		auth.prepareSignIn = vi.fn(() => readiness.promise);
		render(<VegakeyAccountSurface emailAuth={auth} onAuthenticated={complete} />);
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: user.email },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		fireEvent.change(await screen.findByLabelText("Digit 1"), { target: { value: "123456" } });
		await waitFor(() => expect(auth.prepareSignIn).toHaveBeenCalledOnce());
		expect(complete).not.toHaveBeenCalled();
		expect(auth.createPasskey).not.toHaveBeenCalled();
		await act(async () => readiness.resolve());
		await waitFor(() => expect(complete).toHaveBeenCalledExactlyOnceWith(user));
	});

	it.each(["dismiss", "replace"])("discards late passkey completion after %s", async (change) => {
		const result = deferred<typeof user>();
		const complete = vi.fn();
		const auth = adapter();
		auth.signInWithPasskey = vi.fn(() => result.promise);
		const view = render(
			<VegakeyAccountSurface emailAuth={auth} emailEnabled={false} onAuthenticated={complete} />,
		);
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		if (change === "dismiss") view.unmount();
		else
			view.rerender(
				<VegakeyAccountSurface
					emailAuth={adapter()}
					emailEnabled={false}
					onAuthenticated={complete}
				/>,
			);
		await act(async () => result.resolve(user));
		expect(complete).not.toHaveBeenCalled();
	});

	it.each(["dismiss", "replace"])("discards late email enrollment after %s", async (change) => {
		const enrollment = deferred<void>();
		const complete = vi.fn();
		const auth = adapter();
		auth.createPasskey = vi.fn(() => enrollment.promise);
		const view = render(<VegakeyAccountSurface emailAuth={auth} onAuthenticated={complete} />);
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: user.email },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		fireEvent.change(await screen.findByLabelText("Digit 1"), { target: { value: "123456" } });
		await waitFor(() => expect(auth.createPasskey).toHaveBeenCalledOnce());
		if (change === "dismiss") view.unmount();
		else view.rerender(<VegakeyAccountSurface emailAuth={adapter()} onAuthenticated={complete} />);
		await act(async () => enrollment.resolve());
		expect(complete).not.toHaveBeenCalled();
	});
});
