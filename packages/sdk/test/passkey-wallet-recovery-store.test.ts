// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	browserPasskeyWalletRecoveryLock,
	createPasskeyWalletRecoveryStore,
	type PasskeyWalletRecoveryRecord,
} from "../src/passkey-wallet/recovery-store";

afterEach(() => vi.unstubAllGlobals());

describe("passkey wallet recovery browser storage", () => {
	it("constructs without browser globals and rejects all operations without IndexedDB", async () => {
		vi.stubGlobal("indexedDB", undefined);
		vi.stubGlobal("navigator", undefined);
		const store = createPasskeyWalletRecoveryStore();
		const record: PasskeyWalletRecoveryRecord = {
			version: 1,
			id: "record",
			scope: "wallet",
			type: "authorization",
			data: { bytes: new Uint8Array([1]) },
		};
		await expect(store.read(record.id)).rejects.toThrow("requires IndexedDB");
		await expect(store.list(record.scope)).rejects.toThrow("requires IndexedDB");
		await expect(store.create(record)).rejects.toThrow("requires IndexedDB");
		await expect(store.write(record)).rejects.toThrow("requires IndexedDB");
	});

	it.each([undefined, {}])("refuses to run an action without Web Locks (%s)", async (navigator) => {
		vi.stubGlobal("navigator", navigator);
		const action = vi.fn(async () => "signed");
		await expect(browserPasskeyWalletRecoveryLock("scope", undefined, action)).rejects.toThrow(
			"Web Locks",
		);
		expect(action).not.toHaveBeenCalled();
	});

	it("requests an exclusive lock with cancellation and returns the action result", async () => {
		const signal = new AbortController().signal;
		const action = vi.fn(async () => "committed");
		const request = vi.fn(async (_name, _options, callback) => callback());
		vi.stubGlobal("navigator", { locks: { request } });
		await expect(browserPasskeyWalletRecoveryLock("scope", signal, action)).resolves.toBe(
			"committed",
		);
		expect(request).toHaveBeenCalledWith("scope", { mode: "exclusive", signal }, action);
		expect(action).toHaveBeenCalledOnce();
	});

	it("propagates lock rejection without entering the action", async () => {
		const error = new DOMException("Cancelled", "AbortError");
		const action = vi.fn(async () => "signed");
		vi.stubGlobal("navigator", { locks: { request: vi.fn().mockRejectedValue(error) } });
		await expect(browserPasskeyWalletRecoveryLock("scope", undefined, action)).rejects.toBe(error);
		expect(action).not.toHaveBeenCalled();
	});
});
