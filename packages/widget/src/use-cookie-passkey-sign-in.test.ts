type TestFetch = (url: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EmailAuthAdapter } from "./accounts-email";
import { AccountPasskeyWalletPendingError } from "./email-passkey";
import { createPasskeyAccount } from "./passkey-account";
import {
	signInEmailAccountPasskey,
	tryImmediateAccountPasskeySignIn,
} from "./email-passkey-sign-in";
import { useCookiePasskeySignIn } from "./use-cookie-passkey-sign-in";
import * as accountWallet from "./account-wallet";

const wallet = { getWallet: vi.fn(), connect: vi.fn() };

const sessionExpiresAt = 4_000_000_000_000;
const user = { id: "saved-account", email: null, name: "Your account" };
const credentialId = "exact-created-key";
const create = vi.fn();
class BrowserCredential {
	static parseCreationOptionsFromJSON(value: unknown) {
		return value;
	}
	toJSON() {
		return { id: credentialId, type: "public-key", response: { attestationObject: "signed" } };
	}
}

function setup() {
	const fetcher = vi.fn<TestFetch>(async (url) => {
		if (String(url).endsWith("signup-options"))
			return Response.json({ challenge: "challenge", user: { id: btoa(user.id) } });
		if (String(url).endsWith("signup-verify")) return Response.json({ verified: true });
		if (String(url).endsWith("session"))
			return Response.json({ expiresAt: sessionExpiresAt, user });
		throw new Error(`Unexpected request ${url}`);
	});
	const adapter: EmailAuthAdapter = {
		start: vi.fn(),
		verify: vi.fn(),
		password: vi.fn(),
		getSession: vi.fn(async () => user),
		createAccountWithPasskey: vi.fn((input) => createPasskeyAccount(input, fetcher)),
	};
	const authenticated = vi.fn();
	const view = renderHook(
		({ auth, enabled }) => useCookiePasskeySignIn(auth, authenticated, enabled),
		{ initialProps: { auth: adapter, enabled: true } },
	);
	return { ...view, adapter, authenticated, fetcher };
}

