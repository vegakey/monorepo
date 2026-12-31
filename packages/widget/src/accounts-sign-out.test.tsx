import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { VegakeySignOutDialog } from "./accounts-sign-out";

function Host({ signOut }: { signOut: () => Promise<void> }) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<button onClick={() => setOpen(true)}>Open sign out</button>
			<VegakeySignOutDialog open={open} onOpenChange={setOpen} onSignOut={signOut} />
		</>
	);
}

async function setup(signOut = vi.fn(async () => {})) {
	const user = userEvent.setup();
	render(<Host signOut={signOut} />);
	const launcher = screen.getByRole("button", { name: "Open sign out" });
	await user.click(launcher);
	await screen.findByRole("dialog", { name: "Are you sure you want to sign out?" });
	return { user, launcher, signOut };
}

describe("VegakeySignOutDialog", () => {
	it("waits for confirmation, closes after success and restores launcher focus", async () => {
		const { user, launcher, signOut } = await setup();
		expect(signOut).not.toHaveBeenCalled();
		expect(screen.getByRole("dialog")).toHaveAccessibleDescription(
			/Signing out doesn’t delete your account or passkey/,
		);
		await user.click(screen.getByRole("button", { name: "Sign out" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
		expect(signOut).toHaveBeenCalledOnce();
		await waitFor(() => expect(launcher).toHaveFocus());
	});

	it.each(["Cancel", "Escape", "outside"])(
		"dismisses with %s without signing out",
		async (method) => {
			const { user, launcher, signOut } = await setup();
			if (method === "Cancel") await user.click(screen.getByRole("button", { name: "Cancel" }));
			else if (method === "Escape") await user.keyboard("{Escape}");
			else await user.click(screen.getByRole("dialog").parentElement!);
			await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
			expect(signOut).not.toHaveBeenCalled();
			await waitFor(() => expect(launcher).toHaveFocus());
		},
	);

	it("guards same-turn confirmations and blocks cancel, Escape and outside dismissal while pending", async () => {
		let resolve!: () => void;
		const signOut = vi.fn(
			() =>
				new Promise<void>((done) => {
					resolve = done;
				}),
		);
		const { user } = await setup(signOut);
		const confirm = screen.getByRole("button", { name: "Sign out" });
		act(() => {
			fireEvent.click(confirm);
			fireEvent.click(confirm);
		});
		expect(signOut).toHaveBeenCalledOnce();
		expect(screen.getByRole("button", { name: "Signing out…" })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Signing out…" })).toHaveAttribute(
			"aria-busy",
			"true",
		);
		expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
		await user.click(screen.getByRole("button", { name: "Cancel" }));
		await user.keyboard("{Escape}");
		await user.click(screen.getByRole("dialog").parentElement!);
		expect(screen.getByRole("dialog")).toHaveAttribute("aria-busy", "true");
		await act(async () => resolve());
		await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
	});

	it("keeps failures inline and lets the person retry", async () => {
		const signOut = vi
			.fn()
			.mockRejectedValueOnce(new Error("Your account could not be signed out. Try again."))
			.mockResolvedValueOnce(undefined);
		const { user } = await setup(signOut);
		await user.click(screen.getByRole("button", { name: "Sign out" }));
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Your account could not be signed out. Try again.",
		);
		expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
		await user.click(screen.getByRole("button", { name: "Sign out" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
		expect(signOut).toHaveBeenCalledTimes(2);
	});
});
