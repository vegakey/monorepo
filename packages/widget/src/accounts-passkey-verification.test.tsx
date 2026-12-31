import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type {
	VegakeyAccountClient,
	VegakeyAccountSession,
	VegakeyAccountState,
} from "@vegakey/sdk";
import type { ReactNode } from "react";
import { AccountPasskeyVerification } from "./accounts-passkey-verification";
import { VegakeyAccountSurface } from "./accounts";

vi.mock("skullet/react", () => ({
	SkulletProvider: ({ children }: { children: ReactNode }) => children,
	Skeleton: ({ children }: { children: ReactNode }) => children,
}));

function providerClient(sessionId: string) {
	const session: VegakeyAccountSession = {
		id: sessionId,
		expiresAt: 4_000_000_000_000,
		account: { id: "account", address: "11111111111111111111111111111111", chain: "solana:devnet" },
	};
	let state: VegakeyAccountState = { status: "signed-in", session };
	const listeners = new Set<() => void>();
	const client: VegakeyAccountClient = {
		getState: () => state,
		resetError: vi.fn(),
		restore: vi.fn(async () => state.session),
		subscribe: (listener) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		signIn: vi.fn(async () => session),
		createAccount: vi.fn(async () => session),
		signOut: vi.fn(async () => {}),
		close: vi.fn(),
		listAgentGrants: vi.fn(async () => []),
		grantAgentAccess: vi.fn(),
		revokeAgentAccess: vi.fn(),
	};
	return {
		client,
		replaceSession: () => {
			state = { status: "signed-in", session: { ...session, id: `${sessionId}-replacement` } };
			for (const listener of listeners) listener();
		},
	};
}