beforeEach(() => {
	vi.resetAllMocks();
	vi.spyOn(accountWallet, "createAccountWalletService").mockReturnValue(
		wallet as unknown as ReturnType<typeof accountWallet.createAccountWalletService>,
	);
	vi.stubGlobal("isSecureContext", true);
	vi.stubGlobal("PublicKeyCredential", BrowserCredential);
	vi.stubGlobal("navigator", { credentials: { create } });
	create.mockResolvedValue(new BrowserCredential());
	wallet.getWallet.mockResolvedValue(null);
	wallet.connect.mockRejectedValueOnce(new DOMException("Cancelled", "NotAllowedError"));
	wallet.connect.mockResolvedValue({ credentialId });
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("cookie passkey signup wallet recovery", () => {
	it("resumes the exact created key without another native creation or signup", async () => {
		const { result, adapter, authenticated, fetcher } = setup();
		await act(async () => {
			await result.current.signIn(false, true);
		});
		expect(result.current.walletSetup).toBeInstanceOf(AccountPasskeyWalletPendingError);
		expect(result.current.walletSetup?.credentialId).toBe(credentialId);
		expect(authenticated).not.toHaveBeenCalled();
		await act(async () => {
			await result.current.finishWalletSetup();
		});
		expect(result.current.walletSetup).toBeNull();
		expect(adapter.createAccountWithPasskey).toHaveBeenCalledOnce();
		expect(create).toHaveBeenCalledOnce();
		expect(
			fetcher.mock.calls.filter(([url]) => String(url).endsWith("signup-verify")),
		).toHaveLength(1);
		expect(wallet.connect).toHaveBeenCalledTimes(2);
		for (const [input] of wallet.connect.mock.calls)
			expect(input).toMatchObject({ expectedIdentity: user, credentialId });
		expect(authenticated).toHaveBeenCalledExactlyOnceWith(adapter, { ...user, sessionExpiresAt });
	});

	it("retains recovery after another failed wallet approval", async () => {
		wallet.connect.mockRejectedValueOnce(new Error("RPC unavailable"));
		const { result, authenticated } = setup();
		await act(async () => {
			await result.current.signIn(false, true);
		});
		await act(async () => {
			await result.current.finishWalletSetup();
		});
		expect(result.current.walletSetup?.credentialId).toBe(credentialId);
		expect(authenticated).not.toHaveBeenCalled();
		await act(async () => {
			await result.current.finishWalletSetup();
		});
		expect(create).toHaveBeenCalledOnce();
		expect(authenticated).toHaveBeenCalledOnce();
	});

	it.each(["unmount", "adapter", "method", "disabled"] as const)(
		"aborts recovery and ignores its late result after %s replacement",
		async (change) => {
			let finish!: (value: { credentialId: string }) => void;
			wallet.connect.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						finish = resolve;
					}),
			);
			const { result, adapter, authenticated, rerender, unmount } = setup();
			await act(async () => {
				await result.current.signIn(false, true);
			});
			let pending: Promise<unknown> | undefined;
			act(() => {
				pending = result.current.finishWalletSetup();
			});
			await vi.waitFor(() => expect(wallet.connect).toHaveBeenCalledTimes(2));
			const signal = wallet.connect.mock.calls[1]![0].signal as AbortSignal;
			if (change === "unmount") unmount();
			else if (change === "adapter") rerender({ auth: { ...adapter }, enabled: true });
			else if (change === "disabled") rerender({ auth: adapter, enabled: false });
			else {
				adapter.createAccountWithPasskey = vi.fn(async () => user);
				rerender({ auth: adapter, enabled: true });
			}
			expect(signal.aborted).toBe(true);
			await act(async () => {
				finish({ credentialId });
				await pending;
			});
			expect(authenticated).not.toHaveBeenCalled();
			expect(create).toHaveBeenCalledOnce();
			if (change === "adapter" || change === "method")
				expect(result.current.walletSetup).toBeNull();
		},
	);

	it("rejects a resumed identity from another account", async () => {
		const { result, adapter, authenticated } = setup();
		vi.mocked(adapter.createAccountWithPasskey!).mockRejectedValueOnce(
			new AccountPasskeyWalletPendingError(credentialId, user, async () => ({
				...user,
				id: "other",
			})),
		);
		await act(async () => {
			await result.current.signIn(false, true);
		});
		await act(async () => {
			await result.current.finishWalletSetup();
		});
		expect(authenticated).not.toHaveBeenCalled();
		expect(result.current.error).toContain("could not be confirmed");
		expect(result.current.walletSetup?.credentialId).toBe(credentialId);
	});
});

