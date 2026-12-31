import { createElement, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
	popupOpen: false,
	openPopup: vi.fn(),
	closePopup: vi.fn(),
	signedIn: null as "email" | "passkey" | null,
	setSignIn: vi.fn(),
	revoke: vi.fn(),
	signOut: vi.fn(),
	resetPasskey: vi.fn(),
}));
vi.mock("@vegakey/widget", async (importOriginal) => ({
	...(await importOriginal<typeof import("@vegakey/widget")>()),
	VegakeyAccountButton: (props: {
		label: string;
		"aria-label": string;
		onClick: () => void;
		disabled: boolean;
	}) =>
		createElement(
			"button",
			{
				"aria-label": props["aria-label"],
				onClick: props.onClick,
				disabled: props.disabled,
			},
			props.label,
		),
}));
vi.mock("./account-preview-dialog", () => ({
	AccountPreviewDialog: ({ mode }: { mode: string }) =>
		createElement("div", { "data-testid": "opened-mode" }, mode),
}));
vi.mock("./account-integration", () => ({ AccountIntegration: () => null }));
vi.mock("./components/portal-header", () => ({ PortalHeader: () => null }));
vi.mock("./vegakey-transitions", () => ({
	AmicroEntrance: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./use-workbench-resize", () => ({
	useWorkbenchResize: () => ({ containerRef: null, widthVariables: {}, dragSide: null }),
}));
vi.mock("./workbench-resize", () => ({ WorkbenchSeparator: () => null }));
vi.mock("./use-account-popup", () => ({
	useAccountPopup: () => ({
		isOpen: mock.popupOpen,
		open: mock.openPopup,
		close: mock.closePopup,
	}),
}));
vi.mock("./localnet-session", () => ({
	useLocalnetSession: () => false,
	revokeLocalnetSession: mock.revoke,
}));
vi.mock("./playground-sign-in", () => ({
	usePlaygroundSignIn: () => mock.signedIn,
	getPlaygroundSignIn: () => mock.signedIn,
	subscribePlaygroundSignIn: () => () => {},
	getPlaygroundSignInRevision: () => 0,
	setPlaygroundSignIn: mock.setSignIn,
}));
vi.mock("./account-email-auth", () => ({ playgroundEmailAuth: { signOut: mock.signOut } }));
vi.mock("./passkey-demo", () => ({ resetPlaygroundPasskeyDemo: mock.resetPasskey }));
vi.mock("./localnet-config", () => ({ playgroundNetwork: "localnet" }));
vi.mock("./prf-root-wallet-panel", () => ({ PrfRootWalletPanel: () => null }));
vi.mock("./grant-configuration", () => ({
	PermissionConfiguration: () => null,
	SigningConfiguration: () => null,
}));
import { App } from "./App";

