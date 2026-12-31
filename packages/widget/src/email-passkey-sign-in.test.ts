type TestFetch = (url: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signInEmailAccountPasskey } from "./email-passkey-sign-in";
import { rememberAccountPasskey } from "./account-passkey-hint";

vi.mock("./account-passkey-hint", () => ({ rememberAccountPasskey: vi.fn() }));

const sessionExpiresAt = 4_000_000_000_000;
const user = { id: "account-person", email: "person@example.test", name: "Person" };
const get = vi.fn();
class Credential {
	static parseRequestOptionsFromJSON = vi.fn(
		(options: PublicKeyCredentialRequestOptionsJSON) =>
			options as unknown as PublicKeyCredentialRequestOptions,
	);
	toJSON() {
		return { id: "credential", type: "public-key", response: { signature: "signed" } };
	}
}
function replies(...values: unknown[]) {
	const fetcher = vi.fn<TestFetch>();
	for (const value of values) fetcher.mockResolvedValueOnce(Response.json(value));
	return fetcher;
}
beforeEach(() => {
	vi.mocked(rememberAccountPasskey).mockClear();
	vi.stubGlobal("isSecureContext", true);
	vi.stubGlobal("PublicKeyCredential", Credential);
	vi.stubGlobal("navigator", { credentials: { get } });
	get.mockReset().mockResolvedValue(new Credential());
});
afterEach(() => vi.unstubAllGlobals());