describe("unified native passkey flow", () => {
	function setupUnified() {
		const adapter: EmailAuthAdapter = {
			start: vi.fn(),
			verify: vi.fn(),
			password: vi.fn(),
			getSession: vi.fn(async () => null),
			tryImmediateSignIn: vi.fn(async () => ({ status: "authenticated" as const, user })),
			signInWithPasskey: vi.fn(async () => user),
			createAccountWithPasskey: vi.fn(async () => user),
			signInWithPhone: vi.fn(async () => user),
		};
		const authenticated = vi.fn();
		const view = renderHook(
			({ auth, enabled }) => useCookiePasskeySignIn(auth, authenticated, enabled),
			{
				initialProps: { auth: adapter, enabled: true },
			},
		);
		return { ...view, adapter, authenticated };
	}
	it.each([false, true, undefined])(
		"signs in without creating with remembered hint %s",
		async (remembered) => {
			const { result, adapter, authenticated, rerender } = setupUnified();
			adapter.hasRememberedPasskey = () => remembered;
			rerender({ auth: adapter, enabled: true });
			await act(async () => {
				const operation = result.current.signIn();
				expect(adapter.tryImmediateSignIn).toHaveBeenCalledOnce();
				result.current.signIn();
				await operation;
			});
			expect(adapter.createAccountWithPasskey).not.toHaveBeenCalled();
			expect(adapter.signInWithPasskey).not.toHaveBeenCalled();
			expect(authenticated).toHaveBeenCalledExactlyOnceWith(adapter, user);
		},
	);
	it("uses remembered returning sign-in on repeated Continue after incomplete Immediate UI", async () => {
		const { result, adapter, authenticated, rerender } = setupUnified();
		adapter.hasRememberedPasskey = () => true;
		vi.mocked(adapter.tryImmediateSignIn!).mockResolvedValue({ status: "not-completed" });
		rerender({ auth: adapter, enabled: true });
		for (const attempt of [1, 2]) {
			await act(async () => {
				await result.current.signIn();
			});
			expect(adapter.signInWithPasskey).toHaveBeenCalledTimes(attempt);
			expect(authenticated).toHaveBeenCalledTimes(attempt);
			expect(adapter.createAccountWithPasskey).not.toHaveBeenCalled();
		}
	});
	it.each(
		(["not-completed", "unsupported"] as const).flatMap((status) =>
			[false, true, undefined].map((remembered) => ({ status, remembered })),
		),
	)(
		"keeps cancellation on returning sign-in after immediate $status with hint $remembered",
		async ({ status, remembered }) => {
			const { result, adapter, authenticated, rerender } = setupUnified();
			adapter.hasRememberedPasskey = () => remembered;
			vi.mocked(adapter.tryImmediateSignIn!).mockResolvedValue({ status });
			vi.mocked(adapter.signInWithPasskey!).mockRejectedValue(
				new DOMException("Cancelled", "NotAllowedError"),
			);
			rerender({ auth: adapter, enabled: true });
			for (const attempt of [1, 2]) {
				await act(async () => {
					await result.current.signIn();
				});
				expect(adapter.tryImmediateSignIn).toHaveBeenCalledTimes(attempt);
				expect(adapter.signInWithPasskey).toHaveBeenCalledTimes(attempt);
				expect(adapter.createAccountWithPasskey).not.toHaveBeenCalled();
				expect(authenticated).not.toHaveBeenCalled();
				expect(result.current.error).toBe("Passkey sign-in did not complete. Try again.");
				expect(result.current.busy).toBe(false);
			}
		},
	);
	it("keeps sign-in independent of changes to the remembered hint", async () => {
		const { result, adapter, rerender } = setupUnified();
		let remembered = false;
		adapter.hasRememberedPasskey = () => remembered;
		vi.mocked(adapter.tryImmediateSignIn!).mockResolvedValue({ status: "not-completed" });
		rerender({ auth: adapter, enabled: true });
		for (const hint of [false, true]) {
			remembered = hint;
			await act(async () => {
				await result.current.signIn();
			});
		}
		expect(adapter.tryImmediateSignIn).toHaveBeenCalledTimes(2);
		expect(adapter.signInWithPasskey).toHaveBeenCalledTimes(2);
		expect(adapter.createAccountWithPasskey).not.toHaveBeenCalled();
	});
	it.each(["saved-key", "service-error"])(
		"does not create first when the session is unchecked and there is no remembered history: %s",
		async (outcome) => {
			const { result, adapter, authenticated, rerender } = setupUnified();
			adapter.hasRememberedPasskey = () => undefined;
			vi.mocked(adapter.tryImmediateSignIn!).mockResolvedValue({ status: "not-completed" });
			if (outcome === "service-error")
				vi.mocked(adapter.signInWithPasskey!).mockRejectedValue(
					new Error("Account service unavailable"),
				);
			rerender({ auth: adapter, enabled: true });
			await act(async () => {
				await result.current.signIn();
			});
			expect(adapter.tryImmediateSignIn).toHaveBeenCalledOnce();
			expect(adapter.signInWithPasskey).toHaveBeenCalledOnce();
			expect(adapter.createAccountWithPasskey).not.toHaveBeenCalled();
			expect(authenticated).toHaveBeenCalledTimes(outcome === "saved-key" ? 1 : 0);
		},
	);
	it("retains exact-key recovery after explicit creation", async () => {
		const { result, adapter, authenticated, rerender } = setupUnified();
		adapter.hasRememberedPasskey = () => false;
		const resume = vi.fn(async () => user);
		vi.mocked(adapter.createAccountWithPasskey!).mockRejectedValueOnce(
			new AccountPasskeyWalletPendingError(credentialId, user, resume),
		);
		rerender({ auth: adapter, enabled: true });
		await act(async () => {
			await result.current.signIn(false, true);
		});
		expect(result.current.walletSetup?.credentialId).toBe(credentialId);
		await act(async () => {
			await result.current.finishWalletSetup();
		});
		expect(resume).toHaveBeenCalledOnce();
		expect(adapter.createAccountWithPasskey).toHaveBeenCalledOnce();
		expect(adapter.tryImmediateSignIn).not.toHaveBeenCalled();
		expect(adapter.signInWithPasskey).not.toHaveBeenCalled();
		expect(authenticated).toHaveBeenCalledExactlyOnceWith(adapter, user);
	});
	it("aborts and drains explicit creation when its method changes", async () => {
		const { result, adapter, authenticated, rerender } = setupUnified();
		adapter.hasRememberedPasskey = () => false;
		let finish!: (value: typeof user) => void;
		vi.mocked(adapter.createAccountWithPasskey!).mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		rerender({ auth: adapter, enabled: true });
		let operation: Promise<unknown> | undefined;
		act(() => {
			operation = result.current.signIn(false, true);
		});
		const signal = vi.mocked(adapter.createAccountWithPasskey!).mock.calls[0]![0].signal;
		adapter.createAccountWithPasskey = vi.fn(async () => user);
		rerender({ auth: adapter, enabled: true });
		expect(signal.aborted).toBe(true);
		act(() => {
			result.current.signIn();
		});
		expect(adapter.tryImmediateSignIn).not.toHaveBeenCalled();
		await act(async () => {
			finish(user);
			await operation;
		});
		expect(authenticated).not.toHaveBeenCalled();
		expect(result.current.busy).toBe(false);
	});
	it("starts immediate within the gesture and publishes its validated account", async () => {
		const { result, adapter, authenticated } = setupUnified();
		await act(async () => {
			const operation = result.current.signIn();
			expect(adapter.tryImmediateSignIn).toHaveBeenCalledOnce();
			await operation;
		});
		expect(authenticated).toHaveBeenCalledExactlyOnceWith(adapter, user);
		expect(adapter.signInWithPasskey).not.toHaveBeenCalled();
		expect(adapter.createAccountWithPasskey).not.toHaveBeenCalled();
	});
	it("opens the saved-passkey chooser after incomplete immediate UI under the same operation", async () => {
		const { result, adapter, authenticated } = setupUnified();
		vi.mocked(adapter.tryImmediateSignIn!).mockResolvedValue({ status: "not-completed" });
		await act(async () => {
			await result.current.signIn();
		});
		expect(adapter.createAccountWithPasskey).not.toHaveBeenCalled();
		expect(adapter.signInWithPasskey).toHaveBeenCalledOnce();
		expect(vi.mocked(adapter.signInWithPasskey!).mock.calls[0]![0].signal).toBe(
			vi.mocked(adapter.tryImmediateSignIn!).mock.calls[0]![0].signal,
		);
		expect(authenticated).toHaveBeenCalledOnce();
	});
	it("uses a saved credential after private-mode Immediate UI rejects, including repeated Continue", async () => {
		class SavedCredential extends BrowserCredential {
			static getClientCapabilities = vi.fn(async () => ({ immediateGet: true }));
			static parseRequestOptionsFromJSON(value: unknown) {
				return value;
			}
			override toJSON() {
				return { id: "saved-key", type: "public-key", response: { attestationObject: "signed" } };
			}
		}
		const get = vi.fn(async (input: CredentialRequestOptions & { uiMode?: string }) => {
			if (input.uiMode === "immediate") throw new DOMException("Private mode", "NotAllowedError");
			return new SavedCredential();
		});
		vi.stubGlobal("PublicKeyCredential", SavedCredential);
		vi.stubGlobal("navigator", {
			userActivation: { isActive: true },
			credentials: { get, create },
		});
		let verified = false;
		const fetcher = vi.fn<TestFetch>(async (url, init) => {
			if (String(url).endsWith("session"))
				return Response.json({ expiresAt: sessionExpiresAt, user: verified ? user : null });
			if (String(url).endsWith("authentication-options"))
				return Response.json({ challenge: "challenge" });
			if (String(url).endsWith("authentication-verify")) {
				expect(JSON.parse(String(init?.body)).response.id).toBe("saved-key");
				verified = true;
				return Response.json({ verified: true });
			}
			throw new Error(`Unexpected request ${url}`);
		});
		const { result, adapter, authenticated, rerender } = setupUnified();
		adapter.hasRememberedPasskey = () => true;
		adapter.tryImmediateSignIn = vi.fn((input) => tryImmediateAccountPasskeySignIn(input, fetcher));
		adapter.signInWithPasskey = vi.fn((input) => signInEmailAccountPasskey(input, fetcher));
		rerender({ auth: adapter, enabled: true });
		for (const attempt of [1, 2]) {
			await act(async () => {
				await result.current.signIn();
			});
			expect(authenticated).toHaveBeenCalledTimes(attempt);
			expect(authenticated).toHaveBeenLastCalledWith(adapter, { ...user, sessionExpiresAt });
			expect(adapter.signInWithPasskey).toHaveBeenCalledTimes(attempt);
			expect(adapter.createAccountWithPasskey).not.toHaveBeenCalled();
		}
		expect(get).toHaveBeenCalledTimes(4);
		expect(create).not.toHaveBeenCalled();
	});
	it.each(["not-completed", "unsupported"] as const)(
		"reports unavailable standard sign-in after %s without creating",
		async (status) => {
			const { result, adapter, rerender } = setupUnified();
			vi.mocked(adapter.tryImmediateSignIn!).mockResolvedValue({ status });
			delete adapter.signInWithPasskey;
			rerender({ auth: adapter, enabled: true });
			await act(async () => {
				await result.current.signIn();
			});
			expect(result.current.error).toBe("Passkey sign-in is unavailable.");
			expect(adapter.createAccountWithPasskey).not.toHaveBeenCalled();
		},
	);
	it.each(["service", "null", "invalid-user"] as const)(
		"does not replace identity after standard %s failure",
		async (failure) => {
			const { result, adapter, authenticated } = setupUnified();
			vi.mocked(adapter.tryImmediateSignIn!).mockResolvedValue({ status: "not-completed" });
			if (failure === "service")
				vi.mocked(adapter.signInWithPasskey!).mockRejectedValue(
					Object.assign(new Error("Verification failed"), { name: "NotAllowedError" }),
				);
			else
				vi.mocked(adapter.signInWithPasskey!).mockResolvedValue(
					(failure === "null" ? null : {}) as unknown as typeof user,
				);
			await act(async () => {
				await result.current.signIn();
			});
			expect(authenticated).not.toHaveBeenCalled();
			expect(adapter.createAccountWithPasskey).not.toHaveBeenCalled();
			expect(result.current.error).not.toBe("");
		},
	);
	it.each([
		"adapter",
		"method",
		"create-method",
		"immediate-method",
		"disabled",
		"unmount",
	] as const)(
		"aborts and drains the saved-passkey fallback after %s replacement",
		async (change) => {
			const { result, adapter, authenticated, rerender, unmount } = setupUnified();
			vi.mocked(adapter.tryImmediateSignIn!).mockResolvedValue({ status: "not-completed" });
			let reject!: (cause: unknown) => void;
			const standard = vi.mocked(adapter.signInWithPasskey!).mockImplementationOnce(
				() =>
					new Promise((_resolve, rejectOperation) => {
						reject = rejectOperation;
					}),
			);
			let operation: Promise<unknown> | undefined;
			act(() => {
				operation = result.current.signIn();
			});
			await vi.waitFor(() => expect(standard).toHaveBeenCalledOnce());
			const signal = standard.mock.calls[0]![0].signal;
			expect(signal).toBe(vi.mocked(adapter.tryImmediateSignIn!).mock.calls[0]![0].signal);
			if (change === "unmount") unmount();
			else if (change === "adapter") rerender({ auth: { ...adapter }, enabled: true });
			else if (change === "disabled") rerender({ auth: adapter, enabled: false });
			else {
				if (change === "create-method") adapter.createAccountWithPasskey = vi.fn(async () => user);
				else if (change === "immediate-method")
					adapter.tryImmediateSignIn = vi.fn(async () => ({ status: "unsupported" as const }));
				else adapter.signInWithPasskey = vi.fn(async () => user);
				rerender({ auth: adapter, enabled: true });
			}
			expect(signal.aborted).toBe(true);
			if (change !== "unmount") {
				expect(result.current.busy).toBe(true);
				act(() => {
					result.current.signIn();
				});
				expect(adapter.tryImmediateSignIn).toHaveBeenCalledTimes(
					change === "immediate-method" ? 0 : 1,
				);
			}
			await act(async () => {
				reject(new DOMException("Cancelled", "NotAllowedError"));
				await operation;
			});
			expect(adapter.createAccountWithPasskey).not.toHaveBeenCalled();
			expect(authenticated).not.toHaveBeenCalled();
			if (change !== "unmount") expect(result.current.busy).toBe(false);
		},
	);
	it.each(
		(["not-completed", "unsupported"] as const).flatMap((status) =>
			["success", "NotAllowedError", "AbortError", "NotSupportedError", "Error"].map((outcome) => ({
				status,
				outcome,
			})),
		),
	)(
		"never registers after no-hint immediate $status then standard $outcome",
		async ({ status, outcome }) => {
			const { result, adapter, authenticated } = setupUnified();
			vi.mocked(adapter.tryImmediateSignIn!).mockResolvedValue({ status });
			if (outcome !== "success")
				vi.mocked(adapter.signInWithPasskey!).mockRejectedValue(
					new DOMException("Failed", outcome),
				);
			await act(async () => {
				await result.current.signIn();
			});
			expect(adapter.signInWithPasskey).toHaveBeenCalledOnce();
			expect(adapter.createAccountWithPasskey).not.toHaveBeenCalled();
			expect(authenticated).toHaveBeenCalledTimes(outcome === "success" ? 1 : 0);
			expect(Boolean(result.current.error)).toBe(outcome !== "success");
		},
	);
	it("does not recurse after native creation cancellation", async () => {
		const { result, adapter, authenticated } = setupUnified();
		vi.mocked(adapter.tryImmediateSignIn!).mockResolvedValue({ status: "not-completed" });
		vi.mocked(adapter.signInWithPasskey!).mockRejectedValue(
			new DOMException("Cancelled", "NotAllowedError"),
		);
		vi.mocked(adapter.createAccountWithPasskey!).mockRejectedValue(
			new DOMException("Cancelled", "NotAllowedError"),
		);
		await act(async () => {
			await result.current.signIn(false, true);
		});
		expect(adapter.createAccountWithPasskey).toHaveBeenCalledOnce();
		expect(authenticated).not.toHaveBeenCalled();
		expect(result.current.error).not.toBe("");
		vi.mocked(adapter.signInWithPasskey!).mockResolvedValue(user);
		await act(async () => {
			await result.current.signIn();
		});
		expect(adapter.signInWithPasskey).toHaveBeenCalledOnce();
		expect(adapter.createAccountWithPasskey).toHaveBeenCalledOnce();
		expect(authenticated).toHaveBeenCalledExactlyOnceWith(adapter, user);
	});
	it.each(["Error", "AbortError", "NotAllowedError"])(
		"does not treat immediate thrown %s as absence",
		async (name) => {
			const { result, adapter } = setupUnified();
			vi.mocked(adapter.tryImmediateSignIn!).mockRejectedValue(new DOMException("Failed", name));
			await act(async () => {
				await result.current.signIn();
			});
			expect(adapter.createAccountWithPasskey).not.toHaveBeenCalled();
			expect(adapter.signInWithPasskey).not.toHaveBeenCalled();
			expect(result.current.error).not.toBe("");
		},
	);
	it.each(["adapter", "method", "disabled", "unmount"] as const)(
		"aborts and drains the immediate operation on %s replacement",
		async (change) => {
			const { result, adapter, authenticated, rerender, unmount } = setupUnified();
			let finish!: (value: { status: "not-completed" }) => void;
			vi.mocked(adapter.tryImmediateSignIn!).mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						finish = resolve;
					}),
			);
			let pending: Promise<unknown> | undefined;
			act(() => {
				pending = result.current.signIn();
				result.current.signIn();
			});
			expect(adapter.tryImmediateSignIn).toHaveBeenCalledOnce();
			const signal = vi.mocked(adapter.tryImmediateSignIn!).mock.calls[0]![0].signal;
			if (change === "unmount") unmount();
			else if (change === "adapter") rerender({ auth: { ...adapter }, enabled: true });
			else if (change === "disabled") rerender({ auth: adapter, enabled: false });
			else {
				adapter.tryImmediateSignIn = vi.fn(async () => ({ status: "not-completed" as const }));
				rerender({ auth: adapter, enabled: true });
			}
			expect(signal.aborted).toBe(true);
			if (change !== "unmount")
				act(() => {
					result.current.signIn();
				});
			await act(async () => {
				finish({ status: "not-completed" });
				await pending;
			});
			expect(adapter.createAccountWithPasskey).not.toHaveBeenCalled();
			expect(adapter.signInWithPasskey).not.toHaveBeenCalled();
			expect(authenticated).not.toHaveBeenCalled();
		},
	);
	it("preserves custom adapter cancellation and phone behavior", async () => {
		const { result, adapter, rerender } = setupUnified();
		delete adapter.tryImmediateSignIn;
		vi.mocked(adapter.signInWithPasskey!).mockRejectedValue(
			new DOMException("Cancelled", "NotAllowedError"),
		);
		rerender({ auth: adapter, enabled: true });
		await act(async () => {
			await result.current.signIn();
		});
		expect(result.current.error).toBe("Passkey sign-in did not complete. Try again.");
		expect(adapter.createAccountWithPasskey).not.toHaveBeenCalled();
		vi.mocked(adapter.signInWithPhone!).mockRejectedValue(
			new DOMException("Cancelled", "NotAllowedError"),
		);
		await act(async () => {
			await result.current.signIn(true);
		});
		expect(adapter.createAccountWithPasskey).not.toHaveBeenCalled();
	});
	it("retains exact-key recovery after explicit native creation", async () => {
		const { result, adapter, authenticated } = setupUnified();
		const resume = vi.fn(async () => user);
		vi.mocked(adapter.tryImmediateSignIn!).mockResolvedValue({ status: "not-completed" });
		vi.mocked(adapter.signInWithPasskey!).mockRejectedValue(
			new DOMException("Cancelled", "NotAllowedError"),
		);
		vi.mocked(adapter.createAccountWithPasskey!).mockRejectedValue(
			new AccountPasskeyWalletPendingError(credentialId, user, resume),
		);
		await act(async () => {
			await result.current.signIn(false, true);
		});
		expect(result.current.walletSetup?.credentialId).toBe(credentialId);
		await act(async () => {
			await result.current.finishWalletSetup();
		});
		expect(resume).toHaveBeenCalledOnce();
		expect(adapter.createAccountWithPasskey).toHaveBeenCalledOnce();
		expect(adapter.tryImmediateSignIn).not.toHaveBeenCalled();
		expect(authenticated).toHaveBeenCalledOnce();
	});
});
