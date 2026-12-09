import {
	act,
	cleanup,
	fireEvent,
	render as renderView,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountPasskeyWalletPendingError } from "@vegakey/widget";
import { PortalSignIn } from "./PortalSignIn";
import type { AccountService } from "./account-service";
import type { PortalPasskeyService } from "./AccountPortal";

const user = { id: "account-person", email: "person@example.test", name: "Person" };
function render(ui: Parameters<typeof renderView>[0]) {
	const view = renderView(ui);
	fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
	return view;
}
function service() {
	return {
		verificationMode: "sign-in" as const,
		start: vi.fn<AccountService["start"]>().mockResolvedValue({ next: "verification" }),
		verify: vi.fn<AccountService["verify"]>().mockResolvedValue(undefined),
		password: vi.fn<AccountService["password"]>().mockResolvedValue(undefined),
		getSession: vi.fn<AccountService["getSession"]>().mockResolvedValue(user),
		createPasskey: vi
			.fn<NonNullable<AccountService["createPasskey"]>>()
			.mockResolvedValue(undefined),
		signOut: vi.fn<AccountService["signOut"]>(),
		updateProfile: vi.fn<AccountService["updateProfile"]>(),
		changePassword: vi.fn<AccountService["changePassword"]>(),
	} satisfies AccountService;
}
function passkeys(): PortalPasskeyService {
	return {
		signIn: vi.fn(async () => {}),
		list: vi.fn(async () => []),
		create: vi.fn(async () => {}),
		remove: vi.fn(async () => {}),
	};
}
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}
async function enterEmail() {
	fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
		target: { value: "Person@Example.Test" },
	});
	fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
	await screen.findByRole("heading", { name: "Check your email" });
}
function enterCode() {
	fireEvent.change(screen.getByLabelText("Digit 1"), { target: { value: "123456" } });
}
afterEach(cleanup);