beforeEach(() => {
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	);
	vi.clearAllMocks();
	mock.popupOpen = false;
	mock.signedIn = null;
	mock.revoke.mockResolvedValue(undefined);
	mock.signOut.mockResolvedValue(undefined);
	mock.resetPasskey.mockReturnValue(undefined);
	window.history.replaceState(null, "", "/");
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

it.each(["inline", "popup"] as const)("opens the single Sign in experience in %s", (surface) => {
	window.history.replaceState(null, "", `/?surface=${surface}`);
	render(createElement(App));
	fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
	expect(new URLSearchParams(window.location.search).get("experience") ?? "sign-in").toBe(
		"sign-in",
	);
	const stage = within(screen.getByTestId("account-preview-frame"));
	const launcher = stage.getByRole("button", { name: /Open sign in/ });
	expect(launcher).toHaveTextContent("Sign in");
	fireEvent.click(launcher);
	if (surface === "inline") expect(screen.getByTestId("opened-mode")).toHaveTextContent("sign-in");
	else
		expect(
			new URL(mock.openPopup.mock.calls[0]![0], window.location.href).searchParams.get("mode"),
		).toBe("sign-in");
});

it("normalizes an old sign-up URL to sign-in while retaining grant configuration", () => {
	window.history.replaceState(
		null,
		"",
		"/?experience=sign-up&permission=full-control&appearance=dark",
	);
	render(createElement(App));
	expect(screen.getByRole("button", { name: "Sign in" })).toHaveAttribute("aria-pressed", "true");
	fireEvent.click(screen.getByRole("button", { name: "Open sign in in this page" }));
	expect(screen.getByTestId("opened-mode")).toHaveTextContent("sign-in");
	expect(new URLSearchParams(window.location.search).get("permission")).toBe("full-control");
	expect(mock.setSignIn).not.toHaveBeenCalled();
});

it("navigates an existing popup when choosing another experience and then focuses it from the launcher", () => {
	window.history.replaceState(null, "", "/?surface=popup");
	mock.popupOpen = true;
	render(createElement(App));
	fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
	expect(mock.openPopup.mock.calls[0]![0]).toContain("mode=sign-in");
	expect(mock.openPopup.mock.calls[0]![2]).toBe(true);
	fireEvent.click(screen.getByRole("button", { name: "Press to find window" }));
	expect(mock.openPopup.mock.calls[1]![0]).toContain("mode=sign-in");
	expect(mock.openPopup.mock.calls[1]![2]).toBe(false);
});

it.each(["email", "passkey"] as const)(
	"waits for confirmed %s revocation on the single sign-in entry",
	async (method) => {
		window.history.replaceState(null, "", "/?experience=sign-up");
		mock.signedIn = method;
		const revoke = method === "email" ? mock.signOut : mock.revoke;
		const unrelatedRevoke = method === "email" ? mock.revoke : mock.signOut;
		let finish!: () => void;
		revoke.mockReturnValue(
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
		);
		render(createElement(App));
		fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
		await waitFor(() => expect(revoke).toHaveBeenCalledOnce());
		expect(unrelatedRevoke).not.toHaveBeenCalled();
		expect(mock.setSignIn).not.toHaveBeenCalled();
		finish();
		await waitFor(() => expect(mock.setSignIn).toHaveBeenCalledExactlyOnceWith(null));
		expect(screen.queryByTestId("opened-mode")).toBeNull();
	},
);

it.each(["email", "passkey", null] as const)(
	"signs out before resetting the demo with %s display state",
	async (method) => {
		mock.signedIn = method;
		let finish!: () => void;
		mock.signOut.mockReturnValue(
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
		);
		render(createElement(App));
		const reset = screen.getByRole("button", { name: "Reset passkey demo" });
		fireEvent.click(reset);
		expect(mock.signOut).toHaveBeenCalledOnce();
		expect(reset).toBeDisabled();
		expect(mock.closePopup).toHaveBeenCalledOnce();
		expect(mock.revoke).not.toHaveBeenCalled();
		expect(mock.setSignIn).not.toHaveBeenCalled();
		expect(mock.resetPasskey).not.toHaveBeenCalled();
		fireEvent.click(reset);
		expect(mock.signOut).toHaveBeenCalledOnce();
		finish();
		await waitFor(() => expect(reset).toBeEnabled());
		expect(mock.revoke).toHaveBeenCalledOnce();
		expect(mock.setSignIn).toHaveBeenCalledExactlyOnceWith(null);
		expect(mock.resetPasskey).toHaveBeenCalledOnce();
		expect(mock.signOut.mock.invocationCallOrder[0]).toBeLessThan(
			mock.revoke.mock.invocationCallOrder[0]!,
		);
		expect(mock.setSignIn.mock.invocationCallOrder[0]).toBeLessThan(
			mock.resetPasskey.mock.invocationCallOrder[0]!,
		);
	},
);

it("closes an open inline preview before resetting", async () => {
	render(createElement(App));
	fireEvent.click(screen.getByRole("button", { name: "Open sign in in this page" }));
	expect(screen.getByTestId("opened-mode")).toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: "Reset passkey demo" }));
	expect(screen.queryByTestId("opened-mode")).toBeNull();
	await waitFor(() => expect(mock.resetPasskey).toHaveBeenCalledOnce());
});

it.each(["account", "localnet"] as const)(
	"keeps demo data when %s sign-out cannot be confirmed",
	async (failure) => {
		mock.signedIn = "email";
		(failure === "account" ? mock.signOut : mock.revoke).mockRejectedValue(
			new Error("Revocation could not be confirmed."),
		);
		render(createElement(App));
		const reset = screen.getByRole("button", { name: "Reset passkey demo" });
		fireEvent.click(reset);
		await waitFor(() => expect(reset).toBeEnabled());
		expect(mock.setSignIn).not.toHaveBeenCalled();
		expect(mock.resetPasskey).not.toHaveBeenCalled();
		if (failure === "account") expect(mock.revoke).not.toHaveBeenCalled();
	},
);

it("stays signed out when clearing local demo data fails", async () => {
	mock.signedIn = "email";
	mock.resetPasskey.mockImplementation(() => {
		throw new Error("Storage is unavailable.");
	});
	render(createElement(App));
	const reset = screen.getByRole("button", { name: "Reset passkey demo" });
	fireEvent.click(reset);
	await waitFor(() => expect(reset).toBeEnabled());
	expect(mock.signOut).toHaveBeenCalledOnce();
	expect(mock.revoke).toHaveBeenCalledOnce();
	expect(mock.setSignIn).toHaveBeenCalledExactlyOnceWith(null);
});

it.each(["email", "passkey"] as const)(
	"retains sign-in when %s revocation fails",
	async (method) => {
		mock.signedIn = method;
		const revoke = method === "email" ? mock.signOut : mock.revoke;
		const unrelatedRevoke = method === "email" ? mock.revoke : mock.signOut;
		revoke.mockRejectedValue(new Error("Revocation could not be confirmed."));
		render(createElement(App));
		fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
		await waitFor(() => expect(revoke).toHaveBeenCalledOnce());
		await waitFor(() => expect(screen.getByRole("button", { name: "Sign out" })).toBeEnabled());
		expect(mock.setSignIn).not.toHaveBeenCalled();
		expect(unrelatedRevoke).not.toHaveBeenCalled();
		expect(screen.queryByTestId("opened-mode")).toBeNull();
	},
);
