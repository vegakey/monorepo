import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { vegakeyToast } from "@vegakey/design-system/react";
import { AccountPasskeyWalletPendingError } from "@vegakey/widget";
import { AccountPortal, type PortalPasskey, type PortalPasskeyService } from "./AccountPortal";
import type { AccountService } from "./account-service";
import { programGrantsService } from "./program-grants-service";

const user = { id: "account-person", email: "person@example.test", name: "Person" };
const keys: readonly PortalPasskey[] = [
	{ id: "passkey-laptop", name: "Laptop", createdAt: Date.UTC(2026, 10, 1) },
	{ id: "passkey-phone", name: "Phone", createdAt: Date.UTC(2026, 10, 2) },
];

function accountService() {
	return {
		start: vi.fn<AccountService["start"]>().mockResolvedValue({ next: "password" }),
		verify: vi.fn<AccountService["verify"]>().mockResolvedValue(undefined),
		password: vi.fn<AccountService["password"]>().mockResolvedValue(undefined),
		getSession: vi.fn<AccountService["getSession"]>().mockResolvedValue(user),
		signOut: vi.fn<AccountService["signOut"]>().mockResolvedValue(undefined),
		updateProfile: vi.fn<AccountService["updateProfile"]>().mockResolvedValue(user),
		changePassword: vi.fn<AccountService["changePassword"]>().mockResolvedValue(undefined),
	} satisfies AccountService;
}

function passkeyService() {
	return {
		signIn: vi.fn<PortalPasskeyService["signIn"]>().mockResolvedValue(undefined),
		list: vi.fn<PortalPasskeyService["list"]>().mockResolvedValue(keys),
		create: vi.fn<PortalPasskeyService["create"]>().mockResolvedValue(undefined),
		remove: vi.fn<PortalPasskeyService["remove"]>().mockResolvedValue(undefined),
	} satisfies PortalPasskeyService;
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((accept) => {
		resolve = accept;
	});
	return { promise, resolve };
}

beforeEach(() => {
	vi.spyOn(vegakeyToast, "success").mockReturnValue("test-toast");
	vi.spyOn(vegakeyToast, "error").mockReturnValue("test-toast");
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	window.history.replaceState({}, "", "/");
});

