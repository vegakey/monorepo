import { Profiler } from "react";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AccountPasskeyWalletPendingError } from "./email-passkey";
import { createAccountWalletService } from "./account-wallet";
import { VegakeyEmailSignIn, type EmailAuthAdapter } from "./accounts-email";
import { useEmailSignIn } from "./use-email-sign-in";

function adapter(): EmailAuthAdapter {
	return {
		start: vi.fn(async () => ({ next: "password" as const })),
		verify: vi.fn(async () => {}),
		password: vi.fn(async () => {}),
		getSession: vi.fn(async () => ({ email: "person@example.test", name: "Person" })),
	};
}
async function enterEmail() {
	fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
		target: { value: "Person@Example.Test" },
	});
	fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
	await screen.findByLabelText("Password");
}
function submitPassword() {
	fireEvent.change(screen.getByLabelText("Password"), { target: { value: "correct-password" } });
	fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
}
async function verifyEmail() {
	fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
		target: { value: "person@example.test" },
	});
	fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
	await screen.findByLabelText("Digit 1");
	fireEvent.change(screen.getByLabelText("Digit 1"), { target: { value: "123456" } });
}
describe("email sign-in", () => {
	it("moves directly from pending email entry to the code without an idle form commit", async () => {
		const auth = adapter();
		let finish!: (value: { next: "verification" }) => void;
		vi.mocked(auth.start).mockReturnValue(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		let started = false;
		let idleCommits = 0;
		render(
			<Profiler
				id="email"
				onRender={() => {
					const button = screen.queryByRole("button", { name: "Continue with email" });
					if (started && button && !button.hasAttribute("disabled")) idleCommits += 1;
				}}
			>
				<VegakeyEmailSignIn adapter={auth} />
			</Profiler>,
		);
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: "person@example.test" },
		});
		started = true;
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		expect(screen.getByRole("button", { name: "Sending…" })).toBeDisabled();
		await act(async () => {
			finish({ next: "verification" });
		});
		expect(screen.getByLabelText("Digit 1")).toBeEnabled();
		expect(idleCommits).toBe(0);
	});
	function enrollmentAdapter() {
		return {
			...adapter(),
			verificationMode: "sign-in" as const,
			start: vi.fn(async () => ({ next: "verification" as const })),
			hasPasskey: vi.fn<NonNullable<EmailAuthAdapter["hasPasskey"]>>().mockResolvedValue(false),
			createPasskey: vi.fn(async () => {}),
		};
	}
	it.each([false, true])(
		"waits for host readiness after enrollment=%s before completing",
		async (enrolled) => {
			const auth = {
				...enrollmentAdapter(),
				prepareSignIn: vi.fn<NonNullable<EmailAuthAdapter["prepareSignIn"]>>(),
			};
			auth.hasPasskey.mockResolvedValue(enrolled);
			let finish!: () => void;
			auth.prepareSignIn.mockReturnValue(
				new Promise<void>((resolve) => {
					finish = resolve;
				}),
			);
			const complete = vi.fn();
			render(<VegakeyEmailSignIn adapter={auth} onAuthenticated={complete} />);
			await verifyEmail();
			await waitFor(() => expect(auth.prepareSignIn).toHaveBeenCalledOnce());
			expect(screen.getByRole("status")).toHaveTextContent("Setting up your wallet…");
			expect(screen.queryByLabelText("Digit 1")).toBeNull();
			expect(screen.queryByRole("button", { name: /Finish|Try again|Create passkey/ })).toBeNull();
			expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
			expect(auth.createPasskey).toHaveBeenCalledTimes(enrolled ? 0 : 1);
			expect(auth.prepareSignIn).toHaveBeenCalledWith({
				signal: expect.any(AbortSignal),
				expectedIdentity: { email: "person@example.test", name: "Person" },
			});
			expect(complete).not.toHaveBeenCalled();
			await act(async () => finish());
			await screen.findByText("Signed in as person@example.test.");
			expect(complete).toHaveBeenCalledOnce();
		},
	);
	it("retries failed readiness for an existing key without registering another", async () => {
		const auth = { ...enrollmentAdapter(), prepareSignIn: vi.fn(async () => {}) };
		auth.hasPasskey.mockResolvedValue(true);
		auth.prepareSignIn.mockRejectedValueOnce(new Error("Wallet setup unavailable."));
		const complete = vi.fn();
		render(<VegakeyEmailSignIn adapter={auth} onAuthenticated={complete} />);
		await verifyEmail();
		expect(await screen.findByRole("alert")).toHaveTextContent("Wallet setup unavailable");
		expect(auth.prepareSignIn).toHaveBeenCalledOnce();
		expect(complete).not.toHaveBeenCalled();
		expect(screen.getByRole("heading", { name: "Wallet setup couldn't complete" })).toBeVisible();
		expect(screen.queryByText(/Finish wallet setup/i)).toBeNull();
		expect(screen.queryByLabelText("Digit 1")).toBeNull();
		expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		await screen.findByText("Signed in as person@example.test.");
		expect(auth.prepareSignIn).toHaveBeenCalledTimes(2);
		expect(auth.createPasskey).not.toHaveBeenCalled();
		expect(complete).toHaveBeenCalledOnce();
	});
	it.each([false, true])(
		"automatically completes after an RPC status failure with saved enrollment=%s",
		async (enrolled) => {
			const user = { id: "account", email: "person@example.test", name: "Person" };
			let finish!: (response: Response) => void;
			const ready = new Promise<Response>((resolve) => {
				finish = resolve;
			});
			const fetcher = vi
				.fn<(url: string, init?: RequestInit) => Promise<Response>>()
				.mockResolvedValueOnce(
					Response.json(
						{
							error: {
								code: "wallet_rpc_unavailable",
								message: "RPC rate limited",
								retryable: true,
							},
						},
						{ status: 429 },
					),
				)
				.mockReturnValueOnce(ready);
			const service = createAccountWalletService(fetcher);
			const auth = {
				...enrollmentAdapter(),
				prepareSignIn: vi.fn(
					async (input: Parameters<NonNullable<EmailAuthAdapter["prepareSignIn"]>>[0]) => {
						if (!(await service.getWallet(input))) throw new Error("Wallet is not ready.");
					},
				),
			};
			auth.hasPasskey.mockResolvedValue(enrolled);
			vi.mocked(auth.getSession).mockResolvedValue(user);
			const complete = vi.fn();
			render(<VegakeyEmailSignIn adapter={auth} onAuthenticated={complete} />);
			await verifyEmail();
			await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
			expect(screen.getByRole("status")).toHaveTextContent("Setting up your wallet…");
			expect(screen.queryByLabelText("Digit 1")).toBeNull();
			expect(screen.queryByRole("alert")).toBeNull();
			expect(screen.queryByRole("button", { name: /Finish|Try again|Create passkey/ })).toBeNull();
			expect(complete).not.toHaveBeenCalled();
			await act(async () =>
				finish(
					Response.json({
						status: "ready",
						wallet: {
							accountId: user.id,
							passkeyId: "root-row",
							credentialId: "saved-key",
							programAddress: "program",
							walletAddress: "state",
							address: "vault",
							genesisHash: "genesis",
							network: "devnet",
							rpId: "account.example.test",
							origins: ["https://account.example.test"],
						},
					}),
				),
			);
			await screen.findByText("Signed in as person@example.test.");
			expect(auth.verify).toHaveBeenCalledOnce();
			expect(auth.createPasskey).toHaveBeenCalledTimes(enrolled ? 0 : 1);
			expect(auth.prepareSignIn).toHaveBeenCalledOnce();
			expect(fetcher.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
			expect(complete).toHaveBeenCalledExactlyOnceWith(user);
		},
	);
	it.each([false, true])(
		"retries readiness after new enrollment without recreating a key (inventory=%s)",
		async (inventory) => {
			const auth = {
				...enrollmentAdapter(),
				prepareSignIn: vi.fn(async () => {}),
			};
			const emailAuth: EmailAuthAdapter = { ...auth };
			if (!inventory) delete emailAuth.hasPasskey;
			auth.prepareSignIn.mockRejectedValueOnce(new Error("Wallet setup unavailable."));
			const complete = vi.fn();
			render(<VegakeyEmailSignIn adapter={emailAuth} onAuthenticated={complete} />);
			await verifyEmail();
			expect(await screen.findByRole("alert")).toHaveTextContent("Wallet setup unavailable");
			expect(screen.queryByLabelText("Digit 1")).toBeNull();
			expect(screen.queryByRole("button", { name: /Finish|Create passkey/ })).toBeNull();
			fireEvent.click(screen.getByRole("button", { name: "Try again" }));
			await screen.findByText("Signed in as person@example.test.");
			expect(auth.verify).toHaveBeenCalledOnce();
			expect(auth.createPasskey).toHaveBeenCalledOnce();
			expect(auth.hasPasskey).toHaveBeenCalledTimes(inventory ? 1 : 0);
			expect(auth.prepareSignIn).toHaveBeenCalledTimes(2);
			expect(complete).toHaveBeenCalledOnce();
		},
	);
	it("shows automatic progress before enrollment wallet work starts", async () => {
		const auth = enrollmentAdapter();
		let finish!: () => void;
		auth.createPasskey.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					finish = resolve;
				}),
		);
		const complete = vi.fn();
		render(<VegakeyEmailSignIn adapter={auth} onAuthenticated={complete} />);
		await verifyEmail();
		await waitFor(() => expect(auth.createPasskey).toHaveBeenCalledOnce());
		expect(screen.getByRole("status")).toHaveTextContent("Setting up your wallet…");
		expect(screen.queryByLabelText("Digit 1")).toBeNull();
		expect(screen.queryByRole("button", { name: /Finish|Try again|Create passkey/ })).toBeNull();
		await act(async () => finish());
		await screen.findByText("Signed in as person@example.test.");
		expect(complete).toHaveBeenCalledOnce();
	});
	it("cancels automatic wallet setup and ignores its late completion", async () => {
		const auth = {
			...enrollmentAdapter(),
			prepareSignIn: vi.fn<NonNullable<EmailAuthAdapter["prepareSignIn"]>>(),
		};
		auth.hasPasskey.mockResolvedValue(true);
		let finish!: () => void;
		auth.prepareSignIn.mockReturnValue(
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
		);
		const complete = vi.fn();
		const pending = vi.fn();
		render(
			<VegakeyEmailSignIn adapter={auth} onAuthenticated={complete} onPendingChange={pending} />,
		);
		await verifyEmail();
		await waitFor(() => expect(auth.prepareSignIn).toHaveBeenCalledOnce());
		const signal = auth.prepareSignIn.mock.calls[0]![0].signal;
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(signal.aborted).toBe(true);
		expect(screen.getByRole("textbox", { name: "Email address" })).toBeEnabled();
		await act(async () => finish());
		expect(complete).not.toHaveBeenCalled();
		expect(pending).toHaveBeenLastCalledWith(false, "surface");
		expect(screen.queryByRole("alert")).toBeNull();
	});
	it("rechecks identity after host preparation", async () => {
		const auth = { ...enrollmentAdapter(), prepareSignIn: vi.fn(async () => {}) };
		auth.hasPasskey.mockResolvedValue(true);
		auth.prepareSignIn.mockImplementationOnce(async () => {
			vi.mocked(auth.getSession).mockResolvedValue({ email: "other@example.test", name: "Other" });
		});
		const complete = vi.fn();
		render(<VegakeyEmailSignIn adapter={auth} onAuthenticated={complete} />);
		await verifyEmail();
		expect(await screen.findByRole("alert")).toHaveTextContent("could not be confirmed");
		expect(complete).not.toHaveBeenCalled();
	});
	it("aborts host preparation on unmount and ignores late readiness", async () => {
		const auth = {
			...enrollmentAdapter(),
			prepareSignIn: vi.fn<NonNullable<EmailAuthAdapter["prepareSignIn"]>>(),
		};
		auth.hasPasskey.mockResolvedValue(true);
		let finish!: () => void;
		auth.prepareSignIn.mockReturnValue(
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
		);
		const complete = vi.fn();
		const view = render(<VegakeyEmailSignIn adapter={auth} onAuthenticated={complete} />);
		await verifyEmail();
		await waitFor(() => expect(auth.prepareSignIn).toHaveBeenCalledOnce());
		const signal = auth.prepareSignIn.mock.calls[0]![0].signal;
		view.unmount();
		expect(signal.aborted).toBe(true);
		await act(async () => finish());
		expect(complete).not.toHaveBeenCalled();
	});
	it("hides optional dismissal when the host requires a passkey", async () => {
		const auth = { ...enrollmentAdapter(), passkeyRequired: true };
		auth.createPasskey.mockRejectedValueOnce(new DOMException("Cancelled", "NotAllowedError"));
		const complete = vi.fn();
		render(<VegakeyEmailSignIn adapter={auth} onAuthenticated={complete} />);
		await verifyEmail();
		await screen.findByRole("alert");
		expect(screen.getByRole("button", { name: "Create passkey" })).toBeEnabled();
		expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
		expect(complete).not.toHaveBeenCalled();
	});
	it("guards direct skip requests when passkey setup is required", async () => {
		const auth = { ...adapter(), passkeyRequired: true };
		const complete = vi.fn();
		const { result } = renderHook(() =>
			useEmailSignIn({ adapter: auth, onAuthenticated: complete }),
		);
		await act(async () => {
			await result.current.skipPasskey();
		});
		expect(auth.getSession).not.toHaveBeenCalled();
		expect(complete).not.toHaveBeenCalled();
	});
	it("resumes the saved credential wallet after enrollment fails without creating or skipping", async () => {
		const auth = { ...enrollmentAdapter(), prepareSignIn: vi.fn(async () => {}) };
		const user = { email: "person@example.test", name: "Person" };
		const resume = vi.fn(async (_input: { signal: AbortSignal }) => user);
		resume.mockRejectedValueOnce(new Error("Wallet confirmation is unavailable."));
		auth.createPasskey.mockRejectedValueOnce(
			new AccountPasskeyWalletPendingError("saved-key", user, resume),
		);
		const complete = vi.fn();
		render(<VegakeyEmailSignIn adapter={auth} onAuthenticated={complete} />);
		await verifyEmail();
		expect(await screen.findByRole("alert")).toHaveTextContent("Your passkey is saved");
		expect(screen.queryByText(/Finish wallet setup/i)).toBeNull();
		expect(screen.queryByLabelText("Digit 1")).toBeNull();
		expect(screen.queryByRole("button", { name: "Create passkey" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
		expect(complete).not.toHaveBeenCalled();
		expect(resume).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		await waitFor(() =>
			expect(screen.getByRole("alert")).toHaveTextContent("Wallet confirmation is unavailable"),
		);
		expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		await screen.findByText("Signed in as person@example.test.");
		expect(resume).toHaveBeenCalledTimes(2);
		expect(resume).toHaveBeenCalledWith({ signal: expect.any(AbortSignal) });
		expect(auth.createPasskey).toHaveBeenCalledOnce();
		expect(auth.hasPasskey).toHaveBeenCalledOnce();
		expect(auth.verify).toHaveBeenCalledOnce();
		expect(complete).toHaveBeenCalledExactlyOnceWith(user);
		expect(auth.prepareSignIn).toHaveBeenCalledOnce();
	});
	it("does not resume a completed credential again after host preparation fails", async () => {
		const auth = { ...enrollmentAdapter(), prepareSignIn: vi.fn(async () => {}) };
		const user = { email: "person@example.test", name: "Person" };
		const resume = vi.fn(async () => user);
		auth.createPasskey.mockRejectedValueOnce(
			new AccountPasskeyWalletPendingError("saved-key", user, resume),
		);
		auth.prepareSignIn.mockRejectedValueOnce(new Error("Host setup unavailable."));
		render(<VegakeyEmailSignIn adapter={auth} />);
		await verifyEmail();
		await screen.findByRole("alert");
		expect(resume).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("Host setup unavailable");
		expect(resume).toHaveBeenCalledOnce();
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		await screen.findByText("Signed in as person@example.test.");
		expect(resume).toHaveBeenCalledOnce();
		expect(auth.createPasskey).toHaveBeenCalledOnce();
		expect(auth.prepareSignIn).toHaveBeenCalledTimes(2);
	});
	it.each([false, true])(
		"checks saved enrollment (%s) before creating a first passkey",
		async (enrolled) => {
			const auth = enrollmentAdapter();
			auth.hasPasskey.mockResolvedValue(enrolled);
			const complete = vi.fn();
			render(<VegakeyEmailSignIn adapter={auth} onAuthenticated={complete} />);
			await verifyEmail();
			await screen.findByText("Signed in as person@example.test.");
			expect(auth.hasPasskey).toHaveBeenCalledWith({
				signal: expect.any(AbortSignal),
				expectedIdentity: { email: "person@example.test", name: "Person" },
			});
			expect(auth.createPasskey).toHaveBeenCalledTimes(enrolled ? 0 : 1);
			expect(complete).toHaveBeenCalledOnce();
		},
	);
	it.each(["retry", "skip"])("keeps failed inventory recoverable through %s", async (action) => {
		const auth = enrollmentAdapter();
		auth.hasPasskey.mockRejectedValueOnce(new Error("Saved passkeys could not be checked."));
		const complete = vi.fn();
		render(<VegakeyEmailSignIn adapter={auth} onAuthenticated={complete} />);
		await verifyEmail();
		expect(await screen.findByRole("alert")).toHaveTextContent("could not be checked");
		expect(auth.createPasskey).not.toHaveBeenCalled();
		expect(complete).not.toHaveBeenCalled();
		if (action === "retry") auth.hasPasskey.mockResolvedValue(true);
		fireEvent.click(
			screen.getByRole("button", { name: action === "retry" ? "Create passkey" : "Not now" }),
		);
		await screen.findByText("Signed in as person@example.test.");
		expect(auth.hasPasskey).toHaveBeenCalledTimes(action === "retry" ? 2 : 1);
		expect(auth.createPasskey).not.toHaveBeenCalled();
		expect(complete).toHaveBeenCalledOnce();
	});
	it("rejects an account change after inventory and before optional creation", async () => {
		const auth = enrollmentAdapter();
		vi.mocked(auth.getSession).mockResolvedValueOnce({
			email: "person@example.test",
			name: "Person",
		});
		vi.mocked(auth.getSession).mockResolvedValue({ email: "other@example.test", name: "Other" });
		const complete = vi.fn();
		render(<VegakeyEmailSignIn adapter={auth} onAuthenticated={complete} />);
		await verifyEmail();
		expect(await screen.findByRole("alert")).toHaveTextContent("could not be confirmed");
		expect(auth.createPasskey).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Not now" }));
		await waitFor(() => expect(auth.getSession).toHaveBeenCalledTimes(3));
		expect(complete).not.toHaveBeenCalled();
	});
	it("aborts inventory on unmount and ignores a late empty result", async () => {
		const auth = enrollmentAdapter();
		let finish!: (value: boolean) => void;
		auth.hasPasskey.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		const complete = vi.fn();
		const view = render(<VegakeyEmailSignIn adapter={auth} onAuthenticated={complete} />);
		await verifyEmail();
		await waitFor(() => expect(auth.hasPasskey).toHaveBeenCalledOnce());
		const signal = auth.hasPasskey.mock.calls[0]![0].signal;
		view.unmount();
		expect(signal.aborted).toBe(true);
		await act(async () => finish(false));
		expect(auth.createPasskey).not.toHaveBeenCalled();
		expect(complete).not.toHaveBeenCalled();
	});
	it("verifies email before automatically creating an account passkey", async () => {
		const auth = {
			...adapter(),
			verificationMode: "sign-in" as const,
			createPasskey: vi.fn(async (_input: { signal: AbortSignal }) => {}),
		};
		vi.mocked(auth.start).mockResolvedValue({ next: "verification" });
		const complete = vi.fn();
		render(<VegakeyEmailSignIn adapter={auth} onAuthenticated={complete} />);
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: "Person@Example.Test" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		await screen.findByRole("heading", { name: "Check your email" });
		expect(auth.createPasskey).not.toHaveBeenCalled();
		fireEvent.change(screen.getByLabelText("Digit 1"), { target: { value: "123456" } });
		await screen.findByText("Signed in as person@example.test.");
		expect(auth.verify).toHaveBeenCalledWith({ email: "person@example.test", otp: "123456" });
		expect(auth.createPasskey).toHaveBeenCalledOnce();
		expect(auth.getSession).toHaveBeenCalledTimes(2);
		expect(auth.password).not.toHaveBeenCalled();
		expect(complete).toHaveBeenCalledWith({ email: "person@example.test", name: "Person" });
	});
	it("never registers a passkey for a rejected code or a different cookie account", async () => {
		const auth = {
			...adapter(),
			verificationMode: "sign-in" as const,
			createPasskey: vi.fn(async () => {}),
		};
		vi.mocked(auth.start).mockResolvedValue({ next: "verification" });
		vi.mocked(auth.verify).mockRejectedValueOnce(new Error("Code was not accepted."));
		vi.mocked(auth.getSession).mockResolvedValue({ email: "other@example.test", name: "Other" });
		const complete = vi.fn();
		render(<VegakeyEmailSignIn adapter={auth} onAuthenticated={complete} />);
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: "person@example.test" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		await screen.findByLabelText("Digit 1");
		fireEvent.change(screen.getByLabelText("Digit 1"), { target: { value: "123456" } });
		expect(await screen.findByRole("alert")).toHaveTextContent("Code was not accepted");
		expect(auth.getSession).not.toHaveBeenCalled();
		fireEvent.change(screen.getByLabelText("Digit 1"), { target: { value: "654321" } });
		await waitFor(() =>
			expect(screen.getByRole("alert")).toHaveTextContent("could not be confirmed"),
		);
		expect(auth.createPasskey).not.toHaveBeenCalled();
		expect(complete).not.toHaveBeenCalled();
	});
	it("keeps email sign-in recoverable when passkey creation is cancelled", async () => {
		const auth = {
			...adapter(),
			verificationMode: "sign-in" as const,
			createPasskey: vi.fn(async () => {
				throw new DOMException("Passkey creation was cancelled.", "NotAllowedError");
			}),
		};
		vi.mocked(auth.start).mockResolvedValue({ next: "verification" });
		const complete = vi.fn();
		render(<VegakeyEmailSignIn adapter={auth} onAuthenticated={complete} />);
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: "person@example.test" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		await screen.findByLabelText("Digit 1");
		fireEvent.change(screen.getByLabelText("Digit 1"), { target: { value: "123456" } });
		expect(await screen.findByRole("alert")).toHaveTextContent("cancelled");
		expect(screen.getByRole("button", { name: "Create passkey" })).toBeEnabled();
		expect(complete).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Not now" }));
		await screen.findByText("Signed in as person@example.test.");
		expect(complete).toHaveBeenCalledOnce();
	});
	it("aborts the native prompt on unmount and ignores its late completion", async () => {
		let finish!: () => void;
		let promptSignal!: AbortSignal;
		const auth = {
			...adapter(),
			verificationMode: "sign-in" as const,
			createPasskey: vi.fn(({ signal }: { signal: AbortSignal }) => {
				promptSignal = signal;
				return new Promise<void>((resolve) => {
					finish = resolve;
				});
			}),
		};
		vi.mocked(auth.start).mockResolvedValue({ next: "verification" });
		const complete = vi.fn();
		const view = render(<VegakeyEmailSignIn adapter={auth} onAuthenticated={complete} />);
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: "person@example.test" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		await screen.findByLabelText("Digit 1");
		fireEvent.change(screen.getByLabelText("Digit 1"), { target: { value: "123456" } });
		await waitFor(() => expect(auth.createPasskey).toHaveBeenCalledOnce());
		view.unmount();
		expect(promptSignal.aborted).toBe(true);
		await act(async () => finish());
		expect(auth.getSession).toHaveBeenCalledOnce();
		expect(complete).not.toHaveBeenCalled();
	});
	it("unblocks a replacement adapter and ignores the old request", async () => {
		const original = adapter();
		const replacement = adapter();
		let finishOriginal!: (value: { next: "verification" }) => void;
		vi.mocked(original.start).mockReturnValue(
			new Promise((resolve) => {
				finishOriginal = resolve;
			}),
		);
		const view = render(<VegakeyEmailSignIn adapter={original} />);
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: "person@example.test" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		view.rerender(<VegakeyEmailSignIn adapter={replacement} />);
		expect(screen.getByRole("button", { name: "Continue with email" })).toBeEnabled();
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		await screen.findByLabelText("Password");
		await act(async () => {
			finishOriginal({ next: "verification" });
		});
		expect(replacement.start).toHaveBeenCalledWith({ email: "person@example.test" });
		expect(screen.getByLabelText("Password")).toBeEnabled();
		expect(screen.queryByRole("group", { name: "Verification code" })).toBeNull();
	});
	it("allows retry after re-enable while ignoring completion of the cancelled request", async () => {
		const auth = adapter();
		let first!: (value: { next: "verification" }) => void;
		let second!: (value: { next: "password" }) => void;
		vi.mocked(auth.start)
			.mockReturnValueOnce(
				new Promise((resolve) => {
					first = resolve;
				}),
			)
			.mockReturnValueOnce(
				new Promise((resolve) => {
					second = resolve;
				}),
			);
		const view = render(<VegakeyEmailSignIn adapter={auth} />);
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: "person@example.test" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		view.rerender(<VegakeyEmailSignIn adapter={auth} disabled />);
		view.rerender(<VegakeyEmailSignIn adapter={auth} />);
		expect(screen.getByRole("button", { name: "Continue with email" })).toBeEnabled();
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		await act(async () => {
			first({ next: "verification" });
		});
		expect(screen.getByRole("button", { name: "Sending…" })).toBeDisabled();
		expect(screen.queryByRole("group", { name: "Verification code" })).toBeNull();
		await act(async () => {
			second({ next: "password" });
		});
		expect(screen.getByLabelText("Password")).toBeEnabled();
	});
	it("verifies a new email before password creation and blocks early resends", async () => {
		const auth = adapter();
		vi.mocked(auth.start).mockResolvedValue({ next: "verification" });
		render(<VegakeyEmailSignIn adapter={auth} />);
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: "person@example.test" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		await screen.findByRole("group", { name: "Verification code" });
		expect(screen.getByRole("button", { name: "Resend in 30s" })).toBeDisabled();
		fireEvent.change(screen.getByLabelText("Digit 1"), { target: { value: "123456" } });
		await screen.findByLabelText("Password");
		expect(auth.verify).toHaveBeenCalledWith({ email: "person@example.test", otp: "123456" });
		fireEvent.change(screen.getByLabelText("Password"), { target: { value: "new-password" } });
		fireEvent.click(screen.getByRole("button", { name: "Create account" }));
		await screen.findByText("Signed in as person@example.test.");
		expect(auth.password).toHaveBeenCalledWith({
			email: "person@example.test",
			password: "new-password",
			mode: "create",
		});
	});
	it("rejects a different existing session", async () => {
		const auth = adapter();
		vi.mocked(auth.getSession).mockResolvedValue({ email: "other@example.test", name: "Other" });
		const complete = vi.fn();
		render(<VegakeyEmailSignIn adapter={auth} onAuthenticated={complete} />);
		await enterEmail();
		submitPassword();
		expect(await screen.findByRole("alert")).toHaveTextContent("could not be confirmed");
		expect(complete).not.toHaveBeenCalled();
	});
	it("requires a matching server session and clears secrets on retry", async () => {
		const auth = adapter();
		vi.mocked(auth.getSession).mockResolvedValueOnce(null);
		const complete = vi.fn();
		render(<VegakeyEmailSignIn adapter={auth} onAuthenticated={complete} />);
		await enterEmail();
		submitPassword();
		expect(await screen.findByRole("alert")).toHaveTextContent("could not be confirmed");
		expect(complete).not.toHaveBeenCalled();
		expect(screen.getByLabelText("Password")).toHaveValue("");
		submitPassword();
		expect(await screen.findByText("Signed in as person@example.test.")).toHaveTextContent(
			"Signed in as person@example.test",
		);
		expect(complete).toHaveBeenCalledWith({ email: "person@example.test", name: "Person" });
	});
	it("keeps failed passwords recoverable and returns to the email form", async () => {
		const auth = adapter();
		vi.mocked(auth.password).mockRejectedValueOnce(
			new Error("Email or password was not accepted."),
		);
		render(<VegakeyEmailSignIn adapter={auth} />);
		await enterEmail();
		submitPassword();
		expect(await screen.findByRole("alert")).toHaveTextContent("not accepted");
		expect(auth.getSession).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Back to email" }));
		expect(screen.getByRole("textbox", { name: "Email address" })).toHaveValue(
			"person@example.test",
		);
		expect(screen.queryByRole("alert")).toBeNull();
	});
	it("ignores an in-flight result after the host disables the flow", async () => {
		const auth = adapter();
		let resolve!: (value: { next: "password" }) => void;
		vi.mocked(auth.start).mockReturnValue(
			new Promise((done) => {
				resolve = done;
			}),
		);
		const view = render(<VegakeyEmailSignIn adapter={auth} />);
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: "person@example.test" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		view.rerender(<VegakeyEmailSignIn adapter={auth} disabled />);
		resolve({ next: "password" });
		await waitFor(() =>
			expect(screen.getByRole("textbox", { name: "Email address" })).toBeDisabled(),
		);
		expect(screen.queryByLabelText("Password")).toBeNull();
	});
});
