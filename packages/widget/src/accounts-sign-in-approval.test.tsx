import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AccountSignInApproval } from "./accounts-sign-in-approval";

afterEach(cleanup);
const request = {
	items: [{ id: "sol", title: "SOL budget", description: "1 SOL total" }],
	expiresLabel: "One hour",
	identity: { method: "account" as const, label: "Your account" },
	demonstrator: false,
	disabled: false,
	onDeny: vi.fn(),
};

it("keeps a host review update visible without approving and hides it during explicit approval", async () => {
	let finish!: () => void;
	const approve = vi.fn(
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);
	const complete = vi.fn();
	const view = render(
		<AccountSignInApproval {...request} approve={approve} onComplete={complete} />,
	);
	view.rerender(
		<AccountSignInApproval
			{...request}
			approve={approve}
			onComplete={complete}
			notice="Review the changed expiry and approve again."
		/>,
	);
	expect(screen.getByRole("alert").textContent).toContain("Review the changed expiry");
	expect(approve).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "Approve" }));
	expect(approve).toHaveBeenCalledOnce();
	expect(screen.queryByRole("alert")).toBeNull();
	expect(complete).not.toHaveBeenCalled();
	await act(async () => finish());
	expect(complete).toHaveBeenCalledOnce();
});

it("shows a new approval failure ahead of an earlier review notice", async () => {
	const approve = vi.fn(async () => {
		throw new Error("Passkey cancelled");
	});
	render(
		<AccountSignInApproval {...request} approve={approve} notice="Review the changed expiry." />,
	);
	await act(async () => fireEvent.click(screen.getByRole("button", { name: "Approve" })));
	expect(screen.getByRole("alert").textContent).toBe("Passkey cancelled");
});
