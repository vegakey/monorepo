// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { getPlaygroundWallet } from "./playground-wallet";

afterEach(() => vi.unstubAllGlobals());

it("rejects Mainnet test signing before accessing credentials or RPC", async () => {
	const open = vi.fn(() => {
		throw new Error("Test credentials must not be opened");
	});
	const fetch = vi.fn(() => {
		throw new Error("Test RPC must not be called");
	});
	vi.stubGlobal("indexedDB", { open });
	vi.stubGlobal("fetch", fetch);
	await expect(getPlaygroundWallet("mainnet")).rejects.toThrow("trusted Mainnet account provider");
	expect(open).not.toHaveBeenCalled();
	expect(fetch).not.toHaveBeenCalled();
});
