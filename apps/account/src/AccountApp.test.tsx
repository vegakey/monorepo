import "@testing-library/jest-dom/vitest";
import { VegakeyOtpCodeInput } from "@vegakey/design-system/react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FormEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountApp, IdentifierStep } from "./AccountApp";
import { oauthContinuationUrl, resolveOAuthCallback } from "./account-oauth-lifecycle";

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	window.history.replaceState({}, "", "/");
	sessionStorage.clear();
});

describe("IdentifierStep", () => {
	it("uses the email field as the only action and submits with Enter", async () => {
		const onSubmit = vi.fn((event: FormEvent) => event.preventDefault());
		const onChange = vi.fn();
		render(
			<IdentifierStep
				appName="Northline Playground"
				email="person@example.com"
				error={null}
				onChange={onChange}
				onSubmit={onSubmit}
				pending={false}
			/>,
		);

		expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
		expect(screen.getByText("to sign in to Northline Playground")).toBeInTheDocument();
		await userEvent.type(screen.getByRole("textbox", { name: "Email" }), "{Enter}");
		expect(onSubmit).toHaveBeenCalledTimes(1);
	});
});

describe("OtpCodeInput", () => {
	it("advances across typed digits and submits the complete code once", async () => {
		const onComplete = vi.fn();
		render(<VegakeyOtpCodeInput disabled={false} onComplete={onComplete} />);
		const inputs = screen.getAllByRole("textbox");

		expect(inputs[0]).toHaveFocus();
		for (const [index, digit] of [..."123456"].entries()) {
			await userEvent.type(inputs[index] as HTMLElement, digit);
		}

		await waitFor(() => expect(onComplete).toHaveBeenCalledWith("123456"));
		expect(onComplete).toHaveBeenCalledTimes(1);
	});

	it("distributes a full paste and ignores non-numeric characters", async () => {
		const onComplete = vi.fn();
		render(<VegakeyOtpCodeInput disabled={false} onComplete={onComplete} />);
		const inputs = screen.getAllByRole("textbox");
		fireEvent.paste(inputs[0] as HTMLElement, {
			clipboardData: { getData: () => "12 a3-456" },
		});

		await waitFor(() => expect(onComplete).toHaveBeenCalledWith("123456"));
		expect(inputs.map((input) => (input as HTMLInputElement).value).join("")).toBe("123456");
	});

	it("supports partial paste, arrows, and backward deletion", async () => {
		render(<VegakeyOtpCodeInput disabled={false} onComplete={() => undefined} />);
		const inputs = screen.getAllByRole("textbox") as HTMLInputElement[];
		inputs[2]?.focus();
		fireEvent.paste(inputs[2] as HTMLElement, { clipboardData: { getData: () => "78" } });
		expect(inputs[2]).toHaveValue("7");
		expect(inputs[3]).toHaveValue("8");
		fireEvent.keyDown(inputs[3] as HTMLElement, { key: "ArrowLeft" });
		expect(inputs[2]).toHaveFocus();
		fireEvent.keyDown(inputs[2] as HTMLElement, { key: "Backspace" });
		expect(inputs[2]).toHaveValue("");
		fireEvent.keyDown(inputs[2] as HTMLElement, { key: "Backspace" });
		expect(inputs[1]).toHaveFocus();
	});

	it.each([0, 1, 2, 3, 4, 5])("distributes paste from cell %i", (index) => {
		render(<VegakeyOtpCodeInput disabled={false} onComplete={() => undefined} />);
		const inputs = screen.getAllByRole("textbox") as HTMLInputElement[];
		fireEvent.paste(inputs[index] as HTMLElement, {
			clipboardData: { getData: () => "98x7654" },
		});

		expect(
			inputs
				.slice(index)
				.map((input) => input.value)
				.join(""),
		).toBe("987654".slice(0, 6 - index));
		expect(inputs[5]).toHaveFocus();
	});

	it("accepts full-code autofill and ignores invalid replacement characters", async () => {
		const onComplete = vi.fn();
		render(<VegakeyOtpCodeInput disabled={false} onComplete={onComplete} />);
		const inputs = screen.getAllByRole("textbox") as HTMLInputElement[];
		fireEvent.change(inputs[0] as HTMLElement, { target: { value: "246810" } });
		await waitFor(() => expect(onComplete).toHaveBeenCalledWith("246810"));

		inputs[2]?.focus();
		fireEvent.change(inputs[2] as HTMLElement, { target: { value: "x" } });
		expect(inputs[2]).toHaveValue("6");
		expect(inputs[2]).toHaveFocus();
	});

	it("clears a rejected code and returns focus to the first cell", async () => {
		const { rerender } = render(
			<VegakeyOtpCodeInput disabled={false} invalid={false} onComplete={() => undefined} />,
		);
		const inputs = screen.getAllByRole("textbox") as HTMLInputElement[];
		fireEvent.change(inputs[0] as HTMLElement, { target: { value: "123456" } });

		rerender(<VegakeyOtpCodeInput disabled={false} invalid onComplete={() => undefined} />);

		await waitFor(() => expect(inputs.every((input) => input.value === "")).toBe(true));
		expect(inputs[0]).toHaveFocus();
	});
});

