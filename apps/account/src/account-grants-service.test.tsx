import { describe, expect, it, vi } from "vitest";
import { createAccountGrantsService } from "./account-grants-service";

const now = Date.now();
const grant = {
	id: "grant",
	requestId: "request",
	subject: "hosted-person",
	audience: "app",
	sessionId: "issuing-session",
	agent: {
		id: "agent",
		name: "Research agent",
		publicKey: { kty: "EC", crv: "P-256", x: "x", y: "y" },
	},
	policy: { scopes: ["account:read"], resources: ["account:profile"], dataFields: ["name"] },
	issuedAt: now - 1000,
	expiresAt: now + 10000,
	status: "active",
	app: { id: "app", name: "Research app" },
};
const snapshot = {
	state: "available",
	session: { subject: "hosted-person", expiresAt: now + 60000 },
	checkedAt: now,
	grants: [grant],
};
function fetcher(value: unknown, status = 200) {
	return vi
		.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
		.mockResolvedValue(new Response(JSON.stringify(value), { status }));
}
describe("hosted grant discovery", () => {
	it("confirms the same hosted subject after native sign-in", async () => {
		const passkey = vi.fn().mockResolvedValueOnce({ id: "assertion" });
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({ ceremonyId: "ceremony", options: { challenge: "native-challenge" } }),
				),
			)
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ session: { subject: "hosted-person" } })),
			)
			.mockResolvedValueOnce(new Response(JSON.stringify(snapshot)));
		expect(await createAccountGrantsService(fetch, passkey).signIn()).toEqual(snapshot);
		expect(passkey).toHaveBeenLastCalledWith("authenticate", {
			challenge: "native-challenge",
		});
		expect(fetch).toHaveBeenNthCalledWith(
			2,
			"/api/v1/approvals/host/sign-in/verify",
			expect.objectContaining({
				body: JSON.stringify({ ceremonyId: "ceremony", response: { id: "assertion" } }),
			}),
		);
	});
	it("rejects an identity switch between native verification and discovery", async () => {
		const passkey = vi.fn().mockResolvedValueOnce({ id: "assertion" });
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockResolvedValueOnce(new Response(JSON.stringify({ ceremonyId: "ceremony", options: {} })))
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ session: { subject: "another-identity" } })),
			)
			.mockResolvedValueOnce(new Response(JSON.stringify(snapshot)));
		await expect(createAccountGrantsService(fetch, passkey).signIn()).rejects.toThrow(
			"could not be verified",
		);
	});
	it("sends only the dedicated cookie and never supplies a subject selector", async () => {
		const fetch = fetcher(snapshot);
		expect(await createAccountGrantsService(fetch).load()).toEqual(snapshot);
		expect(fetch).toHaveBeenCalledExactlyOnceWith(
			"/api/v1/approvals/host/account/grants",
			expect.objectContaining({
				method: "POST",
				body: "{}",
				credentials: "include",
				cache: "no-store",
				referrerPolicy: "same-origin",
			}),
		);
	});
	it.each([404, 503])("keeps missing runtime (%s) distinct from empty history", async (status) => {
		expect(await createAccountGrantsService(fetcher({}, status)).load()).toEqual({
			state: "unavailable",
		});
	});
	it("keeps an absent hosted identity distinct from empty history", async () => {
		expect(await createAccountGrantsService(fetcher({ state: "signed-out" })).load()).toEqual({
			state: "signed-out",
		});
	});
	it.each([
		{ ...grant, subject: "another-person" },
		{ ...grant, app: { id: "different-app", name: "Wrong" } },
		{ ...grant, policy: { ...grant.policy, scopes: ["wallet:spend"] } },
		{ ...grant, status: "revoked" },
		{ ...grant, expiresAt: now - 1 },
	])("rejects mismatched ownership and malformed policy or status", async (changed) => {
		await expect(
			createAccountGrantsService(fetcher({ ...snapshot, grants: [changed] })).load(),
		).rejects.toThrow("could not be verified");
	});
	it("preserves exact revoked permissions and original timestamps", async () => {
		const revoked = {
			...grant,
			status: "revoked",
			revokedAt: now - 100,
			policy: {
				scopes: ["transactions:prepare"],
				resources: ["project:exact/path"],
				dataFields: [],
			},
		};
		const result = await createAccountGrantsService(
			fetcher({ ...snapshot, grants: [revoked] }),
		).load();
		expect(result).toMatchObject({ grants: [revoked] });
	});
});
