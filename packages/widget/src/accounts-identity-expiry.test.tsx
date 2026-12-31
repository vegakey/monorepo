import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VegakeyAccountSurface } from "./accounts";
import { VegakeyEmailSignIn, type EmailAuthAdapter, type VegakeyEmailUser } from "./accounts-email";
import type { VegakeySignInApprovalHandler } from "./accounts-sign-in-approval";

vi.mock("skullet/react", () => ({
	SkulletProvider: ({ children }: { children: ReactNode }) => children,
	Skeleton: ({ children }: { children: ReactNode }) => children,
}));

const now = 1_800_000_000_000;
const user = {
	id: "cookie-account",
	email: "person@example.test",
	name: "Person",
	sessionExpiresAt: now + 1000,
};
function adapter(identity: VegakeyEmailUser | null = user): EmailAuthAdapter {
	return {
		verificationMode: "sign-in",
		start: vi.fn(async () => ({ next: "verification" as const })),
		verify: vi.fn(async () => {}),
		password: vi.fn(async () => {}),
		getSession: vi.fn(async () => identity),
		getSessionSnapshot: vi.fn(() => identity),
		signInWithPasskey: vi.fn(async () => user),
	};
}
beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(now);
});
afterEach(() => vi.useRealTimers());

describe("identity session expiry in the account surface", () => {
	it("withdraws review and aborts pending approval at the identity deadline", async () => {
		const auth = adapter();
		let finish!: () => void;
		const approve = vi.fn<VegakeySignInApprovalHandler>(
			() =>
				new Promise<void>((resolve) => {
					finish = resolve;
				}),
		);
		const close = vi.fn();
		render(
			<VegakeyAccountSurface
				emailAuth={auth}
				requestedPermissions={[]}
				signInRequestKind="grant"
				onApproveSignIn={approve}
				onClose={close}
			/>,
		);
		await act(async () => {});
		fireEvent.click(screen.getByRole("button", { name: "Approve" }));
		await act(async () => {});
		expect(approve).toHaveBeenCalledOnce();
		const signal = approve.mock.calls[0]![1] as AbortSignal;
		act(() => vi.advanceTimersByTime(1000));
		expect(signal.aborted).toBe(true);
		expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
		expect(screen.getByRole("button", { name: "Continue with passkey" })).toBeVisible();
		await act(async () => finish());
		expect(close).not.toHaveBeenCalled();
		expect(screen.queryByText("Request approved.")).toBeNull();
	});

	it("rejects passkey authentication that completes after its session expires", async () => {
		const auth = adapter(null);
		let finish!: (identity: VegakeyEmailUser) => void;
		auth.signInWithPasskey = vi.fn(
			() =>
				new Promise<VegakeyEmailUser>((resolve) => {
					finish = resolve;
				}),
		);
		const complete = vi.fn();
		render(
			<VegakeyAccountSurface emailAuth={auth} emailEnabled={false} onAuthenticated={complete} />,
		);
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		vi.setSystemTime(user.sessionExpiresAt);
		await act(async () => finish(user));
		expect(complete).not.toHaveBeenCalled();
		expect(screen.getByRole("alert")).toHaveTextContent("could not be confirmed");
	});

	it("returns a retained email sign-in form to the identifier when identity expires", async () => {
		const auth = adapter();
		auth.hasPasskey = vi.fn(async () => true);
		const complete = vi.fn();
		render(<VegakeyEmailSignIn adapter={auth} onAuthenticated={complete} />);
		fireEvent.change(screen.getByRole("textbox", { name: "Email address" }), {
			target: { value: user.email },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue with email" }));
		await act(async () => {});
		fireEvent.change(screen.getByLabelText("Digit 1"), { target: { value: "123456" } });
		await act(async () => {});
		expect(screen.getByRole("status")).toHaveTextContent("Signed in as");
		expect(complete).toHaveBeenCalledOnce();
		act(() => vi.advanceTimersByTime(1000));
		expect(screen.queryByText(/Signed in as/)).toBeNull();
		expect(screen.getByRole("textbox", { name: "Email address" })).toBeVisible();
		expect(screen.getByRole("alert")).toHaveTextContent("session expired");
		expect(complete).toHaveBeenCalledOnce();
	});

	it("retires success feedback when identity expires and permits a fresh sign-in", async () => {
		const first = { ...user, sessionExpiresAt: now + 500 };
		const next = { ...user, sessionExpiresAt: now + 120_000 };
		const auth = adapter(null);
		vi.mocked(auth.signInWithPasskey!).mockResolvedValueOnce(first).mockResolvedValueOnce(next);
		const complete = vi.fn();
		render(
			<VegakeyAccountSurface emailAuth={auth} emailEnabled={false} onAuthenticated={complete} />,
		);
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		await act(async () => {});
		expect(screen.getByRole("status")).toHaveTextContent("Success");
		act(() => vi.advanceTimersByTime(500));
		expect(complete).not.toHaveBeenCalled();
		expect(screen.getByRole("button", { name: "Continue with passkey" })).toBeEnabled();
		fireEvent.click(screen.getByRole("button", { name: "Continue with passkey" }));
		await act(async () => {});
		act(() => vi.advanceTimersByTime(60_000));
		expect(complete).toHaveBeenCalledExactlyOnceWith(next);
	});
});
