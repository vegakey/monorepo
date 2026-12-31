import * as QrCode from "cuer/QrCode";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getAccountReceiveQr, preloadAccountReceive } from "./account-receive-cache";

vi.mock("cuer/QrCode", { spy: true });

afterEach(() => vi.clearAllMocks());

describe("receive QR display cache", () => {
	it("reuses immutable display data for an exact address and ignores empty preloads", () => {
		const encode = vi.mocked(QrCode.create);
		encode.mockClear();
		preloadAccountReceive("");
		expect(encode).not.toHaveBeenCalled();
		const address = "cache-immutable-address";
		preloadAccountReceive(address);
		const qr = getAccountReceiveQr(address);
		preloadAccountReceive(address);
		expect(getAccountReceiveQr(address)).toBe(qr);
		expect(encode).toHaveBeenCalledExactlyOnceWith(`solana:${address}`);
		expect(qr.value).toBe(`solana:${address}`);
		expect(Object.isFrozen(qr)).toBe(true);
		expect(Object.isFrozen(qr.context)).toBe(true);
		expect(Object.isFrozen(qr.context.qrcode)).toBe(true);
		expect(Object.isFrozen(qr.context.qrcode.grid)).toBe(true);
		expect(qr.context.qrcode.grid.every(Object.isFrozen)).toBe(true);
	});

	it("keeps preload failures outside wallet restoration and retries uncached data", () => {
		const encode = vi.mocked(QrCode.create);
		encode.mockImplementationOnce(() => {
			throw new Error("Unsupported QR metadata");
		});
		const address = "cache-retry-address";
		expect(() => preloadAccountReceive(address)).not.toThrow();
		expect(getAccountReceiveQr(address).value).toBe(`solana:${address}`);
		expect(encode).toHaveBeenCalledTimes(2);
	});

	it("evicts old display data after sixteen addresses without changing QR geometry", () => {
		const address = "cache-bounded-address";
		const first = getAccountReceiveQr(address);
		for (let index = 0; index < 15; index++) preloadAccountReceive(`cache-bound-${index}`);
		expect(getAccountReceiveQr(address)).toBe(first);
		preloadAccountReceive("cache-bound-successor");
		const recreated = getAccountReceiveQr(address);
		expect(recreated).not.toBe(first);
		expect(recreated).toEqual(first);
	});
});