describe("account portal with a trusted passkey service", () => {
	it("removes a CLI request fragment before session restoration and retains the public request for review", async () => {
		const request = JSON.stringify({
			version: 1,
			name: "Claude",
			publicKey: "A2sX0fLhLEJH+Lzm5WOkQPJ3A32BLeszoPShOUXYmMKW",
		});
		window.history.replaceState({}, "", `/agents#request=${encodeURIComponent(request)}`);
		const session = deferred<typeof user | null>();
		const service = accountService();
		service.getSession.mockReturnValueOnce(session.promise);
		const load = vi.spyOn(programGrantsService, "load");
		render(<AccountPortal service={service} passkeys={passkeyService()} />);
		expect(window.location.hash).toBe("");
		expect(screen.getByRole("button", { name: "Sign in" })).toBeDisabled();
		expect(screen.queryByRole("textbox", { name: "Agent public request" })).toBeNull();
		await act(async () => session.resolve(user));
		expect(screen.getByRole("dialog", { name: "Connect an agent" })).toBeVisible();
		expect(screen.queryByRole("textbox", { name: "Agent public request" })).toBeNull();
		expect(screen.getByText("Connected as Claude")).toBeVisible();
		expect(screen.queryByRole("button", { name: "Approve with passkey" })).toBeNull();
		expect(load).not.toHaveBeenCalled();
	});

	it.each(["/", "/wallets", "/passkeys", "/grants", "/agents"])(
		"keeps %s on the sign-in launcher until restoration resolves",
		async (path) => {
			window.history.replaceState({}, "", path);
			const session = deferred<typeof user | null>();
			const service = accountService();
			service.getSession.mockReturnValueOnce(session.promise);
			const passkeys = passkeyService();
			render(<AccountPortal service={service} passkeys={passkeys} />);

			const signIn = screen.getByRole("button", { name: "Sign in" });
			expect(signIn).toBeVisible();
			expect(signIn).toBeDisabled();
			expect(signIn).toHaveAttribute("aria-busy", "true");
			expect(signIn).toHaveAttribute("data-vegakey-launcher-material", "glass");
			expect(screen.queryByRole("navigation", { name: "Account" })).not.toBeInTheDocument();
			expect(screen.queryByRole("status", { name: /Loading/ })).not.toBeInTheDocument();
			expect(screen.queryByText(user.name)).not.toBeInTheDocument();
			expect(screen.queryByText(user.email)).not.toBeInTheDocument();
			expect(screen.queryByRole("button", { name: "Sign out" })).not.toBeInTheDocument();
			expect(screen.queryByRole("button", { name: "Edit profile" })).not.toBeInTheDocument();
			expect(passkeys.list).not.toHaveBeenCalled();
			await act(async () => session.resolve(null));

			expect(screen.getByRole("button", { name: "Sign in" })).toBe(signIn);
			expect(signIn).toBeEnabled();
			expect(signIn).toHaveAttribute("aria-busy", "false");
			expect(screen.queryByRole("navigation", { name: "Account" })).not.toBeInTheDocument();
			expect(
				screen.queryByRole("status", { name: "Loading your account" }),
			).not.toBeInTheDocument();
			expect(passkeys.list).not.toHaveBeenCalled();
		},
	);

	it.each(["/wallets", "/passkeys"])(
		"loads passkeys on %s only after the cookie account has been confirmed",
		async (path) => {
			window.history.replaceState({}, "", path);
			const session = deferred<typeof user | null>();
			const service = accountService();
			service.getSession.mockReturnValueOnce(session.promise);
			const passkeys = passkeyService();
			render(<AccountPortal service={service} passkeys={passkeys} />);

			expect(screen.getByRole("button", { name: "Sign in" })).toBeDisabled();
			expect(screen.queryByRole("status", { name: "Loading passkeys" })).not.toBeInTheDocument();
			expect(screen.queryByRole("navigation", { name: "Account" })).not.toBeInTheDocument();
			expect(screen.queryByRole("heading", { name: "Wallets" })).not.toBeInTheDocument();
			expect(screen.queryByRole("button", { name: "Add passkey" })).not.toBeInTheDocument();
			expect(screen.queryByText(user.email)).not.toBeInTheDocument();
			expect(passkeys.list).not.toHaveBeenCalled();
			expect(screen.queryByText("Laptop")).not.toBeInTheDocument();
			await act(async () => session.resolve(user));

			expect(await screen.findByRole("heading", { name: "Wallets" })).toBeVisible();
			expect(window.location.pathname).toBe(path);
			expect(screen.getByRole("link", { name: "Wallets" })).toHaveAttribute(
				"href",
				"/wallets?network=localnet",
			);
			expect(screen.getByRole("link", { name: "Wallets" })).toHaveAttribute("aria-current", "page");
			expect(await screen.findByText("Laptop")).toBeVisible();
			expect(screen.getByText("Phone")).toBeVisible();
			expect(screen.queryByText(user.email)).not.toBeInTheDocument();
			expect(screen.getByRole("button", { name: "Sign out" })).toBeVisible();
			expect(passkeys.list).toHaveBeenCalledTimes(1);
			expect(screen.getByRole("button", { name: "Add passkey" })).toBeEnabled();
		},
	);

	it("identifies the current key and requires main-key verification before management", async () => {
		window.history.replaceState({}, "", "/passkeys");
		const passkeys = {
			...passkeyService(),
			verify: vi.fn<NonNullable<PortalPasskeyService["verify"]>>().mockResolvedValue(undefined),
		};
		const verification = deferred<void>();
		passkeys.verify.mockReturnValueOnce(verification.promise);
		passkeys.list
			.mockResolvedValueOnce([
				{ ...keys[0]!, isMain: true, isCurrent: false, canManage: false, removable: false },
				{ ...keys[1]!, isMain: false, isCurrent: true, canManage: false, removable: false },
			])
			.mockResolvedValue([
				{ ...keys[0]!, isMain: true, isCurrent: true, canManage: true },
				{ ...keys[1]!, isMain: false, isCurrent: false, canManage: true, removable: true },
			]);
		render(<AccountPortal service={accountService()} passkeys={passkeys} />);
		expect(await screen.findByText("Main passkey")).toBeVisible();
		expect(screen.getByText("Current passkey")).toBeVisible();
		expect(screen.getByRole("button", { name: "Add passkey" })).toBeDisabled();
		expect(screen.queryByRole("button", { name: "Remove Phone" })).not.toBeInTheDocument();
		await userEvent.click(screen.getByRole("button", { name: "Verify Laptop" }));
		expect(passkeys.verify).toHaveBeenCalledExactlyOnceWith("passkey-laptop", {
			signal: expect.any(AbortSignal),
			expectedIdentity: user,
		});
		expect(screen.getByRole("button", { name: "Verify Phone" })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Updating…" })).toBeDisabled();
		await act(async () => verification.resolve());
		expect(await screen.findByText("Main passkey · Current passkey")).toBeVisible();
		expect(screen.getByRole("button", { name: "Add passkey" })).toBeEnabled();
		expect(screen.getByRole("button", { name: "Remove Phone" })).toBeVisible();
		expect(screen.queryByRole("button", { name: "Remove Laptop" })).not.toBeInTheDocument();
	});

	it("keeps management disabled when passkey verification fails", async () => {
		window.history.replaceState({}, "", "/passkeys");
		const passkeys = {
			...passkeyService(),
			verify: vi
				.fn<NonNullable<PortalPasskeyService["verify"]>>()
				.mockRejectedValue(new Error("Passkey verification was canceled.")),
		};
		passkeys.list.mockResolvedValue(
			keys.map((key, index) => ({ ...key, isMain: index === 0, canManage: false })),
		);
		render(<AccountPortal service={accountService()} passkeys={passkeys} />);
		await userEvent.click(await screen.findByRole("button", { name: "Verify Laptop" }));
		expect(vegakeyToast.error).toHaveBeenCalledWith("Passkey verification was canceled.", {
			id: "account-passkey-action",
		});
		expect(screen.getByRole("button", { name: "Add passkey" })).toBeDisabled();
		expect(passkeys.list).toHaveBeenCalledOnce();
		expect(vegakeyToast.success).not.toHaveBeenCalled();
	});

	it("shows only last use in the date column and omits unknown provider and single-device labels", async () => {
		window.history.replaceState({}, "", "/passkeys");
		const passkeys = passkeyService();
		const lastUsedAt = Date.UTC(2026, 11, 3, 20, 0);
		passkeys.list.mockResolvedValue([
			{
				...keys[0]!,
				authenticatorName: "iCloud Keychain",
				lastUsedAt,
				lastVerifiedAt: lastUsedAt,
				deviceType: "multiDevice",
				backedUp: true,
			},
			{
				...keys[1]!,
				authenticatorName: null,
				lastUsedAt: null,
				deviceType: "singleDevice",
				backedUp: false,
			},
		]);
		render(<AccountPortal service={accountService()} passkeys={passkeys} />);
		expect(
			await screen.findByText("iCloud Keychain · Can sync across devices · Backed up"),
		).toBeVisible();
		expect(screen.queryByText(/Provider not identified|Single-device passkey/)).toBeNull();
		expect(screen.queryByText(/^Verified |^Added /)).toBeNull();
		expect(screen.queryByText("Activity")).toBeNull();
		expect(screen.getByText("Last used", { exact: true })).toBeInTheDocument();
		const formatted = new Intl.DateTimeFormat(undefined, {
			dateStyle: "medium",
			timeStyle: "short",
		}).format(lastUsedAt);
		expect(screen.getByText(formatted, { exact: true })).toBeVisible();
		expect(screen.getByLabelText(`Last used ${formatted}`)).toHaveAttribute(
			"datetime",
			new Date(lastUsedAt).toISOString(),
		);
		expect(screen.getByText("Last use not recorded")).toBeVisible();
	});

	it.each([undefined, false])(
		"hides removal without explicit program-backed capability %s",
		async (removable) => {
			window.history.replaceState({}, "", "/passkeys");
			const passkeys = passkeyService();
			passkeys.list.mockResolvedValue(
				keys.map((key) => ({ ...key, ...(removable === undefined ? {} : { removable }) })),
			);
			render(<AccountPortal service={accountService()} passkeys={passkeys} />);
			expect(await screen.findByText("Laptop")).toBeVisible();
			expect(screen.queryByRole("button", { name: /^Remove / })).not.toBeInTheDocument();
			expect(passkeys.remove).not.toHaveBeenCalled();
		},
	);

	it("waits for signed removal and confirmed revocation before refreshing the list", async () => {
		window.history.replaceState({}, "", "/passkeys");
		const interaction = userEvent.setup();
		const removed = deferred<void>();
		const passkeys = passkeyService();
		passkeys.list
			.mockResolvedValueOnce(keys.map((key) => ({ ...key, removable: true })))
			.mockResolvedValueOnce([keys[1]!]);
		passkeys.remove.mockReturnValueOnce(removed.promise);
		render(<AccountPortal service={accountService()} passkeys={passkeys} />);

		await interaction.click(await screen.findByRole("button", { name: "Remove Laptop" }));
		expect(screen.getByText("Remove this passkey?")).toBeVisible();
		expect(passkeys.remove).not.toHaveBeenCalled();
		await interaction.click(screen.getByRole("button", { name: "Cancel" }));
		expect(screen.queryByText("Remove this passkey?")).not.toBeInTheDocument();
		expect(passkeys.remove).not.toHaveBeenCalled();

		await interaction.click(screen.getByRole("button", { name: "Remove Laptop" }));
		await interaction.click(screen.getByRole("button", { name: "Use passkey to remove" }));
		expect(passkeys.remove).toHaveBeenCalledExactlyOnceWith("passkey-laptop", {
			signal: expect.any(AbortSignal),
			expectedEmail: user.email,
			expectedIdentity: user,
		});
		expect(screen.getByRole("button", { name: "Use passkey to remove" })).toBeDisabled();
		expect(passkeys.list).toHaveBeenCalledTimes(1);
		expect(screen.queryByText("Passkey removed.")).not.toBeInTheDocument();
		await act(async () => removed.resolve());

		await waitFor(() => expect(passkeys.list).toHaveBeenCalledTimes(2));
		expect(await screen.findByText("Phone")).toBeVisible();
		expect(screen.queryByText("Laptop")).not.toBeInTheDocument();
		expect(vegakeyToast.success).toHaveBeenCalledWith("Passkey removed.", {
			id: "account-passkey-action",
		});
	});

	it("keeps the passkey when approval or finalized revocation fails", async () => {
		window.history.replaceState({}, "", "/passkeys");
		const interaction = userEvent.setup();
		const passkeys = passkeyService();
		passkeys.list.mockResolvedValue(keys.map((key) => ({ ...key, removable: true })));
		passkeys.remove.mockRejectedValueOnce(new Error("Revocation could not be finalized."));
		render(<AccountPortal service={accountService()} passkeys={passkeys} />);
		await interaction.click(await screen.findByRole("button", { name: "Remove Laptop" }));
		await interaction.click(screen.getByRole("button", { name: "Use passkey to remove" }));
		await waitFor(() =>
			expect(vegakeyToast.error).toHaveBeenCalledWith("Revocation could not be finalized.", {
				id: "account-passkey-action",
			}),
		);
		expect(screen.getByText("Laptop")).toBeVisible();
		expect(passkeys.list).toHaveBeenCalledOnce();
		expect(vegakeyToast.success).not.toHaveBeenCalled();
	});

	it("finishes the saved passkey wallet before allowing another enrollment", async () => {
		window.history.replaceState({}, "", "/passkeys");
		const passkeys = passkeyService();
		const resume = vi.fn(async (_input: { signal: AbortSignal }) => user);
		resume.mockRejectedValueOnce(new Error("Wallet confirmation is unavailable."));
		passkeys.create.mockRejectedValueOnce(
			new AccountPasskeyWalletPendingError("saved-key", user, resume),
		);
		const interaction = userEvent.setup();
		render(<AccountPortal service={accountService()} passkeys={passkeys} />);
		await screen.findByText("Laptop");
		await interaction.click(screen.getByRole("button", { name: "Add passkey" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("Your passkey is saved");
		expect(screen.getByRole("button", { name: "Add passkey" })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Add phone passkey" })).toBeDisabled();
		await interaction.click(screen.getByRole("button", { name: "Finish wallet setup" }));
		expect(screen.getByRole("alert")).toHaveTextContent("Wallet confirmation is unavailable");
		expect(screen.getByRole("button", { name: "Add passkey" })).toBeDisabled();
		await interaction.click(screen.getByRole("button", { name: "Finish wallet setup" }));
		await waitFor(() => expect(screen.getByRole("button", { name: "Add passkey" })).toBeEnabled());
		expect(resume).toHaveBeenCalledTimes(2);
		expect(resume).toHaveBeenCalledWith({ signal: expect.any(AbortSignal) });
		expect(passkeys.create).toHaveBeenCalledOnce();
		expect(passkeys.list).toHaveBeenCalledTimes(2);
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("shows an add failure without claiming that a passkey was created", async () => {
		window.history.replaceState({}, "", "/passkeys");
		const interaction = userEvent.setup();
		const passkeys = passkeyService();
		passkeys.create.mockRejectedValueOnce(new Error("Passkey registration was cancelled."));
		render(<AccountPortal service={accountService()} passkeys={passkeys} />);
		await screen.findByText("Laptop");

		await interaction.click(screen.getByRole("button", { name: "Add passkey" }));
		expect(vegakeyToast.error).toHaveBeenCalledWith("Passkey registration was cancelled.", {
			id: "account-passkey-action",
		});
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Refresh passkeys" })).not.toBeInTheDocument();
		expect(vegakeyToast.success).not.toHaveBeenCalled();
		expect(passkeys.create).toHaveBeenCalledTimes(1);
		expect(passkeys.list).toHaveBeenCalledTimes(1);
		expect(screen.getByText("Laptop")).toBeVisible();
		expect(screen.getByText("Phone")).toBeVisible();
		expect(screen.queryByText("Passkey added.")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Add passkey" })).toBeEnabled();
	});

	it("waits for the cookie user after passkey sign-in before entering the account", async () => {
		const interaction = userEvent.setup();
		const confirmedSession = deferred<typeof user | null>();
		const service = accountService();
		service.getSession.mockResolvedValueOnce(null).mockReturnValueOnce(confirmedSession.promise);
		const passkeys = passkeyService();
		render(<AccountPortal service={service} passkeys={passkeys} />);

		await interaction.click(await screen.findByRole("button", { name: "Sign in" }));
		await interaction.click(await screen.findByRole("button", { name: "Continue with passkey" }));
		await waitFor(() => expect(service.getSession).toHaveBeenCalledTimes(2));
		expect(passkeys.signIn).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("heading", { name: "Your account" })).not.toBeInTheDocument();
		expect(document.querySelector('[data-vegakey-account-completion="loading"]')).toBeVisible();
		await act(async () => confirmedSession.resolve(user));

		expect(await screen.findByRole("heading", { name: "Your account" })).toBeVisible();
		expect(screen.getByRole("region", { name: "Profile" })).toHaveTextContent(user.email);
		expect(service.password).not.toHaveBeenCalled();
		expect(passkeys.list).not.toHaveBeenCalled();
	});

	it("rejects a completed passkey ceremony when the cookie session is still signed out", async () => {
		const interaction = userEvent.setup();
		const service = accountService();
		service.getSession.mockResolvedValue(null);
		const passkeys = passkeyService();
		render(<AccountPortal service={service} passkeys={passkeys} />);

		await interaction.click(await screen.findByRole("button", { name: "Sign in" }));
		await interaction.click(await screen.findByRole("button", { name: "Continue with passkey" }));
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Your signed-in account could not be confirmed. Try again.",
		);
		expect(service.getSession).toHaveBeenCalledTimes(2);
		expect(screen.getByRole("heading", { name: "Sign in to Vegakey Account" })).toBeVisible();
		expect(screen.queryByRole("region", { name: "Profile" })).not.toBeInTheDocument();
		expect(passkeys.list).not.toHaveBeenCalled();
		expect(screen.getByRole("button", { name: "Continue with passkey" })).toBeEnabled();
	});

	it("keeps the user signed out when passkey verification fails", async () => {
		const interaction = userEvent.setup();
		const service = accountService();
		service.getSession.mockResolvedValue(null);
		const passkeys = passkeyService();
		passkeys.signIn.mockRejectedValueOnce(new Error("The passkey could not be verified."));
		render(<AccountPortal service={service} passkeys={passkeys} />);

		await interaction.click(await screen.findByRole("button", { name: "Sign in" }));
		await interaction.click(await screen.findByRole("button", { name: "Continue with passkey" }));
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"The passkey could not be verified.",
		);
		expect(service.getSession).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("region", { name: "Profile" })).not.toBeInTheDocument();
		expect(passkeys.list).not.toHaveBeenCalled();
	});
});

it("passes the email opt-out to the signed-out portal", async () => {
	const service = accountService();
	service.getSession.mockResolvedValue(null);
	render(<AccountPortal service={service} emailEnabled={false} />);
	await userEvent.click(await screen.findByRole("button", { name: "Sign in" }));
	expect(await screen.findByRole("button", { name: "Continue with passkey" })).toBeDisabled();
	expect(screen.queryByRole("textbox", { name: "Email address" })).toBeNull();
	expect(screen.getByText("Passkey sign-in isn’t available yet.")).toBeVisible();
	expect(service.start).not.toHaveBeenCalled();
});

it("shows an honest no-email profile, hides password settings and manages by stable identity", async () => {
	const passkeyUser = { id: "new-passkey-account", email: null, name: "Your account" } as const;
	const service = accountService();
	service.getSession.mockResolvedValue(passkeyUser);
	service.updateProfile.mockResolvedValue({ ...passkeyUser, name: "Updated name" });
	const passkeys = passkeyService();
	const interaction = userEvent.setup();
	render(<AccountPortal service={service} passkeys={passkeys} />);
	const profile = await screen.findByRole("region", { name: "Profile" });
	expect(profile).toHaveTextContent("No email added");
	expect(screen.queryByRole("button", { name: "Change password" })).toBeNull();
	await interaction.click(screen.getByRole("button", { name: "Edit profile" }));
	const name = screen.getByRole("textbox", { name: "Name" });
	await interaction.clear(name);
	await interaction.type(name, "Updated name");
	await interaction.click(screen.getByRole("button", { name: "Save changes" }));
	await waitFor(() => expect(profile).toHaveTextContent("Updated name"));
	await interaction.click(screen.getByRole("button", { name: "Manage passkeys" }));
	expect(window.location.pathname).toBe("/wallets");
	await screen.findByText("Laptop");
	expect(passkeys.list).toHaveBeenCalledWith({
		signal: expect.any(AbortSignal),
		expectedIdentity: { ...passkeyUser, name: "Updated name" },
	});
	await interaction.click(screen.getByRole("button", { name: "Add passkey" }));
	await waitFor(() => expect(passkeys.create).toHaveBeenCalledOnce());
	expect(passkeys.create).toHaveBeenCalledWith({
		signal: expect.any(AbortSignal),
		expectedIdentity: { ...passkeyUser, name: "Updated name" },
	});
});

it("cancels SDK sign-out confirmation without ending the cookie session", async () => {
	const service = accountService();
	const interaction = userEvent.setup();
	render(<AccountPortal service={service} passkeys={passkeyService()} />);
	await interaction.click(await screen.findByRole("button", { name: "Sign out" }));
	const dialog = screen.getByRole("dialog", { name: "Are you sure you want to sign out?" });
	expect(within(dialog).getByText(/Continue with passkey/)).toBeVisible();
	expect(service.signOut).not.toHaveBeenCalled();
	await interaction.click(within(dialog).getByRole("button", { name: "Cancel" }));
	await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
	expect(screen.getByRole("heading", { name: "Your account" })).toBeVisible();
	expect(service.signOut).not.toHaveBeenCalled();
});

it("does not reuse the sign-out gesture for immediate sign-in", async () => {
	vi.stubGlobal(
		"navigator",
		Object.assign(Object.create(navigator), { userActivation: { isActive: true } }),
	);
	try {
		const service = accountService();
		const passkeys = {
			...passkeyService(),
			tryImmediateSignIn: vi
				.fn<NonNullable<PortalPasskeyService["tryImmediateSignIn"]>>()
				.mockResolvedValue({ status: "authenticated", user }),
		};
		const interaction = userEvent.setup();
		const view = render(<AccountPortal service={service} passkeys={passkeys} />);
		await interaction.click(await screen.findByRole("button", { name: "Sign out" }));
		expect(service.signOut).not.toHaveBeenCalled();
		await interaction.click(
			within(screen.getByRole("dialog", { name: "Are you sure you want to sign out?" })).getByRole(
				"button",
				{ name: "Sign out" },
			),
		);
		await screen.findByRole("button", { name: "Sign in" });
		expect(passkeys.tryImmediateSignIn).not.toHaveBeenCalled();
		view.rerender(<AccountPortal service={service} passkeys={passkeys} emailEnabled={false} />);
		expect(passkeys.tryImmediateSignIn).not.toHaveBeenCalled();
		const replacementService = accountService();
		replacementService.getSession.mockResolvedValueOnce(null);
		view.rerender(
			<AccountPortal service={replacementService} passkeys={passkeys} emailEnabled={false} />,
		);
		await waitFor(() => expect(replacementService.getSession).toHaveBeenCalledOnce());
		expect(passkeys.tryImmediateSignIn).not.toHaveBeenCalled();
		await interaction.click(screen.getByRole("button", { name: "Sign in" }));
		await interaction.click(screen.getByRole("button", { name: "Continue with passkey" }));
		await screen.findByRole("heading", { name: "Your account" });
		expect(passkeys.signIn).toHaveBeenCalledOnce();
		expect(passkeys.tryImmediateSignIn).not.toHaveBeenCalled();
	} finally {
		vi.unstubAllGlobals();
	}
});

it("retains the passkey list across account navigation and offers phone enrollment", async () => {
	const interaction = userEvent.setup();
	const passkeys = passkeyService();
	render(<AccountPortal service={accountService()} passkeys={passkeys} />);
	await interaction.click(await screen.findByRole("link", { name: "Wallets" }));
	expect(window.location.pathname).toBe("/wallets");
	await screen.findByText("Laptop");
	await interaction.click(screen.getByRole("link", { name: "Account" }));
	expect(screen.queryByText("Your account. Your access.")).not.toBeInTheDocument();
	await interaction.click(screen.getByRole("link", { name: "Wallets" }));
	expect(screen.getByText("Laptop")).toBeVisible();
	expect(passkeys.list).toHaveBeenCalledTimes(1);
	await interaction.click(screen.getByRole("button", { name: "Add phone passkey" }));
	expect(passkeys.create).toHaveBeenCalledWith({
		signal: expect.any(AbortSignal),
		expectedIdentity: user,
		authenticator: "hybrid",
	});
	expect(vegakeyToast.success).toHaveBeenCalledWith("Phone passkey added.", {
		id: "account-passkey-action",
	});
	expect(passkeys.list).toHaveBeenCalledTimes(2);
});

it("adds email authentication to the same passkey account after code verification", async () => {
	const interaction = userEvent.setup();
	const service = accountService();
	service.getSession.mockResolvedValue({ ...user, email: null });
	const linked = {
		...service,
		startEmailLink: vi.fn().mockResolvedValue(undefined),
		verifyEmailLink: vi.fn().mockResolvedValue(user),
	};
	render(<AccountPortal service={linked} passkeys={passkeyService()} />);
	await interaction.click(await screen.findByRole("button", { name: "Add email" }));
	await interaction.type(screen.getByLabelText("Email address"), user.email);
	await interaction.click(screen.getByRole("button", { name: "Send code" }));
	expect(linked.startEmailLink).toHaveBeenCalledWith({
		email: user.email,
		expectedAccountId: user.id,
	});
	await interaction.type(await screen.findByLabelText("Verification code"), "123456");
	await interaction.click(screen.getByRole("button", { name: "Verify email" }));
	expect(linked.verifyEmailLink).toHaveBeenCalledWith({
		email: user.email,
		otp: "123456",
		expectedAccountId: user.id,
	});
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: "Add email" })).not.toBeInTheDocument(),
	);
	expect(screen.getByRole("region", { name: "Profile" })).toHaveTextContent(user.email);
});

it("keeps on-chain permissions on the Grants page without reading them on Account", async () => {
	const read = vi.spyOn(programGrantsService, "load");
	render(<AccountPortal service={accountService()} passkeys={passkeyService()} />);
	expect(await screen.findByRole("region", { name: "Wallet" })).toBeVisible();
	expect(screen.queryByRole("region", { name: "On-chain grants" })).not.toBeInTheDocument();
	expect(screen.getAllByText(user.email)[0]!).toBeVisible();
	expect(screen.getByRole("button", { name: "Edit profile" })).toBeEnabled();
	expect(read).not.toHaveBeenCalled();
});