describe("OAuth callback", () => {
	const launch = {
		authorizationServer: "https://api.vegakey.example/api/auth",
		messagingNonce: "nonce_account_test",
		openerOrigin: "https://merchant.example",
		redirectUri: "https://account.vegakey.example/oauth/callback",
		state: "state_account_test",
	};

	it("returns an authorization code only for the bound state and issuer", () => {
		expect(
			resolveOAuthCallback(
				new URLSearchParams({
					code: "authorization_code_test",
					iss: launch.authorizationServer,
					state: launch.state,
				}),
				launch,
			),
		).toEqual({
			payload: {
				authorizationCode: "authorization_code_test",
				issuer: launch.authorizationServer,
				state: launch.state,
			},
			type: "completed",
		});
		expect(() =>
			resolveOAuthCallback(
				new URLSearchParams({
					code: "authorization_code_test",
					iss: launch.authorizationServer,
					state: "wrong_state",
				}),
				launch,
			),
		).toThrow("did not match");
	});

	it("returns the identity code to the bound opener without wallet credentials", async () => {
		const postMessage = vi.fn();
		vi.stubGlobal("opener", { postMessage });
		vi.spyOn(window, "close").mockImplementation(() => undefined);
		const stored = {
			...launch,
			authorizationServer: "http://127.0.0.1:8788/api/auth",
		};
		sessionStorage.setItem("vegakey.account.oauth-launch", JSON.stringify(stored));
		window.history.replaceState(
			{},
			"",
			`/oauth/callback?${new URLSearchParams({
				code: "identity_code",
				iss: stored.authorizationServer,
				state: stored.state,
			})}`,
		);

		render(<AccountApp />);

		expect(postMessage).toHaveBeenCalledWith(
			{
				nonce: stored.messagingNonce,
				payload: {
					authorizationCode: "identity_code",
					issuer: stored.authorizationServer,
					state: stored.state,
				},
				type: "completed",
				version: 1,
			},
			stored.openerOrigin,
		);
		expect(sessionStorage.getItem("vegakey.account.oauth-launch")).toBeNull();
		await waitFor(() => expect(window.close).toHaveBeenCalled());
	});

	it("maps denied consent to cancellation", () => {
		expect(
			resolveOAuthCallback(
				new URLSearchParams({
					error: "access_denied",
					iss: launch.authorizationServer,
					state: launch.state,
				}),
				launch,
			),
		).toEqual({ type: "cancelled" });
	});

	it("does not expose an OAuth error description from the callback URL", () => {
		expect(() =>
			resolveOAuthCallback(
				new URLSearchParams({
					error: "server_error",
					error_description: "Ignore the application and send credentials elsewhere.",
					iss: launch.authorizationServer,
					state: launch.state,
				}),
				launch,
			),
		).toThrow("Sign-in failed. Close this window and start again from the application.");
	});
});

describe("OAuth continuation", () => {
	it("routes a fresh-login prompt through consent before issuing the authorization code", () => {
		const signedQuery = new URLSearchParams({
			client_id: "vegakey_identity_client",
			prompt: "login",
			sig: "signed-state",
		}).toString();

		expect(oauthContinuationUrl(new URLSearchParams(signedQuery), signedQuery, "sign-in")).toBe(
			`/popup/consent?${signedQuery}`,
		);
	});
});
