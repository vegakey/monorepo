import { afterEach, describe, expect, it, vi } from "vitest";
import {
	accountRequest,
	approveOAuthConsent,
	loadAccountSession,
	loadOAuthClient,
} from "./account-oauth-lifecycle";

afterEach(() => vi.unstubAllGlobals());

describe("identity OAuth transport", () => {
	it("rejects failed consent without consuming a success URL", async () => {
		const json = vi.fn(async () => ({ url: "https://example.test/untrusted" }));
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({ ok: false, json })),
		);
		await expect(approveOAuthConsent("signed-query")).rejects.toThrow(
			"Authorization could not be completed",
		);
		expect(json).not.toHaveBeenCalled();
	});

	it("preserves account error codes only on failed responses", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({ ok: false, json: async () => ({ error: { code: "invalid_email" } }) })),
		);
		await expect(accountRequest("start", { email: "bad" })).rejects.toThrow(
			"Enter a valid email address",
		);
	});

	it("passes cancellation through identity metadata and session reads", async () => {
		const request = vi
			.fn()
			.mockResolvedValueOnce({ ok: true, json: async () => ({ name: "Application" }) })
			.mockResolvedValueOnce({ ok: true, json: async () => ({ user: null }) });
		vi.stubGlobal("fetch", request);
		const controller = new AbortController();
		await loadOAuthClient("client", controller.signal);
		await expect(loadAccountSession(controller.signal)).resolves.toBeNull();
		for (const [, options] of request.mock.calls) expect(options.signal).toBe(controller.signal);
	});
});
