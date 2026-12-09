import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { performAccountWalletAssertion } from "./account-wallet-assertion";

const get = vi.fn();
const options = {
	challenge: "exact-program-challenge",
	rpId: "vegakey.localhost",
	allowCredentials: [{ id: "wallet-root", type: "public-key" }],
	userVerification: "discouraged",
};
const response = {
	id: "wallet-root",
	rawId: "wallet-root",
	type: "public-key",
	response: {
		authenticatorData: "native-data",
		clientDataJSON: "native-json",
		signature: "native-signature",
	},
	clientExtensionResults: {},
};
class Credential {
	static parseRequestOptionsFromJSON = vi.fn((value) => ({ ...value }));
	toJSON() {
		return response;
	}
}
beforeEach(() => {
	vi.stubGlobal("isSecureContext", true);
	vi.stubGlobal("PublicKeyCredential", Credential);
	vi.stubGlobal("navigator", { credentials: { get } });
	get.mockReset().mockResolvedValue(new Credential());
});
afterEach(() => vi.unstubAllGlobals());

it("preserves the native assertion and exact credential scope with required user verification", async () => {
	const signal = new AbortController().signal;
	await expect(performAccountWalletAssertion(options, { signal })).resolves.toBe(response);
	expect(get).toHaveBeenCalledWith({
		publicKey: { ...options, userVerification: "required" },
		signal,
	});
});

it.each([
	undefined,
	{ ...options, allowCredentials: [] },
	{ ...options, allowCredentials: [{ id: "", type: "public-key" }] },
])("rejects missing wallet credential scope before opening a ceremony: %j", async (value) => {
	await expect(
		performAccountWalletAssertion(value, { signal: new AbortController().signal }),
	).rejects.toThrow("invalid wallet passkey options");
	expect(get).not.toHaveBeenCalled();
});

it("rejects a different native credential rather than promoting another account passkey", async () => {
	class OtherCredential extends Credential {
		override toJSON() {
			return { ...response, id: "other-sign-in-key" };
		}
	}
	get.mockResolvedValue(new OtherCredential());
	await expect(
		performAccountWalletAssertion(options, { signal: new AbortController().signal }),
	).rejects.toThrow("invalid wallet passkey approval");
});

it("leaves cancellation retryable", async () => {
	get.mockRejectedValue(new DOMException("Cancelled", "NotAllowedError"));
	await expect(
		performAccountWalletAssertion(options, { signal: new AbortController().signal }),
	).rejects.toThrow("Wallet approval was cancelled");
});

it("does not accept a late native assertion after close", async () => {
	const controller = new AbortController();
	get.mockImplementation(async () => {
		controller.abort();
		return new Credential();
	});
	await expect(
		performAccountWalletAssertion(options, { signal: controller.signal }),
	).rejects.toMatchObject({ name: "AbortError" });
});
