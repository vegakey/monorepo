type TestFetch = (url: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	signInEmailAccountPasskey,
	tryImmediateAccountPasskeySignIn,
} from "./email-passkey-sign-in";

const sessionExpiresAt = 4_000_000_000_000;
const user = { id: "account-person", email: null, name: "Your account" };
const options = {
	challenge: "server-challenge",
	rpId: "vegakey.localhost",
	hints: ["client-device"],
};
const get = vi.fn();
let active = true;
class BrowserCredential {
	static getClientCapabilities = vi.fn(async () => ({ immediateGet: true }));
	static parseRequestOptionsFromJSON = vi.fn((value) => ({ ...value }));
	toJSON() {
		return { id: "account-key", type: "public-key", response: { signature: "signed" } };
	}
}
function replies(...values: unknown[]) {
	const fetcher = vi.fn<TestFetch>();
	for (const value of values) fetcher.mockResolvedValueOnce(Response.json(value));
	return fetcher;
}
const input = () => ({ signal: new AbortController().signal });
beforeEach(() => {
	active = true;
	vi.stubGlobal("isSecureContext", true);
	vi.stubGlobal("PublicKeyCredential", BrowserCredential);
	vi.stubGlobal("navigator", {
		userActivation: {
			get isActive() {
				return active;
			},
		},
		credentials: { get },
	});
	get.mockReset().mockResolvedValue(new BrowserCredential());
	BrowserCredential.getClientCapabilities.mockReset().mockResolvedValue({ immediateGet: true });
	BrowserCredential.parseRequestOptionsFromJSON.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe("Immediate UI account sign-in", () => {
	it("skips the automatic offer when this origin cannot use passkeys", async () => {
		const fetcher = vi.fn<TestFetch>(async (url) =>
			String(url).endsWith("session")
				? Response.json({ user: null })
				: Response.json({ error: { code: "passkey_origin_not_allowed" } }, { status: 403 }),
		);
		await expect(tryImmediateAccountPasskeySignIn(input(), fetcher)).resolves.toEqual({
			status: "unsupported",
		});
		expect(get).not.toHaveBeenCalled();
	});
	it("reports the unavailable origin after an explicit sign-in attempt", async () => {
		const fetcher = vi.fn<TestFetch>(async (url) =>
			String(url).endsWith("session")
				? Response.json({ user: null })
				: Response.json({ error: { code: "passkey_origin_not_allowed" } }, { status: 403 }),
		);
		await expect(signInEmailAccountPasskey(input(), fetcher)).rejects.toThrow(
			"Passkeys are unavailable on this address. Open your account site and try again.",
		);
		expect(get).not.toHaveBeenCalled();
	});
	it.each([false, undefined, "true"])(
		"requires the strict immediateGet capability %j",
		async (capability) => {
			BrowserCredential.getClientCapabilities.mockResolvedValueOnce({
				immediateGet: capability as boolean,
			});
			const fetcher = replies();
			await expect(tryImmediateAccountPasskeySignIn(input(), fetcher)).resolves.toEqual({
				status: "unsupported",
			});
			expect(fetcher).not.toHaveBeenCalled();
			expect(get).not.toHaveBeenCalled();
		},
	);
	it("does not probe without active user activation", async () => {
		active = false;
		const fetcher = replies();
		await expect(tryImmediateAccountPasskeySignIn(input(), fetcher)).resolves.toEqual({
			status: "unsupported",
		});
		expect(BrowserCredential.getClientCapabilities).not.toHaveBeenCalled();
		expect(fetcher).not.toHaveBeenCalled();
	});
	it("treats capability detection failure as unsupported", async () => {
		BrowserCredential.getClientCapabilities.mockRejectedValueOnce(new Error("unavailable"));
		const fetcher = replies();
		await expect(tryImmediateAccountPasskeySignIn(input(), fetcher)).resolves.toEqual({
			status: "unsupported",
		});
		expect(fetcher).not.toHaveBeenCalled();
	});
	it("rechecks activation after fetching server options", async () => {
		const fetcher = replies({ user: null }).mockImplementationOnce(async () => {
			active = false;
			return Response.json(options);
		});
		await expect(tryImmediateAccountPasskeySignIn(input(), fetcher)).resolves.toEqual({
			status: "unsupported",
		});
		expect(get).not.toHaveBeenCalled();
		expect(fetcher).toHaveBeenCalledTimes(2);
	});
	it("does not discard an allowlist to force Immediate UI", async () => {
		const fetcher = replies(
			{ user: null },
			{ ...options, allowCredentials: [{ type: "public-key", id: "account-key" }] },
		);
		await expect(tryImmediateAccountPasskeySignIn(input(), fetcher)).resolves.toEqual({
			status: "unsupported",
		});
		expect(get).not.toHaveBeenCalled();
	});
	it("uses uiMode without signal or mediation and verifies once before returning the exact account", async () => {
		const fetcher = replies(
			{ user: null },
			options,
			{ verified: true },
			{ expiresAt: sessionExpiresAt, user },
		);
		await expect(tryImmediateAccountPasskeySignIn(input(), fetcher)).resolves.toEqual({
			status: "authenticated",
			user: { ...user, sessionExpiresAt },
		});
		expect(get).toHaveBeenCalledExactlyOnceWith({
			publicKey: { ...options, userVerification: "required" },
			uiMode: "immediate",
		});
		expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
			"/api/v1/account/session",
			"/api/v1/account/passkey/authentication-options",
			"/api/v1/account/passkey/authentication-verify",
			"/api/v1/account/session",
		]);
		expect(fetcher.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
	});
	it("reports ambiguous native NotAllowed as not-completed without registration or verification", async () => {
		get.mockRejectedValueOnce(new DOMException("not available or dismissed", "NotAllowedError"));
		const fetcher = replies({ user: null }, options);
		await expect(tryImmediateAccountPasskeySignIn(input(), fetcher)).resolves.toEqual({
			status: "not-completed",
		});
		expect(fetcher).toHaveBeenCalledTimes(2);
	});
	it("does not turn verifier failures into a credential availability result", async () => {
		const fetcher = replies({ user: null }, options).mockResolvedValueOnce(
			Response.json({ error: { code: "AUTHENTICATION_FAILED" } }, { status: 400 }),
		);
		await expect(tryImmediateAccountPasskeySignIn(input(), fetcher)).rejects.toThrow(
			"could not be verified",
		);
	});
	it("rejects a changed stable account id", async () => {
		const fetcher = replies(
			{ expiresAt: sessionExpiresAt, user },
			options,
			{ verified: true },
			{ expiresAt: sessionExpiresAt, user: { ...user, id: "other-account" } },
		);
		await expect(tryImmediateAccountPasskeySignIn(input(), fetcher)).rejects.toThrow(
			"could not be confirmed",
		);
	});
	it("does not turn an unregistered credential into an incomplete immediate offer", async () => {
		const fetcher = replies({ user: null }, options).mockResolvedValueOnce(
			Response.json({ error: { code: "PASSKEY_NOT_FOUND" } }, { status: 400 }),
		);
		await expect(tryImmediateAccountPasskeySignIn(input(), fetcher)).rejects.toMatchObject({
			name: "Error",
			message:
				"This passkey is not registered to an account. Try another passkey or create a new account.",
		});
		expect(fetcher).toHaveBeenCalledTimes(3);
	});
	it("discards a native result received after ownership is aborted without posting verification", async () => {
		let finish!: (value: BrowserCredential) => void;
		get.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		const fetcher = replies({ user: null }, options);
		const controller = new AbortController();
		const result = tryImmediateAccountPasskeySignIn({ signal: controller.signal }, fetcher);
		const rejected = expect(result).rejects.toThrow();
		await vi.waitFor(() => expect(get).toHaveBeenCalledOnce());
		controller.abort();
		finish(new BrowserCredential());
		await rejected;
		expect(fetcher).toHaveBeenCalledTimes(2);
	});
	it("drains a posted verification before a cancelled operation settles", async () => {
		let finish!: (response: Response) => void;
		const fetcher = replies({ user: null }, options).mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		const controller = new AbortController();
		const result = tryImmediateAccountPasskeySignIn({ signal: controller.signal }, fetcher);
		const rejected = expect(result).rejects.toThrow();
		await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
		controller.abort();
		finish(Response.json({ verified: true }));
		await rejected;
		expect(fetcher).toHaveBeenCalledTimes(3);
	});
});
