import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AccountSignInReview, type AccountSignInReviewProps } from "./accounts-review";

const expiresLabel = "Dec 4, 2026, 10:00 AM";
const identities = [
	{ method: "email", label: "alex@example.com" },
	{ method: "passkey", label: "Personal laptop" },
] as const;

function permissions(count: number) {
	return Array.from({ length: count }, (_, index) => ({
		id: `permission-${index + 1}`,
		title: `Permission ${index + 1}`,
		description: `Purpose of permission ${index + 1}`,
	}));
}

function reviewProps(
	count: number,
	identity: AccountSignInReviewProps["identity"] = identities[0],
): AccountSignInReviewProps {
	return {
		items: permissions(count),
		expiresLabel,
		identity,
		busy: false,
		completed: false,
		demonstrator: false,
		onApprove: vi.fn(),
		onDeny: vi.fn(),
	};
}

describe("AccountSignInReview permissions", () => {
	it("keeps a grant's supplied Expires row inline without a sign-in expiry footer", () => {
		const props = reviewProps(2);
		render(
			<AccountSignInReview
				{...props}
				signInRequestKind="grant"
				items={[...props.items, { id: "expiry", title: "Expires", description: "One hour" }]}
			/>,
		);
		expect(screen.getByText("Expires")).toBeVisible();
		expect(screen.getAllByText("One hour")).toHaveLength(1);
		expect(screen.queryByText("Sign-in expires")).not.toBeInTheDocument();
		expect(screen.queryByText("Access expires")).not.toBeInTheDocument();
		expect(screen.queryByText(expiresLabel)).not.toBeInTheDocument();
	});

	it.each(identities)("keeps three permissions inline for $method review", (identity) => {
		const props = reviewProps(3, identity);
		render(<AccountSignInReview {...props} />);

		expect(screen.getByRole("heading", { name: "Permissions" })).toHaveFocus();
		expect(screen.queryByRole("button", { name: /^Permissions/ })).not.toBeInTheDocument();
		const list = screen.getByLabelText("Requested access");
		expect(within(list).getAllByRole("term")).toHaveLength(3);
		for (const item of props.items) {
			expect(within(list).getByText(item.title)).toBeVisible();
			expect(within(list).getByText(item.description!)).toBeVisible();
		}
		expect(screen.getByText("Sign-in expires")).toBeVisible();
		expect(screen.getByText(expiresLabel)).toBeVisible();
		expect(screen.getByText(identity.label)).toBeVisible();
		expect(props.onApprove).not.toHaveBeenCalled();
	});

	it.each(identities)("explains permissions on demand for $method review", async (identity) => {
		const user = userEvent.setup();
		const props = reviewProps(3, identity);
		render(<AccountSignInReview {...props} />);
		const trigger = screen.getByRole("button", { name: "About permissions" });
		const explanation = "This app gets only the access shown, until it expires.";
		expect(screen.queryByText(explanation)).not.toBeInTheDocument();
		await user.click(trigger);
		const popup = await screen.findByRole("dialog", { name: "About permissions" });
		expect(within(popup).getByText(explanation)).toBeVisible();
		expect(screen.getByLabelText("Requested access")).toBeVisible();
		expect(props.onApprove).not.toHaveBeenCalled();
		expect(props.onDeny).not.toHaveBeenCalled();
		await user.keyboard("{Escape}");
		await waitFor(() => expect(popup).not.toBeInTheDocument());
		expect(trigger).toHaveFocus();
		expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
		expect(props.onApprove).not.toHaveBeenCalled();
		expect(props.onDeny).not.toHaveBeenCalled();
	});

	it.each(identities)(
		"opens four permissions in a disclosure for $method review",
		async (identity) => {
			const user = userEvent.setup();
			const props = reviewProps(4, identity);
			render(<AccountSignInReview {...props} />);

			expect(screen.getByRole("heading", { name: "Permissions" })).toHaveFocus();
			const trigger = screen.getByRole("button", { name: "Permissions (4 requested)" });
			expect(trigger).toHaveAttribute("aria-expanded", "false");
			expect(screen.queryByLabelText("Requested access")).not.toBeInTheDocument();
			expect(screen.queryByText(props.items[0]!.title)).not.toBeInTheDocument();
			expect(screen.getByText(identity.label)).toBeVisible();

			await user.click(trigger);
			const popup = await screen.findByRole("dialog", { name: "Requested permissions" });
			expect(within(popup).getAllByRole("term")).toHaveLength(4);
			expect(within(popup).getByText("Sign-in expires")).toBeVisible();
			expect(within(popup).getByText(expiresLabel)).toBeVisible();
			expect(props.onApprove).not.toHaveBeenCalled();
		},
	);

	it("retains all 20 permissions and expiry while opening and closing never approves", async () => {
		const user = userEvent.setup();
		const props = reviewProps(20);
		render(<AccountSignInReview {...props} />);
		const trigger = screen.getByRole("button", { name: "Permissions (20 requested)" });
		expect(within(trigger).getByText("20 requested")).toBeVisible();
		const approve = screen.getByRole("button", { name: "Approve" });
		expect(approve).toBeEnabled();
		expect(props.onApprove).not.toHaveBeenCalled();

		await user.click(trigger);
		const popup = await screen.findByRole("dialog", { name: "Requested permissions" });
		const list = within(popup).getByLabelText("Requested access");
		expect(within(list).getAllByRole("term")).toHaveLength(20);
		expect(within(list).getAllByRole("definition")).toHaveLength(20);
		for (const item of props.items) {
			const title = within(list).getByText(item.title);
			expect(title).toBeInTheDocument();
			expect(title.parentElement).toHaveTextContent(item.description!);
		}
		expect(within(popup).getByText("Sign-in expires")).toBeInTheDocument();
		expect(within(popup).getByText(expiresLabel)).toBeInTheDocument();
		expect(within(popup).queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
		expect(props.onApprove).not.toHaveBeenCalled();

		await user.keyboard("{Escape}");
		await waitFor(() => {
			expect(
				screen.queryByRole("dialog", { name: "Requested permissions" }),
			).not.toBeInTheDocument();
			expect(trigger).toHaveFocus();
		});
		expect(trigger).toHaveAttribute("aria-expanded", "false");
		expect(props.onApprove).not.toHaveBeenCalled();
		expect(props.onDeny).not.toHaveBeenCalled();

		await user.click(trigger);
		await screen.findByRole("dialog", { name: "Requested permissions" });
		await user.click(trigger);
		await waitFor(() =>
			expect(
				screen.queryByRole("dialog", { name: "Requested permissions" }),
			).not.toBeInTheDocument(),
		);
		expect(props.onApprove).not.toHaveBeenCalled();
		await user.click(approve);
		expect(props.onApprove).toHaveBeenCalledOnce();
		expect(props.onDeny).not.toHaveBeenCalled();
	});
});