describe("shared account passkey sign-in", () => {
	it.each([null, {}, { verified: false }, { verified: "true" }])(
		"rejects an unverified sign-in %j",
		async (verification) => {
			await expect(
				signInEmailAccountPasskey(
					{ signal: new AbortController().signal },
					replies({ user: null }, { challenge: "challenge" }, verification),
				),
			).rejects.toThrow("did not confirm");
			expect(rememberAccountPasskey).not.toHaveBeenCalled();
		},
	);

	it.each([null, { id: "", email: null, name: "Invalid" }])(
		"rejects a verified assertion without a confirmed identity %j",
		async (confirmed) => {
			await expect(
				signInEmailAccountPasskey(
					{ signal: new AbortController().signal },
					replies(
						{ user: null },
						{ challenge: "challenge" },
						{ verified: true },
						{ expiresAt: sessionExpiresAt, user: confirmed },
					),
				),
			).rejects.toThrow("could not be confirmed");
			expect(rememberAccountPasskey).not.toHaveBeenCalled();
		},
	);

	it("reports an unregistered saved passkey as a verification error rather than cancellation", async () => {
		const fetcher = replies({ user: null }, { challenge: "challenge" }).mockResolvedValueOnce(
			Response.json({ error: { code: "PASSKEY_NOT_FOUND" } }, { status: 400 }),
		);
		await expect(
			signInEmailAccountPasskey({ signal: new AbortController().signal }, fetcher),
		).rejects.toMatchObject({
			name: "Error",
			message:
				"This passkey is not registered to an account. Try another passkey or create a new account.",
		});
		expect(get).toHaveBeenCalledOnce();
		expect(fetcher).toHaveBeenCalledTimes(3);
	});

	it.each([{}, { allowCredentials: [] }])(
		"opens the standard discoverable chooser without a mechanism preference: %j",
		async (credentialScope) => {
			const options = {
				challenge: "server-challenge",
				rpId: "vegakey.localhost",
				timeout: 120_000,
				extensions: { appid: "https://vegakey.localhost" },
				userVerification: "discouraged",
				...credentialScope,
			};
			const fetcher = replies(
				{ user: null },
				options,
				{ verified: true },
				{ expiresAt: sessionExpiresAt, user },
			);
			const signal = new AbortController().signal;
			await expect(signInEmailAccountPasskey({ signal }, fetcher)).resolves.toEqual({
				...user,
				sessionExpiresAt,
			});
			expect(rememberAccountPasskey).toHaveBeenCalledOnce();
			expect(get).toHaveBeenCalledWith({
				publicKey: { ...options, userVerification: "required" },
				signal,
				mediation: "required",
			});
			const request = get.mock.calls[0]![0];
			expect(request).not.toHaveProperty("uiMode");
			expect(request.publicKey).not.toHaveProperty("hints");
			expect(request.publicKey.allowCredentials ?? []).toEqual([]);
		},
	);

	it.each([
		{ allowCredentials: [] },
		{ allowCredentials: [{ type: "public-key", id: "account-key", transports: ["internal"] }] },
	])("prefers a phone while retaining server credential scope %j", async ({ allowCredentials }) => {
		const options = {
			challenge: "server-challenge",
			rpId: "vegakey.localhost",
			allowCredentials,
			extensions: { appid: "https://vegakey.localhost" },
			timeout: 120_000,
			hints: ["client-device"],
			userVerification: "discouraged",
		};
		const fetcher = replies(
			{ user: null },
			options,
			{ verified: true },
			{ expiresAt: sessionExpiresAt, user },
		);
		const signal = new AbortController().signal;
		await expect(
			signInEmailAccountPasskey({ signal, authenticator: "hybrid" }, fetcher),
		).resolves.toEqual({ ...user, sessionExpiresAt });
		expect(get).toHaveBeenCalledWith({
			publicKey: { ...options, hints: ["hybrid"], userVerification: "required" },
			signal,
			mediation: "required",
		});
		expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
			"/api/v1/account/session",
			"/api/v1/account/passkey/authentication-options",
			"/api/v1/account/passkey/authentication-verify",
			"/api/v1/account/session",
		]);
		for (const [, init] of fetcher.mock.calls)
			expect(init).toMatchObject({ credentials: "include", referrerPolicy: "same-origin" });
	});

	it("refuses a credential that switches an already signed-in account", async () => {
		const fetcher = replies(
			{ expiresAt: sessionExpiresAt, user },
			{ challenge: "challenge" },
			{ verified: true },
			{
				expiresAt: sessionExpiresAt,
				user: { ...user, id: "account-other", email: "someone-else@example.test" },
			},
		);
		await expect(
			signInEmailAccountPasskey({ signal: new AbortController().signal }, fetcher),
		).rejects.toThrow("could not be confirmed");
		expect(rememberAccountPasskey).not.toHaveBeenCalled();
	});

	it("returns a stable no-email cookie identity and rejects an account switch", async () => {
		const account = { id: "passkey-account", email: null, name: "Your account" };
		await expect(
			signInEmailAccountPasskey(
				{ signal: new AbortController().signal },
				replies(
					{ expiresAt: sessionExpiresAt, user: account },
					{ challenge: "challenge" },
					{ verified: true },
					{ expiresAt: sessionExpiresAt, user: account },
				),
			),
		).resolves.toEqual({ ...account, sessionExpiresAt });
		await expect(
			signInEmailAccountPasskey(
				{ signal: new AbortController().signal },
				replies(
					{ expiresAt: sessionExpiresAt, user: account },
					{ challenge: "challenge" },
					{ verified: true },
					{ expiresAt: sessionExpiresAt, user: { ...account, id: "other-account" } },
				),
			),
		).rejects.toThrow("could not be confirmed");
	});
	it.each([undefined, "hybrid"] as const)(
		"does not create or verify a credential after a cancelled %s sign-in",
		async (authenticator) => {
			const cancelled = new DOMException("cancelled", "NotAllowedError");
			get.mockRejectedValueOnce(cancelled);
			const fetcher = replies({ user: null }, { challenge: "challenge", allowCredentials: [] });
			await expect(
				signInEmailAccountPasskey(
					{ signal: new AbortController().signal, ...(authenticator ? { authenticator } : {}) },
					fetcher,
				),
			).rejects.toBe(cancelled);
			expect(rememberAccountPasskey).not.toHaveBeenCalled();
			expect(fetcher).toHaveBeenCalledTimes(2);
			expect(get).toHaveBeenCalledOnce();
		},
	);

	it("never requests a challenge for an already cancelled owner", async () => {
		const controller = new AbortController();
		controller.abort();
		const fetcher = replies();
		await expect(
			signInEmailAccountPasskey({ signal: controller.signal }, fetcher),
		).rejects.toThrow();
		expect(fetcher).not.toHaveBeenCalled();
		expect(get).not.toHaveBeenCalled();
	});

	it("does not verify a native result received after the sign-in owner is cancelled", async () => {
		let finish!: (value: Credential) => void;
		get.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		const fetcher = replies({ user: null }, { challenge: "challenge" });
		const controller = new AbortController();
		const result = signInEmailAccountPasskey({ signal: controller.signal }, fetcher);
		const rejected = expect(result).rejects.toThrow();
		await vi.waitFor(() => expect(get).toHaveBeenCalledOnce());
		controller.abort();
		finish(new Credential());
		await rejected;
		expect(rememberAccountPasskey).not.toHaveBeenCalled();
		expect(fetcher).toHaveBeenCalledTimes(2);
	});

	it("drains a posted verification response before a cancelled attempt settles", async () => {
		let finish!: (response: Response) => void;
		const fetcher = replies({ user: null }, { challenge: "challenge" }).mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		const controller = new AbortController();
		let settled = false;
		const result = signInEmailAccountPasskey({ signal: controller.signal }, fetcher);
		const rejected = expect(result).rejects.toThrow();
		void result.then(
			() => {
				settled = true;
			},
			() => {
				settled = true;
			},
		);
		await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
		controller.abort();
		await Promise.resolve();
		expect(settled).toBe(false);
		expect(fetcher.mock.calls[2]?.[1]?.signal).toBeUndefined();
		finish(Response.json({ verified: true }));
		await rejected;
		expect(rememberAccountPasskey).not.toHaveBeenCalled();
		expect(fetcher).toHaveBeenCalledTimes(3);
	});
});