describe("portal email-code enrollment", () => {
	it("discloses cookie identity before authentication and keeps email delivery inline", async () => {
		const auth = service();
		const delivery = deferred<{ next: "verification" }>();
		auth.start.mockReturnValueOnce(delivery.promise);
		const complete = vi.fn();
		render(<PortalSignIn service={auth} passkeys={passkeys()} onAuthenticated={complete} />);
		const permissions = within(screen.getByLabelText("Requested access"));
		expect(permissions.getByText("User ID")).toBeVisible();
		expect(permissions.getByText("Email address")).toBeVisible();
		expect(permissions.getByText("Name")).toBeVisible();
		expect(screen.getByRole("group", { name: "Network: Solana Localnet" })).toBeVisible();
		expect(screen.queryByText("Wallet address")).toBeNull();
		expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: user.email },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		expect(auth.start).toHaveBeenCalledOnce();
		expect(screen.getByRole("textbox", { name: "Email address" })).toBeVisible();
		expect(document.querySelector('[data-vegakey-account-completion="loading"]')).toBeNull();
		expect(complete).not.toHaveBeenCalled();
		await act(async () => delivery.resolve({ next: "verification" }));
		expect(await screen.findByRole("heading", { name: "Check your email" })).toBeVisible();
		expect(document.querySelector('[data-vegakey-account-completion="loading"]')).toBeNull();
	});

	it("forwards saved-passkey checks and completes returning email sign-in without creation", async () => {
		const auth = { ...service(), hasPasskey: vi.fn(async () => true) };
		const complete = vi.fn();
		render(<PortalSignIn service={auth} passkeys={passkeys()} onAuthenticated={complete} />);
		await enterEmail();
		enterCode();
		await waitFor(() => expect(complete).toHaveBeenCalledExactlyOnceWith(user));
		expect(auth.hasPasskey).toHaveBeenCalledWith({
			signal: expect.any(AbortSignal),
			expectedIdentity: user,
		});
		expect(auth.createPasskey).not.toHaveBeenCalled();
		expect(screen.queryByRole("heading", { name: "Create a passkey" })).toBeNull();
	});
	it("confirms the email session and waits for passkey enrollment before entering the account", async () => {
		const auth = service();
		const session = deferred<typeof user | null>();
		const enrollment = deferred<void>();
		auth.getSession.mockReturnValueOnce(session.promise);
		auth.createPasskey.mockReturnValueOnce(enrollment.promise);
		const complete = vi.fn();
		render(<PortalSignIn service={auth} passkeys={passkeys()} onAuthenticated={complete} />);
		await enterEmail();
		expect(screen.queryByRole("button", { name: "Continue with passkey" })).toBeNull();
		expect(screen.getByRole("button", { name: /Resend.*30s/ })).toBeDisabled();
		enterCode();
		await waitFor(() => expect(auth.getSession).toHaveBeenCalledOnce());
		expect(auth.createPasskey).not.toHaveBeenCalled();
		expect(complete).not.toHaveBeenCalled();
		await act(async () => session.resolve(user));
		await waitFor(() => expect(auth.createPasskey).toHaveBeenCalledOnce());
		expect(document.querySelector('[data-vegakey-account-completion="loading"]')).not.toBeNull();
		expect(auth.createPasskey.mock.calls[0]?.[0].signal).toBeInstanceOf(AbortSignal);
		expect(complete).not.toHaveBeenCalled();
		await act(async () => enrollment.resolve());
		await waitFor(() => expect(complete).toHaveBeenCalledExactlyOnceWith(user));
		expect(auth.password).not.toHaveBeenCalled();
		expect(auth.verify).toHaveBeenCalledWith({ email: user.email, otp: "123456" });
	});

	it.each([null, { email: "other@example.test", name: "Other" }])(
		"rejects an unconfirmed or different email session (%j)",
		async (session) => {
			const auth = service();
			auth.getSession.mockResolvedValue(session);
			const complete = vi.fn();
			render(<PortalSignIn service={auth} passkeys={undefined} onAuthenticated={complete} />);
			await enterEmail();
			enterCode();
			expect(await screen.findByRole("alert")).toHaveTextContent("could not be confirmed");
			expect(auth.createPasskey).not.toHaveBeenCalled();
			expect(complete).not.toHaveBeenCalled();
		},
	);

	it("lets a verified account skip cancelled passkey setup", async () => {
		const auth = service();
		auth.createPasskey.mockRejectedValueOnce(new DOMException("Cancelled", "NotAllowedError"));
		const complete = vi.fn();
		render(<PortalSignIn service={auth} passkeys={undefined} onAuthenticated={complete} />);
		await enterEmail();
		enterCode();
		await screen.findByRole("button", { name: "Create passkey" });
		expect(complete).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Not now" }));
		await waitFor(() => expect(complete).toHaveBeenCalledExactlyOnceWith(user));
		expect(auth.password).not.toHaveBeenCalled();
	});

	it("retries cancelled passkey setup without asking for another email code", async () => {
		const auth = service();
		auth.createPasskey.mockRejectedValueOnce(new DOMException("Cancelled", "NotAllowedError"));
		const complete = vi.fn();
		render(<PortalSignIn service={auth} passkeys={undefined} onAuthenticated={complete} />);
		await enterEmail();
		enterCode();
		fireEvent.click(await screen.findByRole("button", { name: "Create passkey" }));
		await waitFor(() => expect(complete).toHaveBeenCalledExactlyOnceWith(user));
		expect(auth.createPasskey).toHaveBeenCalledTimes(2);
		expect(auth.verify).toHaveBeenCalledOnce();
	});

	it("aborts enrollment on unmount and ignores late success", async () => {
		const auth = service();
		const enrollment = deferred<void>();
		auth.createPasskey.mockReturnValueOnce(enrollment.promise);
		const complete = vi.fn();
		const view = render(
			<PortalSignIn service={auth} passkeys={undefined} onAuthenticated={complete} />,
		);
		await enterEmail();
		enterCode();
		await waitFor(() => expect(auth.createPasskey).toHaveBeenCalledOnce());
		const signal = auth.createPasskey.mock.calls[0]![0].signal;
		view.unmount();
		expect(signal.aborted).toBe(true);
		await act(async () => enrollment.resolve());
		expect(complete).not.toHaveBeenCalled();
	});

	it("blocks competing passkey sign-in while the email request is pending", async () => {
		const auth = service();
		const start = deferred<{ next: "verification" }>();
		auth.start.mockReturnValueOnce(start.promise);
		const keys = passkeys();
		render(<PortalSignIn service={auth} passkeys={keys} onAuthenticated={vi.fn()} />);
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: user.email },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		expect(screen.getByRole("button", { name: "Continue with passkey" })).toBeDisabled();
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		expect(keys.signIn).not.toHaveBeenCalled();
		await act(async () => start.resolve({ next: "verification" }));
	});

	it("retires the email request when the authentication adapter changes", async () => {
		const auth = service();
		const start = deferred<{ next: "verification" }>();
		auth.start.mockReturnValueOnce(start.promise);
		const view = render(
			<PortalSignIn service={auth} passkeys={passkeys()} onAuthenticated={vi.fn()} />,
		);
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: user.email },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		view.rerender(<PortalSignIn service={auth} passkeys={passkeys()} onAuthenticated={vi.fn()} />);
		await act(async () => start.resolve({ next: "verification" }));
		expect(screen.queryByRole("heading", { name: "Check your email" })).toBeNull();
		expect(screen.getByRole("textbox", { name: "Email address" })).toHaveValue("");
		expect(screen.getByRole("button", { name: "Continue with passkey" })).toBeEnabled();
	});

	it("ignores a late standalone passkey sign-in after unmount", async () => {
		const auth = service();
		const ceremony = deferred<void>();
		const keys = passkeys();
		vi.mocked(keys.signIn).mockReturnValueOnce(ceremony.promise);
		const complete = vi.fn();
		const view = render(<PortalSignIn service={auth} passkeys={keys} onAuthenticated={complete} />);
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		expect(document.querySelector('[data-vegakey-account-completion="loading"]')).not.toBeNull();
		const signal = vi.mocked(keys.signIn).mock.calls[0]?.[0]?.signal;
		expect(signal?.aborted).toBe(false);
		view.unmount();
		expect(signal?.aborted).toBe(true);
		await act(async () => ceremony.resolve());
		expect(auth.getSession).not.toHaveBeenCalled();
		expect(complete).not.toHaveBeenCalled();
	});

	it("unblocks a replacement passkey service and ignores the old ceremony", async () => {
		const auth = service();
		const ceremony = deferred<void>();
		const keys = passkeys();
		vi.mocked(keys.signIn).mockReturnValueOnce(ceremony.promise);
		const replacement = passkeys();
		const complete = vi.fn();
		const view = render(<PortalSignIn service={auth} passkeys={keys} onAuthenticated={complete} />);
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		view.rerender(
			<PortalSignIn service={auth} passkeys={replacement} onAuthenticated={complete} />,
		);
		expect(screen.getByRole("button", { name: "Continue with passkey" })).toBeEnabled();
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		await waitFor(() => expect(complete).toHaveBeenCalledExactlyOnceWith(user));
		await act(async () => ceremony.resolve());
		expect(complete).toHaveBeenCalledOnce();
		expect(auth.getSession).toHaveBeenCalledOnce();
	});

	it("keeps legacy password adapters on their password path", async () => {
		const { verificationMode: _mode, createPasskey: _create, ...legacy } = service();
		const auth: AccountService = {
			...legacy,
			start: vi.fn(async () => ({ next: "password" as const })),
		};
		const complete = vi.fn();
		render(<PortalSignIn service={auth} passkeys={undefined} onAuthenticated={complete} />);
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: user.email },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		await screen.findByRole("heading", { name: "Enter your password" });
		fireEvent.change(screen.getByLabelText("Password"), { target: { value: "legacy-password" } });
		fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
		await waitFor(() => expect(complete).toHaveBeenCalledExactlyOnceWith(user));
		expect(auth.password).toHaveBeenCalledWith({
			email: user.email,
			password: "legacy-password",
			mode: "sign-in",
		});
	});
});

