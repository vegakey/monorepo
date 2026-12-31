import { permissions } from "@vegakey/sdk/passkey-wallet";
import { agentPolicyBase64 } from "./agent-grant-policy";
import { describe, expect, it, vi } from "vitest";
import { createAgentDeviceService, normalizeAgentDeviceCode } from "./agent-device-service";
import { createAgentGrantService } from "./agent-grant-service";
import { programUser } from "./program-grants.test-fixtures";

const publicKey = btoa(
	String.fromCharCode(
		...Uint8Array.from(
			"036b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296".match(/../g)!,
			(byte) => parseInt(byte, 16),
		),
	),
);
const signal = () => new AbortController().signal;
const context = () => ({ expectedIdentity: programUser, signal: signal() });
const view = () => ({
	request: { version: 1, name: "Agent", publicKey },
	userCode: "ABCD-EFGH",
	sourceOrigin: "https://app.example.test",
	expiresAt: Date.now() + 60_000,
	status: "awaiting",
});

describe("agent device service", () => {
	it("accepts current scoped policy requests", async () => {
		const policyBase64 = agentPolicyBase64(
			permissions.transfers({
				validUntil: 2_000_000_000n,
				maxTransactions: 5,
				nativeSol: { total: 1n },
			}),
		);
		const service = createAgentDeviceService(
			vi
				.fn()
				.mockResolvedValue(
					Response.json({ ...view(), request: { ...view().request, policyBase64 } }),
				),
			{ getSession: vi.fn().mockResolvedValue(programUser) },
		);
		await expect(service.load("ABCD-EFGH", context())).resolves.toMatchObject({ policyBase64 });
	});
	it.each([1, 2])("rejects unsupported raw policy version %s", async (version) => {
		const encoded = agentPolicyBase64(
			permissions.transfers({
				validUntil: 2_000_000_000n,
				maxTransactions: 5,
				nativeSol: { total: 1n },
			}),
		);
		const policyBase64 = btoa(String.fromCharCode(version) + atob(encoded).slice(1));
		const service = createAgentDeviceService(
			vi
				.fn()
				.mockResolvedValue(
					Response.json({ ...view(), request: { ...view().request, policyBase64 } }),
				),
			{ getSession: vi.fn().mockResolvedValue(programUser) },
		);
		await expect(service.load("ABCD-EFGH", context())).rejects.toThrow();
	});

	it("normalizes a display code while rejecting malformed input", () => {
		expect(normalizeAgentDeviceCode(" abcd-efgh ")).toBe("ABCD-EFGH");
		expect(() => normalizeAgentDeviceCode("ABCD-IJKL")).toThrow("eight-character");
		expect(() => normalizeAgentDeviceCode("x&expectedAccountId=other")).toThrow();
	});
	it("loads only server request facts through the current authenticated account", async () => {
		const fetcher = vi.fn().mockResolvedValue(Response.json(view()));
		const identity = { getSession: vi.fn().mockResolvedValue(programUser) };
		const service = createAgentDeviceService(fetcher, identity);
		expect(await service.load("abcdefgh", context())).toMatchObject({
			userCode: "ABCD-EFGH",
			request: { publicKey },
		});
		const [url, init] = fetcher.mock.calls[0]!;
		expect(url).toBe(
			`/api/v1/account/wallet/device?userCode=ABCD-EFGH&expectedAccountId=${encodeURIComponent(programUser.id)}`,
		);
		expect(init).toMatchObject({ credentials: "include", cache: "no-store", redirect: "error" });
		expect(identity.getSession).toHaveBeenCalledTimes(2);
	});
	it("discards a result if the account changes during the request", async () => {
		const identity = {
			getSession: vi
				.fn()
				.mockResolvedValueOnce(programUser)
				.mockResolvedValueOnce({ ...programUser, id: "other-account" }),
		};
		const service = createAgentDeviceService(
			vi.fn().mockResolvedValue(Response.json(view())),
			identity,
		);
		await expect(service.load("ABCD-EFGH", context())).rejects.toThrow("account changed");
	});
	it("rejects another code or a malformed requesting origin", async () => {
		for (const changes of [
			{ userCode: "ZZZZ-ZZZZ" },
			{ sourceOrigin: "https://user:secret@app.example.test/path" },
		]) {
			const service = createAgentDeviceService(
				vi.fn().mockResolvedValue(Response.json({ ...view(), ...changes })),
				{ getSession: vi.fn().mockResolvedValue(programUser) },
			);
			await expect(service.load("ABCD-EFGH", context())).rejects.toThrow();
		}
	});
	it("denies the exact code and account without claiming to revoke a committed grant", async () => {
		const fetcher = vi
			.fn()
			.mockResolvedValueOnce(Response.json({ status: "denied" }))
			.mockResolvedValueOnce(
				Response.json({ error: { code: "device_approval_committed" } }, { status: 409 }),
			);
		const service = createAgentDeviceService(fetcher, {
			getSession: vi.fn().mockResolvedValue(programUser),
		});
		await service.deny("abcdefgh", context());
		expect(JSON.parse(fetcher.mock.calls[0]![1].body)).toEqual({
			expectedAccountId: programUser.id,
			userCode: "ABCD-EFGH",
		});
		await expect(service.deny("ABCD-EFGH", context())).rejects.toThrow("already approved");
	});
	it("selects the device operation on recovery instead of the account's latest grant", async () => {
		const fetcher = vi.fn().mockResolvedValue(Response.json({ status: "none" }));
		const service = createAgentGrantService(
			fetcher,
			{ getSession: vi.fn().mockResolvedValue(programUser) },
			{ userCode: "ABCD-EFGH" },
		);
		await expect(service.resume(context())).rejects.toThrow("no approved agent grant");
		expect(fetcher.mock.calls[0]![0]).toContain("&userCode=ABCD-EFGH");
		expect(fetcher).toHaveBeenCalledTimes(1);
	});
});
