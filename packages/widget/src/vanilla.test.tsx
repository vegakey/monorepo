import { act, fireEvent, within } from "@testing-library/react";
import type { VegakeyAccountClient, VegakeyAccountState } from "@vegakey/sdk";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountVegakeyAccountButton, mountVegakeyAccountSurface } from "./vanilla";
import { VegakeyAccountPermission } from "./accounts-permissions";

// JSDOM cannot parse Skullet's @scope measurement CSS.
vi.mock("skullet/react", () => ({
	SkulletProvider: ({ children }: { children: ReactNode }) => children,
	Skeleton: ({ children }: { children: ReactNode }) => children,
}));

const mounts: { destroy(): void }[] = [];
afterEach(() => {
	act(() => {
		for (const mounted of mounts.splice(0)) mounted.destroy();
	});
	document.body.replaceChildren();
});

function target() {
	const element = document.createElement("div");
	element.id = "account-mount";
	document.body.append(element);
	return element;
}

function accountClient() {
	const state: VegakeyAccountState = { status: "signed-out", session: null };
	const unsubscribe = vi.fn();
	const client: VegakeyAccountClient = {
		getState: () => state,
		resetError: vi.fn(),
		restore: vi.fn(async () => state.session),
		subscribe: vi.fn(() => unsubscribe),
		signIn: vi.fn(),
		createAccount: vi.fn(),
		signOut: vi.fn(),
		grantAgentAccess: vi.fn(),
		listAgentGrants: vi.fn(),
		revokeAgentAccess: vi.fn(),
		close: vi.fn(),
	};
	return { client, unsubscribe };
}

describe("account browser mounts", () => {
	it("keeps the one-week sign-in default fixed across SDK mount updates", () => {
		const now = Date.UTC(2026, 11, 9, 20, 24);
		const clock = vi.spyOn(Date, "now").mockReturnValue(now);
		try {
			const element = target();
			const { client } = accountClient();
			const options = { client, requestedPermissions: [VegakeyAccountPermission.UserId] };
			let mounted!: ReturnType<typeof mountVegakeyAccountSurface>;
			act(() => {
				mounted = mountVegakeyAccountSurface(element, options);
				mounts.push(mounted);
			});
			const deadline = new Intl.DateTimeFormat(undefined, {
				dateStyle: "medium",
				timeStyle: "short",
			}).format(now + 7 * 24 * 60 * 60 * 1000);
			expect(within(element).getByRole("region", { name: "Permissions" })).toHaveTextContent(
				deadline,
			);
			clock.mockReturnValue(now + 24 * 60 * 60 * 1000);
			act(() => mounted.update({ ...options, appearance: "dark" }));
			expect(within(element).getByRole("region", { name: "Permissions" })).toHaveTextContent(
				deadline,
			);
			expect(within(element).queryByText("Not supplied")).toBeNull();
		} finally {
			clock.mockRestore();
		}
	});

	it("aborts a pending passkey ceremony when the surface is destroyed", async () => {
		const element = target();
		const { client } = accountClient();
		let signal!: AbortSignal;
		let finish!: (result: "verified") => void;
		const onPasskeyDemo = vi.fn((pendingSignal: AbortSignal) => {
			signal = pendingSignal;
			return new Promise<"verified">((resolve) => {
				finish = resolve;
			});
		});
		let mounted!: ReturnType<typeof mountVegakeyAccountSurface>;
		act(() => {
			mounted = mountVegakeyAccountSurface(element, { client, demonstrator: true, onPasskeyDemo });
			mounts.push(mounted);
		});
		fireEvent.click(within(element).getByRole("button", { name: "Continue with passkey" }));
		expect(onPasskeyDemo).toHaveBeenCalledOnce();
		expect(signal.aborted).toBe(false);
		act(() => mounted.destroy());
		expect(signal.aborted).toBe(true);
		await act(async () => finish("verified"));
		expect(element).toBeEmptyDOMElement();
		expect(client.signIn).not.toHaveBeenCalled();
		expect(client.close).not.toHaveBeenCalled();
	});

	it("mounts and updates the shared surface, then releases subscriptions without closing its client", () => {
		const element = target();
		const { client, unsubscribe } = accountClient();
		let mounted!: ReturnType<typeof mountVegakeyAccountSurface>;
		act(() => {
			mounted = mountVegakeyAccountSurface("#account-mount", {
				client,
				appearance: "light",
				network: "devnet",
			});
			mounts.push(mounted);
		});
		expect(element.querySelector("[data-vegakey-account-surface]")).toHaveAttribute(
			"data-appearance",
			"light",
		);
		expect(within(element).getByRole("group", { name: "Network: Solana Devnet" })).toBeVisible();
		act(() => mounted.update({ client, appearance: "dark", network: "testnet" }));
		expect(element.querySelector("[data-vegakey-account-surface]")).toHaveAttribute(
			"data-appearance",
			"dark",
		);
		expect(within(element).getByRole("group", { name: "Network: Solana Testnet" })).toBeVisible();
		act(() => mounted.destroy());
		expect(element).toBeEmptyDOMElement();
		expect(unsubscribe).toHaveBeenCalledOnce();
		expect(client.close).not.toHaveBeenCalled();
		expect(client.signOut).not.toHaveBeenCalled();
		expect(() => mounted.destroy()).not.toThrow();
		expect(() => mounted.update({ client })).toThrow("destroyed");
	});

	it("updates launcher content and callbacks and permits a fresh mount after destroy", () => {
		const element = target();
		const originalClick = vi.fn();
		const updatedClick = vi.fn();
		let mounted!: ReturnType<typeof mountVegakeyAccountButton>;
		act(() => {
			mounted = mountVegakeyAccountButton(element, {
				label: "Sign in",
				showMark: false,
				onClick: originalClick,
			});
			mounts.push(mounted);
		});
		fireEvent.click(within(element).getByRole("button", { name: "Sign in" }));
		expect(originalClick).toHaveBeenCalledOnce();
		act(() => mounted.update({ label: "Manage account", showMark: false, onClick: updatedClick }));
		fireEvent.click(within(element).getByRole("button", { name: "Manage account" }));
		expect(updatedClick).toHaveBeenCalledOnce();
		expect(originalClick).toHaveBeenCalledOnce();
		act(() => mounted.destroy());
		expect(element).toBeEmptyDOMElement();
		expect(() => mounted.update({ label: "Closed" })).toThrow("destroyed");
		act(() => {
			mounts.push(mountVegakeyAccountButton(element, { label: "Reopened" }));
		});
		expect(within(element).getByRole("button", { name: "Reopened" })).toBeVisible();
		// An old handle must not release a new mount's ownership.
		mounted.destroy();
		expect(() => mountVegakeyAccountButton(element, { label: "Duplicate" })).toThrow(
			"already mounted",
		);
	});

	it("rejects missing selectors and ownership conflicts across account mounts", () => {
		expect(() => mountVegakeyAccountButton("#missing", { label: "Sign in" })).toThrow(
			"was not found",
		);
		const element = target();
		const { client } = accountClient();
		act(() => {
			mounts.push(mountVegakeyAccountSurface(element, { client }));
		});
		expect(() => mountVegakeyAccountSurface(element, { client })).toThrow("already mounted");
		expect(() => mountVegakeyAccountButton(element, { label: "Sign in" })).toThrow(
			"already mounted",
		);
	});
});