describe("portal passkey-only sign-in", () => {
	it("opens supported phone pairing only with email hidden and confirms the cookie account", async () => {
		const auth = service();
		const keys = { ...passkeys(), signInWithPhone: vi.fn(async () => {}) };
		const complete = vi.fn();
		const props = { service: auth, passkeys: keys, onAuthenticated: complete };
		const view = render(<PortalSignIn {...props} />);
		expect(screen.queryByRole("button", { name: "Use a phone" })).toBeNull();
		view.rerender(<PortalSignIn {...props} emailEnabled={false} />);
		fireEvent.click(screen.getByRole("button", { name: "Use a phone" }));
		await waitFor(() => expect(complete).toHaveBeenCalledExactlyOnceWith(user));
		expect(keys.signInWithPhone).toHaveBeenCalledOnce();
		expect(keys.signIn).not.toHaveBeenCalled();
		expect(auth.getSession).toHaveBeenCalledOnce();
		expect(auth.start).not.toHaveBeenCalled();
	});
	it("aborts phone pairing on unmount and ignores its late response", async () => {
		const auth = service();
		const ceremony = deferred<void>();
		const keys = {
			...passkeys(),
			signInWithPhone: vi.fn<NonNullable<PortalPasskeyService["signInWithPhone"]>>(
				() => ceremony.promise,
			),
		};
		const complete = vi.fn();
		const view = render(
			<PortalSignIn
				service={auth}
				passkeys={keys}
				emailEnabled={false}
				onAuthenticated={complete}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Use a phone" }));
		expect(document.querySelector('[data-vegakey-account-completion="loading"]')).not.toBeNull();
		const signal = keys.signInWithPhone.mock.calls[0]![0]?.signal;
		view.unmount();
		expect(signal?.aborted).toBe(true);
		await act(async () => ceremony.resolve());
		expect(auth.getSession).not.toHaveBeenCalled();
		expect(complete).not.toHaveBeenCalled();
	});
	it("hides email and its divider while preserving trusted passkey sign-in", async () => {
		const auth = service();
		const keys = passkeys();
		const complete = vi.fn();
		render(
			<PortalSignIn
				service={auth}
				passkeys={keys}
				emailEnabled={false}
				onAuthenticated={complete}
			/>,
		);
		expect(screen.queryByRole("textbox", { name: "Email address" })).toBeNull();
		expect(screen.queryByText("or")).toBeNull();
		expect(screen.queryByRole("button", { name: "Use a phone" })).toBeNull();
		expect(screen.getByRole("heading", { name: "Sign in to Vegakey Account" })).toBeVisible();
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		await waitFor(() => expect(complete).toHaveBeenCalledExactlyOnceWith(user));
		expect(keys.signIn).toHaveBeenCalledOnce();
		expect(auth.start).not.toHaveBeenCalled();
		expect(auth.verify).not.toHaveBeenCalled();
		expect(auth.password).not.toHaveBeenCalled();
		expect(auth.createPasskey).not.toHaveBeenCalled();
	});
	it("keeps passkey unavailability truthful without an email fallback", () => {
		render(
			<PortalSignIn
				service={service()}
				passkeys={undefined}
				emailEnabled={false}
				onAuthenticated={vi.fn()}
			/>,
		);
		expect(screen.getByRole("button", { name: "Continue with passkey" })).toBeDisabled();
		expect(screen.getByText("Passkey sign-in isn’t available yet.")).toBeVisible();
		expect(screen.queryByRole("textbox", { name: "Email address" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Continue with email" })).toBeNull();
	});
	it("unmounts pending enrollment and ignores its late success after disabling", async () => {
		const auth = service();
		const enrollment = deferred<void>();
		auth.createPasskey.mockReturnValueOnce(enrollment.promise);
		const complete = vi.fn();
		const keys = passkeys();
		const props = { service: auth, passkeys: keys, onAuthenticated: complete };
		const view = render(<PortalSignIn {...props} />);
		await enterEmail();
		enterCode();
		await waitFor(() => expect(auth.createPasskey).toHaveBeenCalledOnce());
		view.rerender(<PortalSignIn {...props} emailEnabled={false} />);
		expect(auth.createPasskey.mock.calls[0]![0].signal.aborted).toBe(true);
		expect(screen.getByRole("heading", { name: "Sign in to Vegakey Account" })).toBeVisible();
		expect(screen.getByRole("button", { name: "Continue with passkey" })).toBeEnabled();
		await act(async () => enrollment.resolve());
		expect(complete).not.toHaveBeenCalled();
		expect(auth.getSession).toHaveBeenCalledOnce();
		view.rerender(<PortalSignIn {...props} />);
		expect(screen.getByRole("textbox", { name: "Email address" })).toHaveValue("");
	});
	it("unblocks passkey sign-in while an old email start request finishes", async () => {
		const auth = service();
		const pending = deferred<{ next: "verification" }>();
		auth.start.mockReturnValueOnce(pending.promise);
		const props = { service: auth, passkeys: passkeys(), onAuthenticated: vi.fn() };
		const view = render(<PortalSignIn {...props} />);
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: user.email },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		view.rerender(<PortalSignIn {...props} emailEnabled={false} />);
		expect(screen.getByRole("button", { name: "Continue with passkey" })).toBeEnabled();
		await act(async () => pending.resolve({ next: "verification" }));
		expect(screen.queryByRole("heading", { name: "Check your email" })).toBeNull();
		expect(props.onAuthenticated).not.toHaveBeenCalled();
	});
});

describe("single portal sign-in screen", () => {
	function keys() {
		return {
			...passkeys(),
			signIn: vi.fn<PortalPasskeyService["signIn"]>().mockResolvedValue(user),
			createAccount: vi.fn<NonNullable<PortalPasskeyService["createAccount"]>>(),
		};
	}

	it.each([true, false])(
		"waits for a sign-in gesture with emailEnabled=%s",
		async (emailEnabled) => {
			const auth = service();
			const passkeyService = keys();
			const complete = vi.fn();
			render(
				<StrictMode>
					<PortalSignIn
						service={auth}
						passkeys={passkeyService}
						emailEnabled={emailEnabled}
						onAuthenticated={complete}
					/>
				</StrictMode>,
			);
			await act(async () => {});
			expect(passkeyService.signIn).not.toHaveBeenCalled();
			expect(screen.queryByRole("button", { name: "Create a new account" })).toBeNull();
			fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
			await waitFor(() => expect(complete).toHaveBeenCalledExactlyOnceWith(user));
			expect(passkeyService.createAccount).not.toHaveBeenCalled();
			expect(auth.createPasskey).not.toHaveBeenCalled();
		},
	);

	it.each(["NotAllowedError", "AbortError", "NotSupportedError", "NetworkError"])(
		"never creates after sign-in %s and retries normal sign-in",
		async (name) => {
			const passkeyService = keys();
			passkeyService.signIn.mockRejectedValueOnce(new DOMException("Sign-in interrupted", name));
			const complete = vi.fn();
			render(
				<PortalSignIn service={service()} passkeys={passkeyService} onAuthenticated={complete} />,
			);
			fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
			await screen.findByRole("alert");
			expect(passkeyService.createAccount).not.toHaveBeenCalled();
			fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
			await waitFor(() => expect(complete).toHaveBeenCalledExactlyOnceWith(user));
			expect(passkeyService.signIn).toHaveBeenCalledTimes(2);
			expect(passkeyService.createAccount).not.toHaveBeenCalled();
		},
	);

	it("recovers the enrolled email passkey without creating another credential", async () => {
		const auth = service();
		const resume = vi.fn(async (_input: { signal: AbortSignal }) => user);
		resume.mockRejectedValueOnce(new Error("Wallet confirmation is unavailable."));
		auth.createPasskey.mockRejectedValueOnce(
			new AccountPasskeyWalletPendingError("retained-key", user, resume),
		);
		const complete = vi.fn();
		render(<PortalSignIn service={auth} passkeys={keys()} onAuthenticated={complete} />);
		await enterEmail();
		enterCode();
		fireEvent.click(await screen.findByRole("button", { name: "Finish wallet setup" }));
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Wallet confirmation is unavailable",
		);
		fireEvent.click(screen.getByRole("button", { name: "Finish wallet setup" }));
		await waitFor(() => expect(complete).toHaveBeenCalledExactlyOnceWith(user));
		expect(resume).toHaveBeenCalledTimes(2);
		expect(auth.createPasskey).toHaveBeenCalledOnce();
	});

	it("ignores sign-in account confirmation after unmount", async () => {
		const auth = service();
		const confirmation = deferred<typeof user | null>();
		auth.getSession.mockReturnValueOnce(confirmation.promise);
		const complete = vi.fn();
		const view = render(
			<PortalSignIn service={auth} passkeys={keys()} onAuthenticated={complete} />,
		);
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		await waitFor(() => expect(auth.getSession).toHaveBeenCalledOnce());
		view.unmount();
		await act(async () => confirmation.resolve(user));
		expect(complete).not.toHaveBeenCalled();
	});
});