function deferred() {
	let resolve!: () => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<void>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

describe("account passkey verification", () => {
	it.each(["client", "session"] as const)(
		"aborts a replaced provider %s even with the same verification callback",
		async (owner) => {
			const first = deferred();
			const second = deferred();
			const verify = vi
				.fn((_signal: AbortSignal) => first.promise)
				.mockImplementationOnce(() => first.promise)
				.mockImplementationOnce(() => second.promise);
			const previous = providerClient("session");
			const { rerender } = render(
				<VegakeyAccountSurface client={previous.client} mode="account" onVerifyPasskey={verify} />,
			);
			fireEvent.click(screen.getByRole("button", { name: "Verify passkey" }));
			if (owner === "client") {
				const successor = providerClient("session");
				rerender(
					<VegakeyAccountSurface
						client={successor.client}
						mode="account"
						onVerifyPasskey={verify}
					/>,
				);
			} else act(() => previous.replaceSession());
			expect(verify.mock.calls[0]![0].aborted).toBe(true);
			fireEvent.click(screen.getByRole("button", { name: "Verify passkey" }));
			await act(async () => first.resolve());
			expect(screen.getByText("Not verified")).toBeVisible();
			expect(screen.getByRole("button", { name: "Verifying passkey…" })).toBeDisabled();
			await act(async () => second.resolve());
			expect(screen.getByText("Verified on this device")).toBeVisible();
			expect(previous.client.signIn).not.toHaveBeenCalled();
			expect(previous.client.createAccount).not.toHaveBeenCalled();
			expect(previous.client.grantAgentAccess).not.toHaveBeenCalled();
		},
	);

	it("describes the known binding without inventing a verification action", () => {
		const { rerender } = render(<AccountPasskeyVerification />);
		expect(screen.getByRole("status")).toHaveTextContent("Not linked");
		expect(screen.queryByRole("button")).not.toBeInTheDocument();
		rerender(<AccountPasskeyVerification providerSession />);
		expect(screen.getByRole("status")).toHaveTextContent("Used to sign in");
		expect(screen.queryByRole("button")).not.toBeInTheDocument();
	});

	it("locks synchronously and reports proof only after the host succeeds", async () => {
		const work = deferred();
		const verify = vi.fn((_signal: AbortSignal) => work.promise);
		render(<AccountPasskeyVerification onVerify={verify} />);
		const button = screen.getByRole("button", { name: "Verify passkey" });
		act(() => {
			button.click();
			button.click();
		});
		expect(verify).toHaveBeenCalledTimes(1);
		expect(verify.mock.calls[0]![0].aborted).toBe(false);
		expect(screen.getByRole("status")).toHaveTextContent("Not verified");
		expect(screen.getByRole("button", { name: "Verifying passkey…" })).toBeDisabled();
		await act(async () => work.resolve());
		expect(screen.getByRole("status")).toHaveTextContent("Verified on this device");
		expect(screen.getByRole("button", { name: "Verify passkey" })).toBeEnabled();
	});

	it.each([
		new Error("Signature verification failed."),
		new DOMException("Cancelled", "AbortError"),
	])("keeps failure or cancellation retryable: %s", async (cause) => {
		const verify = vi.fn().mockRejectedValueOnce(cause).mockResolvedValueOnce(undefined);
		render(<AccountPasskeyVerification onVerify={verify} />);
		fireEvent.click(screen.getByRole("button", { name: "Verify passkey" }));
		expect(await screen.findByRole("alert")).toHaveTextContent(cause.message);
		expect(screen.getByRole("status")).toHaveTextContent("Not verified");
		fireEvent.click(screen.getByRole("button", { name: "Verify passkey" }));
		await act(async () => {});
		expect(verify).toHaveBeenCalledTimes(2);
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(screen.getByRole("status")).toHaveTextContent("Verified on this device");
	});

	it("aborts on unmount and ignores a host that resolves after closing", async () => {
		const work = deferred();
		const verify = vi.fn((_signal: AbortSignal) => work.promise);
		const { unmount } = render(<AccountPasskeyVerification onVerify={verify} />);
		fireEvent.click(screen.getByRole("button", { name: "Verify passkey" }));
		unmount();
		expect(verify.mock.calls[0]![0].aborted).toBe(true);
		await act(async () => work.resolve());
		expect(screen.queryByRole("status")).not.toBeInTheDocument();
	});

	it.each(["resolve", "reject"] as const)(
		"aborts a replaced owner and prevents its late %s from affecting the successor",
		async (completion) => {
			const first = deferred();
			const second = deferred();
			const previous = vi.fn((_signal: AbortSignal) => first.promise);
			const successor = vi.fn((_signal: AbortSignal) => second.promise);
			const { rerender } = render(<AccountPasskeyVerification onVerify={previous} />);
			fireEvent.click(screen.getByRole("button", { name: "Verify passkey" }));
			rerender(<AccountPasskeyVerification onVerify={successor} />);
			expect(previous.mock.calls[0]![0].aborted).toBe(true);
			expect(screen.getByRole("status")).toHaveTextContent("Not verified");
			fireEvent.click(screen.getByRole("button", { name: "Verify passkey" }));
			await act(async () => {
				if (completion === "resolve") first.resolve();
				else first.reject(new Error("Old owner failed"));
			});
			expect(screen.queryByRole("alert")).not.toBeInTheDocument();
			expect(screen.getByRole("status")).toHaveTextContent("Not verified");
			expect(screen.getByRole("button", { name: "Verifying passkey…" })).toBeDisabled();
			expect(successor.mock.calls[0]![0].aborted).toBe(false);
			await act(async () => second.resolve());
			expect(screen.getByRole("status")).toHaveTextContent("Verified on this device");
		},
	);

	it("discards completed proof when the callback owner changes, including when it returns", async () => {
		const previous = vi.fn(async () => {});
		const successor = vi.fn(async () => {});
		const { rerender } = render(<AccountPasskeyVerification onVerify={previous} />);
		fireEvent.click(screen.getByRole("button", { name: "Verify passkey" }));
		await act(async () => {});
		expect(screen.getByRole("status")).toHaveTextContent("Verified on this device");
		rerender(<AccountPasskeyVerification onVerify={successor} />);
		expect(screen.getByRole("status")).toHaveTextContent("Not verified");
		rerender(<AccountPasskeyVerification onVerify={previous} />);
		expect(screen.getByRole("status")).toHaveTextContent("Not verified");
	});

	it.each(["resolve", "reject"] as const)(
		"aborts when disabled and permits a fresh retry despite a late %s",
		async (completion) => {
			const first = deferred();
			const second = deferred();
			const verify = vi
				.fn((_signal: AbortSignal) => first.promise)
				.mockImplementationOnce(() => first.promise)
				.mockImplementationOnce(() => second.promise);
			const { rerender } = render(<AccountPasskeyVerification onVerify={verify} />);
			fireEvent.click(screen.getByRole("button", { name: "Verify passkey" }));
			rerender(<AccountPasskeyVerification onVerify={verify} disabled />);
			expect(verify.mock.calls[0]![0].aborted).toBe(true);
			expect(screen.getByRole("button", { name: "Verify passkey" })).toBeDisabled();
			rerender(<AccountPasskeyVerification onVerify={verify} disabled={false} />);
			fireEvent.click(screen.getByRole("button", { name: "Verify passkey" }));
			await act(async () => {
				if (completion === "resolve") first.resolve();
				else first.reject(new Error("Cancelled owner"));
			});
			expect(screen.queryByRole("alert")).not.toBeInTheDocument();
			expect(screen.getByRole("button", { name: "Verifying passkey…" })).toBeDisabled();
			await act(async () => second.resolve());
			expect(screen.getByRole("status")).toHaveTextContent("Verified on this device");
		},
	);
});
